import crypto from "node:crypto";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { otpChallenges, sessions, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  encryptWithServerKey,
  hashPasswordAsync,
  verifyPasswordAsync,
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
    autoLockMinutes: z
      .number()
      .int()
      .min(1, "最少 1 分钟")
      .max(1440, "最多 1440 分钟"),
  }),
  z.object({
    action: z.literal("update-vault-key"),
    currentPassword: z.string().min(1, "请输入当前登录密码"),
    dekProof: z.string().min(32).max(128),
    vaultSalt: z.string().min(8).max(64),
    dekWrappedUser: z.string().min(20).max(512),
    adminPrivateKeyEnc: z.string().min(20).max(4096).nullable().optional(),
  }),
]);

function constantTimeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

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

    if (parsed.data.action === "update-vault-key") {
      const pwdOk = await verifyPasswordAsync(
        parsed.data.currentPassword,
        user.passwordHash
      );
      if (!pwdOk) {
        throw new ApiError("当前登录密码不正确", 400);
      }
      if (
        user.dekProofHash &&
        !constantTimeMatch(parsed.data.dekProof, user.dekProofHash)
      ) {
        throw new ApiError("密钥校验未通过，无法修改个人数据密钥", 403);
      }
      if (user.role === "admin" && !parsed.data.adminPrivateKeyEnc) {
        throw new ApiError("管理员修改个人密钥时必须同步重封装管理员私钥", 400);
      }

      await Promise.all([
        db
          .update(users)
          .set({
            vaultSalt: parsed.data.vaultSalt,
            dekWrappedUser: parsed.data.dekWrappedUser,
            dekProofHash: user.dekProofHash || parsed.data.dekProof,
            ...(user.role === "admin"
              ? { adminPrivateKeyEnc: parsed.data.adminPrivateKeyEnc }
              : {}),
          })
          .where(eq(users.id, user.id)),
        // Revoke all other active sessions & invalidate pending OTPs on vault key rotation
        db
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(sessions.userId, user.id),
              ne(sessions.id, session!.sid),
              isNull(sessions.revokedAt)
            )
          ),
        db.delete(otpChallenges).where(eq(otpChallenges.userId, user.id)),
      ]);

      return {
        updated: true,
        vaultSalt: parsed.data.vaultSalt,
        dekWrappedUser: parsed.data.dekWrappedUser,
        adminPrivateKeyEnc:
          user.role === "admin"
            ? parsed.data.adminPrivateKeyEnc ?? null
            : user.adminPrivateKeyEnc,
      };
    }

    const pwdOk = await verifyPasswordAsync(
      parsed.data.currentPassword,
      user.passwordHash
    );
    if (!pwdOk) {
      throw new ApiError("当前登录密码不正确", 400);
    }

    const newHash = await hashPasswordAsync(parsed.data.newPassword);
    await Promise.all([
      db
        .update(users)
        .set({
          passwordHash: newHash,
          credentialVersion: sql`${users.credentialVersion} + 1`,
        })
        .where(eq(users.id, user.id)),
      // Revoke all other active sessions and invalidate all unconsumed OTP challenges
      db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(sessions.userId, user.id),
            ne(sessions.id, session!.sid),
            isNull(sessions.revokedAt)
          )
        ),
      db.delete(otpChallenges).where(eq(otpChallenges.userId, user.id)),
    ]);

    return { updated: true };
  }
);
