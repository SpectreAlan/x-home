import type { TotpAlgorithm } from "./crypto/totp";
import type { Locale } from "./i18n/types";
import type { PublicPushChannel } from "./push/types";
import type { AdvanceUnit, RepeatType } from "./reminder-schedule";

export interface NoteAttachmentRef {
  fileId: string;
  originalName: string;
  mimeType: string;
  originalSize: number;
  fileSize: number;
  chunkCount: number;
  /** Auto-generated 12-char alphanumeric ZIP password (stored ONLY inside DEK-encrypted NotePayload) */
  archivePassword: string;
}

export interface NotePayload {
  title: string;
  content: string;
  tags: string[];
  color?: "default" | "orange" | "blue" | "green" | "purple";
  attachments?: NoteAttachmentRef[];
}

export interface BookmarkTotpConfig {
  secret: string;
  algorithm: TotpAlgorithm;
  digits: 6 | 8;
  period: number;
}

export interface BookmarkPayload {
  title: string;
  url: string;
  username: string;
  password: string;
  note: string;
  category: string;
  totp?: BookmarkTotpConfig | null;
}

export interface TotpPayload {
  issuer: string;
  account: string;
  secret: string;
  algorithm: TotpAlgorithm;
  digits: 6 | 8;
  period: number;
  category: string;
  note: string;
}

export interface ReminderPayload {
  title: string;
  note: string;
  category: string;
  repeatType: RepeatType;
  customRepeatDays?: number;
  hour: number;
  minute: number;
  timezoneOffsetMinutes: number;
  anchorDay?: number;
  anchorMonth?: number;
  lunarMonth?: number;
  lunarDay?: number;
  lunarIsLeapMonth?: boolean;
  advanceEnabled: boolean;
  advanceValue?: number;
  advanceUnit?: AdvanceUnit;
}

export interface FilePayload {
  originalName: string;
  mimeType: string;
  originalSize: number;
  note: string;
  tags: string[];
  encryptionMode: "aes256-zip";
  /** Auto-generated 12-char alphanumeric ZIP password (stored ONLY inside DEK-encrypted payload) */
  archivePassword?: string;
  /** True when ZIP internal entry name is obfuscated as `payload.dat` (or legacy `payload.bin`) */
  opaqueEntryName?: boolean;
}

export interface DecryptedNote {
  id: string;
  isPinned: boolean;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  data: NotePayload;
}

export interface DecryptedBookmark {
  id: string;
  isPinned: boolean;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  data: BookmarkPayload;
}

export interface DecryptedTotp {
  id: string;
  isPinned: boolean;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  data: TotpPayload;
}

export interface DecryptedReminder {
  id: string;
  isPinned: boolean;
  isCompleted: boolean;
  nextTriggerAt: string;
  advanceTriggerAt: string | null;
  advanceNotifiedAt: string | null;
  dueNotifiedAt: string | null;
  completedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  data: ReminderPayload;
}

export interface DecryptedFile {
  id: string;
  isPinned: boolean;
  fileSize: number;
  chunkCount: number;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  data: FilePayload;
}

export interface EncryptedRecordDto {
  id: string;
  isPinned: boolean;
  encryptedPayload: string;
  iv: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EncryptedFileDto extends EncryptedRecordDto {
  fileSize: number;
  chunkCount: number;
}

export interface EncryptedReminderDto extends EncryptedRecordDto {
  isCompleted: boolean;
  nextTriggerAt: string;
  advanceTriggerAt: string | null;
  advanceNotifiedAt: string | null;
  dueNotifiedAt: string | null;
  completedAt: string | null;
}

export type ReminderPushMode = "all" | "selected";

export interface UserProfile {
  id: string;
  username: string;
  email: string | null;
  usernameChangedAt: string | null;
  role: "admin" | "user";
  vaultSalt: string;
  dekWrappedUser: string;
  hasPushKey: boolean;
  pushChannels: PublicPushChannel[];
  autoLockEnabled: boolean;
  autoLockMinutes: number;
  locale: Locale;
  reminderSoundEnabled: boolean;
  reminderPushEnabled: boolean;
  reminderPushMode: ReminderPushMode;
  reminderPushChannelIds: string[];
  isLocked: boolean;
  lockFailedAttempts: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AdminUserSummary {
  id: string;
  username: string;
  email: string | null;
  role: "admin" | "user";
  isActive: boolean;
  isDeleting?: boolean;
  noteCount: number;
  bookmarkCount: number;
  totpCount: number;
  reminderCount: number;
  fileCount: number;
  totalFileSize: number;
  /** null 表示管理员账号配额无限制 */
  maxQuotaBytes: number | null;
  createdAt: string;
  lastLoginAt: string | null;
}
