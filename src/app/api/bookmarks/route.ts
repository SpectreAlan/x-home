import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { bookmarks } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_BOOKMARK_CIPHERTEXT_LEN = 32 * 1024; // 32 KB
const MAX_BOOKMARKS_PER_USER = 2000;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
    targetUserId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal("create"),
    targetUserId: z.string().uuid().optional(),
    isPinned: z.boolean().default(false),
    encryptedPayload: z.string().min(1).max(MAX_BOOKMARK_CIPHERTEXT_LEN),
    iv: z.string().min(12).max(32),
    expiresAt: z.string().datetime().nullable().optional(),
  }),
  z.object({
    action: z.literal("update"),
    id: z.string().uuid(),
    targetUserId: z.string().uuid().optional(),
    isPinned: z.boolean().optional(),
    encryptedPayload: z
      .string()
      .min(1)
      .max(MAX_BOOKMARK_CIPHERTEXT_LEN)
      .optional(),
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
  const selfId = normalizeUuid(session.uid);
  if (targetUserId && normalizeUuid(targetUserId) !== selfId) {
    if (session.role !== "admin") {
      throw new ApiError("无权操作其他用户的数据", 403);
    }
    return normalizeUuid(targetUserId);
  }
  return selfId;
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
      after(() => {
        cleanupExpiredRecords(ownerId).catch((e) =>
          console.error("[bookmarks cleanup]", e instanceof Error ? e.name : e)
        );
      });

      const rows = await db
        .select()
        .from(bookmarks)
        .where(
          and(
            eq(bookmarks.userId, ownerId),
            or(isNull(bookmarks.expiresAt), sql`${bookmarks.expiresAt} > now()`)
          )
        )
        .orderBy(desc(bookmarks.isPinned), desc(bookmarks.updatedAt));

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

      const expiresIso = data.expiresAt
        ? new Date(data.expiresAt).toISOString()
        : null;
      const neonSql = getNeonSql();
      // Strict global lock order: `user-sec` -> `bookmarks-quota` so concurrent account deletion serializes cleanly
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${ownerId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`bookmarks-quota:${ownerId}`}))`,
        tx`SELECT is_active, deleting_at FROM users WHERE id = ${ownerId}::uuid LIMIT 1`,
        tx`
          INSERT INTO bookmarks (user_id, is_pinned, encrypted_payload, iv, expires_at)
          SELECT ${ownerId}::uuid, ${data.isPinned}, ${data.encryptedPayload}, ${data.iv}, ${expiresIso}::timestamptz
          WHERE EXISTS (
              SELECT 1 FROM users
              WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL
            )
            AND (
              SELECT count(*) FROM bookmarks
              WHERE user_id = ${ownerId}::uuid AND (expires_at IS NULL OR expires_at > now())
            ) < ${MAX_BOOKMARKS_PER_USER}
          RETURNING id, is_pinned, encrypted_payload, iv, expires_at, created_at, updated_at
        `,
      ]);

      const targetUserState = (txRes[2] as Array<{
        is_active: boolean;
        deleting_at: string | Date | null;
      }>)[0];
      const inserted = txRes[3] as Array<{
        id: string;
        is_pinned: boolean;
        encrypted_payload: string;
        iv: string;
        expires_at: string | Date | null;
        created_at: string | Date;
        updated_at: string | Date;
      }>;
      if (inserted.length === 0) {
        if (
          !targetUserState ||
          !targetUserState.is_active ||
          targetUserState.deleting_at !== null
        ) {
          throw new ApiError("目标账号已停用或正在删除中，无法创建收藏网站", 403);
        }
        throw new ApiError(
          `已达到单用户收藏网站数量上限（${MAX_BOOKMARKS_PER_USER} 条）`,
          403
        );
      }
      const created = inserted[0];

      return {
        item: {
          id: created.id,
          isPinned: created.is_pinned,
          encryptedPayload: created.encrypted_payload,
          iv: created.iv,
          expiresAt: created.expires_at
            ? new Date(created.expires_at).toISOString()
            : null,
          createdAt: new Date(created.created_at).toISOString(),
          updatedAt: new Date(created.updated_at).toISOString(),
        },
      };
    }

    if (data.action === "update") {
      const now = new Date();
      if (data.expiresAt && new Date(data.expiresAt).getTime() <= now.getTime()) {
        throw new ApiError("过期时间必须晚于当前时间", 400);
      }

      const patch: Partial<typeof bookmarks.$inferInsert> = {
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
        .update(bookmarks)
        .set(patch)
        .where(
          and(
            eq(bookmarks.id, normalizeUuid(data.id)),
            eq(bookmarks.userId, ownerId),
            or(isNull(bookmarks.expiresAt), sql`${bookmarks.expiresAt} > now()`),
            sql`EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL)`
          )
        )
        .returning();

      if (!updated) {
        throw new ApiError("收藏网站不存在或已过期", 404);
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
      .delete(bookmarks)
      .where(
        and(eq(bookmarks.id, normalizeUuid(data.id)), eq(bookmarks.userId, ownerId))
      )
      .returning({ id: bookmarks.id });

    if (!deleted) {
      throw new ApiError("收藏网站不存在或已被删除", 404);
    }

    return { deletedId: deleted.id };
  }
);
