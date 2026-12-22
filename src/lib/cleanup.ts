import crypto from "node:crypto";
import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb, getNeonSql } from "@/db";
import {
  bookmarks,
  files,
  notes,
  otpChallenges,
  pendingStorageDeletions,
  rateLimits,
  reminders,
  sessions,
  totpEntries,
  uploadChunks,
  usedNonces,
} from "@/db/schema";
import { decryptWithServerKey } from "./crypto/server-crypto";
import { claimAndDeleteExpiredFilesWithOutbox } from "./file-deletion";
import {
  RECONCILE_ETAG_SENTINEL,
  deleteChunkFromR2,
  deleteFileChunksWithRetryQueue,
  drainClaimedOutboxTasks,
  inspectR2Object,
  type ClaimedOutboxTask,
} from "./r2-storage";
import { parseStoredPushChannels, sendReminderAlert } from "./push";
import { normalizeUuid } from "./uuid";

const MAX_DELETION_RETRY_ATTEMPTS = 10;
const CLEANUP_LEASE_MS = 2 * 60_000;
const RECONCILE_CONFIRM_CHECKS_REQUIRED = 2;
const RECONCILE_RECHECK_DELAY_MS = 5 * 60_000;

export interface CleanupStats {
  notesDeleted: number;
  bookmarksDeleted: number;
  totpDeleted: number;
  remindersDeleted: number;
  remindersPushed: number;
  filesDeleted: number;
  usersFinalized: number;
  recoveredLeases: number;
  reconciledChunks: number;
  abandonedChunksDeleted: number;
  pendingRetriesSucceeded: number;
  pendingRetriesDeferred: number;
  pendingDeadLetterCount: number;
  otpsDeleted: number;
  sessionsDeleted: number;
  rateLimitsDeleted: number;
  noncesDeleted: number;
}

export type StoragePathRefState = "live" | "deleting" | "none";

/**
 * Classifies whether a storage path is referenced by a live `files` row (`deleting_at IS NULL`),
 * a mid-deletion `files` row (`deleting_at IS NOT NULL`), or unreferenced (`none`).
 * - `"live"`     -> active file genuinely owns this path; never delete from GitHub.
 * - `"deleting"` -> file/account is actively deleting; DEFER the task instead of dropping it!
 * - `"none"`     -> unreferenced; safe to purge from GitHub.
 */
export async function inspectStoragePathReference(
  storagePath: string
): Promise<StoragePathRefState> {
  const neonSql = getNeonSql();
  const needle = JSON.stringify([{ path: storagePath }]);
  const rows = (await neonSql`
    SELECT deleting_at FROM files
    WHERE storage_chunks @> ${needle}::jsonb
    ORDER BY (deleting_at IS NULL) DESC
    LIMIT 1
  `) as Array<{ deleting_at: string | Date | null }>;
  if (rows.length === 0) return "none";
  return rows[0].deleting_at === null ? "live" : "deleting";
}

