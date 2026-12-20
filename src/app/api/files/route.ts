import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { files } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import { deleteFileChunksWithRetryQueue } from "@/lib/github-storage";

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
  if (targetUserId && targetUserId !== session.uid) {
    if (session.role !== "admin") {
      throw new ApiError("无权操作其他用户的文件", 403);
    }
    return targetUserId;
  }
  return session.uid;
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
      const now = new Date();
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
            or(isNull(files.expiresAt), gt(files.expiresAt, now))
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

      // Reject reviving already-expired records
      const [updated] = await db
        .update(files)
        .set(patch)
        .where(
          and(
            eq(files.id, data.id),
            eq(files.userId, ownerId),
            or(isNull(files.expiresAt), gt(files.expiresAt, now))
          )
        )
        .returning();

      if (!updated) {
        throw new ApiError("文件记录不存在或已过期", 404);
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

    const [existing] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, data.id), eq(files.userId, ownerId)))
      .limit(1);

    if (!existing) {
      throw new ApiError("文件不存在或已被删除", 404);
    }

    await deleteFileChunksWithRetryQueue(existing.storageChunks, {
      userId: ownerId,
      fileId: existing.id,
    });
    await db
      .delete(files)
      .where(and(eq(files.id, existing.id), eq(files.userId, ownerId)));

    return { deletedId: existing.id };
  }
);
