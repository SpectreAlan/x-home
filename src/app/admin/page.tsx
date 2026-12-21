"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  HardDrive,
  Lock,
  RefreshCw,
  Shield,
  Trash2,
  UserCheck,
  UserX,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useVaultData } from "@/components/providers/VaultDataProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { securePost } from "@/lib/api-client";
import type { AdminUserSummary } from "@/lib/types";
import { formatFileSize } from "@/lib/vault-service";

const DEFAULT_QUOTA_BYTES = 200 * 1024 * 1024;

export default function AdminPage() {
  const { user, isUnlocked } = useVault();
  const {
    adminOverview,
    adminLoaded,
    adminRefreshing,
    setAdminOverview,
    refreshAdminOverview,
  } = useVaultData();
  const { showToast } = useToast();

  const loading = !adminLoaded;
  const registrationEnabled = adminOverview.registrationEnabled;
  const usersList = adminOverview.users;
  const [togglingReg, setTogglingReg] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(
    null
  );
  const [confirmUsername, setConfirmUsername] = useState("");
  const [deletingUser, setDeletingUser] = useState(false);

  const handleManualRefresh = useCallback(async () => {
    try {
      await refreshAdminOverview({ force: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载管理面板失败", "error");
    }
  }, [refreshAdminOverview, showToast]);

  useEffect(() => {
    if (isUnlocked && user?.role === "admin") {
      refreshAdminOverview({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : "加载管理面板失败",
          "error"
        );
      });
    }
  }, [isUnlocked, user?.role, refreshAdminOverview, showToast]);

  const handleToggleRegistration = async (next: boolean) => {
    setTogglingReg(true);
    try {
      await securePost("/api/admin", {
        action: "toggle-registration",
        enabled: next,
      });
      setAdminOverview((prev) => ({ ...prev, registrationEnabled: next }));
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
      setAdminOverview((prev) => ({
        ...prev,
        users: prev.users.map((u) =>
          u.id === target.id ? { ...u, isActive: !u.isActive } : u
        ),
      }));
      showToast(
        !target.isActive
          ? `已恢复用户 ${target.username}`
          : `已停用用户 ${target.username}`,
        "info"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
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
      setAdminOverview((prev) => ({
        ...prev,
        users: prev.users.filter((u) => u.id !== deleteTarget.id),
      }));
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

  const totalStorageUsed = usersList.reduce(
    (sum, u) => sum + (u.totalFileSize || 0),
    0
  );
  const totalRecordsCount = usersList.reduce(
    (sum, u) =>
      sum +
      u.noteCount +
      u.bookmarkCount +
      (u.totpCount ?? 0) +
      (u.reminderCount ?? 0) +
      u.fileCount,
    0
  );

  return (
    <AppShell>
      <div className="space-y-6">
        <header className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight sm:text-3xl">
              <Shield className="h-6 w-6 shrink-0 text-[#FF3B30]" />
              管理员控制台
            </h1>
            <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
              严格零知识模式 · 仅管理系统开关、账号启停/级联删号与配额统计
            </p>
          </div>
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={adminRefreshing}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-500/12 transition hover:bg-zinc-500/20"
            title="刷新"
          >
            <RefreshCw className={`h-4 w-4 ${adminRefreshing ? "animate-spin" : ""}`} />
          </button>
        </header>

        {/* Strict Zero-Knowledge Security Notice */}
        <section className="ios-card flex items-start gap-3.5 rounded-[24px] border border-[#34C759]/25 bg-[#34C759]/[0.06] p-4 sm:p-5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#34C759]/15 text-[#248A3D] dark:text-[#30D158]">
            <Lock className="h-5 w-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-bold text-[#1D7332] dark:text-[#30D158]">
              严格零知识加密隔离已启用
            </h2>
            <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
              系统无任何管理员托管密钥或全局后门。每位用户的便签、收藏密码、2FA 密钥、提醒与文件仅由其本人的 Vault Key 独立封装，即使获得源码、数据库备份与管理员全部凭证，也无法解密其他用户的任何内容。
            </p>
          </div>
        </section>

        {/* Registration Control & Global Stats */}
        <section className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          <div className="ios-card flex items-center justify-between gap-4 rounded-[24px] p-5 md:col-span-2">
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
          </div>

          <div className="ios-card flex items-center gap-3.5 rounded-[24px] p-5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--ios-tint)]/12 text-[var(--ios-tint)]">
              <HardDrive className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-[var(--ios-subtext)]">
                全站已用存储 / 加密条目
              </p>
              <p className="mt-0.5 truncate text-base font-bold">
                {formatFileSize(totalStorageUsed)}
              </p>
              <p className="text-[11px] text-[var(--ios-subtext)]">
                共 {usersList.length} 位用户 · {totalRecordsCount} 条记录
              </p>
            </div>
          </div>
        </section>

        {/* Users Quota & Lifecycle Management List */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-[17px] font-bold">
              <Users className="h-4 w-4 text-[var(--ios-tint)]" />
              账号与配额统计（共 {usersList.length} 位用户）
            </h2>
          </div>

          {loading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div
                  key={i}
                  className="ios-card h-28 animate-pulse rounded-[22px]"
                />
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {usersList.map((u) => {
                const quotaMax = u.maxQuotaBytes || DEFAULT_QUOTA_BYTES;
                const quotaPct = Math.min(
                  100,
                  Math.round(((u.totalFileSize || 0) / quotaMax) * 100)
                );
                return (
                  <div
                    key={u.id}
                    className="ios-card flex flex-col justify-between gap-4 rounded-[22px] p-4 sm:flex-row sm:items-center sm:p-5"
                  >
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-bold">
                          {u.username}
                        </span>
                        {u.role === "admin" && (
                          <span className="rounded-full bg-[#FF3B30]/12 px-2 py-0.5 text-[10px] font-semibold text-[#FF3B30]">
                            管理员
                          </span>
                        )}
                        {!u.isActive && (
                          <span className="rounded-full bg-zinc-500/20 px-2 py-0.5 text-[10px] font-semibold text-[var(--ios-subtext)]">
                            已停用
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ios-subtext)]">
                        <span>便签 {u.noteCount}</span>
                        <span>网站 {u.bookmarkCount}</span>
                        <span>2FA {u.totpCount ?? 0}</span>
                        <span>提醒 {u.reminderCount ?? 0}</span>
                        <span>文件 {u.fileCount}</span>
                        <span>
                          注册于{" "}
                          {new Date(u.createdAt).toLocaleDateString("zh-CN")}
                        </span>
                        {u.lastLoginAt && (
                          <span>
                            最近登录{" "}
                            {new Date(u.lastLoginAt).toLocaleDateString(
                              "zh-CN"
                            )}
                          </span>
                        )}
                      </div>

                      {/* Storage Quota Progress Bar */}
                      <div className="max-w-sm space-y-1 pt-0.5">
                        <div className="flex items-center justify-between text-[11px] text-[var(--ios-subtext)]">
                          <span>文件存储配额</span>
                          <span className="font-mono">
                            {formatFileSize(u.totalFileSize)} /{" "}
                            {formatFileSize(quotaMax)} ({quotaPct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-500/15">
                          <div
                            className={`h-full rounded-full transition-all ${
                              quotaPct >= 85
                                ? "bg-[#FF3B30]"
                                : quotaPct >= 60
                                  ? "bg-[#FF9500]"
                                  : "bg-[var(--ios-tint)]"
                            }`}
                            style={{ width: `${Math.max(quotaPct, u.totalFileSize > 0 ? 2 : 0)}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {u.role !== "admin" && (
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleToggleUserActive(u)}
                          className="inline-flex items-center gap-1 rounded-full bg-zinc-500/12 px-3.5 py-2 text-xs font-semibold transition hover:bg-zinc-500/20"
                        >
                          {u.isActive ? (
                            <>
                              <UserX className="h-3.5 w-3.5 text-[#FF9500]" />{" "}
                              停用
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3.5 w-3.5 text-[#34C759]" />{" "}
                              启用
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteTarget(u);
                            setConfirmUsername("");
                          }}
                          className="inline-flex items-center gap-1 rounded-full bg-[#FF3B30]/12 px-3.5 py-2 text-xs font-semibold text-[#FF3B30] transition hover:bg-[#FF3B30]/20"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> 删除账号
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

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
