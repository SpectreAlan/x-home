import { and, eq, lt, lte } from "drizzle-orm";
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
  pendingRetriesRemaining: number;
  otpsDeleted: number;
  sessionsDeleted: number;
  rateLimitsDeleted: number;
  noncesDeleted: number;
}

/**
 * Physically purge expired records, abandoned upload chunks, retry failed GitHub deletions,
 * and clean expired sessions, OTPs, rate limits, and nonces.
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
  const uploadChunkCond = userId
    ? and(eq(uploadChunks.userId, userId), lt(uploadChunks.expiresAt, now))
    : lt(uploadChunks.expiresAt, now);

  // 1. Delete expired files (validating path ownership & queueing failed GitHub deletes)
  const expiredFiles = await db
    .select({
      id: files.id,
      userId: files.userId,
      storageChunks: files.storageChunks,
    })
    .from(files)
    .where(fileCond);

  for (const f of expiredFiles) {
    await deleteFileChunksWithRetryQueue(f.storageChunks, {
      userId: f.userId,
      fileId: f.id,
    });
  }

  // 2. Delete abandoned upload staging chunks
  const expiredUploadChunks = await db
    .select()
    .from(uploadChunks)
    .where(uploadChunkCond);

  for (const c of expiredUploadChunks) {
    await deleteFileChunksWithRetryQueue(
      [{ path: c.storagePath, sha: c.storageSha }],
      { userId: c.userId, fileId: c.fileId }
    );
  }

  // 3. Process pending storage deletion retry queue (global cleanup only)
  let pendingRetriesSucceeded = 0;
  let pendingRetriesRemaining = 0;

  if (!userId) {
    const dueRetries = await db
      .select()
      .from(pendingStorageDeletions)
      .where(lte(pendingStorageDeletions.nextRetryAt, now))
      .limit(30);

    for (const item of dueRetries) {
      if (item.attempts >= MAX_DELETION_RETRY_ATTEMPTS) {
        pendingRetriesRemaining++;
        continue;
      }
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
        pendingRetriesRemaining++;
      }
    }
  }

  const [
    deletedNotes,
    deletedBookmarks,
    deletedFiles,
    deletedUploadChunks,
    deletedOtps,
    deletedSessions,
    deletedRateLimits,
    deletedNonces,
  ] = await Promise.all([
    db.delete(notes).where(noteCond).returning({ id: notes.id }),
    db.delete(bookmarks).where(bookmarkCond).returning({ id: bookmarks.id }),
    db.delete(files).where(fileCond).returning({ id: files.id }),
    db
      .delete(uploadChunks)
      .where(uploadChunkCond)
      .returning({ id: uploadChunks.id }),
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
    filesDeleted: deletedFiles.length,
    abandonedChunksDeleted: deletedUploadChunks.length,
    pendingRetriesSucceeded,
    pendingRetriesRemaining,
    otpsDeleted: deletedOtps.length,
    sessionsDeleted: deletedSessions.length,
    rateLimitsDeleted: deletedRateLimits.length,
    noncesDeleted: deletedNonces.length,
  };
}
