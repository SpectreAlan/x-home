import crypto from "node:crypto";
import { z } from "zod";
import { getDb } from "@/db";
import { usedNonces } from "@/db/schema";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toArrayBuffer,
} from "./encoding";
import {
  buildTransportAad,
  deriveTransportKeys,
  type EncryptedRequestEnvelope,
  type EncryptedResponseEnvelope,
} from "./transport-shared";

// Bounded in-memory fast-path cache (never grows unbounded)
const seenNonces = new Map<string, number>();
const MAX_NONCE_CACHE_SIZE = 2_000;
const MAX_CLOCK_SKEW_MS = 120_000;

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const envelopeSchema = z.object({
  v: z.literal(1),
  cpk: z.string().min(80).max(100).regex(BASE64_REGEX),
  ts: z.number().int().finite(),
  nonce: z.string().min(20).max(32).regex(BASE64_REGEX),
  iv: z.string().min(16).max(24).regex(BASE64_REGEX),
  data: z.string().min(20).regex(BASE64_REGEX),
});

const MIN_PROD_TRANSPORT_SECRET_LEN = 32;

function getTransportSecret(): string {
  const secret =
    process.env.SERVER_TRANSPORT_SECRET || process.env.SERVER_MASTER_KEY;
  if (!secret || secret.length < MIN_PROD_TRANSPORT_SECRET_LEN) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `SERVER_TRANSPORT_SECRET or SERVER_MASTER_KEY must be set in production (min ${MIN_PROD_TRANSPORT_SECRET_LEN} chars).`
      );
    }
    return "dev-fallback-server-master-key-change-in-production-0123456789";
  }
  return secret;
}

function getServerECDH() {
  const hash = crypto
    .createHash("sha256")
    .update(`xhome-ecdh-p256-v1:${getTransportSecret()}`)
    .digest();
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

function cacheNonceLocally(nonceKey: string, expiresAtMs: number) {
  const now = Date.now();
  if (seenNonces.size >= MAX_NONCE_CACHE_SIZE) {
    for (const [k, exp] of seenNonces.entries()) {
      if (exp <= now || seenNonces.size >= MAX_NONCE_CACHE_SIZE) {
        seenNonces.delete(k);
        if (seenNonces.size < MAX_NONCE_CACHE_SIZE * 0.8) break;
      }
    }
  }
  seenNonces.set(nonceKey, expiresAtMs);
}

/**
 * Pure in-memory structural validation of an encrypted request envelope (ZERO DB writes).
 * Rejects malformed JSON, invalid base64 lengths, bad public key headers, or expired timestamps
 * before touching shared rate-limit tables.
 */
export function validateEnvelopeStructure(rawEnvelope: unknown): boolean {
  const parsed = envelopeSchema.safeParse(rawEnvelope);
  if (!parsed.success) return false;
  const envelope = parsed.data;
  const now = Date.now();
  if (
    !Number.isFinite(envelope.ts) ||
    Math.abs(now - envelope.ts) > MAX_CLOCK_SKEW_MS
  ) {
    return false;
  }
  try {
    const cpkBytes = base64ToBytes(envelope.cpk);
    const nonceBytes = base64ToBytes(envelope.nonce);
    const ivBytes = base64ToBytes(envelope.iv);
    if (cpkBytes.byteLength !== 65 || cpkBytes[0] !== 0x04) return false;
    if (nonceBytes.byteLength !== 16) return false;
    if (ivBytes.byteLength !== 12) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates envelope strictly, decrypts AES-GCM with method+pathname AAD,
 * and registers nonce ONLY AFTER successful authenticated decryption (both local cache + shared DB).
 */
export async function decryptServerRequest<T = Record<string, unknown>>(
  rawEnvelope: unknown,
  context: { method: string; pathname: string; persistNonce?: boolean }
): Promise<{ payload: T; resKey: CryptoKey; aad: Uint8Array }> {
  const parsed = envelopeSchema.safeParse(rawEnvelope);
  if (!parsed.success) {
    throw new Error("Invalid encrypted request envelope");
  }
  const envelope: EncryptedRequestEnvelope = parsed.data;

  const now = Date.now();
  if (!Number.isFinite(envelope.ts) || Math.abs(now - envelope.ts) > MAX_CLOCK_SKEW_MS) {
    throw new Error("Request timestamp expired or clock skew too large");
  }

  const cpkBytes = base64ToBytes(envelope.cpk);
  const nonceBytes = base64ToBytes(envelope.nonce);
  const ivBytes = base64ToBytes(envelope.iv);
  if (cpkBytes.byteLength !== 65 || cpkBytes[0] !== 0x04) {
    throw new Error("Invalid client public key format");
  }
  if (nonceBytes.byteLength !== 16) {
    throw new Error("Invalid nonce length");
  }
  if (ivBytes.byteLength !== 12) {
    throw new Error("Invalid IV length");
  }

  const nonceScopeKey = `${context.method.toUpperCase()}:${context.pathname}:${envelope.nonce}`;
  const cachedExp = seenNonces.get(nonceScopeKey);
  if (cachedExp && cachedExp > now) {
    throw new Error("Duplicate request nonce detected (replay blocked)");
  }

  // Decrypt FIRST before mutating any nonce cache or database
  const ecdh = getServerECDH();
  const sharedSecret = ecdh.computeSecret(Buffer.from(cpkBytes));

  const aad = buildTransportAad(
    context.method,
    context.pathname,
    envelope.ts,
    envelope.nonce
  );
  const { reqKey, resKey } = await deriveTransportKeys(
    new Uint8Array(sharedSecret),
    envelope.nonce
  );

  const plain = await globalThis.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(ivBytes),
      additionalData: toArrayBuffer(aad),
    },
    reqKey,
    toArrayBuffer(base64ToBytes(envelope.data))
  );

  const payload = JSON.parse(bytesToUtf8(new Uint8Array(plain))) as T;

  // Register nonce ONLY after authenticated decryption succeeds
  const expiresAtMs = now + MAX_CLOCK_SKEW_MS * 2;
  if (context.persistNonce !== false) {
    const db = getDb();
    const inserted = await db
      .insert(usedNonces)
      .values({
        nonce: nonceScopeKey,
        expiresAt: new Date(expiresAtMs),
      })
      .onConflictDoNothing()
      .returning({ nonce: usedNonces.nonce });

    if (inserted.length === 0) {
      cacheNonceLocally(nonceScopeKey, expiresAtMs);
      throw new Error("Duplicate request nonce detected (replay blocked)");
    }
  }
  cacheNonceLocally(nonceScopeKey, expiresAtMs);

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
    toArrayBuffer(new TextEncoder().encode(JSON.stringify(data)))
  );
  return {
    v: 1,
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(cipher)),
  };
}
