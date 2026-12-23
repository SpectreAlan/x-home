import crypto from "node:crypto";
import { checkBotId } from "botid/server";
import { and, eq, gt, isNull } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { getDb, getNeonSql } from "@/db";
import { sessions, users } from "@/db/schema";
import { sha256Hex } from "./crypto/server-crypto";
import {
  decryptServerRequest,
  encryptServerResponse,
  validateEnvelopeStructure,
} from "./crypto/transport-server";
import {
  checkIngressBurstLimit,
  consumeSharedIngressLimit,
  getTrustedClientIp,
} from "./rate-limit";
import {
  SESSION_COOKIE_NAME,
  TRUSTED_DEVICE_COOKIE_NAME,
  getSessionCookieOptions,
  verifySessionToken,
  verifyTrustedDeviceToken,
  type SessionPayload,
  type TrustedDevicePayload,
} from "./session";
import { normalizeUuid } from "./uuid";

const DEFAULT_MAX_BODY_BYTES = 512 * 1024; // 512 KB for normal JSON APIs
const LAST_SEEN_REFRESH_INTERVAL_MS = 30_000;

function sanitizeLogText(raw: string, maxLen = 200): string {
  return raw
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@:]+):([^/\s@]+)@/g, "$1***:***@")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function formatSafeServerError(err: unknown): string {
  if (!(err instanceof Error)) {
    return "UnknownError";
  }

  const parts: string[] = [err.name || "Error"];
  const topCode =
    "code" in err && typeof (err as { code?: unknown }).code === "string"
      ? (err as { code: string }).code
      : "";
  if (topCode) parts.push(`code=${topCode}`);

  // Avoid printing Drizzle's raw SQL + bound parameter values ("Failed query: ...\nparams: ...")
  const isDrizzleQueryWrapper = err.message.startsWith("Failed query:");
  if (!isDrizzleQueryWrapper && err.message) {
    parts.push(`msg="${sanitizeLogText(err.message)}"`);
  }

  const cause = "cause" in err ? (err as { cause?: unknown }).cause : undefined;
  if (cause && typeof cause === "object") {
    const c = cause as {
      name?: unknown;
      code?: unknown;
      message?: unknown;
      sourceError?: unknown;
    };
    const cName = typeof c.name === "string" && c.name ? c.name : "CauseError";
    const cCode = typeof c.code === "string" && c.code ? ` code=${c.code}` : "";
    const cMsg =
      typeof c.message === "string" && c.message
        ? ` msg="${sanitizeLogText(c.message)}"`
        : "";
    parts.push(`cause=${cName}${cCode}${cMsg}`);

    if (c.sourceError && typeof c.sourceError === "object") {
      const se = c.sourceError as {
        name?: unknown;
        code?: unknown;
        message?: unknown;
        cause?: unknown;
      };
      const seName = typeof se.name === "string" && se.name ? se.name : "SourceError";
      const seCode =
        typeof se.code === "string" && se.code
          ? ` code=${se.code}`
          : se.cause &&
              typeof se.cause === "object" &&
              "code" in se.cause &&
              typeof (se.cause as { code?: unknown }).code === "string"
            ? ` code=${(se.cause as { code: string }).code}`
            : "";
      const seMsg =
        typeof se.message === "string" && se.message
          ? ` msg="${sanitizeLogText(se.message, 140)}"`
          : "";
      parts.push(`source=${seName}${seCode}${seMsg}`);
    }
  }

  return parts.join(" | ");
}

export class ApiError extends Error {
  status: number;
  clearSessionCookie?: boolean;
  code?: string;
  constructor(
    message: string,
    status = 400,
    opts?: { clearSessionCookie?: boolean; code?: string }
  ) {
    super(message);
    this.status = status;
    this.clearSessionCookie = opts?.clearSessionCookie;
    this.code = opts?.code;
  }
}

export interface VerifiedSessionContext extends SessionPayload {
  isLocked: boolean;
  lockFailedAttempts: number;
  autoLockEnabled: boolean;
  autoLockMinutes: number;
  lastSeenAt: Date;
}

