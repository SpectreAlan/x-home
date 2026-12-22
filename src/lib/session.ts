import type { NextRequest } from "next/server";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  toArrayBuffer,
  utf8ToBytes,
} from "./crypto/encoding";

export const SESSION_COOKIE_NAME = "xhome_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

export const TRUSTED_DEVICE_COOKIE_NAME = "xhome_trusted_device";
export const TRUSTED_DEVICE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

export interface SessionPayload {
  sid: string; // Server-side session row UUID (revokable)
  uid: string;
  username: string;
  role: "admin" | "user";
  exp: number; // Unix seconds
}

export interface TrustedDevicePayload {
  uid: string;
  cv: number; // Bound to users.credential_version; changing password revokes all trusted devices
  exp: number; // Unix seconds
}

export interface OtpChannelSelectPayload {
  uid: string;
  cv: number; // Bound to users.credential_version; password/push-channel mutation immediately invalidates token
  exp: number; // Unix seconds
}

export interface RegisterOtpTokenPayload {
  jti: string; // Single-use challenge UUID (consumed in used_nonces upon completion)
  u: string; // SHA-256 hex of target username
  fp: string; // SHA-256 hex of push channel fingerprint
  ch: string; // Salted/HMAC OTP hash bound to jti (never plaintext OTP)
  exp: number; // Unix seconds
}

export interface PushChannelOtpTokenPayload {
  jti: string; // Single-use OTP challenge UUID (consumed in used_nonces upon verify)
  uid: string; // Authenticated user UUID
  sid: string; // Authenticated session UUID
  fp: string; // SHA-256 hex of target push channel fingerprint
  ch: string; // Salted/HMAC OTP hash bound to jti
  exp: number; // Unix seconds
}

export interface PushChannelVerifiedTokenPayload {
  jti: string; // Single-use proof UUID (consumed in used_nonces when saving channel)
  uid: string; // Authenticated user UUID
  sid: string; // Authenticated session UUID
  fp: string; // SHA-256 hex of verified push channel fingerprint
  exp: number; // Unix seconds
}

const MIN_PROD_SESSION_SECRET_LEN = 32;

function getSessionSecret(): string {
  const secret =
    process.env.SERVER_SESSION_SECRET || process.env.SERVER_MASTER_KEY;
  if (!secret || secret.length < MIN_PROD_SESSION_SECRET_LEN) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `SERVER_SESSION_SECRET or SERVER_MASTER_KEY must be configured in production (min ${MIN_PROD_SESSION_SECRET_LEN} chars).`
      );
    }
    return "dev-fallback-server-master-key-change-in-production-0123456789";
  }
  return secret;
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return base64ToBytes(padded + "=".repeat(padLen));
}

/**
 * 使用按域隔离的 HMAC-SHA256 密钥签名与校验令牌：
 * - "xhome-session-v2"：主会话 Cookie（xhome_session，HttpOnly + SameSite=Lax + 生产强制 Secure）
 * - "xhome-trusted-device-v1"：受信任设备 Cookie（xhome_trusted_device，绑定 uid + credentialVersion）
 * - "xhome-otp-channel-select-v1"：登录多渠道选择短期令牌
 * - "xhome-register-otp-v1"：注册阶段推送验证码挑战令牌
 * - "xhome-push-channel-otp-v1"：新建推送渠道验证码挑战令牌
 * - "xhome-push-channel-verified-v1"：新建推送渠道验证码校验通过凭证
 */
