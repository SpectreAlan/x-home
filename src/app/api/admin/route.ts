import crypto from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import {
  bookmarks,
  files,
  notes,
  reminders,
  systemConfig,
  totpEntries,
  users,
} from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { CONFIG_KEY_REG_ENABLED, getSystemPublicConfig } from "@/lib/bootstrap";
import {
  RECONCILE_SHA_SENTINEL,
  drainClaimedOutboxTasks,
  type ClaimedOutboxTask,
} from "@/lib/github-storage";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("overview") }),
  z.object({
    action: z.literal("toggle-registration"),
    enabled: z.boolean(),
  }),
  z.object({
    action: z.literal("toggle-user-active"),
    userId: z.string().uuid(),
    isActive: z.boolean(),
  }),
  z.object({
    action: z.literal("delete-user"),
    userId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("user-vault"),
    userId: z.string().uuid(),
  }),
]);

export const POST = withEncryptedApi(
  { requireAuth: true, requireAdmin: true },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const data = parsed.data;
    const db = getDb();

    if (data.action === "overview") {
      const cfg = await getSystemPublicConfig();

      const [
        allUsers,
        noteStats,
        bookmarkStats,
        totpStats,
        reminderStats,
        fileStats,
      ] = await Promise.all([
        db.select().from(users).orderBy(desc(users.createdAt)),
        db
          .select({
            userId: notes.userId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(notes)
          .where(or(isNull(notes.expiresAt), sql`${notes.expiresAt} > now()`))
          .groupBy(notes.userId),
        db
          .select({
            userId: bookmarks.userId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(bookmarks)
          .where(
            or(
              isNull(bookmarks.expiresAt),
              sql`${bookmarks.expiresAt} > now()`
            )
          )
          .groupBy(bookmarks.userId),
        db
          .select({
            userId: totpEntries.userId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(totpEntries)
          .where(
            or(
              isNull(totpEntries.expiresAt),
              sql`${totpEntries.expiresAt} > now()`
            )
          )
          .groupBy(totpEntries.userId),
        db
          .select({
            userId: reminders.userId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(reminders)
          .where(
            or(
              isNull(reminders.expiresAt),
              sql`${reminders.expiresAt} > now()`
            )
          )
          .groupBy(reminders.userId),
        db
          .select({
            userId: files.userId,
            cnt: sql<number>`count(*)::int`,
            totalSize: sql<number>`coalesce(sum(${files.fileSize}), 0)::bigint`,
          })
          .from(files)
          .where(
            and(
              isNull(files.deletingAt),
              or(isNull(files.expiresAt), sql`${files.expiresAt} > now()`)
            )
          )
          .groupBy(files.userId),
      ]);

      const noteMap = new Map(noteStats.map((r) => [r.userId, r.cnt]));
      const bmMap = new Map(bookmarkStats.map((r) => [r.userId, r.cnt]));
      const totpMap = new Map(totpStats.map((r) => [r.userId, r.cnt]));
      const reminderMap = new Map(reminderStats.map((r) => [r.userId, r.cnt]));
      const fileMap = new Map(
        fileStats.map((r) => [
          r.userId,
          { cnt: r.cnt, size: Number(r.totalSize) },
        ])
      );

      return {
        registrationEnabled: cfg.registrationEnabled,
        users: allUsers.map((u) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          isActive: u.isActive,
          isDeleting: Boolean(u.deletingAt),
          dekWrappedAdmin: u.dekWrappedAdmin,
          noteCount: noteMap.get(u.id) || 0,
          bookmarkCount: bmMap.get(u.id) || 0,
          totpCount: totpMap.get(u.id) || 0,
          reminderCount: reminderMap.get(u.id) || 0,
          fileCount: fileMap.get(u.id)?.cnt || 0,
          totalFileSize: fileMap.get(u.id)?.size || 0,
          createdAt: u.createdAt.toISOString(),
          lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        })),
      };
    }

    if (data.action === "toggle-registration") {
      await db
        .insert(systemConfig)
        .values({
          key: CONFIG_KEY_REG_ENABLED,
          value: data.enabled ? "true" : "false",
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: systemConfig.key,
          set: {
            value: data.enabled ? "true" : "false",
            updatedAt: new Date(),
          },
        });
      return { registrationEnabled: data.enabled };
    }

    if (data.action === "toggle-user-active") {
      const targetId = normalizeUuid(data.userId);
      if (targetId === normalizeUuid(session!.uid)) {
        throw new ApiError("不能停用当前管理员账号", 400);
      }
      const [target] = await db
        .select()
        .from(users)
        .where(eq(users.id, targetId))
        .limit(1);
      if (!target) throw new ApiError("目标用户不存在", 404);
      if (target.role === "admin") {
        throw new ApiError("不能停用管理员账号", 400);
      }

      const neonSql = getNeonSql();
      if (!data.isActive) {
        // Atomically disable account, bump credential_version, revoke all sessions, and purge pending OTPs
        await neonSql.transaction((tx) => [
          tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${targetId}`}))`,
          tx`
            UPDATE users
            SET is_active = false,
                credential_version = credential_version + 1
            WHERE id = ${targetId}::uuid AND role != 'admin'
          `,
          tx`
            UPDATE sessions
            SET revoked_at = now()
            WHERE user_id = ${targetId}::uuid AND revoked_at IS NULL
          `,
          tx`DELETE FROM otp_challenges WHERE user_id = ${targetId}::uuid`,
        ]);
      } else {
        // NEVER allow re-enabling an account that has entered persistent deleting_at state
        const txRes = await neonSql.transaction((tx) => [
          tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${targetId}`}))`,
          tx`
            UPDATE users
            SET is_active = true
            WHERE id = ${targetId}::uuid
              AND role != 'admin'
              AND deleting_at IS NULL
            RETURNING id
          `,
        ]);
        const reEnabled = txRes[1] as Array<{ id: string }>;
        if (reEnabled.length === 0) {
          throw new ApiError("该账号正在删除中或不可重新启用", 409);
        }
      }

      return { userId: targetId, isActive: data.isActive };
    }

    if (data.action === "delete-user") {
      const targetId = normalizeUuid(data.userId);
      if (targetId === normalizeUuid(session!.uid)) {
        throw new ApiError("不能删除当前管理员账号", 400);
      }
      const [target] = await db
        .select()
        .from(users)
        .where(eq(users.id, targetId))
        .limit(1);
      if (!target) throw new ApiError("目标用户不存在", 404);
      if (target.role === "admin") {
        throw new ApiError("不能删除超级管理员账号", 400);
      }

      const claimToken = crypto.randomUUID();
      const neonSql = getNeonSql();

      // Phase 1 (Single Atomic Transaction with strict lock order `user-sec` -> `upload-quota`):
      // 1) Persist irreversible `deleting_at`, disable user, bump credential_version, revoke sessions & purge OTPs
      // 2) Transactional Outbox: enqueue EVERY finalized file chunk & EVERY staged/in-flight upload_chunk into
      //    `pending_storage_deletions` (with `reconcile` + 2m delay for in-flight 'pending' uploads!)
      // 3) Unbind & purge files, upload_chunks, notes, bookmarks in the SAME transaction so Cron can never
      //    misclassify outbox tasks as live-referenced AND no late upload/finalize can write after snapshot!
      const phase1Res = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${targetId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`upload-quota:${targetId}`}))`,
        tx`
          UPDATE users
          SET deleting_at = COALESCE(deleting_at, now()),
              is_active = false,
              credential_version = credential_version + 1
          WHERE id = ${targetId}::uuid AND role != 'admin'
          RETURNING id
        `,
        tx`
          UPDATE sessions
          SET revoked_at = now()
          WHERE user_id = ${targetId}::uuid AND revoked_at IS NULL
        `,
        tx`DELETE FROM otp_challenges WHERE user_id = ${targetId}::uuid`,
        tx`
          UPDATE files
          SET deleting_at = COALESCE(deleting_at, now()),
              delete_claim_token = ${claimToken},
              delete_lease_expires_at = now() + interval '2 minutes'
          WHERE user_id = ${targetId}::uuid
        `,
        tx`
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_sha, attempts,
            claim_token, lease_expires_at, next_retry_at
          )
          SELECT
            ${targetId}::uuid,
            elem->>'path',
            elem->>'sha',
            0,
            ${claimToken},
            now() + interval '2 minutes',
            now()
          FROM files f,
               jsonb_array_elements(f.storage_chunks) AS elem
          WHERE f.user_id = ${targetId}::uuid
            AND elem->>'path' IS NOT NULL
            AND elem->>'sha' IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = elem->>'path'
            )
          RETURNING id, storage_path, storage_sha
        `,
        tx`
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_sha, attempts,
            claim_token, lease_expires_at, last_error, next_retry_at
          )
          SELECT
            ${targetId}::uuid,
            c.storage_path,
            CASE WHEN c.storage_sha = 'pending' THEN ${RECONCILE_SHA_SENTINEL}::text ELSE c.storage_sha END,
            0,
            CASE WHEN c.storage_sha = 'pending' THEN NULL::text ELSE ${claimToken}::text END,
            CASE WHEN c.storage_sha = 'pending' THEN NULL::timestamptz ELSE now() + interval '2 minutes' END,
            CASE WHEN c.storage_sha = 'pending' THEN 'Pending remote reconciliation during account deletion'::text ELSE NULL::text END,
            CASE WHEN c.storage_sha = 'pending' THEN now() + interval '2 minutes' ELSE now() END
          FROM upload_chunks c
          WHERE c.user_id = ${targetId}::uuid
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = c.storage_path
            )
          RETURNING id, storage_path, storage_sha
        `,
        tx`DELETE FROM files WHERE user_id = ${targetId}::uuid RETURNING id`,
        tx`DELETE FROM upload_chunks WHERE user_id = ${targetId}::uuid`,
        tx`DELETE FROM notes WHERE user_id = ${targetId}::uuid`,
        tx`DELETE FROM bookmarks WHERE user_id = ${targetId}::uuid`,
        tx`DELETE FROM totp_entries WHERE user_id = ${targetId}::uuid`,
        tx`DELETE FROM reminders WHERE user_id = ${targetId}::uuid`,
      ]);

      const markedUsers = phase1Res[2] as Array<{ id: string }>;
      if (markedUsers.length === 0) {
        throw new ApiError("目标用户不存在或不可删除", 404);
      }

      const fileOutboxRows = phase1Res[6] as Array<{
        id: string;
        storage_path: string;
        storage_sha: string;
      }>;
      const chunkOutboxRows = phase1Res[7] as Array<{
        id: string;
        storage_path: string;
        storage_sha: string;
      }>;
      const purgedFileRows = phase1Res[8] as Array<{ id: string }>;

      const immediateTasks: ClaimedOutboxTask[] = [
        ...fileOutboxRows,
        ...chunkOutboxRows,
      ]
        .filter((r) => r.storage_sha !== RECONCILE_SHA_SENTINEL)
        .map((r) => ({
          id: r.id,
          storagePath: r.storage_path,
          storageSha: r.storage_sha,
        }));

      // Phase 2: Best-effort immediate purge of claimed outbox tasks within 8s serverless budget
      await drainClaimedOutboxTasks(immediateTasks, claimToken, {
        timeBudgetMs: 8_000,
      });

      // Phase 3: Finalize user row removal immediately if zero pending storage tasks remain;
      // otherwise user stays locked in persistent `deleting_at` until Cron drains all outbox tasks
      const phase3Res = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${targetId}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`upload-quota:${targetId}`}))`,
        tx`
          DELETE FROM users
          WHERE id = ${targetId}::uuid
            AND deleting_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions
              WHERE owner_user_id = ${targetId}::uuid
            )
            AND NOT EXISTS (SELECT 1 FROM files WHERE user_id = ${targetId}::uuid)
            AND NOT EXISTS (SELECT 1 FROM upload_chunks WHERE user_id = ${targetId}::uuid)
          RETURNING id
        `,
      ]);

      const finalizedUsers = phase3Res[2] as Array<{ id: string }>;

      return {
        deletedUserId: targetId,
        purgedFiles: purgedFileRows.length,
        pendingStorageCleanup: finalizedUsers.length === 0,
      };
    }

    // action === "user-vault"
    const vaultUserId = normalizeUuid(data.userId);
    const [targetUser] = await db
      .select()
      .from(users)
      .where(eq(users.id, vaultUserId))
      .limit(1);

    if (!targetUser) {
      throw new ApiError("目标用户不存在", 404);
    }

    const [userNotes, userBookmarks, userTotps, userReminders, userFiles] =
      await Promise.all([
        db
          .select()
          .from(notes)
          .where(
            and(
              eq(notes.userId, targetUser.id),
              or(isNull(notes.expiresAt), sql`${notes.expiresAt} > now()`)
            )
          )
          .orderBy(desc(notes.isPinned), desc(notes.updatedAt)),
        db
          .select()
          .from(bookmarks)
          .where(
            and(
              eq(bookmarks.userId, targetUser.id),
              or(
                isNull(bookmarks.expiresAt),
                sql`${bookmarks.expiresAt} > now()`
              )
            )
          )
          .orderBy(desc(bookmarks.isPinned), desc(bookmarks.updatedAt)),
        db
          .select()
          .from(totpEntries)
          .where(
            and(
              eq(totpEntries.userId, targetUser.id),
              or(
                isNull(totpEntries.expiresAt),
                sql`${totpEntries.expiresAt} > now()`
              )
            )
          )
          .orderBy(desc(totpEntries.isPinned), desc(totpEntries.updatedAt)),
        db
          .select()
          .from(reminders)
          .where(
            and(
              eq(reminders.userId, targetUser.id),
              or(
                isNull(reminders.expiresAt),
                sql`${reminders.expiresAt} > now()`
              )
            )
          )
          .orderBy(desc(reminders.updatedAt)),
        db
          .select()
          .from(files)
          .where(
            and(
              eq(files.userId, targetUser.id),
              isNull(files.deletingAt),
              or(isNull(files.expiresAt), sql`${files.expiresAt} > now()`)
            )
          )
          .orderBy(desc(files.isPinned), desc(files.updatedAt)),
      ]);

    return {
      user: {
        id: targetUser.id,
        username: targetUser.username,
        role: targetUser.role,
        isActive: targetUser.isActive,
        dekWrappedAdmin: targetUser.dekWrappedAdmin,
      },
      notes: userNotes.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      bookmarks: userBookmarks.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      totps: userTotps.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      reminders: userReminders.map((r) => ({
        id: r.id,
        isPinned: r.isPinned,
        isCompleted: r.isCompleted,
        nextTriggerAt: r.nextTriggerAt.toISOString(),
        advanceTriggerAt: r.advanceTriggerAt
          ? r.advanceTriggerAt.toISOString()
          : null,
        advanceNotifiedAt: r.advanceNotifiedAt
          ? r.advanceNotifiedAt.toISOString()
          : null,
        dueNotifiedAt: r.dueNotifiedAt ? r.dueNotifiedAt.toISOString() : null,
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
        encryptedPayload: r.encryptedPayload,
        iv: r.iv,
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
      files: userFiles.map((r) => ({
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
);
