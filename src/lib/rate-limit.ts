import { and, eq, gt, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/db";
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
 * Reads current active window count for a rate-limit key without mutating it.
 */
export async function getRateLimitCount(key: string): Promise<number> {
  const db = getDb();
  const [row] = await db
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(and(eq(rateLimits.key, key), gt(rateLimits.windowEndsAt, new Date())))
    .limit(1);
  return row?.count ?? 0;
}