interface HandlerOptions {
  requireAuth?: boolean;
  requireAdmin?: boolean;
  allowWhenLocked?: boolean;
  maxBodyBytes?: number;
  /** Persist transport nonces in Postgres (true by default for stateful/auth routes; false for read-only public routes) */
  persistNonce?: boolean;
  /** Pre-decrypt in-memory ingress burst limit to prevent anonymous DB write amplification */
  ingressLimit?: {
    bucket: string;
    maxRequests: number;
    windowMs: number;
  };
  /** Enforce Vercel BotID invisible challenge BEFORE rate-limit DB writes, decryption, and scrypt */
  requireBotId?: boolean;
  /** Isolate cryptographically verified trusted devices from the shared anonymous global ingress pool */
  allowTrustedDeviceBypassIngress?: boolean;
  /** Pre-decrypt shared cross-instance rate limit (single fixed-key counter row, executed BEFORE nonce persistence) */
  sharedIngressLimit?: {
    keyPrefix: string;
    maxPerIp: number;
    maxGlobal: number;
    windowSeconds: number;
  };
  /** Optional predicate to skip refreshing `sessions.last_seen_at` (e.g. silent background polls) */
  shouldTouchSession?: (body: unknown) => boolean;
}

function isEnglishRequest(req: NextRequest): boolean {
  return (req.headers.get("x-xhome-locale") || "").trim().toLowerCase() === "en";
}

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
    // Fall through
  }

  throw new ApiError(
    isEnglishRequest(req) ? "Invalid request origin" : "非法请求来源",
    403
  );
}

async function readJsonWithByteLimit(
  req: NextRequest,
  maxBytes: number
): Promise<unknown> {
  const isEn = isEnglishRequest(req);
  const body = req.body;
  if (!body) {
    throw new ApiError(isEn ? "Request body is empty" : "请求体为空", 400);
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
        throw new ApiError(
          isEn ? "Request payload exceeds size limit" : "请求体超出大小限制",
          413
        );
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
    throw new ApiError(isEn ? "Invalid request format" : "请求格式无效", 400);
  }
}

/**
 * 实时核验数据库中的会话有效性：
 * 除验证 HMAC 签名与有效期外，必须联表校验会话未被撤销（revoked_at IS NULL）、
 * credential_version 与用户当前版本一致（改密/轮换密钥/停用后立刻全局失效）且账号未停用或删除中。
 */
async function resolveActiveSession(
  token: string | undefined
): Promise<VerifiedSessionContext | null> {
  const parsed = await verifySessionToken(token);
  if (!parsed) return null;

  const sid = normalizeUuid(parsed.sid);
  const uid = normalizeUuid(parsed.uid);
  const db = getDb();
  const now = new Date();
  const rows = await db
    .select({
      sid: sessions.id,
      isLocked: sessions.isLocked,
      lockFailedAttempts: sessions.lockFailedAttempts,
      lastSeenAt: sessions.lastSeenAt,
      uid: users.id,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
      deletingAt: users.deletingAt,
      autoLockEnabled: users.autoLockEnabled,
      autoLockMinutes: users.autoLockMinutes,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.id, sid),
        eq(sessions.userId, uid),
        eq(sessions.credentialVersion, users.credentialVersion),
        isNull(sessions.revokedAt),
        isNull(users.deletingAt),
        gt(sessions.expiresAt, now)
      )
    )
    .limit(1);

  const row = rows[0];
  if (!row || !row.isActive || row.deletingAt) return null;

  return {
    sid: normalizeUuid(row.sid),
    uid: normalizeUuid(row.uid),
    username: row.username,
    role: row.role,
    exp: parsed.exp,
    isLocked: row.isLocked,
    lockFailedAttempts: row.lockFailedAttempts,
    autoLockEnabled: row.autoLockEnabled,
    autoLockMinutes: row.autoLockMinutes,
    lastSeenAt: row.lastSeenAt,
  };
}

