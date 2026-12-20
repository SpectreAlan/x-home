import { NextRequest, NextResponse } from "next/server";
import { cleanupExpiredRecords } from "@/lib/cleanup";

export const dynamic = "force-dynamic";

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return process.env.NODE_ENV !== "production";
  }
  const auth = req.headers.get("authorization");
  return auth === `Bearer ${secret}`;
}

async function handleCleanup(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const stats = await cleanupExpiredRecords();
    return NextResponse.json({ ok: true, stats, timestamp: new Date().toISOString() });
  } catch (err) {
    console.error("[cron/cleanup]", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Cleanup failed" },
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
