import { z } from "zod";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  buildStoragePath,
  uploadChunkToGitHub,
} from "@/lib/github-storage";

export const dynamic = "force-dynamic";

const schema = z.object({
  fileId: z.string().uuid(),
  chunkIndex: z.number().int().min(0).max(50),
  totalChunks: z.number().int().min(1).max(50),
  contentBase64: z.string().min(1),
  chunkSize: z.number().int().positive(),
  targetUserId: z.string().uuid().optional(),
});

export const POST = withEncryptedApi(
  { requireAuth: true },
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

    const storagePath = buildStoragePath(
      ownerId,
      data.fileId,
      data.chunkIndex,
      data.totalChunks
    );

    const uploaded = await uploadChunkToGitHub({
      path: storagePath,
      contentBase64: data.contentBase64,
      commitMessage: `chore(xhome): upload encrypted archive ${data.fileId} [${data.chunkIndex + 1}/${data.totalChunks}]`,
    });

    return {
      chunk: {
        path: uploaded.path,
        sha: uploaded.sha,
        size: data.chunkSize,
        index: data.chunkIndex,
      },
    };
  }
);
