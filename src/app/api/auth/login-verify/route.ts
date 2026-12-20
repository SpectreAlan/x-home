import { and, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { otpChallenges, sessions, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { hashOtpCode, sha256Hex } from "@/lib/crypto/server-crypto";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/rate-limit";
import {
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  getSessionCookieOptions,
  signSessionToken,
} from "@/lib/session";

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
  { requireAuth: false },
  async ({ req, body, applyResponse }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "验证码格式错误", 400);
    }

    const ip = getTrustedClientIp(req);
    const ipLimit = await consumeRateLimit({
      key: `otp-verify-ip:${sha256Hex(ip)}`,
      maxRequests: 25,
      windowSeconds: 600,
    });
    if (!ipLimit.allowed) {
      throw new ApiError(
        `验证尝试过于频繁，请 ${ipLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    const db = getDb();
    const now = new Date();
    const expectedHash = hashOtpCode(parsed.data.code, parsed.data.challengeId);

    // Atomic conditional consumption: ONLY ONE concurrent request can ever delete & win
    const [consumed] = await db
      .delete(otpChallenges)
      .where(
        and(
          eq(otpChallenges.id, parsed.data.challengeId),
          eq(otpChallenges.codeHash, expectedHash),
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

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, consumed.userId))
      .limit(1);

    if (!user || !user.isActive) {
      throw new ApiError("账号不可用", 403);
    }

    // Reject OTP challenges issued prior to a password change
    if (consumed.credentialVersion !== user.credentialVersion) {
      throw new ApiError("账号密码已变更，该验证码已失效，请重新登录", 401);
    }

    const sessionExpiresAt = new Date(
      Date.now() + SESSION_MAX_AGE_SECONDS * 1000
    );

    // Create session in LOCKED state: Vault Key proof verification is mandatory before accessing protected APIs
    const [[createdSession]] = await Promise.all([
      db
        .insert(sessions)
        .values({
          userId: user.id,
          isLocked: true,
          lockFailedAttempts: 0,
          expiresAt: sessionExpiresAt,
        })
        .returning({ id: sessions.id }),
      db
        .update(users)
        .set({ lastLoginAt: now })
        .where(eq(users.id, user.id)),
    ]);

    const token = await signSessionToken({
      sid: createdSession.id,
      uid: user.id,
      username: user.username,
      role: user.role,
    });

    applyResponse((res) => {
      res.cookies.set(
        SESSION_COOKIE_NAME,
        token,
        getSessionCookieOptions(req, SESSION_MAX_AGE_SECONDS)
      );
    });

    return {
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        vaultSalt: user.vaultSalt,
        dekWrappedUser: user.dekWrappedUser,
        adminPrivateKeyEnc: user.adminPrivateKeyEnc,
        hasPushKey: true,
        needsDekProofMigration: !user.dekProofHash,
        autoLockEnabled: user.autoLockEnabled,
        autoLockMinutes: user.autoLockMinutes,
        isLocked: true,
        lockFailedAttempts: 0,
        createdAt: user.createdAt.toISOString(),
        lastLoginAt: now.toISOString(),
      },
    };
  }
);
