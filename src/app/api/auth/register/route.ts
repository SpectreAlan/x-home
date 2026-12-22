import crypto from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  generateRandomUsername,
  normalizeEmail,
  validateAccountPassword,
  validateEmail,
  validateUsername,
} from "@/lib/auth-validation";
import { CONFIG_KEY_REG_ENABLED, getSystemPublicConfig } from "@/lib/bootstrap";
import {
  encryptWithServerKey,
  getCandidateOtpHashes,
  hashDekProofForStorage,
  hashOtpCode,
  hashPasswordAsync,
  sha256Hex,
} from "@/lib/crypto/server-crypto";
import { isValidStrictVaultSalt } from "@/lib/crypto/vault";
import { normalizeLocale } from "@/lib/i18n/types";
import {
  PUSH_PROVIDER_META,
  createStoredPushChannel,
  getPushChannelFingerprint,
  pushChannelConfigSchema,
  pushChannelLabelSchema,
  sendPushViaChannel,
  serializePushChannelStore,
  toPublicPushChannels,
  type PushChannelConfig,
} from "@/lib/push";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/rate-limit";
import {
  REGISTER_OTP_TOKEN_MAX_AGE_SECONDS,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  TRUSTED_DEVICE_COOKIE_NAME,
  TRUSTED_DEVICE_MAX_AGE_SECONDS,
  getSessionCookieOptions,
  getTrustedDeviceCookieOptions,
  signRegisterOtpToken,
  signSessionToken,
  signTrustedDeviceToken,
  verifyRegisterOtpToken,
} from "@/lib/session";

export const dynamic = "force-dynamic";

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_REG_OTP_ATTEMPTS = 5;

const checkUsernameSchema = z.object({
  action: z.literal("check-username"),
  username: z.string().trim(),
  locale: z.enum(["zh", "en"]).default("zh"),
});

const checkEmailSchema = z.object({
  action: z.literal("check-email"),
  email: z.string().trim(),
  locale: z.enum(["zh", "en"]).default("zh"),
});

const sendOtpSchema = z.object({
  action: z.literal("send-otp"),
  mode: z.enum(["username", "email"]).default("username"),
  username: z.string().trim().optional(),
  email: z.string().trim().optional(),
  pushChannel: z
    .object({
      label: pushChannelLabelSchema,
      config: pushChannelConfigSchema,
    })
    .optional(),
  locale: z.enum(["zh", "en"]).default("zh"),
});

const completeRegisterSchema = z.object({
  action: z.literal("complete"),
  mode: z.enum(["username", "email"]).default("username"),
  username: z.string().trim().optional(),
  email: z.string().trim().optional(),
  password: z.string(),
  vaultSalt: z
    .string()
    .min(20)
    .max(96)
    .refine(
      (v) => isValidStrictVaultSalt(v),
      "KDF 参数必须为标准 PBKDF2-SHA256 且 ≥600,000 次迭代与 16 字节随机盐"
    ),
  dekWrappedUser: z.string().min(20).max(512),
  dekProofHash: z
    .string()
    .min(40, "缺少有效的密钥校验摘要")
    .max(128)
    .regex(BASE64_REGEX, "密钥校验摘要格式无效"),
  pushChannel: z
    .object({
      label: pushChannelLabelSchema,
      config: pushChannelConfigSchema,
    })
    .optional(),
  otpToken: z.string().min(20, "请先发送并获取注册验证码").max(2048),
  otpCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "请输入 6 位数字验证码"),
  locale: z.enum(["zh", "en"]).default("zh"),
});

const requestSchema = z
  .discriminatedUnion("action", [
    checkUsernameSchema,
    checkEmailSchema,
    sendOtpSchema,
    completeRegisterSchema,
  ])
  .superRefine((data, ctx) => {
    if (data.action === "check-username") {
      const uCheck = validateUsername(data.username, data.locale);
      if (!uCheck.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["username"],
          message: uCheck.error,
        });
      }
      return;
    }

    if (data.action === "check-email") {
      const eCheck = validateEmail(data.email, data.locale);
      if (!eCheck.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["email"],
          message: eCheck.error,
        });
      }
      return;
    }

    // send-otp & complete
    if (data.mode === "email") {
      const eCheck = validateEmail(data.email || "", data.locale);
      if (!eCheck.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["email"],
          message: eCheck.error,
        });
      }
    } else {
      const uCheck = validateUsername(data.username || "", data.locale);
      if (!uCheck.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["username"],
          message: uCheck.error,
        });
      }
      if (!data.pushChannel) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pushChannel"],
          message:
            data.locale === "en"
              ? "Please configure a push channel"
              : "请填写推送渠道配置",
        });
      }
    }

    if (data.action === "complete") {
      const pCheck = validateAccountPassword(data.password, data.locale);
      if (!pCheck.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["password"],
          message: pCheck.error,
        });
      }
    }
  });

