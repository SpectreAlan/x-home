import { z } from "zod";
import { getDb } from "@/db";
import { files } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";

export const dynamic = "force-dynamic";

const chunkSchema = z.object({
  path: z.string().min(1),
  sha: z.string().min(1),
  size: z.number().int().positive(),
  index: z.number().int().min(0),
});

const schema = z.object({
  fileId: z.string().uuid(),
  targetUserId: z.string().uuid().optional(),
  isPinned: z.boolean().default(false),
  fileSize: z.number().int().positive(),
  storageChunks: z.array(chunkSchema).min(1),
  encryptedPayload: z.string().min(1),
  iv: z.string().min(1),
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

    const db = getDb();
    const sortedChunks = [...data.storageChunks].sort(
      (a, b) => a.index - b.index
    );

    const [created] = await db
      .insert(files)
      .values({
        id: data.fileId,
        userId: ownerId,
        isPinned: data.isPinned,
        storageChunks: sortedChunks,
        fileSize: data.fileSize,
        encryptedPayload: data.encryptedPayload,
        iv: data.iv,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      })
      .returning();

    return {
      item: {
        id: created.id,
        isPinned: created.isPinned,
        fileSize: created.fileSize,
        chunkCount: created.storageChunks.length,
        storageChunks: created.storageChunks,
        encryptedPayload: created.encryptedPayload,
        iv: created.iv,
        expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      },
    };
  }
);
