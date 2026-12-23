"use client";

import { base64ToBytes } from "./crypto/encoding";
import {
  decryptClientResponse,
  encryptClientRequest,
  type EncryptedResponseEnvelope,
} from "./crypto/transport-shared";
import { getActiveClientLocale } from "./i18n";

const TRANSPORT_PK_STORAGE_KEY = "xhome_transport_pk_v1";
const TRANSPORT_PK_META_NAME = "xhome-transport-pk";

let cachedServerPubKey: string | null = null;
let pubKeyPromise: Promise<string> | null = null;
/**
 * 一旦服务端热轮换 SERVER_TRANSPORT_SECRET 并触发 400 重试，标记忽略首屏静态 HTML 中可能过期的 <meta> 公钥，
 * 强制走 /api/handshake 拉取最新公钥并写入 sessionStorage。
 */
let metaBootstrapInvalidated = false;

function isValidP256PublicKeyBase64(candidate: string | null | undefined): candidate is string {
  if (!candidate || candidate.length < 80 || candidate.length > 100) return false;
  try {
    const bytes = base64ToBytes(candidate);
    return bytes.byteLength === 65 && bytes[0] === 0x04;
  } catch {
    return false;
  }
}

function readCachedTransportPublicKey(): string | null {
  if (typeof window === "undefined") return null;

  // 1. 优先读取 sessionStorage（支持热轮换后在当前标签页内覆盖静态 HTML 中的旧 meta 公钥）
  try {
    const stored = window.sessionStorage.getItem(TRANSPORT_PK_STORAGE_KEY);
    if (isValidP256PublicKeyBase64(stored)) {
      return stored;
    }
  } catch {
    // 隐私模式或禁用 storage 时静默降级
  }

  // 2. 次优读取首屏 HTML 服务端直出 <meta name="xhome-transport-pk">（零 RTT，开屏直连 /api/auth/me）
  if (!metaBootstrapInvalidated && typeof document !== "undefined") {
    const meta = document.querySelector<HTMLMetaElement>(
      `meta[name="${TRANSPORT_PK_META_NAME}"]`
    );
    const metaPk = meta?.content?.trim();
    if (isValidP256PublicKeyBase64(metaPk)) {
      return metaPk;
    }
  }

  return null;
}

function writeSessionTransportPublicKey(pk: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(TRANSPORT_PK_STORAGE_KEY, pk);
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

async function getServerPublicKey(): Promise<string> {
  if (cachedServerPubKey) return cachedServerPubKey;

  const preloaded = readCachedTransportPublicKey();
  if (preloaded) {
    cachedServerPubKey = preloaded;
    return preloaded;
  }

  if (!pubKeyPromise) {
    const isEn = getActiveClientLocale() === "en";
    pubKeyPromise = fetch("/api/handshake", {
      method: "GET",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(
            isEn ? "Encrypted handshake failed" : "加密握手失败"
          );
        }
        const json = (await res.json()) as { pk?: string };
        if (!isValidP256PublicKeyBase64(json.pk)) {
          throw new Error(
            isEn ? "Invalid server handshake public key" : "无效的服务端握手公钥"
          );
        }
        cachedServerPubKey = json.pk;
        writeSessionTransportPublicKey(json.pk);
        return json.pk;
      })
      .finally(() => {
        pubKeyPromise = null;
      });
  }
  return pubKeyPromise;
}

export class ClientApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function normalizePathname(url: string): string {
  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return url.split("?")[0];
  }
}

export function invalidateServerPublicKeyCache() {
  cachedServerPubKey = null;
  metaBootstrapInvalidated = true;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(TRANSPORT_PK_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

/**
 * Sends an end-to-end application-layer encrypted API call using ephemeral ECDH + AES-256-GCM,
 * binding HTTP method and pathname into AES-GCM AAD.
 * Automatically refreshes the handshake public key and retries ONCE if the server rotated
 * `SERVER_TRANSPORT_SECRET` while the tab was open.
 */
export async function securePost<TResponse = unknown>(
  url: string,
  payload: unknown = {},
  _retriedHandshake = false
): Promise<TResponse> {
  const locale = getActiveClientLocale();
  const isEn = locale === "en";
  const serverPk = await getServerPublicKey();
  const pathname = normalizePathname(url);
  const { envelope, resKey, aad } = await encryptClientRequest(
    serverPk,
    payload,
    { method: "POST", pathname }
  );

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-xhome-locale": locale,
    },
    body: JSON.stringify(envelope),
    credentials: "include",
    cache: "no-store",
  });

  const rawJson = (await response.json().catch(() => null)) as
    | EncryptedResponseEnvelope
    | { ok?: boolean; error?: string; code?: string }
    | null;

  const genericHttpErr = isEn
    ? `Request failed (HTTP ${response.status})`
    : `请求失败 (HTTP ${response.status})`;

  if (!rawJson) {
    throw new ClientApiError(genericHttpErr, response.status);
  }

  if ("v" in rawJson && rawJson.v === 1 && rawJson.iv && rawJson.data) {
    const decrypted = await decryptClientResponse<{
      ok: boolean;
      data?: TResponse;
      error?: string;
    }>(rawJson as EncryptedResponseEnvelope, resKey, aad);

    if (!decrypted.ok || !response.ok) {
      if (typeof window !== "undefined") {
        if (response.status === 423) {
          window.dispatchEvent(new Event("xhome:server-locked"));
        } else if (
          response.status === 401 &&
          !pathname.startsWith("/api/auth/login")
        ) {
          window.dispatchEvent(new Event("xhome:session-revoked"));
        }
      }
      throw new ClientApiError(
        decrypted.error || genericHttpErr,
        response.status
      );
    }
    return decrypted.data as TResponse;
  }

  // Plaintext HTTP 400 envelope failure -> server transport key may have rotated; refresh handshake once!
  const isHandshakeFailure =
    response.status === 400 &&
    (("code" in rawJson && rawJson.code === "HANDSHAKE_INVALID") ||
      ("error" in rawJson &&
        typeof rawJson.error === "string" &&
        (rawJson.error.includes("加密请求校验失败") ||
          rawJson.error.includes("Encrypted request verification failed"))));

  if (!_retriedHandshake && isHandshakeFailure) {
    invalidateServerPublicKeyCache();
    return securePost<TResponse>(url, payload, true);
  }

  if (typeof window !== "undefined") {
    if (response.status === 423) {
      window.dispatchEvent(new Event("xhome:server-locked"));
    } else if (
      response.status === 401 &&
      !pathname.startsWith("/api/auth/login")
    ) {
      window.dispatchEvent(new Event("xhome:session-revoked"));
    }
  }

  const fallbackErr =
    "error" in rawJson && rawJson.error ? rawJson.error : genericHttpErr;
  throw new ClientApiError(fallbackErr, response.status);
}
