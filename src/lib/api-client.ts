"use client";

import {
  decryptClientResponse,
  encryptClientRequest,
  type EncryptedResponseEnvelope,
} from "./crypto/transport-shared";

let cachedServerPubKey: string | null = null;
let pubKeyPromise: Promise<string> | null = null;

async function getServerPublicKey(): Promise<string> {
  if (cachedServerPubKey) return cachedServerPubKey;
  if (!pubKeyPromise) {
    pubKeyPromise = fetch("/api/handshake", {
      method: "GET",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("加密握手失败");
        const json = (await res.json()) as { pk?: string };
        if (!json.pk) throw new Error("无效的服务端握手公钥");
        cachedServerPubKey = json.pk;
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
    },
    body: JSON.stringify(envelope),
    credentials: "include",
    cache: "no-store",
  });

  const rawJson = (await response.json().catch(() => null)) as
    | EncryptedResponseEnvelope
    | { ok?: boolean; error?: string }
    | null;

  if (!rawJson) {
    throw new ClientApiError(
      `请求失败 (HTTP ${response.status})`,
      response.status
    );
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
        decrypted.error || `请求失败 (HTTP ${response.status})`,
        response.status
      );
    }
    return decrypted.data as TResponse;
  }

  // Plaintext HTTP 400 envelope failure -> server transport key may have rotated; refresh handshake once!
  if (
    !_retriedHandshake &&
    response.status === 400 &&
    "error" in rawJson &&
    typeof rawJson.error === "string" &&
    rawJson.error.includes("加密请求校验失败")
  ) {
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
    "error" in rawJson && rawJson.error
      ? rawJson.error
      : `请求失败 (HTTP ${response.status})`;
  throw new ClientApiError(fallbackErr, response.status);
}
