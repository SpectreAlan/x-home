"use client";

import { securePost } from "./api-client";
import { base64ToBytes, bytesToBase64 } from "./crypto/encoding";
import {
  OPAQUE_ZIP_ENTRY_NAME,
  generateArchivePassword,
} from "./crypto/archive-password";
import {
  decryptPayload,
  encryptPayload,
  type RecordAadContext,
} from "./crypto/vault";
import {
  formatAdvanceLabel,
  formatReminderDateTime,
  formatRepeatLabel,
} from "./reminder-format";
import { getActiveClientLocale, translate } from "./i18n";
import { sanitizeDownloadMimeType } from "./safe-url";
import type {
  BookmarkPayload,
  DecryptedBookmark,
  DecryptedFile,
  DecryptedNote,
  DecryptedReminder,
  DecryptedTotp,
  EncryptedFileDto,
  EncryptedRecordDto,
  EncryptedReminderDto,
  FilePayload,
  NoteAttachmentRef,
  NotePayload,
  ReminderPayload,
  TotpPayload,
} from "./types";

// 2.2 MB raw chunk -> ~2.93 MB base64 -> safely below Vercel's 4.5 MB payload limit
const CHUNK_SIZE_BYTES = 2.2 * 1024 * 1024;
export const MAX_UPLOAD_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

function requireAad(
  recordType: RecordAadContext["recordType"],
  userId: string | undefined,
  recordId: string
): RecordAadContext {
  if (!userId) {
    throw new Error(
      getActiveClientLocale() === "en"
        ? "Missing owner user ID for AAD verification"
        : "缺少记录所属用户标识，无法完成 AAD 校验"
    );
  }
  return { recordType, userId, recordId };
}

