"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  Archive,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileLock2,
  FolderArchive,
  HardDrive,
  Infinity as InfinityIcon,
  KeyRound,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/components/providers/ConfirmProvider";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVaultData } from "@/components/providers/VaultDataProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  ARCHIVE_PASSWORD_LENGTH,
  LEGACY_OPAQUE_ZIP_ENTRY_NAMES,
  generateArchivePassword,
} from "@/lib/crypto/archive-password";
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type { DecryptedFile } from "@/lib/types";
import { useFieldErrors } from "@/lib/use-field-errors";
import {
  MAX_UPLOAD_SIZE_BYTES,
  deleteFileRecord,
  downloadAndDecryptFile,
  downloadEncryptedFileZip,
  formatFileSize,
  triggerBrowserDownload,
  updateFileMetadata,
  uploadEncryptedFile,
} from "@/lib/vault-service";

export default function FilesPage() {
  const { user, dek, isUnlocked } = useVault();
  const { files, filesQuota, filesLoaded, setFiles, refreshFiles } =
    useVaultData();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loading = !filesLoaded;
  const [query, setQuery] = useState("");

  // Upload modal state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [archivePassword, setArchivePassword] = useState("");
  const [showUploadPwd, setShowUploadPwd] = useState(false);
  const [note, setNote] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [uploading, setUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [pinningIds, setPinningIds] = useState<Set<string>>(() => new Set());
  const [progressText, setProgressText] = useState("");
  const [progressPct, setProgressPct] = useState(0);

  // Edit metadata modal state
  const [editing, setEditing] = useState<DecryptedFile | null>(null);
  const [editNote, setEditNote] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editPinned, setEditPinned] = useState(false);
  const [editTtlPreset, setEditTtlPreset] = useState<TtlPreset>("permanent");
  const [editCustomDate, setEditCustomDate] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Decrypt & download modal state
  const [downloadingFile, setDownloadingFile] = useState<DecryptedFile | null>(
    null
  );
  const [downloadPwd, setDownloadPwd] = useState("");
  const [showDownloadPwd, setShowDownloadPwd] = useState(false);
  const [copiedPwdTarget, setCopiedPwdTarget] = useState<
    "upload" | "download" | null
  >(null);
  const [downloading, setDownloading] = useState(false);
  const [dlStage, setDlStage] = useState("");
  const [dlPct, setDlPct] = useState(0);
  const { markInvalid, clearFieldError, fieldErrorClass } =
    useFieldErrors<"downloadPwd">();

  useEffect(() => {
    if (isUnlocked) {
      refreshFiles({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : t("files.loadFailed"),
          "error"
        );
      });
    }
  }, [isUnlocked, refreshFiles, showToast, t]);

  const openUploadModal = () => {
    setSelectedFile(null);
    setArchivePassword(generateArchivePassword(ARCHIVE_PASSWORD_LENGTH));
    setShowUploadPwd(false);
    setNote("");
    setTagsText("");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setProgressText("");
    setProgressPct(0);
    setUploadOpen(true);
  };

  const copyArchivePassword = async (
    pwd: string,
    target: "upload" | "download",
    anchorEl?: HTMLElement | null
  ) => {
    const ok = await copyTextToClipboard(pwd, anchorEl);
    if (ok) {
      setCopiedPwdTarget(target);
      window.setTimeout(() => {
        setCopiedPwdTarget((prev) => (prev === target ? null : prev));
      }, 1800);
      showToast(t("files.copiedArchivePwd"), "success");
    } else {
      showToast(t("common.copyFailed"), "error");
    }
  };

  const handlePickFile = (file: File | null | undefined) => {
    if (!file) return;
    if (file.size <= 0) {
      showToast(t("files.emptyFileErr"), "error");
      return;
    }
    if (file.size > MAX_UPLOAD_SIZE_BYTES) {
      showToast(t("files.fileTooLargeErr"), "error");
      return;
    }
    setSelectedFile(file);
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;
    if (!selectedFile) {
      showToast(t("files.selectFileErr"), "error");
      return;
    }
    if (selectedFile.size <= 0) {
      showToast(t("files.emptyFileErr"), "error");
      return;
    }
    if (selectedFile.size > MAX_UPLOAD_SIZE_BYTES) {
      showToast(t("files.fileTooLargeErr"), "error");
      return;
    }
    const effectivePwd =
      archivePassword.length >= ARCHIVE_PASSWORD_LENGTH
        ? archivePassword
        : generateArchivePassword(ARCHIVE_PASSWORD_LENGTH);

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

    setUploading(true);
    try {
      const created = await uploadEncryptedFile({
        dek,
        file: selectedFile,
        archivePassword: effectivePwd,
        note: note.trim(),
        tags: tagsText
          .split(/[,，\s]+/)
          .map((tag) => tag.trim())
          .filter(Boolean),
        isPinned,
        expiresAt,
        ownerUserId: user?.id,
        onStage: (stage, pct) => {
          setProgressText(stage);
          setProgressPct(pct);
        },
      });
      setFiles((prev) => [created, ...prev]);
      void refreshFiles({ force: true, silent: true });
      showToast(t("files.uploadedToast"), "success");
      setUploadOpen(false);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("files.uploadFailed"),
        "error"
      );
    } finally {
      setUploading(false);
    }
  };

  const openEditModal = (f: DecryptedFile) => {
    setEditing(f);
    setEditNote(f.data.note || "");
    setEditTags(f.data.tags.join(", "));
    setEditPinned(f.isPinned);
    if (f.expiresAt) {
      setEditTtlPreset("custom");
      const localDt = new Date(
        new Date(f.expiresAt).getTime() - new Date().getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(0, 16);
      setEditCustomDate(localDt);
    } else {
      setEditTtlPreset("permanent");
      setEditCustomDate("");
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek || !editing) return;
    const expiresAt = computeExpiresAt(
      editTtlPreset,
      editCustomDate ? new Date(editCustomDate).toISOString() : null
    );
    if (
      editTtlPreset === "custom" &&
      (!expiresAt || new Date(expiresAt) <= new Date())
    ) {
      showToast(t("common.customTtlMustBeFuture"), "error");
      return;
    }

    setSavingEdit(true);
    try {
      const updated = await updateFileMetadata(
        dek,
        editing.id,
        {
          ...editing.data,
          note: editNote.trim(),
          tags: editTags
            .split(/[,，\s]+/)
            .map((tag) => tag.trim())
            .filter(Boolean),
        },
        { isPinned: editPinned, expiresAt, ownerUserId: user?.id }
      );
      setFiles((prev) => prev.map((x) => (x.id === editing.id ? updated : x)));
      showToast(t("files.updatedToast"), "success");
      setEditing(null);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.updateFailed"),
        "error"
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleTogglePin = async (f: DecryptedFile) => {
    if (!dek || pinningIds.has(f.id)) return;
    setPinningIds((prev) => {
      const next = new Set(prev);
      next.add(f.id);
      return next;
    });
    try {
      const updated = await updateFileMetadata(dek, f.id, f.data, {
        isPinned: !f.isPinned,
        expiresAt: f.expiresAt,
        ownerUserId: user?.id,
      });
      setFiles((prev) => prev.map((x) => (x.id === f.id ? updated : x)));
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
        next.delete(f.id);
        return next;
      });
    }
  };

  const handleDelete = async (f: DecryptedFile) => {
    const ok = await confirm({
      title: t("files.deleteModalTitle"),
      itemName: f.data.originalName,
      description: t("files.deleteDesc"),
      confirmText: t("common.permanentDelete"),
    });
    if (!ok) return;
    try {
      await deleteFileRecord(f.id);
      setFiles((prev) => prev.filter((x) => x.id !== f.id));
      void refreshFiles({ force: true, silent: true });
      showToast(t("files.deletedToast"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.deleteFailed"),
        "error"
      );
    }
  };

  const handleDecryptDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!downloadingFile) return;
    const pwdToUse = downloadingFile.data.archivePassword || downloadPwd;
    if (!pwdToUse) {
      markInvalid("downloadPwd");
      showToast(t("files.enterArchivePwd"), "error");
      return;
    }
    clearFieldError("downloadPwd");
    setDownloading(true);
    try {
      const res = await downloadAndDecryptFile({
        fileId: downloadingFile.id,
        chunkCount: downloadingFile.chunkCount,
        archivePassword: pwdToUse,
        onProgress: (stage, pct) => {
          setDlStage(stage);
          setDlPct(pct);
        },
      });
      const outFilename =
        res.filename && !LEGACY_OPAQUE_ZIP_ENTRY_NAMES.has(res.filename)
          ? res.filename
          : downloadingFile.data.originalName;
      triggerBrowserDownload(res.blob, outFilename);
      showToast(t("files.decryptedToast"), "success");
      setDownloadingFile(null);
      setDownloadPwd("");
      setShowDownloadPwd(false);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("files.decryptFailed"),
        "error"
      );
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadRawZip = async () => {
    if (!downloadingFile) return;
    setDownloading(true);
    try {
      setDlStage(t("files.fetchingRawZip"));
      setDlPct(20);
      const blob = await downloadEncryptedFileZip({
        fileId: downloadingFile.id,
        chunkCount: downloadingFile.chunkCount,
        onProgress: (p) => setDlPct(p),
      });
      triggerBrowserDownload(blob, `${downloadingFile.data.originalName}.zip`);
      showToast(t("files.rawZipSavedToast"), "success");
      setDownloadingFile(null);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("files.downloadFailed"),
        "error"
      );
    } finally {
      setDownloading(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files
      .filter((f) => {
        if (!q) return true;
        return (
          f.data.originalName.toLowerCase().includes(q) ||
          f.data.note.toLowerCase().includes(q) ||
          f.data.tags.some((tag) => tag.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned));
  }, [files, query]);

  return (
    <AppShell>
      <div className="space-y-5">
        <header className="space-y-1">
          <div className="flex items-center justify-between gap-3">
            <h1 className="truncate text-2xl font-bold tracking-tight sm:text-3xl">
              {t("files.title")}
            </h1>
            <button
              type="button"
              onClick={openUploadModal}
              className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              {t("files.uploadBtn")}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            {t("files.subtitle", { count: files.length })}
          </p>
        </header>

        {/* Personal Storage Quota Card */}
        {filesQuota && (
          <div className="ios-card flex flex-col gap-2.5 rounded-[20px] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--ios-tint)]/12 text-[var(--ios-tint)]">
                <HardDrive className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold">
                    {t("files.quotaTitle")}
                  </span>
                  <span className="text-[11px] text-[var(--ios-subtext)]">
                    · {t("files.quotaIncludesAttachments")}
                  </span>
                </div>
                {filesQuota.maxQuotaBytes === null ? (
                  <p className="mt-0.5 text-[11px] text-[var(--ios-subtext)]">
                    {t("files.quotaUnlimitedNote")}
                  </p>
                ) : null}
              </div>
            </div>

            {filesQuota.maxQuotaBytes === null ? (
              <div className="flex items-center gap-1.5 font-mono text-xs text-[var(--ios-subtext)]">
                <span>{formatFileSize(filesQuota.usedBytes)} /</span>
                <span className="inline-flex items-center gap-0.5 rounded-full bg-[#34C759]/14 px-2 py-0.5 font-sans text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                  <InfinityIcon className="h-3 w-3" />
                  {t("admin.quotaUnlimitedBadge")}
                </span>
              </div>
            ) : (
              (() => {
                const pct = Math.min(
                  100,
                  Math.round(
                    (filesQuota.usedBytes / Math.max(1, filesQuota.maxQuotaBytes)) *
                      100
                  )
                );
                return (
                  <div className="w-full space-y-1 sm:w-64">
                    <div className="flex items-center justify-between font-mono text-[11px] text-[var(--ios-subtext)]">
                      <span>
                        {formatFileSize(filesQuota.usedBytes)} /{" "}
                        {formatFileSize(filesQuota.maxQuotaBytes)}
                      </span>
                      <span
                        className={
                          pct >= 85
                            ? "font-semibold text-[#FF3B30]"
                            : pct >= 60
                              ? "font-semibold text-[#FF9500]"
                              : ""
                        }
                      >
                        {pct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-500/15">
                      <div
                        className={`h-full rounded-full transition-all ${
                          pct >= 85
                            ? "bg-[#FF3B30]"
                            : pct >= 60
                              ? "bg-[#FF9500]"
                              : "bg-[var(--ios-tint)]"
                        }`}
                        style={{
                          width: `${Math.max(pct, filesQuota.usedBytes > 0 ? 2 : 0)}%`,
                        }}
                      />
                    </div>
                  </div>
                );
              })()
            )}
          </div>
        )}

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
          <input
            type="search"
            aria-label={t("files.searchAria")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("files.searchPlaceholder")}
            className="ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm"
          />
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="ios-card h-40 animate-pulse rounded-[22px]"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          files.length === 0 ? (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <FolderArchive className="mb-3 h-10 w-10 text-[#34C759]/60" />
              <p className="text-sm font-semibold">{t("files.emptyTitle")}</p>
              <p className="mt-1 max-w-md text-xs text-[var(--ios-subtext)]">
                {t("files.emptyDesc")}
              </p>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#34C759]/60" />
              <p className="text-sm font-semibold">{t("files.noMatchTitle")}</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                {t("files.noMatchDesc")}
              </p>
              <button
                type="button"
                onClick={() => setQuery("")}
                className="mt-4 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                {t("common.clearSearch")}
              </button>
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((f) => (
              <motion.article
                key={f.id}
                layout
                className="ios-card flex flex-col justify-between rounded-[22px] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-[#34C759]/14 text-[#34C759]">
                        <FileLock2 className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <h3
                          className="truncate text-[15px] font-bold"
                          title={f.data.originalName}
                        >
                          {f.data.originalName}
                        </h3>
                        <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                          {t("files.sizeInfo", {
                            orig: formatFileSize(f.data.originalSize),
                            enc: formatFileSize(f.fileSize),
                            chunks:
                              f.chunkCount > 1
                                ? t("files.chunksSuffix", {
                                    count: f.chunkCount,
                                  })
                                : "",
                          })}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleTogglePin(f)}
                      title={
                        f.isPinned ? t("common.unpin") : t("common.pinToHome")
                      }
                      aria-label={
                        f.isPinned
                          ? t("files.unpinAria", { name: f.data.originalName })
                          : t("files.pinAria", { name: f.data.originalName })
                      }
                      className={`shrink-0 rounded-full p-1.5 transition ${
                        f.isPinned
                          ? "bg-[#FF9500]/15 text-[#FF9500]"
                          : "text-[var(--ios-subtext)] hover:bg-zinc-500/12"
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {f.data.note && (
                    <p className="mt-2.5 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                      {f.data.note}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/12 px-2 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                      <Archive className="h-3 w-3" /> AES-256 ZIP
                    </span>
                    {f.data.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-zinc-500/10 px-2 py-0.5 text-[11px] text-[var(--ios-subtext)]"
                      >
                        #{tag}
                      </span>
                    ))}
                    <TtlBadge expiresAt={f.expiresAt} />
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[var(--ios-border)] pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      clearFieldError("downloadPwd");
                      setDownloadingFile(f);
                      setDownloadPwd(f.data.archivePassword || "");
                      setShowDownloadPwd(false);
                      setDlStage("");
                      setDlPct(0);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ios-tint)]/12 px-3 py-1.5 text-xs font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/20"
                  >
                    <Download className="h-3.5 w-3.5" />{" "}
                    {t("home.decryptDownload")}
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(f)}
                      title={t("files.editTitle")}
                      aria-label={t("files.editAria", {
                        name: f.data.originalName,
                      })}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(f)}
                      title={t("files.deleteTitle")}
                      aria-label={t("files.deleteAria", {
                        name: f.data.originalName,
                      })}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] hover:bg-[#FF3B30]/12 hover:text-[#FF3B30]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </motion.article>
            ))}
          </div>
        )}
      </div>

      {/* Upload Modal */}
      <IosModal
        open={uploadOpen}
        onClose={() => !uploading && setUploadOpen(false)}
        disableClose={uploading}
        title={t("files.uploadModalTitle")}
        subtitle={t("files.uploadModalSubtitle")}
      >
        <form onSubmit={handleUpload} className="space-y-4">
          <div
            onClick={() => !uploading && fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              if (!uploading) setIsDragOver(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setIsDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOver(false);
              if (uploading) return;
              handlePickFile(e.dataTransfer?.files?.[0]);
            }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-6 text-center transition ${
              isDragOver
                ? "border-[var(--ios-tint)] bg-[var(--ios-tint)]/8"
                : "border-[var(--ios-border)] bg-zinc-500/5 hover:border-[var(--ios-tint)]"
            }`}
          >
            <UploadCloud className="mb-2 h-8 w-8 text-[var(--ios-tint)]" />
            {selectedFile ? (
              <div>
                <p className="text-sm font-semibold">{selectedFile.name}</p>
                <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                  {t("files.replaceFileHint", {
                    size: formatFileSize(selectedFile.size),
                  })}
                </p>
              </div>
            ) : (
              <div>
                <p className="text-sm font-semibold">
                  {t("files.chooseFileTitle")}
                </p>
                <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                  {t("files.chooseFileDesc")}
                </p>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                handlePickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>

          <div className="space-y-2 rounded-2xl bg-[#34C759]/8 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="file-archive-password"
                className="flex items-center gap-1.5 text-xs font-semibold text-[#248A3D] dark:text-[#30D158]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t("files.archivePwdLabel")}
              </label>
              <button
                type="button"
                disabled={uploading}
                onClick={() =>
                  setArchivePassword(
                    generateArchivePassword(ARCHIVE_PASSWORD_LENGTH)
                  )
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ios-tint)] hover:underline disabled:opacity-50"
              >
                <RefreshCw className="h-3 w-3" /> {t("files.regenerate")}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="file-archive-password"
                name="archivePassword"
                type={showUploadPwd ? "text" : "password"}
                readOnly
                value={archivePassword}
                className="ios-input min-w-0 flex-1 rounded-xl px-3.5 py-2 font-mono text-sm tracking-wider"
              />
              <button
                type="button"
                aria-label={
                  showUploadPwd
                    ? t("files.hideArchivePwd")
                    : t("files.showArchivePwd")
                }
                onClick={() => setShowUploadPwd((s) => !s)}
                className="shrink-0 cursor-pointer rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
              >
                {showUploadPwd ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                aria-label={t("files.copyArchivePwd")}
                onClick={(e) =>
                  void copyArchivePassword(
                    archivePassword,
                    "upload",
                    e.currentTarget
                  )
                }
                className="shrink-0 cursor-pointer rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
              >
                {copiedPwdTarget === "upload" ? (
                  <Check className="h-4 w-4 text-[#34C759]" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--ios-subtext)]">
              {t("files.archivePwdDesc")}
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("files.noteLabel")}
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("files.notePlaceholder")}
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("files.tagsLabel")}
            </label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder={t("files.tagsPlaceholder")}
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <span className="text-xs font-medium">{t("common.pinToHome")}</span>
            <IosSwitch
              checked={isPinned}
              onChange={setIsPinned}
              ariaLabel={t("common.pinToHome")}
            />
          </div>

          <TtlSelector
            preset={ttlPreset}
            customDate={customDate}
            onPresetChange={setTtlPreset}
            onCustomDateChange={setCustomDate}
          />

          {uploading && (
            <div className="space-y-1.5 rounded-2xl bg-[var(--ios-tint)]/10 p-3.5">
              <div className="flex justify-between text-xs font-medium text-[var(--ios-tint)]">
                <span>{progressText || t("common.processing")}</span>
                <span>{progressPct}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-zinc-500/20">
                <div
                  className="h-full rounded-full bg-[var(--ios-tint)] transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex gap-2.5 pt-1">
            <button
              type="button"
              disabled={uploading}
              onClick={() => setUploadOpen(false)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold"
            >
              {uploading
                ? t("files.uploadingBtn")
                : t("files.startUploadBtn")}
            </button>
          </div>
        </form>
      </IosModal>

      {/* Edit Metadata Modal */}
      <IosModal
        open={Boolean(editing)}
        onClose={() => !savingEdit && setEditing(null)}
        disableClose={savingEdit}
        title={t("files.editTitle")}
        subtitle={editing?.data.originalName}
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("common.note")}
            </label>
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("common.tags")}
            </label>
            <input
              type="text"
              value={editTags}
              onChange={(e) => setEditTags(e.target.value)}
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>
          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <span className="text-xs font-medium">{t("common.pinToHome")}</span>
            <IosSwitch
              checked={editPinned}
              onChange={setEditPinned}
              ariaLabel={t("common.pinToHome")}
            />
          </div>
          <TtlSelector
            preset={editTtlPreset}
            customDate={editCustomDate}
            onPresetChange={setEditTtlPreset}
            onCustomDateChange={setEditCustomDate}
          />
          <div className="flex gap-2.5 pt-2">
            <button
              type="button"
              disabled={savingEdit}
              onClick={() => setEditing(null)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold"
            >
              {savingEdit ? t("common.saving") : t("common.saveChanges")}
            </button>
          </div>
        </form>
      </IosModal>

      {/* Decrypt & Download Modal */}
      <IosModal
        open={Boolean(downloadingFile)}
        onClose={() => !downloading && setDownloadingFile(null)}
        title={t("files.decryptModalTitle")}
        subtitle={downloadingFile?.data.originalName}
      >
        <form onSubmit={handleDecryptDownload} className="space-y-4">
          {downloadingFile?.data.archivePassword ? (
            <div className="space-y-2 rounded-2xl bg-zinc-500/8 p-3.5">
              <label
                htmlFor="file-stored-password"
                className="block text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("files.storedPwdLabel")}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="file-stored-password"
                  type={showDownloadPwd ? "text" : "password"}
                  readOnly
                  value={downloadingFile.data.archivePassword}
                  className="ios-input min-w-0 flex-1 rounded-xl px-3.5 py-2 font-mono text-sm tracking-wider"
                />
                <button
                  type="button"
                  aria-label={
                    showDownloadPwd
                      ? t("bookmarks.hidePassword")
                      : t("bookmarks.showPassword")
                  }
                  onClick={() => setShowDownloadPwd((s) => !s)}
                  className="shrink-0 cursor-pointer rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
                >
                  {showDownloadPwd ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={t("files.copy12PwdAria")}
                  onClick={(e) =>
                    void copyArchivePassword(
                      downloadingFile.data.archivePassword!,
                      "download",
                      e.currentTarget
                    )
                  }
                  className="shrink-0 cursor-pointer rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
                >
                  {copiedPwdTarget === "download" ? (
                    <Check className="h-4 w-4 text-[#34C759]" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div>
              <label
                htmlFor="file-download-password"
                className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("files.legacyPwdLabel")}
              </label>
              <input
                id="file-download-password"
                name="downloadPassword"
                type="password"
                value={downloadPwd}
                onFocus={() => clearFieldError("downloadPwd")}
                onChange={(e) => setDownloadPwd(e.target.value)}
                placeholder={t("files.legacyPwdPlaceholder")}
                autoFocus
                className={`ios-input w-full rounded-2xl px-4 py-3 text-sm ${fieldErrorClass("downloadPwd")}`}
              />
            </div>
          )}

          {downloading && (
            <div className="space-y-1.5 rounded-2xl bg-[#34C759]/10 p-3.5">
              <div className="flex justify-between text-xs font-medium text-[#34C759]">
                <span>{dlStage || t("common.processing")}</span>
                <span>{dlPct}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-zinc-500/20">
                <div
                  className="h-full rounded-full bg-[#34C759] transition-all duration-300"
                  style={{ width: `${dlPct}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={downloading}
            className="ios-btn-primary w-full rounded-2xl py-3 text-sm font-semibold"
          >
            {downloading
              ? t("files.downloadingAndDecrypting")
              : t("files.decryptAndDownloadBtn")}
          </button>

          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadRawZip}
            className="w-full rounded-2xl bg-zinc-500/12 py-2.5 text-xs font-semibold text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
          >
            {t("files.downloadRawZipBtn")}
          </button>

          <p className="px-1 text-[11px] leading-relaxed text-[var(--ios-subtext)]">
            {t("files.rawZipPayloadHint", {
              name: downloadingFile?.data.originalName || "",
            })}
          </p>
        </form>
      </IosModal>
    </AppShell>
  );
}
