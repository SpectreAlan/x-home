import { neon } from "@neondatabase/serverless";

/**
 * Creates the complete current xHome PostgreSQL schema idempotently on a fresh empty database.
 * Historical column-migration ALTER statements are intentionally omitted — always initialize
 * on an empty database using the current schema.
 */
export async function syncDatabaseSchema(): Promise<void> {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) {
    throw new Error("Missing DATABASE_URL or POSTGRES_URL");
  }
  const sql = neon(url);

  await sql`
    CREATE TABLE IF NOT EXISTS system_config (
      key text PRIMARY KEY NOT NULL,
      value text NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS users (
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
      auto_lock_enabled boolean DEFAULT false NOT NULL,
      auto_lock_minutes integer DEFAULT 5 NOT NULL,
      locale text DEFAULT 'zh' NOT NULL,
      reminder_sound_enabled boolean DEFAULT true NOT NULL,
      reminder_push_enabled boolean DEFAULT true NOT NULL,
      reminder_push_mode text DEFAULT 'all' NOT NULL,
      reminder_push_channel_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
      is_active boolean DEFAULT true NOT NULL,
      deleting_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      last_login_at timestamptz
    )
  `;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email text`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users (email) WHERE email IS NOT NULL`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_unique ON users (lower(username))`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS username_changed_at timestamptz`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS locale text DEFAULT 'zh' NOT NULL`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS reminder_sound_enabled boolean DEFAULT true NOT NULL`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS reminder_push_enabled boolean DEFAULT true NOT NULL`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS reminder_push_mode text DEFAULT 'all' NOT NULL`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS reminder_push_channel_ids jsonb DEFAULT '[]'::jsonb NOT NULL`;

  await sql`
    CREATE TABLE IF NOT EXISTS sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      credential_version integer DEFAULT 1 NOT NULL,
      is_locked boolean DEFAULT false NOT NULL,
      lock_failed_attempts integer DEFAULT 0 NOT NULL,
      revoked_at timestamptz,
      expires_at timestamptz NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      last_seen_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS otp_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash text NOT NULL,
      credential_version integer DEFAULT 1 NOT NULL,
      attempts integer DEFAULT 0 NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS otp_challenges_user_idx ON otp_challenges (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS otp_challenges_expires_idx ON otp_challenges (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS rate_limits (
      key text PRIMARY KEY NOT NULL,
      count integer DEFAULT 1 NOT NULL,
      window_ends_at timestamptz NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits (window_ends_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS used_nonces (
      nonce text PRIMARY KEY NOT NULL,
      expires_at timestamptz NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS used_nonces_expires_idx ON used_nonces (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS notes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_pinned boolean DEFAULT false NOT NULL,
      encrypted_payload text NOT NULL,
      iv text NOT NULL,
      expires_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS notes_user_idx ON notes (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS notes_expires_idx ON notes (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS bookmarks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_pinned boolean DEFAULT false NOT NULL,
      encrypted_payload text NOT NULL,
      iv text NOT NULL,
      expires_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS bookmarks_user_idx ON bookmarks (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS bookmarks_expires_idx ON bookmarks (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS totp_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_pinned boolean DEFAULT false NOT NULL,
      encrypted_payload text NOT NULL,
      iv text NOT NULL,
      expires_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS totp_entries_user_idx ON totp_entries (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS totp_entries_expires_idx ON totp_entries (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS reminders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_pinned boolean DEFAULT false NOT NULL,
      is_completed boolean DEFAULT false NOT NULL,
      next_trigger_at timestamptz NOT NULL,
      advance_trigger_at timestamptz,
      advance_notified_at timestamptz,
      due_notified_at timestamptz,
      completed_at timestamptz,
      encrypted_payload text NOT NULL,
      iv text NOT NULL,
      push_title_enc text,
      expires_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS reminders_user_idx ON reminders (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS reminders_next_trigger_idx ON reminders (next_trigger_at)`;
  await sql`CREATE INDEX IF NOT EXISTS reminders_advance_trigger_idx ON reminders (advance_trigger_at)`;
  await sql`CREATE INDEX IF NOT EXISTS reminders_expires_idx ON reminders (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS files (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
  `;
  await sql`CREATE INDEX IF NOT EXISTS files_user_idx ON files (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS files_note_idx ON files (note_id)`;
  await sql`CREATE INDEX IF NOT EXISTS files_expires_idx ON files (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS upload_chunks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      file_id uuid NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
  `;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS upload_chunks_file_idx_uniq ON upload_chunks (user_id, file_id, chunk_index)`;
  await sql`CREATE INDEX IF NOT EXISTS upload_chunks_expires_idx ON upload_chunks (expires_at)`;

  await sql`
    CREATE TABLE IF NOT EXISTS pending_storage_deletions (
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
  `;
  await sql`CREATE INDEX IF NOT EXISTS pending_deletions_retry_idx ON pending_storage_deletions (next_retry_at)`;
  await sql`CREATE INDEX IF NOT EXISTS pending_deletions_owner_idx ON pending_storage_deletions (owner_user_id)`;
}
