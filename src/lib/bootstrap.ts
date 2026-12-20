import { eq } from "drizzle-orm";
import { getDb, getNeonSql } from "@/db";
import { systemConfig, users } from "@/db/schema";
import { syncDatabaseSchema } from "@/db/sync";
import {
  encryptWithServerKey,
  hashDekProofForStorage,
  hashPasswordAsync,
} from "./crypto/server-crypto";
import {
  computeDekProof,
  deriveKEK,
  generateAdminRSAKeyPair,
  generateRawDEK,
  generateVersionedVaultSalt,
  wrapBytesWithKEK,
  wrapDEKWithAdminPublicKey,
} from "./crypto/vault";

let initializedPromise: Promise<void> | null = null;
let warnedResidualInitSecrets = false;

export const CONFIG_KEY_REG_ENABLED = "registration_enabled";
export const CONFIG_KEY_ADMIN_PUBKEY = "admin_public_key";
const BOOTSTRAP_XACT_LOCK_ID = 784512349;

const FORBIDDEN_PLACEHOLDERS = new Set([
  "ChangeMe!StrongPassword2026",
  "ChangeMe!MySuperSecretVaultKey",
  "PDUxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "xHome@2026!",
  "xHomeVault@2026!",
  "password",
  "12345678",
  "admin123",
]);

/**
 * By default (including CLI scripts where NODE_ENV is unset and all production runs),
 * requires explicit strong distinct credentials. Dev defaults are ONLY allowed when
 * BOTH NODE_ENV === "development" AND ALLOW_DEV_DEFAULT_ADMIN === "true".
 */
export function validateAdminInitCredentials(env: {
  nodeEnv?: string;
  allowDevDefaultAdmin?: string;
  password?: string;
  vaultKey?: string;
  pushKey?: string;
}): { password: string; vaultKey: string; pushKey: string } {
  const allowDevDefaults =
    env.nodeEnv === "development" && env.allowDevDefaultAdmin === "true";

  const password = (env.password || "").trim();
  const vaultKey = (env.vaultKey || "").trim();
  const pushKey = (env.pushKey || "").trim();

  if (allowDevDefaults) {
    return {
      password: password || "dev-local-xHome-Pass-2026!",
      vaultKey: vaultKey || "dev-local-xHome-Vault-2026!",
      pushKey,
    };
  }

  if (!password || password.length < 12 || FORBIDDEN_PLACEHOLDERS.has(password)) {
    throw new Error(
      "必须配置独立的强 ADMIN_INIT_PASSWORD（至少 12 位且不可使用示例值）"
    );
  }
  if (!vaultKey || vaultKey.length < 12 || FORBIDDEN_PLACEHOLDERS.has(vaultKey)) {
    throw new Error(
      "必须配置独立的强 ADMIN_INIT_VAULT_KEY（至少 12 位且不可使用示例值）"
    );
  }
  if (password === vaultKey) {
    throw new Error(
      "ADMIN_INIT_PASSWORD 与 ADMIN_INIT_VAULT_KEY 不得相同"
    );
  }
  if (!pushKey || pushKey.length < 8 || FORBIDDEN_PLACEHOLDERS.has(pushKey)) {
    throw new Error(
      "必须配置有效的 ADMIN_INIT_PUSHKEY（不可为空或示例值）"
    );
  }

  return { password, vaultKey, pushKey };
}

/**
 * Ensures the initial super-admin account (`xHome`) and system configuration exist.
 * Executes inside a SINGLE atomic PostgreSQL transaction with `pg_advisory_xact_lock`
 * over Neon HTTP so concurrent cold starts can never create mismatched RSA keypairs
 * or leak session locks.
 */
export async function ensureSystemBootstrapped(): Promise<void> {
  if (!initializedPromise) {
    initializedPromise = runBootstrap().catch((err) => {
      initializedPromise = null;
      throw err;
    });
  }
  return initializedPromise;
}

