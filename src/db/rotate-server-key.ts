import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

import { and, eq, isNotNull } from "drizzle-orm";
import { getDb } from "./index";
import { reminders, users } from "./schema";
import { runServerKeyRotationEngine } from "@/lib/crypto/server-crypto";

const MAX_CONCURRENT_RETRY_PASSES = 3;

/**
 * Controlled server-side data key rotation script (`pnpm db:rotate-server-key`).
 * 1. Strictly validates unique non-reserved `SERVER_DATA_KEY_ID` (rejects `"master"`, missing/default kid,
 *    or conflicting previous/next kid).
 * 2. Tests EVERY row against `canDecryptWithPrimaryKeyOnly`, re-encrypts under the active primary key
 *    with conditional CAS, and retries concurrently modified rows.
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
          })
          .from(users),
      compareAndSwap: async (id, expectedCiphertext, newCiphertext) => {
        const updated = await db
          .update(users)
          .set({
            pushdeerKeyEnc: newCiphertext,
          })
          .where(
            and(
              eq(users.id, id),
              eq(users.pushdeerKeyEnc, expectedCiphertext)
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

  // Also rotate server-encrypted reminder offline push titles (`reminders.push_title_enc`)
  // using the EXACT SAME multi-pass CAS engine + mandatory 100% primary-only verification!
  const reminderResult = await runServerKeyRotationEngine(
    {
      fetchAllRows: async () => {
        const rows = await db
          .select({ id: reminders.id, pushTitleEnc: reminders.pushTitleEnc })
          .from(reminders)
          .where(isNotNull(reminders.pushTitleEnc));
        return rows
          .filter((r): r is { id: string; pushTitleEnc: string } =>
            Boolean(r.pushTitleEnc)
          )
          .map((r) => ({
            id: r.id,
            username: `reminder:${r.id.slice(0, 8)}`,
            pushdeerKeyEnc: r.pushTitleEnc,
          }));
      },
      compareAndSwap: async (id, expectedCiphertext, newCiphertext) => {
        const updated = await db
          .update(reminders)
          .set({ pushTitleEnc: newCiphertext })
          .where(
            and(
              eq(reminders.id, id),
              eq(reminders.pushTitleEnc, expectedCiphertext)
            )
          )
          .returning({ id: reminders.id });
        return updated.length > 0;
      },
      onRotated: (pass, label) => {
        console.log(
          `[rotate-server-key][pass ${pass}] Rotated reminder push metadata for: ${label}`
        );
      },
      onConcurrentSkip: (pass, label) => {
        console.warn(
          `[rotate-server-key][pass ${pass}] Concurrent update skipped ${label}, will re-check...`
        );
      },
    },
    { maxPasses: MAX_CONCURRENT_RETRY_PASSES }
  );

  console.log(
    `[rotate-server-key] VERIFIED 100% (${result.totalRows}/${result.totalRows} user rows + ${reminderResult.totalRows}/${reminderResult.totalRows} reminder push metadata decryptable with ONLY kid="${result.primaryKid}", rotatedUsers=${result.rotatedCount}, rotatedReminders=${reminderResult.rotatedCount}). Safe to remove previous key after rolling deploy completes.`
  );
}

main().catch((err) => {
  console.error("[rotate-server-key] Failed:", err);
  process.exit(1);
});
