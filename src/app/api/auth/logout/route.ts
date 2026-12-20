import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { sessions } from "@/db/schema";
import { withEncryptedApi } from "@/lib/api-wrapper";
import {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
} from "@/lib/session";

export const dynamic = "force-dynamic";

export const POST = withEncryptedApi(
  { requireAuth: false, allowWhenLocked: true },
  async ({ req, session, applyResponse }) => {
    // Revoke ONLY this session so copied tokens cannot be replayed and other devices remain unaffected
    if (session?.sid) {
      try {
        const db = getDb();
        await db
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(eq(sessions.id, session.sid));
      } catch {
        // Ignore transient DB errors while clearing cookie
      }
    }

    applyResponse((res) => {
      res.cookies.set(
        SESSION_COOKIE_NAME,
        "",
        getSessionCookieOptions(req, 0)
      );
    });
    return { loggedOut: true };
  }
);
