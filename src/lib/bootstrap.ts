import crypto from "node:crypto";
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
  generateRawDEK,
  generateVersionedVaultSalt,
  wrapBytesWithKEK,
} from "./crypto/vault";
import {
  createStoredPushChannel,
  serializePushChannelStore,
} from "./push/store";

let initializedPromise: Promise<void> | null = null;
let warnedResidualInitSecrets = false;

export const CONFIG_KEY_REG_ENABLED = "registration_enabled";
export const CONFIG_KEY_USER_QUOTA_MB = "user_storage_quota_mb";
export const DEFAULT_USER_STORAGE_QUOTA_MB = 100;
export const MIN_USER_STORAGE_QUOTA_MB = 1;
export const MAX_USER_STORAGE_QUOTA_MB = 10240; // 10 GB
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
 * 幂等初始化默认管理员账号与系统配置（单事务 + PostgreSQL 事务级咨询锁 `pg_advisory_xact_lock`），
 * 防止 Serverless 并发冷启动重复初始化。
 *
 * 严格零知识架构：不生成也不保存任何管理员 RSA 托管密钥对，
 * 管理员与普通用户一样，DEK 仅由其本人的 Vault Key 独立封装。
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

  // Fast path: check if ANY admin account already exists (by role, not username,
  // so renaming the admin account never triggers shadow-admin creation or boot failure).
  const existingFast = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.role, "admin"))
    .limit(1);

  if (existingFast.length > 0) {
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

  const vaultSalt = generateVersionedVaultSalt();
  const adminKek = await deriveKEK(creds.vaultKey, vaultSalt);
  const rawDek = generateRawDEK();

  let dekWrappedUser: string;
  let rawDekProof: string;
  let passwordHash: string;

  try {
    [dekWrappedUser, rawDekProof, passwordHash] = await Promise.all([
      wrapBytesWithKEK(rawDek, adminKek),
      computeDekProof(rawDek, vaultSalt),
      hashPasswordAsync(creds.password),
    ]);
  } finally {
    rawDek.fill(0);
  }
  const dekProofHash = hashDekProofForStorage(rawDekProof);

  const initialChannels = creds.pushKey
    ? [
        createStoredPushChannel({
          id: crypto.randomUUID(),
          label: "PushDeer（默认）",
          isDefault: true,
          config: {
            type: "pushdeer",
            pushKey: creds.pushKey,
          },
        }),
      ]
    : [];
  const pushdeerKeyEnc = encryptWithServerKey(
    initialChannels.length > 0 ? serializePushChannelStore(initialChannels) : ""
  );

  // Single atomic PostgreSQL transaction over Neon HTTP with transaction-scoped advisory lock
  const sql = getNeonSql();
  await sql.transaction((tx) => [
    tx`SELECT pg_advisory_xact_lock(${BOOTSTRAP_XACT_LOCK_ID})`,
    tx`
      INSERT INTO system_config (key, value, updated_at)
      VALUES (${CONFIG_KEY_REG_ENABLED}, 'true', now())
      ON CONFLICT (key) DO NOTHING
    `,
    tx`
      INSERT INTO system_config (key, value, updated_at)
      VALUES (${CONFIG_KEY_USER_QUOTA_MB}, ${String(DEFAULT_USER_STORAGE_QUOTA_MB)}, now())
      ON CONFLICT (key) DO NOTHING
    `,
    tx`
      INSERT INTO users (
        username, role, password_hash, vault_salt,
        dek_wrapped_user,
        dek_proof_hash, pushdeer_key_enc, is_active
      )
      SELECT
        ${adminUsername}, 'admin', ${passwordHash}, ${vaultSalt},
        ${dekWrappedUser},
        ${dekProofHash}, ${pushdeerKeyEnc}, true
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')
        AND NOT EXISTS (SELECT 1 FROM users WHERE lower(username) = lower(${adminUsername}))
    `,
  ]);
}

export async function getSystemPublicConfig(): Promise<{
  registrationEnabled: boolean;
}> {
  await ensureSystemBootstrapped();
  const db = getDb();
  const rows = await db
    .select()
    .from(systemConfig)
    .where(eq(systemConfig.key, CONFIG_KEY_REG_ENABLED))
    .limit(1);
  return {
    registrationEnabled: rows[0]?.value !== "false",
  };
}

export function parseUserStorageQuotaMb(raw: string | null | undefined): number {
  const trimmed = String(raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) {
    return DEFAULT_USER_STORAGE_QUOTA_MB;
  }
  const n = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(n) ||
    n < MIN_USER_STORAGE_QUOTA_MB ||
    n > MAX_USER_STORAGE_QUOTA_MB
  ) {
    return DEFAULT_USER_STORAGE_QUOTA_MB;
  }
  return n;
}

export async function getUserStorageQuotaMb(): Promise<number> {
  await ensureSystemBootstrapped();
  const db = getDb();
  const rows = await db
    .select()
    .from(systemConfig)
    .where(eq(systemConfig.key, CONFIG_KEY_USER_QUOTA_MB))
    .limit(1);
  return parseUserStorageQuotaMb(rows[0]?.value);
}

export async function getUserStorageQuotaBytes(): Promise<number> {
  const mb = await getUserStorageQuotaMb();
  return mb * 1024 * 1024;
}
