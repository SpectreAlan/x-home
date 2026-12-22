import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { files, uploadChunks } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getUserStorageQuotaMb } from "@/lib/bootstrap";
import {
  R2UploadError,
  buildStoragePath,
  uploadChunkToR2,
} from "@/lib/r2-storage";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_TOTAL_CHUNKS = 12;
const MAX_SINGLE_CHUNK_BYTES = Math.ceil(2.6 * 1024 * 1024); // 2.6 MB raw
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_USER_FILE_COUNT = 500;
const UPLOAD_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const schema = z
  .object({
    fileId: z.string().uuid(),
    chunkIndex: z.number().int().min(0).max(MAX_TOTAL_CHUNKS - 1),
    totalChunks: z.number().int().min(1).max(MAX_TOTAL_CHUNKS),
    contentBase64: z.string().min(4).regex(BASE64_REGEX, "分片编码无效"),
  })
  .refine((v) => v.chunkIndex < v.totalChunks, {
    message: "分片索引超出总分片数范围",
  });

export const POST = withEncryptedApi(
  { requireAuth: true, maxBodyBytes: Math.ceil(4.2 * 1024 * 1024) },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "分片参数错误", 400);
    }

    const data = parsed.data;
    const fileId = normalizeUuid(data.fileId);
    const ownerId = normalizeUuid(session!.uid);

    const decodedBuf = Buffer.from(data.contentBase64, "base64");
    const actualSize = decodedBuf.byteLength;
    if (actualSize <= 0 || actualSize > MAX_SINGLE_CHUNK_BYTES) {
      throw new ApiError("单个分片大小超出限制（上限 2.6 MB）", 413);
    }

    // Server-generated unique 128-bit hex object nonce guarantees paths are NEVER reused across uploads
    const objectNonce = crypto.randomBytes(16).toString("hex");
    const storagePath = buildStoragePath(
      ownerId,
      fileId,
      data.chunkIndex,
      data.totalChunks,
      objectNonce
    );
    const expiresAt = new Date(Date.now() + UPLOAD_SESSION_TTL_MS).toISOString();

    // 动态读取管理员配置的普通用户全局存储配额（默认 100 MB）；管理员账号配额无限制
    const userQuotaMb = await getUserStorageQuotaMb();
    const userQuotaBytes = userQuotaMb * 1024 * 1024;

    // Step 1: Atomic reservation holding strict global lock order (`user-sec` -> `upload-quota`),
    // verifying target user is STILL active & NOT deleting, and counting BOTH active files AND staged file_ids
    const neonSql = getNeonSql();
    const txResults = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${ownerId}`}))`,
      tx`SELECT pg_advisory_xact_lock(hashtext(${`upload-quota:${ownerId}`}))`,
      tx`SELECT role, is_active, deleting_at FROM users WHERE id = ${ownerId}::uuid LIMIT 1`,
      tx`SELECT id FROM files WHERE id = ${fileId}::uuid LIMIT 1`,
      tx`
        SELECT
          count(*)::int AS file_cnt,
          coalesce(sum(file_size), 0)::bigint AS active_bytes
        FROM files
        WHERE user_id = ${ownerId}::uuid
          AND deleting_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())
      `,
      tx`
        SELECT
          count(DISTINCT CASE WHEN file_id != ${fileId}::uuid THEN file_id END)::int AS other_staged_files,
          coalesce(sum(chunk_size), 0)::bigint AS pending_bytes
        FROM upload_chunks
        WHERE user_id = ${ownerId}::uuid
          AND status IN ('uploading', 'finalizing', 'pending_reconcile')
          AND expires_at > now()
      `,
      tx`
        SELECT
          coalesce(sum(chunk_size), 0)::bigint AS same_file_bytes,
          bool_or(chunk_index = ${data.chunkIndex}::int) AS has_dup_idx,
          bool_or(total_chunks != ${data.totalChunks}::int) AS has_mismatch_total
        FROM upload_chunks
        WHERE user_id = ${ownerId}::uuid AND file_id = ${fileId}::uuid
      `,
      tx`
        INSERT INTO upload_chunks (
          file_id, user_id, chunk_index, total_chunks,
          storage_path, storage_etag, chunk_size, status, expires_at
        )
        SELECT
          ${fileId}::uuid, ${ownerId}::uuid, ${data.chunkIndex}::int, ${data.totalChunks}::int,
          ${storagePath}::text, 'pending', ${actualSize}::int, 'uploading', ${expiresAt}::timestamptz
        WHERE EXISTS (
            SELECT 1 FROM users
            WHERE id = ${ownerId}::uuid
              AND is_active = true
              AND deleting_at IS NULL
          )
          AND NOT EXISTS (SELECT 1 FROM files WHERE id = ${fileId}::uuid)
          AND NOT EXISTS (
            SELECT 1 FROM upload_chunks
            WHERE user_id = ${ownerId}::uuid AND file_id = ${fileId}::uuid
              AND (chunk_index = ${data.chunkIndex}::int OR total_chunks != ${data.totalChunks}::int)
          )
          AND (
            (SELECT coalesce(sum(chunk_size), 0)::bigint FROM upload_chunks WHERE user_id = ${ownerId}::uuid AND file_id = ${fileId}::uuid)
            + ${actualSize}::bigint
          ) <= ${MAX_SINGLE_FILE_BYTES}::bigint
          AND (
            EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND role = 'admin')
            OR (
              (
                (SELECT count(*) FROM files WHERE user_id = ${ownerId}::uuid AND deleting_at IS NULL AND (expires_at IS NULL OR expires_at > now()))
                + (
                  SELECT count(DISTINCT file_id) FROM upload_chunks
                  WHERE user_id = ${ownerId}::uuid
                    AND file_id != ${fileId}::uuid
                    AND status IN ('uploading', 'finalizing', 'pending_reconcile')
                    AND expires_at > now()
                )
              ) < ${MAX_USER_FILE_COUNT}::int
              AND (
                (SELECT coalesce(sum(file_size), 0)::bigint FROM files WHERE user_id = ${ownerId}::uuid AND deleting_at IS NULL AND (expires_at IS NULL OR expires_at > now()))
                + (SELECT coalesce(sum(chunk_size), 0)::bigint FROM upload_chunks WHERE user_id = ${ownerId}::uuid AND status IN ('uploading', 'finalizing', 'pending_reconcile') AND expires_at > now())
                + ${actualSize}::bigint
              ) <= ${userQuotaBytes}::bigint
            )
          )
        RETURNING id
      `,
    ]);

    const targetUserState = (txResults[2] as Array<{
      role: string;
      is_active: boolean;
      deleting_at: string | Date | null;
    }>)[0];
    const existingFile = txResults[3] as Array<{ id: string }>;
    const fileStats = (txResults[4] as Array<{ file_cnt: number; active_bytes: string }>)[0];
    const pendingStats = (txResults[5] as Array<{
      other_staged_files: number;
      pending_bytes: string;
    }>)[0];
    const sameFileStats = (txResults[6] as Array<{
      same_file_bytes: string;
      has_dup_idx: boolean | null;
      has_mismatch_total: boolean | null;
    }>)[0];
    const inserted = txResults[7] as Array<{ id: string }>;

    if (inserted.length === 0) {
      if (
        !targetUserState ||
        !targetUserState.is_active ||
        targetUserState.deleting_at !== null
      ) {
        throw new ApiError("目标账号已停用或正在删除中，无法上传文件", 403);
      }
      if (existingFile.length > 0) {
        throw new ApiError("该文件 ID 已存在，请重新发起上传", 409);
      }
      if (sameFileStats?.has_dup_idx) {
        throw new ApiError("该分片已上传，禁止重复覆盖", 409);
      }
      if (sameFileStats?.has_mismatch_total) {
        throw new ApiError("分片总数与已上传分片不一致", 400);
      }
      if (
        Number(sameFileStats?.same_file_bytes || 0) + actualSize >
        MAX_SINGLE_FILE_BYTES
      ) {
        throw new ApiError("单文件总大小超出 25 MB 上限", 413);
      }
      if (targetUserState.role !== "admin") {
        if (
          (fileStats?.file_cnt || 0) + (pendingStats?.other_staged_files || 0) >=
          MAX_USER_FILE_COUNT
        ) {
          throw new ApiError("已达到单用户最大文件数量上限（500 个）", 403);
        }
        const used =
          Number(fileStats?.active_bytes || 0) +
          Number(pendingStats?.pending_bytes || 0);
        if (used + actualSize > userQuotaBytes) {
          throw new ApiError(`已超出个人存储空间配额（${userQuotaMb} MB）`, 413);
        }
      }
      throw new ApiError("上传配额预留失败，请重试", 409);
    }

    const reservedChunkId = inserted[0].id;
    const db = getDb();

    // Step 2: Upload raw binary chunk to Cloudflare R2; on uncertain network/5xx error transition to 'pending_reconcile' with 2m cooldown
    let uploaded: { path: string; etag: string };
    try {
      uploaded = await uploadChunkToR2({
        path: storagePath,
        contentBytes: new Uint8Array(
          decodedBuf.buffer,
          decodedBuf.byteOffset,
          decodedBuf.byteLength
        ),
      });
    } catch (r2Err) {
      if (r2Err instanceof R2UploadError && r2Err.definiteNotWritten) {
        await db
          .delete(uploadChunks)
          .where(eq(uploadChunks.id, reservedChunkId))
          .catch(() => {});
      } else {
        await db
          .update(uploadChunks)
          .set({
            status: "pending_reconcile",
            leaseExpiresAt: new Date(Date.now() + 2 * 60_000),
          })
          .where(eq(uploadChunks.id, reservedChunkId))
          .catch(() => {});
      }
      throw r2Err;
    }

    // Step 3: Commit real R2 ETag safely.
    // NEVER blindly delete the R2 object on confirmation error (DB may have committed before response drop,
    // or a concurrent finalize may have already referenced it!). Defer safely to the unified lease/reconcile protocol.
    try {
      const [confirmed] = await db
        .update(uploadChunks)
        .set({
          storagePath: uploaded.path,
          storageEtag: uploaded.etag,
        })
        .where(
          and(
            eq(uploadChunks.id, reservedChunkId),
            eq(uploadChunks.status, "uploading")
          )
        )
        .returning({ id: uploadChunks.id });

      if (!confirmed) {
        // Check if file was already finalized or chunk already confirmed
        const [alreadyFinalized, existingRow] = await Promise.all([
          db
            .select({ id: files.id })
            .from(files)
            .where(eq(files.id, fileId))
            .limit(1),
          db
            .select({
              status: uploadChunks.status,
              storageEtag: uploadChunks.storageEtag,
            })
            .from(uploadChunks)
            .where(eq(uploadChunks.id, reservedChunkId))
            .limit(1),
        ]);

        if (
          alreadyFinalized.length > 0 ||
          existingRow[0]?.storageEtag === uploaded.etag
        ) {
          return { chunkIndex: data.chunkIndex, size: actualSize };
        }

        // Reservation was lost/expired: leave for lease-protected reconciliation without deleting live objects
        throw new ApiError("上传会话已过期，请重新上传", 409);
      }
    } catch (confirmErr) {
      if (confirmErr instanceof ApiError) throw confirmErr;

      // Uncertain DB confirmation outcome: check if committed; if still pending, mark pending_reconcile (never blind-delete R2!)
      try {
        const [alreadyFinalized, row] = await Promise.all([
          db
            .select({ id: files.id })
            .from(files)
            .where(eq(files.id, fileId))
            .limit(1),
          db
            .select({
              id: uploadChunks.id,
              status: uploadChunks.status,
              storageEtag: uploadChunks.storageEtag,
            })
            .from(uploadChunks)
            .where(eq(uploadChunks.id, reservedChunkId))
            .limit(1),
        ]);

        if (
          alreadyFinalized.length > 0 ||
          row[0]?.storageEtag === uploaded.etag
        ) {
          return { chunkIndex: data.chunkIndex, size: actualSize };
        }
        if (row[0] && row[0].status === "uploading" && row[0].storageEtag === "pending") {
          await db
            .update(uploadChunks)
            .set({
              status: "pending_reconcile",
              leaseExpiresAt: new Date(Date.now() + 2 * 60_000),
            })
            .where(
              and(
                eq(uploadChunks.id, reservedChunkId),
                eq(uploadChunks.status, "uploading")
              )
            );
        }
      } catch {
        // DB unreachable: leave reservation untouched so cleanup reconciles after expiry
      }
      throw confirmErr;
    }

    return {
      chunkIndex: data.chunkIndex,
      size: actualSize,
    };
  }
);