async function runBootstrap(): Promise<void> {
  if (process.env.AUTO_SYNC_SCHEMA === "true") {
    await syncDatabaseSchema();
  }

  const db = getDb();
  const adminUsername = process.env.ADMIN_USERNAME || "xHome";

  // Fast path: check existing admin + public key consistency
  const [existingFast, existingPubKey] = await Promise.all([
    db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.username, adminUsername))
      .limit(1),
    db
      .select({ value: systemConfig.value })
      .from(systemConfig)
      .where(eq(systemConfig.key, CONFIG_KEY_ADMIN_PUBKEY))
      .limit(1),
  ]);

  if (existingFast.length > 0) {
    if (existingFast[0].role !== "admin") {
      throw new Error(`初始化校验失败：账号 ${adminUsername} 角色异常`);
    }
    if (!existingPubKey[0]?.value) {
      throw new Error("初始化校验失败：缺少管理员加密公钥配置");
    }
    if (!warnedResidualInitSecrets) {
      const residualVars = [
        "ADMIN_INIT_PASSWORD",
        "ADMIN_INIT_VAULT_KEY",
        "ADMIN_INIT_PUSHKEY",
      ].filter((name) => Boolean(process.env[name]?.trim()));
      if (residualVars.length > 0) {
        warnedResidualInitSecrets = true;
        console.warn(
          `[xhome-security] 管理员账号已完成初始化，但运行环境中仍留存初始秘密变量 (${residualVars.join(", ")})。请先离线备份凭证，然后从运行环境移除上述变量以降低泄露风险。`
        );
      }
    }
    return;
  }

  // Validate credentials & pre-compute cryptographic material before acquiring DB transaction lock
  const creds = validateAdminInitCredentials({
    nodeEnv: process.env.NODE_ENV,
    allowDevDefaultAdmin: process.env.ALLOW_DEV_DEFAULT_ADMIN,
    password: process.env.ADMIN_INIT_PASSWORD,
    vaultKey: process.env.ADMIN_INIT_VAULT_KEY,
    pushKey: process.env.ADMIN_INIT_PUSHKEY,
  });

  const { publicKeySpkiBase64, privateKeyPkcs8Bytes } =
    await generateAdminRSAKeyPair();

  const vaultSalt = generateVersionedVaultSalt();
  const adminKek = await deriveKEK(creds.vaultKey, vaultSalt);
  const rawDek = generateRawDEK();

  let dekWrappedUser: string;
  let dekWrappedAdmin: string;
  let adminPrivateKeyEnc: string;
  let rawDekProof: string;
  let passwordHash: string;

  try {
    [
      dekWrappedUser,
      dekWrappedAdmin,
      adminPrivateKeyEnc,
      rawDekProof,
      passwordHash,
    ] = await Promise.all([
      wrapBytesWithKEK(rawDek, adminKek),
      wrapDEKWithAdminPublicKey(rawDek, publicKeySpkiBase64),
      wrapBytesWithKEK(privateKeyPkcs8Bytes, adminKek),
      computeDekProof(rawDek, vaultSalt),
      hashPasswordAsync(creds.password),
    ]);
  } finally {
    rawDek.fill(0);
    privateKeyPkcs8Bytes.fill(0);
  }
  const dekProofHash = hashDekProofForStorage(rawDekProof);

  const pushdeerKeyEnc = encryptWithServerKey(creds.pushKey);

  // Single atomic PostgreSQL transaction over Neon HTTP with transaction-scoped advisory lock
  const sql = getNeonSql();
  await sql.transaction((tx) => [
    tx`SELECT pg_advisory_xact_lock(${BOOTSTRAP_XACT_LOCK_ID})`,
    tx`
      INSERT INTO system_config (key, value, updated_at)
      SELECT ${CONFIG_KEY_ADMIN_PUBKEY}, ${publicKeySpkiBase64}, now()
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = ${adminUsername})
      ON CONFLICT (key) DO UPDATE SET
        value = EXCLUDED.value,
        updated_at = now()
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = ${adminUsername})
    `,
    tx`
      INSERT INTO system_config (key, value, updated_at)
      VALUES (${CONFIG_KEY_REG_ENABLED}, 'true', now())
      ON CONFLICT (key) DO NOTHING
    `,
    tx`
      INSERT INTO users (
        username, role, password_hash, vault_salt,
        dek_wrapped_user, dek_wrapped_admin, admin_private_key_enc,
        dek_proof_hash, pushdeer_key_enc, is_active
      )
      SELECT
        ${adminUsername}, 'admin', ${passwordHash}, ${vaultSalt},
        ${dekWrappedUser}, ${dekWrappedAdmin}, ${adminPrivateKeyEnc},
        ${dekProofHash}, ${pushdeerKeyEnc}, true
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE username = ${adminUsername})
    `,
  ]);
}

export async function getSystemPublicConfig(): Promise<{
  registrationEnabled: boolean;
  adminPublicKey: string;
}> {
  await ensureSystemBootstrapped();
  const db = getDb();
  const rows = await db.select().from(systemConfig);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    registrationEnabled: map.get(CONFIG_KEY_REG_ENABLED) !== "false",
    adminPublicKey: map.get(CONFIG_KEY_ADMIN_PUBKEY) || "",
  };
}
