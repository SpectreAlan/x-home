import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { CONFIG_KEY_REG_ENABLED, getSystemPublicConfig } from "@/lib/bootstrap";
import {
  encryptWithServerKey,
  hashDekProofForStorage,
  hashPasswordAsync,
  sha256Hex,
} from "@/lib/crypto/server-crypto";
import { isValidStrictVaultSalt } from "@/lib/crypto/vault";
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
  vaultSalt: z
    .string()
    .min(20)
    .max(96)
    .refine(
      (v) => isValidStrictVaultSalt(v),
      "KDF 参数必须为标准 PBKDF2-SHA256 且 ≥600,000 次迭代与 16 字节随机盐"
    ),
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
    requireBotId: true,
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
    const storedDekProof = hashDekProofForStorage(dekProofHash);
    const pushdeerKeyEnc = encryptWithServerKey(pushdeerKey);

    // Atomic conditional insert: re-checks `registration_enabled` at commit time (eliminates TOCTOU
    // after PushDeer network latency) and guards duplicate username cleanly with 409 instead of PG 23505 500.
    const neonSql = getNeonSql();
    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`register-user:${username.toLowerCase()}`}))`,
      tx`SELECT value FROM system_config WHERE key = ${CONFIG_KEY_REG_ENABLED}::text LIMIT 1`,
      tx`
        INSERT INTO users (
          username, role, password_hash, vault_salt,
          dek_wrapped_user, dek_wrapped_admin, dek_proof_hash,
          pushdeer_key_enc, is_active
        )
        SELECT
          ${username}::text, 'user', ${passwordHash}::text, ${vaultSalt}::text,
          ${dekWrappedUser}::text, ${dekWrappedAdmin}::text, ${storedDekProof}::text,
          ${pushdeerKeyEnc}::text, true
        WHERE COALESCE(
            (SELECT value FROM system_config WHERE key = ${CONFIG_KEY_REG_ENABLED}::text LIMIT 1),
            'true'
          ) != 'false'
          AND NOT EXISTS (SELECT 1 FROM users WHERE username = ${username}::text)
        ON CONFLICT (username) DO NOTHING
        RETURNING id, username
      `,
    ]);

    const regRow = (txRes[1] as Array<{ value: string }>)[0];
    const inserted = txRes[2] as Array<{ id: string; username: string }>;

    if (inserted.length === 0) {
      if (regRow?.value === "false") {
        throw new ApiError("当前已关闭新用户注册，请联系管理员开启", 403);
      }
      throw new ApiError("该用户名已被占用", 409);
    }

    const created = inserted[0];
    return {
      id: created.id,
      username: created.username,
    };
  }
);
