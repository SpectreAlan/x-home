import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { otpChallenges, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  decryptWithServerKey,
  getCandidateOtpHashes,
} from "@/lib/crypto/server-crypto";
import { normalizeLocale } from "@/lib/i18n/types";
import { parseStoredPushChannels, toPublicPushChannels } from "@/lib/push";
import {
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  TRUSTED_DEVICE_COOKIE_NAME,
  TRUSTED_DEVICE_MAX_AGE_SECONDS,
  getSessionCookieOptions,
  getTrustedDeviceCookieOptions,
  signSessionToken,
  signTrustedDeviceToken,
} from "@/lib/session";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_OTP_ATTEMPTS = 5;

const schema = z.object({
  challengeId: z.string().uuid("无效的验证会话"),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "请输入 6 位数字验证码"),
});

export const POST = withEncryptedApi(
  {
    requireAuth: false,
    requireBotId: true,
    allowTrustedDeviceBypassIngress: true,
    // Shared rate limit runs BEFORE decryption & nonce persistence
    sharedIngressLimit: {
      keyPrefix: "otp-verify",
      maxPerIp: 25,
      maxGlobal: 200,
      windowSeconds: 600,
    },
  },
  async ({ req, body, applyResponse }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "验证码格式错误", 400);
    }

    const db = getDb();
    const now = new Date();
    const candidateHashes = getCandidateOtpHashes(
      parsed.data.code,
      parsed.data.challengeId
    );

    const [consumed] = await db
      .delete(otpChallenges)
      .where(
        and(
          eq(otpChallenges.id, parsed.data.challengeId),
          inArray(otpChallenges.codeHash, candidateHashes),
          lt(otpChallenges.attempts, MAX_OTP_ATTEMPTS),
          gt(otpChallenges.expiresAt, now)
        )
      )
      .returning({
        userId: otpChallenges.userId,
        credentialVersion: otpChallenges.credentialVersion,
      });

    if (!consumed) {
      const [failedRow] = await db
        .update(otpChallenges)
        .set({ attempts: sql`${otpChallenges.attempts} + 1` })
        .where(
          and(
            eq(otpChallenges.id, parsed.data.challengeId),
            gt(otpChallenges.expiresAt, now)
          )
        )
        .returning({ id: otpChallenges.id, attempts: otpChallenges.attempts });

      if (!failedRow) {
        await db
          .delete(otpChallenges)
          .where(eq(otpChallenges.id, parsed.data.challengeId))
          .catch(() => {});
        throw new ApiError("验证会话不存在或已过期，请重新获取验证码", 400);
      }

      if (failedRow.attempts >= MAX_OTP_ATTEMPTS) {
        await db
          .delete(otpChallenges)
          .where(eq(otpChallenges.id, failedRow.id));
        throw new ApiError("错误次数过多，验证码已作废，请重新获取", 429);
      }

      throw new ApiError(
        `验证码错误（还可重试 ${Math.max(0, MAX_OTP_ATTEMPTS - failedRow.attempts)} 次）`,
        401
      );
    }

    const sessionExpiresAt = new Date(
      Date.now() + SESSION_MAX_AGE_SECONDS * 1000
    ).toISOString();

    // Atomic conditional session insert serialized under `user-sec` lock:
    // binds session.credential_version to users.credential_version & rejects disabled/deleting accounts!
    const normUserId = normalizeUuid(consumed.userId);
    const neonSql = getNeonSql();
    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${normUserId}`}))`,
      tx`
        INSERT INTO sessions (user_id, credential_version, is_locked, lock_failed_attempts, expires_at)
        SELECT id, credential_version, true, 0, ${sessionExpiresAt}::timestamptz
        FROM users
        WHERE id = ${normUserId}::uuid
          AND is_active = true
          AND deleting_at IS NULL
          AND credential_version = ${consumed.credentialVersion}::int
        RETURNING id
      `,
      tx`
        UPDATE users
        SET last_login_at = now()
        WHERE id = ${normUserId}::uuid
          AND is_active = true
          AND deleting_at IS NULL
          AND credential_version = ${consumed.credentialVersion}::int
      `,
    ]);

    const createdSessions = txRes[1] as Array<{ id: string }>;
    if (createdSessions.length === 0) {
      throw new ApiError(
        "账号状态或登录密码已变更，该验证码已失效，请重新登录",
        401
      );
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, consumed.userId))
      .limit(1);

    if (!user) {
      throw new ApiError("账号不可用", 403);
    }

    const [token, trustedDeviceToken] = await Promise.all([
      signSessionToken({
        sid: createdSessions[0].id,
        uid: user.id,
        username: user.username,
        role: user.role,
      }),
      signTrustedDeviceToken({
        uid: user.id,
        cv: user.credentialVersion,
      }),
    ]);

    applyResponse((res) => {
      res.cookies.set(
        SESSION_COOKIE_NAME,
        token,
        getSessionCookieOptions(req, SESSION_MAX_AGE_SECONDS)
      );
      res.cookies.set(
        TRUSTED_DEVICE_COOKIE_NAME,
        trustedDeviceToken,
        getTrustedDeviceCookieOptions(req, TRUSTED_DEVICE_MAX_AGE_SECONDS)
      );
    });

    let pushChannels = [] as ReturnType<typeof toPublicPushChannels>;
    try {
      const parsedChannels = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      pushChannels = toPublicPushChannels(parsedChannels, {
        includeServerUrl: true,
      });
    } catch {
      pushChannels = [];
    }

    return {
      user: {
        id: user.id,
        username: user.username,
        email: user.email ?? null,
        usernameChangedAt: user.usernameChangedAt?.toISOString() ?? null,
        role: user.role,
        vaultSalt: user.vaultSalt,
        dekWrappedUser: user.dekWrappedUser,
        hasPushKey: pushChannels.length > 0,
        pushChannels,
        autoLockEnabled: user.autoLockEnabled,
        autoLockMinutes: user.autoLockMinutes,
        locale: normalizeLocale(user.locale),
        reminderSoundEnabled: user.reminderSoundEnabled,
        reminderPushEnabled: user.reminderPushEnabled,
        reminderPushMode:
          user.reminderPushMode === "selected" ? "selected" : "all",
        reminderPushChannelIds: Array.isArray(user.reminderPushChannelIds)
          ? user.reminderPushChannelIds
          : [],
        isLocked: true,
        lockFailedAttempts: 0,
        createdAt: user.createdAt.toISOString(),
        lastLoginAt: now.toISOString(),
      },
    };
  }
);
