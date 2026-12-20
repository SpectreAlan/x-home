import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  integer,
  bigint,
  jsonb,
  index,
} from "drizzle-orm/pg-core";

export interface StorageChunkRef {
  path: string;
  sha: string;
  size: number;
  index: number;
}

export const systemConfig = pgTable("system_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  username: text("username").notNull().unique(),
  role: text("role", { enum: ["admin", "user"] })
    .default("user")
    .notNull(),
  passwordHash: text("password_hash").notNull(),
  vaultSalt: text("vault_salt").notNull(),
  dekWrappedUser: text("dek_wrapped_user").notNull(),
  dekWrappedAdmin: text("dek_wrapped_admin").notNull(),
  adminPrivateKeyEnc: text("admin_private_key_enc"),
  pushdeerKeyEnc: text("pushdeer_key_enc").notNull(),
  dekProofHash: text("dek_proof_hash"),
  autoLockEnabled: boolean("auto_lock_enabled").default(false).notNull(),
  autoLockMinutes: integer("auto_lock_minutes").default(5).notNull(),
  isLocked: boolean("is_locked").default(false).notNull(),
  lockFailedAttempts: integer("lock_failed_attempts").default(0).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

export const otpChallenges = pgTable(
  "otp_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("otp_challenges_user_idx").on(table.userId),
    index("otp_challenges_expires_idx").on(table.expiresAt),
  ]
);

export const notes = pgTable(
  "notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isPinned: boolean("is_pinned").default(false).notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    iv: text("iv").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("notes_user_idx").on(table.userId),
    index("notes_expires_idx").on(table.expiresAt),
  ]
);

export const bookmarks = pgTable(
  "bookmarks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isPinned: boolean("is_pinned").default(false).notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    iv: text("iv").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("bookmarks_user_idx").on(table.userId),
    index("bookmarks_expires_idx").on(table.expiresAt),
  ]
);

export const files = pgTable(
  "files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isPinned: boolean("is_pinned").default(false).notNull(),
    storageChunks: jsonb("storage_chunks")
      .$type<StorageChunkRef[]>()
      .notNull(),
    fileSize: bigint("file_size", { mode: "number" }).notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    iv: text("iv").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("files_user_idx").on(table.userId),
    index("files_expires_idx").on(table.expiresAt),
  ]
);

export type UserRow = typeof users.$inferSelect;
export type NoteRow = typeof notes.$inferSelect;
export type BookmarkRow = typeof bookmarks.$inferSelect;
export type FileRow = typeof files.$inferSelect;
