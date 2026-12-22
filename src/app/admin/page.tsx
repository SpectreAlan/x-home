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
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVaultData } from "@/components/providers/VaultDataProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { securePost } from "@/lib/api-client";
import { toIntlLocale } from "@/lib/i18n";
import type { AdminUserSummary } from "@/lib/types";
import { useFieldErrors } from "@/lib/use-field-errors";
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
  const { locale, t } = useI18n();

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
  const { markInvalid, clearFieldError, fieldErrorClass } =
    useFieldErrors<"confirmUsername">();

  const handleManualRefresh = useCallback(async () => {
    try {
      await refreshAdminOverview({ force: true });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("admin.loadFailed"),
        "error"
      );
    }
  }, [refreshAdminOverview, showToast, t]);

  useEffect(() => {
    if (isUnlocked && user?.role === "admin") {
      refreshAdminOverview({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : t("admin.loadFailed"),
          "error"
        );
      });
    }
  }, [isUnlocked, user?.role, refreshAdminOverview, showToast, t]);

  const handleToggleRegistration = async (next: boolean) => {
    setTogglingReg(true);
    try {
      await securePost("/api/admin", {
        action: "toggle-registration",
        enabled: next,
      });
      setAdminOverview((prev) => ({ ...prev, registrationEnabled: next }));
      showToast(
        next ? t("admin.regOpenedToast") : t("admin.regClosedToast"),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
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
          ? t("admin.userEnabledToast", { username: target.username })
          : t("admin.userDisabledToast", { username: target.username }),
        "info"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
    }
  };

  const handleDeleteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    if (confirmUsername.trim() !== deleteTarget.username) {
      markInvalid("confirmUsername");
      showToast(t("admin.usernameMismatch"), "error");
      return;
    }
    clearFieldError("confirmUsername");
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
        t("admin.deletedUserToast", {
          username: deleteTarget.username,
          files: res.purgedFiles,
        }),
        "success"
      );
      setDeleteTarget(null);
      setConfirmUsername("");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.deleteFailed"),
        "error"
      );
    } finally {
      setDeletingUser(false);
    }
  };

  if (user && user.role !== "admin") {
    return (
      <AppShell>
        <div className="ios-card rounded-[24px] p-10 text-center">
          <p className="text-sm font-semibold text-[#FF3B30]">
            {t("admin.onlyAdmin")}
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

  const intlLocale = toIntlLocale(locale);

  return (
    <AppShell>
      <div className="space-y-6">
        <header className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight sm:text-3xl">
              <Shield className="h-6 w-6 shrink-0 text-[#FF3B30]" />
              {t("admin.title")}
            </h1>
            <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
              {t("admin.subtitle")}
            </p>
          </div>
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={adminRefreshing}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-500/12 transition hover:bg-zinc-500/20"
            title={t("common.refresh")}
          >
            <RefreshCw
              className={`h-4 w-4 ${adminRefreshing ? "animate-spin" : ""}`}
            />
          </button>
        </header>

        {/* Strict Zero-Knowledge Security Notice */}
        <section className="ios-card flex items-start gap-3.5 rounded-[24px] border border-[#34C759]/25 bg-[#34C759]/[0.06] p-4 sm:p-5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#34C759]/15 text-[#248A3D] dark:text-[#30D158]">
            <Lock className="h-5 w-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <h2 className="text-sm font-bold text-[#1D7332] dark:text-[#30D158]">
              {t("admin.zkNoticeTitle")}
            </h2>
            <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
              {t("admin.zkNoticeBody")}
            </p>
          </div>
        </section>

        {/* Registration Control & Global Stats */}
        <section className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          <div className="ios-card flex items-center justify-between gap-4 rounded-[24px] p-5 md:col-span-2">
            <div>
              <h2 className="text-base font-bold">
                {t("admin.regToggleTitle")}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                {t("admin.regToggleDesc")}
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
                {t("admin.globalStatsLabel")}
              </p>
              <p className="mt-0.5 truncate text-base font-bold">
                {formatFileSize(totalStorageUsed)}
              </p>
              <p className="text-[11px] text-[var(--ios-subtext)]">
                {t("admin.globalStatsSub", {
                  users: usersList.length,
                  records: totalRecordsCount,
                })}
              </p>
            </div>
          </div>
        </section>

        {/* Users Quota & Lifecycle Management List */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-[17px] font-bold">
              <Users className="h-4 w-4 text-[var(--ios-tint)]" />
              {t("admin.accountsSection", { count: usersList.length })}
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
                            {t("common.admin")}
                          </span>
                        )}
                        {!u.isActive && (
                          <span className="rounded-full bg-zinc-500/20 px-2 py-0.5 text-[10px] font-semibold text-[var(--ios-subtext)]">
                            {t("admin.disabledBadge")}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ios-subtext)]">
                        <span>{t("admin.statNotes", { count: u.noteCount })}</span>
                        <span>
                          {t("admin.statBookmarks", { count: u.bookmarkCount })}
                        </span>
                        <span>
                          {t("admin.statTotp", { count: u.totpCount ?? 0 })}
                        </span>
                        <span>
                          {t("admin.statReminders", {
                            count: u.reminderCount ?? 0,
                          })}
                        </span>
                        <span>{t("admin.statFiles", { count: u.fileCount })}</span>
                        <span>
                          {t("admin.registeredAt", {
                            date: new Date(u.createdAt).toLocaleDateString(
                              intlLocale
                            ),
                          })}
                        </span>
                        {u.lastLoginAt && (
                          <span>
                            {t("admin.lastLoginAt", {
                              date: new Date(u.lastLoginAt).toLocaleDateString(
                                intlLocale
                              ),
                            })}
                          </span>
                        )}
                      </div>

                      {/* Storage Quota Progress Bar */}
                      <div className="max-w-sm space-y-1 pt-0.5">
                        <div className="flex items-center justify-between text-[11px] text-[var(--ios-subtext)]">
                          <span>{t("admin.storageQuota")}</span>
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
                            style={{
                              width: `${Math.max(quotaPct, u.totalFileSize > 0 ? 2 : 0)}%`,
                            }}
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
                              {t("admin.disableUser")}
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3.5 w-3.5 text-[#34C759]" />{" "}
                              {t("admin.enableUser")}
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
                          <Trash2 className="h-3.5 w-3.5" />{" "}
                          {t("admin.deleteAccount")}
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
        title={t("admin.deleteModalTitle")}
        subtitle={t("admin.deleteModalSubtitle")}
      >
        <form onSubmit={handleDeleteUser} className="space-y-4">
          <div className="rounded-2xl bg-[#FF3B30]/10 p-3.5 text-xs text-[#FF3B30]">
            {t("admin.deleteWarning", {
              username: deleteTarget?.username || "",
              notes: deleteTarget?.noteCount ?? 0,
              bookmarks: deleteTarget?.bookmarkCount ?? 0,
              totps: deleteTarget?.totpCount ?? 0,
              reminders: deleteTarget?.reminderCount ?? 0,
              files: deleteTarget?.fileCount ?? 0,
            })}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("admin.deleteConfirmPrompt", {
                username: deleteTarget?.username || "",
              })}
            </label>
            <input
              type="text"
              value={confirmUsername}
              onFocus={() => clearFieldError("confirmUsername")}
              onChange={(e) => setConfirmUsername(e.target.value)}
              placeholder={deleteTarget?.username}
              className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("confirmUsername")}`}
            />
          </div>
          <div className="flex gap-2.5">
            <button
              type="button"
              disabled={deletingUser}
              onClick={() => setDeleteTarget(null)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={deletingUser}
              className="flex-1 rounded-2xl bg-[#FF3B30] py-3 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
            >
              {deletingUser
                ? t("admin.deletingCascade")
                : t("admin.confirmCascadeDelete")}
            </button>
          </div>
        </form>
      </IosModal>
    </AppShell>
  );
}
