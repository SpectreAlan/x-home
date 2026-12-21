import type { TotpAlgorithm } from "./crypto/totp";

export interface NotePayload {
  title: string;
  content: string;
  tags: string[];
  color?: "default" | "orange" | "blue" | "green" | "purple";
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

export interface FilePayload {
  originalName: string;
  mimeType: string;
  originalSize: number;
  note: string;
  tags: string[];
  encryptionMode: "aes256-zip";
  /** Auto-generated 12-char alphanumeric ZIP password (stored ONLY inside DEK-encrypted payload) */
  archivePassword?: string;
  /** True when ZIP internal entry name is obfuscated as `payload.bin` */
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

export interface UserProfile {
  id: string;
  username: string;
  role: "admin" | "user";
  vaultSalt: string;
  dekWrappedUser: string;
  adminPrivateKeyEnc: string | null;
  hasPushKey: boolean;
  hasLockPassword: boolean;
  autoLockEnabled: boolean;
  autoLockMinutes: number;
  isLocked: boolean;
  lockFailedAttempts: number;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AdminUserSummary {
  id: string;
  username: string;
  role: "admin" | "user";
  isActive: boolean;
  dekWrappedAdmin: string;
  noteCount: number;
  bookmarkCount: number;
  totpCount: number;
  fileCount: number;
  totalFileSize: number;
  createdAt: string;
  lastLoginAt: string | null;
}
