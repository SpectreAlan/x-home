import crypto from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { files, notes } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import {
  drainClaimedOutboxTasks,
  type ClaimedOutboxTask,
} from "@/lib/github-storage";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_NOTE_CIPHERTEXT_LEN = 256 * 1024; // 256 KB
const MAX_NOTES_PER_USER = 2000;
const V2_IV_REGEX = /^v2:[A-Za-z0-9+/]{16}$/;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
    targetUserId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal("create"),
    id: z.string().uuid().optional(),
    targetUserId: z.string().uuid().optional(),
    isPinned: z.boolean().default(false),
    encryptedPayload: z.string().min(1).max(MAX_NOTE_CIPHERTEXT_LEN),
    iv: z.string().regex(V2_IV_REGEX, "加密向量必须使用 v2 AAD 认证格式"),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  z.object({
    action: z.literal("update"),
    id: z.string().uuid(),
    targetUserId: z.string().uuid().optional(),
    isPinned: z.boolean().optional(),
    encryptedPayload: z.string().min(1).max(MAX_NOTE_CIPHERTEXT_LEN).optional(),
    iv: z.string().regex(V2_IV_REGEX, "加密向量必须使用 v2 AAD 认证格式").optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  z.object({
    action: z.literal("delete"),
    id: z.string().uuid(),
    targetUserId: z.string().uuid().optional(),
  }),
]).refine(
  (v) =>
    v.action !== "update" ||
    (v.encryptedPayload === undefined) === (v.iv === undefined),
  { message: "更新密文内容时必须同时提供对应的加密向量" }
);

