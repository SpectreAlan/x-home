import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { otpChallenges, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { ensureSystemBootstrapped } from "@/lib/bootstrap";
import {
  decryptWithServerKey,
  generateNumericOtp,
  hashOtpCode,
  sha256Hex,
  verifyPasswordAsync,
} from "@/lib/crypto/server-crypto";
import { sendLoginOtpViaPushDeer } from "@/lib/pushdeer";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  username: z.string().trim().min(1, "请输入用户名").max(64),
  password: z.string().min(1, "请输入登录密码").max(128),
});

export const POST = withEncryptedApi(
  { requireAuth: false },
  async ({ req, body }) => {
    await ensureSystemBootstrapped();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "请输入账号密码", 400);
    }

    const ip = getTrustedClientIp(req);
    const unameLower = parsed.data.username.toLowerCase();

    // Multi-dimensional rate limit BEFORE expensive scrypt verification
    const [ipLimit, userLimit, globalLimit] = await Promise.all([
      consumeRateLimit({
        key: `login-ip:${sha256Hex(ip)}`,
        maxRequests: 15,
        windowSeconds: 600,
      }),
      consumeRateLimit({
        key: `login-user:${sha256Hex(unameLower)}`,
        maxRequests: 8,
        windowSeconds: 600,
      }),
      consumeRateLimit({
        key: "login-global",
        maxRequests: 120,
        windowSeconds: 60,
      }),
    ]);

    if (!ipLimit.allowed || !userLimit.allowed || !globalLimit.allowed) {
      const wait = Math.max(
        ipLimit.retryAfterSeconds,
        userLimit.retryAfterSeconds,
        globalLimit.retryAfterSeconds
      );
      throw new ApiError(`登录尝试过于频繁，请 ${wait} 秒后再试`, 429);
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.username, parsed.data.username))
      .limit(1);

    const passwordValid = user
      ? await verifyPasswordAsync(parsed.data.password, user.passwordHash)
      : false;

    if (!user || !passwordValid) {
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

    // Atomic 45-second push cooldown reservation prevents concurrent duplicate pushes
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
      credentialVersion: user.credentialVersion,
      attempts: 0,
      expiresAt,
    });

    return {
      challengeId,
      expiresInSeconds: 300,
      maskedHint: `${pushkey.slice(0, 4)}****${pushkey.slice(-4)}`,
    };
  }
);
