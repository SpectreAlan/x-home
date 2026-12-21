"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  BellRing,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  User,
  ArrowRightCircle
} from "lucide-react";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { XHomeLogo, XHomeWordmark } from "@/components/ui/XHomeLogo";
import { securePost } from "@/lib/api-client";
import { sanitizeSafeRedirectPath } from "@/lib/safe-redirect";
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
  const [otpConsumedMessage, setOtpConsumedMessage] = useState<string | null>(
    null
  );
  const [logoutFailedWarning, setLogoutFailedWarning] = useState(false);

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
      setOtpCode("");
      setOtpConsumedMessage(null);
      setLogoutFailedWarning(false);
      setStep(2);
      setCooldown(45);
      showToast("验证码已推送至你的设备", "success");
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
      setOtpCode("");
      setOtpConsumedMessage(null);
      setLogoutFailedWarning(false);
      setCooldown(45);
      showToast("已重新发送 PushDeer 验证码，请输入新验证码", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "重发失败", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleBackToStep1 = () => {
    setStep(1);
    setChallengeId("");
    setOtpCode("");
    setVaultKey("");
    setOtpConsumedMessage(null);
    setLogoutFailedWarning(false);
  };

  const handleVerifyAndUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challengeId) {
      showToast("刚才的验证码已使用作废，请先点击「重新发送」获取新验证码", "error");
      return;
    }
    if (!/^\d{6}$/.test(otpCode.trim())) {
      showToast("请输入 6 位数字验证码", "error");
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
        const unlocked = await unlockWithVaultKey(vaultKey, {
          profileOverride: res.user,
        });
        if (!unlocked) {
          return;
        }
      } catch (vaultErr) {
        // Server OTP challenge has ALREADY been consumed! Clear stale challenge/code & revoke half-auth session
        setChallengeId("");
        setOtpCode("");
        setVaultKey("");

        let logoutOk = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await securePost("/api/auth/logout", {});
            logoutOk = true;
            break;
          } catch {
            // Retry once if transient error
          }
        }
        setLogoutFailedWarning(!logoutOk);
        setOtpConsumedMessage(
          vaultErr instanceof Error
            ? `${vaultErr.message}。刚才的验证码已使用作废，请重新获取验证码后再输入正确密钥。`
            : "个人数据密钥不正确，刚才的验证码已使用作废，请重新获取验证码后再试。"
        );
        throw new Error(
          "个人数据密钥不正确，刚才的验证码已作废，请重新获取验证码"
        );
      }

      showToast(`欢迎回来，${res.user.username}`, "success");
      const params = new URLSearchParams(window.location.search);
      const safeTarget = sanitizeSafeRedirectPath(
        params.get("redirect"),
        window.location.origin
      );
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
          <div className="mb-4 flex justify-center">
            <XHomeLogo size={68} />
          </div>
          <h1>
            <XHomeWordmark className="text-[28px]" />
          </h1>
          <p className="mt-1 text-sm text-[var(--ios-subtext)]">
            端到端加密个人主页 · 便签 / 密码 / 2FA / 提醒 / 文件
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
                <label
                  htmlFor="login-username"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  账号
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="login-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="请输入用户名"
                    className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  登录密码
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="login-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入登录密码"
                    className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="ios-btn-primary mt-2 flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-[15px] font-semibold"
              >
                <ArrowRightCircle className="h-4 w-4" />
                {loading ? "正在验证,请稍后..." : "下一步"}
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
                  onClick={handleBackToStep1}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ios-tint)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> 返回上一步
                </button>
                <span className="text-[11px] text-[var(--ios-subtext)]">
                  PushKey: {maskedHint}
                </span>
              </div>

              {otpConsumedMessage && (
                <div
                  role="alert"
                  className="space-y-2.5 rounded-2xl bg-[#FF9500]/12 p-3.5 text-xs text-[#B25A00] dark:text-[#FF9F0A]"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div className="space-y-1">
                      <p className="font-semibold">需要重新获取验证码</p>
                      <p className="leading-relaxed opacity-95">
                        {otpConsumedMessage}
                      </p>
                      {logoutFailedWarning && (
                        <p className="font-medium text-[#FF3B30]">
                          提示：刚才未能确认清理临时会话，建议刷新页面或点击下方重新登录。
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 pl-6">
                    <button
                      type="button"
                      disabled={cooldown > 0 || loading}
                      onClick={handleResendOtp}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#FF9500] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {cooldown > 0
                        ? `${cooldown}s 后重新发送`
                        : "立即重新发送验证码"}
                    </button>
                    <button
                      type="button"
                      onClick={handleBackToStep1}
                      className="rounded-xl bg-zinc-500/15 px-3 py-1.5 text-xs font-medium text-[var(--ios-text)] transition hover:bg-zinc-500/25"
                    >
                      返回修改账号密码
                    </button>
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="login-otp"
                    className="text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    验证码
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
                <div className="relative">
                  <BellRing className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="login-otp"
                    name="otpCode"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) =>
                      setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    placeholder={
                      challengeId ? "请输入验证码" : "请先重新发送获取新验证码"
                    }
                    autoFocus
                    className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 font-mono text-sm tracking-[0.45em] placeholder:font-sans placeholder:tracking-normal"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-vault-key"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  个人数据密钥
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="login-vault-key"
                    name="vaultKey"
                    type="password"
                    value={vaultKey}
                    onChange={(e) => setVaultKey(e.target.value)}
                    placeholder="请输入注册时设置的个人密钥"
                    className="ios-input w-full rounded-2xl py-3.5 pl-10 pr-4 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !challengeId}
                className="ios-btn-primary mt-2 flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-[15px] font-semibold disabled:opacity-50"
              >
                <ShieldCheck className="h-4 w-4" />
                {loading
                  ? "正在验证并本地解密..."
                  : !challengeId
                    ? "请先重新发送验证码"
                    : "验证并解锁进入"}
              </button>
            </motion.form>
          )}
        </AnimatePresence>

        <div className="mt-6 border-t border-[var(--ios-border)] pt-4 text-center text-xs text-[var(--ios-subtext)]">
          {registrationEnabled && (
            <p className="mb-2">
              还没有账号？{" "}
              <Link
                href="/register"
                className="font-semibold text-[var(--ios-tint)] hover:underline"
              >
                立即注册并配置密钥
              </Link>
            </p>
          )}
          <p className="text-[11px] opacity-75">
            全链路 ECDH 加密传输 · 数据库 AES-256-GCM 密文存储
          </p>
        </div>
      </motion.div>
    </div>
  );
}