export async function cleanupExpiredRecords(
  userId?: string
): Promise<CleanupStats> {
  const normUserId = userId ? normalizeUuid(userId) : undefined;
  const db = getDb();
  const neonSql = getNeonSql();
  const now = new Date();
  const claimToken = crypto.randomUUID();
  const leaseUntil = new Date(now.getTime() + CLEANUP_LEASE_MS);
  const leaseUntilIso = leaseUntil.toISOString();

  // 0. Crash recovery serialized per-file via `file-lifecycle:${fileId}` advisory lock
  // (100% mutually exclusive with `finalize` transaction!)
  const expiredLeaseCond = normUserId
    ? and(
        eq(uploadChunks.userId, normUserId),
        inArray(uploadChunks.status, ["finalizing", "cleaning"]),
        sql`${uploadChunks.leaseExpiresAt} < now()`
      )
    : and(
        inArray(uploadChunks.status, ["finalizing", "cleaning"]),
        sql`${uploadChunks.leaseExpiresAt} < now()`
      );

  const stuckChunks = await db
    .select()
    .from(uploadChunks)
    .where(expiredLeaseCond)
    .limit(100);

  let recoveredLeases = 0;
  for (const chunk of stuckChunks) {
    const normFileId = normalizeUuid(chunk.fileId);
    const nextStatus =
      chunk.storageEtag === "pending" ? "pending_reconcile" : "uploading";
    const nextLeaseIso =
      nextStatus === "pending_reconcile"
        ? new Date(Date.now() + 2 * 60_000).toISOString()
        : null;

    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`file-lifecycle:${normFileId}`}))`,
      // If `files` already exists for this finalizing chunk, ONLY remove staging row (never delete live object!)
      tx`
        DELETE FROM upload_chunks
        WHERE id = ${chunk.id}::uuid
          AND status = 'finalizing'
          AND claim_token IS NOT DISTINCT FROM ${chunk.claimToken}::text
          AND lease_expires_at < now()
          AND EXISTS (SELECT 1 FROM files WHERE id = ${normFileId}::uuid)
        RETURNING id
      `,
      // Otherwise revert expired lease back to uploading / pending_reconcile conditionally
      tx`
        UPDATE upload_chunks
        SET status = ${nextStatus},
            claim_token = NULL,
            lease_expires_at = ${nextLeaseIso}::timestamptz
        WHERE id = ${chunk.id}::uuid
          AND status = ${chunk.status}
          AND claim_token IS NOT DISTINCT FROM ${chunk.claimToken}::text
          AND lease_expires_at < now()
          AND NOT EXISTS (SELECT 1 FROM files WHERE id = ${normFileId}::uuid)
        RETURNING id
      `,
    ]);

    const delRows = txRes[1] as Array<{ id: string }>;
    const revRows = txRes[2] as Array<{ id: string }>;
    if (delRows.length > 0 || revRows.length > 0) {
      recoveredLeases++;
    }
  }

  const bookmarkCond = normUserId
    ? and(eq(bookmarks.userId, normUserId), sql`${bookmarks.expiresAt} <= now()`)
    : sql`${bookmarks.expiresAt} <= now()`;
  const totpCond = normUserId
    ? and(
        eq(totpEntries.userId, normUserId),
        sql`${totpEntries.expiresAt} <= now()`
      )
    : sql`${totpEntries.expiresAt} <= now()`;
  const reminderCond = normUserId
    ? and(
        eq(reminders.userId, normUserId),
        sql`${reminders.expiresAt} <= now()`
      )
    : sql`${reminders.expiresAt} <= now()`;
  const abandonedChunkCond = normUserId
    ? and(
        eq(uploadChunks.userId, normUserId),
        eq(uploadChunks.status, "uploading"),
        sql`${uploadChunks.expiresAt} <= now()`
      )
    : and(
        eq(uploadChunks.status, "uploading"),
        sql`${uploadChunks.expiresAt} <= now()`
      );
  const reconcileDueCond = or(
    isNull(uploadChunks.leaseExpiresAt),
    sql`${uploadChunks.leaseExpiresAt} <= now()`
  );
  const reconcileChunkCond = normUserId
    ? and(
        eq(uploadChunks.userId, normUserId),
        eq(uploadChunks.status, "pending_reconcile"),
        reconcileDueCond
      )
    : and(eq(uploadChunks.status, "pending_reconcile"), reconcileDueCond);

  // 1. Atomically lock expired files with DB `now()` + `FOR UPDATE SKIP LOCKED`,
  // DELETE ONCE with RETURNING, and insert all chunks into transactional outbox in ONE statement!
  const { filesDeleted, tasks: expiredOutboxTasks } =
    await claimAndDeleteExpiredFilesWithOutbox(neonSql, {
      userId: normUserId,
      claimToken,
      leaseUntilIso,
      limit: 50,
    });

  if (expiredOutboxTasks.length > 0) {
    await drainClaimedOutboxTasks(expiredOutboxTasks, claimToken, {
      timeBudgetMs: 8_000,
    });
  }

  // 2a. Reconcile uncertain uploads (`pending_reconcile`) with cooldown & 2 spaced 404 confirmations
  const claimedReconcile = await db
    .update(uploadChunks)
    .set({
      status: "cleaning",
      claimToken,
      leaseExpiresAt: leaseUntil,
    })
    .where(reconcileChunkCond)
    .returning();

  let reconciledChunks = 0;
  for (const c of claimedReconcile) {
    const ownedClaimCond = and(
      eq(uploadChunks.id, c.id),
      eq(uploadChunks.status, "cleaning"),
      eq(uploadChunks.claimToken, claimToken)
    );
    try {
      const refState = await inspectStoragePathReference(c.storagePath);
      if (refState === "live") {
        await db.delete(uploadChunks).where(ownedClaimCond);
        reconciledChunks++;
        continue;
      }
      if (refState === "deleting") {
        // File/account is mid-deletion: DEFER without dropping!
        await db
          .update(uploadChunks)
          .set({
            status: "pending_reconcile",
            claimToken: null,
            leaseExpiresAt: new Date(Date.now() + 2 * 60_000),
          })
          .where(ownedClaimCond);
        continue;
      }

      const inspected = await inspectR2Object(c.storagePath);
      if (inspected.status === "exists") {
        await deleteFileChunksWithRetryQueue(
          [{ path: c.storagePath, etag: inspected.etag }],
          { userId: c.userId, fileId: c.fileId }
        );
        await db.delete(uploadChunks).where(ownedClaimCond);
        reconciledChunks++;
      } else if (inspected.status === "not_found") {
        const nextChecks = c.reconcileChecks + 1;
        if (nextChecks >= RECONCILE_CONFIRM_CHECKS_REQUIRED) {
          await db.delete(uploadChunks).where(ownedClaimCond);
          reconciledChunks++;
        } else {
          await db
            .update(uploadChunks)
            .set({
              status: "pending_reconcile",
              claimToken: null,
              reconcileChecks: nextChecks,
              leaseExpiresAt: new Date(Date.now() + RECONCILE_RECHECK_DELAY_MS),
            })
            .where(ownedClaimCond);
        }
      } else {
        await db
          .update(uploadChunks)
          .set({
            status: "pending_reconcile",
            claimToken: null,
            reconcileChecks: 0,
            leaseExpiresAt: new Date(Date.now() + RECONCILE_RECHECK_DELAY_MS),
          })
          .where(ownedClaimCond);
      }
    } catch {
      await db
        .update(uploadChunks)
        .set({
          status: "pending_reconcile",
          claimToken: null,
          reconcileChecks: 0,
          leaseExpiresAt: new Date(Date.now() + RECONCILE_RECHECK_DELAY_MS),
        })
        .where(ownedClaimCond)
        .catch(() => {});
    }
  }

  // 2b. Atomically claim expired 'uploading' chunks with lease + claimToken
  const claimedAbandonedChunks = await db
    .update(uploadChunks)
    .set({
      status: "cleaning",
      claimToken,
      leaseExpiresAt: leaseUntil,
    })
    .where(abandonedChunkCond)
    .returning();

  let abandonedChunksDeleted = 0;
  for (const c of claimedAbandonedChunks) {
    const ownedClaimCond = and(
      eq(uploadChunks.id, c.id),
      eq(uploadChunks.status, "cleaning"),
      eq(uploadChunks.claimToken, claimToken)
    );
    try {
      const refState = await inspectStoragePathReference(c.storagePath);
      if (refState === "live") {
        await db.delete(uploadChunks).where(ownedClaimCond);
        abandonedChunksDeleted++;
        continue;
      }
      if (refState === "deleting") {
        await db
          .update(uploadChunks)
          .set({
            status: "pending_reconcile",
            claimToken: null,
            leaseExpiresAt: new Date(Date.now() + 2 * 60_000),
          })
          .where(ownedClaimCond);
        continue;
      }

      if (c.storageEtag !== "pending") {
        await deleteFileChunksWithRetryQueue(
          [{ path: c.storagePath, etag: c.storageEtag }],
          { userId: c.userId, fileId: c.fileId }
        );
        await db.delete(uploadChunks).where(ownedClaimCond);
        abandonedChunksDeleted++;
      } else {
        await db
          .update(uploadChunks)
          .set({
            status: "pending_reconcile",
            claimToken: null,
            leaseExpiresAt: new Date(Date.now() + 2 * 60_000),
          })
          .where(ownedClaimCond);
      }
    } catch (err) {
      await db
        .update(uploadChunks)
        .set({
          status: c.storageEtag === "pending" ? "pending_reconcile" : "uploading",
          claimToken: null,
          leaseExpiresAt: null,
        })
        .where(ownedClaimCond)
        .catch(() => {});
      console.error(
        `[cleanup] Deferred abandoned chunk ${c.id}:`,
        err instanceof Error ? err.name : "UnknownError"
      );
    }
  }

  // 3. Process pending Cloudflare R2 deletion retry queue with FOR UPDATE SKIP LOCKED lease,
  // strict separation of `attempts` (errors) vs `not_found_checks` (consecutive 404s),
  // and 3-state reference guard (`live` drop / `deleting` DEFER / `none` delete)!
  let pendingRetriesSucceeded = 0;
  let pendingRetriesDeferred = 0;
  let pendingDeadLetterCount = 0;
  let usersFinalized = 0;
  let remindersPushed = 0;

  if (!normUserId) {
    const [claimedRetryRows, deadLetterRows] = await Promise.all([
      neonSql`
        UPDATE pending_storage_deletions
        SET claim_token = ${claimToken},
            lease_expires_at = ${leaseUntilIso}::timestamptz,
            last_checked_at = now()
        WHERE id IN (
          SELECT id FROM pending_storage_deletions
          WHERE attempts < ${MAX_DELETION_RETRY_ATTEMPTS}::int
            AND next_retry_at <= now()
            AND (lease_expires_at IS NULL OR lease_expires_at < now())
          ORDER BY next_retry_at ASC
          LIMIT 30
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, storage_path, storage_etag, attempts, not_found_checks
      ` as unknown as Promise<
        Array<{
          id: string;
          storage_path: string;
          storage_etag: string;
          attempts: number;
          not_found_checks: number;
        }>
      >,
      db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(pendingStorageDeletions)
        .where(
          gte(pendingStorageDeletions.attempts, MAX_DELETION_RETRY_ATTEMPTS)
        ),
    ]);

    pendingDeadLetterCount = deadLetterRows[0]?.cnt || 0;
    if (pendingDeadLetterCount > 0) {
      console.warn(
        `[cleanup][ALERT] ${pendingDeadLetterCount} terminal R2 deletion tasks require manual review`
      );
    }

    for (const item of claimedRetryRows) {
      const ownedTaskCond = and(
        eq(pendingStorageDeletions.id, item.id),
        eq(pendingStorageDeletions.claimToken, claimToken)
      );

      // 3-state reference check:
      // - "live": active file references it -> drop stale task without touching R2
      // - "deleting": file/account mid-deletion -> DEFER (NEVER drop!) without incrementing attempts
      // - "none": safe to purge from R2
      const refState = await inspectStoragePathReference(item.storage_path);
      if (refState === "live") {
        await db.delete(pendingStorageDeletions).where(ownedTaskCond);
        pendingRetriesSucceeded++;
        continue;
      }
      if (refState === "deleting") {
        await db
          .update(pendingStorageDeletions)
          .set({
            claimToken: null,
            leaseExpiresAt: null,
            nextRetryAt: new Date(Date.now() + 2 * 60_000),
          })
          .where(ownedTaskCond);
        pendingRetriesDeferred++;
        continue;
      }

      if (item.storage_etag === RECONCILE_ETAG_SENTINEL) {
        const inspected = await inspectR2Object(item.storage_path);
        if (inspected.status === "exists") {
          const delRes = await deleteChunkFromR2({
            path: item.storage_path,
          });
          if (delRes.ok) {
            await db.delete(pendingStorageDeletions).where(ownedTaskCond);
            pendingRetriesSucceeded++;
          } else {
            const nextAttempts = item.attempts + 1;
            const backoffMinutes = Math.min(24 * 60, 5 * Math.pow(2, nextAttempts));
            await db
              .update(pendingStorageDeletions)
              .set({
                storageEtag: inspected.etag,
                attempts: nextAttempts,
                notFoundChecks: 0,
                claimToken: null,
                leaseExpiresAt: null,
                lastError: (delRes.error || "Delete failed").slice(0, 300),
                nextRetryAt: new Date(Date.now() + backoffMinutes * 60_000),
              })
              .where(ownedTaskCond);
            pendingRetriesDeferred++;
          }
        } else if (inspected.status === "not_found") {
          const nextNotFound = item.not_found_checks + 1;
          if (nextNotFound >= RECONCILE_CONFIRM_CHECKS_REQUIRED) {
            await db.delete(pendingStorageDeletions).where(ownedTaskCond);
            pendingRetriesSucceeded++;
          } else {
            await db
              .update(pendingStorageDeletions)
              .set({
                notFoundChecks: nextNotFound,
                claimToken: null,
                leaseExpiresAt: null,
                lastError: `Verified 404 check ${nextNotFound}/${RECONCILE_CONFIRM_CHECKS_REQUIRED}`,
                nextRetryAt: new Date(Date.now() + RECONCILE_RECHECK_DELAY_MS),
              })
              .where(ownedTaskCond);
            pendingRetriesDeferred++;
          }
        } else {
          const nextAttempts = item.attempts + 1;
          const backoffMinutes = Math.min(24 * 60, 5 * Math.pow(2, nextAttempts));
          await db
            .update(pendingStorageDeletions)
            .set({
              attempts: nextAttempts,
              notFoundChecks: 0,
              claimToken: null,
              leaseExpiresAt: null,
              lastError: inspected.error.slice(0, 300),
              nextRetryAt: new Date(Date.now() + backoffMinutes * 60_000),
            })
            .where(ownedTaskCond);
          pendingRetriesDeferred++;
        }
        continue;
      }

      const res = await deleteChunkFromR2({
        path: item.storage_path,
      });
      if (res.ok) {
        await db.delete(pendingStorageDeletions).where(ownedTaskCond);
        pendingRetriesSucceeded++;
      } else {
        const nextAttempts = item.attempts + 1;
        const backoffMinutes = Math.min(24 * 60, 5 * Math.pow(2, nextAttempts));
        await db
          .update(pendingStorageDeletions)
          .set({
            attempts: nextAttempts,
            claimToken: null,
            leaseExpiresAt: null,
            lastError: (res.error || "Retry failed").slice(0, 300),
            nextRetryAt: new Date(Date.now() + backoffMinutes * 60_000),
          })
          .where(ownedTaskCond);
        pendingRetriesDeferred++;
      }
    }

    // 4. Finalize accounts in persistent `deleting_at` state once all outbox storage tasks have drained
    const readyUsers = (await neonSql`
      SELECT id FROM users
      WHERE deleting_at IS NOT NULL
        AND role != 'admin'
        AND NOT EXISTS (
          SELECT 1 FROM pending_storage_deletions
          WHERE owner_user_id = users.id
        )
        AND NOT EXISTS (SELECT 1 FROM files WHERE user_id = users.id)
        AND NOT EXISTS (SELECT 1 FROM upload_chunks WHERE user_id = users.id)
      LIMIT 20
    `) as Array<{ id: string }>;

    for (const u of readyUsers) {
      const uid = normalizeUuid(u.id);
      const finRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`upload-quota:${uid}`}))`,
        tx`
          DELETE FROM users
          WHERE id = ${uid}::uuid
            AND deleting_at IS NOT NULL
            AND role != 'admin'
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions
              WHERE owner_user_id = ${uid}::uuid
            )
            AND NOT EXISTS (SELECT 1 FROM files WHERE user_id = ${uid}::uuid)
            AND NOT EXISTS (SELECT 1 FROM upload_chunks WHERE user_id = ${uid}::uuid)
          RETURNING id
        `,
      ]);
      if ((finRes[2] as Array<{ id: string }>).length > 0) {
        usersFinalized++;
      }
    }

    // 5. Offline Cron PushDeer dispatch for due & advance reminders (atomic CAS avoids duplicates with open browser tabs)
    const dispatchBatch = async (phase: "advance" | "due") => {
      const claimedRows =
        phase === "advance"
          ? ((await neonSql`
              UPDATE reminders r
              SET advance_notified_at = now()
              FROM users u
              WHERE r.id IN (
                SELECT r2.id FROM reminders r2
                JOIN users u2 ON u2.id = r2.user_id
                WHERE r2.is_completed = false
                  AND r2.advance_trigger_at IS NOT NULL
                  AND r2.advance_trigger_at <= now()
                  AND r2.advance_notified_at IS NULL
                  AND (r2.expires_at IS NULL OR r2.expires_at > now())
                  AND u2.is_active = true
                  AND u2.deleting_at IS NULL
                  AND u2.reminder_push_enabled = true
                ORDER BY r2.advance_trigger_at ASC
                LIMIT 20
                FOR UPDATE OF r2 SKIP LOCKED
              )
              AND u.id = r.user_id
              RETURNING r.id, r.push_title_enc, u.pushdeer_key_enc, u.reminder_push_mode, u.reminder_push_channel_ids
            `) as Array<{
              id: string;
              push_title_enc: string | null;
              pushdeer_key_enc: string;
              reminder_push_mode: string | null;
              reminder_push_channel_ids: string[] | null;
            }>)
          : ((await neonSql`
              UPDATE reminders r
              SET due_notified_at = now()
              FROM users u
              WHERE r.id IN (
                SELECT r2.id FROM reminders r2
                JOIN users u2 ON u2.id = r2.user_id
                WHERE r2.is_completed = false
                  AND r2.next_trigger_at <= now()
                  AND r2.due_notified_at IS NULL
                  AND (r2.expires_at IS NULL OR r2.expires_at > now())
                  AND u2.is_active = true
                  AND u2.deleting_at IS NULL
                  AND u2.reminder_push_enabled = true
                ORDER BY r2.next_trigger_at ASC
                LIMIT 20
                FOR UPDATE OF r2 SKIP LOCKED
              )
              AND u.id = r.user_id
              RETURNING r.id, r.push_title_enc, u.pushdeer_key_enc, u.reminder_push_mode, u.reminder_push_channel_ids
            `) as Array<{
              id: string;
              push_title_enc: string | null;
              pushdeer_key_enc: string;
              reminder_push_mode: string | null;
              reminder_push_channel_ids: string[] | null;
            }>);

      for (const row of claimedRows) {
        try {
          const channels = parseStoredPushChannels(
            decryptWithServerKey(row.pushdeer_key_enc)
          );
          if (channels.length === 0) continue;
          let meta: {
            title?: string;
            advanceLabel?: string | null;
            repeatLabel?: string | null;
            eventTimeText?: string | null;
          } = {};
          if (row.push_title_enc) {
            try {
              meta = JSON.parse(decryptWithServerKey(row.push_title_enc));
            } catch {
              meta = {};
            }
          }
          const res = await sendReminderAlert(channels, {
            title: meta.title || "待办提醒",
            phase,
            advanceLabel: meta.advanceLabel,
            repeatLabel: meta.repeatLabel,
            eventTimeText: meta.eventTimeText ?? undefined,
            mode: row.reminder_push_mode === "selected" ? "selected" : "all",
            selectedChannelIds: Array.isArray(row.reminder_push_channel_ids)
              ? row.reminder_push_channel_ids
              : [],
          });
          if (res.ok) {
            remindersPushed++;
          } else if (phase === "advance") {
            await neonSql`UPDATE reminders SET advance_notified_at = NULL WHERE id = ${row.id}::uuid`.catch(
              () => {}
            );
          } else {
            await neonSql`UPDATE reminders SET due_notified_at = NULL WHERE id = ${row.id}::uuid`.catch(
              () => {}
            );
          }
        } catch {
          if (phase === "advance") {
            await neonSql`UPDATE reminders SET advance_notified_at = NULL WHERE id = ${row.id}::uuid`.catch(
              () => {}
            );
          } else {
            await neonSql`UPDATE reminders SET due_notified_at = NULL WHERE id = ${row.id}::uuid`.catch(
              () => {}
            );
          }
        }
      }
    };

    await dispatchBatch("advance");
    await dispatchBatch("due");
  }

  // 6. Atomically delete expired notes WITH any still-attached files and enqueue their R2 chunks
  // into `pending_storage_deletions` BEFORE cascading delete, so ON DELETE CASCADE can never orphan R2 objects!
  const expiredNotesRes = normUserId
    ? ((await neonSql`
        WITH target_notes AS (
          SELECT id, user_id FROM notes
          WHERE user_id = ${normUserId}::uuid
            AND expires_at <= now()
          LIMIT 50
          FOR UPDATE SKIP LOCKED
        ),
        deleted_notes AS (
          DELETE FROM notes
          WHERE id IN (SELECT id FROM target_notes)
          RETURNING id, user_id
        ),
        deleted_note_files AS (
          DELETE FROM files
          WHERE note_id IN (SELECT id FROM deleted_notes)
          RETURNING id, user_id, storage_chunks
        ),
        enqueued_note_chunks AS (
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_etag, attempts,
            claim_token, lease_expires_at, next_retry_at
          )
          SELECT
            f.user_id,
            elem->>'path',
            elem->>'etag',
            0,
            ${claimToken}::text,
            ${leaseUntilIso}::timestamptz,
            now()
          FROM deleted_note_files f,
               jsonb_array_elements(f.storage_chunks) AS elem
          WHERE elem->>'path' IS NOT NULL
            AND elem->>'etag' IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = elem->>'path'
            )
          RETURNING id, storage_path, storage_etag
        )
        SELECT
          (SELECT count(*)::int FROM deleted_notes) AS notes_deleted,
          (SELECT count(*)::int FROM deleted_note_files) AS note_files_deleted,
          COALESCE(
            (SELECT jsonb_agg(jsonb_build_object('id', id, 'storagePath', storage_path, 'storageEtag', storage_etag)) FROM enqueued_note_chunks),
            '[]'::jsonb
          ) AS tasks
      `) as Array<{
        notes_deleted: number;
        note_files_deleted: number;
        tasks: ClaimedOutboxTask[];
      }>)
    : ((await neonSql`
        WITH target_notes AS (
          SELECT id, user_id FROM notes
          WHERE expires_at <= now()
          LIMIT 50
          FOR UPDATE SKIP LOCKED
        ),
        deleted_notes AS (
          DELETE FROM notes
          WHERE id IN (SELECT id FROM target_notes)
          RETURNING id, user_id
        ),
        deleted_note_files AS (
          DELETE FROM files
          WHERE note_id IN (SELECT id FROM deleted_notes)
          RETURNING id, user_id, storage_chunks
        ),
        enqueued_note_chunks AS (
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_etag, attempts,
            claim_token, lease_expires_at, next_retry_at
          )
          SELECT
            f.user_id,
            elem->>'path',
            elem->>'etag',
            0,
            ${claimToken}::text,
            ${leaseUntilIso}::timestamptz,
            now()
          FROM deleted_note_files f,
               jsonb_array_elements(f.storage_chunks) AS elem
          WHERE elem->>'path' IS NOT NULL
            AND elem->>'etag' IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = elem->>'path'
            )
          RETURNING id, storage_path, storage_etag
        )
        SELECT
          (SELECT count(*)::int FROM deleted_notes) AS notes_deleted,
          (SELECT count(*)::int FROM deleted_note_files) AS note_files_deleted,
          COALESCE(
            (SELECT jsonb_agg(jsonb_build_object('id', id, 'storagePath', storage_path, 'storageEtag', storage_etag)) FROM enqueued_note_chunks),
            '[]'::jsonb
          ) AS tasks
      `) as Array<{
        notes_deleted: number;
        note_files_deleted: number;
        tasks: ClaimedOutboxTask[];
      }>);

  const noteSummary = expiredNotesRes[0] ?? {
    notes_deleted: 0,
    note_files_deleted: 0,
    tasks: [],
  };
  if (Array.isArray(noteSummary.tasks) && noteSummary.tasks.length > 0) {
    await drainClaimedOutboxTasks(noteSummary.tasks, claimToken, {
      timeBudgetMs: 4_000,
    });
  }

  const [
    deletedBookmarks,
    deletedTotps,
    deletedReminders,
    deletedOtps,
    deletedSessions,
    deletedRateLimits,
    deletedNonces,
  ] = await Promise.all([
    db.delete(bookmarks).where(bookmarkCond).returning({ id: bookmarks.id }),
    db
      .delete(totpEntries)
      .where(totpCond)
      .returning({ id: totpEntries.id }),
    db
      .delete(reminders)
      .where(reminderCond)
      .returning({ id: reminders.id }),
    db
      .delete(otpChallenges)
      .where(sql`${otpChallenges.expiresAt} <= now()`)
      .returning({ id: otpChallenges.id }),
    db
      .delete(sessions)
      .where(sql`${sessions.expiresAt} <= now()`)
      .returning({ id: sessions.id }),
    db
      .delete(rateLimits)
      .where(sql`${rateLimits.windowEndsAt} <= now()`)
      .returning({ key: rateLimits.key }),
    db
      .delete(usedNonces)
      .where(sql`${usedNonces.expiresAt} <= now()`)
      .returning({ nonce: usedNonces.nonce }),
  ]);

  return {
    notesDeleted: noteSummary.notes_deleted,
    bookmarksDeleted: deletedBookmarks.length,
    totpDeleted: deletedTotps.length,
    remindersDeleted: deletedReminders.length,
    remindersPushed,
    filesDeleted: filesDeleted + noteSummary.note_files_deleted,
    usersFinalized,
    recoveredLeases,
    reconciledChunks,
    abandonedChunksDeleted,
    pendingRetriesSucceeded,
    pendingRetriesDeferred,
    pendingDeadLetterCount,
    otpsDeleted: deletedOtps.length,
    sessionsDeleted: deletedSessions.length,
    rateLimitsDeleted: deletedRateLimits.length,
    noncesDeleted: deletedNonces.length,
  };
}
