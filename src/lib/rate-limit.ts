import { and, eq, gt, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb, getNeonSql } from "@/db";
import { rateLimits } from "@/db/schema";

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

export type TrustProxyMode =
  | "vercel"
  | "cloudflare"
  | "x-forwarded-for"
  | "none";

export function resolveTrustProxyMode(env?: {
  trustProxyMode?: string;
  vercel?: string;
}): TrustProxyMode {
  const raw = (env?.trustProxyMode ?? process.env.TRUST_PROXY_MODE ?? "")
    .trim()
    .toLowerCase();
  if (
    raw === "vercel" ||
    raw === "cloudflare" ||
    raw === "x-forwarded-for" ||
    raw === "none"
  ) {
    return raw;
  }
  if ((env?.vercel ?? process.env.VERCEL) === "1") {
    return "vercel";
  }
  return "none";
}

/**
 * Extracts client IP strictly according to configured trusted proxy platform.
 * Prevents clients from spoofing arbitrary forwarding headers on self-hosted setups.
 */
export function getTrustedClientIp(
  req: Pick<NextRequest, "headers">,
  modeOverride?: TrustProxyMode
): string {
  const mode = modeOverride ?? resolveTrustProxyMode();

  if (mode === "vercel") {
    const vercelIp = req.headers.get("x-vercel-forwarded-for");
    if (vercelIp) return vercelIp.split(",")[0].trim() || "unknown";
    return "unknown";
  }

  if (mode === "cloudflare") {
    const cfIp = req.headers.get("cf-connecting-ip");
    if (cfIp) return cfIp.trim();
    return "unknown";
  }

  if (mode === "x-forwarded-for") {
    const realIp = req.headers.get("x-real-ip");
    if (realIp) return realIp.trim();
    const xff = req.headers.get("x-forwarded-for");
    if (xff) {
      const parts = xff
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
    return "unknown";
  }

  // mode === "none": do not trust client-supplied forwarding headers
  return "direct";
}

// Lightweight bounded in-memory ingress limiter executed BEFORE decryption / DB nonce writes
const ingressBuckets = new Map<string, { count: number; resetAt: number }>();
const MAX_INGRESS_BUCKETS = 4_000;

export function checkIngressBurstLimit(params: {
  bucket: string;
  ip: string;
  maxRequests: number;
  windowMs: number;
}): RateLimitResult {
  const now = Date.now();
  const key = `${params.bucket}:${params.ip}`;

  if (ingressBuckets.size >= MAX_INGRESS_BUCKETS) {
    for (const [k, entry] of ingressBuckets.entries()) {
      if (entry.resetAt <= now || ingressBuckets.size >= MAX_INGRESS_BUCKETS) {
        ingressBuckets.delete(k);
        if (ingressBuckets.size < MAX_INGRESS_BUCKETS * 0.75) break;
      }
    }
  }

  const current = ingressBuckets.get(key);
  if (!current || current.resetAt <= now) {
    ingressBuckets.set(key, { count: 1, resetAt: now + params.windowMs });
    return {
      allowed: true,
      count: 1,
      retryAfterSeconds: Math.ceil(params.windowMs / 1000),
    };
  }

  current.count += 1;
  return {
    allowed: current.count <= params.maxRequests,
    count: current.count,
    retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
  };
}

/**
 * Atomic, cross-instance rate limiter backed by PostgreSQL `rate_limits` table.
 */
export async function consumeRateLimit(params: {
  key: string;
  maxRequests: number;
  windowSeconds: number;
}): Promise<RateLimitResult> {
  const db = getDb();
  const now = new Date();
  const nextWindowEnd = new Date(now.getTime() + params.windowSeconds * 1000);

  const [row] = await db
    .insert(rateLimits)
    .values({
      key: params.key,
      count: 1,
      windowEndsAt: nextWindowEnd,
    })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`CASE WHEN ${rateLimits.windowEndsAt} <= ${now} THEN 1 ELSE ${rateLimits.count} + 1 END`,
        windowEndsAt: sql`CASE WHEN ${rateLimits.windowEndsAt} <= ${now} THEN ${nextWindowEnd} ELSE ${rateLimits.windowEndsAt} END`,
      },
    })
    .returning({
      count: rateLimits.count,
      windowEndsAt: rateLimits.windowEndsAt,
    });

  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((row.windowEndsAt.getTime() - Date.now()) / 1000)
  );

  return {
    allowed: row.count <= params.maxRequests,
    count: row.count,
    retryAfterSeconds,
  };
}

/**
 * Reads current active window count & remaining seconds for a rate-limit key without mutating it.
 */
export async function getRateLimitState(
  key: string
): Promise<{ count: number; retryAfterSeconds: number }> {
  const db = getDb();
  const [row] = await db
    .select({
      count: rateLimits.count,
      windowEndsAt: rateLimits.windowEndsAt,
    })
    .from(rateLimits)
    .where(and(eq(rateLimits.key, key), gt(rateLimits.windowEndsAt, new Date())))
    .limit(1);
  if (!row) {
    return { count: 0, retryAfterSeconds: 0 };
  }
  return {
    count: row.count,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((row.windowEndsAt.getTime() - Date.now()) / 1000)
    ),
  };
}

