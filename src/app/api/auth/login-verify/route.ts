import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { otpChallenges, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { hashOtpCode } from "@/lib/crypto/server-crypto";
import {
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  signSessionToken,
} from "@/lib/session";

export const dynamic = "force-dynamic";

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

    const db = getDb();
    const [challenge] = await db
      .select()
      .from(otpChallenges)
      .where(eq(otpChallenges.id, parsed.data.challengeId))
      .limit(1);

    if (!challenge) {
      throw new ApiError("验证会话不存在或已失效，请重新获取验证码", 400);
    }

    if (challenge.expiresAt.getTime() < Date.now()) {
      await db.delete(otpChallenges).where(eq(otpChallenges.id, challenge.id));
      throw new ApiError("验证码已过期，请重新获取", 400);
    }

    if (challenge.attempts >= 5) {
      await db.delete(otpChallenges).where(eq(otpChallenges.id, challenge.id));
      throw new ApiError("错误次数过多，验证码已作废，请重新获取", 429);
    }

    const expectedHash = hashOtpCode(parsed.data.code, challenge.id);
    const valid = crypto.timingSafeEqual(
      Buffer.from(expectedHash, "hex"),
      Buffer.from(challenge.codeHash, "hex")
    );

    if (!valid) {
      await db
        .update(otpChallenges)
        .set({ attempts: challenge.attempts + 1 })
        .where(eq(otpChallenges.id, challenge.id));
      throw new ApiError(
        `验证码错误（还可重试 ${Math.max(0, 4 - challenge.attempts)} 次）`,
        401
      );
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, challenge.userId))
      .limit(1);

    if (!user || !user.isActive) {
      throw new ApiError("账号不可用", 403);
    }

    // Consume OTP, reset lock state & update last login
    await Promise.all([
      db.delete(otpChallenges).where(eq(otpChallenges.id, challenge.id)),
      db
        .update(users)
        .set({
          lastLoginAt: new Date(),
          isLocked: false,
          lockFailedAttempts: 0,
        })
        .where(eq(users.id, user.id)),
    ]);

    const token = await signSessionToken({
      uid: user.id,
      username: user.username,
      role: user.role,
    });

    const isHttps =
      req.headers.get("x-forwarded-proto") === "https" ||
      req.nextUrl.protocol === "https:";

    applyResponse((res) => {
      res.cookies.set(SESSION_COOKIE_NAME, token, {
        httpOnly: true,
        secure: isHttps,
        sameSite: "lax",
        path: "/",
        maxAge: SESSION_MAX_AGE_SECONDS,
      });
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
        autoLockEnabled: user.autoLockEnabled,
        autoLockMinutes: user.autoLockMinutes,
        isLocked: false,
        lockFailedAttempts: 0,
        createdAt: user.createdAt.toISOString(),
        lastLoginAt: new Date().toISOString(),
      },
    };
  }
);
