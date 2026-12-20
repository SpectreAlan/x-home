import crypto from "node:crypto";
import { eq } from "drizzle-orm";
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
  sendLoginOtpViaPushDeer,
  sendSuspiciousLoginAlertViaPushDeer,
} from "@/lib/pushdeer";
import {
  consumeRateLimit,
  getRateLimitState,
  getTrustedClientIp,
} from "@/lib/rate-limit";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

// Constant-time dummy scrypt hash used when username does not exist to mitigate timing enumeration
const DUMMY_SCRYPT_HASH =
  "scrypt:0123456789abcdef0123456789abcdef:4c3c1b0a5e9f8d7c6b5a4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b";

const ACCOUNT_FAIL_WINDOW_SECONDS = 900; // 15 minutes
const ACCOUNT_ALERT_WARN_THRESHOLD = 5;
const ACCOUNT_CIRCUIT_BREAKER_THRESHOLD = 15;
const ALERT_COOLDOWN_SECONDS = 1800; // 30 minutes per alert stage

const schema = z.object({
  username: z.string().trim().min(1, "请输入用户名").max(64),
  password: z.string().min(1, "请输入登录密码").max(128),
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "请输入账号密码", 400);
    }

    const ip = getTrustedClientIp(req);
    const ipHash = sha256Hex(ip);
    const unameHash = sha256Hex(parsed.data.username.toLowerCase());
    const acctFailKey = `login-fail-acct:${unameHash}`;

    // Read current distributed failure risk level for this username without mutating counters
    const acctFailState = await getRateLimitState(acctFailKey);
    // Tighten per-(IP, username) budget dynamically when account is under distributed guessing
    const pairMax = acctFailState.count >= ACCOUNT_ALERT_WARN_THRESHOLD ? 4 : 8;

    const pairLimit = await consumeRateLimit({
      key: `login-pair:${ipHash}:${unameHash}`,
      maxRequests: pairMax,
      windowSeconds: 600,
    });
    if (!pairLimit.allowed) {
      throw new ApiError(
        `当前来源对该账号尝试过于频繁，请 ${pairLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.username, parsed.data.username))
      .limit(1);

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

      // Send throttled PushDeer security alert AFTER response flushes (zero timing side-channel)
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
            const pushkey = decryptWithServerKey(targetPushEnc);
            if (!pushkey || !pushkey.trim()) return;
            await sendSuspiciousLoginAlertViaPushDeer(pushkey, {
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

    const pushkey = decryptWithServerKey(user.pushdeerKeyEnc);
    if (!pushkey || !pushkey.trim()) {
      throw new ApiError(
        "该账号尚未配置 PushDeer Key（管理员请在环境变量设置 ADMIN_INIT_PUSHKEY）",
        400
      );
    }

    const cooldownRes = await consumeRateLimit({
      key: `otp-cool:${user.id}`,
      maxRequests: 1,
      windowSeconds: 45,
    });
    if (!cooldownRes.allowed) {
      throw new ApiError(
        `验证码发送过于频繁，请 ${cooldownRes.retryAfterSeconds} 秒后重试`,
        429
      );
    }

    const challengeId = crypto.randomUUID();
    const otpCode = generateNumericOtp(6);
    const codeHash = hashOtpCode(otpCode, challengeId);
    const expiresAtIso = new Date(Date.now() + 5 * 60_000).toISOString();
    const expectedCredVersion = user.credentialVersion;

    const pushRes = await sendLoginOtpViaPushDeer(pushkey, user.username, otpCode);
    if (!pushRes.ok) {
      throw new ApiError(
        `PushDeer 验证码发送失败：${pushRes.error || "请检查 PushKey"}`,
        502
      );
    }

    const neonSql = getNeonSql();
    const inserted = (await neonSql`
      INSERT INTO otp_challenges (id, user_id, code_hash, credential_version, attempts, expires_at)
      SELECT ${challengeId}::uuid, ${user.id}::uuid, ${codeHash}::text, ${expectedCredVersion}::int, 0, ${expiresAtIso}::timestamptz
      WHERE EXISTS (
        SELECT 1 FROM users
        WHERE id = ${user.id}::uuid
          AND is_active = true
          AND deleting_at IS NULL
          AND credential_version = ${expectedCredVersion}::int
      )
      RETURNING id
    `) as Array<{ id: string }>;

    if (inserted.length === 0) {
      throw new ApiError("账号安全设置刚发生变更，请重新发起登录", 409);
    }

    return {
      challengeId,
      expiresInSeconds: 300,
      maskedHint: `${pushkey.slice(0, 4)}****${pushkey.slice(-4)}`,
    };
  }
);
