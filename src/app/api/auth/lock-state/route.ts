import crypto from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { sessions, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
} from "@/lib/session";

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
  z.object({ action: z.literal("unlock-failed") }),
]);

function constantTimeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export const POST = withEncryptedApi(
  { requireAuth: true, allowWhenLocked: true },
  async ({ req, body, session, applyResponse }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("参数错误", 400);
    }

    const db = getDb();

    if (parsed.data.action === "heartbeat") {
      if (session!.isLocked) {
        throw new ApiError("当前会话处于锁定状态，请先解锁", 423);
      }
      if (session!.autoLockEnabled) {
        const idleMs = Date.now() - session!.lastSeenAt.getTime();
        if (idleMs > Math.max(1, session!.autoLockMinutes) * 60_000) {
          await db
            .update(sessions)
            .set({ isLocked: true })
            .where(eq(sessions.id, session!.sid));
          throw new ApiError("长时间无操作，当前会话已自动锁定", 423);
        }
      }
      await db
        .update(sessions)
        .set({ lastSeenAt: new Date() })
        .where(
          and(
            eq(sessions.id, session!.sid),
            eq(sessions.isLocked, false),
            isNull(sessions.revokedAt)
          )
        );
      return { alive: true };
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, session!.uid))
      .limit(1);

    if (!user || !user.isActive) {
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
      await db
        .update(sessions)
        .set({ isLocked: true })
        .where(
          and(eq(sessions.id, session!.sid), isNull(sessions.revokedAt))
        );
      return {
        isLocked: true,
        failedAttempts: session!.lockFailedAttempts,
      };
    }

    const recordFailure = async () => {
      const [updated] = await db
        .update(sessions)
        .set({
          isLocked: true,
          lockFailedAttempts: sql`${sessions.lockFailedAttempts} + 1`,
        })
        .where(
          and(eq(sessions.id, session!.sid), isNull(sessions.revokedAt))
        )
        .returning({ lockFailedAttempts: sessions.lockFailedAttempts });

      const nextFailed = updated?.lockFailedAttempts ?? MAX_LOCK_ATTEMPTS;

      if (nextFailed >= MAX_LOCK_ATTEMPTS) {
        await db
          .update(sessions)
          .set({ revokedAt: new Date(), isLocked: true })
          .where(eq(sessions.id, session!.sid));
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

    // action === "unlock": NEVER allow unverified client self-registration of dek_proof_hash.
    // Legacy accounts without dek_proof_hash must complete offline verified migration (`pnpm db:migrate-proof`).
    if (!user.dekProofHash) {
      throw new ApiError(
        "该历史账号尚未完成离线持钥摘要迁移，请管理员运行 pnpm db:migrate-proof 后再解锁",
        403
      );
    }

    if (!constantTimeMatch(parsed.data.dekProof, user.dekProofHash)) {
      return recordFailure();
    }

    await db
      .update(sessions)
      .set({ isLocked: false, lockFailedAttempts: 0, lastSeenAt: new Date() })
      .where(
        and(eq(sessions.id, session!.sid), isNull(sessions.revokedAt))
      );

    return {
      unlocked: true,
      loggedOut: false,
      isLocked: false,
      failedAttempts: 0,
      remaining: MAX_LOCK_ATTEMPTS,
    };
  }
);
