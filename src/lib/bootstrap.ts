import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { systemConfig, users } from "@/db/schema";
import { syncDatabaseSchema } from "@/db/sync";
import { bytesToBase64, randomBytes } from "./crypto/encoding";
import { encryptWithServerKey, hashPassword } from "./crypto/server-crypto";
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

/**
 * Ensures the initial super-admin account (`xHome`) and system configuration exist.
 * Safe to invoke concurrently; runs once per cold start.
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
  await syncDatabaseSchema();
  const db = getDb();
  const adminUsername = process.env.ADMIN_USERNAME || "xHome";

  const existingAdmin = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, adminUsername))
    .limit(1);

  if (existingAdmin.length > 0) {
    // Ensure registration_enabled config row exists
    const regCfg = await db
      .select()
      .from(systemConfig)
      .where(eq(systemConfig.key, CONFIG_KEY_REG_ENABLED))
      .limit(1);
    if (regCfg.length === 0) {
      await db
        .insert(systemConfig)
        .values({ key: CONFIG_KEY_REG_ENABLED, value: "true" })
        .onConflictDoNothing();
    }
    return;
  }

  const initPassword = process.env.ADMIN_INIT_PASSWORD || "xHome@2026!";
  const initVaultKey = process.env.ADMIN_INIT_VAULT_KEY || "xHomeVault@2026!";
  const initPushKey = process.env.ADMIN_INIT_PUSHKEY || "";

  const { publicKeySpkiBase64, privateKeyPkcs8Bytes } =
    await generateAdminRSAKeyPair();

  const vaultSalt = bytesToBase64(randomBytes(16));
  const adminKek = await deriveKEK(initVaultKey, vaultSalt);
  const rawDek = generateRawDEK();

  const [dekWrappedUser, dekWrappedAdmin, adminPrivateKeyEnc, dekProofHash] =
    await Promise.all([
      wrapBytesWithKEK(rawDek, adminKek),
      wrapDEKWithAdminPublicKey(rawDek, publicKeySpkiBase64),
      wrapBytesWithKEK(privateKeyPkcs8Bytes, adminKek),
      computeDekProof(rawDek),
    ]);

  await db
    .insert(systemConfig)
    .values([
      { key: CONFIG_KEY_ADMIN_PUBKEY, value: publicKeySpkiBase64 },
      { key: CONFIG_KEY_REG_ENABLED, value: "true" },
    ])
    .onConflictDoNothing();

  await db
    .insert(users)
    .values({
      username: adminUsername,
      role: "admin",
      passwordHash: hashPassword(initPassword),
      vaultSalt,
      dekWrappedUser,
      dekWrappedAdmin,
      adminPrivateKeyEnc,
      pushdeerKeyEnc: encryptWithServerKey(initPushKey),
      dekProofHash,
      isActive: true,
    })
    .onConflictDoNothing();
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