async function getHmacKey(domain = "xhome-session-v2"): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBuffer(utf8ToBytes(`${domain}:${getSessionSecret()}`)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

export function getSessionCookieOptions(
  req: NextRequest,
  maxAge = SESSION_MAX_AGE_SECONDS
) {
  const isProd = process.env.NODE_ENV === "production";
  const allowInsecureLocal =
    process.env.ALLOW_INSECURE_LOCAL_COOKIE === "true" &&
    (req.nextUrl.hostname === "localhost" || req.nextUrl.hostname === "127.0.0.1");

  const secure = isProd
    ? !allowInsecureLocal
    : req.nextUrl.protocol === "https:";

  return {
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

export async function signSessionToken(
  payload: Omit<SessionPayload, "exp">,
  maxAgeSeconds = SESSION_MAX_AGE_SECONDS
): Promise<string> {
  const fullPayload: SessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + maxAgeSeconds,
  };
  const body = toBase64Url(utf8ToBytes(JSON.stringify(fullPayload)));
  const key = await getHmacKey();
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(utf8ToBytes(body))
  );
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifySessionToken(
  token: string | undefined | null
): Promise<SessionPayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;

  try {
    const key = await getHmacKey();
    const valid = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(fromBase64Url(sigStr)),
      toArrayBuffer(utf8ToBytes(body))
    );
    if (!valid) return null;

    const payload = JSON.parse(
      bytesToUtf8(fromBase64Url(body))
    ) as SessionPayload;
    if (!payload.sid || !payload.uid || !payload.username || !payload.exp) {
      return null;
    }
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function getTrustedDeviceCookieOptions(
  req: NextRequest,
  maxAge = TRUSTED_DEVICE_MAX_AGE_SECONDS
) {
  return getSessionCookieOptions(req, maxAge);
}

export async function signTrustedDeviceToken(
  payload: Omit<TrustedDevicePayload, "exp">,
  maxAgeSeconds = TRUSTED_DEVICE_MAX_AGE_SECONDS
): Promise<string> {
  const fullPayload: TrustedDevicePayload = {
    uid: payload.uid,
    cv: payload.cv,
    exp: Math.floor(Date.now() / 1000) + maxAgeSeconds,
  };
  const body = toBase64Url(utf8ToBytes(JSON.stringify(fullPayload)));
  const key = await getHmacKey("xhome-trusted-device-v1");
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(utf8ToBytes(body))
  );
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyTrustedDeviceToken(
  token: string | undefined | null
): Promise<TrustedDevicePayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;

  try {
    const key = await getHmacKey("xhome-trusted-device-v1");
    const valid = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(fromBase64Url(sigStr)),
      toArrayBuffer(utf8ToBytes(body))
    );
    if (!valid) return null;

    const payload = JSON.parse(
      bytesToUtf8(fromBase64Url(body))
    ) as TrustedDevicePayload;
    if (
      typeof payload.uid !== "string" ||
      !payload.uid ||
      typeof payload.cv !== "number" ||
      !Number.isInteger(payload.cv) ||
      payload.cv < 1 ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export const OTP_SELECT_TOKEN_MAX_AGE_SECONDS = 300; // 5 minutes

export async function signOtpSelectToken(
  payload: Omit<OtpChannelSelectPayload, "exp">,
  maxAgeSeconds = OTP_SELECT_TOKEN_MAX_AGE_SECONDS
): Promise<string> {
  const fullPayload: OtpChannelSelectPayload = {
    uid: payload.uid,
    cv: payload.cv,
    exp: Math.floor(Date.now() / 1000) + maxAgeSeconds,
  };
  const body = toBase64Url(utf8ToBytes(JSON.stringify(fullPayload)));
  const key = await getHmacKey("xhome-otp-channel-select-v1");
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(utf8ToBytes(body))
  );
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyOtpSelectToken(
  token: string | undefined | null
): Promise<OtpChannelSelectPayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;

  try {
    const key = await getHmacKey("xhome-otp-channel-select-v1");
    const valid = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(fromBase64Url(sigStr)),
      toArrayBuffer(utf8ToBytes(body))
    );
    if (!valid) return null;

    const payload = JSON.parse(
      bytesToUtf8(fromBase64Url(body))
    ) as OtpChannelSelectPayload;
    if (
      typeof payload.uid !== "string" ||
      !payload.uid ||
      typeof payload.cv !== "number" ||
      !Number.isInteger(payload.cv) ||
      payload.cv < 1 ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export const REGISTER_OTP_TOKEN_MAX_AGE_SECONDS = 300; // 5 minutes

export async function signRegisterOtpToken(
  payload: Omit<RegisterOtpTokenPayload, "exp">,
  maxAgeSeconds = REGISTER_OTP_TOKEN_MAX_AGE_SECONDS
): Promise<string> {
  const fullPayload: RegisterOtpTokenPayload = {
    jti: payload.jti,
    u: payload.u,
    fp: payload.fp,
    ch: payload.ch,
    exp: Math.floor(Date.now() / 1000) + maxAgeSeconds,
  };
  const body = toBase64Url(utf8ToBytes(JSON.stringify(fullPayload)));
  const key = await getHmacKey("xhome-register-otp-v1");
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(utf8ToBytes(body))
  );
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyRegisterOtpToken(
  token: string | undefined | null
): Promise<RegisterOtpTokenPayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;

  try {
    const key = await getHmacKey("xhome-register-otp-v1");
    const valid = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(fromBase64Url(sigStr)),
      toArrayBuffer(utf8ToBytes(body))
    );
    if (!valid) return null;

    const payload = JSON.parse(
      bytesToUtf8(fromBase64Url(body))
    ) as RegisterOtpTokenPayload;
    if (
      typeof payload.jti !== "string" ||
      !payload.jti ||
      typeof payload.u !== "string" ||
      payload.u.length !== 64 ||
      typeof payload.fp !== "string" ||
      payload.fp.length !== 64 ||
      typeof payload.ch !== "string" ||
      !payload.ch ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export const PUSH_CHANNEL_OTP_TOKEN_MAX_AGE_SECONDS = 300; // 5 minutes

export async function signPushChannelOtpToken(
  payload: Omit<PushChannelOtpTokenPayload, "exp">,
  maxAgeSeconds = PUSH_CHANNEL_OTP_TOKEN_MAX_AGE_SECONDS
): Promise<string> {
  const fullPayload: PushChannelOtpTokenPayload = {
    jti: payload.jti,
    uid: payload.uid,
    sid: payload.sid,
    fp: payload.fp,
    ch: payload.ch,
    exp: Math.floor(Date.now() / 1000) + maxAgeSeconds,
  };
  const body = toBase64Url(utf8ToBytes(JSON.stringify(fullPayload)));
  const key = await getHmacKey("xhome-push-channel-otp-v1");
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(utf8ToBytes(body))
  );
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyPushChannelOtpToken(
  token: string | undefined | null
): Promise<PushChannelOtpTokenPayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;

  try {
    const key = await getHmacKey("xhome-push-channel-otp-v1");
    const valid = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(fromBase64Url(sigStr)),
      toArrayBuffer(utf8ToBytes(body))
    );
    if (!valid) return null;

    const payload = JSON.parse(
      bytesToUtf8(fromBase64Url(body))
    ) as PushChannelOtpTokenPayload;
    if (
      typeof payload.jti !== "string" ||
      !payload.jti ||
      typeof payload.uid !== "string" ||
      !payload.uid ||
      typeof payload.sid !== "string" ||
      !payload.sid ||
      typeof payload.fp !== "string" ||
      payload.fp.length !== 64 ||
      typeof payload.ch !== "string" ||
      !payload.ch ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export const PUSH_CHANNEL_VERIFIED_TOKEN_MAX_AGE_SECONDS = 300; // 5 minutes

export async function signPushChannelVerifiedToken(
  payload: Omit<PushChannelVerifiedTokenPayload, "exp">,
  maxAgeSeconds = PUSH_CHANNEL_VERIFIED_TOKEN_MAX_AGE_SECONDS
): Promise<string> {
  const fullPayload: PushChannelVerifiedTokenPayload = {
    jti: payload.jti,
    uid: payload.uid,
    sid: payload.sid,
    fp: payload.fp,
    exp: Math.floor(Date.now() / 1000) + maxAgeSeconds,
  };
  const body = toBase64Url(utf8ToBytes(JSON.stringify(fullPayload)));
  const key = await getHmacKey("xhome-push-channel-verified-v1");
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(utf8ToBytes(body))
  );
  return `${body}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyPushChannelVerifiedToken(
  token: string | undefined | null
): Promise<PushChannelVerifiedTokenPayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;

  try {
    const key = await getHmacKey("xhome-push-channel-verified-v1");
    const valid = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(fromBase64Url(sigStr)),
      toArrayBuffer(utf8ToBytes(body))
    );
    if (!valid) return null;

    const payload = JSON.parse(
      bytesToUtf8(fromBase64Url(body))
    ) as PushChannelVerifiedTokenPayload;
    if (
      typeof payload.jti !== "string" ||
      !payload.jti ||
      typeof payload.uid !== "string" ||
      !payload.uid ||
      typeof payload.sid !== "string" ||
      !payload.sid ||
      typeof payload.fp !== "string" ||
      payload.fp.length !== 64 ||
      typeof payload.exp !== "number"
    ) {
      return null;
    }
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
