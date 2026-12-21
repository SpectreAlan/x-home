import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
} from "./encoding";

export const PBKDF2_V2_ITERATIONS = 600_000;
const MIN_ALLOWED_PBKDF2_ITERATIONS = 100_000;
const MAX_ALLOWED_PBKDF2_ITERATIONS = 5_000_000;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

export interface EncryptedBlob {
  ciphertext: string;
  iv: string;
}

export interface RecordAadContext {
  recordType: "note" | "bookmark" | "file" | "totp" | "reminder";
  userId: string;
  recordId: string;
}

/**
 * Generates a versioned KDF salt encoding algorithm + OWASP-recommended iteration count
 * (`pbkdf2-sha256$600000$<16-byte-base64>`).
 */
export function generateVersionedVaultSalt(
  iterations = PBKDF2_V2_ITERATIONS
): string {
  const saltB64 = bytesToBase64(randomBytes(16));
  return `pbkdf2-sha256$${iterations}$${saltB64}`;
}

export function parseVaultSalt(vaultSalt: string): {
  version: 2;
  iterations: number;
  saltBytes: Uint8Array;
} {
  if (!vaultSalt || !vaultSalt.startsWith("pbkdf2-sha256$")) {
    throw new Error("Invalid vault salt format (pbkdf2-sha256$<iterations>$<salt> required)");
  }
  const parts = vaultSalt.split("$");
  if (parts.length !== 3) {
    throw new Error("Invalid versioned vault salt format");
  }
  if (!/^\d+$/.test(parts[1])) {
    throw new Error("Unsupported PBKDF2 iteration parameter");
  }
  const iterations = Number(parts[1]);
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_ALLOWED_PBKDF2_ITERATIONS ||
    iterations > MAX_ALLOWED_PBKDF2_ITERATIONS
  ) {
    throw new Error("Unsupported PBKDF2 iteration parameter");
  }
  const saltB64 = parts[2];
  if (
    !saltB64 ||
    saltB64.length % 4 !== 0 ||
    !STRICT_BASE64_REGEX.test(saltB64)
  ) {
    throw new Error("Invalid vault salt base64 encoding");
  }
  const saltBytes = base64ToBytes(saltB64);
  if (saltBytes.byteLength < 12) {
    throw new Error("Invalid vault salt byte length");
  }
  return { version: 2, iterations, saltBytes };
}

/**
 * Strictly validates a versioned PBKDF2-SHA256 vault salt string using `parseVaultSalt`
 * (single source of truth shared by client KDF derivation and server registration/settings APIs).
 */
export function isValidStrictVaultSalt(
  vaultSalt: string,
  minIterations = PBKDF2_V2_ITERATIONS
): boolean {
  try {
    const parsed = parseVaultSalt(vaultSalt);
    return (
      parsed.iterations >= minIterations && parsed.saltBytes.byteLength >= 16
    );
  } catch {
    return false;
  }
}

/**
 * Derive a 256-bit AES-GCM Key Encryption Key (KEK) from user's personal Vault Key + versioned salt
 * (`pbkdf2-sha256$<iterations>$<salt>`).
 */
