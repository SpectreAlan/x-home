"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  ArrowLeft,
  BellRing,
  KeyRound,
  Lock,
  ShieldCheck,
  User,
} from "lucide-react";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { securePost } from "@/lib/api-client";
import type { UserProfile } from "@/lib/types";

export default function LoginPage() {
  const router = useRouter();
  const { showToast } = useToast();
  const { unlockWithVaultKey } = useVault();

  const [step, setStep] = useState<1 | 2>(1);
  const [registrationEnabled, setRegistrationEnabled] = useState<boolean>(false);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [maskedHint, setMaskedHint] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [vaultKey, setVaultKey] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    securePost<{ registrationEnabled: boolean }>("/api/auth/public-config", {})
      .then((res) => setRegistrationEnabled(res.registrationEnabled))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => {
      setCooldown((c) => Math.max(0, c - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  const handleInitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      showToast("请输入账号和登录密码", "error");
      return;
    }
    setLoading(true);
    try {
      const res = await securePost<{
        challengeId: string;
        maskedHint: string;
      }>("/api/auth/login-init", {
        username: username.trim(),
        password,
      });
      setChallengeId(res.challengeId);
      setMaskedHint(res.maskedHint);
      setStep(2);
      setCooldown(45);
      showToast("验证码已通过 PushDeer 推送至你的设备", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "发送验证码失败", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (cooldown > 0 || loading) return;
    setLoading(true);
    try {
      const res = await securePost<{
        challengeId: string;
        maskedHint: string;
      }>("/api/auth/login-init", {
        username: username.trim(),
        password,
      });
      setChallengeId(res.challengeId);
      setMaskedHint(res.maskedHint);
      setCooldown(45);
      showToast("已重新发送 PushDeer 验证码", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "重发失败", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyAndUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(otpCode.trim())) {
      showToast("请输入 6 位 PushDeer 验证码", "error");
      return;
    }
    if (!vaultKey.trim()) {
      showToast("请输入个人数据密钥以解密保险库", "error");
      return;
    }

    setLoading(true);
    try {
      const res = await securePost<{ user: UserProfile }>(
        "/api/auth/login-verify",
        {
          challengeId,
          code: otpCode.trim(),
        }
      );

      try {
        await unlockWithVaultKey(vaultKey, {
          profileOverride: res.user,
          migrationPassword: res.user.needsDekProofMigration
            ? password
            : undefined,
        });
      } catch (vaultErr) {
        // Vault key wrong: clear server session so login does not stay half-authenticated
        await securePost("/api/auth/logout", {}).catch(() => {});
        throw vaultErr;
      }

      showToast(`欢迎回来，${res.user.username}`, "success");
      const params = new URLSearchParams(window.location.search);
      const rawRedirect = params.get("redirect");
      const safeTarget =
        rawRedirect && rawRedirect.startsWith("/") && !rawRedirect.startsWith("//")
          ? rawRedirect
          : "/";
      // Client-side replace preserves in-memory non-extractable CryptoKeys without writing secrets to storage
      router.replace(safeTarget);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "登录验证失败", "error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-gradient-to-br from-[#DCE9FF] via-[#F2F2F7] to-[#EDE3FF] p-5 dark:from-[#040B1A] dark:via-[#000000] dark:to-[#130822]">
      {/* Subtle Ambient Orbs */}
      <div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[#0A84FF]/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-[#AF52DE]/20 blur-3xl" />

      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 360, damping: 30 }}
        className="ios-glass relative z-10 w-full max-w-[420px] rounded-[30px] p-7 shadow-2xl sm:p-8"
      >
        <div className="mb-6 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-[20px] bg-gradient-to-br from-[#0A84FF] via-[#5856D6] to-[#AF52DE] text-3xl font-bold text-white shadow-lg shadow-indigo-500/30">
            x
          </div>
          <h1 className="text-[26px] font-bold tracking-tight">xHome</h1>
          <p className="mt-1 text-sm text-[var(--ios-subtext)]">
            端到端加密个人主页 · 便签 / 密码库 / 文件备份
          </p>
        </div>

        <AnimatePresence mode="wait">
          {step === 1 ? (
            <motion.form
              key="step1"
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              onSubmit={handleInitLogin}
              className="space-y-4"
            >
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]">
                  账号
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="输入用户名 (如 xHome)"
                    className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]">
                  登录密码
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="输入登录密码"
                    className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="ios-btn-primary mt-2 flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-[15px] font-semibold"
              >
                <BellRing className="h-4 w-4" />
                {loading ? "正在验证并推送验证码..." : "获取 PushDeer 登录验证码"}
              </button>
            </motion.form>
          ) : (
            <motion.form
              key="step2"
              initial={{ opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 12 }}
              onSubmit={handleVerifyAndUnlock}
              className="space-y-4"
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ios-tint)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> 返回上一步
                </button>
                <span className="text-[11px] text-[var(--ios-subtext)]">
                  PushKey: {maskedHint}
                </span>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-medium text-[var(--ios-subtext)]">
                    PushDeer 6 位验证码
                  </label>
                  <button
                    type="button"
                    disabled={cooldown > 0 || loading}
                    onClick={handleResendOtp}
                    className="text-xs font-medium text-[var(--ios-tint)] disabled:opacity-45"
                  >
                    {cooldown > 0 ? `${cooldown}s 后重发` : "重新发送"}
                  </button>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) =>
                    setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  placeholder="输入 6 位数字验证码"
                  autoFocus
                  className="ios-input w-full rounded-2xl px-4 py-3.5 text-center font-mono text-xl tracking-[0.45em]"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]">
                  个人数据密钥 (Vault Key，仅在本地解密数据库)
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    type="password"
                    value={vaultKey}
                    onChange={(e) => setVaultKey(e.target.value)}
                    placeholder="输入注册时设置的个人密钥"
                    className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="ios-btn-primary mt-2 flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-[15px] font-semibold"
              >
                <ShieldCheck className="h-4 w-4" />
                {loading ? "正在验证并本地解密..." : "验证并解锁进入"}
              </button>
            </motion.form>
          )}
        </AnimatePresence>

        <div className="mt-6 border-t border-[var(--ios-border)] pt-4 text-center text-xs text-[var(--ios-subtext)]">
          {registrationEnabled ? (
            <p>
              还没有账号？{" "}
              <Link
                href="/register"
                className="font-semibold text-[var(--ios-tint)] hover:underline"
              >
                立即注册并配置密钥
              </Link>
            </p>
          ) : (
            <p>新用户注册通道已由管理员关闭</p>
          )}
          <p className="mt-2 text-[11px] opacity-75">
            全链路 ECDH 加密传输 · 数据库 AES-256-GCM 密文存储
          </p>
        </div>
      </motion.div>
    </div>
  );
}
