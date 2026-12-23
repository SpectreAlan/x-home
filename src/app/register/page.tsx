"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BellRing,
  Check,
  CheckCircle2,
  Copy,
  Dices,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Send,
  ShieldAlert,
  Sparkles,
  User,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { LanguageToggle } from "@/components/ui/LanguageToggle";
import {
  PushChannelFields,
  buildStrictPushConfig,
  createEmptyPushDraft,
  type PushChannelDraft,
  type PushFieldKey,
} from "@/components/ui/PushChannelFields";
import { XHomeLogo } from "@/components/ui/XHomeLogo";
import { copyTextToClipboard } from "@/lib/clipboard";
import { ClientApiError, securePost } from "@/lib/api-client";
import { useFieldErrors } from "@/lib/use-field-errors";
import {
  EMAIL_MAX_LENGTH,
  PASSWORD_ALLOWED_CHARS_REGEX,
  PASSWORD_LOWERCASE_REGEX,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_SPECIAL_REGEX,
  PASSWORD_UPPERCASE_REGEX,
  USERNAME_ALLOWED_CHARS_REGEX,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  normalizeEmail,
  validateAccountPassword,
  validateEmail,
  validateUsername,
} from "@/lib/auth-validation";
import { generateArchivePassword } from "@/lib/crypto/archive-password";
import {
  computeDekProof,
  deriveKEK,
  generateRawDEK,
  generateVersionedVaultSalt,
  verifyRotatedVaultMaterial,
  wrapBytesWithKEK,
} from "@/lib/crypto/vault";
import { translate } from "@/lib/i18n";
import type { PushChannelConfig } from "@/lib/push/types";
import type { UserProfile } from "@/lib/types";

type RegisterStep = 1 | 2 | 3;
type RegisterMode = "email" | "username";

