import { and, asc, eq, gte, lt, lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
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
  deleteChunkFromGitHub,
  deleteFileChunksWithRetryQueue,
} from "./github-storage";

const MAX_DELETION_RETRY_ATTEMPTS = 10;

export interface CleanupStats {
  notesDeleted: number;
  bookmarksDeleted: number;
  filesDeleted: number;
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
 * Physically purge expired records, atomically claim abandoned upload chunks
 * (excluding finalizing uploads), retry non-terminal pending GitHub deletions
 * without starvation, and clean expired sessions, OTPs, rate limits, and nonces.
 */
export async function cleanupExpiredRecords(
  userId?: string
): Promise<CleanupStats> {
  const db = getDb();
  const now = new Date();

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

  // 1. Delete expired files one by one: only remove DB row once GitHub deletion succeeds or is durably queued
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
      // Keep file index intact so next cleanup cycle retries
      console.error(
        `[cleanup] Deferred expired file ${f.id} deletion:`,
        err instanceof Error ? err.name : "UnknownError"
      );
    }
  }

  // 2. Atomically claim expired 'uploading' chunks (excludes 'finalizing' chunks to eliminate race!)
  const claimedAbandonedChunks = await db
    .update(uploadChunks)
    .set({ status: "cleaning" })
    .where(abandonedChunkCond)
    .returning();

  let abandonedChunksDeleted = 0;
  for (const c of claimedAbandonedChunks) {
    try {
      if (c.storageSha !== "pending") {
        await deleteFileChunksWithRetryQueue(
          [{ path: c.storagePath, sha: c.storageSha }],
          { userId: c.userId, fileId: c.fileId }
        );
      }
      await db.delete(uploadChunks).where(eq(uploadChunks.id, c.id));
      abandonedChunksDeleted++;
    } catch (err) {
      // Revert back to 'uploading' so next cleanup retries
      await db
        .update(uploadChunks)
        .set({ status: "uploading" })
        .where(eq(uploadChunks.id, c.id))
        .catch(() => {});
      console.error(
        `[cleanup] Deferred abandoned chunk ${c.id}:`,
        err instanceof Error ? err.name : "UnknownError"
      );
    }
  }

  // 3. Process active retry queue ONLY (exclude terminal dead-letter rows in SQL so they never starve live retries!)
  let pendingRetriesSucceeded = 0;
  let pendingRetriesDeferred = 0;
  let pendingDeadLetterCount = 0;

  if (!userId) {
    const [dueRetries, deadLetterRows] = await Promise.all([
      db
        .select()
        .from(pendingStorageDeletions)
        .where(
          and(
            lt(pendingStorageDeletions.attempts, MAX_DELETION_RETRY_ATTEMPTS),
            lte(pendingStorageDeletions.nextRetryAt, now)
          )
        )
        .orderBy(asc(pendingStorageDeletions.nextRetryAt))
        .limit(30),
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

    for (const item of dueRetries) {
      const res = await deleteChunkFromGitHub({
        path: item.storagePath,
        sha: item.storageSha,
      });
      if (res.ok) {
        await db
          .delete(pendingStorageDeletions)
          .where(eq(pendingStorageDeletions.id, item.id));
        pendingRetriesSucceeded++;
      } else {
        const nextAttempts = item.attempts + 1;
        const backoffMinutes = Math.min(24 * 60, 5 * Math.pow(2, nextAttempts));
        await db
          .update(pendingStorageDeletions)
          .set({
            attempts: nextAttempts,
            lastError: (res.error || "Retry failed").slice(0, 300),
            nextRetryAt: new Date(Date.now() + backoffMinutes * 60_000),
          })
          .where(eq(pendingStorageDeletions.id, item.id));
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
