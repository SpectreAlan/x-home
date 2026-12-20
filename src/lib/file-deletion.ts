import type { NeonQueryFunction } from "@neondatabase/serverless";
import type { ClaimedOutboxTask } from "./github-storage";
import { normalizeUuid } from "./uuid";

type SqlClient = NeonQueryFunction<false, false>;

/**
 * Atomically deletes a single owned `files` row (acquiring `file-lifecycle` advisory lock + row `FOR UPDATE`)
 * and enqueues all of its GitHub chunks into `pending_storage_deletions` in ONE PostgreSQL statement.
 *
 * IMPORTANT (PostgreSQL WITH semantics):
 * Modifies `files` EXACTLY ONCE (`DELETE ... RETURNING`) — NEVER updates and deletes the same tuple
 * inside one data-modifying CTE.
 */
export async function deleteOwnedFileWithOutbox(
  neonSql: SqlClient,
  params: {
    fileId: string;
    ownerId: string;
    claimToken: string;
  }
): Promise<{ deletedId: string | null; tasks: ClaimedOutboxTask[] }> {
  const fileId = normalizeUuid(params.fileId);
  const ownerId = normalizeUuid(params.ownerId);

  const txRes = await neonSql.transaction((tx) => [
    tx`SELECT pg_advisory_xact_lock(hashtext(${`file-lifecycle:${fileId}`}))`,
    tx`
      WITH locked AS (
        SELECT id FROM files
        WHERE id = ${fileId}::uuid
          AND user_id = ${ownerId}::uuid
          AND deleting_at IS NULL
        FOR UPDATE
      ),
      deleted AS (
        DELETE FROM files
        WHERE id IN (SELECT id FROM locked)
        RETURNING id, user_id, storage_chunks
      ),
      enqueued AS (
        INSERT INTO pending_storage_deletions (
          owner_user_id, storage_path, storage_sha, attempts,
          claim_token, lease_expires_at, next_retry_at
        )
        SELECT
          d.user_id,
          elem->>'path',
          elem->>'sha',
          0,
          ${params.claimToken},
          now() + interval '2 minutes',
          now()
        FROM deleted d,
             jsonb_array_elements(d.storage_chunks) AS elem
        WHERE elem->>'path' IS NOT NULL
          AND elem->>'sha' IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM pending_storage_deletions p
            WHERE p.storage_path = elem->>'path'
          )
        RETURNING id, storage_path, storage_sha
      )
      SELECT
        (SELECT id FROM deleted LIMIT 1) AS deleted_id,
        coalesce(
          (SELECT jsonb_agg(jsonb_build_object('id', id, 'storagePath', storage_path, 'storageSha', storage_sha)) FROM enqueued),
          '[]'::jsonb
        ) AS tasks
    `,
  ]);

  const row = (txRes[1] as Array<{
    deleted_id: string | null;
    tasks: ClaimedOutboxTask[] | string;
  }>)[0];

  const tasks: ClaimedOutboxTask[] =
    typeof row?.tasks === "string" ? JSON.parse(row.tasks) : row?.tasks || [];

  return {
    deletedId: row?.deleted_id ?? null,
    tasks,
  };
}

/**
 * Atomically claims & deletes expired `files` rows using DB `now()` + `FOR UPDATE SKIP LOCKED`,
 * feeding `DELETE ... RETURNING` directly into the `pending_storage_deletions` outbox in ONE statement.
 *
 * IMPORTANT (PostgreSQL WITH semantics):
 * Modifies `files` EXACTLY ONCE (`DELETE ... RETURNING`) — safe against concurrent renewal and parallel cron.
 */
export async function claimAndDeleteExpiredFilesWithOutbox(
  neonSql: SqlClient,
  params: {
    userId?: string;
    claimToken: string;
    leaseUntilIso: string;
    limit?: number;
  }
): Promise<{ filesDeleted: number; tasks: ClaimedOutboxTask[] }> {
  const normUserId = params.userId ? normalizeUuid(params.userId) : undefined;
  const batchLimit = params.limit ?? 50;

  const rows = (normUserId
    ? await neonSql`
        WITH locked_expired AS (
          SELECT id FROM files
          WHERE user_id = ${normUserId}::uuid
            AND deleting_at IS NULL
            AND expires_at IS NOT NULL
            AND expires_at <= now()
          ORDER BY expires_at ASC
          LIMIT ${batchLimit}::int
          FOR UPDATE SKIP LOCKED
        ),
        deleted AS (
          DELETE FROM files
          WHERE id IN (SELECT id FROM locked_expired)
          RETURNING id, user_id, storage_chunks
        ),
        enqueued AS (
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_sha, attempts,
            claim_token, lease_expires_at, next_retry_at
          )
          SELECT
            d.user_id,
            elem->>'path',
            elem->>'sha',
            0,
            ${params.claimToken},
            ${params.leaseUntilIso}::timestamptz,
            now()
          FROM deleted d,
               jsonb_array_elements(d.storage_chunks) AS elem
          WHERE elem->>'path' IS NOT NULL
            AND elem->>'sha' IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = elem->>'path'
            )
          RETURNING id, storage_path, storage_sha
        )
        SELECT
          (SELECT count(*)::int FROM deleted) AS files_deleted,
          coalesce(
            (SELECT jsonb_agg(jsonb_build_object('id', id, 'storagePath', storage_path, 'storageSha', storage_sha)) FROM enqueued),
            '[]'::jsonb
          ) AS tasks
      `
    : await neonSql`
        WITH locked_expired AS (
          SELECT id FROM files
          WHERE deleting_at IS NULL
            AND expires_at IS NOT NULL
            AND expires_at <= now()
          ORDER BY expires_at ASC
          LIMIT ${batchLimit}::int
          FOR UPDATE SKIP LOCKED
        ),
        deleted AS (
          DELETE FROM files
          WHERE id IN (SELECT id FROM locked_expired)
          RETURNING id, user_id, storage_chunks
        ),
        enqueued AS (
          INSERT INTO pending_storage_deletions (
            owner_user_id, storage_path, storage_sha, attempts,
            claim_token, lease_expires_at, next_retry_at
          )
          SELECT
            d.user_id,
            elem->>'path',
            elem->>'sha',
            0,
            ${params.claimToken},
            ${params.leaseUntilIso}::timestamptz,
            now()
          FROM deleted d,
               jsonb_array_elements(d.storage_chunks) AS elem
          WHERE elem->>'path' IS NOT NULL
            AND elem->>'sha' IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM pending_storage_deletions p
              WHERE p.storage_path = elem->>'path'
            )
          RETURNING id, storage_path, storage_sha
        )
        SELECT
          (SELECT count(*)::int FROM deleted) AS files_deleted,
          coalesce(
            (SELECT jsonb_agg(jsonb_build_object('id', id, 'storagePath', storage_path, 'storageSha', storage_sha)) FROM enqueued),
            '[]'::jsonb
          ) AS tasks
      `) as Array<{
    files_deleted: number;
    tasks: ClaimedOutboxTask[] | string;
  }>;

  const first = rows[0];
  const tasks: ClaimedOutboxTask[] =
    typeof first?.tasks === "string"
      ? JSON.parse(first.tasks)
      : first?.tasks || [];

  return {
    filesDeleted: first?.files_deleted || 0,
    tasks,
  };
}
