import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";

export const dynamic = "force-dynamic";

export const POST = withEncryptedApi(
  { requireAuth: true, allowWhenLocked: true },
  async ({ session }) => {
    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, session!.uid))
      .limit(1);

    if (!user || !user.isActive) {
      throw new ApiError("账号不存在或已被停用", 401);
    }

    return {
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        vaultSalt: user.vaultSalt,
        dekWrappedUser: user.dekWrappedUser,
        adminPrivateKeyEnc: user.adminPrivateKeyEnc,
        hasPushKey: Boolean(user.pushdeerKeyEnc),
        hasLockPassword: Boolean(
          user.lockPasswordHash && user.lockSalt && user.dekWrappedLockEnc
        ),
        autoLockEnabled: user.autoLockEnabled,
        autoLockMinutes: user.autoLockMinutes,
        // Per-session lock status from authoritative sessions table
        isLocked: session!.isLocked,
        lockFailedAttempts: session!.lockFailedAttempts,
        createdAt: user.createdAt.toISOString(),
        lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      },
    };
  }
);
