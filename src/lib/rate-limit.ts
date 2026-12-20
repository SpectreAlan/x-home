import { sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { getDb } from "@/db";
import { rateLimits } from "@/db/schema";

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/**
 * Extracts client IP safely, preferring Vercel's platform-set header over spoofable XFF.
 */
export function getTrustedClientIp(req: NextRequest): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for");
  if (vercelIp) {
    return vercelIp.split(",")[0].trim() || "unknown";
  }
  const cfIp = req.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();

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
  return "local";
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
