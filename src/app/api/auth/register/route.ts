import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  validateAccountPassword,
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

const sendOtpSchema = z.object({
  action: z.literal("send-otp"),
  username: z.string().trim(),
  pushChannel: z.object({
    label: pushChannelLabelSchema,
    config: pushChannelConfigSchema,
  }),
  locale: z.enum(["zh", "en"]).default("zh"),
});

const completeRegisterSchema = z.object({
  action: z.literal("complete"),
  username: z.string().trim(),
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
  pushChannel: z.object({
    label: pushChannelLabelSchema,
    config: pushChannelConfigSchema,
  }),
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
    sendOtpSchema,
    completeRegisterSchema,
  ])
  .superRefine((data, ctx) => {
    const uCheck = validateUsername(data.username, data.locale);
    if (!uCheck.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["username"],
        message: uCheck.error,
      });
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
    // Action 0: Check username availability right after Step 1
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
            ? `Too many username checks. Retry in ${checkLimit.retryAfterSeconds}s`
            : `校验用户名过于频繁，请 ${checkLimit.retryAfterSeconds} 秒后再试`,
          429
        );
      }

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, username))
        .limit(1);

      return { available: existing.length === 0 };
    }

    // =========================================================================
    // Action 1: Send 6-digit registration OTP to verify push channel reachability
    // =========================================================================
    if (parsed.data.action === "send-otp") {
      const { username, pushChannel, locale } = parsed.data;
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

      // Check username availability BEFORE sending push so user knows immediately
      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, username))
        .limit(1);
      if (existing.length > 0) {
        throw new ApiError(
          isEn ? "This username is already taken" : "该用户名已被占用",
          409
        );
      }

      const targetHash = sha256Hex(getPushChannelFingerprint(pushChannel.config));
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
        label: pushChannel.label,
        isDefault: true,
        config: pushChannel.config,
      });
      const providerName = PUSH_PROVIDER_META[tempChannel.config.type].name;
      const code = String(crypto.randomInt(100000, 1000000));
      const jti = crypto.randomUUID();

      const pushRes = await sendPushViaChannel(tempChannel, {
        title: isEn
          ? `xHome Sign-Up Code: ${code}`
          : `xHome 注册验证码：${code}`,
        body: isEn
          ? `You are registering xHome account "${username}" via ${providerName} (${tempChannel.label}). Valid for 5 minutes.`
          : `你正在注册 xHome 账号「${username}」（渠道：${providerName} · ${tempChannel.label}），验证码 5 分钟内有效，请勿泄露给他人。`,
        markdownBody: isEn
          ? `Your xHome sign-up code is **${code}** (valid for 5 minutes).\n\n- Account: **${username}**\n- Channel: **${providerName} (${tempChannel.label})**`
          : `你的 xHome 注册验证码为：**${code}**（5 分钟内有效）\n\n- 注册账号：**${username}**\n- 绑定渠道：**${providerName}（${tempChannel.label}）**`,
        priority: "high",
      });

      if (!pushRes.ok) {
        throw new ApiError(
          isEn
            ? `${providerName} push failed: ${pushRes.error || "please check your config and device"}`
            : `${providerName} 推送验证码失败：${pushRes.error || "请确认配置有效且设备在线"}`,
          400
        );
      }

      const otpToken = await signRegisterOtpToken(
        {
          jti,
          u: sha256Hex(username),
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
      username,
      password,
      vaultSalt,
      dekWrappedUser,
      dekProofHash,
      pushChannel,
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

    const expectedUserHash = sha256Hex(username);
    const expectedFp = sha256Hex(getPushChannelFingerprint(pushChannel.config));
    if (tokenPayload.u !== expectedUserHash || tokenPayload.fp !== expectedFp) {
      throw new ApiError(
        isEn
          ? "Username or push channel configuration changed after sending the code. Please resend a new verification code."
          : "用户名或推送渠道配置已修改，请重新发送验证码后再提交注册",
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
      label: pushChannel.label,
      isDefault: true,
      config: pushChannel.config,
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

    // Atomic single transaction:
    // 1. Serialize on username advisory lock
    // 2. Consume registration OTP nonce once (prevents replay)
    // 3. Re-check registration_enabled & username uniqueness and insert user
    // 4. Create initial session row bound to the new user (immediately unlocked by client Vault Key handshake)
    const neonSql = getNeonSql();
    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`register-user:${username.toLowerCase()}`}))`,
      tx`SELECT value FROM system_config WHERE key = ${CONFIG_KEY_REG_ENABLED}::text LIMIT 1`,
      tx`
        WITH consumed_otp AS (
          INSERT INTO used_nonces (nonce, expires_at)
          VALUES (${otpNonceKey}::text, ${otpNonceExpiresAt}::timestamptz)
          ON CONFLICT (nonce) DO NOTHING
          RETURNING nonce
        )
        INSERT INTO users (
          id, username, role, password_hash, vault_salt,
          dek_wrapped_user, dek_proof_hash,
          pushdeer_key_enc, locale, is_active, last_login_at
        )
        SELECT
          ${newUserId}::uuid, ${username}::text, 'user', ${passwordHash}::text, ${vaultSalt}::text,
          ${dekWrappedUser}::text, ${storedDekProof}::text,
          ${pushChannelsEnc}::text, ${locale}::text, true, now()
        FROM consumed_otp
        WHERE COALESCE(
            (SELECT value FROM system_config WHERE key = ${CONFIG_KEY_REG_ENABLED}::text LIMIT 1),
            'true'
          ) != 'false'
          AND NOT EXISTS (SELECT 1 FROM users WHERE username = ${username}::text)
        ON CONFLICT (username) DO NOTHING
        RETURNING id, username, created_at
      `,
      tx`
        INSERT INTO sessions (id, user_id, credential_version, is_locked, lock_failed_attempts, expires_at)
        SELECT ${newSessionId}::uuid, id, credential_version, true, 0, ${sessionExpiresAt}::timestamptz
        FROM users
        WHERE id = ${newUserId}::uuid
        RETURNING id
      `,
    ]);

    const regRows = txRes[1] as Array<{ value: string }>;
    const createdUsers = txRes[2] as Array<{
      id: string;
      username: string;
      created_at: string;
    }>;
    const createdSessions = txRes[3] as Array<{ id: string }>;

    if (createdUsers.length === 0 || createdSessions.length === 0) {
      if (regRows[0]?.value === "false") {
        throw new ApiError(
          isEn
            ? "New user registration has been closed by the administrator"
            : "当前已关闭新用户注册，请联系管理员开启",
          403
        );
      }
      const dup = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, username))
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
        username,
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
        username,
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
