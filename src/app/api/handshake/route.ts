import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getServerTransportPublicKeyBase64 } from "@/lib/crypto/transport-server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const pk = getServerTransportPublicKeyBase64();
    return NextResponse.json(
      { pk },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      }
    );
  } catch (err) {
    const traceId = crypto.randomUUID().slice(0, 8);
    console.error(
      `[handshake][trace=${traceId}]`,
      err instanceof Error ? err.name : "UnknownError"
    );
    return NextResponse.json(
      { error: `加密握手初始化失败（追踪号：${traceId}）`, traceId },
      { status: 500 }
    );
  }
}
