import crypto from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { uploadChunks, type StorageChunkRef } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getUserStorageQuotaMb } from "@/lib/bootstrap";
import { assertSafeStoragePath, isValidStorageEtag } from "@/lib/r2-storage";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_USER_FILE_COUNT = 500;
const MAX_ENCRYPTED_METADATA_LEN = 65_536;
const FINALIZE_LEASE_MS = 2 * 60_000;
const V2_IV_REGEX = /^v2:[A-Za-z0-9+/]{16}$/;

const schema = z.object({
  fileId: z.string().uuid(),
  noteId: z.string().uuid().optional(),
  isPinned: z.boolean().default(false),
  encryptedPayload: z.string().min(1).max(MAX_ENCRYPTED_METADATA_LEN),
  iv: z.string().regex(V2_IV_REGEX, "加密向量必须使用 v2 AAD 认证格式"),
  expiresAt: z.string().datetime().nullable().optional(),
});

export const POST = withEncryptedApi(
  { requireAuth: true },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "文件元数据错误", 400);
    }

    const data = parsed.data;
    const fileId = normalizeUuid(data.fileId);
    const ownerId = normalizeUuid(session!.uid);

    const now = new Date();
    if (data.expiresAt && new Date(data.expiresAt).getTime() <= now.getTime()) {
      throw new ApiError("过期时间必须晚于当前时间", 400);
    }

    const db = getDb();
    const claimToken = crypto.randomUUID();
    const leaseUntil = new Date(now.getTime() + FINALIZE_LEASE_MS);

    // 1. Atomically claim non-expired confirmed 'uploading' chunks using DB now()
    const claimed = await db
      .update(uploadChunks)
      .set({
        status: "finalizing",
        claimToken,
        leaseExpiresAt: leaseUntil,
      })
      .where(
        and(
          eq(uploadChunks.userId, ownerId),
          eq(uploadChunks.fileId, fileId),
          eq(uploadChunks.status, "uploading"),
          ne(uploadChunks.storageEtag, "pending"),
          sql`${uploadChunks.expiresAt} > now()`
        )
      )
      .returning();

    if (claimed.length === 0) {
      throw new ApiError("未找到有效且未过期的已上传分片，请重新上传", 400);
    }

    const revertClaim = async () => {
      await db
        .update(uploadChunks)
        .set({
          status: "uploading",
          claimToken: null,
          leaseExpiresAt: null,
        })
        .where(
          and(
            eq(uploadChunks.userId, ownerId),
            eq(uploadChunks.fileId, fileId),
            eq(uploadChunks.status, "finalizing"),
            eq(uploadChunks.claimToken, claimToken)
          )
        )
        .catch(() => {});
    };

    const sorted = [...claimed].sort((a, b) => a.chunkIndex - b.chunkIndex);
    const expectedTotal = sorted[0].totalChunks;

    if (sorted.length !== expectedTotal) {
      await revertClaim();
      throw new ApiError(
        `分片不完整或部分分片已过期（已确认 ${sorted.length}/${expectedTotal}）`,
        400
      );
    }

    let totalActualBytes = 0;
    const verifiedChunks: StorageChunkRef[] = [];

    try {
      for (let i = 0; i < sorted.length; i++) {
        const c = sorted[i];
        if (c.chunkIndex !== i || c.totalChunks !== expectedTotal) {
          throw new ApiError("分片索引不连续或不一致", 400);
        }
        assertSafeStoragePath(c.storagePath, ownerId, fileId);
        if (!isValidStorageEtag(c.storageEtag)) {
          throw new ApiError("分片校验摘要异常", 400);
        }
        totalActualBytes += c.chunkSize;
        verifiedChunks.push({
          path: c.storagePath,
          etag: c.storageEtag,
          size: c.chunkSize,
          index: c.chunkIndex,
        });
      }

      if (totalActualBytes <= 0 || totalActualBytes > MAX_SINGLE_FILE_BYTES) {
        throw new ApiError("文件总大小超出 25 MB 限制", 413);
      }
    } catch (validationErr) {
      await revertClaim();
      throw validationErr;
    }

    // 2. Atomically re-check user status + noteId ownership + live byte/count quota, insert `files`, and consume claimed chunks
    const neonSql = getNeonSql();
    const userQuotaMb = await getUserStorageQuotaMb();
    const userQuotaBytes = userQuotaMb * 1024 * 1024;
    const chunksJson = JSON.stringify(verifiedChunks);
    const noteId = data.noteId ? normalizeUuid(data.noteId) : null;
    const expiresIso = data.expiresAt
      ? new Date(data.expiresAt).toISOString()
      : null;

    let createdRow: {
      id: string;
      is_pinned: boolean;
      file_size: string | number;
      encrypted_payload: string;
      iv: string;
      expires_at: string | Date | null;
      created_at: string | Date;
      updated_at: string | Date;
    };

    try {
      // Strict global lock order: `user-sec` -> `upload-quota` -> `file-lifecycle`
      // Re-verifies target user is active & not deleting, noteId belongs to ownerId, and live quota is respected!
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${ownerId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`upload-quota:${ownerId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`file-lifecycle:${fileId}`}))`,
        tx`
          WITH locked_chunks AS (
            SELECT id FROM upload_chunks
            WHERE user_id = ${ownerId}::uuid
              AND file_id = ${fileId}::uuid
              AND status = 'finalizing'
              AND claim_token = ${claimToken}
              AND lease_expires_at > now()
            FOR UPDATE
          ),
          inserted_file AS (
            INSERT INTO files (
              id, user_id, note_id, is_pinned, storage_chunks, file_size,
              encrypted_payload, iv, expires_at
            )
            SELECT
              ${fileId}::uuid, ${ownerId}::uuid, ${noteId}::uuid, ${data.isPinned}::boolean,
              ${chunksJson}::jsonb, ${totalActualBytes}::bigint,
              ${data.encryptedPayload}::text, ${data.iv}::text, ${expiresIso}::timestamptz
            WHERE EXISTS (
                SELECT 1 FROM users
                WHERE id = ${ownerId}::uuid
                  AND is_active = true
                  AND deleting_at IS NULL
              )
              AND (
                ${noteId}::uuid IS NULL
                OR EXISTS (
                  SELECT 1 FROM notes
                  WHERE id = ${noteId}::uuid
                    AND user_id = ${ownerId}::uuid
                    AND (expires_at IS NULL OR expires_at > now())
                )
              )
              AND (${expiresIso}::timestamptz IS NULL OR ${expiresIso}::timestamptz > now())
              AND (SELECT count(*) FROM locked_chunks) = ${expectedTotal}::int
              AND (
                EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND role = 'admin')
                OR (
                  (
                    SELECT count(*) FROM files
                    WHERE user_id = ${ownerId}::uuid
                      AND deleting_at IS NULL
                      AND (expires_at IS NULL OR expires_at > now())
                  ) < ${MAX_USER_FILE_COUNT}::int
                  AND (
                    (
                      SELECT coalesce(sum(file_size), 0)::bigint FROM files
                      WHERE user_id = ${ownerId}::uuid
                        AND deleting_at IS NULL
                        AND (expires_at IS NULL OR expires_at > now())
                    ) + ${totalActualBytes}::bigint
                  ) <= ${userQuotaBytes}::bigint
                )
              )
            RETURNING id, is_pinned, file_size, encrypted_payload, iv, expires_at, created_at, updated_at
          ),
          deleted_chunks AS (
            DELETE FROM upload_chunks
            WHERE id IN (SELECT id FROM locked_chunks)
              AND EXISTS (SELECT 1 FROM inserted_file)
          )
          SELECT id, is_pinned, file_size, encrypted_payload, iv, expires_at, created_at, updated_at
          FROM inserted_file
        `,
      ]);
      const insertedRows = txRes[3] as typeof createdRow[];
      if (insertedRows.length === 0) {
        await revertClaim();
        throw new ApiError(
          `上传租约已过期、关联便签无效、账号不可写或已超出存储配额（${userQuotaMb} MB），请重新提交`,
          409
        );
      }
      createdRow = insertedRows[0];
    } catch (txErr) {
      if (!(txErr instanceof ApiError)) {
        await revertClaim();
      }
      throw txErr;
    }

    return {
      item: {
        id: createdRow.id,
        isPinned: createdRow.is_pinned,
        fileSize: Number(createdRow.file_size),
        chunkCount: verifiedChunks.length,
        encryptedPayload: createdRow.encrypted_payload,
        iv: createdRow.iv,
        expiresAt: createdRow.expires_at
          ? new Date(createdRow.expires_at).toISOString()
          : null,
        createdAt: new Date(createdRow.created_at).toISOString(),
        updatedAt: new Date(createdRow.updated_at).toISOString(),
      },
    };
  }
);