function constantTimeHashMatch(
  expectedHex: string,
  candidates: string[]
): boolean {
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  for (const cand of candidates) {
    const candBuf = Buffer.from(cand, "utf8");
    if (
      candBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candBuf, expectedBuf)
    ) {
      return true;
    }
  }
  return false;
}

export const POST = withEncryptedApi(
  {
    requireAuth: false,
    requireBotId: true,
    sharedIngressLimit: {
      keyPrefix: "register-ingress",
      maxPerIp: 40,
      maxGlobal: 240,
      windowSeconds: 3600,
    },
  },
  async ({ req, body, applyResponse }) => {
    const cfg = await getSystemPublicConfig();
    if (!cfg.registrationEnabled) {
      throw new ApiError("当前已关闭新用户注册，请联系管理员开启", 403);
    }

    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "注册信息有误", 400);
    }

    const ip = getTrustedClientIp(req);
    const ipHash = sha256Hex(ip);
    const db = getDb();

    // =========================================================================
    // Action 0a: Check username availability right after Step 1
    // =========================================================================
    if (parsed.data.action === "check-username") {
      const { username, locale } = parsed.data;
      const isEn = locale === "en";

      const checkLimit = await consumeRateLimit({
        key: `reg-check-ip:${ipHash}`,
        maxRequests: 30,
        windowSeconds: 600,
      });
      if (!checkLimit.allowed) {
        throw new ApiError(
          isEn
            ? `Too many checks. Retry in ${checkLimit.retryAfterSeconds}s`
            : `校验过于频繁，请 ${checkLimit.retryAfterSeconds} 秒后再试`,
          429
        );
      }

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.username}) = lower(${username})`)
        .limit(1);

      return { available: existing.length === 0 };
    }

    // =========================================================================
    // Action 0b: Check email availability right after Step 1 (Email registration)
    // =========================================================================
    if (parsed.data.action === "check-email") {
      const normalized = normalizeEmail(parsed.data.email);
      const isEn = parsed.data.locale === "en";

      const checkLimit = await consumeRateLimit({
        key: `reg-check-ip:${ipHash}`,
        maxRequests: 30,
        windowSeconds: 600,
      });
      if (!checkLimit.allowed) {
        throw new ApiError(
          isEn
            ? `Too many checks. Retry in ${checkLimit.retryAfterSeconds}s`
            : `校验过于频繁，请 ${checkLimit.retryAfterSeconds} 秒后再试`,
          429
        );
      }

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, normalized))
        .limit(1);

      return { available: existing.length === 0 };
    }

    // =========================================================================
    // Action 1: Send 6-digit registration OTP (supports both Email & Username modes)
    // =========================================================================
    if (parsed.data.action === "send-otp") {
      const { mode, locale } = parsed.data;
      const isEn = locale === "en";

      const ipLimit = await consumeRateLimit({
        key: `reg-otp-ip:${ipHash}`,
        maxRequests: 10,
        windowSeconds: 3600,
      });
      if (!ipLimit.allowed) {
        throw new ApiError(
          isEn
            ? `Too many verification code requests. Retry in ${ipLimit.retryAfterSeconds}s`
            : `获取验证码过于频繁，请 ${ipLimit.retryAfterSeconds} 秒后再试`,
          429
        );
      }

      let identityKey: string;
      let displayTarget: string;
      let effectiveConfig: PushChannelConfig;
      let effectiveLabel: string | undefined;

      if (mode === "email") {
        const normalized = normalizeEmail(parsed.data.email!);
        const existingEmail = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, normalized))
          .limit(1);
        if (existingEmail.length > 0) {
          throw new ApiError(
            isEn
              ? "This email address is already registered"
              : "该邮箱已被注册或绑定",
            409
          );
        }
        identityKey = `email:${normalized}`;
        displayTarget = normalized;
        effectiveConfig = { type: "email", email: normalized };
        effectiveLabel = isEn ? "Email" : "电子邮箱";
      } else {
        const username = parsed.data.username!;
        const existingUser = await db
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.username}) = lower(${username})`)
          .limit(1);
        if (existingUser.length > 0) {
          throw new ApiError(
            isEn ? "This username is already taken" : "该用户名已被占用",
            409
          );
        }
        const pushChannel = parsed.data.pushChannel!;
        if (pushChannel.config.type === "email") {
          const normalized = normalizeEmail(pushChannel.config.email);
          const existingEmail = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, normalized))
            .limit(1);
          if (existingEmail.length > 0) {
            throw new ApiError(
              isEn
                ? "This email address is already linked to another account"
                : "该邮箱已被其他账号绑定",
              409
            );
          }
        }
        identityKey = `username:${username.toLowerCase()}`;
        displayTarget = username;
        effectiveConfig = pushChannel.config;
        effectiveLabel = pushChannel.label;
      }

      const targetHash = sha256Hex(getPushChannelFingerprint(effectiveConfig));
      const keyLimit = await consumeRateLimit({
        key: `reg-push-key:${targetHash}`,
        maxRequests: 5,
        windowSeconds: 600,
      });
      if (!keyLimit.allowed) {
        throw new ApiError(
          isEn
            ? `Too many requests to this push channel. Retry in ${keyLimit.retryAfterSeconds}s`
            : `该推送渠道发送过于频繁，请 ${keyLimit.retryAfterSeconds} 秒后再试`,
          429
        );
      }

      const tempChannel = createStoredPushChannel({
        id: crypto.randomUUID(),
        label: effectiveLabel,
        isDefault: true,
        config: effectiveConfig,
      });
      const providerName = PUSH_PROVIDER_META[tempChannel.config.type].name;
      const code = String(crypto.randomInt(100000, 1000000));
      const jti = crypto.randomUUID();

      const pushRes = await sendPushViaChannel(tempChannel, {
        title: isEn
          ? `xHome Sign-Up Code: ${code}`
          : `xHome 注册验证码：${code}`,
        body: isEn
          ? `You are registering xHome (${displayTarget}) via ${providerName} (${tempChannel.label}). Verification code: ${code}. Valid for 5 minutes.`
          : `你正在注册 xHome（${displayTarget}，渠道：${providerName} · ${tempChannel.label}），验证码：${code}，5 分钟内有效，请勿泄露给他人。`,
        markdownBody: isEn
          ? `Your xHome sign-up code is **${code}** (valid for 5 minutes).\n\n- Target: **${displayTarget}**\n- Channel: **${providerName} (${tempChannel.label})**`
          : `你的 xHome 注册验证码为：**${code}**（5 分钟内有效）\n\n- 注册账号/邮箱：**${displayTarget}**\n- 绑定渠道：**${providerName}（${tempChannel.label}）**`,
        otpCode: code,
        priority: "high",
      });

      if (!pushRes.ok) {
        throw new ApiError(
          isEn
            ? `${providerName} push failed: ${pushRes.error || "please check your config"}`
            : `${providerName} 推送验证码失败：${pushRes.error || "请确认配置有效"}`,
          400
        );
      }

      const otpToken = await signRegisterOtpToken(
        {
          jti,
          u: sha256Hex(identityKey),
          fp: targetHash,
          ch: hashOtpCode(code, jti),
        },
        REGISTER_OTP_TOKEN_MAX_AGE_SECONDS
      );

      return {
        otpToken,
        expiresInSeconds: REGISTER_OTP_TOKEN_MAX_AGE_SECONDS,
        providerName,
      };
    }

    // =========================================================================
    // Action 2: Verify OTP, atomically create user + session, and auto sign in
    // =========================================================================
    const {
      mode,
      password,
      vaultSalt,
      dekWrappedUser,
      dekProofHash,
      otpToken,
      otpCode,
      locale,
    } = parsed.data;
    const isEn = locale === "en";

    const ipLimit = await consumeRateLimit({
      key: `register-ip:${ipHash}`,
      maxRequests: 15,
      windowSeconds: 3600,
    });
    if (!ipLimit.allowed) {
      throw new ApiError(
        isEn
          ? `Too many registration attempts. Retry in ${ipLimit.retryAfterSeconds}s`
          : `注册请求过于频繁，请 ${ipLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    const tokenPayload = await verifyRegisterOtpToken(otpToken);
    if (!tokenPayload) {
      throw new ApiError(
        isEn
          ? "Verification code has expired or is invalid. Please request a new code."
          : "注册验证码已过期或无效，请重新获取验证码",
        400
      );
    }

    let identityKey: string;
    let effectiveConfig: PushChannelConfig;
    let effectiveLabel: string | undefined;
    let boundEmail: string | null = null;
    let finalUsername: string;

    if (mode === "email") {
      const normalized = normalizeEmail(parsed.data.email!);
      identityKey = `email:${normalized}`;
      effectiveConfig = { type: "email", email: normalized };
      effectiveLabel = isEn ? "Email" : "电子邮箱";
      boundEmail = normalized;

      // Pick a collision-free random username matching 4-12 letter-first rules
      let candidate = "";
      for (let i = 0; i < 8; i++) {
        const tryName = generateRandomUsername();
        const dup = await db
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.username}) = lower(${tryName})`)
          .limit(1);
        if (dup.length === 0) {
          candidate = tryName;
          break;
        }
      }
      if (!candidate) {
        throw new ApiError(
          isEn ? "Failed to allocate username, please retry" : "随机账号分配繁忙，请重试",
          503
        );
      }
      finalUsername = candidate;
    } else {
      finalUsername = parsed.data.username!;
      identityKey = `username:${finalUsername.toLowerCase()}`;
      effectiveConfig = parsed.data.pushChannel!.config;
      effectiveLabel = parsed.data.pushChannel!.label;
      if (effectiveConfig.type === "email") {
        boundEmail = normalizeEmail(effectiveConfig.email);
      }
    }

    const expectedIdentityHash = sha256Hex(identityKey);
    const expectedFp = sha256Hex(getPushChannelFingerprint(effectiveConfig));
    if (
      tokenPayload.u !== expectedIdentityHash ||
      tokenPayload.fp !== expectedFp
    ) {
      throw new ApiError(
        isEn
          ? "Account or push channel configuration changed after sending the code. Please resend a new verification code."
          : "账号/邮箱或推送渠道配置已修改，请重新发送验证码后再提交注册",
        400
      );
    }

    const attemptLimit = await consumeRateLimit({
      key: `reg-otp-try:${tokenPayload.jti}`,
      maxRequests: MAX_REG_OTP_ATTEMPTS,
      windowSeconds: REGISTER_OTP_TOKEN_MAX_AGE_SECONDS,
    });
    if (!attemptLimit.allowed) {
      throw new ApiError(
        isEn
          ? "Too many wrong attempts. Please request a new verification code."
          : "验证码错误次数过多，已作废，请重新获取验证码",
        429
      );
    }

    const candidateHashes = getCandidateOtpHashes(otpCode, tokenPayload.jti);
    if (!constantTimeHashMatch(tokenPayload.ch, candidateHashes)) {
      const remaining = Math.max(0, MAX_REG_OTP_ATTEMPTS - attemptLimit.count);
      throw new ApiError(
        isEn
          ? `Incorrect verification code (${remaining} attempts remaining)`
          : `验证码错误（还可重试 ${remaining} 次）`,
        401
      );
    }

    const initialChannel = createStoredPushChannel({
      id: crypto.randomUUID(),
      label: effectiveLabel,
      isDefault: true,
      config: effectiveConfig,
    });

    const passwordHash = await hashPasswordAsync(password);
    const storedDekProof = hashDekProofForStorage(dekProofHash);
    const pushChannelsEnc = encryptWithServerKey(
      serializePushChannelStore([initialChannel])
    );

    const newUserId = crypto.randomUUID();
    const newSessionId = crypto.randomUUID();
    const now = new Date();
    const sessionExpiresAt = new Date(
      now.getTime() + SESSION_MAX_AGE_SECONDS * 1000
    ).toISOString();
    const otpNonceKey = `reg-otp:${tokenPayload.jti}`;
    const otpNonceExpiresAt = new Date(
      (tokenPayload.exp + 60) * 1000
    ).toISOString();

    const neonSql = getNeonSql();
    const emailLockKey = boundEmail
      ? `register-email:${boundEmail}`
      : `register-email:none:${newUserId}`;

    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`register-user:${finalUsername.toLowerCase()}`}))`,
      tx`SELECT pg_advisory_xact_lock(hashtext(${emailLockKey}))`,
      tx`SELECT value FROM system_config WHERE key = ${CONFIG_KEY_REG_ENABLED}::text LIMIT 1`,
      tx`
        WITH consumed_otp AS (
          INSERT INTO used_nonces (nonce, expires_at)
          VALUES (${otpNonceKey}::text, ${otpNonceExpiresAt}::timestamptz)
          ON CONFLICT (nonce) DO NOTHING
          RETURNING nonce
        )
        INSERT INTO users (
          id, username, email, role, password_hash, vault_salt,
          dek_wrapped_user, dek_proof_hash,
          pushdeer_key_enc, locale, is_active, last_login_at
        )
        SELECT
          ${newUserId}::uuid, ${finalUsername}::text, ${boundEmail}::text, 'user', ${passwordHash}::text, ${vaultSalt}::text,
          ${dekWrappedUser}::text, ${storedDekProof}::text,
          ${pushChannelsEnc}::text, ${locale}::text, true, now()
        FROM consumed_otp
        WHERE COALESCE(
            (SELECT value FROM system_config WHERE key = ${CONFIG_KEY_REG_ENABLED}::text LIMIT 1),
            'true'
          ) != 'false'
          AND NOT EXISTS (SELECT 1 FROM users WHERE lower(username) = lower(${finalUsername}::text))
          AND (${boundEmail}::text IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE email = ${boundEmail}::text))
        ON CONFLICT DO NOTHING
        RETURNING id, username, email, created_at
      `,
      tx`
        INSERT INTO sessions (id, user_id, credential_version, is_locked, lock_failed_attempts, expires_at)
        SELECT ${newSessionId}::uuid, id, credential_version, true, 0, ${sessionExpiresAt}::timestamptz
        FROM users
        WHERE id = ${newUserId}::uuid
        RETURNING id
      `,
    ]);

    const regRows = txRes[2] as Array<{ value: string }>;
    const createdUsers = txRes[3] as Array<{
      id: string;
      username: string;
      email: string | null;
      created_at: string;
    }>;
    const createdSessions = txRes[4] as Array<{ id: string }>;

    if (createdUsers.length === 0 || createdSessions.length === 0) {
      if (regRows[0]?.value === "false") {
        throw new ApiError(
          isEn
            ? "New user registration has been closed by the administrator"
            : "当前已关闭新用户注册，请联系管理员开启",
          403
        );
      }
      if (boundEmail) {
        const dupEmail = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, boundEmail))
          .limit(1);
        if (dupEmail.length > 0) {
          throw new ApiError(
            isEn
              ? "This email address is already registered"
              : "该邮箱已被注册或绑定",
            409
          );
        }
      }
      const dup = await db
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.username}) = lower(${finalUsername})`)
        .limit(1);
      if (dup.length > 0) {
        throw new ApiError(
          isEn ? "This username is already taken" : "该用户名已被占用",
          409
        );
      }
      throw new ApiError(
        isEn
          ? "Verification code has already been used. Please request a new code."
          : "该验证码已使用或已失效，请重新获取验证码",
        400
      );
    }

    const [sessionToken, trustedDeviceToken] = await Promise.all([
      signSessionToken({
        sid: newSessionId,
        uid: newUserId,
        username: finalUsername,
        role: "user",
      }),
      signTrustedDeviceToken({
        uid: newUserId,
        cv: 1,
      }),
    ]);

    applyResponse((res) => {
      res.cookies.set(
        SESSION_COOKIE_NAME,
        sessionToken,
        getSessionCookieOptions(req, SESSION_MAX_AGE_SECONDS)
      );
      res.cookies.set(
        TRUSTED_DEVICE_COOKIE_NAME,
        trustedDeviceToken,
        getTrustedDeviceCookieOptions(req, TRUSTED_DEVICE_MAX_AGE_SECONDS)
      );
    });

    const publicChannels = toPublicPushChannels([initialChannel], {
      includeServerUrl: true,
    });

    return {
      user: {
        id: newUserId,
        username: finalUsername,
        email: boundEmail,
        usernameChangedAt: null,
        role: "user" as const,
        vaultSalt,
        dekWrappedUser,
        hasPushKey: true,
        pushChannels: publicChannels,
        autoLockEnabled: false,
        autoLockMinutes: 5,
        locale: normalizeLocale(locale),
        reminderSoundEnabled: true,
        reminderPushEnabled: true,
        reminderPushMode: "all" as const,
        reminderPushChannelIds: [] as string[],
        isLocked: true,
        lockFailedAttempts: 0,
        createdAt: new Date(createdUsers[0].created_at).toISOString(),
        lastLoginAt: now.toISOString(),
      },
    };
  }
);