export async function decryptNotesList(
  rows: EncryptedRecordDto[],
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedNote[]> {
  const results = await Promise.all(
    rows.map(async (r) => {
      try {
        const data = await decryptPayload<NotePayload>(
          dek,
          r.encryptedPayload,
          r.iv,
          requireAad("note", ownerUserId, r.id)
        );
        return {
          id: r.id,
          isPinned: r.isPinned,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data,
        };
      } catch {
        return {
          id: r.id,
          isPinned: r.isPinned,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data: { title: translate(getActiveClientLocale(), "vaultService.decryptFailedTitle"), content: "", tags: [] },
        };
      }
    })
  );
  return results;
}

export async function decryptBookmarksList(
  rows: EncryptedRecordDto[],
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedBookmark[]> {
  return Promise.all(
    rows.map(async (r) => {
      try {
        const data = await decryptPayload<BookmarkPayload>(
          dek,
          r.encryptedPayload,
          r.iv,
          requireAad("bookmark", ownerUserId, r.id)
        );
        return {
          id: r.id,
          isPinned: r.isPinned,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data,
        };
      } catch {
        return {
          id: r.id,
          isPinned: r.isPinned,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data: {
            title: translate(getActiveClientLocale(), "vaultService.decryptFailedTitle"),
            url: "",
            username: "",
            password: "",
            note: "",
            category: "",
          },
        };
      }
    })
  );
}

export async function decryptTotpList(
  rows: EncryptedRecordDto[],
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedTotp[]> {
  return Promise.all(
    rows.map(async (r) => {
      try {
        const data = await decryptPayload<TotpPayload>(
          dek,
          r.encryptedPayload,
          r.iv,
          requireAad("totp", ownerUserId, r.id)
        );
        return {
          id: r.id,
          isPinned: r.isPinned,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data,
        };
      } catch {
        return {
          id: r.id,
          isPinned: r.isPinned,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data: {
            issuer: translate(getActiveClientLocale(), "vaultService.decryptFailedTitle"),
            account: "",
            secret: "",
            algorithm: "SHA1",
            digits: 6,
            period: 30,
            category: "",
            note: "",
          },
        };
      }
    })
  );
}

export async function decryptRemindersList(
  rows: EncryptedReminderDto[],
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedReminder[]> {
  return Promise.all(
    rows.map(async (r) => {
      try {
        const data = await decryptPayload<ReminderPayload>(
          dek,
          r.encryptedPayload,
          r.iv,
          requireAad("reminder", ownerUserId, r.id)
        );
        return {
          id: r.id,
          isPinned: r.isPinned,
          isCompleted: r.isCompleted,
          nextTriggerAt: r.nextTriggerAt,
          advanceTriggerAt: r.advanceTriggerAt,
          advanceNotifiedAt: r.advanceNotifiedAt,
          dueNotifiedAt: r.dueNotifiedAt,
          completedAt: r.completedAt,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data,
        };
      } catch {
        return {
          id: r.id,
          isPinned: r.isPinned,
          isCompleted: r.isCompleted,
          nextTriggerAt: r.nextTriggerAt,
          advanceTriggerAt: r.advanceTriggerAt,
          advanceNotifiedAt: r.advanceNotifiedAt,
          dueNotifiedAt: r.dueNotifiedAt,
          completedAt: r.completedAt,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data: {
            title: translate(getActiveClientLocale(), "vaultService.decryptFailedTitle"),
            note: "",
            category: "",
            repeatType: "none",
            hour: 9,
            minute: 0,
            timezoneOffsetMinutes: -480,
            advanceEnabled: false,
          },
        };
      }
    })
  );
}

export async function decryptFilesList(
  rows: EncryptedFileDto[],
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedFile[]> {
  return Promise.all(
    rows.map(async (r) => {
      try {
        const data = await decryptPayload<FilePayload>(
          dek,
          r.encryptedPayload,
          r.iv,
          requireAad("file", ownerUserId, r.id)
        );
        return {
          id: r.id,
          isPinned: r.isPinned,
          fileSize: r.fileSize,
          chunkCount: r.chunkCount,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data,
        };
      } catch {
        return {
          id: r.id,
          isPinned: r.isPinned,
          fileSize: r.fileSize,
          chunkCount: r.chunkCount,
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          data: {
            originalName: translate(getActiveClientLocale(), "vaultService.decryptFailedTitle"),
            mimeType: "application/octet-stream",
            originalSize: 0,
            note: "",
            tags: [],
            encryptionMode: "aes256-zip",
          },
        };
      }
    })
  );
}

// ---- Notes CRUD ----

export async function fetchNotes(
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedNote[]> {
  const res = await securePost<{ items: EncryptedRecordDto[] }>("/api/notes", {
    action: "list",
  });
  return decryptNotesList(res.items, dek, ownerUserId);
}

export async function createNote(
  dek: CryptoKey,
  payload: NotePayload,
  opts: {
    id?: string;
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedNote> {
  const id = opts.id || globalThis.crypto.randomUUID();
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("note", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/notes", {
    action: "create",
    id,
    isPinned: opts.isPinned,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    expiresAt: opts.expiresAt,
  });
  return {
    id: res.item.id,
    isPinned: res.item.isPinned,
    expiresAt: res.item.expiresAt,
    createdAt: res.item.createdAt,
    updatedAt: res.item.updatedAt,
    data: payload,
  };
}

export async function updateNote(
  dek: CryptoKey,
  id: string,
  payload: NotePayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedNote> {
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("note", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/notes", {
    action: "update",
    id,
    isPinned: opts.isPinned,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    expiresAt: opts.expiresAt,
  });
  return {
    id: res.item.id,
    isPinned: res.item.isPinned,
    expiresAt: res.item.expiresAt,
    createdAt: res.item.createdAt,
    updatedAt: res.item.updatedAt,
    data: payload,
  };
}

export async function deleteNote(id: string) {
  await securePost("/api/notes", { action: "delete", id });
}

// ---- Bookmarks CRUD ----

export async function fetchBookmarks(
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedBookmark[]> {
  const res = await securePost<{ items: EncryptedRecordDto[] }>(
    "/api/bookmarks",
    { action: "list" }
  );
  return decryptBookmarksList(res.items, dek, ownerUserId);
}

export async function createBookmark(
  dek: CryptoKey,
  payload: BookmarkPayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedBookmark> {
  const id = globalThis.crypto.randomUUID();
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("bookmark", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/bookmarks", {
    action: "create",
    id,
    isPinned: opts.isPinned,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    expiresAt: opts.expiresAt,
  });
  return {
    id: res.item.id,
    isPinned: res.item.isPinned,
    expiresAt: res.item.expiresAt,
    createdAt: res.item.createdAt,
    updatedAt: res.item.updatedAt,
    data: payload,
  };
}

export async function updateBookmark(
  dek: CryptoKey,
  id: string,
  payload: BookmarkPayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedBookmark> {
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("bookmark", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/bookmarks", {
    action: "update",
    id,
    isPinned: opts.isPinned,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    expiresAt: opts.expiresAt,
  });
  return {
    id: res.item.id,
    isPinned: res.item.isPinned,
    expiresAt: res.item.expiresAt,
    createdAt: res.item.createdAt,
    updatedAt: res.item.updatedAt,
    data: payload,
  };
}

export async function deleteBookmark(id: string) {
  await securePost("/api/bookmarks", { action: "delete", id });
}

// ---- TOTP 2FA Tokens CRUD ----

export async function fetchTotpEntries(
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedTotp[]> {
  const res = await securePost<{ items: EncryptedRecordDto[] }>("/api/totp", {
    action: "list",
  });
  return decryptTotpList(res.items, dek, ownerUserId);
}

export async function createTotpEntry(
  dek: CryptoKey,
  payload: TotpPayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedTotp> {
  const id = globalThis.crypto.randomUUID();
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("totp", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/totp", {
    action: "create",
    id,
    isPinned: opts.isPinned,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    expiresAt: opts.expiresAt,
  });
  return {
    id: res.item.id,
    isPinned: res.item.isPinned,
    expiresAt: res.item.expiresAt,
    createdAt: res.item.createdAt,
    updatedAt: res.item.updatedAt,
    data: payload,
  };
}

export async function updateTotpEntry(
  dek: CryptoKey,
  id: string,
  payload: TotpPayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedTotp> {
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("totp", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/totp", {
    action: "update",
    id,
    isPinned: opts.isPinned,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    expiresAt: opts.expiresAt,
  });
  return {
    id: res.item.id,
    isPinned: res.item.isPinned,
    expiresAt: res.item.expiresAt,
    createdAt: res.item.createdAt,
    updatedAt: res.item.updatedAt,
    data: payload,
  };
}

export async function deleteTotpEntry(id: string) {
  await securePost("/api/totp", { action: "delete", id });
}

// ---- Reminders CRUD ----

export function emitRemindersChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("xhome:reminders-changed"));
  }
}

function buildReminderPushMeta(
  payload: ReminderPayload,
  nextTriggerAtIso: string
) {
  const locale = getActiveClientLocale();
  return {
    title: payload.title.slice(0, 120),
    advanceLabel: formatAdvanceLabel(payload, locale),
    repeatLabel: formatRepeatLabel(payload, locale),
    eventTimeText: formatReminderDateTime(nextTriggerAtIso, locale),
  };
}

export async function fetchReminders(
  dek: CryptoKey,
  ownerUserId?: string,
  opts?: { backgroundPoll?: boolean }
): Promise<DecryptedReminder[]> {
  const res = await securePost<{ items: EncryptedReminderDto[] }>(
    "/api/reminders",
    {
      action: "list",
      ...(opts?.backgroundPoll ? { backgroundPoll: true } : {}),
    }
  );
  return decryptRemindersList(res.items, dek, ownerUserId);
}

export async function createReminder(
  dek: CryptoKey,
  payload: ReminderPayload,
  opts: {
    nextTriggerAt: Date;
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedReminder> {
  const id = globalThis.crypto.randomUUID();
  const nextTriggerAtIso = opts.nextTriggerAt.toISOString();
  const { computeAdvanceTriggerAt } = await import("./reminder-schedule");
  const advDate = computeAdvanceTriggerAt(opts.nextTriggerAt, payload);
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("reminder", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedReminderDto }>(
    "/api/reminders",
    {
      action: "create",
      id,
      isPinned: opts.isPinned,
      nextTriggerAt: nextTriggerAtIso,
      advanceTriggerAt: advDate ? advDate.toISOString() : null,
      encryptedPayload: enc.ciphertext,
      iv: enc.iv,
      pushMeta: buildReminderPushMeta(payload, nextTriggerAtIso),
      expiresAt: opts.expiresAt,
    }
  );
  emitRemindersChanged();
  return {
    ...res.item,
    data: payload,
  };
}

export async function updateReminder(
  dek: CryptoKey,
  id: string,
  payload: ReminderPayload,
  opts: {
    nextTriggerAt: Date;
    isPinned: boolean;
    isCompleted?: boolean;
    resetNotifications?: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedReminder> {
  const nextTriggerAtIso = opts.nextTriggerAt.toISOString();
  const { computeAdvanceTriggerAt } = await import("./reminder-schedule");
  const advDate = computeAdvanceTriggerAt(opts.nextTriggerAt, payload);
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("reminder", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedReminderDto }>(
    "/api/reminders",
    {
      action: "update",
      id,
      isPinned: opts.isPinned,
      isCompleted: opts.isCompleted,
      nextTriggerAt: nextTriggerAtIso,
      advanceTriggerAt: advDate ? advDate.toISOString() : null,
      resetNotifications: opts.resetNotifications,
      encryptedPayload: enc.ciphertext,
      iv: enc.iv,
      pushMeta: buildReminderPushMeta(payload, nextTriggerAtIso),
      expiresAt: opts.expiresAt,
    }
  );
  emitRemindersChanged();
  return {
    ...res.item,
    data: payload,
  };
}

/**
 * Completes a reminder:
 * - Single (`repeatType === "none"`): marks closed/completed.
 * - Repeating: advances to the next cycle (`nextTriggerAt` + recalculated `advanceTriggerAt`) and clears notification locks.
 */
export async function completeReminder(
  dek: CryptoKey,
  reminder: DecryptedReminder,
  opts?: { ownerUserId?: string }
): Promise<{ item: DecryptedReminder; advancedToNextCycle: boolean }> {
  const currentTrigger = new Date(reminder.nextTriggerAt);
  const { computeAdvanceTriggerAt, computeNextOccurrence } = await import(
    "./reminder-schedule"
  );
  const nextDate = computeNextOccurrence(currentTrigger, reminder.data);
  const nextIso = nextDate ? nextDate.toISOString() : null;
  const nextAdv = nextDate
    ? computeAdvanceTriggerAt(nextDate, reminder.data)
    : null;

  const enc = await encryptPayload(
    dek,
    reminder.data,
    requireAad("reminder", opts?.ownerUserId, reminder.id)
  );

  const res = await securePost<{
    item: EncryptedReminderDto;
    advancedToNextCycle: boolean;
  }>("/api/reminders", {
    action: "complete",
    id: reminder.id,
    nextTriggerAt: nextIso,
    advanceTriggerAt: nextAdv ? nextAdv.toISOString() : null,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    pushMeta: nextIso
      ? buildReminderPushMeta(reminder.data, nextIso)
      : undefined,
  });

  emitRemindersChanged();
  return {
    item: {
      ...res.item,
      data: reminder.data,
    },
    advancedToNextCycle: res.advancedToNextCycle,
  };
}

export async function triggerReminderPush(params: {
  id: string;
  phase: "advance" | "due";
  title: string;
  advanceLabel?: string | null;
  repeatLabel?: string | null;
  eventTimeText?: string | null;
}): Promise<{ sent: boolean; alreadyNotified?: boolean }> {
  return securePost<{ sent: boolean; alreadyNotified?: boolean }>(
    "/api/reminders",
    {
      action: "trigger-push",
      ...params,
    }
  );
}

export async function deleteReminder(id: string) {
  await securePost("/api/reminders", { action: "delete", id });
  emitRemindersChanged();
}

// ---- Files CRUD (Client AES-256 ZIP + Chunked Cloudflare R2 Upload) ----

export interface FilesQuotaInfo {
  usedBytes: number;
  maxQuotaBytes: number | null;
  maxQuotaMb: number | null;
  fileCount: number;
  maxFileCount: number | null;
}

export interface VaultSyncResult {
  notes: DecryptedNote[];
  bookmarks: DecryptedBookmark[];
  totps: DecryptedTotp[];
  reminders: DecryptedReminder[];
  files: DecryptedFile[];
  filesQuota: FilesQuotaInfo | null;
}

/**
 * 5 合 1 保险库全量同步：
 * 单次加密 POST `/api/vault/sync` 拉取 5 大模块密文后，在浏览器本地并行执行 AES-256-GCM (v2 AAD) 解密。
 */
export async function fetchAllVaultSync(
  dek: CryptoKey,
  ownerUserId?: string,
  opts?: { backgroundPoll?: boolean }
): Promise<VaultSyncResult> {
  const res = await securePost<{
    notes: EncryptedRecordDto[];
    bookmarks: EncryptedRecordDto[];
    totps: EncryptedRecordDto[];
    reminders: EncryptedReminderDto[];
    files: EncryptedFileDto[];
    filesQuota?: FilesQuotaInfo;
  }>(
    "/api/vault/sync",
    opts?.backgroundPoll ? { backgroundPoll: true } : {}
  );

  const [notes, bookmarks, totps, reminders, files] = await Promise.all([
    decryptNotesList(res.notes, dek, ownerUserId),
    decryptBookmarksList(res.bookmarks, dek, ownerUserId),
    decryptTotpList(res.totps, dek, ownerUserId),
    decryptRemindersList(res.reminders, dek, ownerUserId),
    decryptFilesList(res.files, dek, ownerUserId),
  ]);

  return {
    notes,
    bookmarks,
    totps,
    reminders,
    files,
    filesQuota: res.filesQuota ?? null,
  };
}

export async function fetchFilesWithQuota(
  dek: CryptoKey,
  ownerUserId?: string
): Promise<{ items: DecryptedFile[]; quota: FilesQuotaInfo | null }> {
  const res = await securePost<{
    items: EncryptedFileDto[];
    quota?: FilesQuotaInfo;
  }>("/api/files", {
    action: "list",
  });
  const items = await decryptFilesList(res.items, dek, ownerUserId);
  return {
    items,
    quota: res.quota ?? null,
  };
}

export async function fetchFiles(
  dek: CryptoKey,
  ownerUserId?: string
): Promise<DecryptedFile[]> {
  const { items } = await fetchFilesWithQuota(dek, ownerUserId);
  return items;
}

export async function uploadEncryptedFile(params: {
  dek: CryptoKey;
  file: File;
  archivePassword: string;
  note: string;
  tags: string[];
  isPinned: boolean;
  expiresAt: string | null;
  noteId?: string;
  ownerUserId?: string;
  onStage?: (stage: string, percent: number) => void;
}): Promise<DecryptedFile> {
  const locale = getActiveClientLocale();
  if (params.file.size > MAX_UPLOAD_SIZE_BYTES) {
    throw new Error(translate(locale, "vaultService.fileTooLarge"));
  }

  const compressingText = translate(locale, "vaultService.compressing");
  params.onStage?.(compressingText, 5);
  const { compressAndEncryptFile } = await import("./crypto/file-crypto");
  const zipBlob = await compressAndEncryptFile(
    params.file,
    params.archivePassword,
    (pct) => {
      params.onStage?.(compressingText, Math.round(pct * 0.4));
    }
  );

  const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
  const totalChunks = Math.max(1, Math.ceil(zipBytes.byteLength / CHUNK_SIZE_BYTES));
  const fileId = globalThis.crypto.randomUUID();

  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE_BYTES;
    const end = Math.min(zipBytes.byteLength, start + CHUNK_SIZE_BYTES);
    const slice = zipBytes.subarray(start, end);

    const basePct = 40 + Math.round((i / totalChunks) * 50);
    params.onStage?.(
      totalChunks > 1
        ? translate(locale, "vaultService.uploadingChunk", {
            current: i + 1,
            total: totalChunks,
          })
        : translate(locale, "vaultService.uploadingSingle"),
      basePct
    );

    await securePost("/api/files/upload-chunk", {
      fileId,
      chunkIndex: i,
      totalChunks,
      contentBase64: bytesToBase64(slice),
    });
  }

  params.onStage?.(translate(locale, "vaultService.savingIndex"), 95);
  const payload: FilePayload = {
    originalName: params.file.name,
    mimeType: params.file.type || "application/octet-stream",
    originalSize: params.file.size,
    note: params.note,
    tags: params.tags,
    encryptionMode: "aes256-zip",
    archivePassword: params.archivePassword,
    opaqueEntryName: true,
  };
  const enc = await encryptPayload(
    params.dek,
    payload,
    requireAad("file", params.ownerUserId, fileId)
  );

  const finalized = await securePost<{ item: EncryptedFileDto }>(
    "/api/files/finalize",
    {
      fileId,
      noteId: params.noteId,
      isPinned: params.isPinned,
      encryptedPayload: enc.ciphertext,
      iv: enc.iv,
      expiresAt: params.expiresAt,
    }
  );

  params.onStage?.(translate(locale, "vaultService.uploadDone"), 100);
  return {
    id: finalized.item.id,
    isPinned: finalized.item.isPinned,
    fileSize: finalized.item.fileSize,
    chunkCount: finalized.item.chunkCount,
    expiresAt: finalized.item.expiresAt,
    createdAt: finalized.item.createdAt,
    updatedAt: finalized.item.updatedAt,
    data: payload,
  };
}

export async function updateFileMetadata(
  dek: CryptoKey,
  id: string,
  payload: FilePayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
  }
): Promise<DecryptedFile> {
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("file", opts.ownerUserId, id)
  );
  const res = await securePost<{ item: EncryptedFileDto }>("/api/files", {
    action: "update",
    id,
    isPinned: opts.isPinned,
    encryptedPayload: enc.ciphertext,
    iv: enc.iv,
    expiresAt: opts.expiresAt,
  });
  return {
    id: res.item.id,
    isPinned: res.item.isPinned,
    fileSize: res.item.fileSize,
    chunkCount: res.item.chunkCount,
    expiresAt: res.item.expiresAt,
    createdAt: res.item.createdAt,
    updatedAt: res.item.updatedAt,
    data: payload,
  };
}

export { OPAQUE_ZIP_ENTRY_NAME };

export async function deleteFileRecord(id: string) {
  await securePost("/api/files", { action: "delete", id });
}

export async function uploadNoteAttachment(params: {
  dek: CryptoKey;
  file: File;
  noteId: string;
  expiresAt: string | null;
  ownerUserId?: string;
  onStage?: (stage: string, percent: number) => void;
}): Promise<NoteAttachmentRef> {
  const archivePassword = generateArchivePassword();
  const isEn = getActiveClientLocale() === "en";
  const uploaded = await uploadEncryptedFile({
    dek: params.dek,
    file: params.file,
    archivePassword,
    note: isEn ? "Encrypted note attachment" : "便签加密附件",
    tags: [isEn ? "Note Attachment" : "便签附件"],
    isPinned: false,
    expiresAt: params.expiresAt,
    noteId: params.noteId,
    ownerUserId: params.ownerUserId,
    onStage: params.onStage,
  });

  return {
    fileId: uploaded.id,
    originalName: params.file.name,
    mimeType: params.file.type || "application/octet-stream",
    originalSize: params.file.size,
    fileSize: uploaded.fileSize,
    chunkCount: uploaded.chunkCount,
    archivePassword,
  };
}

export async function decryptNoteAttachmentBlob(
  att: NoteAttachmentRef
): Promise<{ filename: string; blob: Blob }> {
  const extracted = await downloadAndDecryptFile({
    fileId: att.fileId,
    chunkCount: att.chunkCount,
    archivePassword: att.archivePassword,
  });
  const safeMime = sanitizeDownloadMimeType(
    att.mimeType || extracted.blob.type
  );
  const typedBlob = new Blob([extracted.blob], {
    type: safeMime,
  });
  return {
    filename: att.originalName || extracted.filename,
    blob: typedBlob,
  };
}

export async function downloadEncryptedFileZip(params: {
  fileId: string;
  chunkCount: number;
  onProgress?: (percent: number) => void;
}): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (let i = 0; i < params.chunkCount; i++) {
    const res = await securePost<{ contentBase64: string }>(
      "/api/files/download-chunk",
      {
        fileId: params.fileId,
        chunkIndex: i,
      }
    );
    const bytes = base64ToBytes(res.contentBase64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    parts.push(copy.buffer);
    params.onProgress?.(Math.round(((i + 1) / params.chunkCount) * 80));
  }
  return new Blob(parts, { type: "application/zip" });
}

export async function downloadAndDecryptFile(params: {
  fileId: string;
  chunkCount: number;
  archivePassword: string;
  onProgress?: (stage: string, percent: number) => void;
}): Promise<{ filename: string; blob: Blob }> {
  const locale = getActiveClientLocale();
  const downloadingText = translate(locale, "vaultService.downloading");
  const decryptingText = translate(locale, "vaultService.decrypting");
  params.onProgress?.(downloadingText, 10);
  const zipBlob = await downloadEncryptedFileZip({
    fileId: params.fileId,
    chunkCount: params.chunkCount,
    onProgress: (p) => params.onProgress?.(downloadingText, p),
  });

  params.onProgress?.(decryptingText, 85);
  try {
    const { decryptAndExtractFile } = await import("./crypto/file-crypto");
    const extracted = await decryptAndExtractFile(
      zipBlob,
      params.archivePassword,
      (p) => params.onProgress?.(decryptingText, 80 + Math.round(p * 0.2))
    );
    return extracted;
  } catch {
    throw new Error(translate(locale, "vaultService.extractFailed"));
  }
}

export function triggerBrowserDownload(blob: Blob, filename: string) {
  const safeBlob = new Blob([blob], {
    type: sanitizeDownloadMimeType(blob.type),
  });
  const url = URL.createObjectURL(safeBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
