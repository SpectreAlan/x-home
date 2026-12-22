"use client";

import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  BellRing,
  Check,
  Languages,
  Monitor,
  Moon,
  Palette,
  Star,
  Sun,
  Volume2,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { PushProviderIcon } from "@/components/ui/PushChannelFields";
import { translate, type Locale } from "@/lib/i18n";
import { PUSH_PROVIDER_META } from "@/lib/push/types";
import type { ReminderPushMode } from "@/lib/types";

export function GeneralSettingsPanel() {
  const { user, updateLocale, updateReminderPrefs } = useVault();
  const { theme, setTheme } = useTheme();
  const { showToast } = useToast();
  const { locale, t } = useI18n();
  const [savingLocale, setSavingLocale] = useState(false);
  const [savingReminderPrefs, setSavingReminderPrefs] = useState(false);

  const reminderSoundEnabled = user?.reminderSoundEnabled ?? true;
  const reminderPushEnabled = user?.reminderPushEnabled ?? true;
  const reminderPushMode: ReminderPushMode =
    user?.reminderPushMode === "selected" ? "selected" : "all";
  const pushChannels = useMemo(
    () => user?.pushChannels ?? [],
    [user?.pushChannels]
  );

  // Valid owned channel IDs currently selected for reminder push
  const validSelectedIds = useMemo(() => {
    const owned = new Set(pushChannels.map((c) => c.id));
    const saved = Array.isArray(user?.reminderPushChannelIds)
      ? user.reminderPushChannelIds
      : [];
    return Array.from(new Set(saved.filter((id) => owned.has(id))));
  }, [pushChannels, user?.reminderPushChannelIds]);

  const fallbackDefaultId = useMemo(() => {
    const def = pushChannels.find((c) => c.isDefault) || pushChannels[0];
    return def ? def.id : null;
  }, [pushChannels]);

  const handleToggleReminderSound = async (next: boolean) => {
    if (savingReminderPrefs) return;
    setSavingReminderPrefs(true);
    try {
      await updateReminderPrefs({
        reminderSoundEnabled: next,
        reminderPushEnabled,
        reminderPushMode,
        reminderPushChannelIds: validSelectedIds,
      });
      showToast(
        next
          ? t("settings.reminderSoundOnToast")
          : t("settings.reminderSoundOffToast"),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSavingReminderPrefs(false);
    }
  };

  const handleToggleReminderPush = async (next: boolean) => {
    if (savingReminderPrefs) return;
    setSavingReminderPrefs(true);
    try {
      const seededIds =
        next &&
        reminderPushMode === "selected" &&
        validSelectedIds.length === 0 &&
        fallbackDefaultId
          ? [fallbackDefaultId]
          : validSelectedIds;

      await updateReminderPrefs({
        reminderSoundEnabled,
        reminderPushEnabled: next,
        reminderPushMode,
        reminderPushChannelIds: seededIds,
      });
      showToast(
        next
          ? t("settings.reminderPushOnToast")
          : t("settings.reminderPushOffToast"),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSavingReminderPrefs(false);
    }
  };

  const handleSelectReminderPushMode = async (nextMode: ReminderPushMode) => {
    if (nextMode === reminderPushMode || savingReminderPrefs) return;
    setSavingReminderPrefs(true);
    try {
      const nextIds =
        nextMode === "selected" &&
        validSelectedIds.length === 0 &&
        fallbackDefaultId
          ? [fallbackDefaultId]
          : validSelectedIds;

      await updateReminderPrefs({
        reminderSoundEnabled,
        reminderPushEnabled,
        reminderPushMode: nextMode,
        reminderPushChannelIds: nextIds,
      });
      showToast(
        nextMode === "all"
          ? t("settings.reminderPushModeAllToast")
          : t("settings.reminderPushModeSelectedToast"),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSavingReminderPrefs(false);
    }
  };

  const handleToggleReminderChannel = async (channelId: string) => {
    if (savingReminderPrefs) return;
    const exists = validSelectedIds.includes(channelId);
    if (exists && validSelectedIds.length <= 1) {
      showToast(t("settings.reminderPushMinOneToast"), "info");
      return;
    }
    const nextIds = exists
      ? validSelectedIds.filter((id) => id !== channelId)
      : [...validSelectedIds, channelId];

    setSavingReminderPrefs(true);
    try {
      await updateReminderPrefs({
        reminderSoundEnabled,
        reminderPushEnabled,
        reminderPushMode: "selected",
        reminderPushChannelIds: nextIds,
      });
      showToast(t("settings.reminderPushChannelsSavedToast"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSavingReminderPrefs(false);
    }
  };

  const handleSelectLocale = async (next: Locale) => {
    if (next === locale || savingLocale) return;
    setSavingLocale(true);
    try {
      await updateLocale(next);
      showToast(translate(next, "settings.languageUpdated"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.languageSaveFailed"),
        "error"
      );
    } finally {
      setSavingLocale(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
          {t("settings.section.preferences")}
        </p>

        {/* iOS Inset Grouped List: Language + Appearance */}
        <div className="ios-card divide-y divide-[var(--ios-border)] overflow-hidden rounded-[22px]">
          {/* Display Language Row */}
          <div className="space-y-3 p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#007AFF] text-white shadow-xs">
                <Languages className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-bold leading-snug">
                  {t("settings.languageTitle")}
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                  {t("settings.languageDesc")}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-zinc-500/10 p-1">
              {(
                [
                  { code: "zh", label: t("common.langZh") },
                  { code: "en", label: t("common.langEn") },
                ] as const
              ).map((opt) => {
                const active = locale === opt.code;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    disabled={savingLocale}
                    onClick={() => void handleSelectLocale(opt.code)}
                    className={`relative flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition disabled:opacity-60 ${
                      active
                        ? "text-[var(--ios-text)]"
                        : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-lang-pill"
                        transition={{ type: "spring", stiffness: 460, damping: 34 }}
                        className="absolute inset-0 rounded-xl bg-[var(--ios-surface)] shadow-sm"
                      />
                    )}
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Appearance Theme Row */}
          <div className="space-y-3 p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#5856D6] text-white shadow-xs">
                <Palette className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-bold leading-snug">
                  {t("settings.appearanceTitle")}
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                  {t("settings.section.appearanceDesc")}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-zinc-500/10 p-1">
              {(
                [
                  { mode: "light", label: t("nav.lightMode"), icon: Sun },
                  { mode: "dark", label: t("nav.darkMode"), icon: Moon },
                  { mode: "system", label: t("nav.systemMode"), icon: Monitor },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = theme === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() => setTheme(opt.mode)}
                    className={`relative flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition ${
                      active
                        ? "text-[var(--ios-text)]"
                        : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-theme-pill"
                        transition={{ type: "spring", stiffness: 460, damping: 34 }}
                        className="absolute inset-0 rounded-xl bg-[var(--ios-surface)] shadow-sm"
                      />
                    )}
                    <Icon className="relative z-10 h-3.5 w-3.5" />
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* iOS Inset Grouped List: Reminder Alert Switches (DB-Backed) */}
      <div>
        <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
          {t("settings.section.remindersGroup")}
        </p>

        <div className="ios-card divide-y divide-[var(--ios-border)] overflow-hidden rounded-[22px]">
          {/* Reminder Sound Switch */}
          <div className="flex items-center justify-between gap-4 p-4 sm:p-5">
            <div className="flex min-w-0 items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#FF2D55] text-white shadow-xs">
                <Volume2 className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-bold leading-snug">
                  {t("settings.reminderSoundTitle")}
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                  {t("settings.reminderSoundDesc")}
                </p>
              </div>
            </div>
            <IosSwitch
              id="settings-reminder-sound-switch"
              ariaLabel={t("settings.reminderSoundTitle")}
              checked={reminderSoundEnabled}
              onChange={(v) => void handleToggleReminderSound(v)}
              disabled={savingReminderPrefs}
            />
          </div>

          {/* Reminder Mobile Push Switch + Channel Scope Config */}
          <div className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#FF9500] text-white shadow-xs">
                  <BellRing className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold leading-snug">
                    {t("settings.reminderPushTitle")}
                  </h2>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                    {t("settings.reminderPushDesc")}
                  </p>
                </div>
              </div>
              <IosSwitch
                id="settings-reminder-push-switch"
                ariaLabel={t("settings.reminderPushTitle")}
                checked={reminderPushEnabled}
                onChange={(v) => void handleToggleReminderPush(v)}
                disabled={savingReminderPrefs}
              />
            </div>

            {reminderPushEnabled && (
              <div className="mt-4 space-y-3 border-t border-[var(--ios-border)]/70 pt-3.5 sm:pl-11">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ios-text)]">
                    {t("settings.reminderPushModeLabel")}
                  </span>
                  <span className="text-[11px] text-[var(--ios-subtext)]">
                    {reminderPushMode === "all"
                      ? t("settings.pushBoundCount", {
                          count: pushChannels.length,
                        })
                      : `${validSelectedIds.length} / ${pushChannels.length}`}
                  </span>
                </div>

                {/* iOS Segmented Control: All Channels vs Selected Channels */}
                <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-zinc-500/10 p-1">
                  {(
                    [
                      {
                        mode: "all",
                        label: t("settings.reminderPushModeAll"),
                      },
                      {
                        mode: "selected",
                        label: t("settings.reminderPushModeSelected"),
                      },
                    ] as const
                  ).map((opt) => {
                    const active = reminderPushMode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        disabled={savingReminderPrefs}
                        onClick={() => void handleSelectReminderPushMode(opt.mode)}
                        className={`relative flex items-center justify-center rounded-xl py-2 text-xs font-semibold transition disabled:opacity-60 ${
                          active
                            ? "text-[var(--ios-text)]"
                            : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="settings-rem-push-mode"
                            transition={{
                              type: "spring",
                              stiffness: 460,
                              damping: 34,
                            }}
                            className="absolute inset-0 rounded-xl bg-[var(--ios-surface)] shadow-sm"
                          />
                        )}
                        <span className="relative z-10">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                {pushChannels.length === 0 ? (
                  <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
                    {t("settings.reminderPushNoChannels")}
                  </p>
                ) : reminderPushMode === "all" ? (
                  <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
                    {t("settings.reminderPushAllHint", {
                      count: pushChannels.length,
                    })}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
                      {t("settings.reminderPushSelectedHint", {
                        selected: validSelectedIds.length,
                        total: pushChannels.length,
                      })}
                    </p>

                    <div className="divide-y divide-[var(--ios-border)] overflow-hidden rounded-2xl border border-[var(--ios-border)] bg-[var(--ios-bg)]/45">
                      {pushChannels.map((ch) => {
                        const checked = validSelectedIds.includes(ch.id);
                        const meta = PUSH_PROVIDER_META[ch.type];
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            disabled={savingReminderPrefs}
                            onClick={() =>
                              void handleToggleReminderChannel(ch.id)
                            }
                            aria-pressed={checked}
                            className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-zinc-500/5 active:bg-zinc-500/10 disabled:opacity-60"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <PushProviderIcon
                                type={ch.type}
                                className="h-8 w-8 shrink-0 rounded-xl"
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-xs font-semibold text-[var(--ios-text)]">
                                    {ch.label}
                                  </span>
                                  <span className="rounded-md bg-zinc-500/10 px-1.5 py-0.5 text-[10px] font-medium text-[var(--ios-subtext)]">
                                    {meta.name}
                                  </span>
                                  {ch.isDefault && (
                                    <span className="inline-flex items-center gap-0.5 rounded-md bg-[#FF9500]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#FF9500]">
                                      <Star className="h-2.5 w-2.5 fill-current" />
                                      {t("common.default")}
                                    </span>
                                  )}
                                </div>
                                <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--ios-subtext)]">
                                  {ch.maskedHint}
                                </p>
                              </div>
                            </div>

                            <span
                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition ${
                                checked
                                  ? "border-[#007AFF] bg-[#007AFF] text-white shadow-xs"
                                  : "border-zinc-400/50 bg-transparent text-transparent"
                              }`}
                            >
                              <Check className="h-3 w-3 stroke-[3]" />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
