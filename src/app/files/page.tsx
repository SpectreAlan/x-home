"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  Archive,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileLock2,
  FolderArchive,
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
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
import {
  ARCHIVE_PASSWORD_LENGTH,
  OPAQUE_ZIP_ENTRY_NAME,
  generateArchivePassword,
} from "@/lib/crypto/file-crypto";
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type { DecryptedFile } from "@/lib/types";
import {
  MAX_UPLOAD_SIZE_BYTES,
  deleteFileRecord,
  downloadAndDecryptFile,
  downloadEncryptedFileZip,
  fetchFiles,
  formatFileSize,
  triggerBrowserDownload,
  updateFileMetadata,
  uploadEncryptedFile,
} from "@/lib/vault-service";

export default function FilesPage() {
  const { user, dek, isUnlocked } = useVault();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [files, setFiles] = useState<DecryptedFile[]>([]);
  const [loading, setLoading] = useState(true);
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
  const [downloading, setDownloading] = useState(false);
  const [dlStage, setDlStage] = useState("");
  const [dlPct, setDlPct] = useState(0);

  const loadFiles = useCallback(async () => {
    if (!dek) return;
    setLoading(true);
    try {
      const list = await fetchFiles(dek, user?.id);
      setFiles(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载文件失败", "error");
    } finally {
      setLoading(false);
    }
  }, [dek, user?.id, showToast]);

  useEffect(() => {
    if (isUnlocked) loadFiles();
  }, [isUnlocked, loadFiles]);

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

  const copyArchivePassword = async (pwd: string) => {
    try {
      await navigator.clipboard.writeText(pwd);
      showToast("已复制 12 位随机压缩包密码", "success");
    } catch {
      showToast("复制失败，请手动复制", "error");
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;
    if (!selectedFile) {
      showToast("请选择要备份的文件", "error");
      return;
    }
    if (selectedFile.size > MAX_UPLOAD_SIZE_BYTES) {
      showToast("单个文件不能超过 25 MB", "error");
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
      showToast("自定义销毁时间必须晚于当前时间", "error");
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
          .map((t) => t.trim())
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
      showToast("文件已使用 12 位随机密码加密并备份至 GitHub 仓库", "success");
      setUploadOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "上传失败", "error");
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
      showToast("自定义销毁时间必须晚于当前时间", "error");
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
            .map((t) => t.trim())
            .filter(Boolean),
        },
        { isPinned: editPinned, expiresAt, ownerUserId: user?.id }
      );
      setFiles((prev) => prev.map((x) => (x.id === editing.id ? updated : x)));
      showToast("文件信息已更新", "success");
      setEditing(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新失败", "error");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleTogglePin = async (f: DecryptedFile) => {
    if (!dek) return;
    try {
      const updated = await updateFileMetadata(dek, f.id, f.data, {
        isPinned: !f.isPinned,
        expiresAt: f.expiresAt,
        ownerUserId: user?.id,
      });
      setFiles((prev) => prev.map((x) => (x.id === f.id ? updated : x)));
      showToast(updated.isPinned ? "已置顶到首页常用区" : "已取消置顶", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleDelete = async (f: DecryptedFile) => {
    const ok = await confirm({
      title: "删除加密备份文件",
      itemName: f.data.originalName,
      description: "将同步从数据库与 GitHub 仓库永久移除该加密压缩包，无法恢复。",
      confirmText: "永久删除",
    });
    if (!ok) return;
    try {
      await deleteFileRecord(f.id);
      setFiles((prev) => prev.filter((x) => x.id !== f.id));
      showToast("已从数据库和 GitHub 仓库删除", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const handleDecryptDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!downloadingFile) return;
    const pwdToUse = downloadingFile.data.archivePassword || downloadPwd;
    if (!pwdToUse) {
      showToast("请输入该文件的压缩包密码", "error");
      return;
    }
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
        res.filename && res.filename !== OPAQUE_ZIP_ENTRY_NAME
          ? res.filename
          : downloadingFile.data.originalName;
      triggerBrowserDownload(res.blob, outFilename);
      showToast("解密成功，已开始保存文件", "success");
      setDownloadingFile(null);
      setDownloadPwd("");
      setShowDownloadPwd(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "解密下载失败", "error");
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadRawZip = async () => {
    if (!downloadingFile) return;
    setDownloading(true);
    try {
      setDlStage("正在拉取原始 AES-256 加密 ZIP...");
      setDlPct(20);
      const blob = await downloadEncryptedFileZip({
        fileId: downloadingFile.id,
        chunkCount: downloadingFile.chunkCount,
        onProgress: (p) => setDlPct(p),
      });
      triggerBrowserDownload(blob, `${downloadingFile.data.originalName}.zip`);
      showToast("已保存加密压缩包（可用 7-Zip/Keka 解压）", "success");
      setDownloadingFile(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "下载失败", "error");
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
          f.data.tags.some((t) => t.toLowerCase().includes(q))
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
              加密文件备份
            </h1>
            <button
              type="button"
              onClick={openUploadModal}
              className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              加密上传
            </button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            浏览器端压缩 + WinZip AES-256 加密 → GitHub API 备份 · 共 {files.length} 个文件
          </p>
        </header>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
          <input
            type="search"
            aria-label="搜索加密文件"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文件名、备注或标签..."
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
              <p className="text-sm font-semibold">暂无加密备份文件</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                上传前会自动生成 12 位随机密码并打成 AES-256 加密压缩包，服务器与 GitHub 仓库均无法看到明文和原文件名
              </p>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#34C759]/60" />
              <p className="text-sm font-semibold">未找到匹配的文件</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                当前搜索条件下没有符合的文件记录
              </p>
              <button
                type="button"
                onClick={() => setQuery("")}
                className="mt-4 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                清除搜索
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
                          原 {formatFileSize(f.data.originalSize)} · 密文{" "}
                          {formatFileSize(f.fileSize)}
                          {f.chunkCount > 1 ? ` · ${f.chunkCount}片` : ""}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleTogglePin(f)}
                      title={f.isPinned ? "取消常用置顶" : "置顶到首页常用区"}
                      aria-label={
                        f.isPinned
                          ? `取消置顶 ${f.data.originalName}`
                          : `置顶 ${f.data.originalName}`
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
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/12 px-2 py-0.5 text-[10px] font-semibold text-[#34C759]">
                      <Archive className="h-3 w-3" /> AES-256 ZIP
                    </span>
                    {f.data.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded-full bg-zinc-500/10 px-2 py-0.5 text-[11px] text-[var(--ios-subtext)]"
                      >
                        #{t}
                      </span>
                    ))}
                    <TtlBadge expiresAt={f.expiresAt} />
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[var(--ios-border)] pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setDownloadingFile(f);
                      setDownloadPwd(f.data.archivePassword || "");
                      setShowDownloadPwd(false);
                      setDlStage("");
                      setDlPct(0);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ios-tint)]/12 px-3 py-1.5 text-xs font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/20"
                  >
                    <Download className="h-3.5 w-3.5" /> 解密下载
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(f)}
                      title="编辑文件备注与时效"
                      aria-label={`编辑 ${f.data.originalName}`}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(f)}
                      title="删除文件"
                      aria-label={`删除 ${f.data.originalName}`}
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
        title="压缩加密并备份文件"
        subtitle="浏览器端 AES-256 ZIP 加密后再传输至 GitHub 仓库（支持最大 25MB）"
      >
        <form onSubmit={handleUpload} className="space-y-4">
          <div
            onClick={() => !uploading && fileInputRef.current?.click()}
            className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[var(--ios-border)] bg-zinc-500/5 px-4 py-6 text-center transition hover:border-[var(--ios-tint)]"
          >
            <UploadCloud className="mb-2 h-8 w-8 text-[var(--ios-tint)]" />
            {selectedFile ? (
              <div>
                <p className="text-sm font-semibold">{selectedFile.name}</p>
                <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                  {formatFileSize(selectedFile.size)} · 点击更换文件
                </p>
              </div>
            ) : (
              <div>
                <p className="text-sm font-semibold">点击选择本地文件</p>
                <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                  单文件上限 25 MB，自动压缩并按需分片加密上传
                </p>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
            />
          </div>

          <div className="space-y-2 rounded-2xl bg-[#34C759]/8 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="file-archive-password"
                className="flex items-center gap-1.5 text-xs font-semibold text-[#248A3D] dark:text-[#30D158]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                压缩包随机强密码（12 位大小写字母+数字）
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
                <RefreshCw className="h-3 w-3" /> 重新生成
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="file-archive-password"
                name="archivePassword"
                type={showUploadPwd ? "text" : "password"}
                readOnly
                value={archivePassword}
                className="ios-input flex-1 rounded-xl px-3.5 py-2 font-mono text-sm tracking-wider"
              />
              <button
                type="button"
                aria-label={showUploadPwd ? "隐藏压缩包密码" : "显示压缩包密码"}
                onClick={() => setShowUploadPwd((s) => !s)}
                className="rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
              >
                {showUploadPwd ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                aria-label="复制压缩包密码"
                onClick={() => void copyArchivePassword(archivePassword)}
                className="rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--ios-subtext)]">
              每次上传自动生成独立 12 位随机密码并随文件索引端到端加密存入个人保险库；ZIP 内部文件名已匿名化为 <code className="font-mono">payload.bin</code>，GitHub 侧无法看到原文件名。
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              文件备注（密文存库）
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：2026 合同扫描件 / SSH 私钥备份"
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              标签（空格或逗号分隔）
            </label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="证书, 备份"
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <span className="text-xs font-medium">置顶到首页常用区</span>
            <IosSwitch checked={isPinned} onChange={setIsPinned} />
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
                <span>{progressText || "处理中..."}</span>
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
              取消
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold"
            >
              {uploading ? "加密上传中..." : "开始压缩加密上传"}
            </button>
          </div>
        </form>
      </IosModal>

      {/* Edit Metadata Modal */}
      <IosModal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title="编辑文件备注与时效"
        subtitle={editing?.data.originalName}
      >
        <form onSubmit={handleSaveEdit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              备注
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
              标签
            </label>
            <input
              type="text"
              value={editTags}
              onChange={(e) => setEditTags(e.target.value)}
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>
          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <span className="text-xs font-medium">置顶到首页常用区</span>
            <IosSwitch checked={editPinned} onChange={setEditPinned} />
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
              onClick={() => setEditing(null)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold"
            >
              {savingEdit ? "保存中..." : "保存修改"}
            </button>
          </div>
        </form>
      </IosModal>

      {/* Decrypt & Download Modal */}
      <IosModal
        open={Boolean(downloadingFile)}
        onClose={() => !downloading && setDownloadingFile(null)}
        title="解密并下载文件"
        subtitle={downloadingFile?.data.originalName}
      >
        <form onSubmit={handleDecryptDownload} className="space-y-4">
          {downloadingFile?.data.archivePassword ? (
            <div className="space-y-2 rounded-2xl bg-zinc-500/8 p-3.5">
              <label
                htmlFor="file-stored-password"
                className="block text-xs font-medium text-[var(--ios-subtext)]"
              >
                该文件已使用 12 位随机强密码加密（已从你的保险库自动解密读取）
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="file-stored-password"
                  type={showDownloadPwd ? "text" : "password"}
                  readOnly
                  value={downloadingFile.data.archivePassword}
                  className="ios-input flex-1 rounded-xl px-3.5 py-2 font-mono text-sm tracking-wider"
                />
                <button
                  type="button"
                  aria-label={showDownloadPwd ? "隐藏密码" : "显示密码"}
                  onClick={() => setShowDownloadPwd((s) => !s)}
                  className="rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] hover:bg-zinc-500/20"
                >
                  {showDownloadPwd ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  aria-label="复制 12 位解压密码"
                  onClick={() =>
                    void copyArchivePassword(
                      downloadingFile.data.archivePassword!
                    )
                  }
                  className="rounded-xl bg-zinc-500/12 p-2 text-[var(--ios-subtext)] hover:bg-zinc-500/20"
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
            </div>
          ) : (
            <div>
              <label
                htmlFor="file-download-password"
                className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                请输入上传时设置的压缩包密码（历史文件）
              </label>
              <input
                id="file-download-password"
                name="downloadPassword"
                type="password"
                value={downloadPwd}
                onChange={(e) => setDownloadPwd(e.target.value)}
                placeholder="输入 AES-256 ZIP 解压密码"
                autoFocus
                className="ios-input w-full rounded-2xl px-4 py-3 text-sm"
              />
            </div>
          )}

          {downloading && (
            <div className="space-y-1.5 rounded-2xl bg-[#34C759]/10 p-3.5">
              <div className="flex justify-between text-xs font-medium text-[#34C759]">
                <span>{dlStage || "处理中..."}</span>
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
            {downloading ? "下载并解密中..." : "浏览器端解密并下载原文件"}
          </button>

          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadRawZip}
            className="w-full rounded-2xl bg-zinc-500/12 py-2.5 text-xs font-semibold text-[var(--ios-subtext)] transition hover:bg-zinc-500/20"
          >
            直接保存原始加密 .zip（可用 7-Zip / Keka 本地解压）
          </button>
        </form>
      </IosModal>
    </AppShell>
  );
}
