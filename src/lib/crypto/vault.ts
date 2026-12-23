import { getActiveClientLocale } from "../i18n";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
} from "./encoding";

/**
 * 严格零知识客户端信封加密核心模块：
 * 1. 用户 Vault Key 永不离端，经 600,000 次 PBKDF2-SHA256 派生 KEK；
 * 2. 随机 256-bit DEK 仅用用户本人的 KEK 封装（无管理员托管副本），导入 WebCrypto 时强制 extractable=false；
 * 3. 所有业务记录采用 AES-256-GCM + 强制 v2 AAD（绑定 recordType / userId / recordId）防篡改与跨记录替换。
 */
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
 * 生成带算法与迭代次数前缀的版本化 KDF 盐值：
 * 格式为 `pbkdf2-sha256$600000$<16字节随机盐Base64>`（符合 OWASP 推荐迭代强度）。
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
 * 从用户个人 Vault Key 与版本化盐值派生 256-bit AES-GCM 密钥加密密钥（KEK）。
 * 派生的 KEK 设置为不可导出（extractable=false），仅用于封装/解包 DEK。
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
 * 计算与「原始 DEK + 当前 vaultSalt」双绑定的单向 SHA-256 解锁证明（客户端提交给服务端二次加盐核验）。
 * 将 vaultSalt 纳入摘要可保证轮换 Vault Key 时生成全新盐值，从而立刻作废旧解锁证明。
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
 * 轮换个人 Vault Key 提交服务端前的本地加密自检：
 * 用新密钥与新盐重新派生 KEK、解包新密文并与原 DEK 恒定时间逐字节比对、复算新 dekProof、验证 WebCrypto 导入，
 * 防止客户端异常封装写入数据库导致账号永久锁死。
 */
export async function verifyRotatedVaultMaterial(params: {
  newVaultKey: string;
  newVaultSalt: string;
  expectedRawDek: Uint8Array;
  newDekWrappedUser: string;
  newDekProof: string;
}): Promise<void> {
  const isEn = getActiveClientLocale() === "en";
  const verifyKek = await deriveKEK(params.newVaultKey, params.newVaultSalt);
  let unwrappedDek: Uint8Array | null = null;

  try {
    try {
      unwrappedDek = await unwrapBytesWithKEK(
        params.newDekWrappedUser,
        verifyKek
      );
    } catch {
      throw new Error(
        isEn
          ? "Vault Key rotation self-check failed: unable to unwrap DEK with the new key"
          : "新个人密钥封装自检失败：无法使用新密钥解包 DEK"
      );
    }

    if (!constantTimeBytesEqual(unwrappedDek, params.expectedRawDek)) {
      throw new Error(
        isEn
          ? "Vault Key rotation self-check failed: unwrapped DEK does not match original DEK"
          : "新个人密钥封装自检失败：解包后的 DEK 与原始 DEK 不一致"
      );
    }

    await importDEK(unwrappedDek);

    const recomputedProof = await computeDekProof(
      unwrappedDek,
      params.newVaultSalt
    );
    if (recomputedProof !== params.newDekProof) {
      throw new Error(
        isEn
          ? "Vault Key rotation self-check failed: new unlock proof does not match new salt/DEK"
          : "新个人密钥封装自检失败：新解锁 proof 与新盐/DEK 不匹配"
      );
    }
  } finally {
    unwrappedDek?.fill(0);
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
 * 构造记录级 AES-256-GCM 附加认证数据（AAD），严格绑定 `(recordType, userId, recordId)`，
 * 防止攻击者将一条密文/IV 跨表、跨记录或跨用户调换替换。
 */
export function buildRecordAad(ctx: RecordAadContext): Uint8Array {
  return utf8ToBytes(
    `xhome-rec-v2:${ctx.recordType}:${ctx.userId.trim().toLowerCase()}:${ctx.recordId.trim().toLowerCase()}`
  );
}

/**
 * 使用用户 DEK（AES-256-GCM + 强制 v2 AAD）加密业务载荷，返回密文与 `v2:<iv>`。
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
 * 使用用户 DEK 解密业务密文。
 * 严格仅接受 `v2:` AAD 认证密文，无条件拒绝无前缀历史密文，彻底消除密文降级与调换绕过。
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
