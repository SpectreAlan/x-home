import { neon } from "@neondatabase/serverless";

export async function syncDatabaseSchema(): Promise<void> {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) {
    throw new Error("Missing DATABASE_URL or POSTGRES_URL");
  }
  const sql = neon(url);

  // Idempotent DDL for all tables and incremental columns (PostgreSQL 17 safe)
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
      role text DEFAULT 'user' NOT NULL,
      password_hash text NOT NULL,
      vault_salt text NOT NULL,
      dek_wrapped_user text NOT NULL,
      dek_wrapped_admin text NOT NULL,
      admin_private_key_enc text,
      pushdeer_key_enc text NOT NULL,
      dek_proof_hash text,
      auto_lock_enabled boolean DEFAULT false NOT NULL,
      auto_lock_minutes integer DEFAULT 5 NOT NULL,
      is_locked boolean DEFAULT false NOT NULL,
      lock_failed_attempts integer DEFAULT 0 NOT NULL,
      is_active boolean DEFAULT true NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL,
      last_login_at timestamptz
    )
  `;

  // Incremental columns for existing installations
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS dek_proof_hash text`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_lock_enabled boolean DEFAULT false NOT NULL`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_lock_minutes integer DEFAULT 5 NOT NULL`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_locked boolean DEFAULT false NOT NULL`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS lock_failed_attempts integer DEFAULT 0 NOT NULL`;

  await sql`
    CREATE TABLE IF NOT EXISTS otp_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash text NOT NULL,
      attempts integer DEFAULT 0 NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS otp_challenges_user_idx ON otp_challenges (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS otp_challenges_expires_idx ON otp_challenges (expires_at)`;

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
    CREATE TABLE IF NOT EXISTS files (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_pinned boolean DEFAULT false NOT NULL,
      storage_chunks jsonb NOT NULL,
      file_size bigint NOT NULL,
      encrypted_payload text NOT NULL,
      iv text NOT NULL,
      expires_at timestamptz,
      created_at timestamptz DEFAULT now() NOT NULL,
      updated_at timestamptz DEFAULT now() NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS files_user_idx ON files (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS files_expires_idx ON files (expires_at)`;
}
