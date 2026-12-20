import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { SESSION_COOKIE_NAME } from "@/lib/session";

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
      const isHttps =
        req.headers.get("x-forwarded-proto") === "https" ||
        req.nextUrl.protocol === "https:";
      applyResponse((res) => {
        res.cookies.set(SESSION_COOKIE_NAME, "", {
          httpOnly: true,
          secure: isHttps,
          sameSite: "lax",
          path: "/",
          maxAge: 0,
        });
      });
    };

    if (parsed.data.action === "lock") {
      await db
        .update(users)
        .set({ isLocked: true })
        .where(eq(users.id, user.id));
      return {
        isLocked: true,
        failedAttempts: user.lockFailedAttempts,
      };
    }

    const recordFailure = async () => {
      const nextFailed = user.lockFailedAttempts + 1;
      if (nextFailed >= MAX_LOCK_ATTEMPTS) {
        await db
          .update(users)
          .set({ isLocked: false, lockFailedAttempts: 0 })
          .where(eq(users.id, user.id));
        clearSessionCookie();
        return {
          unlocked: false,
          loggedOut: true,
          failedAttempts: nextFailed,
          remaining: 0,
        };
      }

      await db
        .update(users)
        .set({ isLocked: true, lockFailedAttempts: nextFailed })
        .where(eq(users.id, user.id));

      return {
        unlocked: false,
        loggedOut: false,
        failedAttempts: nextFailed,
        remaining: MAX_LOCK_ATTEMPTS - nextFailed,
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
        .update(users)
        .set({ isLocked: false, lockFailedAttempts: 0 })
        .where(eq(users.id, user.id));
    } else {
      // Backfill dekProofHash for accounts created prior to this column
      await db
        .update(users)
        .set({
          dekProofHash: submittedProof,
          isLocked: false,
          lockFailedAttempts: 0,
        })
        .where(eq(users.id, user.id));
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
