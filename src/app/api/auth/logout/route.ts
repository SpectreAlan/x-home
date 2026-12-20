import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { withEncryptedApi } from "@/lib/api-wrapper";
import { SESSION_COOKIE_NAME } from "@/lib/session";

export const dynamic = "force-dynamic";

export const POST = withEncryptedApi(
  { requireAuth: false, allowWhenLocked: true },
  async ({ req, session, applyResponse }) => {
    if (session?.uid) {
      try {
        const db = getDb();
        await db
          .update(users)
          .set({ isLocked: false, lockFailedAttempts: 0 })
          .where(eq(users.id, session.uid));
      } catch {
        // Ignore DB errors during logout
      }
    }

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
    return { loggedOut: true };
  }
);
