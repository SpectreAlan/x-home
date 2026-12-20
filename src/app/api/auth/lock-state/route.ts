import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { sessions, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  decryptWithServerKey,
  isCurrentStoredDekProofFormat,
  verifyPasswordAsync,
  verifyStoredDekProof,
} from "@/lib/crypto/server-crypto";
import {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
} from "@/lib/session";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_LOCK_ATTEMPTS = 3;
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lock") }),
  z.object({ action: z.literal("heartbeat") }),
  z.object({
    action: z.literal("unlock"),
    dekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
  }),
  z.object({
    action: z.literal("unlock-lock-password"),
    lockPassword: z.string().min(1).max(64),
  }),
  z.object({ action: z.literal("unlock-failed") }),
]);

export const POST = withEncryptedApi(
  { requireAuth: true, allowWhenLocked: true },
  async ({ req, body, session, applyResponse }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("参数错误", 400);
    }

    const db = getDb();
    const neonSql = getNeonSql();
    const uid = normalizeUuid(session!.uid);
    const sid = normalizeUuid(session!.sid);

    if (parsed.data.action === "heartbeat") {
      if (session!.isLocked) {
        throw new ApiError("当前会话处于锁定状态，请先解锁", 423);
      }
      if (session!.autoLockEnabled) {
        const idleMs = Date.now() - session!.lastSeenAt.getTime();
        if (idleMs > Math.max(1, session!.autoLockMinutes) * 60_000) {
          await neonSql.transaction((tx) => [
            tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
            tx`
              UPDATE sessions
              SET is_locked = true
              WHERE id = ${sid}::uuid AND user_id = ${uid}::uuid AND revoked_at IS NULL
            `,
          ]);
          throw new ApiError("长时间无操作，当前会话已自动锁定", 423);
        }
      }
      await db
        .update(sessions)
        .set({ lastSeenAt: new Date() })
        .where(
          and(
            eq(sessions.id, sid),
            eq(sessions.isLocked, false),
            isNull(sessions.revokedAt)
          )
        );
      return { alive: true };
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, uid))
      .limit(1);

    if (!user || !user.isActive || user.deletingAt) {
      throw new ApiError("账号不可用", 401, { clearSessionCookie: true });
    }

    const clearSessionCookie = () => {
      applyResponse((res) => {
        res.cookies.set(
          SESSION_COOKIE_NAME,
          "",
          getSessionCookieOptions(req, 0)
        );
      });
    };

    if (parsed.data.action === "lock") {
      await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          UPDATE sessions
          SET is_locked = true
          WHERE id = ${sid}::uuid AND user_id = ${uid}::uuid AND revoked_at IS NULL
        `,
      ]);
      return {
        isLocked: true,
        failedAttempts: session!.lockFailedAttempts,
      };
    }

    const recordFailure = async () => {
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          UPDATE sessions
          SET is_locked = true,
              lock_failed_attempts = lock_failed_attempts + 1,
              revoked_at = CASE
                WHEN lock_failed_attempts + 1 >= ${MAX_LOCK_ATTEMPTS}::int THEN COALESCE(revoked_at, now())
                ELSE revoked_at
              END
          WHERE id = ${sid}::uuid AND user_id = ${uid}::uuid AND revoked_at IS NULL
          RETURNING lock_failed_attempts
        `,
      ]);

      const updated = (txRes[1] as Array<{ lock_failed_attempts: number }>)[0];
      const nextFailed = updated?.lock_failed_attempts ?? MAX_LOCK_ATTEMPTS;

      if (nextFailed >= MAX_LOCK_ATTEMPTS) {
        clearSessionCookie();
        return {
          unlocked: false,
          loggedOut: true,
          failedAttempts: nextFailed,
          remaining: 0,
        };
      }

      return {
        unlocked: false,
        loggedOut: false,
        failedAttempts: nextFailed,
        remaining: Math.max(0, MAX_LOCK_ATTEMPTS - nextFailed),
      };
    };

    if (parsed.data.action === "unlock-failed") {
      return recordFailure();
    }

    if (parsed.data.action === "unlock-lock-password") {
      if (
        !user.lockPasswordHash ||
        !user.lockSalt ||
        !user.dekWrappedLockEnc
      ) {
        throw new ApiError("尚未设置锁屏密码，请使用个人数据密钥解锁", 400);
      }

      const lockPwdOk = await verifyPasswordAsync(
        parsed.data.lockPassword,
        user.lockPasswordHash
      );
      if (!lockPwdOk) {
        return recordFailure();
      }

      let dekWrappedLock: string;
      let adminPrivateKeyLockEnc: string | null = null;
      try {
        dekWrappedLock = decryptWithServerKey(user.dekWrappedLockEnc);
        if (user.role === "admin" && user.adminPrivateKeyLockEnc) {
          adminPrivateKeyLockEnc = decryptWithServerKey(
            user.adminPrivateKeyLockEnc
          );
        }
      } catch {
        throw new ApiError("锁屏密钥数据异常，请改用个人数据密钥解锁", 500);
      }

      const unlockRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          UPDATE sessions
          SET is_locked = false,
              lock_failed_attempts = 0,
              last_seen_at = now()
          WHERE id = ${sid}::uuid
            AND user_id = ${uid}::uuid
            AND revoked_at IS NULL
            AND expires_at > now()
            AND EXISTS (
              SELECT 1 FROM users
              WHERE id = ${uid}::uuid
                AND is_active = true
                AND deleting_at IS NULL
                AND credential_version = sessions.credential_version
            )
          RETURNING id
        `,
      ]);
      if ((unlockRes[1] as Array<{ id: string }>).length === 0) {
        throw new ApiError("会话已失效或已被撤销，请重新登录", 401, {
          clearSessionCookie: true,
        });
      }

      return {
        unlocked: true,
        loggedOut: false,
        isLocked: false,
        failedAttempts: 0,
        remaining: MAX_LOCK_ATTEMPTS,
        lockSalt: user.lockSalt,
        dekWrappedLock,
        adminPrivateKeyLockEnc,
      };
    }

    // action === "unlock": strictly require current `v2s:` stored proof format;
    // reject malformed/corrupted stored proof cleanly without leaking internal details.
    if (!isCurrentStoredDekProofFormat(user.dekProofHash)) {
      throw new ApiError("账号安全凭证异常，请重新登录或联系管理员处理", 403);
    }

    if (!verifyStoredDekProof(parsed.data.dekProof, user.dekProofHash)) {
      return recordFailure();
    }

    const unlockRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
      tx`
        UPDATE sessions
        SET is_locked = false,
            lock_failed_attempts = 0,
            last_seen_at = now()
        WHERE id = ${sid}::uuid
          AND user_id = ${uid}::uuid
          AND revoked_at IS NULL
          AND expires_at > now()
          AND EXISTS (
            SELECT 1 FROM users
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = sessions.credential_version
          )
        RETURNING id
      `,
    ]);
    if ((unlockRes[1] as Array<{ id: string }>).length === 0) {
      throw new ApiError("会话已失效或已被撤销，请重新登录", 401, {
        clearSessionCookie: true,
      });
    }

    return {
      unlocked: true,
      loggedOut: false,
      isLocked: false,
      failedAttempts: 0,
      remaining: MAX_LOCK_ATTEMPTS,
    };
  }
);
