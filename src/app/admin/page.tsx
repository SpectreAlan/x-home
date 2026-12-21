"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Copy,
  Download,
  FolderArchive,
  Globe,
  RefreshCw,
  Shield,
  ShieldCheck,
  StickyNote,
  Trash2,
  UserCheck,
  UserX,
  Users,
  Eye,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/components/providers/ConfirmProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TotpCodeDisplay } from "@/components/ui/TotpCodeDisplay";
import { TtlBadge } from "@/components/ui/TtlSelector";
import { securePost } from "@/lib/api-client";
import {
  formatReminderDateTime,
  formatRepeatLabel,
} from "@/lib/reminder-schedule";
import type {
  AdminUserSummary,
  DecryptedBookmark,
  DecryptedFile,
  DecryptedNote,
  DecryptedReminder,
  DecryptedTotp,
  EncryptedFileDto,
  EncryptedRecordDto,
  EncryptedReminderDto,
} from "@/lib/types";
import {
  decryptBookmarksList,
  decryptFilesList,
  decryptNotesList,
  decryptRemindersList,
  decryptTotpList,
  deleteBookmark,
  deleteFileRecord,
  deleteNote,
  deleteReminder,
  deleteTotpEntry,
  downloadEncryptedFileZip,
  formatFileSize,
  triggerBrowserDownload,
} from "@/lib/vault-service";

