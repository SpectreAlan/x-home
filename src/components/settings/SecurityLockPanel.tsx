"use client";

import React, { useEffect, useState } from "react";
import { Clock, Lock, ShieldAlert, ShieldCheck } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { useFieldErrors } from "@/lib/use-field-errors";

const LOCK_TIMEOUT_PRESETS = [1, 3, 5, 15, 30, 60];

export function SecurityLockPanel() {
  const { user, lockVault, updateAutoLock } = useVault();
  const { showToast } = useToast();
  const { t } = useI18n();

  const [autoLockEnabled, setAutoLockEnabled] = useState(false);
  const [timeoutMinutes, setTimeoutMinutes] = useState("5");
  const [autoLockPassword, setAutoLockPassword] = useState("");
  const [needAutoLockReauth, setNeedAutoLockReauth] = useState(false);
  const [savingAutoLock, setSavingAutoLock] = useState(false);
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<"timeoutMinutes" | "autoLockPassword">();

  const userAutoLockEnabled = user?.autoLockEnabled;
  const userAutoLockMinutes = user?.autoLockMinutes;
  useEffect(() => {
    if (userAutoLockEnabled !== undefined) {
      setAutoLockEnabled(userAutoLockEnabled);
      setTimeoutMinutes(String(userAutoLockMinutes || 5));
    }
  }, [userAutoLockEnabled, userAutoLockMinutes]);

  const handleToggleAutoLock = async (next: boolean) => {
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
        t("settings.autoLockEnabledToast", { minutes: parsedMins }),
        "success"
      );
    } catch (err) {
      setAutoLockEnabled(!next);
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSavingAutoLock(false);
    }
  };

  const handleSaveAutoLockConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const mins = Math.floor(Number(timeoutMinutes));
    if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
      markInvalid("timeoutMinutes");
      showToast(t("settings.autoLockInvalidMinutes"), "error");
      return;
    }

    const isWeakening =
      !autoLockEnabled ||
      (Boolean(user?.autoLockEnabled) && mins > (user?.autoLockMinutes || 5));
    if (isWeakening && !autoLockPassword) {
      setNeedAutoLockReauth(true);
      markInvalid("autoLockPassword");
      showToast(t("settings.autoLockNeedPwdToast"), "error");
      return;
    }
    clearAllErrors();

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
          ? t("settings.autoLockMinutesSavedToast", { minutes: mins })
          : t("settings.autoLockDisabledToast"),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSavingAutoLock(false);
    }
  };

  const isLengtheningTimeout =
    autoLockEnabled &&
    Boolean(user?.autoLockEnabled) &&
    Number(timeoutMinutes) > (user?.autoLockMinutes || 5);

  return (
    <div className="space-y-5">
      {/* Auto-Lock Grouped Card */}
      <div>
        <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
          {t("settings.section.lockGroup")}
        </p>

        <section className="ios-card rounded-[22px] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#34C759] text-white shadow-xs">
                <Lock className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold leading-snug">
                  {t("settings.autoLockTitle")}
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                  {user?.autoLockEnabled
                    ? t("settings.autoLockOnDesc", {
                        minutes: user.autoLockMinutes,
                      })
                    : t("settings.autoLockOffDesc")}
                </p>
              </div>
            </div>
            <IosSwitch
              id="settings-autolock-switch"
              ariaLabel={t("settings.autoLockSwitchAria")}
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
                <div className="space-y-2.5">
                  <label
                    htmlFor="settings-autolock-minutes"
                    className="flex items-center gap-1.5 text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    <Clock className="h-3.5 w-3.5" />
                    {t("settings.autoLockMinutesLabel")}
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {LOCK_TIMEOUT_PRESETS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setTimeoutMinutes(String(m))}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                          Number(timeoutMinutes) === m
                            ? "bg-[var(--ios-tint)] text-white shadow-xs"
                            : "bg-zinc-500/12 text-[var(--ios-text)] hover:bg-zinc-500/20"
                        }`}
                      >
                        {t("settings.minuteOption", { m })}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <input
                      id="settings-autolock-minutes"
                      name="autoLockMinutes"
                      type="number"
                      min={1}
                      max={1440}
                      value={timeoutMinutes}
                      onFocus={() => clearFieldError("timeoutMinutes")}
                      onChange={(e) => setTimeoutMinutes(e.target.value)}
                      placeholder={t("settings.customMinutesPlaceholder")}
                      className={`ios-input w-44 rounded-2xl px-3.5 py-2 text-sm tabular-nums ${fieldErrorClass("timeoutMinutes")}`}
                    />
                    <span className="text-xs text-[var(--ios-subtext)]">
                      {t("settings.minutesSuffix")}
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
                      ? t("settings.lengthenNeedPwd")
                      : t("settings.disableNeedPwd")}
                  </label>
                  <input
                    id="settings-autolock-password"
                    name="autoLockCurrentPassword"
                    type="password"
                    autoComplete="current-password"
                    value={autoLockPassword}
                    onFocus={() => clearFieldError("autoLockPassword")}
                    onChange={(e) => setAutoLockPassword(e.target.value)}
                    placeholder={t("settings.autoLockPwdPlaceholder")}
                    className={`ios-input w-full rounded-2xl px-4 py-2.5 text-sm ${fieldErrorClass("autoLockPassword")}`}
                  />
                </div>
              )}

              <div className="flex items-start gap-2.5 rounded-2xl bg-[#FF9500]/10 p-3 text-xs leading-relaxed text-[#C46B00] dark:text-[#FF9F0A]">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{t("settings.autoLockTamperWarn")}</span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={savingAutoLock}
                  className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
                >
                  {savingAutoLock
                    ? t("common.saving")
                    : autoLockEnabled
                      ? t("settings.saveLockMinutes")
                      : t("settings.verifyAndDisableLock")}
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
                    {t("common.cancel")}
                  </button>
                )}
                {autoLockEnabled && (
                  <button
                    type="button"
                    onClick={() => void lockVault("manual")}
                    className="inline-flex items-center gap-1.5 rounded-2xl bg-zinc-500/12 px-4 py-2.5 text-xs font-semibold transition hover:bg-zinc-500/20"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    {t("settings.testLockNow")}
                  </button>
                )}
              </div>
            </form>
          )}
        </section>
      </div>

      {/* E2EE Status Card */}
      <div>
        <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
          {t("settings.section.encryptionGroup")}
        </p>

        <section className="ios-card rounded-[22px] p-4 sm:p-5">
          <div className="flex items-start gap-3 rounded-2xl bg-[#34C759]/10 p-3.5 text-xs text-[#248A3D] dark:text-[#30D158]">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">{t("settings.e2eeBannerTitle")}</p>
              <p className="mt-1 leading-relaxed opacity-90">
                {t("settings.e2eeBannerDesc")}
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
