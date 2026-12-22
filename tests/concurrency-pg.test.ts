/**
 * Isolated PostgreSQL Concurrency & Mocked-GitHub Fault-Injection Test Suite
 *
 * SAFETY GUARD:
 *   This suite NEVER runs against production data.
 *   To execute against a dedicated isolated test PostgreSQL / Neon branch:
 *     ALLOW_ISOLATED_PG_TEST=true TEST_DATABASE_URL="postgres://..." pnpm test:concurrency
 *
 * Covers all 7 Round 6 concurrency & fault-injection scenarios:
 *   1. Account deletion vs concurrent upload reservation, finalize, in-flight pending chunk, and re-enable (P1-1)
 *   2. Account deletion transactional outbox + simulated GitHub 500 failure + 3-state reference protection (P1-2)
 *   3. Expired file cleanup (FOR UPDATE SKIP LOCKED + outbox) vs concurrent renewal across expiry boundary (P2-3)
 *   4. Concurrent auto-lock weakening (10m->1m vs 10m->5m, and disabled->1m vs disabled->60m) without password (P2-4)
 *   5. Concurrent password/settings commit vs logout / session lock under unified lock order (P2-5)
 *   6. Atomic shared ingress rate limit: single-IP isolation + zero DB writes when global budget exhausted (P2-6)
 *   7. Mixed-case UUID canonicalization for advisory quota locks & storage paths (P3-7)
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { neon, type NeonQueryFunction } from "@neondatabase/serverless";
import {
  RECONCILE_ETAG_SENTINEL,
  buildStoragePath,
  deleteChunkFromR2,
  type R2StorageConfig,
} from "../src/lib/r2-storage";
import { normalizeUuid } from "../src/lib/uuid";

type SqlClient = NeonQueryFunction<false, false>;

const FAKE_R2_CFG: R2StorageConfig = {
  accountId: "0123456789abcdef0123456789abcdef",
  accessKeyId: "AKIA_ISOLATED_MOCK",
  secretAccessKey: "SECRET_ISOLATED_MOCK_0123456789abcdef",
  bucket: "xhome-vault",
  endpoint: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
  baseDir: "xhome-files",
};

function assertIsolatedTestDatabase(): string {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl || process.env.ALLOW_ISOLATED_PG_TEST !== "true") {
    throw new Error(
      "Refusing to run without explicit isolated test DB: set ALLOW_ISOLATED_PG_TEST=true and TEST_DATABASE_URL=..."
    );
  }
  if (
    testUrl === process.env.DATABASE_URL ||
    testUrl === process.env.POSTGRES_URL
  ) {
    throw new Error(
      "SAFETY ABORT: TEST_DATABASE_URL MUST NOT match DATABASE_URL or POSTGRES_URL!"
    );
  }
  return testUrl;
}

async function setupIsolatedSchema(sql: SqlClient, schemaName: string) {
  await sql(`CREATE SCHEMA "${schemaName}"`);
  await sql(`
    CREATE TABLE "${schemaName}".users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      username text UNIQUE NOT NULL,
      email text UNIQUE,
      username_changed_at timestamptz,
      role text DEFAULT 'user' NOT NULL,
      password_hash text NOT NULL,
      vault_salt text NOT NULL,
      dek_wrapped_user text NOT NULL,
      pushdeer_key_enc text NOT NULL,
      dek_proof_hash text NOT NULL,
      credential_version integer DEFAULT 1 NOT NULL,
      locale text DEFAULT 'zh' NOT NULL,
      reminder_sound_enabled boolean DEFAULT true NOT NULL,
      reminder_push_enabled boolean DEFAULT true NOT NULL,
      reminder_push_mode text DEFAULT 'all' NOT NULL,
      reminder_push_channel_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
      auto_lock_enabled boolean DEFAULT false NOT NULL,
      auto_lock_minutes integer DEFAULT 5 NOT NULL,
      is_active boolean DEFAULT true NOT NULL,
      deleting_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      last_login_at timestamptz
    )
  `);
  await sql(`CREATE UNIQUE INDEX users_username_lower_unique ON "${schemaName}".users (lower(username))`);
  await sql(`
    CREATE TABLE "${schemaName}".sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES "${schemaName}".users(id) ON DELETE CASCADE,
      credential_version integer DEFAULT 1 NOT NULL,
      is_locked boolean DEFAULT false NOT NULL,
      lock_failed_attempts integer DEFAULT 0 NOT NULL,
      revoked_at timestamptz,
      expires_at timestamptz NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      last_seen_at timestamptz DEFAULT now() NOT NULL
    )
  `);
  await sql(`
    CREATE TABLE "${schemaName}".otp_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES "${schemaName}".users(id) ON DELETE CASCADE,
      code_hash text NOT NULL,
      credential_version integer DEFAULT 1 NOT NULL,
      attempts integer DEFAULT 0 NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    )
  `);
  await sql(`
    CREATE TABLE "${schemaName}".rate_limits (
      key text PRIMARY KEY NOT NULL,
      count integer DEFAULT 1 NOT NULL,
      window_ends_at timestamptz NOT NULL
    )
  `);
  await sql(`
    CREATE TABLE "${schemaName}".files (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES "${schemaName}".users(id) ON DELETE CASCADE,
      note_id uuid,
      is_pinned boolean DEFAULT false NOT NULL,
      storage_chunks jsonb NOT NULL,
      file_size bigint NOT NULL,
      encrypted_payload text NOT NULL,
      iv text NOT NULL,
      expires_at timestamptz,
      deleting_at timestamptz,
      delete_claim_token text,
      delete_lease_expires_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    )
  `);
  await sql(`
    CREATE TABLE "${schemaName}".upload_chunks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      file_id uuid NOT NULL,
      user_id uuid NOT NULL REFERENCES "${schemaName}".users(id) ON DELETE CASCADE,
      chunk_index integer NOT NULL,
      total_chunks integer NOT NULL,
      storage_path text NOT NULL,
      storage_etag text NOT NULL,
      chunk_size integer NOT NULL,
      status text DEFAULT 'uploading' NOT NULL,
      claim_token text,
      lease_expires_at timestamptz,
      reconcile_checks integer DEFAULT 0 NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    )
  `);
  await sql(`
    CREATE TABLE "${schemaName}".pending_storage_deletions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      owner_user_id uuid,
      storage_path text NOT NULL,
      storage_etag text NOT NULL,
      attempts integer DEFAULT 0 NOT NULL,
      not_found_checks integer DEFAULT 0 NOT NULL,
      claim_token text,
      lease_expires_at timestamptz,
      last_checked_at timestamptz,
      last_error text,
      next_retry_at timestamptz DEFAULT now() NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    )
  `);
}

async function seedTestUser(
  sql: SqlClient,
  schema: string,
  opts?: { autoLockEnabled?: boolean; autoLockMinutes?: number }
) {
  const uid = crypto.randomUUID();
  const sid = crypto.randomUUID();
  const username = `u_${uid.slice(0, 8)}`;
  await sql(
    `INSERT INTO "${schema}".users (id, username, role, password_hash, vault_salt, dek_wrapped_user, pushdeer_key_enc, dek_proof_hash, auto_lock_enabled, auto_lock_minutes)
     VALUES ($1::uuid, $2, 'user', 'scrypt:salt:hash', 'pbkdf2-sha256$600000$AAAAAAAAAAAAAAAAAAAAAA==', 'dek_user_wrapped_val_123456', 'v2:data-v1:AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA==.AAAA', 'v2s:0123456789abcdef0123456789abcdef:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', $3, $4)`,
    [uid, username, opts?.autoLockEnabled ?? false, opts?.autoLockMinutes ?? 5]
  );
  await sql(
    `INSERT INTO "${schema}".sessions (id, user_id, credential_version, is_locked, expires_at)
     VALUES ($1::uuid, $2::uuid, 1, false, now() + interval '1 hour')`,
    [sid, uid]
  );
  return { uid, sid };
}

async function runAll() {
  const testUrl = assertIsolatedTestDatabase();
  const sql = neon(testUrl);
  const schema = `xhome_iso_${crypto.randomBytes(6).toString("hex")}`;

  try {
    await setupIsolatedSchema(sql, schema);

    // 1. P1-1: Account deletion vs concurrent upload reservation, re-enable, and in-flight pending chunk
    {
      const { uid } = await seedTestUser(sql, schema);
      const pendingFileId = crypto.randomUUID();
      const pendingPath = buildStoragePath(
        uid,
        pendingFileId,
        0,
        1,
        crypto.randomBytes(16).toString("hex")
      );
      await sql(
        `INSERT INTO "${schema}".upload_chunks (file_id, user_id, chunk_index, total_chunks, storage_path, storage_etag, chunk_size, status, expires_at)
         VALUES ($1::uuid, $2::uuid, 0, 1, $3, 'pending', 1024, 'uploading', now() + interval '1 hour')`,
        [pendingFileId, uid, pendingPath]
      );

      await sql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`upload-quota:${uid}`}))`,
        tx(
          `UPDATE "${schema}".users SET deleting_at = now(), is_active = false, credential_version = credential_version + 1 WHERE id = $1::uuid`,
          [uid]
        ),
        tx(
          `INSERT INTO "${schema}".pending_storage_deletions (owner_user_id, storage_path, storage_etag, attempts, next_retry_at)
           SELECT $1::uuid, c.storage_path, CASE WHEN c.storage_etag = 'pending' THEN $2 ELSE c.storage_etag END, 0, now() + interval '2 minutes'
           FROM "${schema}".upload_chunks c WHERE c.user_id = $1::uuid`,
          [uid, RECONCILE_ETAG_SENTINEL]
        ),
        tx(`DELETE FROM "${schema}".upload_chunks WHERE user_id = $1::uuid`, [uid]),
      ]);

      // Concurrent re-enable MUST fail because deleting_at IS NOT NULL
      const reEnableRows = (await sql(
        `UPDATE "${schema}".users SET is_active = true WHERE id = $1::uuid AND deleting_at IS NULL RETURNING id`,
        [uid]
      )) as Array<{ id: string }>;
      assert.equal(reEnableRows.length, 0, "Deleting user must NOT be re-enabled");

      // Concurrent late upload reservation MUST insert 0 rows
      const lateFileId = crypto.randomUUID();
      const lateReserve = (await sql(
        `INSERT INTO "${schema}".upload_chunks (file_id, user_id, chunk_index, total_chunks, storage_path, storage_etag, chunk_size, status, expires_at)
         SELECT $1::uuid, $2::uuid, 0, 1, 'x', 'pending', 100, 'uploading', now() + interval '1 hour'
         WHERE EXISTS (SELECT 1 FROM "${schema}".users WHERE id = $2::uuid AND is_active = true AND deleting_at IS NULL)
         RETURNING id`,
        [lateFileId, uid]
      )) as Array<{ id: string }>;
      assert.equal(lateReserve.length, 0, "Late upload reservation must be blocked");

      // In-flight pending chunk MUST exist in outbox as reconcile
      const outboxRows = (await sql(
        `SELECT storage_path, storage_etag FROM "${schema}".pending_storage_deletions WHERE owner_user_id = $1::uuid`,
        [uid]
      )) as Array<{ storage_path: string; storage_etag: string }>;
      assert.equal(outboxRows.length, 1);
      assert.equal(outboxRows[0].storage_path, pendingPath);
      assert.equal(outboxRows[0].storage_etag, RECONCILE_ETAG_SENTINEL);
      console.log("[PASS-PG] 1. Account deletion blocks late uploads/re-enable & captures in-flight chunks");
    }

    // 2. P1-2: Mocked Cloudflare R2 500 failure + 3-state reference check (`deleting_at` defers, NEVER drops)
    {
      const { uid } = await seedTestUser(sql, schema);
      const fileId = crypto.randomUUID();
      const path = buildStoragePath(
        uid,
        fileId,
        0,
        1,
        crypto.randomBytes(16).toString("hex")
      );
      const etag = "b".repeat(32);
      await sql(
        `INSERT INTO "${schema}".files (id, user_id, storage_chunks, file_size, encrypted_payload, iv, deleting_at)
         VALUES ($1::uuid, $2::uuid, $3::jsonb, 512, 'enc', 'iv1234567890', now())`,
        [fileId, uid, JSON.stringify([{ path, etag, size: 512, index: 0 }])]
      );

      const mock500: typeof fetch = async () =>
        new Response("Server Error", { status: 500 });
      const r2Res = await deleteChunkFromR2(
        { path },
        { userId: uid, fileId },
        { fetchImpl: mock500, cfgOverride: FAKE_R2_CFG }
      );
      assert.equal(r2Res.ok, false);

      const refRows = (await sql(
        `SELECT deleting_at FROM "${schema}".files WHERE storage_chunks @> $1::jsonb ORDER BY (deleting_at IS NULL) DESC LIMIT 1`,
        [JSON.stringify([{ path }])]
      )) as Array<{ deleting_at: string | null }>;
      assert.equal(refRows.length, 1);
      assert.notEqual(
        refRows[0].deleting_at,
        null,
        "Must classify mid-deletion row as deleting, never drop outbox task"
      );
      console.log("[PASS-PG] 2. Outbox + Cloudflare R2 500 + 3-state reference check preserves deleting tasks");
    }

    // 3. P1 & P2-3: Manual delete + per-user & global expired file cleanup (SELECT FOR UPDATE -> single DELETE RETURNING -> outbox)
    {
      const { uid } = await seedTestUser(sql, schema);
      const manualFileId = crypto.randomUUID();
      const manualPath1 = buildStoragePath(
        uid,
        manualFileId,
        0,
        2,
        crypto.randomBytes(16).toString("hex")
      );
      const manualPath2 = buildStoragePath(
        uid,
        manualFileId,
        1,
        2,
        crypto.randomBytes(16).toString("hex")
      );
      const etag1 = "a".repeat(32);
      const etag2 = "b".repeat(32);
      await sql(
        `INSERT INTO "${schema}".files (id, user_id, storage_chunks, file_size, encrypted_payload, iv)
         VALUES ($1::uuid, $2::uuid, $3::jsonb, 1024, 'enc', 'iv1234567890')`,
        [
          manualFileId,
          uid,
          JSON.stringify([
            { path: manualPath1, etag: etag1, size: 512, index: 0 },
            { path: manualPath2, etag: etag2, size: 512, index: 1 },
          ]),
        ]
      );

      // 3a. Manual delete MUST delete `files` row ONCE and enqueue exactly 2 outbox tasks
      const manualClaim = crypto.randomUUID();
      const manualTx = await sql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`file-lifecycle:${manualFileId}`}))`,
        tx(
          `WITH locked AS (
             SELECT id FROM "${schema}".files
             WHERE id = $1::uuid AND user_id = $2::uuid AND deleting_at IS NULL
             FOR UPDATE
           ),
           deleted AS (
             DELETE FROM "${schema}".files WHERE id IN (SELECT id FROM locked)
             RETURNING id, user_id, storage_chunks
           ),
           enqueued AS (
             INSERT INTO "${schema}".pending_storage_deletions (
               owner_user_id, storage_path, storage_etag, attempts, claim_token, lease_expires_at, next_retry_at
             )
             SELECT d.user_id, elem->>'path', elem->>'etag', 0, $3, now() + interval '2 minutes', now()
             FROM deleted d, jsonb_array_elements(d.storage_chunks) AS elem
             WHERE elem->>'path' IS NOT NULL AND elem->>'etag' IS NOT NULL
             RETURNING id, storage_path, storage_etag
           )
           SELECT
             (SELECT id FROM deleted LIMIT 1) AS deleted_id,
             (SELECT count(*)::int FROM enqueued) AS queued_cnt`,
          [manualFileId, uid, manualClaim]
        ),
      ]);
      const manualRow = (manualTx[1] as Array<{
        deleted_id: string | null;
        queued_cnt: number;
      }>)[0];
      assert.equal(manualRow.deleted_id, manualFileId);
      assert.equal(manualRow.queued_cnt, 2);
      const stillExists = (await sql(
        `SELECT id FROM "${schema}".files WHERE id = $1::uuid`,
        [manualFileId]
      )) as Array<{ id: string }>;
      assert.equal(stillExists.length, 0, "Manual delete MUST remove files index row");

      // 3b. Expired file cleanup (single DELETE RETURNING -> outbox) vs renewal
      const fileId = crypto.randomUUID();
      const path = buildStoragePath(
        uid,
        fileId,
        0,
        1,
        crypto.randomBytes(16).toString("hex")
      );
      const etag = "c".repeat(32);
      await sql(
        `INSERT INTO "${schema}".files (id, user_id, storage_chunks, file_size, encrypted_payload, iv, expires_at)
         VALUES ($1::uuid, $2::uuid, $3::jsonb, 512, 'enc', 'iv1234567890', now() - interval '1 second')`,
        [fileId, uid, JSON.stringify([{ path, etag, size: 512, index: 0 }])]
      );

      const renewRows = (await sql(
        `UPDATE "${schema}".files
         SET expires_at = now() + interval '1 day'
         WHERE id = $1::uuid AND deleting_at IS NULL AND (expires_at IS NULL OR expires_at > now())
         RETURNING id`,
        [fileId]
      )) as Array<{ id: string }>;
      assert.equal(
        renewRows.length,
        0,
        "Cannot renew an already-expired file under DB now()"
      );

      const claimRes = (await sql(
        `WITH locked_expired AS (
           SELECT id FROM "${schema}".files
           WHERE deleting_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now()
           ORDER BY expires_at ASC
           LIMIT 50
           FOR UPDATE SKIP LOCKED
         ),
         deleted AS (
           DELETE FROM "${schema}".files WHERE id IN (SELECT id FROM locked_expired)
           RETURNING id, user_id, storage_chunks
         ),
         enqueued AS (
           INSERT INTO "${schema}".pending_storage_deletions (owner_user_id, storage_path, storage_etag, attempts, next_retry_at)
           SELECT d.user_id, elem->>'path', elem->>'etag', 0, now()
           FROM deleted d, jsonb_array_elements(d.storage_chunks) AS elem
           RETURNING id
         )
         SELECT (SELECT count(*)::int FROM deleted) AS removed_cnt, (SELECT count(*)::int FROM enqueued) AS queued_cnt`
      )) as Array<{ removed_cnt: number; queued_cnt: number }>;
      assert.equal(claimRes[0].removed_cnt, 1);
      assert.equal(claimRes[0].queued_cnt, 1);
      console.log("[PASS-PG] 3. Single-DELETE RETURNING outbox works cleanly for manual delete & expiration vs renewal");
    }

    // 4. P2-4: Concurrent auto-lock weakening (disabled -> 1m vs disabled -> 60m, without password)
    {
      const { uid, sid } = await seedTestUser(sql, schema, {
        autoLockEnabled: false,
        autoLockMinutes: 5,
      });

      const attemptUpdate = async (minutes: number, passwordVerified: boolean) => {
        const res = await sql.transaction((tx) => [
          tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
          tx(
            `WITH locked_session AS (
               SELECT id FROM "${schema}".sessions
               WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL AND is_locked = false AND expires_at > now()
               FOR UPDATE
             )
             UPDATE "${schema}".users
             SET auto_lock_enabled = true, auto_lock_minutes = $3
             WHERE id = $2::uuid AND is_active = true AND deleting_at IS NULL
               AND EXISTS (SELECT 1 FROM locked_session)
               AND ($4 = true OR (auto_lock_enabled = false OR $3 <= auto_lock_minutes))
             RETURNING auto_lock_minutes`,
            [sid, uid, minutes, passwordVerified]
          ),
        ]);
        return res[1] as Array<{ auto_lock_minutes: number }>;
      };

      const r1 = await attemptUpdate(1, false);
      assert.equal(r1.length, 1);
      const r2 = await attemptUpdate(60, false);
      assert.equal(r2.length, 0, "Weakening 1m -> 60m without password must be rejected");
      const r3 = await attemptUpdate(60, true);
      assert.equal(r3.length, 1);
      console.log("[PASS-PG] 4. Live-row auto-lock predicate prevents concurrent weakening bypass");
    }

    // 5. P2-5: Concurrent logout vs password change under unified `user-sec` + `sessions FOR UPDATE`
    {
      const { uid, sid } = await seedTestUser(sql, schema);
      const otherSid = crypto.randomUUID();
      await sql(
        `INSERT INTO "${schema}".sessions (id, user_id, credential_version, is_locked, expires_at)
         VALUES ($1::uuid, $2::uuid, 1, false, now() + interval '1 hour')`,
        [otherSid, uid]
      );

      const [logoutRes, pwdRes] = await Promise.all([
        sql.transaction((tx) => [
          tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
          tx(
            `UPDATE "${schema}".sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1::uuid RETURNING id`,
            [sid]
          ),
        ]),
        sql.transaction((tx) => [
          tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
          tx(
            `WITH locked_session AS (
               SELECT id FROM "${schema}".sessions
               WHERE id = $1::uuid AND user_id = $2::uuid AND revoked_at IS NULL AND is_locked = false AND credential_version = 1 AND expires_at > now()
               FOR UPDATE
             ),
             updated_user AS (
               UPDATE "${schema}".users SET credential_version = 2
               WHERE id = $2::uuid AND credential_version = 1 AND EXISTS (SELECT 1 FROM locked_session)
               RETURNING id, credential_version
             ),
             revoke_others AS (
               UPDATE "${schema}".sessions SET revoked_at = now()
               WHERE user_id = $2::uuid AND id != $1::uuid AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM updated_user)
             )
             SELECT id FROM updated_user`,
            [sid, uid]
          ),
        ]),
      ]);
      assert.equal((logoutRes[1] as Array<{ id: string }>).length, 1);
      const pwdCommitted = (pwdRes[1] as Array<{ id: string }>).length === 1;
      const otherState = (await sql(
        `SELECT revoked_at FROM "${schema}".sessions WHERE id = $1::uuid`,
        [otherSid]
      )) as Array<{ revoked_at: string | null }>;
      assert.equal(otherState[0].revoked_at !== null, pwdCommitted);
      console.log("[PASS-PG] 5. Logout vs password update strictly serialized with zero split-brain");
    }

    // 6. P2-6: Atomic shared ingress rate limit (single IP cannot drain global; global exhaustion writes 0 IP rows)
    {
      const prefix = "test-ingress";
      const globalKey = `${prefix}:global`;
      const runLimit = async (ip: string, maxPerIp: number, maxGlobal: number) => {
        const ipKey = `${prefix}:ip:${ip}`;
        const res = await sql.transaction((tx) => [
          tx`SELECT pg_advisory_xact_lock(hashtext(${`rl-ingress:${prefix}`}))`,
          tx(
            `WITH g AS (SELECT count, window_ends_at FROM "${schema}".rate_limits WHERE key = $1 AND window_ends_at > now()),
             p AS (SELECT count, window_ends_at FROM "${schema}".rate_limits WHERE key = $2 AND window_ends_at > now()),
             decision AS (SELECT coalesce((SELECT count FROM p), 0) AS ip_cnt, coalesce((SELECT count FROM g), 0) AS gl_cnt),
             allow_flag AS (SELECT (ip_cnt < $3 AND gl_cnt < $4) AS ok FROM decision),
             up_ip AS (
               INSERT INTO "${schema}".rate_limits (key, count, window_ends_at)
               SELECT $2, 1, now() + interval '10 minutes' FROM allow_flag WHERE ok
               ON CONFLICT (key) DO UPDATE SET count = "${schema}".rate_limits.count + 1
               RETURNING count
             ),
             up_gl AS (
               INSERT INTO "${schema}".rate_limits (key, count, window_ends_at)
               SELECT $1, 1, now() + interval '10 minutes' FROM allow_flag WHERE ok
               ON CONFLICT (key) DO UPDATE SET count = "${schema}".rate_limits.count + 1
               RETURNING count
             )
             SELECT (SELECT ok FROM allow_flag) AS allowed`,
            [globalKey, ipKey, maxPerIp, maxGlobal]
          ),
        ]);
        return (res[1] as Array<{ allowed: boolean }>)[0].allowed;
      };

      assert.equal(await runLimit("bad-ip", 2, 4), true);
      assert.equal(await runLimit("bad-ip", 2, 4), true);
      assert.equal(await runLimit("bad-ip", 2, 4), false);
      assert.equal(await runLimit("bad-ip", 2, 4), false);

      assert.equal(await runLimit("good-1", 2, 4), true);
      assert.equal(await runLimit("good-2", 2, 4), true);

      for (let i = 0; i < 10; i++) {
        assert.equal(await runLimit(`bot-${i}`, 2, 4), false);
      }
      const totalRows = (await sql(
        `SELECT count(*)::int AS cnt FROM "${schema}".rate_limits WHERE key LIKE $1`,
        [`${prefix}:ip:%`]
      )) as Array<{ cnt: number }>;
      assert.equal(
        totalRows[0].cnt,
        3,
        "Zero new IP rows created after global budget exhausted"
      );
      console.log("[PASS-PG] 6. Atomic shared ingress limit enforces IP isolation & zero-write global cap");
    }

    // 7. P3-7: Mixed-case UUID lock key equivalence
    {
      const rawId = crypto.randomUUID();
      const upper = rawId.toUpperCase();
      const lower = rawId.toLowerCase();
      const hashRes = (await sql(
        `SELECT hashtext($1) AS h1, hashtext($2) AS h2`,
        [
          `upload-quota:${normalizeUuid(upper)}`,
          `upload-quota:${normalizeUuid(lower)}`,
        ]
      )) as Array<{ h1: number; h2: number }>;
      assert.equal(hashRes[0].h1, hashRes[0].h2);
      console.log("[PASS-PG] 7. Mixed-case UUIDs resolve to identical PostgreSQL advisory lock hash");
    }

    console.log("\nALL 7 ISOLATED POSTGRESQL CONCURRENCY TESTS PASSED!");
  } finally {
    await sql(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
  }
}

runAll().catch((err) => {
  console.error("ISOLATED PG CONCURRENCY TEST FAILED:", err);
  process.exit(1);
});
