import { withEncryptedApi } from "@/lib/api-wrapper";
import { SESSION_COOKIE_NAME } from "@/lib/session";

export const dynamic = "force-dynamic";

export const POST = withEncryptedApi(
  { requireAuth: false },
  async ({ applyResponse }) => {
    applyResponse((res) => {
      res.cookies.set(SESSION_COOKIE_NAME, "", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/",
        maxAge: 0,
      });
    });
    return { loggedOut: true };
  }
);
