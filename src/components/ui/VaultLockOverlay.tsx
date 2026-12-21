"use client";

import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { XHomeLogo } from "@/components/ui/XHomeLogo";

export function VaultLockOverlay() {
  const {
    user,
    redirectingToLogin,
    serverLockSyncFailed,
    serverLogoutFailed,
    unlockWithVaultKey,
    retryServerLock,
    logout,
  } = useVault();
  const { showToast } = useToast();

  const [inputSecret, setInputSecret] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [retryingLock, setRetryingLock] = useState(false);
  const [shakeCount, setShakeCount] = useState(0);
  const [clock, setClock] = useState("");
  const [dateLabel, setDateLabel] = useState("");

  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setClock(
        now.toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        })
      );
      setDateLabel(
        now.toLocaleDateString("zh-CN", {
          month: "long",
          day: "numeric",
          weekday: "long",
        })
      );
    };
    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (redirectingToLogin) return;
    if (!inputSecret.trim()) {
      showToast("请输入个人数据密钥", "error");
      return;
    }
    setSubmitting(true);
    let redirected = false;
    try {
      const unlocked = await unlockWithVaultKey(inputSecret);
      if (!unlocked) {
        redirected = true;
        setInputSecret("");
        return;
      }
      setInputSecret("");
      showToast("保险库已解锁", "success");
    } catch (err) {
      setInputSecret("");
      setShakeCount((c) => c + 1);
      showToast(
        err instanceof Error ? err.message : "个人密钥不正确",
        "error"
      );
    } finally {
      if (!redirected) {
        setSubmitting(false);
      }
    }
  };

  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-[#DCE9FF] via-[#F2F2F7] to-[#EDE3FF] p-5 dark:from-[#040B1A] dark:via-[#000000] dark:to-[#130822]">
      {/* Subtle Ambient Orbs */}
      <div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[#0A84FF]/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-[#AF52DE]/20 blur-3xl" />

      {/* iOS Lock Screen Clock */}
      <div className="relative z-10 mb-7 select-none text-center">
        <div className="text-xs font-medium tracking-wide text-[var(--ios-subtext)]">
          {dateLabel}
        </div>
        <div className="mt-1 text-6xl font-bold tracking-tight tabular-nums sm:text-7xl">
          {clock}
        </div>
      </div>

      <motion.div
        key={shakeCount}
        animate={
          shakeCount > 0 ? { x: [0, -10, 10, -8, 8, -4, 4, 0] } : { x: 0 }
        }
        transition={{ duration: 0.42 }}
        className="ios-glass relative z-10 w-full max-w-[420px] rounded-[30px] p-7 shadow-2xl"
      >
        <div className="mb-4 flex justify-center">
          <XHomeLogo size={60} showLockBadge />
        </div>
        <h1 className="text-center text-2xl font-bold tracking-tight">
          解锁 xHome 保险库
        </h1>
        <p className="mt-1.5 text-center text-xs leading-relaxed text-[var(--ios-subtext)]">
          当前账号{" "}
          <span className="font-semibold text-[var(--ios-text)]">
            {user?.username}
          </span>
          {user?.autoLockEnabled
            ? ` · 已开启 ${user.autoLockMinutes} 分钟自动锁定`
            : ""}
          。请输入个人数据密钥（Vault Key）解除锁定并在本地解密资料。
        </p>

        {serverLogoutFailed && (
          <div className="mt-4 space-y-2 rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2.5 text-xs text-[#FF3B30]">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                本地内存密钥已清除，但服务端会话撤销尚未确认成功。请检查网络连接后点击重试退出。
              </span>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF3B30] px-3 py-1.5 text-[11px] font-semibold text-white transition hover:opacity-90"
            >
              <LogOut className="h-3 w-3" />
              重试安全退出
            </button>
          </div>
        )}

        {serverLockSyncFailed && (
          <div className="mt-4 space-y-2 rounded-2xl bg-[#FF9500]/14 px-3.5 py-2.5 text-xs text-[#C46B00] dark:text-[#FF9F0A]">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                本地内存密钥已清除，但网络异常导致服务端锁定状态尚未确认。请点击下方重试同步或直接退出账号。
              </span>
            </div>
            <button
              type="button"
              disabled={retryingLock}
              onClick={async () => {
                setRetryingLock(true);
                await retryServerLock();
                setRetryingLock(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF9500] px-3 py-1.5 text-[11px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${retryingLock ? "animate-spin" : ""}`}
              />
              {retryingLock ? "同步中..." : "重试服务端锁定"}
            </button>
          </div>
        )}

        <form onSubmit={handleUnlock} className="mt-5 space-y-4">
          <div className="relative">
            <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="password"
              value={inputSecret}
              disabled={submitting || redirectingToLogin}
              onChange={(e) => setInputSecret(e.target.value)}
              placeholder="输入个人数据密钥 (Vault Key)"
              autoComplete="current-password"
              autoFocus
              className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm disabled:opacity-60"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || redirectingToLogin}
            className="ios-btn-primary flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-sm font-semibold"
          >
            <ShieldCheck className="h-4 w-4" />
            {redirectingToLogin
              ? "正在退出登录..."
              : submitting
                ? "正在解锁并恢复本地密钥..."
                : "解锁进入主页"}
          </button>
        </form>

        <button
          type="button"
          onClick={() => logout()}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-medium text-[var(--ios-subtext)] transition hover:text-[#FF3B30]"
        >
          <LogOut className="h-3.5 w-3.5" />
          切换账号 / 退出登录
        </button>
      </motion.div>
    </div>
  );
}
