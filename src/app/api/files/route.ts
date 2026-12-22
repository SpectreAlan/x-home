import crypto from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { files } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getUserStorageQuotaMb } from "@/lib/bootstrap";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import { deleteOwnedFileWithOutbox } from "@/lib/file-deletion";
import { drainClaimedOutboxTasks } from "@/lib/r2-storage";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_ENCRYPTED_METADATA_LEN = 65_536;
const V2_IV_REGEX = /^v2:[A-Za-z0-9+/]{16}$/;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
  }),
  z.object({
    action: z.literal("update"),
    id: z.string().uuid(),
    isPinned: z.boolean().optional(),
    encryptedPayload: z.string().min(1).max(MAX_ENCRYPTED_METADATA_LEN).optional(),
    iv: z.string().regex(V2_IV_REGEX, "加密向量必须使用 v2 AAD 认证格式").optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  z.object({
    action: z.literal("delete"),
    id: z.string().uuid(),
  }),
]).refine(
  (v) =>
    v.action !== "update" ||
    (v.encryptedPayload === undefined) === (v.iv === undefined),
  { message: "更新密文内容时必须同时提供对应的加密向量" }
);

export const POST = withEncryptedApi(
  { requireAuth: true },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const data = parsed.data;
    const ownerId = normalizeUuid(session!.uid);
    const db = getDb();

    if (data.action === "list") {
      after(() => {
        cleanupExpiredRecords(ownerId).catch((e) =>
          console.error("[files cleanup]", e instanceof Error ? e.name : e)
        );
      });

      const [rows, usageRows, userQuotaMb] = await Promise.all([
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
        items: rows.map((r) => ({
          id: r.id,
          isPinned: r.isPinned,
          fileSize: r.fileSize,
          chunkCount: r.storageChunks.length,
          encryptedPayload: r.encryptedPayload,
          iv: r.iv,
          expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        })),
        quota: {
          usedBytes,
          maxQuotaBytes: isAdmin ? null : userQuotaMb * 1024 * 1024,
          maxQuotaMb: isAdmin ? null : userQuotaMb,
          fileCount: totalFileCount,
          maxFileCount: isAdmin ? null : 500,
        },
      };
    }

    if (data.action === "update") {
      const fileId = normalizeUuid(data.id);
      const now = new Date();
      if (data.expiresAt && new Date(data.expiresAt).getTime() <= now.getTime()) {
        throw new ApiError("过期时间必须晚于当前时间", 400);
      }

      const patch: Partial<typeof files.$inferInsert> = {
        updatedAt: now,
      };
      if (data.isPinned !== undefined) patch.isPinned = data.isPinned;
      if (data.encryptedPayload !== undefined)
        patch.encryptedPayload = data.encryptedPayload;
      if (data.iv !== undefined) patch.iv = data.iv;
      if (data.expiresAt !== undefined) {
        patch.expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;
      }

      // Strictly use DB `now()` & `deleting_at IS NULL` & active non-deleting user so renewal can NEVER race
      // with expiration cleanup or account deletion!
      const [updated] = await db
        .update(files)
        .set(patch)
        .where(
          and(
            eq(files.id, fileId),
            eq(files.userId, ownerId),
            isNull(files.deletingAt),
            or(isNull(files.expiresAt), sql`${files.expiresAt} > now()`),
            sql`EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL)`
          )
        )
        .returning();

      if (!updated) {
        throw new ApiError("文件记录不存在、已过期或正在删除中", 404);
      }

      return {
        item: {
          id: updated.id,
          isPinned: updated.isPinned,
          fileSize: updated.fileSize,
          chunkCount: updated.storageChunks.length,
          encryptedPayload: updated.encryptedPayload,
          iv: updated.iv,
          expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        },
      };
    }

    // action === "delete": Transactional Outbox — lock row with FOR UPDATE, DELETE ONCE with RETURNING,
    // and insert all R2 chunks into `pending_storage_deletions` in ONE PostgreSQL statement,
    // then best-effort purge claimed outbox tasks!
    const fileId = normalizeUuid(data.id);
    const claimToken = crypto.randomUUID();
    const neonSql = getNeonSql();

    const { deletedId, tasks } = await deleteOwnedFileWithOutbox(neonSql, {
      fileId,
      ownerId,
      claimToken,
    });

    if (!deletedId) {
      throw new ApiError("文件不存在或已被删除", 404);
    }

    await drainClaimedOutboxTasks(tasks, claimToken, { timeBudgetMs: 6_000 });

    return { deletedId };
  }
);
