import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { files, uploadChunks } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  buildStoragePath,
  uploadChunkToGitHub,
} from "@/lib/github-storage";

export const dynamic = "force-dynamic";

const MAX_TOTAL_CHUNKS = 12;
const MAX_SINGLE_CHUNK_BYTES = Math.ceil(2.6 * 1024 * 1024); // 2.6 MB raw
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_USER_QUOTA_BYTES = 200 * 1024 * 1024; // 200 MB per user
const MAX_USER_FILE_COUNT = 500;
const UPLOAD_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const schema = z
  .object({
    fileId: z.string().uuid(),
    chunkIndex: z.number().int().min(0).max(MAX_TOTAL_CHUNKS - 1),
    totalChunks: z.number().int().min(1).max(MAX_TOTAL_CHUNKS),
    contentBase64: z.string().min(4).regex(BASE64_REGEX, "分片编码无效"),
    targetUserId: z.string().uuid().optional(),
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
    let ownerId = session!.uid;
    if (data.targetUserId && data.targetUserId !== session!.uid) {
      if (session!.role !== "admin") {
        throw new ApiError("无权上传至其他用户空间", 403);
      }
      ownerId = data.targetUserId;
    }

    // Verify ACTUAL decoded byte length (never trust client-reported size)
    const decodedBuf = Buffer.from(data.contentBase64, "base64");
    const actualSize = decodedBuf.byteLength;
    if (actualSize <= 0 || actualSize > MAX_SINGLE_CHUNK_BYTES) {
      throw new ApiError("单个分片大小超出限制（上限 2.6 MB）", 413);
    }

    const db = getDb();
    const now = new Date();

    // Prevent overwriting an already finalized file ID
    const existingFile = await db
      .select({ id: files.id })
      .from(files)
      .where(eq(files.id, data.fileId))
      .limit(1);
    if (existingFile.length > 0) {
      throw new ApiError("该文件 ID 已存在，请重新发起上传", 409);
    }

    // Check existing staging chunks for this file + enforce per-user quota
    const [existingStaged, activeFileUsage, pendingUsage] = await Promise.all([
      db
        .select({
          chunkIndex: uploadChunks.chunkIndex,
          totalChunks: uploadChunks.totalChunks,
          chunkSize: uploadChunks.chunkSize,
        })
        .from(uploadChunks)
        .where(
          and(
            eq(uploadChunks.userId, ownerId),
            eq(uploadChunks.fileId, data.fileId)
          )
        ),
      db
        .select({
          cnt: sql<number>`count(*)::int`,
          totalSize: sql<number>`coalesce(sum(${files.fileSize}), 0)::bigint`,
        })
        .from(files)
        .where(
          and(
            eq(files.userId, ownerId),
            or(isNull(files.expiresAt), gt(files.expiresAt, now))
          )
        ),
      db
        .select({
          totalSize: sql<number>`coalesce(sum(${uploadChunks.chunkSize}), 0)::bigint`,
        })
        .from(uploadChunks)
        .where(
          and(
            eq(uploadChunks.userId, ownerId),
            gt(uploadChunks.expiresAt, now)
          )
        ),
    ]);

    if ((activeFileUsage[0]?.cnt || 0) >= MAX_USER_FILE_COUNT) {
      throw new ApiError("已达到单用户最大文件数量上限（500 个）", 403);
    }

    if (
      existingStaged.some((c) => c.totalChunks !== data.totalChunks)
    ) {
      throw new ApiError("分片总数与已上传分片不一致", 400);
    }

    if (existingStaged.some((c) => c.chunkIndex === data.chunkIndex)) {
      throw new ApiError("该分片已上传，禁止重复覆盖", 409);
    }

    const stagedFileBytes = existingStaged.reduce(
      (sum, c) => sum + c.chunkSize,
      0
    );
    if (stagedFileBytes + actualSize > MAX_SINGLE_FILE_BYTES) {
      throw new ApiError("单文件总大小超出 25 MB 上限", 413);
    }

    const totalUsedBytes =
      Number(activeFileUsage[0]?.totalSize || 0) +
      Number(pendingUsage[0]?.totalSize || 0);
    if (totalUsedBytes + actualSize > MAX_USER_QUOTA_BYTES) {
      throw new ApiError("已超出个人存储空间配额（200 MB）", 413);
    }

    const storagePath = buildStoragePath(
      ownerId,
      data.fileId,
      data.chunkIndex,
      data.totalChunks
    );

    const uploaded = await uploadChunkToGitHub({
      path: storagePath,
      contentBase64: decodedBuf.toString("base64"),
      commitMessage: `chore(xhome): upload encrypted archive ${data.fileId} [${data.chunkIndex + 1}/${data.totalChunks}]`,
    });

    await db.insert(uploadChunks).values({
      fileId: data.fileId,
      userId: ownerId,
      chunkIndex: data.chunkIndex,
      totalChunks: data.totalChunks,
      storagePath: uploaded.path,
      storageSha: uploaded.sha,
      chunkSize: actualSize,
      expiresAt: new Date(Date.now() + UPLOAD_SESSION_TTL_MS),
    });

    return {
      chunkIndex: data.chunkIndex,
      size: actualSize,
    };
  }
);
