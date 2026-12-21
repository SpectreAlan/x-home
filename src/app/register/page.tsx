"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Dices,
  KeyRound,
  Lock,
  ShieldAlert,
  User,
} from "lucide-react";
import { useToast } from "@/components/providers/ToastProvider";
import { XHomeLogo } from "@/components/ui/XHomeLogo";
import { securePost } from "@/lib/api-client";
import { generateArchivePassword } from "@/lib/crypto/file-crypto";
import {
  computeDekProof,
  deriveKEK,
  generateRawDEK,
  generateVersionedVaultSalt,
  verifyRotatedVaultMaterial,
  wrapBytesWithKEK,
  wrapDEKWithAdminPublicKey,
} from "@/lib/crypto/vault";

export default function RegisterPage() {
  const router = useRouter();
  const { showToast } = useToast();

  const [configLoaded, setConfigLoaded] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [adminPublicKey, setAdminPublicKey] = useState("");

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [vaultKey, setVaultKey] = useState("");
  const [confirmVaultKey, setConfirmVaultKey] = useState("");
  const [pushdeerKey, setPushdeerKey] = useState("");
  const [pushTested, setPushTested] = useState(false);
  const [testingPush, setTestingPush] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    securePost<{ registrationEnabled: boolean; adminPublicKey: string }>(
      "/api/auth/public-config",
      {}
    )
      .then((res) => {
        setRegistrationEnabled(res.registrationEnabled);
        setAdminPublicKey(res.adminPublicKey);
      })
      .catch(() => {
        showToast("加载系统配置失败，请检查数据库连接", "error");
      })
      .finally(() => setConfigLoaded(true));
  }, [showToast]);

  const handleTestPush = async () => {
    if (!pushdeerKey.trim()) {
      showToast("请先输入 PushDeer Key", "error");
      return;
    }
    setTestingPush(true);
    try {
      await securePost("/api/auth/test-pushdeer", {
        pushdeerKey: pushdeerKey.trim(),
      });
      setPushTested(true);
      showToast("测试推送已发出，请查看手机通知", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "测试推送失败", "error");
    } finally {
      setTestingPush(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || username.trim().length < 3) {
      showToast("用户名至少 3 个字符", "error");
      return;
    }
    if (password.length < 8) {
      showToast("登录密码至少 8 位", "error");
      return;
    }
    if (password !== confirmPassword) {
      showToast("两次输入的登录密码不一致", "error");
      return;
    }
    if (vaultKey.length < 10) {
      showToast("个人数据密钥至少 10 位，建议使用随机大小写字母与数字组合", "error");
      return;
    }
    if (vaultKey === password) {
      showToast("个人数据密钥不得与登录密码相同", "error");
      return;
    }
    if (vaultKey !== confirmVaultKey) {
      showToast("两次输入的个人数据密钥不一致", "error");
      return;
    }
    if (!pushdeerKey.trim()) {
      showToast("请绑定 PushDeer Key", "error");
      return;
    }
    if (!adminPublicKey) {
      showToast("系统加密公钥未就绪，请刷新重试", "error");
      return;
    }

    setSubmitting(true);
    try {
      // Client-side Dual-Key Envelope Key Generation with OWASP v2 PBKDF2-SHA256 600,000 iterations
      const vaultSalt = generateVersionedVaultSalt();
      const userKek = await deriveKEK(vaultKey, vaultSalt);
      const rawDek = generateRawDEK();
      let dekWrappedUser: string;
      let dekWrappedAdmin: string;
      let dekProofHash: string;
      try {
        [dekWrappedUser, dekWrappedAdmin, dekProofHash] = await Promise.all([
          wrapBytesWithKEK(rawDek, userKek),
          wrapDEKWithAdminPublicKey(rawDek, adminPublicKey),
          computeDekProof(rawDek, vaultSalt),
        ]);

        // Pre-submit local cryptographic self-verification before sending registration payload
        await verifyRotatedVaultMaterial({
          newVaultKey: vaultKey,
          newVaultSalt: vaultSalt,
          expectedRawDek: rawDek,
          newDekWrappedUser: dekWrappedUser,
          newDekProof: dekProofHash,
        });
      } finally {
        rawDek.fill(0);
      }

      await securePost("/api/auth/register", {
        username: username.trim(),
        password,
        vaultSalt,
        dekWrappedUser,
        dekWrappedAdmin,
        dekProofHash,
        pushdeerKey: pushdeerKey.trim(),
      });

      showToast("注册成功！请使用账号密码 + PushDeer 验证码登录", "success");
      router.replace("/login");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "注册失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-gradient-to-br from-[#DCE9FF] via-[#F2F2F7] to-[#EDE3FF] p-5 dark:from-[#040B1A] dark:via-[#000000] dark:to-[#130822]">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        className="ios-glass relative z-10 w-full max-w-[460px] rounded-[30px] p-7 shadow-2xl sm:p-8"
      >
        <div className="mb-5 text-center">
          <div className="mb-3 flex justify-center">
            <XHomeLogo size={56} />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">创建 xHome 空间</h1>
          <p className="mt-1 text-xs text-[var(--ios-subtext)]">
            个人密钥仅用于本地加解密，服务器永不保存你的密钥明文
          </p>
        </div>

        {!configLoaded ? (
          <div className="flex justify-center py-12">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-[var(--ios-tint)] border-t-transparent" />
          </div>
        ) : !registrationEnabled ? (
          <div className="space-y-5 py-6 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FF3B30]/12 text-[#FF3B30]">
              <ShieldAlert className="h-7 w-7" />
            </div>
            <div>
              <h2 className="text-base font-semibold">注册通道已关闭</h2>
              <p className="mt-1 text-sm text-[var(--ios-subtext)]">
                管理员当前关闭了新用户注册，请联系管理员开启。
              </p>
            </div>
            <Link
              href="/login"
              className="ios-btn-primary inline-flex w-full items-center justify-center rounded-2xl py-3 text-sm font-semibold"
            >
              返回登录页
            </Link>
          </div>
        ) : (
          <form onSubmit={handleRegister} className="space-y-3.5">
            <div>
              <label
                htmlFor="reg-username"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                用户名（字母/数字/下划线）
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                <input
                  id="reg-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="3-32位用户名"
                  className="ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="reg-password"
                  className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  登录密码（≥8位）
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="reg-password"
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="登录密码"
                    className="ios-input w-full rounded-2xl py-3 pl-9 pr-3 text-sm"
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor="reg-confirm-password"
                  className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  确认登录密码
                </label>
                <input
                  id="reg-confirm-password"
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入密码"
                  className="ios-input w-full rounded-2xl px-3.5 py-3 text-sm"
                />
              </div>
            </div>

            <div className="rounded-2xl bg-[#FF9500]/10 p-3 text-xs text-[#C46B00] dark:text-[#FF9F0A]">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    <strong>个人数据密钥（Vault Key）</strong>用于派生加密密钥保护所有便签、网址与文件。请勿使用生日或常用词，强烈建议使用随机密钥并妥善存入密码管理器！
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const randKey = generateArchivePassword(16);
                    setVaultKey(randKey);
                    setConfirmVaultKey(randKey);
                    await navigator.clipboard
                      .writeText(randKey)
                      .then(() =>
                        showToast(
                          "已生成 16 位随机个人密钥并复制到剪贴板，请立即妥善保存",
                          "success"
                        )
                      )
                      .catch(() =>
                        showToast("已生成 16 位随机个人密钥，请妥善记录", "info")
                      );
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#FF9500]/18 px-2.5 py-1.5 text-[11px] font-semibold text-[#A85600] transition hover:bg-[#FF9500]/28 dark:text-[#FFB340]"
                >
                  <Dices className="h-3.5 w-3.5" /> 随机生成
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="reg-vault-key"
                  className="mb-1 block whitespace-nowrap text-xs font-medium text-[var(--ios-subtext)]"
                >
                  个人数据密钥（≥10 位）
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="reg-vault-key"
                    name="vaultKey"
                    type="password"
                    value={vaultKey}
                    onChange={(e) => setVaultKey(e.target.value)}
                    placeholder="设置加密密钥"
                    className="ios-input w-full rounded-2xl py-3 pl-9 pr-3 text-sm"
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor="reg-confirm-vault-key"
                  className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  确认个人密钥
                </label>
                <input
                  id="reg-confirm-vault-key"
                  name="confirmVaultKey"
                  type="password"
                  value={confirmVaultKey}
                  onChange={(e) => setConfirmVaultKey(e.target.value)}
                  placeholder="再次输入密钥"
                  className="ios-input w-full rounded-2xl px-3.5 py-3 text-sm"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="reg-pushdeer-key"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                绑定 PushDeer Key（注册时服务端将自动验证推送可达性）
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <BellRing className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="reg-pushdeer-key"
                    name="pushdeerKey"
                    type="text"
                    value={pushdeerKey}
                    onChange={(e) => {
                      setPushdeerKey(e.target.value);
                      setPushTested(false);
                    }}
                    placeholder="PDUxxxxxxxx..."
                    className="ios-input w-full rounded-2xl py-3 pl-9 pr-3 text-sm"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleTestPush}
                  disabled={testingPush}
                  className="flex shrink-0 items-center gap-1 rounded-2xl bg-zinc-500/15 px-3.5 text-xs font-semibold transition hover:bg-zinc-500/25"
                >
                  {pushTested ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#34C759]" />
                  ) : null}
                  {testingPush ? "测试中" : "测试推送"}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="ios-btn-primary mt-2 w-full rounded-2xl py-3.5 text-[15px] font-semibold"
            >
              {submitting ? "正在生成加密密钥并注册..." : "完成注册"}
            </button>

            <p className="pt-2 text-center text-xs text-[var(--ios-subtext)]">
              已有账号？{" "}
              <Link
                href="/login"
                className="font-semibold text-[var(--ios-tint)] hover:underline"
              >
                返回登录
              </Link>
            </p>
          </form>
        )}
      </motion.div>
    </div>
  );
}
