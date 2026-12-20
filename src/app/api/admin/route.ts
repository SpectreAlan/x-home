import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { bookmarks, files, notes, systemConfig, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { CONFIG_KEY_REG_ENABLED, getSystemPublicConfig } from "@/lib/bootstrap";
import { deleteFileChunksFromGitHub } from "@/lib/github-storage";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("overview") }),
  z.object({
    action: z.literal("toggle-registration"),
    enabled: z.boolean(),
  }),
  z.object({
    action: z.literal("toggle-user-active"),
    userId: z.string().uuid(),
    isActive: z.boolean(),
  }),
  z.object({
    action: z.literal("delete-user"),
    userId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("user-vault"),
    userId: z.string().uuid(),
  }),
]);

export const POST = withEncryptedApi(
  { requireAuth: true, requireAdmin: true },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const data = parsed.data;
    const db = getDb();

    if (data.action === "overview") {
      const cfg = await getSystemPublicConfig();
      const now = new Date();

      const [allUsers, noteStats, bookmarkStats, fileStats] = await Promise.all([
        db.select().from(users).orderBy(desc(users.createdAt)),
        db
          .select({
            userId: notes.userId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(notes)
          .where(or(isNull(notes.expiresAt), gt(notes.expiresAt, now)))
          .groupBy(notes.userId),
        db
          .select({
            userId: bookmarks.userId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(bookmarks)
          .where(or(isNull(bookmarks.expiresAt), gt(bookmarks.expiresAt, now)))
          .groupBy(bookmarks.userId),
        db
          .select({
            userId: files.userId,
            cnt: sql<number>`count(*)::int`,
            totalSize: sql<number>`coalesce(sum(${files.fileSize}), 0)::bigint`,
          })
          .from(files)
          .where(or(isNull(files.expiresAt), gt(files.expiresAt, now)))
          .groupBy(files.userId),
      ]);

      const noteMap = new Map(noteStats.map((r) => [r.userId, r.cnt]));
      const bmMap = new Map(bookmarkStats.map((r) => [r.userId, r.cnt]));
      const fileMap = new Map(
        fileStats.map((r) => [
          r.userId,
          { cnt: r.cnt, size: Number(r.totalSize) },
        ])
      );

      return {
        registrationEnabled: cfg.registrationEnabled,
        users: allUsers.map((u) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          isActive: u.isActive,
          dekWrappedAdmin: u.dekWrappedAdmin,
          noteCount: noteMap.get(u.id) || 0,
          bookmarkCount: bmMap.get(u.id) || 0,
          fileCount: fileMap.get(u.id)?.cnt || 0,
          totalFileSize: fileMap.get(u.id)?.size || 0,
          createdAt: u.createdAt.toISOString(),
          lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        })),
      };
    }

    if (data.action === "toggle-registration") {
      await db
        .insert(systemConfig)
        .values({
          key: CONFIG_KEY_REG_ENABLED,
          value: data.enabled ? "true" : "false",
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: systemConfig.key,
          set: {
            value: data.enabled ? "true" : "false",
            updatedAt: new Date(),
          },
        });
      return { registrationEnabled: data.enabled };
    }

    if (data.action === "toggle-user-active") {
      if (data.userId === session!.uid) {
        throw new ApiError("不能停用当前管理员账号", 400);
      }
      const [target] = await db
        .select()
        .from(users)
        .where(eq(users.id, data.userId))
        .limit(1);
      if (!target) throw new ApiError("目标用户不存在", 404);
      if (target.role === "admin") {
        throw new ApiError("不能停用管理员账号", 400);
      }

      await db
        .update(users)
        .set({ isActive: data.isActive })
        .where(eq(users.id, target.id));

      return { userId: target.id, isActive: data.isActive };
    }

    if (data.action === "delete-user") {
      if (data.userId === session!.uid) {
        throw new ApiError("不能删除当前管理员账号", 400);
      }
      const [target] = await db
        .select()
        .from(users)
        .where(eq(users.id, data.userId))
        .limit(1);
      if (!target) throw new ApiError("目标用户不存在", 404);
      if (target.role === "admin") {
        throw new ApiError("不能删除超级管理员账号", 400);
      }

      // 1. Delete all user's encrypted files from GitHub repository
      const userFiles = await db
        .select({ storageChunks: files.storageChunks })
        .from(files)
        .where(eq(files.userId, target.id));

      for (const f of userFiles) {
        await deleteFileChunksFromGitHub(f.storageChunks);
      }

      // 2. Delete user row -> Postgres ON DELETE CASCADE purges notes, bookmarks, files, otp_challenges
      await db.delete(users).where(eq(users.id, target.id));

      return { deletedUserId: target.id, purgedFiles: userFiles.length };
    }

    // action === "user-vault"
    const [targetUser] = await db
      .select()
      .from(users)
      .where(eq(users.id, data.userId))
      .limit(1);

    if (!targetUser) {
      throw new ApiError("目标用户不存在", 404);
    }

    const now = new Date();
    const [userNotes, userBookmarks, userFiles] = await Promise.all([
      db
        .select()
        .from(notes)
        .where(
          and(
            eq(notes.userId, targetUser.id),
            or(isNull(notes.expiresAt), gt(notes.expiresAt, now))
          )
        )
        .orderBy(desc(notes.isPinned), desc(notes.updatedAt)),
      db
        .select()
        .from(bookmarks)
        .where(
          and(
            eq(bookmarks.userId, targetUser.id),
            or(isNull(bookmarks.expiresAt), gt(bookmarks.expiresAt, now))
          )
        )
        .orderBy(desc(bookmarks.isPinned), desc(bookmarks.updatedAt)),
      db
        .select()
        .from(files)
        .where(
          and(
            eq(files.userId, targetUser.id),
            or(isNull(files.expiresAt), gt(files.expiresAt, now))
          )
        )
        .orderBy(desc(files.isPinned), desc(files.updatedAt)),
    ]);

    return {
      user: {
        id: targetUser.id,
        username: targetUser.username,
        role: targetUser.role,
        isActive: targetUser.isActive,
        dekWrappedAdmin: targetUser.dekWrappedAdmin,
      },
      notes: userNotes.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      bookmarks: userBookmarks.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      files: userFiles.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        fileSize: r.fileSize,
        chunkCount: r.storageChunks.length,
        storageChunks: r.storageChunks,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
    };
  }
);