/**
 * Reads current active window count for a rate-limit key without mutating it.
 */
export async function getRateLimitCount(key: string): Promise<number> {
  const state = await getRateLimitState(key);
  return state.count;
}

export interface SharedIngressLimitResult {
  allowed: boolean;
  reason?: "ip" | "global";
  retryAfterSeconds: number;
}

/**
 * Atomically evaluates BOTH per-IP and global budgets in a single PostgreSQL transaction
 * BEFORE writing any row:
 * - If per-IP budget is already exhausted: performs ZERO DB writes (does NOT drain global pool).
 * - If global budget is already exhausted: performs ZERO DB writes (does NOT create unbounded per-IP rows!).
 * - Guarantees total active IP rows per prefix window is strictly bounded by `maxGlobal`.
 */
export async function consumeSharedIngressLimit(params: {
  keyPrefix: string;
  ipKey: string;
  maxPerIp: number;
  maxGlobal: number;
  windowSeconds: number;
}): Promise<SharedIngressLimitResult> {
  const globalKey = `${params.keyPrefix}:global`;
  // Adaptive per-IP tightening when global budget crosses 70% utilization:
  // throttles distributed attackers early to preserve headroom for clean IPs while
  // still keeping total DB rows strictly bounded by `maxGlobal`.
  const elevatedGlobalThreshold = Math.floor(params.maxGlobal * 0.7);
  const tightenedPerIp = Math.max(2, Math.floor(params.maxPerIp / 3));
  const neonSql = getNeonSql();

  const txRes = await neonSql.transaction((tx) => [
    tx`SELECT pg_advisory_xact_lock(hashtext(${`rl-ingress:${params.keyPrefix}`}))`,
    tx`
      WITH g AS (
        SELECT count, window_ends_at FROM rate_limits
        WHERE key = ${globalKey}::text AND window_ends_at > now()
      ),
      p AS (
        SELECT count, window_ends_at FROM rate_limits
        WHERE key = ${params.ipKey}::text AND window_ends_at > now()
      ),
      decision AS (
        SELECT
          coalesce((SELECT count FROM p), 0)::int AS ip_cnt,
          (SELECT window_ends_at FROM p) AS ip_ends,
          coalesce((SELECT count FROM g), 0)::int AS gl_cnt,
          (SELECT window_ends_at FROM g) AS gl_ends,
          CASE
            WHEN coalesce((SELECT count FROM g), 0)::int >= ${elevatedGlobalThreshold}::int
              THEN ${tightenedPerIp}::int
            ELSE ${params.maxPerIp}::int
          END AS eff_max_ip
      ),
      allow_flag AS (
        SELECT (ip_cnt < eff_max_ip AND gl_cnt < ${params.maxGlobal}::int) AS ok
        FROM decision
      ),
      up_ip AS (
        INSERT INTO rate_limits (key, count, window_ends_at)
        SELECT ${params.ipKey}::text, 1, now() + (${params.windowSeconds}::int * interval '1 second')
        FROM allow_flag WHERE ok
        ON CONFLICT (key) DO UPDATE SET
          count = CASE
            WHEN rate_limits.window_ends_at <= now() THEN 1
            ELSE rate_limits.count + 1
          END,
          window_ends_at = CASE
            WHEN rate_limits.window_ends_at <= now() THEN now() + (${params.windowSeconds}::int * interval '1 second')
            ELSE rate_limits.window_ends_at
          END
        RETURNING count, window_ends_at
      ),
      up_gl AS (
        INSERT INTO rate_limits (key, count, window_ends_at)
        SELECT ${globalKey}::text, 1, now() + (${params.windowSeconds}::int * interval '1 second')
        FROM allow_flag WHERE ok
        ON CONFLICT (key) DO UPDATE SET
          count = CASE
            WHEN rate_limits.window_ends_at <= now() THEN 1
            ELSE rate_limits.count + 1
          END,
          window_ends_at = CASE
            WHEN rate_limits.window_ends_at <= now() THEN now() + (${params.windowSeconds}::int * interval '1 second')
            ELSE rate_limits.window_ends_at
          END
        RETURNING count, window_ends_at
      )
      SELECT
        (SELECT ok FROM allow_flag) AS allowed,
        d.ip_cnt,
        d.ip_ends,
        d.gl_cnt,
        d.gl_ends,
        d.eff_max_ip
      FROM decision d
    `,
  ]);

  const row = (txRes[1] as Array<{
    allowed: boolean;
    ip_cnt: number;
    ip_ends: string | Date | null;
    gl_cnt: number;
    gl_ends: string | Date | null;
    eff_max_ip: number;
  }>)[0];

  if (row?.allowed) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const nowMs = Date.now();
  const effectiveMaxIp = row?.eff_max_ip ?? params.maxPerIp;
  const ipBlocked = (row?.ip_cnt ?? 0) >= effectiveMaxIp;
  const endsRaw = ipBlocked ? row?.ip_ends : row?.gl_ends;
  const retryAfterSeconds = endsRaw
    ? Math.max(1, Math.ceil((new Date(endsRaw).getTime() - nowMs) / 1000))
    : params.windowSeconds;

  return {
    allowed: false,
    reason: ipBlocked ? "ip" : "global",
    retryAfterSeconds,
  };
}
