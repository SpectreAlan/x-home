"use client";

import React, { useState } from "react";
import {
  Check,
  Clock,
  Dices,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  ShieldCheck,
  UserPen,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { securePost } from "@/lib/api-client";
import {
  PASSWORD_MAX_LENGTH,
  USERNAME_ALLOWED_CHARS_REGEX,
  USERNAME_CHANGE_COOLDOWN_MS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  validateAccountPassword,
  validateUsername,
} from "@/lib/auth-validation";
import { generateArchivePassword } from "@/lib/crypto/archive-password";
import { copyTextToClipboard } from "@/lib/clipboard";
import { toIntlLocale } from "@/lib/i18n";
import { useFieldErrors } from "@/lib/use-field-errors";

type CredentialSubTab = "account" | "password" | "vault-key";

function UsernameRuleChip({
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

export function CredentialsPanel() {
  const { user, changeVaultKey, updateUsername } = useVault();
  const { showToast } = useToast();
  const { locale, t } = useI18n();

  const [subTab, setSubTab] = useState<CredentialSubTab>("account");

  // Username change state (30-day cooldown)
  const [newUsername, setNewUsername] = useState("");
  const [usernamePassword, setUsernamePassword] = useState("");
  const [savingUsername, setSavingUsername] = useState(false);

  // Login Password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);

  // Personal Vault Key rotation state
  const [vkLoginPassword, setVkLoginPassword] = useState("");
  const [currentVaultKey, setCurrentVaultKey] = useState("");
  const [newVaultKey, setNewVaultKey] = useState("");
  const [confirmNewVaultKey, setConfirmNewVaultKey] = useState("");
  const [showNewVk, setShowNewVk] = useState(false);
  const [savingVaultKey, setSavingVaultKey] = useState(false);

  type CredField =
    | "newUsername"
    | "usernamePassword"
    | "currentPassword"
    | "newPassword"
    | "confirmPassword"
    | "vkLoginPassword"
    | "currentVaultKey"
    | "newVaultKey"
    | "confirmNewVaultKey";
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<CredField>();

  const minVkLen = user?.role === "admin" ? 12 : 10;

  // Compute 30-day username change cooldown
  const lastUsernameChangeMs = user?.usernameChangedAt
    ? Date.parse(user.usernameChangedAt)
    : Number.NaN;
  const nextEligibleMs = Number.isFinite(lastUsernameChangeMs)
    ? lastUsernameChangeMs + USERNAME_CHANGE_COOLDOWN_MS
    : 0;
  const cooldownRemainingMs =
    nextEligibleMs > 0 ? Math.max(0, nextEligibleMs - Date.now()) : 0;
  const isUsernameCooldownLocked = cooldownRemainingMs > 0;
  const cooldownRemainingDays = isUsernameCooldownLocked
    ? Math.max(1, Math.ceil(cooldownRemainingMs / (24 * 60 * 60 * 1000)))
    : 0;
  const nextEligibleDateStr = isUsernameCooldownLocked
    ? new Date(nextEligibleMs).toLocaleDateString(toIntlLocale(locale))
    : "";

  const trimmedNewUsername = newUsername.trim();
  const uTouched = trimmedNewUsername.length > 0;
  const uLenOk =
    trimmedNewUsername.length >= USERNAME_MIN_LENGTH &&
    trimmedNewUsername.length <= USERNAME_MAX_LENGTH;
  const uStartOk = /^[A-Za-z]/.test(trimmedNewUsername);
  const uCharsOk =
    trimmedNewUsername.length > 0 &&
    USERNAME_ALLOWED_CHARS_REGEX.test(trimmedNewUsername);

  const handleUpdateUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUsernameCooldownLocked) {
      showToast(
        t("settings.usernameCooldownLocked", {
          days: cooldownRemainingDays,
          date: nextEligibleDateStr,
        }),
        "error"
      );
      return;
    }
    const uCheck = validateUsername(newUsername, locale);
    if (!uCheck.ok) {
      markInvalid("newUsername");
      showToast(uCheck.error, "error");
      return;
    }
    if (trimmedNewUsername === user?.username) {
      markInvalid("newUsername");
      showToast(t("settings.usernameSameErr"), "error");
      return;
    }
    if (!usernamePassword) {
      markInvalid("usernamePassword");
      showToast(t("settings.pwdInvalidErr"), "error");
      return;
    }
    clearAllErrors();
    setSavingUsername(true);
    try {
      await updateUsername({
        currentPassword: usernamePassword,
        newUsername: trimmedNewUsername,
      });
      setNewUsername("");
      setUsernamePassword("");
      showToast(
        t("settings.usernameUpdatedToast", { username: trimmedNewUsername }),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.usernameUpdateFailed"),
        "error"
      );
    } finally {
      setSavingUsername(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      markInvalid("currentPassword");
      showToast(t("settings.pwdInvalidErr"), "error");
      return;
    }
    const pwdCheck = validateAccountPassword(newPassword, locale);
    if (!pwdCheck.ok) {
      markInvalid("newPassword");
      showToast(pwdCheck.error, "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      markInvalid("confirmPassword");
      showToast(t("settings.pwdMismatchErr"), "error");
      return;
    }
    clearAllErrors();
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
      showToast(t("settings.pwdChangedToast"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.pwdChangeFailed"),
        "error"
      );
    } finally {
      setSavingPwd(false);
    }
  };

  const handleUpdateVaultKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vkLoginPassword) {
      markInvalid("vkLoginPassword");
      showToast(t("settings.vkNeedPwd"), "error");
      return;
    }
    if (!currentVaultKey) {
      markInvalid("currentVaultKey");
      showToast(t("settings.vkNeedCurrent"), "error");
      return;
    }
    if (newVaultKey.length < minVkLen) {
      markInvalid("newVaultKey");
      showToast(
        user?.role === "admin"
          ? t("vault.adminVaultKeyMin")
          : t("vault.userVaultKeyMin"),
        "error"
      );
      return;
    }
    if (newVaultKey === vkLoginPassword) {
      markInvalid("newVaultKey");
      showToast(t("vault.vaultKeySameAsPassword"), "error");
      return;
    }
    if (newVaultKey !== confirmNewVaultKey) {
      markInvalid("confirmNewVaultKey");
      showToast(t("settings.vkMismatch"), "error");
      return;
    }
    clearAllErrors();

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
      setShowNewVk(false);
      showToast(t("settings.vkUpdatedToast"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.vkUpdateFailed"),
        "error"
      );
    } finally {
      setSavingVaultKey(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* iOS Segmented Control for Username / Login Password / Vault Key */}
      <div
        role="tablist"
        aria-label={t("settings.tab.credentials")}
        className="grid grid-cols-3 gap-1 rounded-2xl bg-zinc-500/12 p-1"
      >
        {(
          [
            {
              id: "account",
              label: t("settings.credentials.tabAccount"),
              icon: UserPen,
            },
            {
              id: "password",
              label: t("settings.credentials.tabPassword"),
              icon: KeyRound,
            },
            {
              id: "vault-key",
              label: t("settings.credentials.tabVaultKey"),
              icon: ShieldCheck,
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                clearAllErrors();
                setSubTab(item.id);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-xs font-semibold transition-all ${
                active
                  ? "bg-[var(--ios-surface)] text-[var(--ios-text)] shadow-sm"
                  : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === "account" ? (
        <section
          key="account"
          role="tabpanel"
          className="ios-card ios-tab-panel-enter rounded-[22px] p-4 sm:p-5"
        >
          <div className="mb-4 flex items-start gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#007AFF] text-white shadow-xs">
              <UserPen className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold leading-snug">
                {t("settings.changeUsernameTitle")}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                {t("settings.changeUsernameDesc")}
              </p>
            </div>
          </div>

          {/* Current identity overview */}
          <div className="mb-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="rounded-2xl bg-zinc-500/[0.06] px-3.5 py-2.5">
              <p className="text-[11px] font-medium text-[var(--ios-subtext)]">
                {t("settings.usernameCurrentLabel")}
              </p>
              <p className="mt-0.5 truncate font-mono text-sm font-bold text-[var(--ios-text)]">
                {user?.username || "—"}
              </p>
            </div>
            <div className="rounded-2xl bg-zinc-500/[0.06] px-3.5 py-2.5">
              <p className="flex items-center gap-1 text-[11px] font-medium text-[var(--ios-subtext)]">
                <Mail className="h-3 w-3 shrink-0" />
                {t("settings.usernameBoundEmailLabel")}
              </p>
              <p className="mt-0.5 truncate font-mono text-xs font-semibold text-[var(--ios-text)]">
                {user?.email || t("settings.usernameNotBound")}
              </p>
            </div>
          </div>

          {/* 30-day cooldown banner */}
          <div
            className={`mb-4 flex items-start gap-2 rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
              isUsernameCooldownLocked
                ? "bg-[#FF9500]/12 text-[#B25A00] dark:text-[#FF9F0A]"
                : "bg-[#34C759]/10 text-[#248A3D] dark:text-[#30D158]"
            }`}
          >
            <Clock className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {isUsernameCooldownLocked
                ? t("settings.usernameCooldownLocked", {
                    days: cooldownRemainingDays,
                    date: nextEligibleDateStr,
                  })
                : t("settings.usernameCooldownReady")}
            </span>
          </div>

          <form onSubmit={handleUpdateUsername} className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-new-username"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  {t("settings.usernameNewLabel")}
                </label>
                <input
                  id="settings-new-username"
                  name="newUsername"
                  type="text"
                  autoComplete="username"
                  maxLength={USERNAME_MAX_LENGTH}
                  disabled={isUsernameCooldownLocked}
                  value={newUsername}
                  onFocus={() => clearFieldError("newUsername")}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder={t("settings.usernameNewPlaceholder")}
                  className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm disabled:opacity-55 ${fieldErrorClass("newUsername")}`}
                />
                <div className="mt-2 flex flex-wrap gap-1.5 px-0.5">
                  <UsernameRuleChip
                    label={t("register.rule.uLen")}
                    passed={uLenOk}
                    touched={uTouched}
                  />
                  <UsernameRuleChip
                    label={t("register.rule.uStart")}
                    passed={uStartOk}
                    touched={uTouched}
                  />
                  <UsernameRuleChip
                    label={t("register.rule.uChars")}
                    passed={uCharsOk}
                    touched={uTouched}
                  />
                </div>
              </div>
              <div>
                <label
                  htmlFor="settings-username-pwd"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  {t("settings.usernamePwdLabel")}
                </label>
                <input
                  id="settings-username-pwd"
                  name="usernamePassword"
                  type="password"
                  autoComplete="current-password"
                  disabled={isUsernameCooldownLocked}
                  value={usernamePassword}
                  onFocus={() => clearFieldError("usernamePassword")}
                  onChange={(e) => setUsernamePassword(e.target.value)}
                  placeholder={t("settings.currentPwdPlaceholder")}
                  className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm disabled:opacity-55 ${fieldErrorClass("usernamePassword")}`}
                />
              </div>
            </div>

            <div className="pt-1">
              <button
                type="submit"
                disabled={savingUsername || isUsernameCooldownLocked}
                className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold disabled:opacity-45"
              >
                {savingUsername
                  ? t("settings.updatingUsername")
                  : t("settings.saveNewUsername")}
              </button>
            </div>
          </form>
        </section>
      ) : subTab === "password" ? (
        <section
          key="password"
          role="tabpanel"
          className="ios-card ios-tab-panel-enter rounded-[22px] p-4 sm:p-5"
        >
            <div className="mb-4 flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#5856D6] text-white shadow-xs">
                <KeyRound className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold leading-snug">
                  {t("settings.changePwdTitle")}
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                  {t("settings.credentials.pwdDesc")}
                </p>
              </div>
            </div>

            <form onSubmit={handleUpdatePassword} className="space-y-3.5">
              <div>
                <label
                  htmlFor="settings-pwd-current"
                  className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                >
                  {t("settings.changePwdCurrentLabel")}
                </label>
                <input
                  id="settings-pwd-current"
                  name="passwordCurrent"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onFocus={() => clearFieldError("currentPassword")}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder={t("settings.currentPwdPlaceholder")}
                  className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("currentPassword")}`}
                />
              </div>
              <div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="settings-pwd-new"
                      className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                    >
                      {t("settings.changePwdNewLabel")}
                    </label>
                    <input
                      id="settings-pwd-new"
                      name="passwordNew"
                      type="password"
                      autoComplete="new-password"
                      maxLength={PASSWORD_MAX_LENGTH}
                      value={newPassword}
                      onFocus={() => clearFieldError("newPassword")}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder={t("settings.changePwdNewPlaceholder")}
                      className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("newPassword")}`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="settings-pwd-confirm"
                      className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                    >
                      {t("settings.changePwdConfirmLabel")}
                    </label>
                    <input
                      id="settings-pwd-confirm"
                      name="passwordConfirm"
                      type="password"
                      autoComplete="new-password"
                      maxLength={PASSWORD_MAX_LENGTH}
                      value={confirmPassword}
                      onFocus={() => clearFieldError("confirmPassword")}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder={t("settings.changePwdConfirmPlaceholder")}
                      className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("confirmPassword")}`}
                    />
                  </div>
                </div>
                <p className="mt-1.5 px-1 text-[11px] text-[var(--ios-subtext)]">
                  {t("register.passwordRuleHint")}
                </p>
              </div>
              <div className="pt-1">
                <button
                  type="submit"
                  disabled={savingPwd}
                  className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
                >
                  {savingPwd
                    ? t("settings.changingPwd")
                    : t("settings.saveNewPwd")}
                </button>
              </div>
            </form>
          </section>
      ) : (
        <section
          key="vault-key"
          role="tabpanel"
          className="ios-card ios-tab-panel-enter rounded-[22px] p-4 sm:p-5"
        >
            <div className="mb-4 flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#FF9500] text-white shadow-xs">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold leading-snug">
                  {t("settings.changeVkTitle")}
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                  {t("settings.changeVkDesc", {
                    adminNote:
                      user?.role === "admin"
                        ? t("settings.changeVkAdminNote")
                        : "",
                  })}
                </p>
              </div>
            </div>

            <form onSubmit={handleUpdateVaultKey} className="space-y-3.5">
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="settings-vk-password"
                    className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    {t("settings.vkPwdLabel")}
                  </label>
                  <input
                    id="settings-vk-password"
                    name="vaultKeyCurrentPassword"
                    type="password"
                    autoComplete="current-password"
                    value={vkLoginPassword}
                    onFocus={() => clearFieldError("vkLoginPassword")}
                    onChange={(e) => setVkLoginPassword(e.target.value)}
                    placeholder={t("settings.currentPwdPlaceholder")}
                    className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("vkLoginPassword")}`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="settings-vk-current"
                    className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    {t("settings.vkCurrentLabel")}
                  </label>
                  <input
                    id="settings-vk-current"
                    name="vaultKeyCurrent"
                    type="password"
                    value={currentVaultKey}
                    onFocus={() => clearFieldError("currentVaultKey")}
                    onChange={(e) => setCurrentVaultKey(e.target.value)}
                    placeholder={t("settings.vkCurrentPlaceholder")}
                    className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("currentVaultKey")}`}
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
                      {t("settings.vkNewLabel", { min: minVkLen })}
                    </label>
                    <button
                      type="button"
                      onClick={async (e) => {
                        const randKey = generateArchivePassword(16);
                        setNewVaultKey(randKey);
                        setConfirmNewVaultKey(randKey);
                        setShowNewVk(true);
                        const ok = await copyTextToClipboard(
                          randKey,
                          e.currentTarget
                        );
                        showToast(
                          ok
                            ? t("settings.vkRandCopied")
                            : t("settings.vkRandGenerated"),
                          ok ? "success" : "info"
                        );
                      }}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--ios-tint)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/18"
                    >
                      <Dices className="h-3 w-3 shrink-0" />
                      {t("register.randomGenerate")}
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="settings-vk-new"
                      name="vaultKeyNew"
                      type={showNewVk ? "text" : "password"}
                      value={newVaultKey}
                      onFocus={() => clearFieldError("newVaultKey")}
                      onChange={(e) => setNewVaultKey(e.target.value)}
                      placeholder={t("settings.vkNewPlaceholder", {
                        min: minVkLen,
                      })}
                      className={`ios-input w-full rounded-2xl py-2.5 pl-4 pr-10 text-sm ${fieldErrorClass("newVaultKey")}`}
                    />
                    <button
                      type="button"
                      aria-label={
                        showNewVk
                          ? t("settings.credentials.hideNewVk")
                          : t("settings.credentials.showNewVk")
                      }
                      onClick={() => setShowNewVk((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12"
                    >
                      {showNewVk ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 flex min-h-[24px] items-center">
                    <label
                      htmlFor="settings-vk-confirm"
                      className="whitespace-nowrap text-xs font-medium text-[var(--ios-subtext)]"
                    >
                      {t("settings.vkConfirmLabel")}
                    </label>
                  </div>
                  <input
                    id="settings-vk-confirm"
                    name="vaultKeyConfirm"
                    type={showNewVk ? "text" : "password"}
                    value={confirmNewVaultKey}
                    onFocus={() => clearFieldError("confirmNewVaultKey")}
                    onChange={(e) => setConfirmNewVaultKey(e.target.value)}
                    placeholder={t("settings.vkConfirmPlaceholder")}
                    className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("confirmNewVaultKey")}`}
                  />
                </div>
              </div>

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={savingVaultKey}
                  className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
                >
                  {savingVaultKey
                    ? t("settings.vkRotating")
                    : t("settings.vkUpdateBtn")}
                </button>
              </div>
            </form>
        </section>
      )}
    </div>
  );
}
