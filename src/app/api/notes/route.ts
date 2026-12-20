import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { notes } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { cleanupExpiredRecords } from "@/lib/cleanup";

export const dynamic = "force-dynamic";

const MAX_NOTE_CIPHERTEXT_LEN = 256 * 1024; // 256 KB
const MAX_NOTES_PER_USER = 2000;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
    targetUserId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal("create"),
    targetUserId: z.string().uuid().optional(),
    isPinned: z.boolean().default(false),
    encryptedPayload: z.string().min(1).max(MAX_NOTE_CIPHERTEXT_LEN),
    iv: z.string().min(12).max(32),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  z.object({
    action: z.literal("update"),
    id: z.string().uuid(),
    targetUserId: z.string().uuid().optional(),
    isPinned: z.boolean().optional(),
    encryptedPayload: z.string().min(1).max(MAX_NOTE_CIPHERTEXT_LEN).optional(),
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
      throw new ApiError("无权操作其他用户的数据", 403);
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
          console.error("[notes cleanup]", e instanceof Error ? e.name : e)
        );
      });

      const rows = await db
        .select()
        .from(notes)
        .where(
          and(
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), gt(notes.expiresAt, now))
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

      const [countRow] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(notes)
        .where(
          and(
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), gt(notes.expiresAt, now))
          )
        );
      if ((countRow?.cnt || 0) >= MAX_NOTES_PER_USER) {
        throw new ApiError(`已达到单用户便签数量上限（${MAX_NOTES_PER_USER} 条）`, 403);
      }

      const [created] = await db
        .insert(notes)
        .values({
          userId: ownerId,
          isPinned: data.isPinned,
          encryptedPayload: data.encryptedPayload,
          iv: data.iv,
          expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
        })
        .returning();

      return {
        item: {
          id: created.id,
          isPinned: created.isPinned,
          encryptedPayload: created.encryptedPayload,
          iv: created.iv,
          expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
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
            eq(notes.id, data.id),
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), gt(notes.expiresAt, now))
          )
        )
        .returning();

      if (!updated) {
        throw new ApiError("便签不存在或已过期", 404);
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

    const [deleted] = await db
      .delete(notes)
      .where(and(eq(notes.id, data.id), eq(notes.userId, ownerId)))
      .returning({ id: notes.id });

    if (!deleted) {
      throw new ApiError("便签不存在或已被删除", 404);
    }

    return { deletedId: deleted.id };
  }
);
