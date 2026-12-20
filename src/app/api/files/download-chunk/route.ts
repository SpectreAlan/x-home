import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { files } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { bytesToBase64 } from "@/lib/crypto/encoding";
import {
  assertSafeStoragePath,
  downloadChunkFromGitHub,
} from "@/lib/github-storage";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const schema = z.object({
  fileId: z.string().uuid(),
  chunkIndex: z.number().int().min(0).max(50),
  targetUserId: z.string().uuid().optional(),
});

export const POST = withEncryptedApi(
  { requireAuth: true },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("下载参数错误", 400);
    }

    const data = parsed.data;
    const fileId = normalizeUuid(data.fileId);
    let ownerId = normalizeUuid(session!.uid);
    if (data.targetUserId && normalizeUuid(data.targetUserId) !== ownerId) {
      if (session!.role !== "admin") {
        throw new ApiError("无权下载其他用户的文件", 403);
      }
      ownerId = normalizeUuid(data.targetUserId);
    }

    const db = getDb();
    const [fileRow] = await db
      .select()
      .from(files)
      .where(
        and(
          eq(files.id, fileId),
          eq(files.userId, ownerId),
          isNull(files.deletingAt)
        )
      )
      .limit(1);

    if (!fileRow) {
      throw new ApiError("文件不存在或已被删除", 404);
    }

    if (fileRow.expiresAt && fileRow.expiresAt.getTime() <= Date.now()) {
      throw new ApiError("该文件已过时效并失效", 410);
    }

    const chunk = fileRow.storageChunks.find(
      (c) => c.index === data.chunkIndex
    );
    if (!chunk) {
      throw new ApiError("文件分片不存在", 404);
    }

    // Re-verify canonical storage path ownership before hitting GitHub
    try {
      assertSafeStoragePath(chunk.path, ownerId, fileRow.id);
    } catch {
      throw new ApiError("文件路径归属校验失败，已拒绝下载", 403);
    }

    const rawBytes = await downloadChunkFromGitHub(chunk.path, {
      userId: ownerId,
      fileId: fileRow.id,
    });
    return {
      chunkIndex: data.chunkIndex,
      totalChunks: fileRow.storageChunks.length,
      contentBase64: bytesToBase64(rawBytes),
    };
  }
);
