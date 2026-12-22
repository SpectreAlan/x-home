import crypto from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { ensureSystemBootstrapped } from "@/lib/bootstrap";
import {
  decryptWithServerKey,
  generateNumericOtp,
  hashOtpCode,
  sha256Hex,
  verifyPasswordAsync,
} from "@/lib/crypto/server-crypto";
import {
  PUSH_PROVIDER_META,
  parseStoredPushChannels,
  sendLoginOtpViaChannel,
  sendSuspiciousLoginAlert,
  sortPushChannelsDefaultFirst,
  toPublicPushChannel,
  toPublicPushChannels,
  type StoredPushChannel,
} from "@/lib/push";
import {
  consumeRateLimit,
  getRateLimitState,
  getTrustedClientIp,
} from "@/lib/rate-limit";
import {
  OTP_SELECT_TOKEN_MAX_AGE_SECONDS,
  signOtpSelectToken,
  verifyOtpSelectToken,
} from "@/lib/session";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

// Constant-time dummy scrypt hash used when username does not exist to mitigate timing enumeration
const DUMMY_SCRYPT_HASH =
  "scrypt:0123456789abcdef0123456789abcdef:4c3c1b0a5e9f8d7c6b5a4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b";

const ACCOUNT_FAIL_WINDOW_SECONDS = 900; // 15 minutes
const ACCOUNT_ALERT_WARN_THRESHOLD = 5;
const ACCOUNT_CIRCUIT_BREAKER_THRESHOLD = 15;
const ALERT_COOLDOWN_SECONDS = 1800; // 30 minutes per alert stage
const OTP_COOLDOWN_SECONDS = 45;

const authenticateSchema = z.object({
  action: z.literal("authenticate").optional(),
  username: z.string().trim().min(1, "请输入账号或绑定邮箱").max(120),
  password: z.string().min(1, "请输入登录密码").max(128),
});

