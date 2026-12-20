import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { sessions, users } from "@/db/schema";
import {
  decryptServerRequest,
  encryptServerResponse,
} from "./crypto/transport-server";
import {
  SESSION_COOKIE_NAME,
  verifySessionToken,
  type SessionPayload,
} from "./session";

const DEFAULT_MAX_BODY_BYTES = 512 * 1024; // 512 KB for normal JSON APIs

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface VerifiedSessionContext extends SessionPayload {
  isLocked: boolean;
  lockFailedAttempts: number;
}

interface HandlerOptions {
  requireAuth?: boolean;
  requireAdmin?: boolean;
  allowWhenLocked?: boolean;
  maxBodyBytes?: number;
}

/**
 * Validates Origin header on mutating/cookie-authenticated requests to block cross-origin CSRF.
 */
function assertTrustedOrigin(req: NextRequest): void {
  const origin = req.headers.get("origin");
  if (!origin) return;

  const host = req.headers.get("host") || req.nextUrl.host;
  const allowedList = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (allowedList.includes(origin)) return;

  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.host === host) return;
  } catch {
    // Fall through to reject
  }

  throw new ApiError("非法请求来源", 403);
}

/**
 * Reads request body incrementally with a hard byte ceiling (never trusting Content-Length).
 */
async function readJsonWithByteLimit(
  req: NextRequest,
  maxBytes: number
): Promise<unknown> {
  const body = req.body;
  if (!body) {
    throw new ApiError("请求体为空", 400);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ApiError("请求体超出大小限制", 413);
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(merged));
  } catch {
    throw new ApiError("请求格式无效", 400);
  }
}

async function resolveActiveSession(
  token: string | undefined
): Promise<VerifiedSessionContext | null> {
  const parsed = await verifySessionToken(token);
  if (!parsed) return null;

  const db = getDb();
  const now = new Date();
  const rows = await db
    .select({
      sid: sessions.id,
      isLocked: sessions.isLocked,
      lockFailedAttempts: sessions.lockFailedAttempts,
      uid: users.id,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.id, parsed.sid),
        eq(sessions.userId, parsed.uid),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now)
      )
    )
    .limit(1);

  const row = rows[0];
  if (!row || !row.isActive) return null;

  return {
    sid: row.sid,
    uid: row.uid,
    username: row.username,
    role: row.role,
    exp: parsed.exp,
    isLocked: row.isLocked,
    lockFailedAttempts: row.lockFailedAttempts,
  };
}

/**
 * Wraps a Next.js App Router POST handler with:
 * - Origin CSRF validation
 * - Hard streaming body size limit
 * - Early cookie/session verification
 * - Full ECDH + AES-256-GCM transport decryption & encryption (bound to method + pathname)
 * - Per-session revocation, live DB role check, and per-session lock enforcement
 * - Redacted 500 error handling with traceId
 */
export function withEncryptedApi<
  TBody = Record<string, unknown>,
  TRes = unknown,
>(
  options: HandlerOptions,
  handler: (ctx: {
    req: NextRequest;
    body: TBody;
    session: VerifiedSessionContext | null;
    applyResponse: (fn: (res: NextResponse) => void) => void;
  }) => Promise<TRes>
) {
  return async (req: NextRequest): Promise<NextResponse> => {
    let resKey: CryptoKey | null = null;
    let aad: Uint8Array | null = null;

    try {
      assertTrustedOrigin(req);

      const cookieToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
      if (options.requireAuth && !cookieToken) {
        throw new ApiError("登录已过期，请重新登录", 401);
      }

      const rawBody = await readJsonWithByteLimit(
        req,
        options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
      );

      let decrypted: { payload: TBody; resKey: CryptoKey; aad: Uint8Array };
      try {
        decrypted = await decryptServerRequest<TBody>(rawBody, {
          method: req.method,
          pathname: req.nextUrl.pathname,
        });
      } catch (decErr) {
        const msg =
          decErr instanceof Error && decErr.message.includes("replay")
            ? "请求已被重放拦截，请刷新重试"
            : "加密请求校验失败，请刷新页面重试";
        throw new ApiError(msg, 400);
      }

      resKey = decrypted.resKey;
      aad = decrypted.aad;

      const session = await resolveActiveSession(cookieToken);

      if (options.requireAuth && !session) {
        throw new ApiError("会话已失效或已被撤销，请重新登录", 401);
      }
      if (options.requireAdmin && session?.role !== "admin") {
        throw new ApiError("无权限访问管理员功能", 403);
      }
      if (
        options.requireAuth &&
        session &&
        !options.allowWhenLocked &&
        session.isLocked
      ) {
        throw new ApiError("当前会话处于锁定状态，请先解锁", 423);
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
      if (err instanceof ApiError) {
        if (resKey && aad) {
          const encryptedErr = await encryptServerResponse(
            { ok: false, error: err.message },
            resKey,
            aad
          );
          return NextResponse.json(encryptedErr, { status: err.status });
        }
        return NextResponse.json(
          { ok: false, error: err.message },
          { status: err.status }
        );
      }

      const traceId = crypto.randomUUID().slice(0, 8);
      console.error(
        `[xHome API Error][trace=${traceId}][path=${req.nextUrl.pathname}]`,
        err instanceof Error ? err.name : "UnknownError"
      );

      const safeMessage = `服务器内部错误（追踪号：${traceId}）`;
      if (resKey && aad) {
        const encryptedErr = await encryptServerResponse(
          { ok: false, error: safeMessage, traceId },
          resKey,
          aad
        );
        return NextResponse.json(encryptedErr, { status: 500 });
      }
      return NextResponse.json(
        { ok: false, error: safeMessage, traceId },
        { status: 500 }
      );
    }
  };
}
