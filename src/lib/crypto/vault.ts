import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
} from "./encoding";

const PBKDF2_ITERATIONS = 310_000;

export interface EncryptedBlob {
  ciphertext: string;
  iv: string;
}

/**
 * Derive a 256-bit AES-GCM Key Encryption Key (KEK) from user's personal Vault Key + salt.
 */
export async function deriveKEK(
  vaultKey: string,
  saltBase64: string
): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle;
  const keyMaterial = await subtle.importKey(
    "raw",
    toArrayBuffer(utf8ToBytes(vaultKey)),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(base64ToBytes(saltBase64)),
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Generate a fresh random 256-bit Data Encryption Key (DEK) as raw bytes.
 */
export function generateRawDEK(): Uint8Array {
  return randomBytes(32);
}

export async function importDEK(rawDek: Uint8Array): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "raw",
    toArrayBuffer(rawDek),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Computes a one-way SHA-256 commitment to the raw DEK so the server can
 * verify unlock requests without ever knowing the user's Vault Key or DEK.
 */
export async function computeDekProof(rawDek: Uint8Array): Promise<string> {
  const prefix = utf8ToBytes("xhome-dek-proof-v1:");
  const combined = new Uint8Array(prefix.byteLength + rawDek.byteLength);
  combined.set(prefix, 0);
  combined.set(rawDek, prefix.byteLength);
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    toArrayBuffer(combined)
  );
  return bytesToBase64(new Uint8Array(digest));
}

/**
 * Wrap raw DEK bytes with user's KEK -> "ivBase64.cipherBase64"
 */
export async function wrapBytesWithKEK(
  secretBytes: Uint8Array,
  kek: CryptoKey
): Promise<string> {
  const iv = randomBytes(12);
  const cipher = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    kek,
    toArrayBuffer(secretBytes)
  );
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipher))}`;
}

/**
 * Unwrap "ivBase64.cipherBase64" with user's KEK -> raw bytes.
 * Throws if vaultKey is incorrect (AES-GCM tag verification fails).
 */
export async function unwrapBytesWithKEK(
  wrapped: string,
  kek: CryptoKey
): Promise<Uint8Array> {
  const [ivB64, cipherB64] = wrapped.split(".");
  if (!ivB64 || !cipherB64) {
    throw new Error("Invalid wrapped key format");
  }
  const plain = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(base64ToBytes(ivB64)) },
    kek,
    toArrayBuffer(base64ToBytes(cipherB64))
  );
  return new Uint8Array(plain);
}

/**
 * Wrap raw DEK bytes with Admin xHome's RSA-OAEP-2048 Public Key (SPKI base64).
 */
export async function wrapDEKWithAdminPublicKey(
  rawDek: Uint8Array,
  adminPublicKeySpkiBase64: string
): Promise<string> {
  const subtle = globalThis.crypto.subtle;
  const pubKey = await subtle.importKey(
    "spki",
    toArrayBuffer(base64ToBytes(adminPublicKeySpkiBase64)),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"]
  );
  const encrypted = await subtle.encrypt(
    { name: "RSA-OAEP" },
    pubKey,
    toArrayBuffer(rawDek)
  );
  return bytesToBase64(new Uint8Array(encrypted));
}

/**
 * Import Admin xHome's RSA-OAEP-2048 Private Key as a non-extractable CryptoKey.
 */
export async function importAdminPrivateKey(
  adminPrivateKeyPkcs8: Uint8Array
): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(adminPrivateKeyPkcs8),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"]
  );
}

/**
 * Unwrap user's DEK using Admin xHome's non-extractable RSA-OAEP-2048 Private Key (or raw PKCS8 bytes).
 */
export async function unwrapDEKWithAdminPrivateKey(
  wrappedBase64: string,
  adminPrivateKey: CryptoKey | Uint8Array
): Promise<Uint8Array> {
  const subtle = globalThis.crypto.subtle;
  const privKey =
    adminPrivateKey instanceof Uint8Array
      ? await importAdminPrivateKey(adminPrivateKey)
      : adminPrivateKey;
  const plain = await subtle.decrypt(
    { name: "RSA-OAEP" },
    privKey,
    toArrayBuffer(base64ToBytes(wrappedBase64))
  );
  return new Uint8Array(plain);
}

/**
 * Generate Admin RSA-OAEP-2048 keypair (exported as SPKI + PKCS8).
 */
export async function generateAdminRSAKeyPair(): Promise<{
  publicKeySpkiBase64: string;
  privateKeyPkcs8Bytes: Uint8Array;
}> {
  const subtle = globalThis.crypto.subtle;
  const keyPair = await subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"]
  );
  const spki = await subtle.exportKey("spki", keyPair.publicKey);
  const pkcs8 = await subtle.exportKey("pkcs8", keyPair.privateKey);
  return {
    publicKeySpkiBase64: bytesToBase64(new Uint8Array(spki)),
    privateKeyPkcs8Bytes: new Uint8Array(pkcs8),
  };
}

/**
 * Encrypt any JSON-serializable payload with user's DEK (AES-256-GCM).
 */
export async function encryptPayload<T>(
  dek: CryptoKey,
  data: T
): Promise<EncryptedBlob> {
  const iv = randomBytes(12);
  const plainBytes = utf8ToBytes(JSON.stringify(data));
  const cipher = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    dek,
    toArrayBuffer(plainBytes)
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
    iv: bytesToBase64(iv),
  };
}

/**
 * Decrypt encrypted_payload + iv with user's DEK back to typed object.
 */
export async function decryptPayload<T>(
  dek: CryptoKey,
  ciphertextBase64: string,
  ivBase64: string
): Promise<T> {
  const plain = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(base64ToBytes(ivBase64)) },
    dek,
    toArrayBuffer(base64ToBytes(ciphertextBase64))
  );
  return JSON.parse(bytesToUtf8(new Uint8Array(plain))) as T;
}
