import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "./index";
import { systemConfig, users } from "./schema";
import { CONFIG_KEY_ADMIN_PUBKEY } from "@/lib/bootstrap";
import { randomBytes } from "@/lib/crypto/encoding";
import {
  computeDekProof,
  deriveKEK,
  importAdminPrivateKey,
  unwrapBytesWithKEK,
  unwrapDEKWithAdminPrivateKey,
  wrapDEKWithAdminPublicKey,
} from "@/lib/crypto/vault";

/**
 * Controlled offline operator migration for legacy accounts missing `dek_proof_hash`.
 * Cryptographically verifies Admin xHome's Vault Key against the existing wrapped DEK
 * and RSA private/public keypair, then unwraps every legacy user's authentic DEK via
 * `dek_wrapped_admin` to compute and backfill verified `dek_proof_hash` values atomically
 * (WHERE dek_proof_hash IS NULL — never overwriting existing proofs).
 */
async function main() {
  const adminUsername = process.env.ADMIN_USERNAME || "xHome";
  const adminVaultKey = (
    process.env.ADMIN_VAULT_KEY ||
    process.env.ADMIN_INIT_VAULT_KEY ||
    ""
  ).trim();

  if (!adminVaultKey) {
    throw new Error(
      "请通过环境变量 ADMIN_VAULT_KEY 或 ADMIN_INIT_VAULT_KEY 提供管理员当前的个人数据密钥"
    );
  }

  const db = getDb();
  const [admin] = await db
    .select()
    .from(users)
    .where(eq(users.username, adminUsername))
    .limit(1);

  if (!admin || admin.role !== "admin" || !admin.adminPrivateKeyEnc) {
    throw new Error(`未找到有效的超级管理员账号 ${adminUsername}`);
  }

  const [pubRow] = await db
    .select()
    .from(systemConfig)
    .where(eq(systemConfig.key, CONFIG_KEY_ADMIN_PUBKEY))
    .limit(1);

  if (!pubRow?.value) {
    throw new Error("缺少系统管理员公钥配置 (admin_public_key)");
  }

  // 1. Cryptographically verify admin Vault Key by unwrapping BOTH admin DEK and admin RSA private key
  const adminKek = await deriveKEK(adminVaultKey, admin.vaultSalt);
  const adminRawDek = await unwrapBytesWithKEK(admin.dekWrappedUser, adminKek);
  const adminPrivBytes = await unwrapBytesWithKEK(
    admin.adminPrivateKeyEnc,
    adminKek
  );
  const adminPrivKey = await importAdminPrivateKey(adminPrivBytes);

  // 2. Verify RSA public/private keypair match using a random challenge
  const challenge = randomBytes(32);
  const wrappedChallenge = await wrapDEKWithAdminPublicKey(
    challenge,
    pubRow.value
  );
  const unwrappedChallenge = await unwrapDEKWithAdminPrivateKey(
    wrappedChallenge,
    adminPrivKey
  );
  if (
    Buffer.compare(Buffer.from(challenge), Buffer.from(unwrappedChallenge)) !==
    0
  ) {
    throw new Error("管理员 RSA 公私钥不匹配，终止迁移");
  }

  // 3. Backfill admin's own dek_proof_hash if missing
  let migratedCount = 0;
  if (!admin.dekProofHash) {
    const adminProof = await computeDekProof(adminRawDek);
    const updated = await db
      .update(users)
      .set({ dekProofHash: adminProof })
      .where(and(eq(users.id, admin.id), isNull(users.dekProofHash)))
      .returning({ id: users.id });
    if (updated.length > 0) {
      migratedCount++;
      console.log(`[migrate-proof] Verified & migrated admin: ${admin.username}`);
    }
  }

  // 4. Backfill all legacy users missing dek_proof_hash using authentic dek_wrapped_admin
  const legacyUsers = await db
    .select()
    .from(users)
    .where(isNull(users.dekProofHash));

  for (const u of legacyUsers) {
    if (u.id === admin.id) continue;
    const rawUserDek = await unwrapDEKWithAdminPrivateKey(
      u.dekWrappedAdmin,
      adminPrivKey
    );
    try {
      const userProof = await computeDekProof(rawUserDek);
      const updated = await db
        .update(users)
        .set({ dekProofHash: userProof })
        .where(and(eq(users.id, u.id), isNull(users.dekProofHash)))
        .returning({ id: users.id });
      if (updated.length > 0) {
        migratedCount++;
        console.log(`[migrate-proof] Verified & migrated user: ${u.username}`);
      }
    } finally {
      rawUserDek.fill(0);
    }
  }

  adminRawDek.fill(0);
  adminPrivBytes.fill(0);

  console.log(
    `[migrate-proof] Complete. Total legacy accounts migrated: ${migratedCount}`
  );
}

main().catch((err) => {
  console.error("[migrate-proof] Failed:", err);
  process.exit(1);
});
