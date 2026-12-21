export interface BotIdProtectedRoute {
  path: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "*";
}

/**
 * Public auth endpoints protected by Vercel BotID.
 * NOTE: Never add machine-to-machine endpoints such as `/api/cron/cleanup` here.
 */
export const PROTECTED_BOTID_ROUTES: BotIdProtectedRoute[] = [
  { path: "/api/auth/login-init", method: "POST" },
  { path: "/api/auth/login-verify", method: "POST" },
  { path: "/api/auth/register", method: "POST" },
  { path: "/api/auth/test-pushdeer", method: "POST" },
];
