import { and, eq, gt, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { uploadChunks, type StorageChunkRef } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { assertSafeStoragePath, isValidGitSha } from "@/lib/github-storage";

export const dynamic = "force-dynamic";

const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_ENCRYPTED_METADATA_LEN = 65_536;

const schema = z.object({
  fileId: z.string().uuid(),
  targetUserId: z.string().uuid().optional(),
  isPinned: z.boolean().default(false),
  encryptedPayload: z.string().min(1).max(MAX_ENCRYPTED_METADATA_LEN),
  iv: z.string().min(12).max(32),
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
    let ownerId = session!.uid;
    if (data.targetUserId && data.targetUserId !== session!.uid) {
      if (session!.role !== "admin") {
        throw new ApiError("无权操作其他用户空间", 403);
      }
      ownerId = data.targetUserId;
    }

    const now = new Date();
    if (data.expiresAt && new Date(data.expiresAt).getTime() <= now.getTime()) {
      throw new ApiError("过期时间必须晚于当前时间", 400);
    }

    const db = getDb();

    // 1. Atomically claim non-expired, confirmed 'uploading' chunks -> 'finalizing'
    // This makes concurrent cleanup (which only claims expired 'uploading' chunks) 100% mutually exclusive!
    const claimed = await db
      .update(uploadChunks)
      .set({ status: "finalizing" })
      .where(
        and(
          eq(uploadChunks.userId, ownerId),
          eq(uploadChunks.fileId, data.fileId),
          eq(uploadChunks.status, "uploading"),
          ne(uploadChunks.storageSha, "pending"),
          gt(uploadChunks.expiresAt, now)
        )
      )
      .returning();

    if (claimed.length === 0) {
      throw new ApiError("未找到有效且未过期的已上传分片，请重新上传", 400);
    }

    const revertClaim = async () => {
      await db
        .update(uploadChunks)
        .set({ status: "uploading" })
        .where(
          and(
            eq(uploadChunks.userId, ownerId),
            eq(uploadChunks.fileId, data.fileId),
            eq(uploadChunks.status, "finalizing")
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
        assertSafeStoragePath(c.storagePath, ownerId, data.fileId);
        if (!isValidGitSha(c.storageSha)) {
          throw new ApiError("分片校验摘要异常", 400);
        }
        totalActualBytes += c.chunkSize;
        verifiedChunks.push({
          path: c.storagePath,
          sha: c.storageSha,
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

    // 2. Atomically insert finalized file record AND consume 'finalizing' staging chunks in ONE transaction
    const sql = getNeonSql();
    const chunksJson = JSON.stringify(verifiedChunks);
    const expiresIso = data.expiresAt ? new Date(data.expiresAt).toISOString() : null;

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
      const txRes = await sql.transaction((tx) => [
        tx`
          INSERT INTO files (
            id, user_id, is_pinned, storage_chunks, file_size,
            encrypted_payload, iv, expires_at
          )
          VALUES (
            ${data.fileId}::uuid, ${ownerId}::uuid, ${data.isPinned},
            ${chunksJson}::jsonb, ${totalActualBytes},
            ${data.encryptedPayload}, ${data.iv}, ${expiresIso}::timestamptz
          )
          RETURNING id, is_pinned, file_size, encrypted_payload, iv, expires_at, created_at, updated_at
        `,
        tx`
          DELETE FROM upload_chunks
          WHERE user_id = ${ownerId}::uuid
            AND file_id = ${data.fileId}::uuid
            AND status = 'finalizing'
        `,
      ]);
      const insertedRows = txRes[0] as typeof createdRow[];
      createdRow = insertedRows[0];
    } catch (txErr) {
      await revertClaim();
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
