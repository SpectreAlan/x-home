import crypto from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { files } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import {
  drainClaimedOutboxTasks,
  type ClaimedOutboxTask,
} from "@/lib/github-storage";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_ENCRYPTED_METADATA_LEN = 65_536;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
    targetUserId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal("update"),
    id: z.string().uuid(),
    targetUserId: z.string().uuid().optional(),
    isPinned: z.boolean().optional(),
    encryptedPayload: z.string().min(1).max(MAX_ENCRYPTED_METADATA_LEN).optional(),
    iv: z.string().min(12).max(32).optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  z.object({
    action: z.literal("delete"),
    id: z.string().uuid(),
    targetUserId: z.string().uuid().optional(),
  }),
]);

function resolveOwnerId(
  session: { uid: string; role: "admin" | "user" },
  targetUserId?: string
): string {
  const selfId = normalizeUuid(session.uid);
  if (targetUserId && normalizeUuid(targetUserId) !== selfId) {
    if (session.role !== "admin") {
      throw new ApiError("无权操作其他用户的文件", 403);
    }
    return normalizeUuid(targetUserId);
  }
  return selfId;
}

export const POST = withEncryptedApi(
  { requireAuth: true },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const data = parsed.data;
    const ownerId = resolveOwnerId(session!, data.targetUserId);
    const db = getDb();

    if (data.action === "list") {
      after(() => {
        cleanupExpiredRecords(ownerId).catch((e) =>
          console.error("[files cleanup]", e instanceof Error ? e.name : e)
        );
      });

      const rows = await db
        .select()
        .from(files)
        .where(
          and(
            eq(files.userId, ownerId),
            isNull(files.deletingAt),
            or(isNull(files.expiresAt), sql`${files.expiresAt} > now()`)
          )
        )
        .orderBy(desc(files.isPinned), desc(files.updatedAt));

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

    // action === "delete": Transactional Outbox — atomically mark deleting_at, enqueue all GitHub chunks,
    // and remove DB index in ONE transaction, then best-effort purge claimed outbox tasks!
    const fileId = normalizeUuid(data.id);
    const claimToken = crypto.randomUUID();
    const neonSql = getNeonSql();

    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`file-lifecycle:${fileId}`}))`,
      tx`
        WITH claimed AS (
          UPDATE files
          SET deleting_at = COALESCE(deleting_at, now()),
              delete_claim_token = ${claimToken},
              delete_lease_expires_at = now() + interval '2 minutes'
          WHERE id = ${fileId}::uuid
            AND user_id = ${ownerId}::uuid
            AND deleting_at IS NULL
          RETURNING id, user_id, storage_chunks
        ),
        enqueued AS (
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_sha, attempts,
            claim_token, lease_expires_at, next_retry_at
          )
          SELECT
            c.user_id,
            elem->>'path',
            elem->>'sha',
            0,
            ${claimToken},
            now() + interval '2 minutes',
            now()
          FROM claimed c,
               jsonb_array_elements(c.storage_chunks) AS elem
          WHERE elem->>'path' IS NOT NULL
            AND elem->>'sha' IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = elem->>'path'
            )
          RETURNING id, storage_path, storage_sha
        ),
        removed AS (
          DELETE FROM files
          WHERE id IN (SELECT id FROM claimed)
          RETURNING id
        )
        SELECT
          (SELECT id FROM removed LIMIT 1) AS deleted_id,
          coalesce(
            (SELECT jsonb_agg(jsonb_build_object('id', id, 'storagePath', storage_path, 'storageSha', storage_sha)) FROM enqueued),
            '[]'::jsonb
          ) AS tasks
      `,
    ]);

    const row = (txRes[1] as Array<{
      deleted_id: string | null;
      tasks: ClaimedOutboxTask[] | string;
    }>)[0];

    if (!row?.deleted_id) {
      throw new ApiError("文件不存在或已被删除", 404);
    }

    const tasks: ClaimedOutboxTask[] =
      typeof row.tasks === "string" ? JSON.parse(row.tasks) : row.tasks || [];

    await drainClaimedOutboxTasks(tasks, claimToken, { timeBudgetMs: 6_000 });

    return { deletedId: row.deleted_id };
  }
);
