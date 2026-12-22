"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  FolderArchive,
  Globe,
  Home,
  Languages,
  Lock,
  LogOut,
  Moon,
  Settings,
  Shield,
  ShieldCheck,
  StickyNote,
  Sun,
} from "lucide-react";
import { motion } from "framer-motion";
import { useI18n } from "@/components/providers/I18nProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { ReminderWatcher } from "@/components/ui/ReminderWatcher";
import { VaultLockOverlay } from "@/components/ui/VaultLockOverlay";
import { XHomeLogo, XHomeWordmark } from "@/components/ui/XHomeLogo";
import type { TranslationKey } from "@/lib/i18n";

const NAV_ITEMS: Array<{
  href: string;
  labelKey: TranslationKey;
  icon: typeof Home;
  color: string;
}> = [
  { href: "/", labelKey: "nav.home", icon: Home, color: "text-[#007AFF]" },
  { href: "/notes", labelKey: "nav.notes", icon: StickyNote, color: "text-[#FF9500]" },
  { href: "/bookmarks", labelKey: "nav.bookmarks", icon: Globe, color: "text-[#5856D6]" },
  { href: "/totp", labelKey: "nav.totp", icon: ShieldCheck, color: "text-[#00B8B0]" },
  { href: "/reminders", labelKey: "nav.reminders", icon: Bell, color: "text-[#FF3B30]" },
  { href: "/files", labelKey: "nav.files", icon: FolderArchive, color: "text-[#34C759]" },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    user,
    loading,
    isUnlocked,
    redirectingToLogin,
    lockVault,
    updateLocale,
    logout,
  } = useVault();
  const { resolvedDark, setTheme } = useTheme();
  const { locale, t } = useI18n();
  const { showToast } = useToast();

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="h-9 w-9 animate-spin rounded-full border-[3px] border-[var(--ios-tint)] border-t-transparent" />
          <span className="text-xs font-medium text-[var(--ios-subtext)]">
            {t("nav.connectingChannel")}
          </span>
        </div>
      </div>
    );
  }

  // Keep the lock screen seamlessly visible while locked (including when redirecting to /login after 3 failed attempts)
  if (user && !isUnlocked) {
    return <VaultLockOverlay />;
  }

  // Never flash protected page content when unauthenticated or redirecting to /login
  if (!user || redirectingToLogin) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-gradient-to-br from-[#DCE9FF] via-[#F2F2F7] to-[#EDE3FF] dark:from-[#040B1A] dark:via-[#000000] dark:to-[#130822]">
        <div className="flex flex-col items-center gap-3">
          <div className="h-9 w-9 animate-spin rounded-full border-[3px] border-[var(--ios-tint)] border-t-transparent" />
          <span className="text-xs font-medium text-[var(--ios-subtext)]">
            {t("nav.redirectingLogin")}
          </span>
        </div>
      </div>
    );
  }

  const isAdmin = user?.role === "admin";

  const handleQuickToggleLocale = async () => {
    const next = locale === "zh" ? "en" : "zh";
    try {
      await updateLocale(next);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.languageSaveFailed"),
        "error"
      );
    }
  };

  return (
    <div className="min-h-dvh bg-[var(--ios-bg)] text-[var(--ios-text)]">
      <ReminderWatcher />
      {/* Desktop Frosted Sidebar */}
      <aside className="ios-glass fixed inset-y-0 left-0 z-30 hidden w-[252px] flex-col justify-between border-r border-[var(--ios-border)] p-4 md:flex">
        <div>
          {/* Brand Header */}
          <Link
            href="/"
            className="mb-6 flex items-center gap-3 rounded-2xl px-2.5 py-2 transition hover:bg-zinc-500/8"
          >
            <XHomeLogo size={42} />
            <div className="min-w-0">
              <div className="truncate">
                <XHomeWordmark className="text-[18px]" />
              </div>
              <div className="truncate text-[11px] text-[var(--ios-subtext)]">
                {user?.username || t("nav.encryptedSpace")}
                {isAdmin ? ` · ${t("common.admin")}` : ""}
              </div>
            </div>
          </Link>

          {/* Primary Nav */}
          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const active =
                item.href === "/"
                  ? pathname === "/"
                  : pathname.startsWith(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-3 rounded-[14px] px-3.5 py-2.5 text-[15px] font-medium transition ${
                    active
                      ? "bg-[var(--ios-tint)] text-white shadow-sm shadow-blue-500/25"
                      : "text-[var(--ios-text)] hover:bg-zinc-500/10"
                  }`}
                >
                  <Icon
                    className={`h-[19px] w-[19px] ${
                      active ? "text-white" : item.color
                    }`}
                  />
                  <span>{t(item.labelKey)}</span>
                </Link>
              );
            })}
          </nav>

          {/* System Nav */}
          <div className="mt-6 border-t border-[var(--ios-border)] pt-4">
            <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
              {t("nav.systemAndSecurity")}
            </p>
            <nav className="space-y-1">
              {isAdmin && (
                <Link
                  href="/admin"
                  className={`flex items-center gap-3 rounded-[14px] px-3.5 py-2.5 text-[15px] font-medium transition ${
                    pathname.startsWith("/admin")
                      ? "bg-[#FF3B30] text-white shadow-sm shadow-red-500/25"
                      : "text-[var(--ios-text)] hover:bg-zinc-500/10"
                  }`}
                >
                  <Shield
                    className={`h-[19px] w-[19px] ${
                      pathname.startsWith("/admin")
                        ? "text-white"
                        : "text-[#FF3B30]"
                    }`}
                  />
                  <span>{t("nav.adminConsole")}</span>
                </Link>
              )}
              <Link
                href="/settings"
                className={`flex items-center gap-3 rounded-[14px] px-3.5 py-2.5 text-[15px] font-medium transition ${
                  pathname.startsWith("/settings")
                    ? "bg-[var(--ios-tint)] text-white shadow-sm"
                    : "text-[var(--ios-text)] hover:bg-zinc-500/10"
                }`}
              >
                <Settings
                  className={`h-[19px] w-[19px] ${
                    pathname.startsWith("/settings")
                      ? "text-white"
                      : "text-zinc-500"
                  }`}
                />
                <span>{t("nav.securitySettings")}</span>
              </Link>
            </nav>
          </div>
        </div>

        {/* Bottom Actions */}
        <div className="space-y-2 border-t border-[var(--ios-border)] pt-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTheme(resolvedDark ? "light" : "dark")}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-zinc-500/10 py-2 text-xs font-medium transition hover:bg-zinc-500/20"
            >
              {resolvedDark ? (
                <>
                  <Sun className="h-3.5 w-3.5 text-[#FF9F0A]" />{" "}
                  {t("nav.lightMode")}
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5 text-[#5856D6]" />{" "}
                  {t("nav.darkMode")}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleQuickToggleLocale()}
              title={t("common.switchLanguage")}
              className="flex items-center justify-center gap-1 rounded-xl bg-zinc-500/10 px-2.5 py-2 text-xs font-semibold transition hover:bg-zinc-500/20"
            >
              <Languages className="h-3.5 w-3.5 text-[var(--ios-tint)]" />
              {locale === "zh" ? "EN" : "中"}
            </button>
            <button
              type="button"
              onClick={() => void lockVault("manual")}
              title={t("nav.lockNowTitle")}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-zinc-500/10 py-2 text-xs font-medium transition hover:bg-zinc-500/20"
            >
              <Lock className="h-3.5 w-3.5" /> {t("nav.lock")}
            </button>
          </div>
          <button
            type="button"
            onClick={() => logout()}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-medium text-[#FF3B30] transition hover:bg-[#FF3B30]/10"
          >
            <LogOut className="h-3.5 w-3.5" />
            {t("nav.logout")}
          </button>
        </div>
      </aside>

      {/* Main Content Container */}
      <main className="min-h-dvh pb-24 md:pb-10 md:pl-[252px]">
        <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6 md:px-8 md:py-7">
          {children}
        </div>
      </main>

      {/* Floating One-Tap Quick Lock Button */}
      <motion.button
        type="button"
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.93 }}
        onClick={() => void lockVault("manual")}
        aria-label={t("nav.quickLock")}
        title={
          user?.autoLockEnabled
            ? t("nav.quickLockTooltipAuto", { minutes: user.autoLockMinutes })
            : t("nav.quickLockTooltip")
        }
        className="ios-glass fixed bottom-24 right-4 z-40 flex h-12 items-center justify-center gap-2 rounded-full px-3.5 text-sm font-semibold text-[var(--ios-text)] shadow-xl shadow-black/15 transition hover:border-[var(--ios-tint)]/40 md:bottom-7 md:right-7 md:px-4 dark:shadow-black/50"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-[#0A84FF] to-[#5856D6] text-white shadow-sm">
          <Lock className="h-3.5 w-3.5" />
        </span>
        <span className="hidden text-xs font-semibold sm:inline">
          {t("nav.quickLock")}
        </span>
      </motion.button>

      {/* Mobile iOS Bottom Tab Bar */}
      <nav className="ios-glass fixed inset-x-0 bottom-0 z-30 border-t border-[var(--ios-border)] px-1 pt-2 pb-safe md:hidden">
        <div className="mx-auto flex max-w-lg items-center justify-around">
          {NAV_ITEMS.map((item) => {
            const active =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex min-w-[44px] flex-1 flex-col items-center gap-0.5 rounded-xl py-1 transition active:scale-90 ${
                  active
                    ? "text-[var(--ios-tint)]"
                    : "text-[var(--ios-subtext)]"
                }`}
              >
                <Icon
                  className="h-[21px] w-[21px]"
                  strokeWidth={active ? 2.2 : 1.75}
                />
                <span className="text-[10px] font-medium">
                  {t(item.labelKey)}
                </span>
              </Link>
            );
          })}
          {isAdmin ? (
            <Link
              href="/admin"
              className={`flex min-w-[44px] flex-1 flex-col items-center gap-0.5 rounded-xl py-1 transition active:scale-90 ${
                pathname.startsWith("/admin")
                  ? "text-[#FF3B30]"
                  : "text-[var(--ios-subtext)]"
              }`}
            >
              <Shield
                className="h-[21px] w-[21px]"
                strokeWidth={pathname.startsWith("/admin") ? 2.2 : 1.75}
              />
              <span className="text-[10px] font-medium">
                {t("nav.adminShort")}
              </span>
            </Link>
          ) : null}
          <Link
            href="/settings"
            className={`flex min-w-[44px] flex-1 flex-col items-center gap-0.5 rounded-xl py-1 transition active:scale-90 ${
              pathname.startsWith("/settings")
                ? "text-[var(--ios-tint)]"
                : "text-[var(--ios-subtext)]"
            }`}
          >
            <Settings
              className="h-[21px] w-[21px]"
              strokeWidth={pathname.startsWith("/settings") ? 2.2 : 1.75}
            />
            <span className="text-[10px] font-medium">
              {t("nav.settingsShort")}
            </span>
          </Link>
        </div>
      </nav>
    </div>
  );
}
