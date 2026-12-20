import crypto from "node:crypto";

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const MAX_CONCURRENT_SCRYPT = 4;

let activeScrypt = 0;
const scryptWaiters: Array<() => void> = [];

async function withScryptSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeScrypt >= MAX_CONCURRENT_SCRYPT) {
    await new Promise<void>((resolve) => scryptWaiters.push(resolve));
  }
  activeScrypt++;
  try {
    return await fn();
  } finally {
    activeScrypt--;
    const next = scryptWaiters.shift();
    if (next) next();
  }
}

function scryptAsync(
  password: string,
  salt: string,
  keylen: number
): Promise<Buffer> {
  return withScryptSlot(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        crypto.scrypt(password, salt, keylen, SCRYPT_PARAMS, (err, derived) => {
          if (err) reject(err);
          else resolve(derived);
        });
      })
  );
}

const MIN_PROD_SECRET_LEN = 32;
const DEV_FALLBACK_SECRET =
  "dev-fallback-server-master-key-change-in-production-0123456789";

export interface ServerDataKeyEnv {
  nodeEnv?: string;
  serverDataKey?: string;
  serverDataKeyId?: string;
  serverDataKeyPrevious?: string;
  serverDataKeyPreviousId?: string;
  serverDataKeyNext?: string;
  serverDataKeyNextId?: string;
  serverOtpSecret?: string;
  serverOtpSecretPrevious?: string;
  serverMasterKey?: string;
}

interface KeyringEntry {
  kid: string;
  key: Buffer;
}

