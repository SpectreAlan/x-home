"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  Copy,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  Search,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/components/providers/ConfirmProvider";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVaultData } from "@/components/providers/VaultDataProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { QUICK_CREATE_EVENT } from "@/components/ui/FloatingRobotDock";
import { IosModal } from "@/components/ui/IosModal";
import { copyTextToClipboard } from "@/lib/clipboard";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
import { toIntlLocale, type Locale, type TranslationKey } from "@/lib/i18n";
import { isSafeInlinePreviewImage } from "@/lib/safe-url";
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type {
  DecryptedNote,
  NoteAttachmentRef,
  NotePayload,
} from "@/lib/types";
import { useFieldErrors } from "@/lib/use-field-errors";
import {
  MAX_UPLOAD_SIZE_BYTES,
  createNote,
  decryptNoteAttachmentBlob,
  deleteFileRecord,
  deleteNote,
  formatFileSize,
  triggerBrowserDownload,
  updateNote,
  uploadNoteAttachment,
} from "@/lib/vault-service";

const MAX_ATTACHMENTS_PER_NOTE = 10;
const ALL_TAG = "__ALL__";

const COLOR_DOTS: {
  value: NotePayload["color"];
  labelKey: TranslationKey;
  ring: string;
}[] = [
  { value: "default", labelKey: "notes.color.default", ring: "bg-zinc-400" },
  { value: "orange", labelKey: "notes.color.orange", ring: "bg-[#FF9500]" },
  { value: "blue", labelKey: "notes.color.blue", ring: "bg-[#007AFF]" },
  { value: "green", labelKey: "notes.color.green", ring: "bg-[#34C759]" },
  { value: "purple", labelKey: "notes.color.purple", ring: "bg-[#AF52DE]" },
];

const ACCENT_BORDER: Record<string, string> = {
  default: "",
  orange: "border-l-4 border-l-[#FF9500]",
  blue: "border-l-4 border-l-[#007AFF]",
  green: "border-l-4 border-l-[#34C759]",
  purple: "border-l-4 border-l-[#AF52DE]",
};

interface PendingAttachment {
  localId: string;
  file: File;
  previewUrl: string | null;
}

interface LightboxPreview {
  url: string;
  filename: string;
  blob: Blob;
}

function isImageMime(mime: string, name: string): boolean {
  return isSafeInlinePreviewImage(mime, name);
}

function makeScreenshotFilename(mimeType: string, locale: Locale): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const extRaw = (mimeType.split("/")[1] || "png")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const ext = extRaw === "jpeg" ? "jpg" : extRaw || "png";
  const prefix = locale === "en" ? "screenshot" : "截图";
  return `${prefix}-${stamp}.${ext}`;
}

function NotesContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, dek, isUnlocked } = useVault();
  const { notes, notesLoaded, setNotes, refreshNotes, refreshFiles } =
    useVaultData();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const { locale, t } = useI18n();

  const loading = !notesLoaded;
  const [query, setQuery] = useState("");
  const [selectedTag, setSelectedTag] = useState<string>(ALL_TAG);

  // Modal & form state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecryptedNote | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [color, setColor] = useState<NotePayload["color"]>("orange");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<"title" | "content">();

  // Attachment state inside editor modal
  const [existingAttachments, setExistingAttachments] = useState<
    NoteAttachmentRef[]
  >([]);
  const [removedAttachmentIds, setRemovedAttachmentIds] = useState<string[]>(
    []
  );
  const [pendingAttachments, setPendingAttachments] = useState<
    PendingAttachment[]
  >([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Attachment decrypt / preview state on cards
  const [busyAttachment, setBusyAttachment] = useState<{
    fileId: string;
    action: "preview" | "download";
  } | null>(null);
  const [pinningIds, setPinningIds] = useState<Set<string>>(() => new Set());
  const [lightbox, setLightbox] = useState<LightboxPreview | null>(null);
  const pendingAttachmentsRef = useRef<PendingAttachment[]>([]);
  const lightboxRef = useRef<LightboxPreview | null>(null);

  useEffect(() => {
    pendingAttachmentsRef.current = pendingAttachments;
  }, [pendingAttachments]);

  useEffect(() => {
    lightboxRef.current = lightbox;
  }, [lightbox]);

  const revokePendingPreviews = useCallback((items: PendingAttachment[]) => {
    items.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
  }, []);

  const closeModal = useCallback(() => {
    if (saving) return;
    setPendingAttachments((prev) => {
      revokePendingPreviews(prev);
      return [];
    });
    setModalOpen(false);
  }, [saving, revokePendingPreviews]);

  const closeLightbox = useCallback(() => {
    setLightbox((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  // Synchronously revoke all decrypted/preview blob: URLs on unmount (never rely on setState updater during unmount)
  useEffect(() => {
    return () => {
      revokePendingPreviews(pendingAttachmentsRef.current);
      if (lightboxRef.current?.url) {
        URL.revokeObjectURL(lightboxRef.current.url);
      }
    };
  }, [revokePendingPreviews]);

  // Immediately revoke decrypted image blob: URLs when vault locks or logs out
  useEffect(() => {
    if (!isUnlocked) {
      revokePendingPreviews(pendingAttachmentsRef.current);
      setPendingAttachments([]);
      if (lightboxRef.current?.url) {
        URL.revokeObjectURL(lightboxRef.current.url);
      }
      setLightbox(null);
    }
  }, [isUnlocked, revokePendingPreviews]);

  // Lightbox Escape key dismissal + background scroll lock
  useEffect(() => {
    if (!lightbox || typeof window === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeLightbox();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [lightbox, closeLightbox]);

  useEffect(() => {
    if (isUnlocked) {
      refreshNotes({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : t("notes.loadFailed"),
          "error"
        );
      });
    }
  }, [isUnlocked, refreshNotes, showToast, t]);

  const openCreateModal = useCallback(() => {
    clearAllErrors();
    setEditing(null);
    setTitle("");
    setContent("");
    setTagsText("");
    setColor("orange");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setExistingAttachments([]);
    setRemovedAttachmentIds([]);
    setPendingAttachments((prev) => {
      revokePendingPreviews(prev);
      return [];
    });
    setUploadStatus(null);
    setModalOpen(true);
  }, [clearAllErrors, revokePendingPreviews]);

  useEffect(() => {
    if (searchParams.get("new") === "1" && isUnlocked) {
      openCreateModal();
      router.replace("/notes", { scroll: false });
    }
  }, [searchParams, isUnlocked, openCreateModal, router]);

  useEffect(() => {
    if (!isUnlocked || typeof window === "undefined") return;
    const onQuickCreate = (e: Event) => {
      const detail = (e as CustomEvent<{ target?: string }>).detail;
      if (detail?.target === "notes") {
        openCreateModal();
      }
    };
    window.addEventListener(QUICK_CREATE_EVENT, onQuickCreate);
    return () => window.removeEventListener(QUICK_CREATE_EVENT, onQuickCreate);
  }, [isUnlocked, openCreateModal]);

  const openEditModal = (note: DecryptedNote) => {
    clearAllErrors();
    setEditing(note);
    setTitle(note.data.title);
    setContent(note.data.content);
    setTagsText(note.data.tags.join(", "));
    setColor(note.data.color || "default");
    setIsPinned(note.isPinned);
    setExistingAttachments(note.data.attachments || []);
    setRemovedAttachmentIds([]);
    setPendingAttachments((prev) => {
      revokePendingPreviews(prev);
      return [];
    });
    setUploadStatus(null);
    if (note.expiresAt) {
      setTtlPreset("custom");
      const localDt = new Date(
        new Date(note.expiresAt).getTime() -
          new Date().getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(0, 16);
      setCustomDate(localDt);
    } else {
      setTtlPreset("permanent");
      setCustomDate("");
    }
    setModalOpen(true);
  };

  const addFilesToPending = useCallback(
    (incomingFiles: File[], source: "file" | "paste") => {
      if (incomingFiles.length === 0) return;

      const currentTotal =
        existingAttachments.length + pendingAttachments.length;
      const remainingSlots = MAX_ATTACHMENTS_PER_NOTE - currentTotal;
      if (remainingSlots <= 0) {
        showToast(
          t("notes.maxAttachmentsErr", { max: MAX_ATTACHMENTS_PER_NOTE }),
          "error"
        );
        return;
      }

      const validItems: PendingAttachment[] = [];
      for (const file of incomingFiles.slice(0, remainingSlots)) {
        if (file.size <= 0) {
          showToast(t("notes.emptyFileSkipped", { name: file.name }), "error");
          continue;
        }
        if (file.size > MAX_UPLOAD_SIZE_BYTES) {
          showToast(t("notes.fileTooLarge", { name: file.name }), "error");
          continue;
        }
        const previewUrl = isImageMime(file.type, file.name)
          ? URL.createObjectURL(file)
          : null;
        validItems.push({
          localId: globalThis.crypto.randomUUID(),
          file,
          previewUrl,
        });
      }

      if (validItems.length > 0) {
        setPendingAttachments((prev) => [...prev, ...validItems]);
        if (source === "paste") {
          showToast(
            t("notes.pastedScreenshots", { count: validItems.length }),
            "success"
          );
        }
      }
    },
    [existingAttachments.length, pendingAttachments.length, showToast, t]
  );

  const handleContentPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const pastedImages: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const blob = item.getAsFile();
        if (blob) {
          const named = new File(
            [blob],
            makeScreenshotFilename(blob.type, locale),
            { type: blob.type || "image/png" }
          );
          pastedImages.push(named);
        }
      }
    }

    if (pastedImages.length > 0) {
      e.preventDefault();
      addFilesToPending(pastedImages, "paste");
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || []);
    addFilesToPending(selected, "file");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleRemovePending = (localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((p) => p.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.localId !== localId);
    });
  };

  const handleRemoveExisting = (fileId: string) => {
    setExistingAttachments((prev) => prev.filter((a) => a.fileId !== fileId));
    setRemovedAttachmentIds((prev) =>
      prev.includes(fileId) ? prev : [...prev, fileId]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;

    const hasAttachments =
      existingAttachments.length + pendingAttachments.length > 0;
    if (!title.trim() && !content.trim() && !hasAttachments) {
      markInvalid(["title", "content"]);
      showToast(t("notes.emptyNoteErr"), "error");
      return;
    }
    clearAllErrors();

    const expiresAt = computeExpiresAt(
      ttlPreset,
      customDate ? new Date(customDate).toISOString() : null
    );
    if (
      ttlPreset === "custom" &&
      (!expiresAt || new Date(expiresAt) <= new Date())
    ) {
      showToast(t("common.customTtlMustBeFuture"), "error");
      return;
    }

    setSaving(true);
    const noteId = editing ? editing.id : globalThis.crypto.randomUUID();
    const newlyUploadedRefs: NoteAttachmentRef[] = [];

    try {
      for (let i = 0; i < pendingAttachments.length; i++) {
        const pending = pendingAttachments[i];
        setUploadStatus(
          t("notes.uploadingAttachment", {
            index: i + 1,
            total: pendingAttachments.length,
            name: pending.file.name,
          })
        );
        const ref = await uploadNoteAttachment({
          dek,
          file: pending.file,
          noteId,
          expiresAt,
          ownerUserId: user?.id,
          onStage: (stage, pct) => {
            setUploadStatus(
              t("notes.uploadingAttachmentStage", {
                index: i + 1,
                total: pendingAttachments.length,
                pct,
                stage,
              })
            );
          },
        });
        newlyUploadedRefs.push(ref);
      }

      setUploadStatus(t("notes.savingNoteStage"));
      const finalAttachments = [...existingAttachments, ...newlyUploadedRefs];

      const payload: NotePayload = {
        title:
          title.trim() ||
          (finalAttachments.length > 0
            ? finalAttachments[0].originalName
            : t("home.unnamedNote")),
        content: content.trim(),
        tags: tagsText
          .split(/[,，\s]+/)
          .map((tag) => tag.trim())
          .filter(Boolean),
        color,
        attachments: finalAttachments.length > 0 ? finalAttachments : undefined,
      };

      if (editing) {
        const updated = await updateNote(dek, editing.id, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        for (const removedId of removedAttachmentIds) {
          deleteFileRecord(removedId).catch(() => {});
        }
        setNotes((prev) =>
          prev.map((n) => (n.id === editing.id ? updated : n))
        );
        showToast(t("notes.updatedToast"), "success");
      } else {
        const created = await createNote(dek, payload, {
          id: noteId,
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setNotes((prev) => [created, ...prev]);
        showToast(t("notes.savedToast"), "success");
      }

      if (newlyUploadedRefs.length > 0 || removedAttachmentIds.length > 0) {
        void refreshFiles({ force: true, silent: true });
      }

      setPendingAttachments((prev) => {
        revokePendingPreviews(prev);
        return [];
      });
      setModalOpen(false);
    } catch (err) {
      for (const orphan of newlyUploadedRefs) {
        deleteFileRecord(orphan.fileId).catch(() => {});
      }
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSaving(false);
      setUploadStatus(null);
    }
  };

  const handleTogglePin = async (note: DecryptedNote) => {
    if (!dek || pinningIds.has(note.id)) return;
    setPinningIds((prev) => {
      const next = new Set(prev);
      next.add(note.id);
      return next;
    });
    try {
      const updated = await updateNote(dek, note.id, note.data, {
        isPinned: !note.isPinned,
        expiresAt: note.expiresAt,
        ownerUserId: user?.id,
      });
      setNotes((prev) => prev.map((n) => (n.id === note.id ? updated : n)));
      showToast(
        updated.isPinned ? t("common.pinnedToast") : t("common.unpinnedToast"),
        "info"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
    } finally {
      setPinningIds((prev) => {
        const next = new Set(prev);
        next.delete(note.id);
        return next;
      });
    }
  };

  const handleDelete = async (note: DecryptedNote) => {
    const attCount = note.data.attachments?.length || 0;
    const ok = await confirm({
      title: t("notes.deleteTitle"),
      itemName: note.data.title || t("home.untitledNote"),
      description:
        attCount > 0
          ? t("notes.deleteDescWithAtt", { count: attCount })
          : t("notes.deleteDescPlain"),
      confirmText: t("common.permanentDelete"),
    });
    if (!ok) return;
    try {
      await deleteNote(note.id);
      setNotes((prev) => prev.filter((n) => n.id !== note.id));
      if (attCount > 0) {
        void refreshFiles({ force: true, silent: true });
      }
      showToast(
        attCount > 0
          ? t("notes.deletedWithAttToast")
          : t("notes.deletedToast"),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.deleteFailed"),
        "error"
      );
    }
  };

  const handlePreviewAttachment = async (att: NoteAttachmentRef) => {
    setBusyAttachment({ fileId: att.fileId, action: "preview" });
    try {
      const { filename, blob } = await decryptNoteAttachmentBlob(att);
      const url = URL.createObjectURL(blob);
      setLightbox((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { url, filename, blob };
      });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("notes.previewFailed"),
        "error"
      );
    } finally {
      setBusyAttachment(null);
    }
  };

  const handleDownloadAttachment = async (att: NoteAttachmentRef) => {
    setBusyAttachment({ fileId: att.fileId, action: "download" });
    try {
      const { filename, blob } = await decryptNoteAttachmentBlob(att);
      triggerBrowserDownload(blob, filename);
      showToast(t("notes.downloadedToast", { name: filename }), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("notes.downloadFailed"),
        "error"
      );
    } finally {
      setBusyAttachment(null);
    }
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    notes.forEach((n) => n.data.tags.forEach((tag) => set.add(tag)));
    return [ALL_TAG, ...Array.from(set)];
  }, [notes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((n) => {
        if (selectedTag !== ALL_TAG && !n.data.tags.includes(selectedTag)) {
          return false;
        }
        if (!q) return true;
        return (
          n.data.title.toLowerCase().includes(q) ||
          n.data.content.toLowerCase().includes(q) ||
          n.data.tags.some((tag) => tag.toLowerCase().includes(q)) ||
          (n.data.attachments || []).some((a) =>
            a.originalName.toLowerCase().includes(q)
          )
        );
      })
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned));
  }, [notes, query, selectedTag]);

  return (
    <AppShell>
      <div className="space-y-5">
        <header className="space-y-1">
          <div className="flex items-center justify-between gap-3">
            <h1 className="truncate text-2xl font-bold tracking-tight sm:text-3xl">
              {t("notes.title")}
            </h1>
            <button
              type="button"
              onClick={openCreateModal}
              className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              {t("notes.newBtn")}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            {t("notes.subtitle", { count: notes.length })}
          </p>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label={t("notes.searchAria")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("notes.searchPlaceholder")}
              className="ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm"
            />
          </div>

          {allTags.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag(tag)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    selectedTag === tag
                      ? "bg-[#FF9500] text-white"
                      : "bg-zinc-500/12 text-[var(--ios-text)] hover:bg-zinc-500/20"
                  }`}
                >
                  {tag === ALL_TAG ? t("common.all") : tag}
                </button>
              ))}
            </div>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="ios-card h-44 animate-pulse rounded-[22px]"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          notes.length === 0 ? (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <StickyNote className="mb-3 h-10 w-10 text-[#FF9500]/60" />
              <p className="text-sm font-semibold">{t("notes.emptyTitle")}</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                {t("notes.emptyDesc")}
              </p>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#FF9500]/60" />
              <p className="text-sm font-semibold">{t("notes.noMatchTitle")}</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                {t("notes.noMatchDesc")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSelectedTag(ALL_TAG);
                }}
                className="mt-4 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                {t("common.clearSearchAndFilter")}
              </button>
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((note) => {
              const attachments = note.data.attachments || [];
              return (
                <motion.article
                  key={note.id}
                  layout
                  className={`ios-card flex flex-col justify-between rounded-[22px] p-4 ${
                    ACCENT_BORDER[note.data.color || "default"] || ""
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="line-clamp-1 text-[16px] font-bold">
                        {note.data.title}
                      </h3>
                      <button
                        type="button"
                        onClick={() => handleTogglePin(note)}
                        title={
                          note.isPinned
                            ? t("common.unpin")
                            : t("common.pinToHome")
                        }
                        aria-label={
                          note.isPinned
                            ? t("common.unpin")
                            : t("common.pinToHome")
                        }
                        className={`shrink-0 rounded-full p-1.5 transition ${
                          note.isPinned
                            ? "bg-[#FF9500]/15 text-[#FF9500]"
                            : "text-[var(--ios-subtext)] hover:bg-zinc-500/12"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {note.data.content ? (
                      <p className="mt-2 line-clamp-5 whitespace-pre-wrap text-sm leading-relaxed text-[var(--ios-subtext)]">
                        {note.data.content}
                      </p>
                    ) : attachments.length === 0 ? (
                      <p className="mt-2 text-sm text-[var(--ios-subtext)]">
                        {t("notes.blankNote")}
                      </p>
                    ) : null}

                    {/* Encrypted Attachments List */}
                    {attachments.length > 0 && (
                      <div className="mt-3 space-y-1.5 rounded-2xl bg-zinc-500/8 p-2.5">
                        <div className="flex items-center gap-1 px-1 text-[10px] font-semibold text-[var(--ios-subtext)]">
                          <Paperclip className="h-3 w-3" />
                          <span>
                            {t("notes.encryptedAttachments", {
                              count: attachments.length,
                            })}
                          </span>
                        </div>
                        {attachments.map((att) => {
                          const isImg = isImageMime(
                            att.mimeType,
                            att.originalName
                          );
                          const isBusy = busyAttachment?.fileId === att.fileId;
                          const isPreviewBusy =
                            isBusy && busyAttachment?.action === "preview";
                          const isDownloadBusy =
                            isBusy && busyAttachment?.action === "download";
                          return (
                            <div
                              key={att.fileId}
                              className="flex items-center justify-between gap-2 rounded-xl bg-white/70 px-2.5 py-1.5 text-xs dark:bg-zinc-900/60"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                {isImg ? (
                                  <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[#0A84FF]" />
                                ) : (
                                  <FileText className="h-3.5 w-3.5 shrink-0 text-[#FF9500]" />
                                )}
                                <div className="min-w-0">
                                  <p className="truncate text-[11px] font-medium">
                                    {att.originalName}
                                  </p>
                                  <p className="text-[10px] text-[var(--ios-subtext)]">
                                    {formatFileSize(att.originalSize)}
                                  </p>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                {isImg && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() =>
                                      void handlePreviewAttachment(att)
                                    }
                                    title={t("notes.previewTitle")}
                                    className="inline-flex items-center gap-0.5 rounded-lg bg-[#0A84FF]/12 px-2 py-1 text-[10px] font-semibold text-[#0A84FF] transition hover:bg-[#0A84FF]/20 disabled:opacity-50"
                                  >
                                    {isPreviewBusy ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Eye className="h-3 w-3" />
                                    )}
                                    {t("notes.preview")}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleDownloadAttachment(att)
                                  }
                                  title={t("notes.downloadTitle")}
                                  className="inline-flex items-center gap-0.5 rounded-lg bg-zinc-500/12 px-2 py-1 text-[10px] font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20 disabled:opacity-50"
                                >
                                  {isDownloadBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Download className="h-3 w-3" />
                                  )}
                                  {t("notes.download")}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      {note.data.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full bg-zinc-500/10 px-2 py-0.5 text-[11px] font-medium text-[var(--ios-subtext)]"
                        >
                          #{tag}
                        </span>
                      ))}
                      <TtlBadge expiresAt={note.expiresAt} />
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-[var(--ios-border)] pt-3">
                    <span className="text-[11px] text-[var(--ios-subtext)]">
                      {new Date(note.updatedAt).toLocaleString(
                        toIntlLocale(locale),
                        {
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        }
                      )}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={async (e) => {
                          const ok = await copyTextToClipboard(
                            note.data.content,
                            e.currentTarget
                          );
                          showToast(
                            ok
                              ? t("notes.copiedContentToast")
                              : t("common.copyFailed"),
                            ok ? "success" : "error"
                          );
                        }}
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-text)]"
                        title={t("notes.copyContentTitle")}
                        aria-label={t("notes.copyContentTitle")}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(note)}
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                        title={t("common.edit")}
                        aria-label={t("common.edit")}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(note)}
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-[#FF3B30]/12 hover:text-[#FF3B30]"
                        title={t("common.delete")}
                        aria-label={t("common.delete")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </motion.article>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Note Modal */}
      <IosModal
        open={modalOpen}
        onClose={closeModal}
        disableClose={saving}
        title={editing ? t("notes.editModalTitle") : t("notes.createModalTitle")}
        subtitle={t("notes.modalSubtitle")}
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label
              htmlFor="note-title"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("notes.titleLabel")}
            </label>
            <input
              id="note-title"
              name="title"
              type="text"
              value={title}
              onFocus={() => clearFieldError("title")}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("notes.titlePlaceholder")}
              className={`ios-input w-full rounded-2xl px-4 py-3 text-sm ${fieldErrorClass("title")}`}
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor="note-content"
                className="text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("notes.contentLabel")}
              </label>
            </div>
            <textarea
              id="note-content"
              name="content"
              rows={6}
              value={content}
              onFocus={() => clearFieldError("content")}
              onChange={(e) => setContent(e.target.value)}
              onPaste={handleContentPaste}
              placeholder={t("notes.contentPlaceholder")}
              className={`ios-input w-full resize-none rounded-2xl px-4 py-3 text-sm leading-relaxed ${fieldErrorClass("content")}`}
            />
          </div>

          {/* Attachments & Pasted Screenshots Section */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const dropped = Array.from(e.dataTransfer.files || []);
              addFilesToPending(dropped, "file");
            }}
            className="space-y-2.5 rounded-2xl border border-dashed border-[var(--ios-border)] bg-zinc-500/6 p-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Paperclip className="h-4 w-4 text-[var(--ios-tint)]" />
                <div>
                  <span className="block text-xs font-semibold">
                    {t("notes.attachmentsHeader", {
                      used:
                        existingAttachments.length + pendingAttachments.length,
                      max: MAX_ATTACHMENTS_PER_NOTE,
                    })}
                  </span>
                  <span className="block text-[11px] text-[var(--ios-subtext)]">
                    {t("notes.attachmentsHint")}
                  </span>
                </div>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleFileInputChange}
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-xl bg-[var(--ios-tint)]/14 px-3 py-1.5 text-xs font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/22 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {t("notes.addAttachmentBtn")}
              </button>
            </div>

            {(existingAttachments.length > 0 ||
              pendingAttachments.length > 0) && (
              <div className="space-y-1.5 pt-1">
                {existingAttachments.map((att) => {
                  const isImg = isImageMime(att.mimeType, att.originalName);
                  return (
                    <div
                      key={att.fileId}
                      className="flex items-center justify-between gap-2 rounded-xl bg-[var(--ios-surface)] px-3 py-2 text-xs shadow-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-500/10">
                          {isImg ? (
                            <ImageIcon className="h-4 w-4 text-[#0A84FF]" />
                          ) : (
                            <FileText className="h-4 w-4 text-[#FF9500]" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-semibold">
                            {att.originalName}
                          </p>
                          <p className="text-[10px] text-[var(--ios-subtext)]">
                            {t("notes.storedOnR2", {
                              size: formatFileSize(att.originalSize),
                            })}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleRemoveExisting(att.fileId)}
                        title={t("notes.removeAttachment")}
                        className="shrink-0 rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-[#FF3B30]/12 hover:text-[#FF3B30]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}

                {pendingAttachments.map((p) => (
                  <div
                    key={p.localId}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--ios-tint)]/25 bg-[var(--ios-surface)] px-3 py-2 text-xs shadow-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {p.previewUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.previewUrl}
                          alt={p.file.name}
                          className="h-10 w-10 shrink-0 rounded-lg object-cover ring-1 ring-black/10"
                        />
                      ) : (
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--ios-tint)]/12 text-[var(--ios-tint)]">
                          <FileText className="h-4 w-4" />
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{p.file.name}</p>
                        <p className="text-[10px] text-[var(--ios-tint)]">
                          {t("notes.pendingUploadHint", {
                            size: formatFileSize(p.file.size),
                          })}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleRemovePending(p.localId)}
                      title={t("notes.cancelAttachment")}
                      className="shrink-0 rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-[#FF3B30]/12 hover:text-[#FF3B30]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {uploadStatus && (
              <div className="flex items-center gap-2 rounded-xl bg-[var(--ios-tint)]/10 px-3 py-2 text-xs font-medium text-[var(--ios-tint)]">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span className="truncate">{uploadStatus}</span>
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="note-tags"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("notes.tagsLabel")}
            </label>
            <input
              id="note-tags"
              name="tags"
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder={t("notes.tagsPlaceholder")}
              className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-[var(--ios-subtext)]">
                {t("notes.colorLabel")}
              </span>
              <div className="flex gap-2">
                {COLOR_DOTS.map((c) => {
                  const colorLabel = t(c.labelKey);
                  return (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setColor(c.value)}
                      title={colorLabel}
                      aria-label={colorLabel}
                      className={`h-5 w-5 rounded-full ${c.ring} transition ${
                        color === c.value
                          ? "scale-110 ring-2 ring-[var(--ios-text)] ring-offset-2 ring-offset-[var(--ios-surface)]"
                          : "opacity-55 hover:opacity-90"
                      }`}
                    />
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="text-xs font-medium">{t("notes.pinLabel")}</span>
              <IosSwitch
                ariaLabel={t("notes.pinLabel")}
                checked={isPinned}
                onChange={setIsPinned}
              />
            </div>
          </div>

          <TtlSelector
            preset={ttlPreset}
            customDate={customDate}
            onPresetChange={setTtlPreset}
            onCustomDateChange={setCustomDate}
          />

          <div className="flex gap-2.5 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={closeModal}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold transition hover:bg-zinc-500/20 disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold disabled:opacity-50"
            >
              {saving ? t("notes.uploadingAndSaving") : t("common.encryptAndSave")}
            </button>
          </div>
        </form>
      </IosModal>

      {/* iOS Fullscreen Decrypted Screenshot Lightbox */}
      <AnimatePresence>
        {lightbox && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={lightbox.filename}
            className="fixed inset-0 z-[75] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/75 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="relative z-10 flex max-h-[90dvh] max-w-[92vw] flex-col overflow-hidden rounded-[24px] bg-[#1C1C1E]/95 shadow-2xl ring-1 ring-white/15"
            >
              <div className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3 text-white">
                <span className="truncate text-xs font-semibold">
                  {lightbox.filename}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      triggerBrowserDownload(lightbox.blob, lightbox.filename)
                    }
                    className="inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-white transition hover:bg-white/25"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t("notes.downloadOriginalImg")}
                  </button>
                  <button
                    type="button"
                    onClick={closeLightbox}
                    aria-label={t("notes.closePreview")}
                    className="rounded-full bg-white/15 p-1.5 text-white transition hover:bg-white/25"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-center overflow-auto p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={lightbox.url}
                  alt={lightbox.filename}
                  className="max-h-[78dvh] max-w-full rounded-xl object-contain"
                />
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </AppShell>
  );
}

export default function NotesPage() {
  return (
    <Suspense fallback={null}>
      <NotesContent />
    </Suspense>
  );
}
