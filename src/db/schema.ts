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
  uniqueIndex,
} from "drizzle-orm/pg-core";

export interface StorageChunkRef {
  path: string;
  etag: string;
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
  /** 已校验绑定的登录/推送邮箱（小写规范化，全局唯一，允许为空） */
  email: text("email").unique(),
  /** 上次修改账号名时间（限制 30 天仅可修改一次；邮箱注册随机分配账号初始为 null，可立即改一次） */
  usernameChangedAt: timestamp("username_changed_at", { withTimezone: true }),
  role: text("role", { enum: ["admin", "user"] })
    .default("user")
    .notNull(),
  passwordHash: text("password_hash").notNull(),
  vaultSalt: text("vault_salt").notNull(),
  dekWrappedUser: text("dek_wrapped_user").notNull(),
  /** Server-key encrypted multi-channel push store JSON (v1, backward-compatible with legacy plain PushDeer key) */
  pushdeerKeyEnc: text("pushdeer_key_enc").notNull(),
  dekProofHash: text("dek_proof_hash").notNull(),
  credentialVersion: integer("credential_version").default(1).notNull(),
  autoLockEnabled: boolean("auto_lock_enabled").default(false).notNull(),
  autoLockMinutes: integer("auto_lock_minutes").default(5).notNull(),
  /** 用户界面语言偏好（"zh" | "en"），登录后自动按此语言渲染 */
  locale: text("locale", { enum: ["zh", "en"] })
    .default("zh")
    .notNull(),
  /** 事件提醒到期/提前提醒时是否播放网页响铃（默认开启） */
  reminderSoundEnabled: boolean("reminder_sound_enabled")
    .default(true)
    .notNull(),
  /** 事件提醒到期/提前提醒时是否推送 PushDeer / Bark / ntfy / Telegram 等手机消息（默认开启） */
  reminderPushEnabled: boolean("reminder_push_enabled")
    .default(true)
    .notNull(),
  /** 事件提醒推送范围：all=全部已绑定通道同时推送（默认），selected=仅推送指定通道 */
  reminderPushMode: text("reminder_push_mode", { enum: ["all", "selected"] })
    .default("all")
    .notNull(),
  /** reminder_push_mode='selected' 时指定的推送渠道 ID 列表 */
  reminderPushChannelIds: jsonb("reminder_push_channel_ids")
    .$type<string[]>()
    .default([])
    .notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  deletingAt: timestamp("deleting_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    credentialVersion: integer("credential_version").default(1).notNull(),
    isLocked: boolean("is_locked").default(false).notNull(),
    lockFailedAttempts: integer("lock_failed_attempts").default(0).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("sessions_user_idx").on(table.userId),
    index("sessions_expires_idx").on(table.expiresAt),
  ]
);

export const otpChallenges = pgTable(
  "otp_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    credentialVersion: integer("credential_version").default(1).notNull(),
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

export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    count: integer("count").default(1).notNull(),
    windowEndsAt: timestamp("window_ends_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("rate_limits_window_idx").on(table.windowEndsAt)]
);

export const usedNonces = pgTable(
  "used_nonces",
  {
    nonce: text("nonce").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("used_nonces_expires_idx").on(table.expiresAt)]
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

export const totpEntries = pgTable(
  "totp_entries",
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
    index("totp_entries_user_idx").on(table.userId),
    index("totp_entries_expires_idx").on(table.expiresAt),
  ]
);

export const reminders = pgTable(
  "reminders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isPinned: boolean("is_pinned").default(false).notNull(),
    isCompleted: boolean("is_completed").default(false).notNull(),
    nextTriggerAt: timestamp("next_trigger_at", { withTimezone: true }).notNull(),
    advanceTriggerAt: timestamp("advance_trigger_at", { withTimezone: true }),
    advanceNotifiedAt: timestamp("advance_notified_at", { withTimezone: true }),
    dueNotifiedAt: timestamp("due_notified_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    encryptedPayload: text("encrypted_payload").notNull(),
    iv: text("iv").notNull(),
    /** Server-key encrypted short push metadata (v2:<kid>) so offline Cron can deliver PushDeer without DB plaintext */
    pushTitleEnc: text("push_title_enc"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("reminders_user_idx").on(table.userId),
    index("reminders_next_trigger_idx").on(table.nextTriggerAt),
    index("reminders_advance_trigger_idx").on(table.advanceTriggerAt),
    index("reminders_expires_idx").on(table.expiresAt),
  ]
);

export const files = pgTable(
  "files",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Non-null when this encrypted R2 file belongs to a Note as an attachment */
    noteId: uuid("note_id"),
    isPinned: boolean("is_pinned").default(false).notNull(),
    storageChunks: jsonb("storage_chunks")
      .$type<StorageChunkRef[]>()
      .notNull(),
    fileSize: bigint("file_size", { mode: "number" }).notNull(),
    encryptedPayload: text("encrypted_payload").notNull(),
    iv: text("iv").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    deletingAt: timestamp("deleting_at", { withTimezone: true }),
    deleteClaimToken: text("delete_claim_token"),
    deleteLeaseExpiresAt: timestamp("delete_lease_expires_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("files_user_idx").on(table.userId),
    index("files_note_idx").on(table.noteId),
    index("files_expires_idx").on(table.expiresAt),
  ]
);

export const uploadChunks = pgTable(
  "upload_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    fileId: uuid("file_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    totalChunks: integer("total_chunks").notNull(),
    storagePath: text("storage_path").notNull(),
    storageEtag: text("storage_etag").notNull(),
    chunkSize: integer("chunk_size").notNull(),
    status: text("status", {
      enum: ["uploading", "pending_reconcile", "finalizing", "cleaning"],
    })
      .default("uploading")
      .notNull(),
    claimToken: text("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    reconcileChecks: integer("reconcile_checks").default(0).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("upload_chunks_file_idx_uniq").on(
      table.userId,
      table.fileId,
      table.chunkIndex
    ),
    index("upload_chunks_expires_idx").on(table.expiresAt),
  ]
);

export const pendingStorageDeletions = pgTable(
  "pending_storage_deletions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Optional owning user ID (intentionally NO FK cascade so account deletion never drops outbox tasks) */
    ownerUserId: uuid("owner_user_id"),
    storagePath: text("storage_path").notNull(),
    storageEtag: text("storage_etag").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    notFoundChecks: integer("not_found_checks").default(0).notNull(),
    claimToken: text("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastError: text("last_error"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("pending_deletions_retry_idx").on(table.nextRetryAt),
    index("pending_deletions_owner_idx").on(table.ownerUserId),
  ]
);

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type NoteRow = typeof notes.$inferSelect;
export type BookmarkRow = typeof bookmarks.$inferSelect;
export type FileRow = typeof files.$inferSelect;
