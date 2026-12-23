import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { bookmarks, files, notes, reminders, totpEntries } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getUserStorageQuotaMb } from "@/lib/bootstrap";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const schema = z
  .object({
    backgroundPoll: z.boolean().optional(),
  })
  .optional();

function toIso(d: Date | string | null): string | null {
  return d ? new Date(d).toISOString() : null;
}

/**
 * 5 合 1 保险库全量同步聚合接口：
 * 单次加密信封 + 单次会话鉴权 + 单次防重放写入，后端在同区域内并行查询
 * notes / bookmarks / totp_entries / reminders / files（含存储配额统计）并一次返回，
 * 显著降低高延迟网络下解锁首屏的跨国 RTT 与函数冷启动放大。
 */
export const POST = withEncryptedApi(
  {
    requireAuth: true,
    shouldTouchSession: (body) =>
      !(
        body &&
        typeof body === "object" &&
        (body as { backgroundPoll?: unknown }).backgroundPoll === true
      ),
  },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const ownerId = normalizeUuid(session!.uid);
    const db = getDb();

    after(() => {
      cleanupExpiredRecords(ownerId).catch((e) =>
        console.error("[vault sync cleanup]", e instanceof Error ? e.name : e)
      );
    });

    const [
      noteRows,
      bookmarkRows,
      totpRows,
      reminderRows,
      fileRows,
      usageRows,
      userQuotaMb,
    ] = await Promise.all([
      db
        .select()
        .from(notes)
        .where(
          and(
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), sql`${notes.expiresAt} > now()`)
          )
        )
        .orderBy(desc(notes.isPinned), desc(notes.updatedAt)),
      db
        .select()
        .from(bookmarks)
        .where(
          and(
            eq(bookmarks.userId, ownerId),
            or(isNull(bookmarks.expiresAt), sql`${bookmarks.expiresAt} > now()`)
          )
        )
        .orderBy(desc(bookmarks.isPinned), desc(bookmarks.updatedAt)),
      db
        .select()
        .from(totpEntries)
        .where(
          and(
            eq(totpEntries.userId, ownerId),
            or(
              isNull(totpEntries.expiresAt),
              sql`${totpEntries.expiresAt} > now()`
            )
          )
        )
        .orderBy(desc(totpEntries.isPinned), desc(totpEntries.updatedAt)),
      db
        .select()
        .from(reminders)
        .where(
          and(
            eq(reminders.userId, ownerId),
            or(isNull(reminders.expiresAt), sql`${reminders.expiresAt} > now()`)
          )
        )
        .orderBy(
          asc(reminders.isCompleted),
          desc(reminders.isPinned),
          asc(reminders.nextTriggerAt)
        ),
      db
        .select()
        .from(files)
        .where(
          and(
            eq(files.userId, ownerId),
            isNull(files.noteId),
            isNull(files.deletingAt),
            or(isNull(files.expiresAt), sql`${files.expiresAt} > now()`)
          )
        )
        .orderBy(desc(files.isPinned), desc(files.updatedAt)),
      db
        .select({
          cnt: sql<number>`count(*)::int`,
          totalSize: sql<number>`coalesce(sum(${files.fileSize}), 0)::bigint`,
        })
        .from(files)
        .where(
          and(
            eq(files.userId, ownerId),
            isNull(files.deletingAt),
            or(isNull(files.expiresAt), sql`${files.expiresAt} > now()`)
          )
        ),
      getUserStorageQuotaMb(),
    ]);

    const isAdmin = session!.role === "admin";
    const usedBytes = Number(usageRows[0]?.totalSize || 0);
    const totalFileCount = Number(usageRows[0]?.cnt || 0);

    return {
      notes: noteRows.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: toIso(r.expiresAt),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      bookmarks: bookmarkRows.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: toIso(r.expiresAt),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      totps: totpRows.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: toIso(r.expiresAt),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      reminders: reminderRows.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        isCompleted: r.isCompleted,
        nextTriggerAt: new Date(r.nextTriggerAt).toISOString(),
        advanceTriggerAt: toIso(r.advanceTriggerAt),
        advanceNotifiedAt: toIso(r.advanceNotifiedAt),
        dueNotifiedAt: toIso(r.dueNotifiedAt),
        completedAt: toIso(r.completedAt),
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: toIso(r.expiresAt),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      files: fileRows.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        fileSize: r.fileSize,
        chunkCount: r.storageChunks.length,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: toIso(r.expiresAt),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      filesQuota: {
        usedBytes,
        maxQuotaBytes: isAdmin ? null : userQuotaMb * 1024 * 1024,
        maxQuotaMb: isAdmin ? null : userQuotaMb,
        fileCount: totalFileCount,
        maxFileCount: isAdmin ? null : 500,
      },
    };
  }
);
