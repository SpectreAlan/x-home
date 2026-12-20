import { NextRequest, NextResponse } from "next/server";
import {
  decryptServerRequest,
  encryptServerResponse,
} from "./crypto/transport-server";
import type { EncryptedRequestEnvelope } from "./crypto/transport-shared";
import {
  SESSION_COOKIE_NAME,
  verifySessionToken,
  type SessionPayload,
} from "./session";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface EncryptedHandlerContext<TBody = Record<string, unknown>> {
  req: NextRequest;
  body: TBody;
  session: SessionPayload | null;
  setCookies: (res: NextResponse) => void;
}

interface HandlerOptions {
  requireAuth?: boolean;
  requireAdmin?: boolean;
}

/**
 * Wraps a Next.js App Router POST handler with full Application-Layer ECDH + AES-256-GCM
 * request decryption and response encryption.
 */
export function withEncryptedApi<TBody = Record<string, unknown>, TRes = unknown>(
  options: HandlerOptions,
  handler: (ctx: {
    req: NextRequest;
    body: TBody;
    session: SessionPayload | null;
    applyResponse: (fn: (res: NextResponse) => void) => void;
  }) => Promise<TRes>
) {
  return async (req: NextRequest): Promise<NextResponse> => {
    let resKey: CryptoKey | null = null;
    let aad: Uint8Array | null = null;

    try {
      const envelope = (await req.json()) as EncryptedRequestEnvelope;
      const decrypted = await decryptServerRequest<TBody>(envelope);
      resKey = decrypted.resKey;
      aad = decrypted.aad;

      const cookieToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
      const session = await verifySessionToken(cookieToken);

      if (options.requireAuth && !session) {
        throw new ApiError("登录已过期，请重新登录", 401);
      }
      if (options.requireAdmin && session?.role !== "admin") {
        throw new ApiError("无权限访问管理员功能", 403);
      }

      const responseModifiers: Array<(res: NextResponse) => void> = [];
      const result = await handler({
        req,
        body: decrypted.payload,
        session,
        applyResponse: (fn) => responseModifiers.push(fn),
      });

      const encryptedRes = await encryptServerResponse(
        { ok: true, data: result },
        resKey,
        aad
      );
      const response = NextResponse.json(encryptedRes, { status: 200 });
      for (const mod of responseModifiers) {
        mod(response);
      }
      return response;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 500;
      const message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "服务器内部错误";

      if (status === 500) {
        console.error("[xHome API Error]", err);
      }

      if (resKey && aad) {
        const encryptedErr = await encryptServerResponse(
          { ok: false, error: message },
          resKey,
          aad
        );
        return NextResponse.json(encryptedErr, { status });
      }
      return NextResponse.json({ ok: false, error: message }, { status });
    }
  };
}
