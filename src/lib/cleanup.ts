import { and, eq, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { bookmarks, files, notes, otpChallenges } from "@/db/schema";
import { deleteFileChunksFromGitHub } from "./github-storage";

export interface CleanupStats {
  notesDeleted: number;
  bookmarksDeleted: number;
  filesDeleted: number;
  otpsDeleted: number;
}

/**
 * Physically purge expired records from PostgreSQL and delete expired files from GitHub.
 * Safe to invoke lazily inside Next.js `after()` or periodically from `/api/cron/cleanup`.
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

  const expiredFiles = await db
    .select({ id: files.id, storageChunks: files.storageChunks })
    .from(files)
    .where(fileCond);

  for (const f of expiredFiles) {
    await deleteFileChunksFromGitHub(f.storageChunks);
  }

  const [deletedNotes, deletedBookmarks, deletedFiles, deletedOtps] =
    await Promise.all([
      db.delete(notes).where(noteCond).returning({ id: notes.id }),
      db.delete(bookmarks).where(bookmarkCond).returning({ id: bookmarks.id }),
      db.delete(files).where(fileCond).returning({ id: files.id }),
      db
        .delete(otpChallenges)
        .where(lt(otpChallenges.expiresAt, now))
        .returning({ id: otpChallenges.id }),
    ]);

  return {
    notesDeleted: deletedNotes.length,
    bookmarksDeleted: deletedBookmarks.length,
    filesDeleted: deletedFiles.length,
    otpsDeleted: deletedOtps.length,
  };
}
