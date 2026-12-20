import crypto from "node:crypto";
import { and, eq, gte, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { getDb, getNeonSql } from "@/db";
import {
  bookmarks,
  files,
  notes,
  otpChallenges,
  pendingStorageDeletions,
  rateLimits,
  sessions,
  uploadChunks,
  usedNonces,
} from "@/db/schema";
import {
  RECONCILE_SHA_SENTINEL,
  deleteChunkFromGitHub,
  deleteFileChunksWithRetryQueue,
  inspectGitHubObject,
} from "./github-storage";

const MAX_DELETION_RETRY_ATTEMPTS = 10;
const CLEANUP_LEASE_MS = 2 * 60_000;
const RECONCILE_CONFIRM_CHECKS_REQUIRED = 2;
const RECONCILE_RECHECK_DELAY_MS = 5 * 60_000;

export interface CleanupStats {
  notesDeleted: number;
  bookmarksDeleted: number;
  filesDeleted: number;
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

/**
 * Checks whether any active `files` row currently references the exact storagePath
 * (prevents delayed cleanup tasks from ever deleting an object still referenced by a live file).
 */
async function isStoragePathReferencedByLiveFile(
  storagePath: string
): Promise<boolean> {
  const neonSql = getNeonSql();
  const needle = JSON.stringify([{ path: storagePath }]);
  const rows = (await neonSql`
    SELECT 1 FROM files
    WHERE storage_chunks @> ${needle}::jsonb
    LIMIT 1
  `) as Array<Record<string, unknown>>;
  return rows.length > 0;
}

export async function cleanupExpiredRecords(
  userId?: string
): Promise<CleanupStats> {
  const db = getDb();
  const neonSql = getNeonSql();
  const now = new Date();
  const nowIso = now.toISOString();
  const claimToken = crypto.randomUUID();
  const leaseUntil = new Date(now.getTime() + CLEANUP_LEASE_MS);
  const leaseUntilIso = leaseUntil.toISOString();

  // 0. Crash recovery serialized per-file via `file-lifecycle:${fileId}` advisory lock
  // (100% mutually exclusive with `finalize` transaction!)
  const expiredLeaseCond = userId
    ? and(
        eq(uploadChunks.userId, userId),
        inArray(uploadChunks.status, ["finalizing", "cleaning"]),
        lt(uploadChunks.leaseExpiresAt, now)
      )
    : and(
        inArray(uploadChunks.status, ["finalizing", "cleaning"]),
        lt(uploadChunks.leaseExpiresAt, now)
      );

  const stuckChunks = await db
    .select()
    .from(uploadChunks)
    .where(expiredLeaseCond)
    .limit(100);

  let recoveredLeases = 0;
  for (const chunk of stuckChunks) {
    const nextStatus =
      chunk.storageSha === "pending" ? "pending_reconcile" : "uploading";
    const nextLeaseIso =
      nextStatus === "pending_reconcile"
        ? new Date(Date.now() + 2 * 60_000).toISOString()
        : null;

    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`file-lifecycle:${chunk.fileId}`}))`,
      // If `files` already exists for this finalizing chunk, ONLY remove staging row (never delete live object!)
      tx`
        DELETE FROM upload_chunks
        WHERE id = ${chunk.id}::uuid
          AND status = 'finalizing'
          AND claim_token IS NOT DISTINCT FROM ${chunk.claimToken}
          AND lease_expires_at < ${nowIso}::timestamptz
          AND EXISTS (SELECT 1 FROM files WHERE id = ${chunk.fileId}::uuid)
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
          AND claim_token IS NOT DISTINCT FROM ${chunk.claimToken}
          AND lease_expires_at < ${nowIso}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM files WHERE id = ${chunk.fileId}::uuid)
        RETURNING id
      `,
    ]);

    const delRows = txRes[1] as Array<{ id: string }>;
    const revRows = txRes[2] as Array<{ id: string }>;
    if (delRows.length > 0 || revRows.length > 0) {
      recoveredLeases++;
    }
  }

  const noteCond = userId
    ? and(eq(notes.userId, userId), lt(notes.expiresAt, now))
    : lt(notes.expiresAt, now);
  const bookmarkCond = userId
    ? and(eq(bookmarks.userId, userId), lt(bookmarks.expiresAt, now))
    : lt(bookmarks.expiresAt, now);
  const fileCond = userId
    ? and(eq(files.userId, userId), lt(files.expiresAt, now))
    : lt(files.expiresAt, now);
  const abandonedChunkCond = userId
    ? and(
        eq(uploadChunks.userId, userId),
        eq(uploadChunks.status, "uploading"),
        lt(uploadChunks.expiresAt, now)
      )
    : and(eq(uploadChunks.status, "uploading"), lt(uploadChunks.expiresAt, now));
  const reconcileDueCond = or(
    isNull(uploadChunks.leaseExpiresAt),
    lte(uploadChunks.leaseExpiresAt, now)
  );
  const reconcileChunkCond = userId
    ? and(
        eq(uploadChunks.userId, userId),
        eq(uploadChunks.status, "pending_reconcile"),
        reconcileDueCond
      )
    : and(eq(uploadChunks.status, "pending_reconcile"), reconcileDueCond);

  // 1. Delete expired files: keep index until GitHub deletion succeeds or is durably queued
  const expiredFiles = await db
    .select({
      id: files.id,
      userId: files.userId,
      storageChunks: files.storageChunks,
    })
    .from(files)
    .where(fileCond);

  let filesDeleted = 0;
  for (const f of expiredFiles) {
    try {
      await deleteFileChunksWithRetryQueue(f.storageChunks, {
        userId: f.userId,
        fileId: f.id,
      });
      await db.delete(files).where(eq(files.id, f.id));
      filesDeleted++;
    } catch (err) {
      console.error(
        `[cleanup] Deferred expired file ${f.id}:`,
        err instanceof Error ? err.name : "UnknownError"
      );
    }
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
      // Never touch GitHub object if a live file row references this exact path
      if (await isStoragePathReferencedByLiveFile(c.storagePath)) {
        await db.delete(uploadChunks).where(ownedClaimCond);
        reconciledChunks++;
        continue;
      }

      const inspected = await inspectGitHubObject(c.storagePath);
      if (inspected.status === "exists") {
        await deleteFileChunksWithRetryQueue(
          [{ path: c.storagePath, sha: inspected.sha }],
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
      if (await isStoragePathReferencedByLiveFile(c.storagePath)) {
        await db.delete(uploadChunks).where(ownedClaimCond);
        abandonedChunksDeleted++;
        continue;
      }

      if (c.storageSha !== "pending") {
        await deleteFileChunksWithRetryQueue(
          [{ path: c.storagePath, sha: c.storageSha }],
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
          status: c.storageSha === "pending" ? "pending_reconcile" : "uploading",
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

  // 3. Process pending GitHub deletion retry queue with FOR UPDATE SKIP LOCKED lease,
  // strict separation of `attempts` (errors) vs `not_found_checks` (consecutive 404s),
  // and live-reference protection!
  let pendingRetriesSucceeded = 0;
  let pendingRetriesDeferred = 0;
  let pendingDeadLetterCount = 0;

  if (!userId) {
    const [claimedRetryRows, deadLetterRows] = await Promise.all([
      neonSql`
        UPDATE pending_storage_deletions
        SET claim_token = ${claimToken},
            lease_expires_at = ${leaseUntilIso}::timestamptz,
            last_checked_at = ${nowIso}::timestamptz
        WHERE id IN (
          SELECT id FROM pending_storage_deletions
          WHERE attempts < ${MAX_DELETION_RETRY_ATTEMPTS}
            AND next_retry_at <= ${nowIso}::timestamptz
            AND (lease_expires_at IS NULL OR lease_expires_at < ${nowIso}::timestamptz)
          ORDER BY next_retry_at ASC
          LIMIT 30
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id, storage_path, storage_sha, attempts, not_found_checks
      ` as unknown as Promise<
        Array<{
          id: string;
          storage_path: string;
          storage_sha: string;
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
        `[cleanup][ALERT] ${pendingDeadLetterCount} terminal GitHub deletion tasks require manual review`
      );
    }

    for (const item of claimedRetryRows) {
      const ownedTaskCond = and(
        eq(pendingStorageDeletions.id, item.id),
        eq(pendingStorageDeletions.claimToken, claimToken)
      );

      // Defense-in-depth: never delete an object referenced by any active file record
      if (await isStoragePathReferencedByLiveFile(item.storage_path)) {
        await db.delete(pendingStorageDeletions).where(ownedTaskCond);
        pendingRetriesSucceeded++;
        continue;
      }

      if (item.storage_sha === RECONCILE_SHA_SENTINEL) {
        const inspected = await inspectGitHubObject(item.storage_path);
        if (inspected.status === "exists") {
          const delRes = await deleteChunkFromGitHub({
            path: item.storage_path,
            sha: inspected.sha,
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
                storageSha: inspected.sha,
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
          // Increment ONLY `notFoundChecks` (never conflated with error `attempts`!)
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
          // Network/API error: increment ONLY error `attempts` and reset consecutive `notFoundChecks`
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

      const res = await deleteChunkFromGitHub({
        path: item.storage_path,
        sha: item.storage_sha,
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
  }

  const [
    deletedNotes,
    deletedBookmarks,
    deletedOtps,
    deletedSessions,
    deletedRateLimits,
    deletedNonces,
  ] = await Promise.all([
    db.delete(notes).where(noteCond).returning({ id: notes.id }),
    db.delete(bookmarks).where(bookmarkCond).returning({ id: bookmarks.id }),
    db
      .delete(otpChallenges)
      .where(lt(otpChallenges.expiresAt, now))
      .returning({ id: otpChallenges.id }),
    db
      .delete(sessions)
      .where(lt(sessions.expiresAt, now))
      .returning({ id: sessions.id }),
    db
      .delete(rateLimits)
      .where(lt(rateLimits.windowEndsAt, now))
      .returning({ key: rateLimits.key }),
    db
      .delete(usedNonces)
      .where(lt(usedNonces.expiresAt, now))
      .returning({ nonce: usedNonces.nonce }),
  ]);

  return {
    notesDeleted: deletedNotes.length,
    bookmarksDeleted: deletedBookmarks.length,
    filesDeleted,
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
