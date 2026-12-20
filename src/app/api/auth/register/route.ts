import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getSystemPublicConfig } from "@/lib/bootstrap";
import {
  encryptWithServerKey,
  hashPasswordAsync,
  sha256Hex,
} from "@/lib/crypto/server-crypto";
import { sendPushDeerMessage } from "@/lib/pushdeer";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, "用户名至少 3 个字符")
    .max(32, "用户名最多 32 个字符")
    .regex(/^[a-zA-Z0-9_-]+$/, "用户名仅支持字母、数字、下划线和连字符"),
  password: z.string().min(8, "登录密码至少 8 位").max(128),
  vaultSalt: z.string().min(8).max(64),
  dekWrappedUser: z.string().min(20).max(512),
  dekWrappedAdmin: z.string().min(20).max(1024),
  dekProofHash: z
    .string()
    .min(40, "缺少有效的密钥校验摘要")
    .max(128)
    .regex(BASE64_REGEX, "密钥校验摘要格式无效"),
  pushdeerKey: z.string().trim().min(6, "请绑定有效的 PushDeer Key").max(200),
});

export const POST = withEncryptedApi(
  {
    requireAuth: false,
    sharedIngressLimit: {
      keyPrefix: "register-ingress",
      maxPerIp: 10,
      maxGlobal: 60,
      windowSeconds: 3600,
    },
  },
  async ({ req, body }) => {
    const cfg = await getSystemPublicConfig();
    if (!cfg.registrationEnabled) {
      throw new ApiError("当前已关闭新用户注册，请联系管理员开启", 403);
    }

    const ip = getTrustedClientIp(req);
    const ipLimit = await consumeRateLimit({
      key: `register-ip:${sha256Hex(ip)}`,
      maxRequests: 5,
      windowSeconds: 3600,
    });
    if (!ipLimit.allowed) {
      throw new ApiError(
        `注册请求过于频繁，请 ${ipLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "注册信息有误", 400);
    }

    const {
      username,
      password,
      vaultSalt,
      dekWrappedUser,
      dekWrappedAdmin,
      dekProofHash,
      pushdeerKey,
    } = parsed.data;

    const db = getDb();
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);

    if (existing.length > 0) {
      throw new ApiError("该用户名已被占用", 409);
    }

    // Server-side PushDeer verification before creating the account (prevents binding an unreachable Key
    // that would permanently lock the user out of 2FA login!), rate-limited per key hash to prevent spam abuse.
    const keyHash = sha256Hex(pushdeerKey);
    const keyLimit = await consumeRateLimit({
      key: `reg-push-key:${keyHash}`,
      maxRequests: 3,
      windowSeconds: 600,
    });
    if (!keyLimit.allowed) {
      throw new ApiError(
        `该 PushDeer Key 验证过于频繁，请 ${keyLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    const pushVerify = await sendPushDeerMessage(
      pushdeerKey,
      "xHome 注册绑定验证成功",
      `欢迎注册 xHome！账号 **${username}** 已成功绑定此 PushDeer 设备用于接收登录二次验证码。`
    );
    if (!pushVerify.ok) {
      throw new ApiError(
        `PushDeer Key 验证失败：${pushVerify.error || "请确认 Key 有效且设备在线"}`,
        400
      );
    }

    const passwordHash = await hashPasswordAsync(password);
    const [created] = await db
      .insert(users)
      .values({
        username,
        role: "user",
        passwordHash,
        vaultSalt,
        dekWrappedUser,
        dekWrappedAdmin,
        dekProofHash,
        pushdeerKeyEnc: encryptWithServerKey(pushdeerKey),
        isActive: true,
      })
      .returning({ id: users.id, username: users.username });

    return {
      id: created.id,
      username: created.username,
    };
  }
);
