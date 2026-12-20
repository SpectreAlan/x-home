import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { notes } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import { normalizeUuid } from "@/lib/uuid";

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
          console.error("[notes cleanup]", e instanceof Error ? e.name : e)
        );
      });

      const rows = await db
        .select()
        .from(notes)
        .where(
          and(
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), sql`${notes.expiresAt} > now()`)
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

      const expiresIso = data.expiresAt
        ? new Date(data.expiresAt).toISOString()
        : null;
      const neonSql = getNeonSql();
      // Strict global lock order: `user-sec` -> `notes-quota` so concurrent account deletion serializes cleanly
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${ownerId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`notes-quota:${ownerId}`}))`,
        tx`SELECT is_active, deleting_at FROM users WHERE id = ${ownerId}::uuid LIMIT 1`,
        tx`
          INSERT INTO notes (user_id, is_pinned, encrypted_payload, iv, expires_at)
          SELECT ${ownerId}::uuid, ${data.isPinned}, ${data.encryptedPayload}, ${data.iv}, ${expiresIso}::timestamptz
          WHERE EXISTS (
              SELECT 1 FROM users
              WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL
            )
            AND (
              SELECT count(*) FROM notes
              WHERE user_id = ${ownerId}::uuid AND (expires_at IS NULL OR expires_at > now())
            ) < ${MAX_NOTES_PER_USER}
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
          throw new ApiError("目标账号已停用或正在删除中，无法创建便签", 403);
        }
        throw new ApiError(
          `已达到单用户便签数量上限（${MAX_NOTES_PER_USER} 条）`,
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
            eq(notes.id, normalizeUuid(data.id)),
            eq(notes.userId, ownerId),
            or(isNull(notes.expiresAt), sql`${notes.expiresAt} > now()`),
            sql`EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL)`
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
      .where(and(eq(notes.id, normalizeUuid(data.id)), eq(notes.userId, ownerId)))
      .returning({ id: notes.id });

    if (!deleted) {
      throw new ApiError("便签不存在或已被删除", 404);
    }

    return { deletedId: deleted.id };
  }
);