function resolveOwnerId(
  session: { uid: string; role: "admin" | "user" },
  targetUserId?: string
): string {
  const selfId = normalizeUuid(session.uid);
  if (targetUserId && normalizeUuid(targetUserId) !== selfId) {
    if (session.role !== "admin") {
      throw new ApiError("无权操作其他用户的数据", 403);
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
          console.error("[notes cleanup]", e instanceof Error ? e.name : e)
        );
      });

      const rows = await db
        .select()
        .from(notes)
        .where(
          and(
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), sql`${notes.expiresAt} > now()`)
          )
        )
        .orderBy(desc(notes.isPinned), desc(notes.updatedAt));

      return {
        items: rows.map((r) => ({
          id: r.id,
          isPinned: r.isPinned,
          encryptedPayload: r.encryptedPayload,
          iv: r.iv,
          expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        })),
      };
    }

    if (data.action === "create") {
      const now = new Date();
      if (data.expiresAt && new Date(data.expiresAt).getTime() <= now.getTime()) {
        throw new ApiError("过期时间必须晚于当前时间", 400);
      }

      const expiresIso = data.expiresAt
        ? new Date(data.expiresAt).toISOString()
        : null;
      const clientNoteId = data.id ? normalizeUuid(data.id) : null;
      const neonSql = getNeonSql();
      // Strict global lock order: `user-sec` -> `notes-quota` so concurrent account deletion serializes cleanly
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${ownerId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`notes-quota:${ownerId}`}))`,
        tx`
          SELECT
            u.is_active,
            u.deleting_at,
            (
              SELECT count(*)::int FROM notes
              WHERE user_id = ${ownerId}::uuid AND (expires_at IS NULL OR expires_at > now())
            ) AS active_count
          FROM users u
          WHERE u.id = ${ownerId}::uuid
          LIMIT 1
        `,
        tx`
          INSERT INTO notes (id, user_id, is_pinned, encrypted_payload, iv, expires_at)
          SELECT COALESCE(${clientNoteId}::uuid, gen_random_uuid()), ${ownerId}::uuid, ${data.isPinned}::boolean, ${data.encryptedPayload}::text, ${data.iv}::text, ${expiresIso}::timestamptz
          WHERE EXISTS (
              SELECT 1 FROM users
              WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL
            )
            AND (
              ${clientNoteId}::uuid IS NULL
              OR NOT EXISTS (SELECT 1 FROM notes WHERE id = ${clientNoteId}::uuid)
            )
            AND (
              SELECT count(*) FROM notes
              WHERE user_id = ${ownerId}::uuid AND (expires_at IS NULL OR expires_at > now())
            ) < ${MAX_NOTES_PER_USER}::int
          RETURNING id, is_pinned, encrypted_payload, iv, expires_at, created_at, updated_at
        `,
      ]);

      const targetUserState = (txRes[2] as Array<{
        is_active: boolean;
        deleting_at: string | Date | null;
        active_count: number;
      }>)[0];
      const inserted = txRes[3] as Array<{
        id: string;
        is_pinned: boolean;
        encrypted_payload: string;
        iv: string;
        expires_at: string | Date | null;
        created_at: string | Date;
        updated_at: string | Date;
      }>;
      if (inserted.length === 0) {
        if (
          !targetUserState ||
          !targetUserState.is_active ||
          targetUserState.deleting_at !== null
        ) {
          throw new ApiError("目标账号已停用或正在删除中，无法创建便签", 403);
        }
        if ((targetUserState.active_count ?? 0) >= MAX_NOTES_PER_USER) {
          throw new ApiError(
            `已达到单用户便签数量上限（${MAX_NOTES_PER_USER} 条）`,
            403
          );
        }
        throw new ApiError("便签创建冲突，请刷新后重试", 409);
      }
      const created = inserted[0];

      return {
        item: {
          id: created.id,
          isPinned: created.is_pinned,
          encryptedPayload: created.encrypted_payload,
          iv: created.iv,
          expiresAt: created.expires_at
            ? new Date(created.expires_at).toISOString()
            : null,
          createdAt: new Date(created.created_at).toISOString(),
          updatedAt: new Date(created.updated_at).toISOString(),
        },
      };
    }

    if (data.action === "update") {
      const now = new Date();
      if (data.expiresAt && new Date(data.expiresAt).getTime() <= now.getTime()) {
        throw new ApiError("过期时间必须晚于当前时间", 400);
      }

      const patch: Partial<typeof notes.$inferInsert> = {
        updatedAt: now,
      };
      if (data.isPinned !== undefined) patch.isPinned = data.isPinned;
      if (data.encryptedPayload !== undefined)
        patch.encryptedPayload = data.encryptedPayload;
      if (data.iv !== undefined) patch.iv = data.iv;
      if (data.expiresAt !== undefined) {
        patch.expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;
      }

      const [updated] = await db
        .update(notes)
        .set(patch)
        .where(
          and(
            eq(notes.id, normalizeUuid(data.id)),
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), sql`${notes.expiresAt} > now()`),
            sql`EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL)`
          )
        )
        .returning();

      if (!updated) {
        throw new ApiError("便签不存在或已过期", 404);
      }

      // Keep attached files' TTL synchronized with the parent note's expiration
      if (data.expiresAt !== undefined) {
        await db
          .update(files)
          .set({
            expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
            updatedAt: now,
          })
          .where(
            and(
              eq(files.userId, ownerId),
              eq(files.noteId, normalizeUuid(data.id)),
              isNull(files.deletingAt)
            )
          );
      }

      return {
        item: {
          id: updated.id,
          isPinned: updated.isPinned,
          encryptedPayload: updated.encryptedPayload,
          iv: updated.iv,
          expiresAt: updated.expiresAt ? updated.expiresAt.toISOString() : null,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        },
      };
    }

    // action === "delete": atomically delete the note, delete any attached files,
    // and enqueue all attached GitHub chunks into `pending_storage_deletions` in ONE transaction!
    const noteId = normalizeUuid(data.id);
    const claimToken = crypto.randomUUID();
    const neonSql = getNeonSql();

    const delTxRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${ownerId}`}))`,
      tx`
        WITH deleted_note AS (
          DELETE FROM notes
          WHERE id = ${noteId}::uuid AND user_id = ${ownerId}::uuid
          RETURNING id
        ),
        deleted_attachments AS (
          DELETE FROM files
          WHERE note_id = ${noteId}::uuid
            AND user_id = ${ownerId}::uuid
            AND EXISTS (SELECT 1 FROM deleted_note)
          RETURNING id, storage_chunks
        ),
        enqueued AS (
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_sha, attempts,
            claim_token, lease_expires_at, next_retry_at
          )
          SELECT
            ${ownerId}::uuid,
            elem->>'path',
            elem->>'sha',
            0,
            ${claimToken}::text,
            now() + interval '2 minutes',
            now()
          FROM deleted_attachments f,
               jsonb_array_elements(f.storage_chunks) AS elem
          WHERE elem->>'path' IS NOT NULL
            AND elem->>'sha' IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = elem->>'path'
            )
          RETURNING id, storage_path, storage_sha
        )
        SELECT
          (SELECT id FROM deleted_note LIMIT 1) AS deleted_id,
          COALESCE(
            (SELECT jsonb_agg(jsonb_build_object('id', id, 'storagePath', storage_path, 'storageSha', storage_sha)) FROM enqueued),
            '[]'::jsonb
          ) AS tasks
      `,
    ]);

    const delSummary = (
      delTxRes[1] as Array<{
        deleted_id: string | null;
        tasks: ClaimedOutboxTask[];
      }>
    )[0];

    if (!delSummary?.deleted_id) {
      throw new ApiError("便签不存在或已被删除", 404);
    }

    if (Array.isArray(delSummary.tasks) && delSummary.tasks.length > 0) {
      await drainClaimedOutboxTasks(delSummary.tasks, claimToken, {
        timeBudgetMs: 6_000,
      });
    }

    return { deletedId: delSummary.deleted_id };
  }
);