export default function AdminPage() {
  const { user, isUnlocked, unwrapTargetUserDek } = useVault();
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  const [loading, setLoading] = useState(true);
  const [registrationEnabled, setRegistrationEnabled] = useState(true);
  const [togglingReg, setTogglingReg] = useState(false);
  const [usersList, setUsersList] = useState<AdminUserSummary[]>([]);

  // User Vault Inspector modal
  const [inspectTarget, setInspectTarget] = useState<AdminUserSummary | null>(
    null
  );
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectTab, setInspectTab] = useState<
    "notes" | "bookmarks" | "totps" | "reminders" | "files"
  >("notes");
  const [targetNotes, setTargetNotes] = useState<DecryptedNote[]>([]);
  const [targetBookmarks, setTargetBookmarks] = useState<DecryptedBookmark[]>(
    []
  );
  const [targetTotps, setTargetTotps] = useState<DecryptedTotp[]>([]);
  const [targetReminders, setTargetReminders] = useState<DecryptedReminder[]>(
    []
  );
  const [targetFiles, setTargetFiles] = useState<DecryptedFile[]>([]);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(
    null
  );
  const [confirmUsername, setConfirmUsername] = useState("");
  const [deletingUser, setDeletingUser] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await securePost<{
        registrationEnabled: boolean;
        users: AdminUserSummary[];
      }>("/api/admin", { action: "overview" });
      setRegistrationEnabled(res.registrationEnabled);
      setUsersList(res.users);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载管理面板失败", "error");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (isUnlocked && user?.role === "admin") {
      loadOverview();
    }
  }, [isUnlocked, user?.role, loadOverview]);

  const handleToggleRegistration = async (next: boolean) => {
    setTogglingReg(true);
    try {
      await securePost("/api/admin", {
        action: "toggle-registration",
        enabled: next,
      });
      setRegistrationEnabled(next);
      showToast(next ? "已开启新用户注册通道" : "已关闭新用户注册通道", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setTogglingReg(false);
    }
  };

  const handleToggleUserActive = async (target: AdminUserSummary) => {
    try {
      await securePost("/api/admin", {
        action: "toggle-user-active",
        userId: target.id,
        isActive: !target.isActive,
      });
      setUsersList((prev) =>
        prev.map((u) =>
          u.id === target.id ? { ...u, isActive: !u.isActive } : u
        )
      );
      showToast(
        !target.isActive ? `已恢复用户 ${target.username}` : `已停用用户 ${target.username}`,
        "info"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleOpenInspector = async (target: AdminUserSummary) => {
    setInspectTarget(target);
    setInspectTab("notes");
    setInspectLoading(true);
    setTargetNotes([]);
    setTargetBookmarks([]);
    setTargetTotps([]);
    setTargetReminders([]);
    setTargetFiles([]);

    try {
      const res = await securePost<{
        user: { dekWrappedAdmin: string };
        notes: EncryptedRecordDto[];
        bookmarks: EncryptedRecordDto[];
        totps: EncryptedRecordDto[];
        reminders: EncryptedReminderDto[];
        files: EncryptedFileDto[];
      }>("/api/admin", {
        action: "user-vault",
        userId: target.id,
      });

      const targetDek = await unwrapTargetUserDek(res.user.dekWrappedAdmin);
      const [n, b, t, r, f] = await Promise.all([
        decryptNotesList(res.notes, targetDek, target.id),
        decryptBookmarksList(res.bookmarks, targetDek, target.id),
        decryptTotpList(res.totps || [], targetDek, target.id),
        decryptRemindersList(res.reminders || [], targetDek, target.id),
        decryptFilesList(res.files, targetDek, target.id),
      ]);
      setTargetNotes(n);
      setTargetBookmarks(b);
      setTargetTotps(t);
      setTargetReminders(r);
      setTargetFiles(f);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "解包用户资料失败",
        "error"
      );
    } finally {
      setInspectLoading(false);
    }
  };

  const handleDeleteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    if (confirmUsername.trim() !== deleteTarget.username) {
      showToast("输入的用户名不匹配", "error");
      return;
    }
    setDeletingUser(true);
    try {
      const res = await securePost<{ purgedFiles: number }>("/api/admin", {
        action: "delete-user",
        userId: deleteTarget.id,
      });
      setUsersList((prev) => prev.filter((u) => u.id !== deleteTarget.id));
      showToast(
        `已删除账号 ${deleteTarget.username}，并同步清理 ${res.purgedFiles} 个 GitHub 文件与全部资料`,
        "success"
      );
      setDeleteTarget(null);
      setConfirmUsername("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    } finally {
      setDeletingUser(false);
    }
  };

  const handleAdminDeleteNote = async (id: string) => {
    if (!inspectTarget) return;
    const target = targetNotes.find((n) => n.id === id);
    const ok = await confirm({
      title: "删除用户便签",
      itemName: target?.data.title || "无标题便签",
      description: `将永久删除用户「${inspectTarget.username}」的这条便签，无法恢复。`,
      confirmText: "删除",
    });
    if (!ok) return;
    try {
      await deleteNote(id, inspectTarget.id);
      setTargetNotes((prev) => prev.filter((n) => n.id !== id));
      setUsersList((prev) =>
        prev.map((u) =>
          u.id === inspectTarget.id
            ? { ...u, noteCount: Math.max(0, u.noteCount - 1) }
            : u
        )
      );
      showToast("已删除便签", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const handleAdminDeleteBookmark = async (id: string) => {
    if (!inspectTarget) return;
    const target = targetBookmarks.find((b) => b.id === id);
    const ok = await confirm({
      title: "删除用户收藏网站",
      itemName: target?.data.title,
      description: `将永久删除用户「${inspectTarget.username}」的这条网站收藏及密码，无法恢复。`,
      confirmText: "删除",
    });
    if (!ok) return;
    try {
      await deleteBookmark(id, inspectTarget.id);
      setTargetBookmarks((prev) => prev.filter((b) => b.id !== id));
      setUsersList((prev) =>
        prev.map((u) =>
          u.id === inspectTarget.id
            ? { ...u, bookmarkCount: Math.max(0, u.bookmarkCount - 1) }
            : u
        )
      );
      showToast("已删除收藏网站", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const handleAdminDeleteTotp = async (id: string) => {
    if (!inspectTarget) return;
    const target = targetTotps.find((t) => t.id === id);
    const ok = await confirm({
      title: "删除用户 2FA 令牌",
      itemName: target?.data.issuer,
      description: `将永久删除用户「${inspectTarget.username}」的这个 2FA 令牌密钥，无法恢复。`,
      confirmText: "删除",
    });
    if (!ok) return;
    try {
      await deleteTotpEntry(id, inspectTarget.id);
      setTargetTotps((prev) => prev.filter((t) => t.id !== id));
      setUsersList((prev) =>
        prev.map((u) =>
          u.id === inspectTarget.id
            ? { ...u, totpCount: Math.max(0, u.totpCount - 1) }
            : u
        )
      );
      showToast("已删除 2FA 令牌", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const handleAdminDeleteReminder = async (id: string) => {
    if (!inspectTarget) return;
    const target = targetReminders.find((r) => r.id === id);
    const ok = await confirm({
      title: "删除用户提醒事项",
      itemName: target?.data.title,
      description: `将永久删除用户「${inspectTarget.username}」的这条提醒事项，无法恢复。`,
      confirmText: "删除",
    });
    if (!ok) return;
    try {
      await deleteReminder(id, inspectTarget.id);
      setTargetReminders((prev) => prev.filter((r) => r.id !== id));
      setUsersList((prev) =>
        prev.map((u) =>
          u.id === inspectTarget.id
            ? { ...u, reminderCount: Math.max(0, (u.reminderCount ?? 0) - 1) }
            : u
        )
      );
      showToast("已删除提醒事项", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const handleAdminDeleteFile = async (f: DecryptedFile) => {
    if (!inspectTarget) return;
    const ok = await confirm({
      title: "删除用户加密文件",
      itemName: f.data.originalName,
      description: `将永久删除用户「${inspectTarget.username}」的该文件，并同步从 GitHub 仓库移除。`,
      confirmText: "永久删除",
    });
    if (!ok) return;
    try {
      await deleteFileRecord(f.id, inspectTarget.id);
      setTargetFiles((prev) => prev.filter((x) => x.id !== f.id));
      setUsersList((prev) =>
        prev.map((u) =>
          u.id === inspectTarget.id
            ? {
                ...u,
                fileCount: Math.max(0, u.fileCount - 1),
                totalFileSize: Math.max(0, u.totalFileSize - f.fileSize),
              }
            : u
        )
      );
      showToast("已删除文件与 GitHub 备份", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  if (user && user.role !== "admin") {
    return (
      <AppShell>
        <div className="ios-card rounded-[24px] p-10 text-center">
          <p className="text-sm font-semibold text-[#FF3B30]">
            仅管理员账户（xHome）可访问此页面
          </p>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="space-y-6">
        <header className="flex items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight sm:text-3xl">
              <Shield className="h-6 w-6 text-[#FF3B30]" />
              管理员控制台
            </h1>
            <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
              超级管理员 {user?.username} · 支持开关注册通道、解密管理所有用户资料与级联删号
            </p>
          </div>
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-500/12 hover:bg-zinc-500/20"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </header>

        {/* Registration Control Card */}
        <section className="ios-card flex items-center justify-between gap-4 rounded-[24px] p-5">
          <div>
            <h2 className="text-base font-bold">开放新用户注册通道</h2>
            <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
              关闭后，外部访问注册页将被拦截，仅现有用户可登录使用。
            </p>
          </div>
          <IosSwitch
            checked={registrationEnabled}
            onChange={handleToggleRegistration}
            disabled={togglingReg}
          />
        </section>

        {/* Users Management List */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-[17px] font-bold">
              <Users className="h-4 w-4 text-[var(--ios-tint)]" />
              用户与资料管理（共 {usersList.length} 位用户）
            </h2>
          </div>

          {loading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div
                  key={i}
                  className="ios-card h-24 animate-pulse rounded-[22px]"
                />
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {usersList.map((u) => (
                <div
                  key={u.id}
                  className="ios-card flex flex-col justify-between gap-4 rounded-[22px] p-4 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-bold">{u.username}</span>
                      {u.role === "admin" && (
                        <span className="rounded-full bg-[#FF3B30]/12 px-2 py-0.5 text-[10px] font-semibold text-[#FF3B30]">
                          超级管理员
                        </span>
                      )}
                      {!u.isActive && (
                        <span className="rounded-full bg-zinc-500/20 px-2 py-0.5 text-[10px] font-semibold text-[var(--ios-subtext)]">
                          已停用
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--ios-subtext)]">
                      <span>便签 {u.noteCount}</span>
                      <span>网站 {u.bookmarkCount}</span>
                      <span>2FA {u.totpCount ?? 0}</span>
                      <span>提醒 {u.reminderCount ?? 0}</span>
                      <span>
                        文件 {u.fileCount} ({formatFileSize(u.totalFileSize)})
                      </span>
                      <span>
                        注册于 {new Date(u.createdAt).toLocaleDateString("zh-CN")}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenInspector(u)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ios-tint)]/12 px-3.5 py-2 text-xs font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/20"
                    >
                      <Eye className="h-3.5 w-3.5" /> 管理全部资料
                    </button>

                    {u.role !== "admin" && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleToggleUserActive(u)}
                          className="inline-flex items-center gap-1 rounded-full bg-zinc-500/12 px-3 py-2 text-xs font-semibold transition hover:bg-zinc-500/20"
                        >
                          {u.isActive ? (
                            <>
                              <UserX className="h-3.5 w-3.5 text-[#FF9500]" /> 停用
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3.5 w-3.5 text-[#34C759]" /> 启用
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteTarget(u);
                            setConfirmUsername("");
                          }}
                          className="inline-flex items-center gap-1 rounded-full bg-[#FF3B30]/12 px-3 py-2 text-xs font-semibold text-[#FF3B30] transition hover:bg-[#FF3B30]/20"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> 删除账号
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Inspect & Manage User Vault Modal */}
      <IosModal
        open={Boolean(inspectTarget)}
        onClose={() => setInspectTarget(null)}
        title={`资料管理：${inspectTarget?.username || ""}`}
        subtitle="已使用管理员私钥在本地解包该用户信封密钥并解密全部资料"
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-5 gap-1.5 rounded-2xl bg-zinc-500/10 p-1">
            {(
              [
                { key: "notes", label: `便签 (${targetNotes.length})`, icon: StickyNote },
                {
                  key: "bookmarks",
                  label: `网站 (${targetBookmarks.length})`,
                  icon: Globe,
                },
                {
                  key: "totps",
                  label: `2FA (${targetTotps.length})`,
                  icon: ShieldCheck,
                },
                {
                  key: "reminders",
                  label: `提醒 (${targetReminders.length})`,
                  icon: Bell,
                },
                {
                  key: "files",
                  label: `文件 (${targetFiles.length})`,
                  icon: FolderArchive,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setInspectTab(tab.key)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition ${
                    inspectTab === tab.key
                      ? "bg-[var(--ios-surface)] text-[var(--ios-text)] shadow-sm"
                      : "text-[var(--ios-subtext)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {inspectLoading ? (
            <div className="flex justify-center py-12">
              <div className="h-7 w-7 animate-spin rounded-full border-2 border-[var(--ios-tint)] border-t-transparent" />
            </div>
          ) : inspectTab === "notes" ? (
            targetNotes.length === 0 ? (
              <p className="py-10 text-center text-xs text-[var(--ios-subtext)]">
                该用户暂无便签
              </p>
            ) : (
              <div className="space-y-2.5">
                {targetNotes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-2xl border border-[var(--ios-border)] bg-zinc-500/5 p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold">{n.data.title}</h4>
                        <p className="mt-1 whitespace-pre-wrap text-xs text-[var(--ios-subtext)]">
                          {n.data.content}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAdminDeleteNote(n.id)}
                        className="shrink-0 rounded-lg p-1.5 text-[#FF3B30] hover:bg-[#FF3B30]/12"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <TtlBadge expiresAt={n.expiresAt} />
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : inspectTab === "bookmarks" ? (
            targetBookmarks.length === 0 ? (
              <p className="py-10 text-center text-xs text-[var(--ios-subtext)]">
                该用户暂无收藏网站
              </p>
            ) : (
              <div className="space-y-2.5">
                {targetBookmarks.map((b) => (
                  <div
                    key={b.id}
                    className="rounded-2xl border border-[var(--ios-border)] bg-zinc-500/5 p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <h4 className="text-sm font-bold">{b.data.title}</h4>
                        <p className="truncate text-xs text-[var(--ios-tint)]">
                          {b.data.url}
                        </p>
                        <p className="font-mono text-xs text-[var(--ios-subtext)]">
                          账号: {b.data.username || "-"} · 密码:{" "}
                          {b.data.password || "-"}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {b.data.password && (
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard.writeText(b.data.password);
                              showToast("已复制密码", "success");
                            }}
                            className="rounded-lg p-1.5 text-[var(--ios-subtext)] hover:bg-zinc-500/12"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleAdminDeleteBookmark(b.id)}
                          className="rounded-lg p-1.5 text-[#FF3B30] hover:bg-[#FF3B30]/12"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : inspectTab === "totps" ? (
            targetTotps.length === 0 ? (
              <p className="py-10 text-center text-xs text-[var(--ios-subtext)]">
                该用户暂无 2FA 令牌
              </p>
            ) : (
              <div className="space-y-2.5">
                {targetTotps.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-2xl border border-[var(--ios-border)] bg-zinc-500/5 p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="text-sm font-bold">{t.data.issuer}</h4>
                        <p className="truncate text-xs text-[var(--ios-subtext)]">
                          {t.data.account || "未填写账号"} ·{" "}
                          {t.data.category || "App"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAdminDeleteTotp(t.id)}
                        className="shrink-0 rounded-lg p-1.5 text-[#FF3B30] hover:bg-[#FF3B30]/12"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <TotpCodeDisplay
                      config={{
                        secret: t.data.secret,
                        algorithm: t.data.algorithm,
                        digits: t.data.digits,
                        period: t.data.period,
                      }}
                      variant="card"
                      label={t.data.issuer}
                    />
                  </div>
                ))}
              </div>
            )
          ) : inspectTab === "reminders" ? (
            targetReminders.length === 0 ? (
              <p className="py-10 text-center text-xs text-[var(--ios-subtext)]">
                该用户暂无提醒事项
              </p>
            ) : (
              <div className="space-y-2.5">
                {targetReminders.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-start justify-between gap-2 rounded-2xl border border-[var(--ios-border)] bg-zinc-500/5 p-3.5"
                  >
                    <div className="min-w-0">
                      <h4 className="text-sm font-bold">{r.data.title}</h4>
                      <p className="mt-0.5 font-mono text-xs text-[var(--ios-subtext)]">
                        {formatReminderDateTime(r.nextTriggerAt)} ·{" "}
                        {formatRepeatLabel(r.data)}
                        {r.isCompleted ? " · 已完成" : ""}
                      </p>
                      {r.data.note && (
                        <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                          {r.data.note}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAdminDeleteReminder(r.id)}
                      className="shrink-0 rounded-lg p-1.5 text-[#FF3B30] hover:bg-[#FF3B30]/12"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : targetFiles.length === 0 ? (
            <p className="py-10 text-center text-xs text-[var(--ios-subtext)]">
              该用户暂无备份文件
            </p>
          ) : (
            <div className="space-y-2.5">
              {targetFiles.map((f) => (
                <div
                  key={f.id}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--ios-border)] bg-zinc-500/5 p-3.5"
                >
                  <div className="min-w-0">
                    <h4 className="truncate text-sm font-bold">
                      {f.data.originalName}
                    </h4>
                    <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                      {formatFileSize(f.fileSize)} · {f.data.note || "无备注"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        if (!inspectTarget) return;
                        try {
                          showToast("正在拉取加密压缩包...", "info");
                          const blob = await downloadEncryptedFileZip({
                            fileId: f.id,
                            chunkCount: f.chunkCount,
                            targetUserId: inspectTarget.id,
                          });
                          triggerBrowserDownload(blob, `${f.data.originalName}.zip`);
                          showToast("已下载加密压缩包", "success");
                        } catch (err) {
                          showToast(
                            err instanceof Error ? err.message : "下载失败",
                            "error"
                          );
                        }
                      }}
                      className="rounded-lg p-1.5 text-[var(--ios-tint)] hover:bg-[var(--ios-tint)]/12"
                      title="下载加密压缩包"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAdminDeleteFile(f)}
                      className="rounded-lg p-1.5 text-[#FF3B30] hover:bg-[#FF3B30]/12"
                      title="删除文件"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </IosModal>

      {/* Cascade Delete User Confirmation Modal */}
      <IosModal
        open={Boolean(deleteTarget)}
        onClose={() => !deletingUser && setDeleteTarget(null)}
        title="确认删除账号及全部资料"
        subtitle="此操作不可恢复，将同步清空数据库记录与 GitHub 仓库备份文件"
      >
        <form onSubmit={handleDeleteUser} className="space-y-4">
          <div className="rounded-2xl bg-[#FF3B30]/10 p-3.5 text-xs text-[#FF3B30]">
            即将永久删除用户 <strong>{deleteTarget?.username}</strong>，以及其名下的{" "}
            {deleteTarget?.noteCount} 条便签、{deleteTarget?.bookmarkCount} 个网站、
            {deleteTarget?.totpCount ?? 0} 个 2FA 令牌、
            {deleteTarget?.reminderCount ?? 0} 条提醒事项和{" "}
            {deleteTarget?.fileCount} 个 GitHub 备份文件。
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              请输入用户名「{deleteTarget?.username}」以确认删除
            </label>
            <input
              type="text"
              value={confirmUsername}
              onChange={(e) => setConfirmUsername(e.target.value)}
              placeholder={deleteTarget?.username}
              className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
            />
          </div>
          <div className="flex gap-2.5">
            <button
              type="button"
              disabled={deletingUser}
              onClick={() => setDeleteTarget(null)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={deletingUser}
              className="flex-1 rounded-2xl bg-[#FF3B30] py-3 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
            >
              {deletingUser ? "正在级联清空..." : "确认彻底删除"}
            </button>
          </div>
        </form>
      </IosModal>
    </AppShell>
  );
}
