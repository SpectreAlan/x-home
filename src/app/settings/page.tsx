"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  BellRing,
  ChevronRight,
  KeyRound,
  Lock,
  LogOut,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useI18n } from "@/components/providers/I18nProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { CredentialsPanel } from "@/components/settings/CredentialsPanel";
import { GeneralSettingsPanel } from "@/components/settings/GeneralSettingsPanel";
import { PushChannelsPanel } from "@/components/settings/PushChannelsPanel";
import { SecurityLockPanel } from "@/components/settings/SecurityLockPanel";

type SettingsTabId = "general" | "security" | "push" | "credentials";

const VALID_TABS = new Set<SettingsTabId>([
  "general",
  "security",
  "push",
  "credentials",
]);

export default function SettingsPage() {
  const { user, lockVault, logout } = useVault();
  const { theme } = useTheme();
  const { locale, t } = useI18n();

  const [activeTab, setActiveTab] = useState<SettingsTabId>("general");

  // Restore initial tab from URL query (?tab=...) without forcing dynamic SSR
  useEffect(() => {
    if (typeof window === "undefined") return;
    const param = new URLSearchParams(window.location.search).get("tab");
    if (param && VALID_TABS.has(param as SettingsTabId)) {
      setActiveTab(param as SettingsTabId);
    }
  }, []);

  const selectTab = (next: SettingsTabId) => {
    setActiveTab(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (next === "general") {
        url.searchParams.delete("tab");
      } else {
        url.searchParams.set("tab", next);
      }
      window.history.replaceState({}, "", url.pathname + url.search);
    }
  };

  const pushCount = user?.pushChannels?.length ?? 0;
  const themeLabel =
    theme === "light"
      ? t("nav.lightMode")
      : theme === "dark"
        ? t("nav.darkMode")
        : t("nav.systemMode");
  const langLabel = locale === "en" ? t("common.langEn") : t("common.langZh");
  const userInitial = (user?.username || "X").slice(0, 1).toUpperCase();

  const tabs: Array<{
    id: SettingsTabId;
    title: string;
    shortTitle: string;
    summary: string;
    icon: React.ComponentType<{ className?: string }>;
    iconBg: string;
  }> = [
    {
      id: "general",
      title: t("settings.tab.general"),
      shortTitle: t("settings.tab.generalShort"),
      summary: `${langLabel} · ${themeLabel}`,
      icon: SlidersHorizontal,
      iconBg: "bg-[#007AFF]",
    },
    {
      id: "security",
      title: t("settings.tab.security"),
      shortTitle: t("settings.tab.securityShort"),
      summary: user?.autoLockEnabled
        ? t("settings.summary.autoLockOn", { minutes: user.autoLockMinutes })
        : t("settings.summary.autoLockOff"),
      icon: Lock,
      iconBg: "bg-[#34C759]",
    },
    {
      id: "push",
      title: t("settings.tab.push"),
      shortTitle: t("settings.tab.pushShort"),
      summary: t("settings.summary.pushChannels", { count: pushCount }),
      icon: BellRing,
      iconBg: "bg-[#FF9500]",
    },
    {
      id: "credentials",
      title: t("settings.tab.credentials"),
      shortTitle: t("settings.tab.credentialsShort"),
      summary: t("settings.summary.credentials"),
      icon: KeyRound,
      iconBg: "bg-[#5856D6]",
    },
  ];

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl space-y-5">
        <header>
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
            {t("settings.title")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
            {t("settings.accountMeta", {
              username: user?.username || "",
              role:
                user?.role === "admin"
                  ? t("common.superAdmin")
                  : t("common.regularUser"),
            })}
          </p>
        </header>

        {/* iOS Split-View on Desktop (lg+), Top Account + Segmented Tabs on Mobile/Tablet */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[288px_minmax(0,1fr)] lg:items-start lg:gap-6">
          {/* Left Navigation Column */}
          <aside className="space-y-4">
            {/* Apple ID–Style Account Profile Card */}
            <div className="ios-card flex items-center gap-3.5 rounded-[22px] p-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] bg-gradient-to-br from-[#007AFF] to-[#5856D6] text-lg font-bold text-white shadow-sm">
                {userInitial}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-[15px] font-bold">
                    {user?.username || "—"}
                  </p>
                  <span className="shrink-0 rounded-full bg-[var(--ios-tint)]/12 px-2 py-0.5 text-[10px] font-semibold text-[var(--ios-tint)]">
                    {user?.role === "admin"
                      ? t("common.admin")
                      : t("common.regularUser")}
                  </span>
                </div>
                <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#248A3D] dark:text-[#30D158]">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t("settings.e2eeBadge")}</span>
                </p>
              </div>
            </div>

            {/* Mobile & Tablet iOS Segmented Tab Bar */}
            <div
              role="tablist"
              aria-label={t("settings.title")}
              className="grid grid-cols-4 gap-1 rounded-[18px] bg-zinc-500/12 p-1 lg:hidden"
            >
              {tabs.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectTab(tab.id)}
                    className={`relative flex flex-col items-center justify-center gap-1 rounded-[14px] px-1 py-2 text-[11px] font-semibold transition sm:flex-row sm:gap-1.5 sm:py-2.5 sm:text-xs ${
                      active
                        ? "text-[var(--ios-text)]"
                        : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-mobile-tab"
                        transition={{
                          type: "spring",
                          stiffness: 460,
                          damping: 34,
                        }}
                        className="absolute inset-0 rounded-[14px] bg-[var(--ios-surface)] shadow-sm"
                      />
                    )}
                    <Icon
                      className={`relative z-10 h-3.5 w-3.5 shrink-0 ${
                        active ? "text-[var(--ios-tint)]" : ""
                      }`}
                    />
                    <span className="relative z-10 truncate">
                      {tab.shortTitle}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Desktop iPadOS / macOS Settings Grouped Category List */}
            <nav
              role="tablist"
              aria-label={t("settings.title")}
              aria-orientation="vertical"
              className="ios-card hidden divide-y divide-[var(--ios-border)] overflow-hidden rounded-[22px] lg:block"
            >
              {tabs.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectTab(tab.id)}
                    className={`flex w-full items-center gap-3 px-3.5 py-3 text-left transition ${
                      active
                        ? "bg-[var(--ios-tint)] text-white"
                        : "hover:bg-zinc-500/[0.06]"
                    }`}
                  >
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] shadow-xs transition ${
                        active
                          ? "bg-white/22 text-white"
                          : `${tab.iconBg} text-white`
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-semibold leading-tight">
                        {tab.title}
                      </p>
                      <p
                        className={`mt-0.5 truncate text-[11px] ${
                          active
                            ? "text-white/80"
                            : "text-[var(--ios-subtext)]"
                        }`}
                      >
                        {tab.summary}
                      </p>
                    </div>
                    <ChevronRight
                      className={`h-4 w-4 shrink-0 ${
                        active
                          ? "text-white/85"
                          : "text-[var(--ios-subtext)]/60"
                      }`}
                    />
                  </button>
                );
              })}
            </nav>

            {/* Desktop Quick Session Actions Card */}
            <div className="hidden lg:block">
              <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
                {t("settings.section.sessionGroup")}
              </p>
              <div className="ios-card divide-y divide-[var(--ios-border)] overflow-hidden rounded-[22px]">
                <button
                  type="button"
                  onClick={() => void lockVault("manual")}
                  className="flex w-full items-center gap-3 px-3.5 py-3 text-left transition hover:bg-zinc-500/[0.06]"
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-zinc-500/15 text-[var(--ios-text)]">
                    <Lock className="h-3.5 w-3.5" />
                  </div>
                  <span className="flex-1 text-[13px] font-semibold">
                    {t("settings.lockVaultNow")}
                  </span>
                  <ChevronRight className="h-4 w-4 text-[var(--ios-subtext)]/60" />
                </button>
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="flex w-full items-center gap-3 px-3.5 py-3 text-left text-[#FF3B30] transition hover:bg-[#FF3B30]/[0.06]"
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[#FF3B30]/14 text-[#FF3B30]">
                    <LogOut className="h-3.5 w-3.5" />
                  </div>
                  <span className="flex-1 text-[13px] font-semibold">
                    {t("nav.logout")}
                  </span>
                  <ChevronRight className="h-4 w-4 text-[#FF3B30]/60" />
                </button>
              </div>
            </div>
          </aside>

          {/* Right Detail Panel */}
          <div className="min-w-0 space-y-5">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={activeTab}
                role="tabpanel"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
              >
                {activeTab === "general" && <GeneralSettingsPanel />}
                {activeTab === "security" && <SecurityLockPanel />}
                {activeTab === "push" && <PushChannelsPanel />}
                {activeTab === "credentials" && <CredentialsPanel />}
              </motion.div>
            </AnimatePresence>

            {/* Mobile & Tablet Session Actions Card */}
            <div className="lg:hidden">
              <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
                {t("settings.section.sessionGroup")}
              </p>
              <div className="ios-card divide-y divide-[var(--ios-border)] overflow-hidden rounded-[22px]">
                <button
                  type="button"
                  onClick={() => void lockVault("manual")}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition active:bg-zinc-500/10"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-zinc-500/15 text-[var(--ios-text)]">
                    <Lock className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">
                      {t("settings.lockVaultNow")}
                    </p>
                    <p className="text-[11px] text-[var(--ios-subtext)]">
                      {t("settings.session.lockDesc")}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--ios-subtext)]/60" />
                </button>
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left text-[#FF3B30] transition active:bg-[#FF3B30]/10"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#FF3B30]/14 text-[#FF3B30]">
                    <LogOut className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">{t("nav.logout")}</p>
                    <p className="text-[11px] text-[#FF3B30]/75">
                      {t("settings.session.logoutDesc")}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#FF3B30]/60" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
