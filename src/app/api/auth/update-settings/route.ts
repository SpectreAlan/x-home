import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  encryptWithServerKey,
  hashPassword,
  verifyPassword,
} from "@/lib/crypto/server-crypto";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update-pushdeer"),
    pushdeerKey: z.string().trim().min(6, "PushDeer Key 长度无效").max(200),
  }),
  z.object({
    action: z.literal("update-password"),
    currentPassword: z.string().min(1, "请输入当前密码"),
    newPassword: z.string().min(8, "新密码至少 8 位").max(128),
  }),
  z.object({
    action: z.literal("update-auto-lock"),
    autoLockEnabled: z.boolean(),
    autoLockMinutes: z.number().int().min(1, "最少 1 分钟").max(1440, "最多 1440 分钟"),
  }),
]);

export const POST = withEncryptedApi(
  { requireAuth: true },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, session!.uid))
      .limit(1);

    if (!user) {
      throw new ApiError("用户不存在", 404);
    }

    if (parsed.data.action === "update-pushdeer") {
      await db
        .update(users)
        .set({ pushdeerKeyEnc: encryptWithServerKey(parsed.data.pushdeerKey) })
        .where(eq(users.id, user.id));
      return { updated: true };
    }

    if (parsed.data.action === "update-auto-lock") {
      await db
        .update(users)
        .set({
          autoLockEnabled: parsed.data.autoLockEnabled,
          autoLockMinutes: parsed.data.autoLockMinutes,
        })
        .where(eq(users.id, user.id));
      return {
        updated: true,
        autoLockEnabled: parsed.data.autoLockEnabled,
        autoLockMinutes: parsed.data.autoLockMinutes,
      };
    }

    if (!verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
      throw new ApiError("当前登录密码不正确", 400);
    }

    await db
      .update(users)
      .set({ passwordHash: hashPassword(parsed.data.newPassword) })
      .where(eq(users.id, user.id));

    return { updated: true };
  }
);
