import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { decryptWithServerKey } from "@/lib/crypto/server-crypto";
import { normalizeLocale } from "@/lib/i18n/types";
import { parseStoredPushChannels, toPublicPushChannels } from "@/lib/push";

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

    if (!user || !user.isActive || user.deletingAt) {
      throw new ApiError("账号不存在或已被停用", 401, {
        clearSessionCookie: true,
      });
    }

    let pushChannels = [] as ReturnType<typeof toPublicPushChannels>;
    try {
      const parsed = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      pushChannels = toPublicPushChannels(parsed, { includeServerUrl: true });
    } catch {
      pushChannels = [];
    }

    return {
      user: {
        id: user.id,
        username: user.username,
        email: user.email ?? null,
        usernameChangedAt: user.usernameChangedAt?.toISOString() ?? null,
        role: user.role,
        vaultSalt: user.vaultSalt,
        dekWrappedUser: user.dekWrappedUser,
        hasPushKey: pushChannels.length > 0,
        pushChannels,
        autoLockEnabled: user.autoLockEnabled,
        autoLockMinutes: user.autoLockMinutes,
        locale: normalizeLocale(user.locale),
        reminderSoundEnabled: user.reminderSoundEnabled,
        reminderPushEnabled: user.reminderPushEnabled,
        reminderPushMode:
          user.reminderPushMode === "selected" ? "selected" : "all",
        reminderPushChannelIds: Array.isArray(user.reminderPushChannelIds)
          ? user.reminderPushChannelIds
          : [],
        // Per-session lock status from authoritative sessions table
        isLocked: session!.isLocked,
        lockFailedAttempts: session!.lockFailedAttempts,
        createdAt: user.createdAt.toISOString(),
        lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      },
    };
  }
);
