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

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lock") }),
  z.object({
    action: z.literal("unlock"),
    dekProof: z.string().min(32).max(128),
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
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, session!.uid))
      .limit(1);

    if (!user || !user.isActive) {
      throw new ApiError("账号不可用", 401);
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
      // Atomic increment of per-session failure counter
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
        // Permanently revoke this session on threshold breach (never unlock!)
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

    // action === "unlock": cryptographically verify DEK proof against DB
    const submittedProof = parsed.data.dekProof;
    if (user.dekProofHash) {
      const matched = constantTimeMatch(submittedProof, user.dekProofHash);
      if (!matched) {
        return recordFailure();
      }
      await db
        .update(sessions)
        .set({ isLocked: false, lockFailedAttempts: 0, lastSeenAt: new Date() })
        .where(
          and(eq(sessions.id, session!.sid), isNull(sessions.revokedAt))
        );
    } else {
      await Promise.all([
        db
          .update(users)
          .set({ dekProofHash: submittedProof })
          .where(eq(users.id, user.id)),
        db
          .update(sessions)
          .set({ isLocked: false, lockFailedAttempts: 0, lastSeenAt: new Date() })
          .where(
            and(eq(sessions.id, session!.sid), isNull(sessions.revokedAt))
          ),
      ]);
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