function RuleChip({
  label,
  passed,
  touched,
}: {
  label: string;
  passed: boolean;
  touched: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold transition-colors ${
        passed
          ? "bg-[#34C759]/14 text-[#248A3D] dark:text-[#30D158]"
          : touched
            ? "bg-[#FF3B30]/12 text-[#D70015] dark:text-[#FF6961]"
            : "bg-zinc-500/10 text-[var(--ios-subtext)]"
      }`}
    >
      <Check
        className={`h-2.5 w-2.5 transition-opacity ${
          passed ? "opacity-100" : "opacity-35"
        }`}
      />
      {label}
    </span>
  );
}

export default function RegisterPage() {
  const router = useRouter();
  const { showToast } = useToast();
  const { unlockWithVaultKey } = useVault();
  const { locale, t } = useI18n();

  const [configLoaded, setConfigLoaded] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(false);

  // Stepper state
  const [step, setStep] = useState<RegisterStep>(1);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [registerMode, setRegisterMode] = useState<RegisterMode>("email");

  // Step 1: Account credentials (email or username)
  const [email, setEmail] = useState("");
  const [verifiedEmail, setVerifiedEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [checkingIdentity, setCheckingIdentity] = useState(false);
  const [verifiedUsername, setVerifiedUsername] = useState("");

  // Step 2: Zero-Knowledge Vault Key
  const [vaultKey, setVaultKey] = useState("");
  const [confirmVaultKey, setConfirmVaultKey] = useState("");
  const [showVaultKey, setShowVaultKey] = useState(false);

  // Step 3: Pluggable Multi-Channel Push + Registration OTP Verification
  const [pushDraft, setPushDraft] = useState<PushChannelDraft>(() =>
    createEmptyPushDraft("pushdeer")
  );
  const [otpToken, setOtpToken] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [sendingOtp, setSendingOtp] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  type RegisterField =
    | "email"
    | "username"
    | "password"
    | "confirmPassword"
    | "vaultKey"
    | "confirmVaultKey"
    | "otpCode";
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<RegisterField>();
  const [invalidPushField, setInvalidPushField] = useState<PushFieldKey | null>(
    null
  );

  useEffect(() => {
    securePost<{ registrationEnabled: boolean }>(
      "/api/auth/public-config",
      {}
    )
      .then((res) => {
        setRegistrationEnabled(res.registrationEnabled);
      })
      .catch(() => {
        showToast(t("register.loadConfigFailed"), "error");
      })
      .finally(() => setConfigLoaded(true));
  }, [showToast, t]);

  const isOtpCoolingDown = otpCooldown > 0;
  useEffect(() => {
    if (!isOtpCoolingDown) return;
    const timer = window.setInterval(() => {
      setOtpCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOtpCoolingDown]);

  // Live micro-validation indicators
  const normalizedEmail = normalizeEmail(email);
  const trimmedUsername = username.trim();
  const uTouched = trimmedUsername.length > 0;
  const uLenOk =
    trimmedUsername.length >= USERNAME_MIN_LENGTH &&
    trimmedUsername.length <= USERNAME_MAX_LENGTH;
  const uStartOk = /^[A-Za-z]/.test(trimmedUsername);
  const uCharsOk =
    trimmedUsername.length > 0 &&
    USERNAME_ALLOWED_CHARS_REGEX.test(trimmedUsername);

  const pTouched = password.length > 0;
  const pLenOk =
    password.length >= PASSWORD_MIN_LENGTH &&
    password.length <= PASSWORD_MAX_LENGTH;
  const pUpperOk = PASSWORD_UPPERCASE_REGEX.test(password);
  const pLowerOk = PASSWORD_LOWERCASE_REGEX.test(password);
  const pAsciiOk =
    password.length > 0 && PASSWORD_ALLOWED_CHARS_REGEX.test(password);
  const pSpecialOk = pAsciiOk && PASSWORD_SPECIAL_REGEX.test(password);

  const vkTouched = vaultKey.length > 0;
  const vkLenOk = vaultKey.length >= 10;
  const vkDiffOk = vaultKey.length > 0 && vaultKey !== password;
  const vkMatchOk = vaultKey.length > 0 && vaultKey === confirmVaultKey;

  const switchRegisterMode = (nextMode: RegisterMode) => {
    if (nextMode === registerMode) return;
    setRegisterMode(nextMode);
    clearAllErrors();
    setInvalidPushField(null);
    setOtpToken("");
    setOtpCode("");
    setOtpCooldown(0);
  };

  const goToStep = (next: RegisterStep) => {
    clearAllErrors();
    setInvalidPushField(null);
    setDirection(next > step ? 1 : -1);
    setStep(next);
  };

  const validateStep1 = (): boolean => {
    if (registerMode === "email") {
      const eCheck = validateEmail(email, locale);
      if (!eCheck.ok) {
        markInvalid("email");
        showToast(eCheck.error, "error");
        return false;
      }
    } else {
      const uCheck = validateUsername(username, locale);
      if (!uCheck.ok) {
        markInvalid("username");
        showToast(uCheck.error, "error");
        return false;
      }
    }
    const pCheck = validateAccountPassword(password, locale);
    if (!pCheck.ok) {
      markInvalid("password");
      showToast(pCheck.error, "error");
      return false;
    }
    if (password !== confirmPassword) {
      markInvalid("confirmPassword");
      showToast(t("register.passwordMismatch"), "error");
      return false;
    }
    return true;
  };

  const validateStep2 = (): boolean => {
    if (vaultKey.length < 10) {
      markInvalid("vaultKey");
      showToast(t("register.vaultKeyMinErr"), "error");
      return false;
    }
    if (vaultKey === password) {
      markInvalid("vaultKey");
      showToast(t("vault.vaultKeySameAsPassword"), "error");
      return false;
    }
    if (vaultKey !== confirmVaultKey) {
      markInvalid("confirmVaultKey");
      showToast(t("register.vaultKeyMismatch"), "error");
      return false;
    }
    return true;
  };

  const ensureIdentityAvailable = async (): Promise<boolean> => {
    if (registerMode === "email") {
      if (verifiedEmail && verifiedEmail === normalizedEmail) {
        return true;
      }
      setCheckingIdentity(true);
      try {
        const res = await securePost<{ available: boolean }>(
          "/api/auth/register",
          {
            action: "check-email",
            email: normalizedEmail,
            locale,
          }
        );
        if (!res.available) {
          setVerifiedEmail("");
          markInvalid("email");
          showToast(t("register.emailTakenErr"), "error");
          return false;
        }
        setVerifiedEmail(normalizedEmail);
        return true;
      } catch (err) {
        markInvalid("email");
        showToast(
          err instanceof Error ? err.message : t("register.checkEmailFailed"),
          "error"
        );
        return false;
      } finally {
        setCheckingIdentity(false);
      }
    }

    if (verifiedUsername && verifiedUsername === trimmedUsername) {
      return true;
    }
    setCheckingIdentity(true);
    try {
      const res = await securePost<{ available: boolean }>(
        "/api/auth/register",
        {
          action: "check-username",
          username: trimmedUsername,
          locale,
        }
      );
      if (!res.available) {
        setVerifiedUsername("");
        markInvalid("username");
        showToast(t("register.usernameTakenErr"), "error");
        return false;
      }
      setVerifiedUsername(trimmedUsername);
      return true;
    } catch (err) {
      markInvalid("username");
      showToast(
        err instanceof Error ? err.message : t("register.checkUsernameFailed"),
        "error"
      );
      return false;
    } finally {
      setCheckingIdentity(false);
    }
  };

  const handleStepHeaderClick = async (target: RegisterStep) => {
    if (target === step || checkingIdentity || submitting) return;
    if (target < step) {
      goToStep(target);
      return;
    }
    if (!validateStep1()) return;
    const available = await ensureIdentityAvailable();
    if (!available) return;

    if (target === 2) {
      goToStep(2);
    } else if (target === 3 && validateStep2()) {
      goToStep(3);
    }
  };

  const handleSendRegisterOtp = async () => {
    if (sendingOtp || otpCooldown > 0) return;
    if (!validateStep1()) {
      goToStep(1);
      return;
    }

    let pushChannelPayload:
      | { label?: string; config: PushChannelConfig }
      | undefined;

    if (registerMode === "username") {
      const built = buildStrictPushConfig(pushDraft, locale);
      if (!built.ok) {
        setInvalidPushField(built.field);
        showToast(built.error, "error");
        return;
      }
      setInvalidPushField(null);
      pushChannelPayload = {
        label: pushDraft.label.trim() || undefined,
        config: built.config,
      };
    }

    setSendingOtp(true);
    try {
      const res = await securePost<{
        otpToken: string;
        expiresInSeconds: number;
        providerName: string;
      }>("/api/auth/register", {
        action: "send-otp",
        mode: registerMode,
        ...(registerMode === "email"
          ? { email: normalizedEmail }
          : {
              username: trimmedUsername,
              pushChannel: pushChannelPayload,
            }),
        locale,
      });
      setOtpToken(res.otpToken);
      setOtpCode("");
      setOtpCooldown(45);
      showToast(
        registerMode === "email"
          ? t("register.emailOtpSentToast", { email: normalizedEmail })
          : t("register.otpSentToast", { provider: res.providerName }),
        "success"
      );
    } catch (err) {
      if (err instanceof ClientApiError && err.status === 409) {
        if (registerMode === "email") {
          setVerifiedEmail("");
          goToStep(1);
          markInvalid("email");
        } else if (pushDraft.type === "email") {
          setInvalidPushField("emailAddress");
        } else {
          setVerifiedUsername("");
          goToStep(1);
          markInvalid("username");
        }
      } else if (err instanceof ClientApiError && err.status === 401) {
        markInvalid("otpCode");
      }
      showToast(
        err instanceof Error ? err.message : t("register.sendOtpFailed"),
        "error"
      );
    } finally {
      setSendingOtp(false);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step === 1) {
      if (checkingIdentity) return;
      if (!validateStep1()) return;
      const available = await ensureIdentityAvailable();
      if (available) goToStep(2);
      return;
    }
    if (step === 2) {
      if (validateStep2()) goToStep(3);
      return;
    }

    if (!validateStep1()) {
      goToStep(1);
      return;
    }
    if (!validateStep2()) {
      goToStep(2);
      return;
    }

    let pushChannelPayload:
      | { label?: string; config: PushChannelConfig }
      | undefined;

    if (registerMode === "username") {
      const builtPush = buildStrictPushConfig(pushDraft, locale);
      if (!builtPush.ok) {
        setInvalidPushField(builtPush.field);
        showToast(builtPush.error, "error");
        return;
      }
      pushChannelPayload = {
        label: pushDraft.label.trim() || undefined,
        config: builtPush.config,
      };
    }

    if (!otpToken) {
      markInvalid("otpCode");
      showToast(
        registerMode === "email"
          ? t("register.emailOtpRequiredErr")
          : t("register.otpRequiredErr"),
        "error"
      );
      return;
    }
    if (!/^\d{6}$/.test(otpCode.trim())) {
      markInvalid("otpCode");
      showToast(
        registerMode === "email"
          ? t("register.emailOtpInvalidErr")
          : t("register.otpInvalidErr"),
        "error"
      );
      return;
    }

    setSubmitting(true);
    try {
      const vaultSalt = generateVersionedVaultSalt();
      const userKek = await deriveKEK(vaultKey, vaultSalt);
      const rawDek = generateRawDEK();
      let dekWrappedUser: string;
      let dekProofHash: string;
      try {
        [dekWrappedUser, dekProofHash] = await Promise.all([
          wrapBytesWithKEK(rawDek, userKek),
          computeDekProof(rawDek, vaultSalt),
        ]);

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

      const res = await securePost<{ user: UserProfile }>(
        "/api/auth/register",
        {
          action: "complete",
          mode: registerMode,
          ...(registerMode === "email"
            ? { email: normalizedEmail }
            : {
                username: trimmedUsername,
                pushChannel: pushChannelPayload,
              }),
          password,
          vaultSalt,
          dekWrappedUser,
          dekProofHash,
          otpToken,
          otpCode: otpCode.trim(),
          locale,
        }
      );

      // Immediately unlock in-memory DEK & server session and jump straight to Home!
      try {
        const unlocked = await unlockWithVaultKey(vaultKey, {
          profileOverride: res.user,
        });
        if (unlocked) {
          showToast(
            translate(
              res.user.locale,
              registerMode === "email"
                ? "register.emailWelcomeSignedInToast"
                : "register.welcomeSignedInToast",
              {
                username: res.user.username,
              }
            ),
            "success"
          );
          router.replace("/");
          return;
        }
      } catch {
        // Fallback cleanly to /login if post-signup unlock handshake fails transiently
      }

      router.replace("/login");
    } catch (err) {
      if (err instanceof ClientApiError && err.status === 409) {
        if (registerMode === "email") {
          setVerifiedEmail("");
          goToStep(1);
          markInvalid("email");
        } else if (pushDraft.type === "email") {
          setInvalidPushField("emailAddress");
        } else {
          setVerifiedUsername("");
          goToStep(1);
          markInvalid("username");
        }
      } else if (err instanceof ClientApiError && err.status === 401) {
        markInvalid("otpCode");
      }
      showToast(
        err instanceof Error ? err.message : t("register.failedToast"),
        "error"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const steps: Array<{
    id: RegisterStep;
    title: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: 1,
      title: t("register.step1Title"),
      subtitle:
        registerMode === "email"
          ? t("register.step1EmailSubtitle")
          : t("register.step1Subtitle"),
      icon: registerMode === "email" ? Mail : User,
    },
    {
      id: 2,
      title: t("register.step2Title"),
      subtitle: t("register.step2Subtitle"),
      icon: KeyRound,
    },
    {
      id: 3,
      title:
        registerMode === "email"
          ? t("register.step3EmailTitle")
          : t("register.step3Title"),
      subtitle:
        registerMode === "email"
          ? t("register.step3EmailSubtitle")
          : t("register.step3Subtitle"),
      icon: registerMode === "email" ? Mail : BellRing,
    },
  ];

  const activeStepMeta = steps[step - 1];

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-gradient-to-br from-[#DCE9FF] via-[#F2F2F7] to-[#EDE3FF] p-4 sm:p-6 dark:from-[#040B1A] dark:via-[#000000] dark:to-[#130822]">
      {/* Subtle Ambient Glow */}
      <div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[#007AFF]/18 blur-3xl dark:bg-[#0A84FF]/15" />
      <div className="pointer-events-none absolute -bottom-24 -right-24 h-72 w-72 rounded-full bg-[#5856D6]/18 blur-3xl dark:bg-[#5E5CE6]/15" />

      {/* Top-Right Language Switcher */}
      <div className="fixed right-4 top-4 z-20 sm:right-6 sm:top-6">
        <LanguageToggle />
      </div>

      <div className="ios-glass ios-card-enter relative z-10 w-full max-w-[464px] rounded-[32px] p-6 shadow-2xl sm:p-8">
        {/* Brand Header */}
        <div className="mb-5 text-center">
          <div className="mb-3 flex justify-center">
            <XHomeLogo size={50} />
          </div>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
            {t("register.title")}
          </h1>
          <p className="mt-1 text-xs text-[var(--ios-subtext)]">
            {registrationEnabled || !configLoaded
              ? activeStepMeta.subtitle
              : t("register.subtitle")}
          </p>
        </div>

        {!configLoaded ? (
          <div className="flex justify-center py-14">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-[var(--ios-tint)] border-t-transparent" />
          </div>
        ) : !registrationEnabled ? (
          <div className="space-y-5 py-6 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FF3B30]/12 text-[#FF3B30]">
              <ShieldAlert className="h-7 w-7" />
            </div>
            <div>
              <h2 className="text-base font-semibold">
                {t("register.closedTitle")}
              </h2>
              <p className="mt-1 text-sm text-[var(--ios-subtext)]">
                {t("register.closedDesc")}
              </p>
            </div>
            <Link
              href="/login"
              className="ios-btn-primary inline-flex w-full items-center justify-center rounded-2xl py-3 text-sm font-semibold"
            >
              {t("register.backToLogin")}
            </Link>
          </div>
        ) : (
          <form onSubmit={handleFormSubmit} className="space-y-5">
            {/* iOS 3-Step Guided Progress Bar */}
            <div className="rounded-2xl bg-zinc-500/[0.08] p-1.5">
              <div className="grid grid-cols-3 gap-1">
                {steps.map((s) => {
                  const Icon = s.icon;
                  const isCurrent = step === s.id;
                  const isDone = step > s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => void handleStepHeaderClick(s.id)}
                      className={`relative flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-semibold transition-all ${
                        isCurrent
                          ? "bg-[var(--ios-surface)] text-[var(--ios-text)] shadow-sm"
                          : isDone
                            ? "text-[#248A3D] hover:bg-zinc-500/10 dark:text-[#30D158]"
                            : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
                      }`}
                    >
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                          isDone
                            ? "bg-[#34C759] text-white"
                            : isCurrent
                              ? "bg-[var(--ios-tint)] text-white"
                              : "bg-zinc-500/20 text-[var(--ios-subtext)]"
                        }`}
                      >
                        {isDone ? (
                          <Check className="h-2.5 w-2.5 stroke-[3]" />
                        ) : (
                          <Icon className="h-2.5 w-2.5" />
                        )}
                      </span>
                      <span className="truncate">{s.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Animated Step Content */}
            <div className="overflow-hidden">
              <AnimatePresence mode="wait" initial={false}>
                {step === 1 && (
                  <motion.div
                    key="step-1"
                    initial={{ opacity: 0, x: direction * 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: direction * -20 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                    className="space-y-4"
                  >
                    {/* Mode Toggle: Email Registration vs Username Registration */}
                    <div
                      role="tablist"
                      aria-label={t("register.title")}
                      className="grid grid-cols-2 gap-1 rounded-2xl bg-zinc-500/12 p-1"
                    >
                      {(
                        [
                          {
                            id: "email",
                            label: t("register.modeEmail"),
                            icon: Mail,
                          },
                          {
                            id: "username",
                            label: t("register.modeUsername"),
                            icon: User,
                          },
                        ] as const
                      ).map((tab) => {
                        const Icon = tab.icon;
                        const active = registerMode === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => switchRegisterMode(tab.id)}
                            className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition-all ${
                              active
                                ? "bg-[var(--ios-surface)] text-[var(--ios-text)] shadow-sm"
                                : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
                            }`}
                          >
                            <Icon className="h-3.5 w-3.5" />
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Email OR Username */}
                    {registerMode === "email" ? (
                      <div>
                        <label
                          htmlFor="reg-email"
                          className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                        >
                          {t("register.emailLabel")}
                        </label>
                        <div className="relative">
                          <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          <input
                            id="reg-email"
                            name="email"
                            type="email"
                            autoComplete="email"
                            autoFocus
                            maxLength={EMAIL_MAX_LENGTH}
                            value={email}
                            onFocus={() => clearFieldError("email")}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setEmail(nextVal);
                              if (
                                verifiedEmail &&
                                verifiedEmail !== normalizeEmail(nextVal)
                              ) {
                                setVerifiedEmail("");
                              }
                              if (otpToken) {
                                setOtpToken("");
                                setOtpCode("");
                              }
                            }}
                            placeholder={t("register.emailPlaceholder")}
                            className={`ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm ${fieldErrorClass("email")}`}
                          />
                        </div>
                        <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-[var(--ios-tint)]/[0.07] px-3 py-2 text-[11px] leading-relaxed text-[var(--ios-subtext)]">
                          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ios-tint)]" />
                          <span>{t("register.emailAutoAssignedHint")}</span>
                        </p>
                      </div>
                    ) : (
                      <div>
                        <label
                          htmlFor="reg-username"
                          className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                        >
                          {t("register.usernameLabel")}
                        </label>
                        <div className="relative">
                          <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          <input
                            id="reg-username"
                            name="username"
                            type="text"
                            autoComplete="username"
                            autoFocus
                            maxLength={USERNAME_MAX_LENGTH}
                            value={username}
                            onFocus={() => clearFieldError("username")}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setUsername(nextVal);
                              if (
                                verifiedUsername &&
                                verifiedUsername !== nextVal.trim()
                              ) {
                                setVerifiedUsername("");
                              }
                              if (otpToken) {
                                setOtpToken("");
                                setOtpCode("");
                              }
                            }}
                            placeholder={t("register.usernamePlaceholder")}
                            className={`ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm ${fieldErrorClass("username")}`}
                          />
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5 px-0.5">
                          <RuleChip
                            label={t("register.rule.uLen")}
                            passed={uLenOk}
                            touched={uTouched}
                          />
                          <RuleChip
                            label={t("register.rule.uStart")}
                            passed={uStartOk}
                            touched={uTouched}
                          />
                          <RuleChip
                            label={t("register.rule.uChars")}
                            passed={uCharsOk}
                            touched={uTouched}
                          />
                        </div>
                      </div>
                    )}

                    {/* Password + Confirm */}
                    <div className="space-y-3">
                      <div>
                        <label
                          htmlFor="reg-password"
                          className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                        >
                          {t("register.passwordLabel")}
                        </label>
                        <div className="relative">
                          <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          <input
                            id="reg-password"
                            name="password"
                            type={showPassword ? "text" : "password"}
                            autoComplete="new-password"
                            maxLength={PASSWORD_MAX_LENGTH}
                            value={password}
                            onFocus={() => clearFieldError("password")}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={t("register.passwordPlaceholder")}
                            className={`ios-input w-full rounded-2xl py-3 pl-10 pr-10 text-sm ${fieldErrorClass("password")}`}
                          />
                          <button
                            type="button"
                            aria-label={
                              showPassword
                                ? t("bookmarks.hidePassword")
                                : t("bookmarks.showPassword")
                            }
                            onClick={() => setShowPassword((prev) => !prev)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12"
                          >
                            {showPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5 px-0.5">
                          <RuleChip
                            label={t("register.rule.pLen")}
                            passed={pLenOk}
                            touched={pTouched}
                          />
                          <RuleChip
                            label={t("register.rule.pUpper")}
                            passed={pUpperOk}
                            touched={pTouched}
                          />
                          <RuleChip
                            label={t("register.rule.pLower")}
                            passed={pLowerOk}
                            touched={pTouched}
                          />
                          <RuleChip
                            label={t("register.rule.pSpecial")}
                            passed={pSpecialOk}
                            touched={pTouched}
                          />
                          <RuleChip
                            label={t("register.rule.pAscii")}
                            passed={pAsciiOk}
                            touched={pTouched}
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="reg-confirm-password"
                          className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                        >
                          {t("register.confirmPasswordLabel")}
                        </label>
                        <div className="relative">
                          <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          <input
                            id="reg-confirm-password"
                            name="confirmPassword"
                            type={showPassword ? "text" : "password"}
                            autoComplete="new-password"
                            maxLength={PASSWORD_MAX_LENGTH}
                            value={confirmPassword}
                            onFocus={() => clearFieldError("confirmPassword")}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            placeholder={t("register.confirmPasswordPlaceholder")}
                            className={`ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm ${fieldErrorClass("confirmPassword")}`}
                          />
                        </div>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={checkingIdentity}
                      className="ios-btn-primary mt-1 inline-flex w-full items-center justify-center gap-1.5 rounded-2xl py-3.5 text-sm font-semibold disabled:opacity-60"
                    >
                      {checkingIdentity
                        ? registerMode === "email"
                          ? t("register.checkingEmail")
                          : t("register.checkingUsername")
                        : t("register.nextToVaultKey")}
                      {!checkingIdentity && <ArrowRight className="h-4 w-4" />}
                    </button>
                  </motion.div>
                )}

                {step === 2 && (
                  <motion.div
                    key="step-2"
                    initial={{ opacity: 0, x: direction * 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: direction * -20 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                    className="space-y-4"
                  >
                    {/* Concise Zero-Knowledge Callout */}
                    <div className="space-y-2.5 rounded-2xl bg-[#FF9500]/10 p-3.5 text-xs text-[#C46B00] dark:text-[#FF9F0A]">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <p className="leading-relaxed">
                          <strong>{t("register.zkWarningPrefix")}</strong>
                          {t("register.zkWarningBody")}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={async (e) => {
                          const randKey = generateArchivePassword(16);
                          setVaultKey(randKey);
                          setConfirmVaultKey(randKey);
                          setShowVaultKey(true);
                          const copied = await copyTextToClipboard(
                            randKey,
                            e.currentTarget
                          );
                          showToast(
                            copied
                              ? t("register.randKeyCopied")
                              : t("register.randKeyGenerated"),
                            copied ? "success" : "info"
                          );
                        }}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#FF9500]/18 py-2 text-xs font-semibold text-[#A85600] transition hover:bg-[#FF9500]/26 dark:text-[#FFB340]"
                      >
                        <Dices className="h-3.5 w-3.5" />
                        {t("register.generateStrongVk")}
                      </button>
                    </div>

                    {/* Vault Key + Confirm */}
                    <div className="space-y-3">
                      <div>
                        <label
                          htmlFor="reg-vault-key"
                          className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                        >
                          {t("register.vaultKeyLabel")}
                        </label>
                        <div className="relative">
                          <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          <input
                            id="reg-vault-key"
                            name="vaultKey"
                            type={showVaultKey ? "text" : "password"}
                            autoFocus
                            value={vaultKey}
                            onFocus={() => clearFieldError("vaultKey")}
                            onChange={(e) => setVaultKey(e.target.value)}
                            placeholder={t("register.vaultKeyPlaceholder")}
                            className={`ios-input w-full rounded-2xl py-3 pl-10 pr-20 font-mono text-sm ${fieldErrorClass("vaultKey")}`}
                          />
                          <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                            {vaultKey.length > 0 && (
                              <button
                                type="button"
                                aria-label={t("register.copyVk")}
                                onClick={async (e) => {
                                  const copied = await copyTextToClipboard(
                                    vaultKey,
                                    e.currentTarget
                                  );
                                  showToast(
                                    copied
                                      ? t("register.vkCopied")
                                      : t("common.copyFailed"),
                                    copied ? "success" : "error"
                                  );
                                }}
                                className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label={
                                showVaultKey
                                  ? t("settings.credentials.hideNewVk")
                                  : t("settings.credentials.showNewVk")
                              }
                              onClick={() => setShowVaultKey((prev) => !prev)}
                              className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12"
                            >
                              {showVaultKey ? (
                                <EyeOff className="h-4 w-4" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="reg-confirm-vault-key"
                          className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                        >
                          {t("register.confirmVaultKeyLabel")}
                        </label>
                        <div className="relative">
                          <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          <input
                            id="reg-confirm-vault-key"
                            name="confirmVaultKey"
                            type={showVaultKey ? "text" : "password"}
                            value={confirmVaultKey}
                            onFocus={() => clearFieldError("confirmVaultKey")}
                            onChange={(e) => setConfirmVaultKey(e.target.value)}
                            placeholder={t("register.confirmVaultKeyPlaceholder")}
                            className={`ios-input w-full rounded-2xl py-3 pl-10 pr-4 font-mono text-sm ${fieldErrorClass("confirmVaultKey")}`}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5 px-0.5">
                        <RuleChip
                          label={t("register.rule.vkLen")}
                          passed={vkLenOk}
                          touched={vkTouched}
                        />
                        <RuleChip
                          label={t("register.rule.vkDiff")}
                          passed={vkDiffOk}
                          touched={vkTouched}
                        />
                        <RuleChip
                          label={t("register.rule.vkMatch")}
                          passed={vkMatchOk}
                          touched={confirmVaultKey.length > 0}
                        />
                      </div>
                    </div>

                    <div className="flex gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={() => goToStep(1)}
                        className="inline-flex items-center justify-center gap-1 rounded-2xl bg-zinc-500/12 px-4 py-3.5 text-sm font-semibold transition hover:bg-zinc-500/20"
                      >
                        <ArrowLeft className="h-4 w-4" />
                        {t("register.prevStep")}
                      </button>
                      <button
                        type="submit"
                        className="ios-btn-primary inline-flex flex-1 items-center justify-center gap-1.5 rounded-2xl py-3.5 text-sm font-semibold"
                      >
                        {registerMode === "email"
                          ? t("register.nextToEmailVerify")
                          : t("register.nextToPush")}
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    </div>
                  </motion.div>
                )}

                {step === 3 && (
                  <motion.div
                    key="step-3"
                    initial={{ opacity: 0, x: direction * 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: direction * -20 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                    className="space-y-4"
                  >
                    {/* Ready Summary Pill */}
                    <div className="flex items-center gap-2 rounded-2xl bg-[#34C759]/10 px-3.5 py-2.5 text-xs font-medium text-[#248A3D] dark:text-[#30D158]">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span className="truncate">
                        {registerMode === "email"
                          ? t("register.emailReadySummary", {
                              email: normalizedEmail,
                            })
                          : t("register.readySummary", {
                              username: trimmedUsername,
                            })}
                      </span>
                    </div>

                    {/* Email mode: read-only default email channel card (NO custom channel selector); Username mode: full multi-channel picker */}
                    {registerMode === "email" ? (
                      <div className="space-y-2.5 rounded-2xl border border-[var(--ios-border)] bg-zinc-500/[0.03] p-4">
                        <div className="flex items-center gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#5856D6]/14 text-[#5856D6]">
                            <Mail className="h-5 w-5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] font-medium text-[var(--ios-subtext)]">
                              {t("register.emailChannelCardTitle")}
                            </p>
                            <p className="truncate font-mono text-sm font-semibold text-[var(--ios-text)]">
                              {normalizedEmail}
                            </p>
                          </div>
                        </div>
                        <p className="text-[11px] leading-relaxed text-[var(--ios-subtext)]">
                          {t("register.emailChannelCardNote")}
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-[var(--ios-border)] bg-zinc-500/[0.03] p-4">
                        <PushChannelFields
                          draft={pushDraft}
                          onChange={(next) => {
                            setPushDraft(next);
                            if (next.type !== pushDraft.type) {
                              setInvalidPushField(null);
                            }
                            if (otpToken) {
                              setOtpToken("");
                              setOtpCode("");
                            }
                          }}
                          invalidField={invalidPushField}
                          onClearInvalidField={(f) => {
                            if (invalidPushField === f) {
                              setInvalidPushField(null);
                            }
                          }}
                          showLabelField
                          compact
                          onNotify={(msg, kind) => showToast(msg, kind)}
                        />
                      </div>
                    )}

                    {/* 6-Digit OTP Verification (Required before creating account) */}
                    <div className="space-y-2 rounded-2xl border border-[var(--ios-border)] bg-zinc-500/[0.03] p-3.5">
                      <label
                        htmlFor="reg-otp-code"
                        className="block text-xs font-semibold text-[var(--ios-text)]"
                      >
                        {registerMode === "email"
                          ? t("register.emailOtpSectionLabel")
                          : t("register.otpSectionLabel")}
                      </label>
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          {registerMode === "email" ? (
                            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          ) : (
                            <BellRing className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                          )}
                          <input
                            id="reg-otp-code"
                            name="otpCode"
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            value={otpCode}
                            onFocus={() => clearFieldError("otpCode")}
                            onChange={(e) =>
                              setOtpCode(
                                e.target.value.replace(/\D/g, "").slice(0, 6)
                              )
                            }
                            placeholder={t("register.otpPlaceholder")}
                            className={`ios-input w-full rounded-xl py-2.5 pl-9 pr-3 font-mono text-sm tracking-[0.35em] placeholder:font-sans placeholder:tracking-normal ${fieldErrorClass("otpCode")}`}
                          />
                        </div>
                        <button
                          type="button"
                          disabled={sendingOtp || otpCooldown > 0}
                          onClick={() => void handleSendRegisterOtp()}
                          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition disabled:opacity-50 ${
                            otpToken
                              ? "bg-[#34C759]/14 text-[#248A3D] hover:bg-[#34C759]/22 dark:text-[#30D158]"
                              : "bg-[var(--ios-tint)]/14 text-[var(--ios-tint)] hover:bg-[var(--ios-tint)]/22"
                          }`}
                        >
                          {otpToken ? (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          {sendingOtp
                            ? t("register.sendingOtpBtn")
                            : otpCooldown > 0
                              ? t("register.resendOtpCooldown", {
                                  seconds: otpCooldown,
                                })
                              : t("register.sendOtpBtn")}
                        </button>
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--ios-subtext)]">
                        {registerMode === "email"
                          ? t("register.emailOtpHint")
                          : t("register.otpHint")}
                      </p>
                    </div>

                    <div className="flex gap-2.5 pt-1">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => goToStep(2)}
                        className="inline-flex items-center justify-center gap-1 rounded-2xl bg-zinc-500/12 px-4 py-3.5 text-sm font-semibold transition hover:bg-zinc-500/20 disabled:opacity-50"
                      >
                        <ArrowLeft className="h-4 w-4" />
                        {t("register.prevStep")}
                      </button>
                      <button
                        type="submit"
                        disabled={submitting}
                        className="ios-btn-primary flex-1 rounded-2xl py-3.5 text-sm font-semibold"
                      >
                        {submitting
                          ? t("register.submittingAndLogin")
                          : t("register.submitVerifyButton")}
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <p className="border-t border-[var(--ios-border)] pt-3.5 text-center text-xs text-[var(--ios-subtext)]">
              {t("register.hasAccount")}{" "}
              <Link
                href="/login"
                className="font-semibold text-[var(--ios-tint)] hover:underline"
              >
                {t("register.goLogin")}
              </Link>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
