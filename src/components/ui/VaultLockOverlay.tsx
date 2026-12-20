"use client";

import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { KeyRound, Lock, LogOut, ShieldAlert, ShieldCheck } from "lucide-react";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";

const MAX_ATTEMPTS = 3;

export function VaultLockOverlay() {
  const { user, unlockWithVaultKey, logout } = useVault();
  const { showToast } = useToast();
  const [vaultKey, setVaultKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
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
    if (!vaultKey.trim()) {
      showToast("请输入个人数据密钥", "error");
      return;
    }
    setSubmitting(true);
    try {
      await unlockWithVaultKey(vaultKey);
      setVaultKey("");
      showToast("保险库已解锁", "success");
    } catch (err) {
      setVaultKey("");
      setShakeCount((c) => c + 1);
      showToast(
        err instanceof Error ? err.message : "个人密钥验证失败",
        "error"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const failedAttempts = user?.lockFailedAttempts ?? 0;
  const remaining = Math.max(0, MAX_ATTEMPTS - failedAttempts);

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
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-[18px] bg-gradient-to-br from-[#0A84FF] to-[#5856D6] text-white shadow-lg shadow-blue-500/25">
          <Lock className="h-7 w-7" />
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
          。请输入个人数据密钥解除锁定并在本地解密资料。
        </p>

        {failedAttempts > 0 && (
          <div className="mt-4 flex items-center justify-center gap-1.5 rounded-2xl bg-[#FF3B30]/12 px-3.5 py-2 text-xs font-medium text-[#FF3B30]">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>
              已输错 {failedAttempts} 次，剩余 {remaining} 次机会（错误 3 次自动退出账号）
            </span>
          </div>
        )}

        <form onSubmit={handleUnlock} className="mt-5 space-y-4">
          <div className="relative">
            <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="password"
              value={vaultKey}
              onChange={(e) => setVaultKey(e.target.value)}
              placeholder="输入个人数据密钥 (Vault Key)"
              autoFocus
              className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="ios-btn-primary flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-sm font-semibold"
          >
            <ShieldCheck className="h-4 w-4" />
            {submitting ? "正在本地解密并核验..." : "解锁进入主页"}
          </button>
        </form>

        <button
          type="button"
          onClick={() => logout()}
          className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-medium text-[var(--ios-subtext)] transition hover:text-[#FF3B30]"
        >
          <LogOut className="h-3.5 w-3.5" />
          切换账号 / 退出登录
        </button>
      </motion.div>
    </div>
  );
}
