import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { sessions } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
} from "@/lib/session";

export const dynamic = "force-dynamic";

export const POST = withEncryptedApi(
  {
    requireAuth: false,
    allowWhenLocked: true,
    // Logout is idempotent: skip DB nonce persistence so anonymous callers cause ZERO DB writes
    persistNonce: false,
    ingressLimit: {
      bucket: "logout",
      maxRequests: 30,
      windowMs: 60_000,
    },
  },
  async ({ req, session, applyResponse }) => {
    if (session?.sid) {
      const db = getDb();
      const updated = await db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(eq(sessions.id, session.sid))
        .returning({ id: sessions.id });

      if (updated.length === 0) {
        throw new ApiError("服务端会话撤销未确认，请稍后重试", 503);
      }
    }

    applyResponse((res) => {
      res.cookies.set(
        SESSION_COOKIE_NAME,
        "",
        getSessionCookieOptions(req, 0)
      );
    });
    return { loggedOut: true, serverRevoked: Boolean(session?.sid) };
  }
);
