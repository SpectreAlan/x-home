import type { StorageChunkRef } from "@/db/schema";

export interface NotePayload {
  title: string;
  content: string;
  tags: string[];
  color?: "default" | "orange" | "blue" | "green" | "purple";
}

export interface BookmarkPayload {
  title: string;
  url: string;
  username: string;
  password: string;
  note: string;
  category: string;
}

export interface FilePayload {
  originalName: string;
  mimeType: string;
  originalSize: number;
  note: string;
  tags: string[];
  encryptionMode: "aes256-zip";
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

export interface DecryptedFile {
  id: string;
  isPinned: boolean;
  fileSize: number;
  chunkCount: number;
  storageChunks?: StorageChunkRef[];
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
  storageChunks: StorageChunkRef[];
}

export interface UserProfile {
  id: string;
  username: string;
  role: "admin" | "user";
  vaultSalt: string;
  dekWrappedUser: string;
  adminPrivateKeyEnc: string | null;
  hasPushKey: boolean;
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
  fileCount: number;
  totalFileSize: number;
  createdAt: string;
  lastLoginAt: string | null;
}