export async function deriveKEK(
  vaultKey: string,
  vaultSalt: string
): Promise<CryptoKey> {
  const { iterations, saltBytes } = parseVaultSalt(vaultSalt);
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
      salt: toArrayBuffer(saltBytes),
      iterations,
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
 * Computes a one-way SHA-256 commitment bound to BOTH the raw DEK and the user's current `vaultSalt`.
 * Binding to `vaultSalt` makes the unlock proof rotatable: whenever a user rotates their personal
 * Vault Key (generating a fresh random `vaultSalt`), any previously leaked proof is immediately revoked!
 */
export async function computeDekProof(
  rawDek: Uint8Array,
  vaultSalt: string
): Promise<string> {
  if (!vaultSalt || !vaultSalt.trim()) {
    throw new Error("vaultSalt is required to compute DEK proof");
  }
  const prefix = utf8ToBytes(`xhome-dek-proof-v2:${vaultSalt}:`);
  const combined = new Uint8Array(prefix.byteLength + rawDek.byteLength);
  combined.set(prefix, 0);
  combined.set(rawDek, prefix.byteLength);
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    toArrayBuffer(combined)
  );
  return bytesToBase64(new Uint8Array(digest));
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Client-side pre-submit cryptographic self-verification before rotating a user's Vault Key.
 * Re-derives the new KEK from `(newVaultKey, newVaultSalt)`, unwraps `newDekWrappedUser`
 * (and `newAdminPrivateKeyEnc` for admins), verifies byte-for-byte identity with the original
 * unwrapped DEK / RSA private key, verifies `newDekProof` matches `computeDekProof(unwrappedDek, newVaultSalt)`,
 * and ensures WebCrypto key import succeeds. Prevents broken wrapping from ever locking out an account!
 */
export async function verifyRotatedVaultMaterial(params: {
  newVaultKey: string;
  newVaultSalt: string;
  expectedRawDek: Uint8Array;
  newDekWrappedUser: string;
  newDekProof: string;
  expectedAdminPrivBytes?: Uint8Array | null;
  newAdminPrivateKeyEnc?: string | null;
}): Promise<void> {
  const verifyKek = await deriveKEK(params.newVaultKey, params.newVaultSalt);
  let unwrappedDek: Uint8Array | null = null;
  let unwrappedAdminPriv: Uint8Array | null = null;

  try {
    try {
      unwrappedDek = await unwrapBytesWithKEK(
        params.newDekWrappedUser,
        verifyKek
      );
    } catch {
      throw new Error("新个人密钥封装自检失败：无法使用新密钥解包 DEK");
    }

    if (!constantTimeBytesEqual(unwrappedDek, params.expectedRawDek)) {
      throw new Error("新个人密钥封装自检失败：解包后的 DEK 与原始 DEK 不一致");
    }

    await importDEK(unwrappedDek);

    const recomputedProof = await computeDekProof(
      unwrappedDek,
      params.newVaultSalt
    );
    if (recomputedProof !== params.newDekProof) {
      throw new Error("新个人密钥封装自检失败：新解锁 proof 与新盐/DEK 不匹配");
    }

    if (params.expectedAdminPrivBytes) {
      if (!params.newAdminPrivateKeyEnc) {
        throw new Error("新个人密钥封装自检失败：缺少重新封装的管理员私钥");
      }
      try {
        unwrappedAdminPriv = await unwrapBytesWithKEK(
          params.newAdminPrivateKeyEnc,
          verifyKek
        );
      } catch {
        throw new Error("新个人密钥封装自检失败：无法使用新密钥解包管理员私钥");
      }
      if (
        !constantTimeBytesEqual(
          unwrappedAdminPriv,
          params.expectedAdminPrivBytes
        )
      ) {
        throw new Error(
          "新个人密钥封装自检失败：解包后的管理员私钥与原始私钥不一致"
        );
      }
      await importAdminPrivateKey(unwrappedAdminPriv);
    }
  } finally {
    unwrappedDek?.fill(0);
    unwrappedAdminPriv?.fill(0);
  }
}

/**
 * Client-side pre-submit cryptographic self-verification before saving a custom Lock Password.
 * Re-derives the lock KEK from `(lockPassword, lockSalt)`, unwraps `dekWrappedLock` (and
 * `adminPrivateKeyLockEnc` for admins), verifies constant-time byte identity with the original
 * DEK / RSA private key, and confirms WebCrypto import succeeds.
 */
export async function verifyLockPasswordMaterial(params: {
  lockPassword: string;
  lockSalt: string;
  expectedRawDek: Uint8Array;
  dekWrappedLock: string;
  expectedAdminPrivBytes?: Uint8Array | null;
  adminPrivateKeyLockEnc?: string | null;
}): Promise<void> {
  const verifyKek = await deriveKEK(params.lockPassword, params.lockSalt);
  let unwrappedDek: Uint8Array | null = null;
  let unwrappedAdminPriv: Uint8Array | null = null;

  try {
    try {
      unwrappedDek = await unwrapBytesWithKEK(params.dekWrappedLock, verifyKek);
    } catch {
      throw new Error("锁屏密码封装自检失败：无法使用锁屏密码解包 DEK");
    }

    if (!constantTimeBytesEqual(unwrappedDek, params.expectedRawDek)) {
      throw new Error("锁屏密码封装自检失败：解包后的 DEK 与原始 DEK 不一致");
    }

    await importDEK(unwrappedDek);

    if (params.expectedAdminPrivBytes) {
      if (!params.adminPrivateKeyLockEnc) {
        throw new Error("锁屏密码封装自检失败：缺少重新封装的管理员私钥");
      }
      try {
        unwrappedAdminPriv = await unwrapBytesWithKEK(
          params.adminPrivateKeyLockEnc,
          verifyKek
        );
      } catch {
        throw new Error("锁屏密码封装自检失败：无法使用锁屏密码解包管理员私钥");
      }
      if (
        !constantTimeBytesEqual(
          unwrappedAdminPriv,
          params.expectedAdminPrivBytes
        )
      ) {
        throw new Error(
          "锁屏密码封装自检失败：解包后的管理员私钥与原始私钥不一致"
        );
      }
      await importAdminPrivateKey(unwrappedAdminPriv);
    }
  } finally {
    unwrappedDek?.fill(0);
    unwrappedAdminPriv?.fill(0);
  }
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
 * Builds canonical AES-256-GCM Additional Authenticated Data (AAD) binding each encrypted
 * vault record to its exact `(recordType, userId, recordId)` so DB ciphertext/IV swapping fails GCM verification.
 */
export function buildRecordAad(ctx: RecordAadContext): Uint8Array {
  return utf8ToBytes(
    `xhome-rec-v2:${ctx.recordType}:${ctx.userId.trim().toLowerCase()}:${ctx.recordId.trim().toLowerCase()}`
  );
}

/**
 * Encrypt any JSON-serializable payload with user's DEK (AES-256-GCM) with mandatory v2 AAD binding.
 * Always prefixes IV with `v2:` and binds `(recordType, userId, recordId)` as GCM AAD.
 */
export async function encryptPayload<T>(
  dek: CryptoKey,
  data: T,
  aadCtx: RecordAadContext
): Promise<EncryptedBlob> {
  if (!aadCtx?.recordType || !aadCtx.userId || !aadCtx.recordId) {
    throw new Error("Missing required AAD context for record encryption");
  }
  const iv = randomBytes(12);
  const plainBytes = utf8ToBytes(JSON.stringify(data));
  const cipher = await globalThis.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(buildRecordAad(aadCtx)),
    },
    dek,
    toArrayBuffer(plainBytes)
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
    iv: `v2:${bytesToBase64(iv)}`,
  };
}

/**
 * Decrypt encrypted_payload + iv with user's DEK back to typed object.
 * STRICT v2-only: unconditionally rejects any ciphertext without `v2:` AAD binding,
 * eliminating legacy v1 ciphertext downgrade / cross-record replacement attacks.
 */
export async function decryptPayload<T>(
  dek: CryptoKey,
  ciphertextBase64: string,
  ivValue: string,
  aadCtx: RecordAadContext
): Promise<T> {
  if (!ivValue.startsWith("v2:")) {
    throw new Error("Legacy unauthenticated v1 ciphertext rejected (v2 AAD required)");
  }
  if (!aadCtx?.recordType || !aadCtx.userId || !aadCtx.recordId) {
    throw new Error("Missing required AAD context for v2 record decryption");
  }
  const rawIvB64 = ivValue.slice(3);
  const plain = await globalThis.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(base64ToBytes(rawIvB64)),
      additionalData: toArrayBuffer(buildRecordAad(aadCtx)),
    },
    dek,
    toArrayBuffer(base64ToBytes(ciphertextBase64))
  );
  return JSON.parse(bytesToUtf8(new Uint8Array(plain))) as T;
}
