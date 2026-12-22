import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { reminders, users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { cleanupExpiredRecords } from "@/lib/cleanup";
import {
  decryptWithServerKey,
  encryptWithServerKey,
} from "@/lib/crypto/server-crypto";
import { parseStoredPushChannels, sendReminderAlert } from "@/lib/push";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_REMINDER_CIPHERTEXT_LEN = 32 * 1024; // 32 KB
const MAX_REMINDERS_PER_USER = 500;
const V2_IV_REGEX = /^v2:[A-Za-z0-9+/]{16}$/;

const pushMetaSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    advanceLabel: z.string().trim().max(40).nullable().optional(),
    repeatLabel: z.string().trim().max(60).nullable().optional(),
    eventTimeText: z.string().trim().max(40).nullable().optional(),
  })
  .optional();

const schema = z
  .discriminatedUnion("action", [
    z.object({
      action: z.literal("list"),
      backgroundPoll: z.boolean().optional(),
    }),
    z.object({
      action: z.literal("create"),
      id: z.string().uuid().optional(),
      isPinned: z.boolean().default(false),
      nextTriggerAt: z.string().datetime(),
      advanceTriggerAt: z.string().datetime().nullable().optional(),
      encryptedPayload: z.string().min(1).max(MAX_REMINDER_CIPHERTEXT_LEN),
      iv: z.string().regex(V2_IV_REGEX, "加密向量必须使用 v2 AAD 认证格式"),
      pushMeta: pushMetaSchema,
      expiresAt: z.string().datetime().nullable().optional(),
    }),
    z.object({
      action: z.literal("update"),
      id: z.string().uuid(),
      isPinned: z.boolean().optional(),
      isCompleted: z.boolean().optional(),
      nextTriggerAt: z.string().datetime().optional(),
      advanceTriggerAt: z.string().datetime().nullable().optional(),
      resetNotifications: z.boolean().optional(),
      encryptedPayload: z
        .string()
        .min(1)
        .max(MAX_REMINDER_CIPHERTEXT_LEN)
        .optional(),
      iv: z
        .string()
        .regex(V2_IV_REGEX, "加密向量必须使用 v2 AAD 认证格式")
        .optional(),
      pushMeta: pushMetaSchema,
      expiresAt: z.string().datetime().nullable().optional(),
    }),
    z.object({
      action: z.literal("complete"),
      id: z.string().uuid(),
      /** When null/omitted -> close single reminder; when ISO string -> advance repeating reminder to next cycle */
      nextTriggerAt: z.string().datetime().nullable().optional(),
      advanceTriggerAt: z.string().datetime().nullable().optional(),
      encryptedPayload: z
        .string()
        .min(1)
        .max(MAX_REMINDER_CIPHERTEXT_LEN)
        .optional(),
      iv: z
        .string()
        .regex(V2_IV_REGEX, "加密向量必须使用 v2 AAD 认证格式")
        .optional(),
      pushMeta: pushMetaSchema,
    }),
    z.object({
      action: z.literal("trigger-push"),
      id: z.string().uuid(),
      phase: z.enum(["advance", "due"]),
      title: z.string().trim().min(1).max(120).optional(),
      advanceLabel: z.string().trim().max(40).nullable().optional(),
      repeatLabel: z.string().trim().max(60).nullable().optional(),
      eventTimeText: z.string().trim().max(40).nullable().optional(),
    }),
    z.object({
      action: z.literal("delete"),
      id: z.string().uuid(),
    }),
  ])
  .refine(
    (v) =>
      (v.action !== "update" && v.action !== "complete") ||
      (v.encryptedPayload === undefined) === (v.iv === undefined),
    { message: "更新密文内容时必须同时提供对应的加密向量" }
  );

function serializeReminder(r: {
  id: string;
  isPinned: boolean;
  isCompleted: boolean;
  nextTriggerAt: Date | string;
  advanceTriggerAt: Date | string | null;
  advanceNotifiedAt: Date | string | null;
  dueNotifiedAt: Date | string | null;
  completedAt: Date | string | null;
  encryptedPayload: string;
  iv: string;
  expiresAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}) {
  const toIso = (d: Date | string | null) =>
    d ? new Date(d).toISOString() : null;
  return {
    id: r.id,
    isPinned: r.isPinned,
    isCompleted: r.isCompleted,
    nextTriggerAt: new Date(r.nextTriggerAt).toISOString(),
    advanceTriggerAt: toIso(r.advanceTriggerAt),
    advanceNotifiedAt: toIso(r.advanceNotifiedAt),
    dueNotifiedAt: toIso(r.dueNotifiedAt),
    completedAt: toIso(r.completedAt),
    encryptedPayload: r.encryptedPayload,
    iv: r.iv,
    expiresAt: toIso(r.expiresAt),
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
  };
}

