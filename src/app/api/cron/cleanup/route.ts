import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { cleanupExpiredRecords } from "@/lib/cleanup";

export const dynamic = "force-dynamic";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return process.env.NODE_ENV !== "production";
  }
  const auth = req.headers.get("authorization") || "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(auth, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function handleCleanup(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const stats = await cleanupExpiredRecords();
    return NextResponse.json({
      ok: true,
      stats,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    const traceId = crypto.randomUUID().slice(0, 8);
    console.error(
      `[cron/cleanup][trace=${traceId}]`,
      err instanceof Error ? err.name : "UnknownError"
    );
    return NextResponse.json(
      { ok: false, error: `Cleanup failed (trace=${traceId})`, traceId },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleCleanup(req);
}

export async function POST(req: NextRequest) {
  return handleCleanup(req);
}
