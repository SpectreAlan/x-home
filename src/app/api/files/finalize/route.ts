import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { files, uploadChunks, type StorageChunkRef } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { assertSafeStoragePath, isValidGitSha } from "@/lib/github-storage";

export const dynamic = "force-dynamic";

const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_ENCRYPTED_METADATA_LEN = 65_536;

// Client NEVER controls storage paths or GitHub SHAs — server reads exclusively from `upload_chunks`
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

    if (data.expiresAt && new Date(data.expiresAt).getTime() <= Date.now()) {
      throw new ApiError("过期时间必须晚于当前时间", 400);
    }

    const db = getDb();

    // Load server-recorded chunks strictly owned by (ownerId, fileId)
    const staged = await db
      .select()
      .from(uploadChunks)
      .where(
        and(
          eq(uploadChunks.userId, ownerId),
          eq(uploadChunks.fileId, data.fileId)
        )
      )
      .orderBy(asc(uploadChunks.chunkIndex));

    if (staged.length === 0) {
      throw new ApiError("未找到已上传的分片记录，请重新上传", 400);
    }

    const expectedTotal = staged[0].totalChunks;
    if (staged.length !== expectedTotal) {
      throw new ApiError(
        `分片不完整（已上传 ${staged.length}/${expectedTotal}）`,
        400
      );
    }

    let totalActualBytes = 0;
    const verifiedChunks: StorageChunkRef[] = [];

    for (let i = 0; i < staged.length; i++) {
      const c = staged[i];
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

    const [created] = await db
      .insert(files)
      .values({
        id: data.fileId,
        userId: ownerId,
        isPinned: data.isPinned,
        storageChunks: verifiedChunks,
        fileSize: totalActualBytes,
        encryptedPayload: data.encryptedPayload,
        iv: data.iv,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      })
      .returning();

    // Consume staging rows
    await db
      .delete(uploadChunks)
      .where(
        and(
          eq(uploadChunks.userId, ownerId),
          eq(uploadChunks.fileId, data.fileId)
        )
      );

    return {
      item: {
        id: created.id,
        isPinned: created.isPinned,
        fileSize: created.fileSize,
        chunkCount: created.storageChunks.length,
        encryptedPayload: created.encryptedPayload,
        iv: created.iv,
        expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      },
    };
  }
);