/**
 * 统一加密 API 安全网关高阶函数，按严格顺序执行防护链路：
 * 0. Origin 同源/白名单校验 + Vercel BotID 机器人拦截（零写库）
 * 1. 匿名接口内存突发限流（防写库放大）
 * 2. 流式按字节上限读取 JSON + 纯内存加密信封结构预检
 * 2b. PostgreSQL 原子共享入口限流（受信任设备走独立配额池，防陌生随机 IP 洪泛误伤机主）
 * 3. 登录态与管理员权限实时查库校验
 * 4. ECDH + AES-256-GCM 解密并写入 used_nonces 防重放
 * 5. 会话锁屏状态与服务端空闲超时硬拦截（返回 HTTP 423）
 * 6. 使用对应请求的 resKey 加密业务响应或错误消息返回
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
    trustedDevice: TrustedDevicePayload | null;
    applyResponse: (fn: (res: NextResponse) => void) => void;
  }) => Promise<TRes>
) {
  return async (req: NextRequest): Promise<NextResponse> => {
    let resKey: CryptoKey | null = null;
    let aad: Uint8Array | null = null;
    const isEn = isEnglishRequest(req);

    try {
      assertTrustedOrigin(req);

      // 0. Vercel BotID invisible challenge verification BEFORE any DB writes, decryption, or scrypt.
      // Only enforced on Vercel runtime (where VERCEL_OIDC_TOKEN is injected) unless BOTID_FORCE_CHECK=true.
      if (
        options.requireBotId &&
        (process.env.VERCEL === "1" || process.env.BOTID_FORCE_CHECK === "true")
      ) {
        const verification = await checkBotId();
        if (verification.isBot) {
          throw new ApiError(
            isEn
              ? "Security verification failed. Please refresh and try again."
              : "安全校验未通过，请刷新页面后重试",
            403
          );
        }
      }

      // 1. Pre-decrypt in-memory burst guard on anonymous endpoints (zero DB writes on flood!)
      const defaultAnonIngress = !options.requireAuth
        ? {
            bucket: `anon:${req.nextUrl.pathname}`,
            maxRequests: 60,
            windowMs: 60_000,
          }
        : undefined;
      const ingressCfg = options.ingressLimit ?? defaultAnonIngress;
      if (ingressCfg) {
        const ip = getTrustedClientIp(req);
        const burst = checkIngressBurstLimit({
          bucket: ingressCfg.bucket,
          ip,
          maxRequests: ingressCfg.maxRequests,
          windowMs: ingressCfg.windowMs,
        });
        if (!burst.allowed) {
          throw new ApiError(
            isEn
              ? `Too many requests. Retry in ${burst.retryAfterSeconds}s`
              : `请求过于频繁，请 ${burst.retryAfterSeconds} 秒后再试`,
            429
          );
        }
      }

      const cookieToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
      if (options.requireAuth && !cookieToken) {
        throw new ApiError(
          isEn ? "Session expired. Please sign in again." : "登录已过期，请重新登录",
          401
        );
      }

      // 2. Read & validate encrypted envelope structure FIRST (pure in-memory, ZERO DB writes on invalid JSON/envelopes)
      const rawBody = await readJsonWithByteLimit(
        req,
        options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
      );
      if (!validateEnvelopeStructure(rawBody)) {
        throw new ApiError(
          isEn
            ? "Encrypted request verification failed. Please refresh and retry."
            : "加密请求校验失败，请刷新页面重试",
          400,
          { code: "HANDSHAKE_INVALID" }
        );
      }

      // Pure in-memory HMAC verification of trusted-device cookie (zero DB reads)
      const trustedDevice = options.allowTrustedDeviceBypassIngress
        ? await verifyTrustedDeviceToken(
            req.cookies.get(TRUSTED_DEVICE_COOKIE_NAME)?.value
          )
        : null;

      // 2b. Atomic shared cross-instance ingress budget BEFORE decrypting & persisting used_nonces:
      // Checks BOTH per-IP and global budgets BEFORE writing:
      // - Exhausted IP -> 0 DB writes (does not drain global pool)
      // - Exhausted global -> 0 DB writes (does not create high-cardinality IP rows)
      // - Valid trusted devices use an isolated per-uid bucket so anonymous random-IP floods cannot DoS the owner
      if (options.sharedIngressLimit) {
        const ip = getTrustedClientIp(req);
        const useTrustedBucket = Boolean(
          options.allowTrustedDeviceBypassIngress && trustedDevice
        );
        const bucketPrefix = useTrustedBucket
          ? `${options.sharedIngressLimit.keyPrefix}:td:${sha256Hex(trustedDevice!.uid).slice(0, 16)}`
          : options.sharedIngressLimit.keyPrefix;
        const ingressLim = await consumeSharedIngressLimit({
          keyPrefix: bucketPrefix,
          ipKey: `${bucketPrefix}:ip:${sha256Hex(ip)}`,
          maxPerIp: useTrustedBucket
            ? Math.min(options.sharedIngressLimit.maxPerIp, 15)
            : options.sharedIngressLimit.maxPerIp,
          maxGlobal: useTrustedBucket
            ? 40
            : options.sharedIngressLimit.maxGlobal,
          windowSeconds: options.sharedIngressLimit.windowSeconds,
        });
        if (!ingressLim.allowed) {
          throw new ApiError(
            ingressLim.reason === "ip"
              ? isEn
                ? `Too many requests. Retry in ${ingressLim.retryAfterSeconds}s`
                : `请求过于频繁，请 ${ingressLim.retryAfterSeconds} 秒后再试`
              : isEn
                ? `High traffic right now. Retry in ${ingressLim.retryAfterSeconds}s`
                : `当前请求量过高，请 ${ingressLim.retryAfterSeconds} 秒后再试`,
            429
          );
        }
      }

      // 3. Verify session BEFORE persisting nonces for authenticated routes
      const session = cookieToken
        ? await resolveActiveSession(cookieToken)
        : null;

      if (options.requireAuth && !session) {
        // Clear revoked/invalid cookie on 401 so middleware never traps browser in redirect loop
        throw new ApiError(
          isEn
            ? "Session expired or revoked. Please sign in again."
            : "会话已失效或已被撤销，请重新登录",
          401,
          { clearSessionCookie: true }
        );
      }

      let decrypted: { payload: TBody; resKey: CryptoKey; aad: Uint8Array };
      try {
        decrypted = await decryptServerRequest<TBody>(rawBody, {
          method: req.method,
          pathname: req.nextUrl.pathname,
          persistNonce: options.persistNonce ?? true,
        });
      } catch (decErr) {
        const isReplay =
          decErr instanceof Error && decErr.message.includes("replay");
        const msg = isReplay
          ? isEn
            ? "Replayed request blocked. Please refresh and retry."
            : "请求已被重放拦截，请刷新重试"
          : isEn
            ? "Encrypted request verification failed. Please refresh and retry."
            : "加密请求校验失败，请刷新页面重试";
        throw new ApiError(
          msg,
          400,
          isReplay ? undefined : { code: "HANDSHAKE_INVALID" }
        );
      }

      resKey = decrypted.resKey;
      aad = decrypted.aad;

      if (options.requireAdmin && session?.role !== "admin") {
        throw new ApiError(
          isEn ? "Administrator permission required" : "无权限访问管理员功能",
          403
        );
      }

      // 3. Enforce per-session lock AND server-side inactivity timeout
      if (options.requireAuth && session && !options.allowWhenLocked) {
        if (session.isLocked) {
          throw new ApiError(
            isEn
              ? "Session is locked. Please unlock with your Vault Key."
              : "当前会话处于锁定状态，请先输入个人密钥解锁",
            423
          );
        }

        const nowMs = Date.now();
        if (session.autoLockEnabled) {
          const idleMs = nowMs - session.lastSeenAt.getTime();
          if (idleMs > Math.max(1, session.autoLockMinutes) * 60_000) {
            const neonSql = getNeonSql();
            await neonSql.transaction((tx) => [
              tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${session.uid}`}))`,
              tx`
                UPDATE sessions
                SET is_locked = true
                WHERE id = ${session.sid}::uuid
                  AND user_id = ${session.uid}::uuid
                  AND revoked_at IS NULL
              `,
            ]);
            throw new ApiError(
              isEn
                ? "Session automatically locked due to inactivity."
                : "长时间无操作，当前会话已自动锁定",
              423
            );
          }
        }

        // Throttled refresh of server-side session lastSeenAt (scales with short autoLockMinutes)
        // Skip refresh for passive background polls so server-side idle timeout remains accurate.
        const touchAllowed = options.shouldTouchSession
          ? options.shouldTouchSession(decrypted.payload)
          : true;
        const refreshIntervalMs = session.autoLockEnabled
          ? Math.min(
              LAST_SEEN_REFRESH_INTERVAL_MS,
              Math.max(
                5_000,
                Math.floor(Math.max(1, session.autoLockMinutes) * 60_000 * 0.25)
              )
            )
          : LAST_SEEN_REFRESH_INTERVAL_MS;
        if (touchAllowed && nowMs - session.lastSeenAt.getTime() >= refreshIntervalMs) {
          const db = getDb();
          await db
            .update(sessions)
            .set({ lastSeenAt: new Date(nowMs) })
            .where(eq(sessions.id, session.sid));
        }
      }

      const responseModifiers: Array<(res: NextResponse) => void> = [];
      const result = await handler({
        req,
        body: decrypted.payload,
        session,
        trustedDevice,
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
        let response: NextResponse;
        const errPayload = err.code
          ? { ok: false, error: err.message, code: err.code }
          : { ok: false, error: err.message };
        if (resKey && aad) {
          const encryptedErr = await encryptServerResponse(
            errPayload,
            resKey,
            aad
          );
          response = NextResponse.json(encryptedErr, { status: err.status });
        } else {
          response = NextResponse.json(errPayload, { status: err.status });
        }
        if (err.clearSessionCookie) {
          response.cookies.set(
            SESSION_COOKIE_NAME,
            "",
            getSessionCookieOptions(req, 0)
          );
        }
        return response;
      }

      const traceId = crypto.randomUUID().slice(0, 8);
      console.error(
        `[xHome API Error][trace=${traceId}][path=${req.nextUrl.pathname}]`,
        formatSafeServerError(err)
      );

      const safeMessage = isEn
        ? `Internal server error (trace: ${traceId})`
        : `服务器内部错误（追踪号：${traceId}）`;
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