const sendOtpSchema = z.object({
  action: z.literal("send-otp"),
  selectionToken: z.string().min(20, "验证会话已过期，请返回重新输入账号密码").max(512),
  channelId: z.string().trim().min(1, "请选择接收验证码的推送渠道").max(64),
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function dispatchOtpAndPersistChallenge(params: {
  userId: string;
  username: string;
  credentialVersion: number;
  targetChannel: StoredPushChannel;
  allChannels: StoredPushChannel[];
  selectionToken: string;
}) {
  const {
    userId,
    username,
    credentialVersion,
    targetChannel,
    allChannels,
    selectionToken,
  } = params;

  // Check active success cooldown BEFORE sending so failed delivery on one channel
  // does not lock the user out from immediately switching to a backup channel.
  const coolState = await getRateLimitState(`otp-cool:${userId}`);
  if (coolState.count >= 1 && coolState.retryAfterSeconds > 0) {
    throw new ApiError(
      `验证码发送过于频繁，请 ${coolState.retryAfterSeconds} 秒后重试`,
      429
    );
  }

  // Hard cap total outbound send attempts (including failures) to prevent relay spam
  const tryLimit = await consumeRateLimit({
    key: `otp-try:${userId}`,
    maxRequests: 3,
    windowSeconds: 60,
  });
  if (!tryLimit.allowed) {
    throw new ApiError(
      `验证码请求过于频繁，请 ${tryLimit.retryAfterSeconds} 秒后重试`,
      429
    );
  }

  const challengeId = crypto.randomUUID();
  const otpCode = generateNumericOtp(6);
  const codeHash = hashOtpCode(otpCode, challengeId);
  const expiresAtIso = new Date(Date.now() + 5 * 60_000).toISOString();

  const providerName = PUSH_PROVIDER_META[targetChannel.config.type].name;
  const pushRes = await sendLoginOtpViaChannel(
    targetChannel,
    username,
    otpCode
  );
  if (!pushRes.ok) {
    throw new ApiError(
      `${providerName} 验证码发送失败：${pushRes.error || "请检查推送渠道配置或切换其他渠道"}`,
      502
    );
  }

  // Record 45s resend cooldown only once a channel actually succeeded
  await consumeRateLimit({
    key: `otp-cool:${userId}`,
    maxRequests: 1,
    windowSeconds: OTP_COOLDOWN_SECONDS,
  }).catch(() => {});

  const neonSql = getNeonSql();
  const inserted = (await neonSql`
    INSERT INTO otp_challenges (id, user_id, code_hash, credential_version, attempts, expires_at)
    SELECT ${challengeId}::uuid, ${userId}::uuid, ${codeHash}::text, ${credentialVersion}::int, 0, ${expiresAtIso}::timestamptz
    WHERE EXISTS (
      SELECT 1 FROM users
      WHERE id = ${userId}::uuid
        AND is_active = true
        AND deleting_at IS NULL
        AND credential_version = ${credentialVersion}::int
    )
    RETURNING id
  `) as Array<{ id: string }>;

  if (inserted.length === 0) {
    throw new ApiError("账号安全设置刚发生变更，请重新发起登录", 409);
  }

  const selectedPublic = toPublicPushChannel(targetChannel);
  return {
    status: "otp_sent" as const,
    challengeId,
    expiresInSeconds: 300,
    maskedHint: selectedPublic.maskedHint,
    selectedChannel: selectedPublic,
    channels: toPublicPushChannels(allChannels),
    selectionToken,
  };
}

export const POST = withEncryptedApi(
  {
    requireAuth: false,
    requireBotId: true,
    allowTrustedDeviceBypassIngress: true,
    // Per-IP checked FIRST before global so a single abusive IP cannot drain global login capacity;
    // verified trusted devices use an isolated per-uid bucket so anonymous floods cannot lock out the owner.
    sharedIngressLimit: {
      keyPrefix: "login-init",
      maxPerIp: 15,
      maxGlobal: 120,
      windowSeconds: 600,
    },
  },
  async ({ req, body, trustedDevice }) => {
    await ensureSystemBootstrapped();

    const maybeAction =
      body && typeof body === "object"
        ? (body as { action?: unknown }).action
        : undefined;

    // Branch B: Authenticated user (holding short-lived HMAC selectionToken) picked a push channel
    if (maybeAction === "send-otp") {
      const parsedSend = sendOtpSchema.safeParse(body);
      if (!parsedSend.success) {
        throw new ApiError(
          parsedSend.error.issues[0]?.message || "请选择有效的推送渠道",
          400
        );
      }

      const tokenPayload = await verifyOtpSelectToken(
        parsedSend.data.selectionToken
      );
      if (!tokenPayload) {
        throw new ApiError("登录验证会话已过期，请返回重新输入账号密码", 401);
      }

      const db = getDb();
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, normalizeUuid(tokenPayload.uid)))
        .limit(1);

      if (
        !user ||
        !user.isActive ||
        user.deletingAt ||
        user.credentialVersion !== tokenPayload.cv
      ) {
        throw new ApiError("账号状态或安全设置已变更，请返回重新登录", 401);
      }

      const channels = sortPushChannelsDefaultFirst(
        parseStoredPushChannels(decryptWithServerKey(user.pushdeerKeyEnc))
      );
      const targetChannel = channels.find(
        (c) => c.id === parsedSend.data.channelId
      );
      if (!targetChannel) {
        throw new ApiError("所选推送渠道不存在，请返回重新登录", 400);
      }

      return dispatchOtpAndPersistChallenge({
        userId: user.id,
        username: user.username,
        credentialVersion: user.credentialVersion,
        targetChannel,
        allChannels: channels,
        selectionToken: parsedSend.data.selectionToken,
      });
    }

    // Branch A: Step 1 — verify username & password first (strict anti-enumeration)
    const parsed = authenticateSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "请输入账号密码", 400);
    }

    const ip = getTrustedClientIp(req);
    const ipHash = sha256Hex(ip);
    const identifier = parsed.data.username.trim();
    const isEmailLogin = identifier.includes("@");
    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(
        isEmailLogin
          ? eq(users.email, identifier.toLowerCase())
          : sql`lower(${users.username}) = lower(${identifier})`
      )
      .limit(1);

    // Unify brute-force accounting per canonical `user.id` when the account exists so trying
    // both username AND bound email shares ONE circuit-breaker budget (while nonexistent inputs
    // use an indistinguishable hashed identifier bucket to preserve anti-enumeration).
    const canonicalIdentityKey = user
      ? `uid:${normalizeUuid(user.id)}`
      : `raw:${sha256Hex(identifier.toLowerCase())}`;
    const acctFailKey = `login-fail-acct:${sha256Hex(canonicalIdentityKey)}`;

    // Read current distributed failure risk level without mutating counters
    const acctFailState = await getRateLimitState(acctFailKey);
    // Tighten per-(IP, account) budget dynamically when account is under distributed guessing
    const pairMax = acctFailState.count >= ACCOUNT_ALERT_WARN_THRESHOLD ? 4 : 8;

    const pairLimit = await consumeRateLimit({
      key: `login-pair:${ipHash}:${sha256Hex(canonicalIdentityKey)}`,
      maxRequests: pairMax,
      windowSeconds: 600,
    });
    if (!pairLimit.allowed) {
      throw new ApiError(
        `当前来源对该账号尝试过于频繁，请 ${pairLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    const isTrustedDeviceForUser = Boolean(
      user &&
        trustedDevice &&
        normalizeUuid(trustedDevice.uid) === normalizeUuid(user.id) &&
        trustedDevice.cv === user.credentialVersion
    );

    // Account-level circuit breaker against distributed random-IP stuffing:
    // - Untrusted devices are hard-blocked BEFORE scrypt once 15 failures accumulate in 15 min
    //   (identically for existing and nonexistent usernames to avoid username enumeration).
    // - Owner's verified trusted device (bound to uid + credentialVersion) bypasses lockout.
    if (
      acctFailState.count >= ACCOUNT_CIRCUIT_BREAKER_THRESHOLD &&
      !isTrustedDeviceForUser
    ) {
      throw new ApiError(
        `当前账号异常登录尝试过多，已触发安全保护，请 ${acctFailState.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    // Always run scrypt even for nonexistent usernames to mitigate timing-based username enumeration
    const hashToCheck = user ? user.passwordHash : DUMMY_SCRYPT_HASH;
    const scryptMatch = await verifyPasswordAsync(
      parsed.data.password,
      hashToCheck
    );
    const passwordValid = Boolean(user && scryptMatch);

    if (!user || !passwordValid) {
      const failState = await consumeRateLimit({
        key: acctFailKey,
        maxRequests: ACCOUNT_CIRCUIT_BREAKER_THRESHOLD,
        windowSeconds: ACCOUNT_FAIL_WINDOW_SECONDS,
      }).catch(() => ({
        allowed: acctFailState.count + 1 <= ACCOUNT_CIRCUIT_BREAKER_THRESHOLD,
        count: acctFailState.count + 1,
        retryAfterSeconds: ACCOUNT_FAIL_WINDOW_SECONDS,
      }));

      // Send throttled security alert AFTER response flushes (zero timing side-channel)
      if (
        user &&
        user.isActive &&
        !user.deletingAt &&
        failState.count >= ACCOUNT_ALERT_WARN_THRESHOLD
      ) {
        const circuitBreakerTriggered =
          failState.count >= ACCOUNT_CIRCUIT_BREAKER_THRESHOLD;
        const alertStage = circuitBreakerTriggered ? "trip" : "warn";
        const targetUserId = user.id;
        const targetUsername = user.username;
        const targetPushEnc = user.pushdeerKeyEnc;
        const failedCount = failState.count;

        after(async () => {
          try {
            const alertCooldown = await consumeRateLimit({
              key: `login-alert-${alertStage}:${targetUserId}`,
              maxRequests: 1,
              windowSeconds: ALERT_COOLDOWN_SECONDS,
            });
            if (!alertCooldown.allowed) return;
            const channels = parseStoredPushChannels(
              decryptWithServerKey(targetPushEnc)
            );
            if (channels.length === 0) return;
            await sendSuspiciousLoginAlert(channels, {
              username: targetUsername,
              failedCount,
              windowMinutes: Math.round(ACCOUNT_FAIL_WINDOW_SECONDS / 60),
              clientIp: ip,
              circuitBreakerTriggered,
            });
          } catch {
            // Never let background alert errors surface or disrupt request lifecycle
          }
        });
      }

      // Progressive backoff on repeated wrong guesses
      if (failState.count >= ACCOUNT_ALERT_WARN_THRESHOLD) {
        const delayMs = Math.min(
          1200,
          (failState.count - (ACCOUNT_ALERT_WARN_THRESHOLD - 1)) * 120
        );
        await sleep(delayMs);
      }

      throw new ApiError("用户名或登录密码错误", 401);
    }

    if (!user.isActive || user.deletingAt) {
      throw new ApiError("该账号已被管理员停用", 403);
    }

    const channels = sortPushChannelsDefaultFirst(
      parseStoredPushChannels(decryptWithServerKey(user.pushdeerKeyEnc))
    );
    if (channels.length === 0) {
      throw new ApiError(
        "该账号尚未配置验证码推送渠道（管理员请在环境变量设置 ADMIN_INIT_PUSHKEY）",
        400
      );
    }

    const selectionToken = await signOtpSelectToken({
      uid: user.id,
      cv: user.credentialVersion,
    });

    // If user configured multiple push channels, present the sanitized channel list for free choice
    if (channels.length > 1) {
      return {
        status: "select_channel" as const,
        expiresInSeconds: OTP_SELECT_TOKEN_MAX_AGE_SECONDS,
        selectionToken,
        channels: toPublicPushChannels(channels),
      };
    }

    // Single push channel configured -> dispatch OTP immediately for zero extra clicks
    return dispatchOtpAndPersistChallenge({
      userId: user.id,
      username: user.username,
      credentialVersion: user.credentialVersion,
      targetChannel: channels[0],
      allChannels: channels,
      selectionToken,
    });
  }
);
