"use client";

import { securePost } from "./api-client";
import { base64ToBytes, bytesToBase64 } from "./crypto/encoding";
import {
  OPAQUE_ZIP_ENTRY_NAME,
  compressAndEncryptFile,
  decryptAndExtractFile,
  generateArchivePassword,
} from "./crypto/file-crypto";
import {
  decryptPayload,
  encryptPayload,
  type RecordAadContext,
} from "./crypto/vault";
import {
  computeAdvanceTriggerAt,
  computeNextOccurrence,
  formatAdvanceLabel,
  formatReminderDateTime,
  formatRepeatLabel,
} from "./reminder-schedule";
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
    throw new Error("缺少记录所属用户标识，无法完成 AAD 校验");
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
          data: { title: "[解密失败]", content: "", tags: [] },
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
            title: "[解密失败]",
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
            issuer: "[解密失败]",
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
            title: "[解密失败]",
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
            originalName: "[解密失败]",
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
  ownerUserId?: string,
  targetUserId?: string
): Promise<DecryptedNote[]> {
  const res = await securePost<{ items: EncryptedRecordDto[] }>("/api/notes", {
    action: "list",
    targetUserId,
  });
  return decryptNotesList(res.items, dek, targetUserId || ownerUserId);
}

export async function createNote(
  dek: CryptoKey,
  payload: NotePayload,
  opts: {
    id?: string;
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
    targetUserId?: string;
  }
): Promise<DecryptedNote> {
  const id = opts.id || globalThis.crypto.randomUUID();
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("note", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/notes", {
    action: "create",
    id,
    targetUserId: opts.targetUserId,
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
    targetUserId?: string;
  }
): Promise<DecryptedNote> {
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("note", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/notes", {
    action: "update",
    id,
    targetUserId: opts.targetUserId,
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

export async function deleteNote(id: string, targetUserId?: string) {
  await securePost("/api/notes", { action: "delete", id, targetUserId });
}

// ---- Bookmarks CRUD ----

export async function fetchBookmarks(
  dek: CryptoKey,
  ownerUserId?: string,
  targetUserId?: string
): Promise<DecryptedBookmark[]> {
  const res = await securePost<{ items: EncryptedRecordDto[] }>(
    "/api/bookmarks",
    { action: "list", targetUserId }
  );
  return decryptBookmarksList(res.items, dek, targetUserId || ownerUserId);
}

export async function createBookmark(
  dek: CryptoKey,
  payload: BookmarkPayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
    targetUserId?: string;
  }
): Promise<DecryptedBookmark> {
  const id = globalThis.crypto.randomUUID();
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("bookmark", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/bookmarks", {
    action: "create",
    id,
    targetUserId: opts.targetUserId,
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
    targetUserId?: string;
  }
): Promise<DecryptedBookmark> {
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("bookmark", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/bookmarks", {
    action: "update",
    id,
    targetUserId: opts.targetUserId,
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

export async function deleteBookmark(id: string, targetUserId?: string) {
  await securePost("/api/bookmarks", { action: "delete", id, targetUserId });
}

// ---- TOTP 2FA Tokens CRUD ----

export async function fetchTotpEntries(
  dek: CryptoKey,
  ownerUserId?: string,
  targetUserId?: string
): Promise<DecryptedTotp[]> {
  const res = await securePost<{ items: EncryptedRecordDto[] }>("/api/totp", {
    action: "list",
    targetUserId,
  });
  return decryptTotpList(res.items, dek, targetUserId || ownerUserId);
}

export async function createTotpEntry(
  dek: CryptoKey,
  payload: TotpPayload,
  opts: {
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
    targetUserId?: string;
  }
): Promise<DecryptedTotp> {
  const id = globalThis.crypto.randomUUID();
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("totp", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/totp", {
    action: "create",
    id,
    targetUserId: opts.targetUserId,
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
    targetUserId?: string;
  }
): Promise<DecryptedTotp> {
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("totp", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedRecordDto }>("/api/totp", {
    action: "update",
    id,
    targetUserId: opts.targetUserId,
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

export async function deleteTotpEntry(id: string, targetUserId?: string) {
  await securePost("/api/totp", { action: "delete", id, targetUserId });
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
  return {
    title: payload.title.slice(0, 120),
    advanceLabel: formatAdvanceLabel(payload),
    repeatLabel: formatRepeatLabel(payload),
    eventTimeText: formatReminderDateTime(nextTriggerAtIso),
  };
}

export async function fetchReminders(
  dek: CryptoKey,
  ownerUserId?: string,
  targetUserId?: string
): Promise<DecryptedReminder[]> {
  const res = await securePost<{ items: EncryptedReminderDto[] }>(
    "/api/reminders",
    { action: "list", targetUserId }
  );
  return decryptRemindersList(res.items, dek, targetUserId || ownerUserId);
}

export async function createReminder(
  dek: CryptoKey,
  payload: ReminderPayload,
  opts: {
    nextTriggerAt: Date;
    isPinned: boolean;
    expiresAt: string | null;
    ownerUserId?: string;
    targetUserId?: string;
  }
): Promise<DecryptedReminder> {
  const id = globalThis.crypto.randomUUID();
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const nextTriggerAtIso = opts.nextTriggerAt.toISOString();
  const advDate = computeAdvanceTriggerAt(opts.nextTriggerAt, payload);
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("reminder", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedReminderDto }>(
    "/api/reminders",
    {
      action: "create",
      id,
      targetUserId: opts.targetUserId,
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
    targetUserId?: string;
  }
): Promise<DecryptedReminder> {
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const nextTriggerAtIso = opts.nextTriggerAt.toISOString();
  const advDate = computeAdvanceTriggerAt(opts.nextTriggerAt, payload);
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("reminder", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedReminderDto }>(
    "/api/reminders",
    {
      action: "update",
      id,
      targetUserId: opts.targetUserId,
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
  opts?: { ownerUserId?: string; targetUserId?: string }
): Promise<{ item: DecryptedReminder; advancedToNextCycle: boolean }> {
  const currentTrigger = new Date(reminder.nextTriggerAt);
  const nextDate = computeNextOccurrence(currentTrigger, reminder.data);
  const nextIso = nextDate ? nextDate.toISOString() : null;
  const nextAdv = nextDate
    ? computeAdvanceTriggerAt(nextDate, reminder.data)
    : null;

  const aadUserId = opts?.targetUserId || opts?.ownerUserId;
  const enc = await encryptPayload(
    dek,
    reminder.data,
    requireAad("reminder", aadUserId, reminder.id)
  );

  const res = await securePost<{
    item: EncryptedReminderDto;
    advancedToNextCycle: boolean;
  }>("/api/reminders", {
    action: "complete",
    id: reminder.id,
    targetUserId: opts?.targetUserId,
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

export async function deleteReminder(id: string, targetUserId?: string) {
  await securePost("/api/reminders", { action: "delete", id, targetUserId });
  emitRemindersChanged();
}

// ---- Files CRUD (Client AES-256 ZIP + Chunked GitHub Upload) ----

export async function fetchFiles(
  dek: CryptoKey,
  ownerUserId?: string,
  targetUserId?: string
): Promise<DecryptedFile[]> {
  const res = await securePost<{ items: EncryptedFileDto[] }>("/api/files", {
    action: "list",
    targetUserId,
  });
  return decryptFilesList(res.items, dek, targetUserId || ownerUserId);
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
  targetUserId?: string;
  onStage?: (stage: string, percent: number) => void;
}): Promise<DecryptedFile> {
  if (params.file.size > MAX_UPLOAD_SIZE_BYTES) {
    throw new Error("单个文件上限为 25 MB");
  }

  params.onStage?.("正在浏览器端压缩并 AES-256 加密...", 5);
  const zipBlob = await compressAndEncryptFile(
    params.file,
    params.archivePassword,
    (pct) => {
      params.onStage?.("正在浏览器端压缩并 AES-256 加密...", Math.round(pct * 0.4));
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
        ? `正在加密上传至 GitHub (${i + 1}/${totalChunks})...`
        : "正在加密上传至 GitHub 仓库...",
      basePct
    );

    await securePost("/api/files/upload-chunk", {
      fileId,
      chunkIndex: i,
      totalChunks,
      contentBase64: bytesToBase64(slice),
      targetUserId: params.targetUserId,
    });
  }

  params.onStage?.("正在加密保存文件索引...", 95);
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
  const aadUserId = params.targetUserId || params.ownerUserId;
  const enc = await encryptPayload(
    params.dek,
    payload,
    requireAad("file", aadUserId, fileId)
  );

  const finalized = await securePost<{ item: EncryptedFileDto }>(
    "/api/files/finalize",
    {
      fileId,
      noteId: params.noteId,
      targetUserId: params.targetUserId,
      isPinned: params.isPinned,
      encryptedPayload: enc.ciphertext,
      iv: enc.iv,
      expiresAt: params.expiresAt,
    }
  );

  params.onStage?.("上传完成", 100);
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
    targetUserId?: string;
  }
): Promise<DecryptedFile> {
  const aadUserId = opts.targetUserId || opts.ownerUserId;
  const enc = await encryptPayload(
    dek,
    payload,
    requireAad("file", aadUserId, id)
  );
  const res = await securePost<{ item: EncryptedFileDto }>("/api/files", {
    action: "update",
    id,
    targetUserId: opts.targetUserId,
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

export async function deleteFileRecord(id: string, targetUserId?: string) {
  await securePost("/api/files", { action: "delete", id, targetUserId });
}

export async function uploadNoteAttachment(params: {
  dek: CryptoKey;
  file: File;
  noteId: string;
  expiresAt: string | null;
  ownerUserId?: string;
  targetUserId?: string;
  onStage?: (stage: string, percent: number) => void;
}): Promise<NoteAttachmentRef> {
  const archivePassword = generateArchivePassword();
  const uploaded = await uploadEncryptedFile({
    dek: params.dek,
    file: params.file,
    archivePassword,
    note: "便签加密附件",
    tags: ["便签附件"],
    isPinned: false,
    expiresAt: params.expiresAt,
    noteId: params.noteId,
    ownerUserId: params.ownerUserId,
    targetUserId: params.targetUserId,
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
  att: NoteAttachmentRef,
  targetUserId?: string
): Promise<{ filename: string; blob: Blob }> {
  const extracted = await downloadAndDecryptFile({
    fileId: att.fileId,
    chunkCount: att.chunkCount,
    archivePassword: att.archivePassword,
    targetUserId,
  });
  const typedBlob = new Blob([extracted.blob], {
    type: att.mimeType || extracted.blob.type || "application/octet-stream",
  });
  return {
    filename: att.originalName || extracted.filename,
    blob: typedBlob,
  };
}

export async function downloadEncryptedFileZip(params: {
  fileId: string;
  chunkCount: number;
  targetUserId?: string;
  onProgress?: (percent: number) => void;
}): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (let i = 0; i < params.chunkCount; i++) {
    const res = await securePost<{ contentBase64: string }>(
      "/api/files/download-chunk",
      {
        fileId: params.fileId,
        chunkIndex: i,
        targetUserId: params.targetUserId,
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
  targetUserId?: string;
  onProgress?: (stage: string, percent: number) => void;
}): Promise<{ filename: string; blob: Blob }> {
  params.onProgress?.("正在从 GitHub 下载加密压缩包...", 10);
  const zipBlob = await downloadEncryptedFileZip({
    fileId: params.fileId,
    chunkCount: params.chunkCount,
    targetUserId: params.targetUserId,
    onProgress: (p) => params.onProgress?.("正在从 GitHub 下载加密压缩包...", p),
  });

  params.onProgress?.("正在浏览器端校验密码并解压...", 85);
  try {
    const extracted = await decryptAndExtractFile(
      zipBlob,
      params.archivePassword,
      (p) => params.onProgress?.("正在浏览器端校验密码并解压...", 80 + Math.round(p * 0.2))
    );
    return extracted;
  } catch {
    throw new Error("解压失败：压缩包密码错误或文件已损坏");
  }
}

export function triggerBrowserDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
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
