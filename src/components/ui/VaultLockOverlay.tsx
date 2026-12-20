"use client";

import React, { useState } from "react";
import { KeyRound, Lock, LogOut, ShieldCheck } from "lucide-react";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";

export function VaultLockOverlay() {
  const { user, unlockWithVaultKey, logout } = useVault();
  const { showToast } = useToast();
  const [vaultKey, setVaultKey] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vaultKey.trim()) {
      showToast("请输入个人数据密钥", "error");
      return;
    }
    setSubmitting(true);
    try {
      await unlockWithVaultKey(vaultKey);
      showToast("保险库已解锁", "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "个人密钥验证失败",
        "error"
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-gradient-to-br from-[#E5EEFF] via-[#F2F2F7] to-[#EFE8FF] p-5 dark:from-[#060B18] dark:via-[#000000] dark:to-[#120A1E]">
      <div className="ios-glass w-full max-w-md rounded-[28px] p-7 shadow-2xl">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-[20px] bg-gradient-to-br from-[#0A84FF] to-[#5856D6] text-white shadow-lg shadow-blue-500/25">
          <Lock className="h-8 w-8" />
        </div>
        <h1 className="text-center text-2xl font-bold tracking-tight">
          解锁 xHome 保险库
        </h1>
        <p className="mt-2 text-center text-sm text-[var(--ios-subtext)]">
          当前账号 <span className="font-semibold text-[var(--ios-text)]">{user?.username}</span>
          。为保障端到端加密安全，请输入个人数据密钥以在本地解密资料。
        </p>

        <form onSubmit={handleUnlock} className="mt-6 space-y-4">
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
            {submitting ? "正在本地派生密钥解密..." : "解锁进入主页"}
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
      </div>
    </div>
  );
}
