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
    console.error("[handshake]", err);
    return NextResponse.json(
      { error: "服务端加密初始化失败，请检查 SERVER_MASTER_KEY 配置" },
      { status: 500 }
    );
  }
}
