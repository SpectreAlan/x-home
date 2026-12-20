"use client";

import React, { useEffect, useState } from "react";
import {
  BellRing,
  CheckCircle2,
  Clock,
  Dices,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Moon,
  ShieldAlert,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { securePost } from "@/lib/api-client";
import { generateArchivePassword } from "@/lib/crypto/file-crypto";

const LOCK_TIMEOUT_PRESETS = [1, 3, 5, 15, 30, 60];

export default function SettingsPage() {
  const {
    user,
    lockVault,
    updateAutoLock,
    updateLockPassword,
    clearLockPassword,
    updatePushDeerKey,
    changeVaultKey,
    logout,
  } = useVault();
  const { theme, setTheme } = useTheme();
  const { showToast } = useToast();

  // Auto-Lock (DB-backed) state
  const [autoLockEnabled, setAutoLockEnabled] = useState(false);
  const [timeoutMinutes, setTimeoutMinutes] = useState("5");
  const [autoLockPassword, setAutoLockPassword] = useState("");
  const [needAutoLockReauth, setNeedAutoLockReauth] = useState(false);
  const [savingAutoLock, setSavingAutoLock] = useState(false);

  // Custom Lock Password (quick unlock, >= 4 chars, encrypted in DB)
  const [lpLoginPassword, setLpLoginPassword] = useState("");
  const [lpVaultKey, setLpVaultKey] = useState("");
  const [newLockPassword, setNewLockPassword] = useState("");
  const [confirmLockPassword, setConfirmLockPassword] = useState("");
  const [savingLockPwd, setSavingLockPwd] = useState(false);
  const [clearingLockPwd, setClearingLockPwd] = useState(false);

  // Vault Key rotation state
  const [vkLoginPassword, setVkLoginPassword] = useState("");
  const [currentVaultKey, setCurrentVaultKey] = useState("");
  const [newVaultKey, setNewVaultKey] = useState("");
  const [confirmNewVaultKey, setConfirmNewVaultKey] = useState("");
  const [savingVaultKey, setSavingVaultKey] = useState(false);

  // PushDeer state (requires password + vault key re-auth)
  const [pushdeerKey, setPushdeerKey] = useState("");
  const [pushLoginPassword, setPushLoginPassword] = useState("");
  const [pushVaultKey, setPushVaultKey] = useState("");
  const [testingPush, setTestingPush] = useState(false);
  const [savingPush, setSavingPush] = useState(false);

  // Password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);

  useEffect(() => {
    if (user) {
      setAutoLockEnabled(user.autoLockEnabled);
      setTimeoutMinutes(String(user.autoLockMinutes || 5));
    }
  }, [user]);

  const handleToggleAutoLock = async (next: boolean) => {
    // Disabling auto-lock requires login password re-authentication
    if (!next && user?.autoLockEnabled) {
      setAutoLockEnabled(false);
      setNeedAutoLockReauth(true);
      return;
    }

    setNeedAutoLockReauth(false);
    setAutoLockEnabled(next);
    const parsedMins = Math.max(
      1,
      Math.min(1440, Math.floor(Number(timeoutMinutes) || 5))
    );
    setSavingAutoLock(true);
    try {
      await updateAutoLock(next, parsedMins);
      showToast(
        `已开启自动锁定（无操作 ${parsedMins} 分钟自动锁定）`,
        "success"
      );
    } catch (err) {
      setAutoLockEnabled(!next);
      showToast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setSavingAutoLock(false);
    }
  };

  const handleSaveAutoLockConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const mins = Math.floor(Number(timeoutMinutes));
    if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
      showToast("请输入 1 ~ 1440 分钟之间的有效时间", "error");
      return;
    }

    const isWeakening =
      !autoLockEnabled ||
      (Boolean(user?.autoLockEnabled) && mins > (user?.autoLockMinutes || 5));
    if (isWeakening && !autoLockPassword) {
      setNeedAutoLockReauth(true);
      showToast("关闭自动锁定或延长锁定时间需要输入当前登录密码", "error");
      return;
    }

    setSavingAutoLock(true);
    try {
      await updateAutoLock(
        autoLockEnabled,
        mins,
        isWeakening ? autoLockPassword : undefined
      );
      setAutoLockPassword("");
      setNeedAutoLockReauth(false);
      showToast(
        autoLockEnabled
          ? `自动锁定时间已更新为 ${mins} 分钟并写入数据库`
          : "已验证身份并关闭自动锁定",
        "success"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setSavingAutoLock(false);
    }
  };

  const handleTestPush = async () => {
    if (!pushdeerKey.trim()) {
      showToast("请先输入新的 PushDeer Key", "error");
      return;
    }
    setTestingPush(true);
    try {
      await securePost("/api/auth/test-pushdeer", {
        pushdeerKey: pushdeerKey.trim(),
      });
      showToast("测试推送已发送，请查看手机通知", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "测试推送失败", "error");
    } finally {
      setTestingPush(false);
    }
  };

  const handleSavePushKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pushdeerKey.trim()) {
      showToast("请输入新的 PushDeer Key", "error");
      return;
    }
    if (!pushLoginPassword || !pushVaultKey) {
      showToast("更换二次验证 PushDeer 通道需验证当前登录密码与个人密钥", "error");
      return;
    }
    setSavingPush(true);
    try {
      await updatePushDeerKey({
        currentPassword: pushLoginPassword,
        currentVaultKey: pushVaultKey,
        pushdeerKey: pushdeerKey.trim(),
      });
      setPushdeerKey("");
      setPushLoginPassword("");
      setPushVaultKey("");
      showToast(
        "PushDeer Key 已验证可用并更新（已通知旧设备并注销其他会话）",
        "success"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新失败", "error");
    } finally {
      setSavingPush(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword || newPassword.length < 8) {
      showToast("请输入当前密码，且新密码至少 8 位", "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast("两次输入的新密码不一致", "error");
      return;
    }
    setSavingPwd(true);
    try {
      await securePost("/api/auth/update-settings", {
        action: "update-password",
        currentPassword,
        newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      showToast("登录密码已修改（已自动撤销其他设备会话并作废旧验证码）", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "修改失败", "error");
    } finally {
      setSavingPwd(false);
    }
  };

  const handleUpdateVaultKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vkLoginPassword) {
      showToast("请输入当前登录密码以确认身份", "error");
      return;
    }
    if (!currentVaultKey) {
      showToast("请输入当前的个人数据密钥", "error");
      return;
    }
    const minVaultKeyLen = user?.role === "admin" ? 12 : 10;
    if (newVaultKey.length < minVaultKeyLen) {
      showToast(
        user?.role === "admin"
          ? "管理员个人数据密钥至少需要 12 位"
          : "新的个人数据密钥至少需要 10 位",
        "error"
      );
      return;
    }
    if (newVaultKey === vkLoginPassword) {
      showToast("个人数据密钥不得与登录密码相同", "error");
      return;
    }
    if (newVaultKey !== confirmNewVaultKey) {
      showToast("两次输入的新密钥不一致", "error");
      return;
    }

    setSavingVaultKey(true);
    try {
      await changeVaultKey({
        currentPassword: vkLoginPassword,
        currentVaultKey,
        newVaultKey,
      });
      setVkLoginPassword("");
      setCurrentVaultKey("");
      setNewVaultKey("");
      setConfirmNewVaultKey("");
      showToast(
        user?.role === "admin"
          ? "管理员个人数据密钥已更新（已同步重封装管理员私钥并注销其他会话）"
          : "个人数据密钥已更新（已注销其他会话，历史加密数据完整保留）",
        "success"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "修改个人密钥失败", "error");
    } finally {
      setSavingVaultKey(false);
    }
  };

  const handleSaveLockPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lpLoginPassword) {
      showToast("请输入当前登录密码以验证身份", "error");
      return;
    }
    if (!lpVaultKey) {
      showToast("请输入当前个人数据密钥以完成本地重封装", "error");
      return;
    }
    if (newLockPassword.length < 4) {
      showToast("锁屏密码至少需要 4 位", "error");
      return;
    }
    if (newLockPassword.length > 64) {
      showToast("锁屏密码最多 64 位", "error");
      return;
    }
    if (newLockPassword !== confirmLockPassword) {
      showToast("两次输入的锁屏密码不一致", "error");
      return;
    }

    setSavingLockPwd(true);
    try {
      await updateLockPassword({
        currentPassword: lpLoginPassword,
        currentVaultKey: lpVaultKey,
        newLockPassword,
      });
      setLpLoginPassword("");
      setLpVaultKey("");
      setNewLockPassword("");
      setConfirmLockPassword("");
      showToast("锁屏密码已加密保存，锁屏后可使用新密码快速解锁", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "设置锁屏密码失败", "error");
    } finally {
      setSavingLockPwd(false);
    }
  };

  const handleClearLockPassword = async () => {
    if (!lpLoginPassword) {
      showToast("取消锁屏密码需先输入当前登录密码", "error");
      return;
    }
    setClearingLockPwd(true);
    try {
      await clearLockPassword(lpLoginPassword);
      setLpLoginPassword("");
      setLpVaultKey("");
      setNewLockPassword("");
      setConfirmLockPassword("");
      showToast("已移除自定义锁屏密码，将恢复使用个人数据密钥解锁", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "移除锁屏密码失败", "error");
    } finally {
      setClearingLockPwd(false);
    }
  };

  const isLengtheningTimeout =
    autoLockEnabled &&
    Boolean(user?.autoLockEnabled) &&
    Number(timeoutMinutes) > (user?.autoLockMinutes || 5);

  return (
    <AppShell>
      <div className="mx-auto max-w-2xl space-y-6">
        <header>
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
            安全与设置
          </h1>
          <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
            账号：{user?.username} · 角色：
            {user?.role === "admin" ? "超级管理员" : "普通用户"}
          </p>
        </header>

        {/* Unified DB-Backed Auto-Lock Settings Card */}
        <section className="ios-card rounded-[24px] p-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-bold">
                <Lock className="h-4 w-4 text-[#007AFF]" />
                自动锁定（数据库与服务端同步）
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                {user?.autoLockEnabled
                  ? `已开启 · 无操作 ${user.autoLockMinutes} 分钟自动写入数据库并锁定`
                  : "开启后，超过设定时间无操作将自动同步数据库并锁定页面"}
              </p>
            </div>
            <IosSwitch
              id="settings-autolock-switch"
              ariaLabel="开启或关闭自动锁定"
              checked={autoLockEnabled}
              onChange={handleToggleAutoLock}
              disabled={savingAutoLock}
            />
          </div>

          {(autoLockEnabled || needAutoLockReauth) && (
            <form
              onSubmit={handleSaveAutoLockConfig}
              className="mt-4 space-y-4 border-t border-[var(--ios-border)] pt-4"
            >
              {autoLockEnabled && (
                <div className="space-y-2">
                  <label
                    htmlFor="settings-autolock-minutes"
                    className="flex items-center gap-1.5 text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    <Clock className="h-3.5 w-3.5" />
                    无操作自动锁定时间（分钟）
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {LOCK_TIMEOUT_PRESETS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setTimeoutMinutes(String(m))}
                        className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                          Number(timeoutMinutes) === m
                            ? "bg-[var(--ios-tint)] text-white shadow-xs"
                            : "bg-zinc-500/12 text-[var(--ios-text)] hover:bg-zinc-500/20"
                        }`}
                      >
                        {m} 分钟
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id="settings-autolock-minutes"
                      name="autoLockMinutes"
                      type="number"
                      min={1}
                      max={1440}
                      value={timeoutMinutes}
                      onChange={(e) => setTimeoutMinutes(e.target.value)}
                      placeholder="自定义分钟数 (1~1440)"
                      className="ios-input w-44 rounded-2xl px-3.5 py-2 text-sm tabular-nums"
                    />
                    <span className="text-xs text-[var(--ios-subtext)]">
                      分钟无任何操作自动锁定
                    </span>
                  </div>
                </div>
              )}

              {(needAutoLockReauth || isLengtheningTimeout) && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="settings-autolock-password"
                    className="block text-xs font-medium text-[#C46B00] dark:text-[#FF9F0A]"
                  >
                    {autoLockEnabled
                      ? "延长自动锁定时间需验证当前登录密码"
                      : "关闭自动锁定需验证当前登录密码"}
                  </label>
                  <input
                    id="settings-autolock-password"
                    name="autoLockCurrentPassword"
                    type="password"
                    autoComplete="current-password"
                    value={autoLockPassword}
                    onChange={(e) => setAutoLockPassword(e.target.value)}
                    placeholder="输入当前登录密码以确认变更"
                    className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                  />
                </div>
              )}

              <div className="flex items-start gap-2 rounded-2xl bg-[#FF9500]/10 p-3 text-xs text-[#C46B00] dark:text-[#FF9F0A]">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  防篡改保护：锁定状态、失败次数与超时时间由服务端强制校验；密钥仅驻留内存，刷新页面即同步锁定，<strong>连续 3 次输错个人密钥将永久撤销当前会话</strong>。
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={savingAutoLock}
                  className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
                >
                  {savingAutoLock
                    ? "保存中..."
                    : autoLockEnabled
                      ? "保存锁定时间"
                      : "验证密码并关闭自动锁定"}
                </button>
                {needAutoLockReauth && !autoLockEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setAutoLockEnabled(true);
                      setNeedAutoLockReauth(false);
                      setAutoLockPassword("");
                    }}
                    className="rounded-2xl bg-zinc-500/12 px-4 py-2.5 text-xs font-semibold"
                  >
                    取消
                  </button>
                )}
                {autoLockEnabled && (
                  <button
                    type="button"
                    onClick={() => void lockVault("manual")}
                    className="inline-flex items-center gap-1.5 rounded-2xl bg-zinc-500/12 px-4 py-2.5 text-xs font-semibold transition hover:bg-zinc-500/20"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    立即锁定测试
                  </button>
                )}
              </div>
            </form>
          )}
        </section>

        {/* Custom Lock Password Card */}
        <section className="ios-card rounded-[24px] p-5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <KeyRound className="h-4 w-4 text-[#34C759]" />
              锁屏密码（快速解锁保险库）
            </h2>
            {user?.hasLockPassword ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#34C759]">
                <CheckCircle2 className="h-3 w-3" /> 已设置
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-zinc-500/12 px-2.5 py-0.5 text-[11px] font-medium text-[var(--ios-subtext)]">
                未设置
              </span>
            )}
          </div>
          <p className="mb-3.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
            自定义至少 4 位锁屏密码用于快速解锁（采用加盐哈希与双层加密入库，连续输错 3 次将直接退出账号）。忘记锁屏密码时仍可在锁屏页切换为个人数据密钥解锁。
          </p>
          <form onSubmit={handleSaveLockPassword} className="space-y-3">
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-lp-password"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  当前登录密码
                </label>
                <input
                  id="settings-lp-password"
                  name="lockPwdCurrentPassword"
                  type="password"
                  autoComplete="current-password"
                  value={lpLoginPassword}
                  onChange={(e) => setLpLoginPassword(e.target.value)}
                  placeholder="当前登录密码"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="settings-lp-vault"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  当前个人数据密钥
                </label>
                <input
                  id="settings-lp-vault"
                  name="lockPwdVaultKey"
                  type="password"
                  value={lpVaultKey}
                  onChange={(e) => setLpVaultKey(e.target.value)}
                  placeholder="当前个人数据密钥 (Vault Key)"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-lp-new"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  新锁屏密码（≥4 位）
                </label>
                <input
                  id="settings-lp-new"
                  name="lockPwdNew"
                  type="password"
                  value={newLockPassword}
                  onChange={(e) => setNewLockPassword(e.target.value)}
                  placeholder="至少 4 位自定义锁屏密码"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="settings-lp-confirm"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  确认锁屏密码
                </label>
                <input
                  id="settings-lp-confirm"
                  name="lockPwdConfirm"
                  type="password"
                  value={confirmLockPassword}
                  onChange={(e) => setConfirmLockPassword(e.target.value)}
                  placeholder="再次输入锁屏密码"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={savingLockPwd}
                className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
              >
                {savingLockPwd
                  ? "加密保存中..."
                  : user?.hasLockPassword
                    ? "更新锁屏密码"
                    : "设置锁屏密码"}
              </button>
              {user?.hasLockPassword && (
                <button
                  type="button"
                  disabled={clearingLockPwd}
                  onClick={() => void handleClearLockPassword()}
                  className="rounded-2xl bg-[#FF3B30]/12 px-4 py-2.5 text-xs font-semibold text-[#FF3B30] transition hover:bg-[#FF3B30]/20 disabled:opacity-50"
                >
                  {clearingLockPwd ? "移除中..." : "移除锁屏密码"}
                </button>
              )}
            </div>
          </form>
        </section>

        {/* Appearance Card */}
        <section className="ios-card rounded-[24px] p-5">
          <h2 className="mb-3.5 text-sm font-bold">外观主题</h2>
          <div className="grid grid-cols-3 gap-2 rounded-2xl bg-zinc-500/10 p-1">
            {(
              [
                { mode: "light", label: "浅色", icon: Sun },
                { mode: "dark", label: "深色", icon: Moon },
                { mode: "system", label: "跟随系统", icon: Monitor },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = theme === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => setTheme(opt.mode)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition ${
                    active
                      ? "bg-[var(--ios-surface)] text-[var(--ios-text)] shadow-sm"
                      : "text-[var(--ios-subtext)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {opt.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* PushDeer Settings (Re-authenticated 2FA channel rotation) */}
        <section className="ios-card rounded-[24px] p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <BellRing className="h-4 w-4 text-[#007AFF]" />
              PushDeer 登录验证码推送
            </h2>
            {user?.hasPushKey && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#34C759]">
                <CheckCircle2 className="h-3 w-3" /> 已绑定
              </span>
            )}
          </div>
          <p className="mb-3.5 text-xs text-[var(--ios-subtext)]">
            为防止会话被盗后篡改二次验证通道，更换 PushDeer Key 需重新验证登录密码与个人密钥；提交时会自动验证新通道可达并向旧设备发送安全告警。
          </p>
          <form onSubmit={handleSavePushKey} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-push-password"
                  className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  更换推送通道 · 当前登录密码
                </label>
                <input
                  id="settings-push-password"
                  name="pushCurrentPassword"
                  type="password"
                  autoComplete="current-password"
                  value={pushLoginPassword}
                  onChange={(e) => setPushLoginPassword(e.target.value)}
                  placeholder="当前登录密码"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="settings-push-vault-key"
                  className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  更换推送通道 · 当前个人密钥
                </label>
                <input
                  id="settings-push-vault-key"
                  name="pushCurrentVaultKey"
                  type="password"
                  value={pushVaultKey}
                  onChange={(e) => setPushVaultKey(e.target.value)}
                  placeholder="当前个人数据密钥 (Vault Key)"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
            </div>
            <div>
              <label
                htmlFor="settings-push-new-key"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                新的 PushDeer Key
              </label>
              <div className="flex gap-2">
                <input
                  id="settings-push-new-key"
                  name="newPushdeerKey"
                  type="text"
                  value={pushdeerKey}
                  onChange={(e) => setPushdeerKey(e.target.value)}
                  placeholder="输入新的 PushDeer Key (PDU...)"
                  className="ios-input flex-1 rounded-2xl px-4 py-2.5 text-sm"
                />
                <button
                  type="button"
                  onClick={handleTestPush}
                  disabled={testingPush}
                  className="rounded-2xl bg-zinc-500/12 px-3.5 text-xs font-semibold hover:bg-zinc-500/20"
                >
                  {testingPush ? "测试中" : "测试推送"}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={savingPush}
              className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
            >
              {savingPush ? "验证并更新中..." : "重新认证并更新 PushDeer Key"}
            </button>
          </form>
        </section>

        {/* Password Settings */}
        <section className="ios-card rounded-[24px] p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
            <KeyRound className="h-4 w-4 text-[#5856D6]" />
            修改登录密码
          </h2>
          <form onSubmit={handleUpdatePassword} className="space-y-3">
            <div>
              <label
                htmlFor="settings-pwd-current"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                修改密码 · 当前登录密码
              </label>
              <input
                id="settings-pwd-current"
                name="passwordCurrent"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="当前登录密码"
                className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-pwd-new"
                  className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  新登录密码（至少 8 位）
                </label>
                <input
                  id="settings-pwd-new"
                  name="passwordNew"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="新密码（至少 8 位）"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="settings-pwd-confirm"
                  className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  确认新登录密码
                </label>
                <input
                  id="settings-pwd-confirm"
                  name="passwordConfirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="确认新密码"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingPwd}
              className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
            >
              {savingPwd ? "修改中..." : "保存新密码"}
            </button>
          </form>
        </section>

        {/* Change Personal Vault Key */}
        <section className="ios-card rounded-[24px] p-5">
          <h2 className="mb-1.5 flex items-center gap-2 text-sm font-bold">
            <ShieldCheck className="h-4 w-4 text-[#FF9500]" />
            修改个人数据密钥（Vault Key）
          </h2>
          <p className="mb-3.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
            采用信封加密与 60 万次 PBKDF2-SHA256 派生机制：修改个人密钥仅在本地用新密钥重新封装数据密钥
            {user?.role === "admin"
              ? "与管理员私钥（不会影响已有数据及管理其他用户资料的能力；环境变量 ADMIN_INIT_VAULT_KEY 仅用于首次建号初始化，修改后请牢记新密钥）"
              : "，无需重加密已有便签/网站/文件，新密钥立即生效"}
            。
          </p>
          <form onSubmit={handleUpdateVaultKey} className="space-y-3">
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-vk-password"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  轮换密钥 · 当前登录密码
                </label>
                <input
                  id="settings-vk-password"
                  name="vaultKeyCurrentPassword"
                  type="password"
                  autoComplete="current-password"
                  value={vkLoginPassword}
                  onChange={(e) => setVkLoginPassword(e.target.value)}
                  placeholder="当前登录密码"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="settings-vk-current"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  当前个人数据密钥
                </label>
                <input
                  id="settings-vk-current"
                  name="vaultKeyCurrent"
                  type="password"
                  value={currentVaultKey}
                  onChange={(e) => setCurrentVaultKey(e.target.value)}
                  placeholder="当前个人数据密钥 (原 Vault Key)"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1.5 flex min-h-[24px] items-center justify-between gap-2">
                  <label
                    htmlFor="settings-vk-new"
                    className="whitespace-nowrap text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    新个人数据密钥（{user?.role === "admin" ? "≥12 位" : "≥10 位"}）
                  </label>
                  <button
                    type="button"
                    onClick={async () => {
                      const randKey = generateArchivePassword(16);
                      setNewVaultKey(randKey);
                      setConfirmNewVaultKey(randKey);
                      await navigator.clipboard
                        .writeText(randKey)
                        .then(() =>
                          showToast(
                            "已生成 16 位随机强密钥并复制到剪贴板，请务必保存",
                            "success"
                          )
                        )
                        .catch(() =>
                          showToast("已生成 16 位随机强密钥，请务必保存", "info")
                        );
                    }}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--ios-tint)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/18"
                  >
                    <Dices className="h-3 w-3 shrink-0" /> 随机生成
                  </button>
                </div>
                <input
                  id="settings-vk-new"
                  name="vaultKeyNew"
                  type="password"
                  value={newVaultKey}
                  onChange={(e) => setNewVaultKey(e.target.value)}
                  placeholder={
                    user?.role === "admin"
                      ? "新个人数据密钥（至少 12 位）"
                      : "新个人数据密钥（至少 10 位）"
                  }
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
              <div>
                <div className="mb-1.5 flex min-h-[24px] items-center">
                  <label
                    htmlFor="settings-vk-confirm"
                    className="whitespace-nowrap text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    确认新个人数据密钥
                  </label>
                </div>
                <input
                  id="settings-vk-confirm"
                  name="vaultKeyConfirm"
                  type="password"
                  value={confirmNewVaultKey}
                  onChange={(e) => setConfirmNewVaultKey(e.target.value)}
                  placeholder="确认新个人数据密钥"
                  className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingVaultKey}
              className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
            >
              {savingVaultKey ? "正在本地重封装密钥..." : "更新个人数据密钥"}
            </button>
          </form>
        </section>

        {/* Security Status & Session Actions */}
        <section className="ios-card space-y-3 rounded-[24px] p-5">
          <div className="flex items-start gap-3 rounded-2xl bg-[#34C759]/10 p-3.5 text-xs text-[#248A3D] dark:text-[#30D158]">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">端到端加密保护已开启</p>
              <p className="mt-0.5 opacity-90">
                当前所有接口请求与响应均采用临时 ECDH + AES-256-GCM 密文信封传输；所有业务数据在落库前均已使用个人密钥派生加密，密钥仅驻留内存。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 pt-1 sm:flex-row">
            <button
              type="button"
              onClick={() => void lockVault("manual")}
              className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold transition hover:bg-zinc-500/20"
            >
              <Lock className="h-4 w-4" />
              立即锁定保险库
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-[#FF3B30]/12 py-3 text-sm font-semibold text-[#FF3B30] transition hover:bg-[#FF3B30]/20"
            >
              <LogOut className="h-4 w-4" />
              安全退出登录
            </button>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