function sanitizeKid(raw: string | undefined): string {
  return (raw || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
}

function deriveAesKeyFromSecret(secret: string): Buffer {
  return crypto
    .createHash("sha256")
    .update(`xhome-server-aes-v1:${secret}`)
    .digest();
}

function getServerDataSecret(env?: ServerDataKeyEnv): string {
  const nodeEnv = env?.nodeEnv ?? process.env.NODE_ENV;
  const secret =
    (env ? env.serverDataKey : process.env.SERVER_DATA_KEY) ||
    (env ? env.serverMasterKey : process.env.SERVER_MASTER_KEY);
  if (!secret || secret.length < MIN_PROD_SECRET_LEN) {
    if (nodeEnv === "production") {
      throw new Error(
        `SERVER_DATA_KEY or SERVER_MASTER_KEY must be set in production (min ${MIN_PROD_SECRET_LEN} chars).`
      );
    }
    return DEV_FALLBACK_SECRET;
  }
  return secret;
}

/**
 * Validates key-rotation configuration strictly before running `pnpm db:rotate-server-key`:
 * - Rejects reserved key ID `"master"` for `SERVER_DATA_KEY_ID`
 * - Requires explicit distinct non-empty `kid` values when rotating from a previous/next key
 * - Rejects reusing identical key material under different key IDs
 */
export function validateServerDataKeyRotationConfig(
  env?: ServerDataKeyEnv
): { primaryKid: string } {
  const dataKey = (env ? env.serverDataKey : process.env.SERVER_DATA_KEY) || "";
  const rawDataKeyId = env ? env.serverDataKeyId : process.env.SERVER_DATA_KEY_ID;
  const dataKeyId = sanitizeKid(rawDataKeyId);
  const prevKey =
    (env ? env.serverDataKeyPrevious : process.env.SERVER_DATA_KEY_PREVIOUS) ||
    "";
  const prevKeyId = sanitizeKid(
    env ? env.serverDataKeyPreviousId : process.env.SERVER_DATA_KEY_PREVIOUS_ID
  );
  const nextKey =
    (env ? env.serverDataKeyNext : process.env.SERVER_DATA_KEY_NEXT) || "";
  const nextKeyId = sanitizeKid(
    env ? env.serverDataKeyNextId : process.env.SERVER_DATA_KEY_NEXT_ID
  );

  if (!dataKey) {
    throw new Error(
      "执行密钥轮换必须配置独立的 SERVER_DATA_KEY 及唯一的 SERVER_DATA_KEY_ID"
    );
  }
  if (!dataKeyId) {
    throw new Error(
      "执行密钥轮换必须显式设置唯一的 SERVER_DATA_KEY_ID（禁止省略使用默认 kid）"
    );
  }
  if (dataKeyId.toLowerCase() === "master") {
    throw new Error("SERVER_DATA_KEY_ID 不可使用保留名称 master");
  }
  if (prevKey) {
    if (!prevKeyId) {
      throw new Error(
        "配置了 SERVER_DATA_KEY_PREVIOUS 时必须同时显式指定 SERVER_DATA_KEY_PREVIOUS_ID"
      );
    }
    if (prevKeyId.toLowerCase() === "master") {
      throw new Error("SERVER_DATA_KEY_PREVIOUS_ID 不可使用保留名称 master");
    }
    if (prevKeyId === dataKeyId) {
      throw new Error(
        `SERVER_DATA_KEY_ID ("${dataKeyId}") 与 SERVER_DATA_KEY_PREVIOUS_ID 不得相同，每次轮换必须使用全新唯一的 kid`
      );
    }
    if (prevKey === dataKey) {
      throw new Error("新旧 SERVER_DATA_KEY 密钥内容不得相同");
    }
  }
  if (nextKey) {
    if (!nextKeyId || nextKeyId.toLowerCase() === "master") {
      throw new Error("SERVER_DATA_KEY_NEXT_ID 必须显式指定且不可为 master");
    }
    if (nextKeyId === dataKeyId || (prevKey && nextKeyId === prevKeyId)) {
      throw new Error("SERVER_DATA_KEY_NEXT_ID 与现有 kid 冲突");
    }
    if (nextKey === dataKey || (prevKey && nextKey === prevKey)) {
      throw new Error("SERVER_DATA_KEY_NEXT 密钥内容不得与现有密钥相同");
    }
  }

  return { primaryKid: dataKeyId };
}

/**
 * Resolves the active encryption key + ordered decryption keyring for ongoing same-format
 * `v2:<kid>` key rotation (supports 3-step zero-downtime rolling deployment with `NEXT`,
 * active `SERVER_DATA_KEY`, and `PREVIOUS`; or single-key `SERVER_MASTER_KEY` when
 * `SERVER_DATA_KEY` is not configured).
 */
function resolveServerDataKeyring(env?: ServerDataKeyEnv): {
  primary: KeyringEntry;
  all: KeyringEntry[];
} {
  const nodeEnv = env?.nodeEnv ?? process.env.NODE_ENV;
  const dataKey = (env ? env.serverDataKey : process.env.SERVER_DATA_KEY) || "";
  const rawDataKeyId = sanitizeKid(
    env ? env.serverDataKeyId : process.env.SERVER_DATA_KEY_ID
  );
  const dataKeyId = rawDataKeyId || "data-v1";
  const prevKey =
    (env ? env.serverDataKeyPrevious : process.env.SERVER_DATA_KEY_PREVIOUS) ||
    "";
  const prevKeyId =
    sanitizeKid(
      env
        ? env.serverDataKeyPreviousId
        : process.env.SERVER_DATA_KEY_PREVIOUS_ID
    ) || "prev";
  const nextKey =
    (env ? env.serverDataKeyNext : process.env.SERVER_DATA_KEY_NEXT) || "";
  const nextKeyId =
    sanitizeKid(
      env ? env.serverDataKeyNextId : process.env.SERVER_DATA_KEY_NEXT_ID
    ) || "next";

  let primary: KeyringEntry;
  if (dataKey) {
    if (nodeEnv === "production" && dataKey.length < MIN_PROD_SECRET_LEN) {
      throw new Error(
        `SERVER_DATA_KEY must be at least ${MIN_PROD_SECRET_LEN} chars in production.`
      );
    }
    if (dataKeyId.toLowerCase() === "master") {
      throw new Error("SERVER_DATA_KEY_ID 不可使用保留名称 master");
    }
    if (prevKey && prevKeyId === dataKeyId) {
      throw new Error(
        `SERVER_DATA_KEY_ID ("${dataKeyId}") 与 SERVER_DATA_KEY_PREVIOUS_ID 冲突`
      );
    }
    primary = { kid: dataKeyId, key: deriveAesKeyFromSecret(dataKey) };
  } else {
    const activeMaster = getServerDataSecret(env);
    primary = { kid: "master", key: deriveAesKeyFromSecret(activeMaster) };
  }

  const all: KeyringEntry[] = [primary];

  if (dataKey && nextKey) {
    if (nextKeyId.toLowerCase() === "master" || nextKeyId === primary.kid) {
      throw new Error(`SERVER_DATA_KEY_NEXT_ID ("${nextKeyId}") 非法或与主 kid 冲突`);
    }
    all.push({ kid: nextKeyId, key: deriveAesKeyFromSecret(nextKey) });
  }
  if (dataKey && prevKey) {
    if (prevKeyId.toLowerCase() === "master") {
      throw new Error("SERVER_DATA_KEY_PREVIOUS_ID 不可使用保留名称 master");
    }
    all.push({ kid: prevKeyId, key: deriveAesKeyFromSecret(prevKey) });
  }

  return { primary, all };
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt, 64);
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

export async function verifyPasswordAsync(
  password: string,
  storedHash: string
): Promise<boolean> {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexKey] = parts;
  const derived = await scryptAsync(password, salt, 64);
  const storedBuf = Buffer.from(hexKey, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS);
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS);
  const storedBuf = Buffer.from(hexKey, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function encryptWithServerKey(
  plaintext: string,
  env?: ServerDataKeyEnv
): string {
  const { primary } = resolveServerDataKeyring(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", primary.key, iv);
  cipher.setAAD(Buffer.from(`xhome-server-aes-v2:${primary.kid}`, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v2:${primary.kid}:${iv.toString("base64")}.${tag.toString("base64")}.${encrypted.toString("base64")}`;
}

const VALID_KID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

function parseV2ServerCiphertext(packed: string): {
  kid: string;
  iv: Buffer;
  tag: Buffer;
  data: Buffer;
  aad: string;
} {
  if (!packed || !packed.startsWith("v2:")) {
    throw new Error("Invalid server ciphertext version (v2:<kid>:<iv>.<tag>.<cipher> required)");
  }
  const firstColon = 2;
  const secondColon = packed.indexOf(":", firstColon + 1);
  if (secondColon <= firstColon + 1) {
    throw new Error("Invalid v2 server-encrypted payload header");
  }
  const kid = packed.slice(firstColon + 1, secondColon);
  if (!VALID_KID_REGEX.test(kid)) {
    throw new Error("Invalid v2 server-encrypted payload key id");
  }
  const body = packed.slice(secondColon + 1);
  const parts = body.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid v2 server-encrypted payload body");
  }
  const [ivB64, tagB64, dataB64] = parts;
  if (
    !ivB64 ||
    !tagB64 ||
    !dataB64 ||
    !STRICT_BASE64_REGEX.test(ivB64) ||
    !STRICT_BASE64_REGEX.test(tagB64) ||
    !STRICT_BASE64_REGEX.test(dataB64)
  ) {
    throw new Error("Malformed base64 in v2 server-encrypted payload");
  }
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const data = Buffer.from(dataB64, "base64");
  if (iv.length !== 12 || tag.length !== 16 || data.length === 0) {
    throw new Error("Invalid AES-GCM parameters in v2 server-encrypted payload");
  }
  return { kid, iv, tag, data, aad: `xhome-server-aes-v2:${kid}` };
}

function tryDecryptGcm(
  key: Buffer,
  iv: Buffer,
  tag: Buffer,
  data: Buffer,
  aad: string
): string | null {
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export function decryptWithServerKey(
  packed: string,
  env?: ServerDataKeyEnv
): string {
  const { all } = resolveServerDataKeyring(env);
  const parsed = parseV2ServerCiphertext(packed);

  const matchingEntries = all.filter((e) => e.kid === parsed.kid);
  for (const entry of matchingEntries) {
    const plain = tryDecryptGcm(
      entry.key,
      parsed.iv,
      parsed.tag,
      parsed.data,
      parsed.aad
    );
    if (plain !== null) return plain;
  }
  throw new Error(`Unable to decrypt server payload for key id "${parsed.kid}"`);
}

/**
 * Independently verifies whether `packed` can be decrypted using ONLY the active primary key
 * (and matches the active primary `kid` AAD). Never relies on prefix string checks alone!
 */
export function canDecryptWithPrimaryKeyOnly(
  packed: string,
  env?: ServerDataKeyEnv
): boolean {
  const { primary } = resolveServerDataKeyring(env);
  let parsed: ReturnType<typeof parseV2ServerCiphertext>;
  try {
    parsed = parseV2ServerCiphertext(packed);
  } catch {
    return false;
  }
  if (parsed.kid !== primary.kid) {
    return false;
  }
  const plain = tryDecryptGcm(
    primary.key,
    parsed.iv,
    parsed.tag,
    parsed.data,
    parsed.aad
  );
  return plain !== null && plain.length > 0;
}

export function needsServerKeyReencryption(
  packed: string,
  env?: ServerDataKeyEnv
): boolean {
  return !canDecryptWithPrimaryKeyOnly(packed, env);
}

export function reencryptWithActiveServerKey(
  packed: string,
  env?: ServerDataKeyEnv
): string {
  const plaintext = decryptWithServerKey(packed, env);
  return encryptWithServerKey(plaintext, env);
}

export interface ServerKeyRotationRow {
  id: string;
  username: string;
  pushdeerKeyEnc: string;
  dekWrappedLockEnc?: string | null;
  adminPrivateKeyLockEnc?: string | null;
}

export interface ServerKeyRotationAdapter {
  fetchAllRows: () => Promise<ServerKeyRotationRow[]>;
  compareAndSwap: (
    id: string,
    expectedCiphertext: string,
    newCiphertext: string,
    extra?: {
      expectedDekWrappedLockEnc?: string | null;
      newDekWrappedLockEnc?: string | null;
      expectedAdminPrivateKeyLockEnc?: string | null;
      newAdminPrivateKeyLockEnc?: string | null;
    }
  ) => Promise<boolean>;
  onRotated?: (pass: number, username: string) => void;
  onConcurrentSkip?: (pass: number, username: string) => void;
}

function rowDecryptableWithPrimaryOnly(
  row: ServerKeyRotationRow,
  env?: ServerDataKeyEnv
): boolean {
  if (!canDecryptWithPrimaryKeyOnly(row.pushdeerKeyEnc, env)) return false;
  if (
    row.dekWrappedLockEnc &&
    !canDecryptWithPrimaryKeyOnly(row.dekWrappedLockEnc, env)
  ) {
    return false;
  }
  if (
    row.adminPrivateKeyLockEnc &&
    !canDecryptWithPrimaryKeyOnly(row.adminPrivateKeyLockEnc, env)
  ) {
    return false;
  }
  return true;
}

/**
 * Reusable, strictly verified key-rotation engine shared by `src/db/rotate-server-key.ts` and tests:
 * 1. Validates unique non-reserved `kid` config before touching any row.
 * 2. Tests EVERY row (PushDeer + optional lock-wrapped DEK & admin key) via `canDecryptWithPrimaryKeyOnly`.
 * 3. Uses CAS updates and retries concurrently modified rows up to `maxPasses`.
 * 4. Runs a mandatory full-table post-rotation primary-only verification pass and throws if ANY row fails.
 */
export async function runServerKeyRotationEngine(
  adapter: ServerKeyRotationAdapter,
  options?: { env?: ServerDataKeyEnv; maxPasses?: number }
): Promise<{
  primaryKid: string;
  totalRows: number;
  rotatedCount: number;
  passesUsed: number;
}> {
  const env = options?.env;
  const maxPasses = options?.maxPasses ?? 3;
  const { primaryKid } = validateServerDataKeyRotationConfig(env);

  let totalRotated = 0;
  let passesUsed = 0;

  for (let pass = 1; pass <= maxPasses; pass++) {
    passesUsed = pass;
    const rows = await adapter.fetchAllRows();
    let passSkippedConcurrent = 0;

    for (const row of rows) {
      if (rowDecryptableWithPrimaryOnly(row, env)) {
        continue;
      }

      const nextPushKey = canDecryptWithPrimaryKeyOnly(row.pushdeerKeyEnc, env)
        ? row.pushdeerKeyEnc
        : reencryptWithActiveServerKey(row.pushdeerKeyEnc, env);
      const nextLockDek =
        row.dekWrappedLockEnc &&
        !canDecryptWithPrimaryKeyOnly(row.dekWrappedLockEnc, env)
          ? reencryptWithActiveServerKey(row.dekWrappedLockEnc, env)
          : row.dekWrappedLockEnc ?? null;
      const nextLockAdmin =
        row.adminPrivateKeyLockEnc &&
        !canDecryptWithPrimaryKeyOnly(row.adminPrivateKeyLockEnc, env)
          ? reencryptWithActiveServerKey(row.adminPrivateKeyLockEnc, env)
          : row.adminPrivateKeyLockEnc ?? null;

      if (
        !rowDecryptableWithPrimaryOnly(
          {
            ...row,
            pushdeerKeyEnc: nextPushKey,
            dekWrappedLockEnc: nextLockDek,
            adminPrivateKeyLockEnc: nextLockAdmin,
          },
          env
        )
      ) {
        throw new Error(
          `Post-encryption primary-only verification failed for user ${row.username}`
        );
      }

      const swapped = await adapter.compareAndSwap(
        row.id,
        row.pushdeerKeyEnc,
        nextPushKey,
        {
          expectedDekWrappedLockEnc: row.dekWrappedLockEnc ?? null,
          newDekWrappedLockEnc: nextLockDek,
          expectedAdminPrivateKeyLockEnc: row.adminPrivateKeyLockEnc ?? null,
          newAdminPrivateKeyLockEnc: nextLockAdmin,
        }
      );
      if (swapped) {
        totalRotated++;
        adapter.onRotated?.(pass, row.username);
      } else {
        passSkippedConcurrent++;
        adapter.onConcurrentSkip?.(pass, row.username);
      }
    }

    if (passSkippedConcurrent === 0) {
      break;
    }
  }

  // Mandatory full-table verification using ONLY the active primary key
  const finalRows = await adapter.fetchAllRows();
  const failedUsers: string[] = [];
  for (const row of finalRows) {
    if (!rowDecryptableWithPrimaryOnly(row, env)) {
      failedUsers.push(row.username);
    }
  }

  if (failedUsers.length > 0) {
    throw new Error(
      `ABORT: ${failedUsers.length}/${finalRows.length} account(s) failed primary-only decryption verification (${failedUsers.join(", ")}). DO NOT remove SERVER_DATA_KEY_PREVIOUS!`
    );
  }

  return {
    primaryKid,
    totalRows: finalRows.length,
    rotatedCount: totalRotated,
    passesUsed,
  };
}

function getOtpSecrets(env?: ServerDataKeyEnv): {
  primary: string;
  candidates: string[];
} {
  const nodeEnv = env?.nodeEnv ?? process.env.NODE_ENV;
  const otpPrimary =
    (env ? env.serverOtpSecret : process.env.SERVER_OTP_SECRET) || "";
  const otpPrev =
    (env ? env.serverOtpSecretPrevious : process.env.SERVER_OTP_SECRET_PREVIOUS) ||
    "";
  const dataKey = (env ? env.serverDataKey : process.env.SERVER_DATA_KEY) || "";
  const dataPrev =
    (env ? env.serverDataKeyPrevious : process.env.SERVER_DATA_KEY_PREVIOUS) ||
    "";
  const dataNext =
    (env ? env.serverDataKeyNext : process.env.SERVER_DATA_KEY_NEXT) || "";

  if (otpPrimary) {
    if (nodeEnv === "production" && otpPrimary.length < MIN_PROD_SECRET_LEN) {
      throw new Error(
        `SERVER_OTP_SECRET must be at least ${MIN_PROD_SECRET_LEN} chars in production.`
      );
    }
    // Dedicated OTP secret domain: only current + previous OTP secret for ongoing rotation
    return {
      primary: otpPrimary,
      candidates: Array.from(
        new Set([otpPrimary, otpPrev].filter((s) => s.length > 0))
      ),
    };
  }

  if (dataKey) {
    if (nodeEnv === "production" && dataKey.length < MIN_PROD_SECRET_LEN) {
      throw new Error(
        `SERVER_DATA_KEY must be at least ${MIN_PROD_SECRET_LEN} chars in production.`
      );
    }
    // When SERVER_OTP_SECRET is unset, derive from active SERVER_DATA_KEY ring for rolling deploys
    return {
      primary: dataKey,
      candidates: Array.from(
        new Set([dataKey, dataPrev, dataNext].filter((s) => s.length > 0))
      ),
    };
  }

  const activeMaster = getServerDataSecret(env);
  return { primary: activeMaster, candidates: [activeMaster] };
}

export function hashOtpCode(
  code: string,
  challengeSalt: string,
  env?: ServerDataKeyEnv
): string {
  const { primary } = getOtpSecrets(env);
  return crypto
    .createHmac("sha256", `${primary}:${challengeSalt}`)
    .update(code)
    .digest("hex");
}

/**
 * Returns deduplicated candidate OTP HMAC hashes across active + transition secrets
 * so in-flight unexpired 5-minute OTP challenges remain valid across zero-downtime rolling deploys.
 */
export function getCandidateOtpHashes(
  code: string,
  challengeSalt: string,
  env?: ServerDataKeyEnv
): string[] {
  const { candidates } = getOtpSecrets(env);
  return Array.from(
    new Set(
      candidates.map((secret) =>
        crypto
          .createHmac("sha256", `${secret}:${challengeSalt}`)
          .update(code)
          .digest("hex")
      )
    )
  );
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export const DEK_PROOF_STORAGE_PREFIX = "v2s:";
const STORED_DEK_PROOF_FORMAT_REGEX = /^v2s:[0-9a-f]{32}:[0-9a-f]{64}$/;

/**
 * Pure format syntax check for stored `v2s:<32-hex-salt>:<64-hex-digest>` values.
 * NOTE: Checks syntax ONLY — NEVER use as cryptographic proof verification!
 */
export function isCurrentStoredDekProofFormat(
  storedValue: string | null | undefined
): storedValue is string {
  return Boolean(storedValue && STORED_DEK_PROOF_FORMAT_REGEX.test(storedValue));
}

/**
 * Re-hashes client-submitted salt-bound `dekProof` (`xhome-dek-proof-v2:<vaultSalt>:<rawDek>`)
 * with a per-user random salt before storing in PostgreSQL (`v2s:<saltHex>:<sha256Hex>`).
 * Prevents read-only DB backup replay against `/api/auth/lock-state` or `/api/auth/update-settings`.
 */
export function hashDekProofForStorage(clientDekProof: string): string {
  const saltHex = crypto.randomBytes(16).toString("hex");
  const digestHex = sha256Hex(
    `xhome-dek-proof-store-v2s:${saltHex}:${clientDekProof}`
  );
  return `${DEK_PROOF_STORAGE_PREFIX}${saltHex}:${digestHex}`;
}

/**
 * Verifies a client-submitted salt-bound `dekProof` against the stored DB `v2s:<salt>:<digest>` value.
 * Strictly accepts ONLY current `v2s:` format and uses constant-time comparison.
 */
export function verifyStoredDekProof(
  submittedProof: string,
  storedValue: string | null | undefined
): boolean {
  if (!submittedProof || !isCurrentStoredDekProofFormat(storedValue)) {
    return false;
  }

  const [, saltHex, expectedHex] = storedValue.split(":");
  const actualHex = sha256Hex(
    `xhome-dek-proof-store-v2s:${saltHex}:${submittedProof}`
  );
  const bufA = Buffer.from(actualHex, "utf8");
  const bufB = Buffer.from(expectedHex, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateNumericOtp(length = 6): string {
  let code = "";
  for (let i = 0; i < length; i++) {
    code += crypto.randomInt(0, 10).toString();
  }
  return code;
}
