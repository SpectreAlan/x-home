"use client";

import React, { useState } from "react";
import { motion } from "framer-motion";
import { Languages, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { translate, type Locale } from "@/lib/i18n";

export function GeneralSettingsPanel() {
  const { updateLocale } = useVault();
  const { theme, setTheme } = useTheme();
  const { showToast } = useToast();
  const { locale, t } = useI18n();
  const [savingLocale, setSavingLocale] = useState(false);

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
    </div>
  );
}
