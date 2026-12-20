import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { systemConfig, users } from "@/db/schema";
import { syncDatabaseSchema } from "@/db/sync";
import { bytesToBase64, randomBytes } from "./crypto/encoding";
import { encryptWithServerKey, hashPasswordAsync } from "./crypto/server-crypto";
import {
  computeDekProof,
  deriveKEK,
  generateAdminRSAKeyPair,
  generateRawDEK,
  wrapBytesWithKEK,
  wrapDEKWithAdminPublicKey,
} from "./crypto/vault";

let initializedPromise: Promise<void> | null = null;

export const CONFIG_KEY_REG_ENABLED = "registration_enabled";
export const CONFIG_KEY_ADMIN_PUBKEY = "admin_public_key";
const BOOTSTRAP_ADVISORY_LOCK_ID = 784512349;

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

export function validateAdminInitCredentials(env: {
  nodeEnv?: string;
  password?: string;
  vaultKey?: string;
  pushKey?: string;
}): { password: string; vaultKey: string; pushKey: string } {
  const isProd = env.nodeEnv === "production";
  const password = (env.password || "").trim();
  const vaultKey = (env.vaultKey || "").trim();
  const pushKey = (env.pushKey || "").trim();

  if (isProd) {
    if (!password || password.length < 12 || FORBIDDEN_PLACEHOLDERS.has(password)) {
      throw new Error(
        "生产环境必须配置独立的强 ADMIN_INIT_PASSWORD（至少 12 位且不可使用示例值）"
      );
    }
    if (!vaultKey || vaultKey.length < 12 || FORBIDDEN_PLACEHOLDERS.has(vaultKey)) {
      throw new Error(
        "生产环境必须配置独立的强 ADMIN_INIT_VAULT_KEY（至少 12 位且不可使用示例值）"
      );
    }
    if (password === vaultKey) {
      throw new Error(
        "生产环境 ADMIN_INIT_PASSWORD 与 ADMIN_INIT_VAULT_KEY 不得相同"
      );
    }
    if (!pushKey || pushKey.length < 8 || FORBIDDEN_PLACEHOLDERS.has(pushKey)) {
      throw new Error(
        "生产环境必须配置有效的 ADMIN_INIT_PUSHKEY（不可为空或示例值）"
      );
    }
    return { password, vaultKey, pushKey };
  }

  return {
    password: password || "dev-local-xHome-Pass-2026!",
    vaultKey: vaultKey || "dev-local-xHome-Vault-2026!",
    pushKey,
  };
}

/**
 * Ensures the initial super-admin account (`xHome`) and system configuration exist.
 * Coordinated across instances using a PostgreSQL advisory lock so concurrent cold starts
 * can never create mismatched RSA public/private keypairs.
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

  // Fast path: check without lock first
  const existingFast = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, adminUsername))
    .limit(1);

  if (existingFast.length > 0) {
    return;
  }

  // Acquire Postgres transaction-level / session advisory lock to serialize multi-instance init
  await db.execute(sql`SELECT pg_advisory_lock(${BOOTSTRAP_ADVISORY_LOCK_ID})`);
  try {
    const existingAdmin = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, adminUsername))
      .limit(1);

    if (existingAdmin.length > 0) {
      await db
        .insert(systemConfig)
        .values({ key: CONFIG_KEY_REG_ENABLED, value: "true" })
        .onConflictDoNothing();
      return;
    }

    const creds = validateAdminInitCredentials({
      nodeEnv: process.env.NODE_ENV,
      password: process.env.ADMIN_INIT_PASSWORD,
      vaultKey: process.env.ADMIN_INIT_VAULT_KEY,
      pushKey: process.env.ADMIN_INIT_PUSHKEY,
    });

    const { publicKeySpkiBase64, privateKeyPkcs8Bytes } =
      await generateAdminRSAKeyPair();

    const vaultSalt = bytesToBase64(randomBytes(16));
    const adminKek = await deriveKEK(creds.vaultKey, vaultSalt);
    const rawDek = generateRawDEK();

    const [
      dekWrappedUser,
      dekWrappedAdmin,
      adminPrivateKeyEnc,
      dekProofHash,
      passwordHash,
    ] = await Promise.all([
      wrapBytesWithKEK(rawDek, adminKek),
      wrapDEKWithAdminPublicKey(rawDek, publicKeySpkiBase64),
      wrapBytesWithKEK(privateKeyPkcs8Bytes, adminKek),
      computeDekProof(rawDek),
      hashPasswordAsync(creds.password),
    ]);

    // Upsert system_config ONLY while holding the lock and confirmed admin does not exist yet
    await db
      .insert(systemConfig)
      .values([
        { key: CONFIG_KEY_ADMIN_PUBKEY, value: publicKeySpkiBase64 },
        { key: CONFIG_KEY_REG_ENABLED, value: "true" },
      ])
      .onConflictDoUpdate({
        target: systemConfig.key,
        set: {
          value: sql`CASE WHEN ${systemConfig.key} = ${CONFIG_KEY_ADMIN_PUBKEY} THEN ${publicKeySpkiBase64} ELSE ${systemConfig.value} END`,
          updatedAt: new Date(),
        },
      });

    await db.insert(users).values({
      username: adminUsername,
      role: "admin",
      passwordHash,
      vaultSalt,
      dekWrappedUser,
      dekWrappedAdmin,
      adminPrivateKeyEnc,
      dekProofHash,
      pushdeerKeyEnc: encryptWithServerKey(creds.pushKey),
      isActive: true,
    });
  } finally {
    await db
      .execute(sql`SELECT pg_advisory_unlock(${BOOTSTRAP_ADVISORY_LOCK_ID})`)
      .catch(() => {});
  }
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
