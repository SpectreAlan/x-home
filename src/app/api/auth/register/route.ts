import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getSystemPublicConfig } from "@/lib/bootstrap";
import { encryptWithServerKey, hashPassword } from "@/lib/crypto/server-crypto";

export const dynamic = "force-dynamic";

const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, "用户名至少 3 个字符")
    .max(32, "用户名最多 32 个字符")
    .regex(/^[a-zA-Z0-9_-]+$/, "用户名仅支持字母、数字、下划线和连字符"),
  password: z.string().min(8, "登录密码至少 8 位").max(128),
  vaultSalt: z.string().min(8),
  dekWrappedUser: z.string().min(20),
  dekWrappedAdmin: z.string().min(20),
  dekProofHash: z.string().min(32).max(128).optional(),
  pushdeerKey: z.string().trim().min(6, "请绑定有效的 PushDeer Key").max(200),
});

export const POST = withEncryptedApi({ requireAuth: false }, async ({ body }) => {
  const cfg = await getSystemPublicConfig();
  if (!cfg.registrationEnabled) {
    throw new ApiError("当前已关闭新用户注册，请联系管理员开启", 403);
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

  const [created] = await db
    .insert(users)
    .values({
      username,
      role: "user",
      passwordHash: hashPassword(password),
      vaultSalt,
      dekWrappedUser,
      dekWrappedAdmin,
      dekProofHash: dekProofHash || null,
      pushdeerKeyEnc: encryptWithServerKey(pushdeerKey),
      isActive: true,
    })
    .returning({ id: users.id, username: users.username });

  return {
    id: created.id,
    username: created.username,
  };
});
