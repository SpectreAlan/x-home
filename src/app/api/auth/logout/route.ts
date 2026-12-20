import { getNeonSql } from "@/db";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
} from "@/lib/session";
import { normalizeUuid } from "@/lib/uuid";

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
      const uid = normalizeUuid(session.uid);
      const sid = normalizeUuid(session.sid);
      const neonSql = getNeonSql();
      // Serialize session revocation with `user-sec` advisory lock (shared with update-settings & lock-state)
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          UPDATE sessions
          SET revoked_at = COALESCE(revoked_at, now())
          WHERE id = ${sid}::uuid AND user_id = ${uid}::uuid
          RETURNING id
        `,
      ]);
      const updated = txRes[1] as Array<{ id: string }>;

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