export const POST = withEncryptedApi(
  {
    requireAuth: true,
    shouldTouchSession: (body) =>
      !(
        body &&
        typeof body === "object" &&
        (body as { action?: unknown }).action === "list" &&
        (body as { backgroundPoll?: unknown }).backgroundPoll === true
      ),
  },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const data = parsed.data;
    const db = getDb();

    if (data.action === "trigger-push") {
      const ownerId = normalizeUuid(session!.uid);
      const reminderId = normalizeUuid(data.id);
      const neonSql = getNeonSql();

      // Atomic CAS claim so multiple browser tabs + Cron NEVER send duplicate PushDeer alerts
      const claimed =
        data.phase === "advance"
          ? ((await neonSql`
              UPDATE reminders
              SET advance_notified_at = now()
              WHERE id = ${reminderId}::uuid
                AND user_id = ${ownerId}::uuid
                AND is_completed = false
                AND advance_trigger_at IS NOT NULL
                AND advance_trigger_at <= now() + interval '15 seconds'
                AND advance_notified_at IS NULL
                AND (expires_at IS NULL OR expires_at > now())
              RETURNING id, push_title_enc, next_trigger_at
            `) as Array<{
              id: string;
              push_title_enc: string | null;
              next_trigger_at: string | Date;
            }>)
          : ((await neonSql`
              UPDATE reminders
              SET due_notified_at = now()
              WHERE id = ${reminderId}::uuid
                AND user_id = ${ownerId}::uuid
                AND is_completed = false
                AND next_trigger_at <= now() + interval '15 seconds'
                AND due_notified_at IS NULL
                AND (expires_at IS NULL OR expires_at > now())
              RETURNING id, push_title_enc, next_trigger_at
            `) as Array<{
              id: string;
              push_title_enc: string | null;
              next_trigger_at: string | Date;
            }>);

      if (claimed.length === 0) {
        return { sent: false, alreadyNotified: true };
      }

      const [owner] = await db
        .select({
          pushdeerKeyEnc: users.pushdeerKeyEnc,
          reminderPushEnabled: users.reminderPushEnabled,
          reminderPushMode: users.reminderPushMode,
          reminderPushChannelIds: users.reminderPushChannelIds,
          isActive: users.isActive,
          deletingAt: users.deletingAt,
        })
        .from(users)
        .where(eq(users.id, ownerId))
        .limit(1);

      if (!owner || !owner.isActive || owner.deletingAt) {
        return { sent: false, alreadyNotified: false };
      }

      if (!owner.reminderPushEnabled) {
        return { sent: false, alreadyNotified: false, pushDisabled: true };
      }

      let fallbackMeta: {
        title?: string;
        advanceLabel?: string | null;
        repeatLabel?: string | null;
        eventTimeText?: string | null;
      } = {};
      if (claimed[0].push_title_enc) {
        try {
          fallbackMeta = JSON.parse(
            decryptWithServerKey(claimed[0].push_title_enc)
          );
        } catch {
          fallbackMeta = {};
        }
      }

      try {
        const channels = parseStoredPushChannels(
          decryptWithServerKey(owner.pushdeerKeyEnc)
        );
        const res = await sendReminderAlert(channels, {
          title: data.title || fallbackMeta.title || "待办提醒",
          phase: data.phase,
          advanceLabel: data.advanceLabel ?? fallbackMeta.advanceLabel,
          repeatLabel: data.repeatLabel ?? fallbackMeta.repeatLabel,
          eventTimeText: data.eventTimeText ?? fallbackMeta.eventTimeText ?? undefined,
          mode: owner.reminderPushMode === "selected" ? "selected" : "all",
          selectedChannelIds: Array.isArray(owner.reminderPushChannelIds)
            ? owner.reminderPushChannelIds
            : [],
        });

        if (!res.ok) {
          // Roll back claim on transient push failure so next retry/Cron can deliver
          if (data.phase === "advance") {
            await neonSql`UPDATE reminders SET advance_notified_at = NULL WHERE id = ${reminderId}::uuid AND user_id = ${ownerId}::uuid`;
          } else {
            await neonSql`UPDATE reminders SET due_notified_at = NULL WHERE id = ${reminderId}::uuid AND user_id = ${ownerId}::uuid`;
          }
          return { sent: false, error: res.error || "提醒推送失败" };
        }

        return { sent: true, alreadyNotified: false };
      } catch {
        if (data.phase === "advance") {
          await neonSql`UPDATE reminders SET advance_notified_at = NULL WHERE id = ${reminderId}::uuid AND user_id = ${ownerId}::uuid`.catch(
            () => {}
          );
        } else {
          await neonSql`UPDATE reminders SET due_notified_at = NULL WHERE id = ${reminderId}::uuid AND user_id = ${ownerId}::uuid`.catch(
            () => {}
          );
        }
        return { sent: false, error: "提醒推送异常" };
      }
    }

    const ownerId = normalizeUuid(session!.uid);

    if (data.action === "list") {
      after(() => {
        cleanupExpiredRecords(ownerId).catch((e) =>
          console.error("[reminders cleanup]", e instanceof Error ? e.name : e)
        );
      });

      const rows = await db
        .select()
        .from(reminders)
        .where(
          and(
            eq(reminders.userId, ownerId),
            or(isNull(reminders.expiresAt), sql`${reminders.expiresAt} > now()`)
          )
        )
        .orderBy(
          asc(reminders.isCompleted),
          desc(reminders.isPinned),
          asc(reminders.nextTriggerAt)
        );

      return { items: rows.map((r) => serializeReminder(r)) };
    }

    if (data.action === "create") {
      const now = new Date();
      if (
        data.expiresAt &&
        new Date(data.expiresAt).getTime() <= now.getTime()
      ) {
        throw new ApiError("过期时间必须晚于当前时间", 400);
      }

      const nextTriggerIso = new Date(data.nextTriggerAt).toISOString();
      const advanceTriggerIso = data.advanceTriggerAt
        ? new Date(data.advanceTriggerAt).toISOString()
        : null;
      const expiresIso = data.expiresAt
        ? new Date(data.expiresAt).toISOString()
        : null;
      const pushTitleEnc = data.pushMeta
        ? encryptWithServerKey(JSON.stringify(data.pushMeta))
        : null;

      const clientId = data.id ? normalizeUuid(data.id) : null;
      const neonSql = getNeonSql();
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${ownerId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`reminders-quota:${ownerId}`}))`,
        tx`
          SELECT
            u.is_active,
            u.deleting_at,
            (
              SELECT count(*)::int FROM reminders
              WHERE user_id = ${ownerId}::uuid AND (expires_at IS NULL OR expires_at > now())
            ) AS active_count
          FROM users u
          WHERE u.id = ${ownerId}::uuid
          LIMIT 1
        `,
        tx`
          INSERT INTO reminders (
            id, user_id, is_pinned, is_completed,
            next_trigger_at, advance_trigger_at,
            encrypted_payload, iv, push_title_enc, expires_at
          )
          SELECT
            COALESCE(${clientId}::uuid, gen_random_uuid()),
            ${ownerId}::uuid,
            ${data.isPinned}::boolean,
            false,
            ${nextTriggerIso}::timestamptz,
            ${advanceTriggerIso}::timestamptz,
            ${data.encryptedPayload}::text,
            ${data.iv}::text,
            ${pushTitleEnc}::text,
            ${expiresIso}::timestamptz
          WHERE EXISTS (
              SELECT 1 FROM users
              WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL
            )
            AND (
              ${clientId}::uuid IS NULL
              OR NOT EXISTS (SELECT 1 FROM reminders WHERE id = ${clientId}::uuid)
            )
            AND (
              SELECT count(*) FROM reminders
              WHERE user_id = ${ownerId}::uuid AND (expires_at IS NULL OR expires_at > now())
            ) < ${MAX_REMINDERS_PER_USER}::int
          RETURNING
            id, is_pinned, is_completed,
            next_trigger_at, advance_trigger_at,
            advance_notified_at, due_notified_at, completed_at,
            encrypted_payload, iv, expires_at, created_at, updated_at
        `,
      ]);

      const targetUserState = (
        txRes[2] as Array<{
          is_active: boolean;
          deleting_at: string | Date | null;
          active_count: number;
        }>
      )[0];
      const inserted = txRes[3] as Array<{
        id: string;
        is_pinned: boolean;
        is_completed: boolean;
        next_trigger_at: string | Date;
        advance_trigger_at: string | Date | null;
        advance_notified_at: string | Date | null;
        due_notified_at: string | Date | null;
        completed_at: string | Date | null;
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
          throw new ApiError("目标账号已停用或正在删除中，无法创建提醒事项", 403);
        }
        if ((targetUserState.active_count ?? 0) >= MAX_REMINDERS_PER_USER) {
          throw new ApiError(
            `已达到单用户提醒事项数量上限（${MAX_REMINDERS_PER_USER} 条）`,
            403
          );
        }
        throw new ApiError("提醒事项创建冲突，请刷新后重试", 409);
      }

      const c = inserted[0];
      return {
        item: serializeReminder({
          id: c.id,
          isPinned: c.is_pinned,
          isCompleted: c.is_completed,
          nextTriggerAt: c.next_trigger_at,
          advanceTriggerAt: c.advance_trigger_at,
          advanceNotifiedAt: c.advance_notified_at,
          dueNotifiedAt: c.due_notified_at,
          completedAt: c.completed_at,
          encryptedPayload: c.encrypted_payload,
          iv: c.iv,
          expiresAt: c.expires_at,
          createdAt: c.created_at,
          updatedAt: c.updated_at,
        }),
      };
    }

    if (data.action === "update") {
      const now = new Date();
      if (
        data.expiresAt &&
        new Date(data.expiresAt).getTime() <= now.getTime()
      ) {
        throw new ApiError("过期时间必须晚于当前时间", 400);
      }

      const patch: Partial<typeof reminders.$inferInsert> = {
        updatedAt: now,
      };
      if (data.isPinned !== undefined) patch.isPinned = data.isPinned;
      if (data.isCompleted !== undefined) {
        patch.isCompleted = data.isCompleted;
        patch.completedAt = data.isCompleted ? now : null;
      }
      if (data.nextTriggerAt !== undefined) {
        patch.nextTriggerAt = new Date(data.nextTriggerAt);
      }
      if (data.advanceTriggerAt !== undefined) {
        patch.advanceTriggerAt = data.advanceTriggerAt
          ? new Date(data.advanceTriggerAt)
          : null;
      }
      if (
        data.resetNotifications ||
        data.nextTriggerAt !== undefined ||
        data.advanceTriggerAt !== undefined
      ) {
        patch.advanceNotifiedAt = null;
        patch.dueNotifiedAt = null;
      }
      if (data.encryptedPayload !== undefined) {
        patch.encryptedPayload = data.encryptedPayload;
      }
      if (data.iv !== undefined) patch.iv = data.iv;
      if (data.pushMeta !== undefined) {
        patch.pushTitleEnc = encryptWithServerKey(
          JSON.stringify(data.pushMeta)
        );
      }
      if (data.expiresAt !== undefined) {
        patch.expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;
      }

      const [updated] = await db
        .update(reminders)
        .set(patch)
        .where(
          and(
            eq(reminders.id, normalizeUuid(data.id)),
            eq(reminders.userId, ownerId),
            or(isNull(reminders.expiresAt), sql`${reminders.expiresAt} > now()`),
            sql`EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL)`
          )
        )
        .returning();

      if (!updated) {
        throw new ApiError("提醒事项不存在或已过期", 404);
      }

      return { item: serializeReminder(updated) };
    }

    if (data.action === "complete") {
      const now = new Date();
      const patch: Partial<typeof reminders.$inferInsert> = {
        updatedAt: now,
      };

      if (data.nextTriggerAt) {
        // Repeating reminder -> advance cleanly to next cycle & clear notification locks
        patch.isCompleted = false;
        patch.completedAt = now;
        patch.nextTriggerAt = new Date(data.nextTriggerAt);
        patch.advanceTriggerAt = data.advanceTriggerAt
          ? new Date(data.advanceTriggerAt)
          : null;
        patch.advanceNotifiedAt = null;
        patch.dueNotifiedAt = null;
      } else {
        // Non-repeating reminder -> close & mark completed
        patch.isCompleted = true;
        patch.completedAt = now;
      }

      if (data.encryptedPayload !== undefined) {
        patch.encryptedPayload = data.encryptedPayload;
      }
      if (data.iv !== undefined) {
        patch.iv = data.iv;
      }
      if (data.pushMeta !== undefined) {
        patch.pushTitleEnc = encryptWithServerKey(
          JSON.stringify(data.pushMeta)
        );
      }

      const [updated] = await db
        .update(reminders)
        .set(patch)
        .where(
          and(
            eq(reminders.id, normalizeUuid(data.id)),
            eq(reminders.userId, ownerId),
            or(isNull(reminders.expiresAt), sql`${reminders.expiresAt} > now()`),
            sql`EXISTS (SELECT 1 FROM users WHERE id = ${ownerId}::uuid AND is_active = true AND deleting_at IS NULL)`
          )
        )
        .returning();

      if (!updated) {
        throw new ApiError("提醒事项不存在或已过期", 404);
      }

      return {
        item: serializeReminder(updated),
        advancedToNextCycle: Boolean(data.nextTriggerAt),
      };
    }

    const [deleted] = await db
      .delete(reminders)
      .where(
        and(
          eq(reminders.id, normalizeUuid(data.id)),
          eq(reminders.userId, ownerId)
        )
      )
      .returning({ id: reminders.id });

    if (!deleted) {
      throw new ApiError("提醒事项不存在或已被删除", 404);
    }

    return { deletedId: deleted.id };
  }
);
