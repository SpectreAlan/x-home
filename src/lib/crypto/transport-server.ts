import crypto from "node:crypto";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
} from "./encoding";
import {
  deriveTransportKeys,
  type EncryptedRequestEnvelope,
  type EncryptedResponseEnvelope,
} from "./transport-shared";

// In-memory short-lived replay nonce cache per warm instance (timestamp window ±120s)
const seenNonces = new Map<string, number>();
const MAX_CLOCK_SKEW_MS = 120_000;

function getMasterSecret(): string {
  const secret = process.env.SERVER_MASTER_KEY;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SERVER_MASTER_KEY must be set in production (min 16 chars).");
    }
    return "dev-fallback-server-master-key-change-in-production-0123456789";
  }
  return secret;
}

function getServerECDH() {
  const hash = crypto
    .createHash("sha256")
    .update(`xhome-ecdh-p256-v1:${getMasterSecret()}`)
    .digest();
  // Ensure scalar is strictly in [1, n-1] for P-256
  hash[0] = hash[0] & 0x7f;
  if (hash.every((b) => b === 0)) {
    hash[31] = 1;
  }
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.setPrivateKey(hash);
  return ecdh;
}

export function getServerTransportPublicKeyBase64(): string {
  const ecdh = getServerECDH();
  return ecdh.getPublicKey().toString("base64");
}

function pruneNonces(now: number) {
  if (seenNonces.size < 500) return;
  for (const [k, exp] of seenNonces.entries()) {
    if (exp < now) seenNonces.delete(k);
  }
}

export async function decryptServerRequest<T = Record<string, unknown>>(
  envelope: EncryptedRequestEnvelope
): Promise<{ payload: T; resKey: CryptoKey; aad: Uint8Array }> {
  if (!envelope || envelope.v !== 1 || !envelope.cpk || !envelope.nonce || !envelope.iv || !envelope.data) {
    throw new Error("Invalid encrypted request envelope");
  }

  const now = Date.now();
  if (Math.abs(now - envelope.ts) > MAX_CLOCK_SKEW_MS) {
    throw new Error("Request timestamp expired or clock skew too large");
  }

  pruneNonces(now);
  if (seenNonces.has(envelope.nonce)) {
    throw new Error("Duplicate request nonce detected (replay blocked)");
  }
  seenNonces.set(envelope.nonce, now + MAX_CLOCK_SKEW_MS);

  const ecdh = getServerECDH();
  const clientPubBuf = Buffer.from(envelope.cpk, "base64");
  const sharedSecret = ecdh.computeSecret(clientPubBuf);

  const aad = utf8ToBytes(`${envelope.ts}|${envelope.nonce}`);
  const { reqKey, resKey } = await deriveTransportKeys(
    new Uint8Array(sharedSecret),
    envelope.nonce
  );

  const plain = await globalThis.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(base64ToBytes(envelope.iv)),
      additionalData: toArrayBuffer(aad),
    },
    reqKey,
    toArrayBuffer(base64ToBytes(envelope.data))
  );

  const payload = JSON.parse(bytesToUtf8(new Uint8Array(plain))) as T;
  return { payload, resKey, aad };
}

export async function encryptServerResponse(
  data: unknown,
  resKey: CryptoKey,
  aad: Uint8Array
): Promise<EncryptedResponseEnvelope> {
  const iv = randomBytes(12);
  const cipher = await globalThis.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    resKey,
    toArrayBuffer(utf8ToBytes(JSON.stringify(data)))
  );
  return {
    v: 1,
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(cipher)),
  };
}
