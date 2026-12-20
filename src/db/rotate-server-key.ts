import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "./index";
import { users } from "./schema";
import { runServerKeyRotationEngine } from "@/lib/crypto/server-crypto";

const MAX_CONCURRENT_RETRY_PASSES = 3;

/**
 * Controlled server-side data key rotation script (`pnpm db:rotate-server-key`).
 * 1. Strictly validates unique non-reserved `SERVER_DATA_KEY_ID` (rejects `"master"`, missing/default kid,
 *    or conflicting previous/next kid).
 * 2. Tests EVERY row (PushDeer + optional lock-wrapped DEK & admin key) against `canDecryptWithPrimaryKeyOnly`,
 *    re-encrypts under the active primary key with conditional CAS, and retries concurrently modified rows.
 * 3. Runs a mandatory final full-table verification pass confirming 100% of rows decrypt using ONLY the
 *    active primary key. Exits non-zero if ANY row fails or remains unmigrated!
 */
async function main() {
  const db = getDb();

  const result = await runServerKeyRotationEngine(
    {
      fetchAllRows: () =>
        db
          .select({
            id: users.id,
            username: users.username,
            pushdeerKeyEnc: users.pushdeerKeyEnc,
            dekWrappedLockEnc: users.dekWrappedLockEnc,
            adminPrivateKeyLockEnc: users.adminPrivateKeyLockEnc,
          })
          .from(users),
      compareAndSwap: async (id, expectedCiphertext, newCiphertext, extra) => {
        const lockDekGuard =
          extra?.expectedDekWrappedLockEnc == null
            ? isNull(users.dekWrappedLockEnc)
            : eq(users.dekWrappedLockEnc, extra.expectedDekWrappedLockEnc);
        const lockAdminGuard =
          extra?.expectedAdminPrivateKeyLockEnc == null
            ? isNull(users.adminPrivateKeyLockEnc)
            : eq(
                users.adminPrivateKeyLockEnc,
                extra.expectedAdminPrivateKeyLockEnc
              );
        const updated = await db
          .update(users)
          .set({
            pushdeerKeyEnc: newCiphertext,
            dekWrappedLockEnc: extra?.newDekWrappedLockEnc ?? null,
            adminPrivateKeyLockEnc: extra?.newAdminPrivateKeyLockEnc ?? null,
          })
          .where(
            and(
              eq(users.id, id),
              eq(users.pushdeerKeyEnc, expectedCiphertext),
              lockDekGuard,
              lockAdminGuard
            )
          )
          .returning({ id: users.id });
        return updated.length > 0;
      },
      onRotated: (pass, username) => {
        console.log(
          `[rotate-server-key][pass ${pass}] Rotated PushDeer ciphertext for: ${username}`
        );
      },
      onConcurrentSkip: (pass, username) => {
        console.warn(
          `[rotate-server-key][pass ${pass}] Concurrent update skipped user ${username}, will re-check...`
        );
      },
    },
    { maxPasses: MAX_CONCURRENT_RETRY_PASSES }
  );

  console.log(
    `[rotate-server-key] VERIFIED 100% (${result.totalRows}/${result.totalRows} rows decryptable with ONLY kid="${result.primaryKid}", rotated=${result.rotatedCount}, passes=${result.passesUsed}). Safe to remove previous key after rolling deploy completes.`
  );
}

main().catch((err) => {
  console.error("[rotate-server-key] Failed:", err);
  process.exit(1);
});
