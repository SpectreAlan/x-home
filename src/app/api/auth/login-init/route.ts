import crypto from "node:crypto";
import { and, desc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { otpChallenges, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { ensureSystemBootstrapped } from "@/lib/bootstrap";
import {
  decryptWithServerKey,
  generateNumericOtp,
  hashOtpCode,
  verifyPassword,
} from "@/lib/crypto/server-crypto";
import { sendLoginOtpViaPushDeer } from "@/lib/pushdeer";

export const dynamic = "force-dynamic";

const schema = z.object({
  username: z.string().trim().min(1, "请输入用户名"),
  password: z.string().min(1, "请输入登录密码"),
});

export const POST = withEncryptedApi({ requireAuth: false }, async ({ body }) => {
  await ensureSystemBootstrapped();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(parsed.error.issues[0]?.message || "请输入账号密码", 400);
  }

  const db = getDb();
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.username, parsed.data.username))
    .limit(1);

  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    throw new ApiError("用户名或登录密码错误", 401);
  }

  if (!user.isActive) {
    throw new ApiError("该账号已被管理员停用", 403);
  }

  const pushkey = decryptWithServerKey(user.pushdeerKeyEnc);
  if (!pushkey || !pushkey.trim()) {
    throw new ApiError(
      "该账号尚未配置 PushDeer Key（管理员请在环境变量设置 ADMIN_INIT_PUSHKEY）",
      400
    );
  }

  // Enforce 45-second cooldown to prevent PushDeer spam
  const recentCutoff = new Date(Date.now() - 45_000);
  const recentOtp = await db
    .select({ id: otpChallenges.id, createdAt: otpChallenges.createdAt })
    .from(otpChallenges)
    .where(
      and(
        eq(otpChallenges.userId, user.id),
        gt(otpChallenges.createdAt, recentCutoff)
      )
    )
    .orderBy(desc(otpChallenges.createdAt))
    .limit(1);

  if (recentOtp.length > 0) {
    const waitSec = Math.ceil(
      (recentOtp[0].createdAt.getTime() + 45_000 - Date.now()) / 1000
    );
    throw new ApiError(`验证码发送过于频繁，请 ${Math.max(1, waitSec)} 秒后重试`, 429);
  }

  const challengeId = crypto.randomUUID();
  const otpCode = generateNumericOtp(6);
  const codeHash = hashOtpCode(otpCode, challengeId);
  const expiresAt = new Date(Date.now() + 5 * 60_000);

  const pushRes = await sendLoginOtpViaPushDeer(pushkey, user.username, otpCode);
  if (!pushRes.ok) {
    throw new ApiError(
      `PushDeer 验证码发送失败：${pushRes.error || "请检查 PushKey"}`,
      502
    );
  }

  await db.insert(otpChallenges).values({
    id: challengeId,
    userId: user.id,
    codeHash,
    attempts: 0,
    expiresAt,
  });

  return {
    challengeId,
    expiresInSeconds: 300,
    maskedHint: `${pushkey.slice(0, 4)}****${pushkey.slice(-4)}`,
  };
});
