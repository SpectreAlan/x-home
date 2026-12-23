"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  ArrowRight,
  Bell,
  Check,
  Copy,
  ExternalLink,
  FolderArchive,
  Globe,
  KeyRound,
  Paperclip,
  Pin,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  StickyNote,
  UserPen,
  X,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVaultData } from "@/components/providers/VaultDataProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { HomeLiveClock } from "@/components/ui/HomeLiveClock";
import { ReminderCountdownBadge } from "@/components/ui/ReminderCountdownBadge";
import { TotpCodeDisplay } from "@/components/ui/TotpCodeDisplay";
import { TtlBadge } from "@/components/ui/TtlSelector";
import { XHomeLogo, XHomeWordmark } from "@/components/ui/XHomeLogo";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  HomeCalendarWidget,
  HomeTodayRemindersWidget,
} from "@/components/widgets/HomeReminderWidgets";
import {
  formatReminderDateTime,
  formatRepeatLabel,
} from "@/lib/reminder-format";
import { toSafeBookmarkHref } from "@/lib/safe-url";
import type { DecryptedReminder } from "@/lib/types";
import { completeReminder, formatFileSize } from "@/lib/vault-service";

export default function HomePage() {
  const { user, dek, isUnlocked } = useVault();
  const {
    notes,
    bookmarks,
    totps,
    reminders,
    files,
    allVaultLoaded,
    allVaultRefreshing,
    setReminders,
    refreshAllVault,
  } = useVaultData();
  const { showToast } = useToast();
  const { locale, t } = useI18n();

  const loading = !allVaultLoaded;
  const [query, setQuery] = useState("");
  const [completingReminderId, setCompletingReminderId] = useState<
    string | null
  >(null);
  const [dismissedRandomBanner, setDismissedRandomBanner] = useState(false);

  const isAutoAssignedUsername = Boolean(
    user &&
      /^u_[a-z0-9]{8}$/.test(user.username) &&
      !user.usernameChangedAt &&
      !dismissedRandomBanner
  );

  useEffect(() => {
    if (!user?.id || typeof window === "undefined") return;
    try {
      setDismissedRandomBanner(
        window.sessionStorage.getItem(`xhome:dismiss-rand-u:${user.id}`) === "1"
      );
    } catch {
      setDismissedRandomBanner(false);
    }
  }, [user?.id]);

  const handleManualRefresh = useCallback(async () => {
    if (!dek) return;
    try {
      await refreshAllVault({ force: true });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.refreshFailed"),
        "error"
      );
    }
  }, [dek, refreshAllVault, showToast, t]);

  useEffect(() => {
    if (isUnlocked) {
      refreshAllVault({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : t("common.loadFailed"),
          "error"
        );
      });
    }
  }, [isUnlocked, refreshAllVault, showToast, t]);

  const handleCompleteReminder = useCallback(
    async (reminder: DecryptedReminder) => {
      if (!dek) return;
      setCompletingReminderId(reminder.id);
      try {
        const res = await completeReminder(dek, reminder, {
          ownerUserId: user?.id,
        });
        setReminders((prev) =>
          prev.map((x) => (x.id === reminder.id ? res.item : x))
        );
        showToast(
          res.advancedToNextCycle
            ? t("reminderWatcher.advancedToast", {
                time: formatReminderDateTime(res.item.nextTriggerAt, locale),
              })
            : t("home.reminderClosedToast", { title: reminder.data.title }),
          "success"
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : t("common.operationFailed"),
          "error"
        );
      } finally {
        setCompletingReminderId(null);
      }
    },
    [dek, user?.id, setReminders, showToast, locale, t]
  );

  const copyText = async (text: string, label: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      showToast(t("common.copiedItem", { label }), "success");
    } else {
      showToast(t("common.copyFailed"), "error");
    }
  };

  const q = query.trim().toLowerCase();

  const pinnedNotes = useMemo(
    () =>
      notes.filter(
        (n) =>
          n.isPinned &&
          (!q ||
            n.data.title.toLowerCase().includes(q) ||
            n.data.content.toLowerCase().includes(q) ||
            n.data.tags.some((tag) => tag.toLowerCase().includes(q)))
      ),
    [notes, q]
  );

  const pinnedBookmarks = useMemo(
    () =>
      bookmarks.filter(
        (b) =>
          b.isPinned &&
          (!q ||
            b.data.title.toLowerCase().includes(q) ||
            b.data.url.toLowerCase().includes(q) ||
            b.data.username.toLowerCase().includes(q))
      ),
    [bookmarks, q]
  );

  const pinnedTotps = useMemo(
    () =>
      totps.filter(
        (item) =>
          item.isPinned &&
          (!q ||
            item.data.issuer.toLowerCase().includes(q) ||
            item.data.account.toLowerCase().includes(q) ||
            item.data.note.toLowerCase().includes(q))
      ),
    [totps, q]
  );

  const pinnedReminders = useMemo(
    () =>
      reminders.filter(
        (r) =>
          r.isPinned &&
          !r.isCompleted &&
          (!q ||
            r.data.title.toLowerCase().includes(q) ||
            r.data.note.toLowerCase().includes(q))
      ),
    [reminders, q]
  );

  const pinnedFiles = useMemo(
    () =>
      files.filter(
        (f) =>
          f.isPinned &&
          (!q ||
            f.data.originalName.toLowerCase().includes(q) ||
            f.data.note.toLowerCase().includes(q))
      ),
    [files, q]
  );

  const searchResults = useMemo(() => {
    if (!q) return null;
    return {
      notes: notes.filter(
        (n) =>
          n.data.title.toLowerCase().includes(q) ||
          n.data.content.toLowerCase().includes(q) ||
          n.data.tags.some((tag) => tag.toLowerCase().includes(q))
      ),
      bookmarks: bookmarks.filter(
        (b) =>
          b.data.title.toLowerCase().includes(q) ||
          b.data.url.toLowerCase().includes(q) ||
          b.data.username.toLowerCase().includes(q) ||
          b.data.note.toLowerCase().includes(q)
      ),
      totps: totps.filter(
        (item) =>
          item.data.issuer.toLowerCase().includes(q) ||
          item.data.account.toLowerCase().includes(q) ||
          item.data.category.toLowerCase().includes(q) ||
          item.data.note.toLowerCase().includes(q)
      ),
      reminders: reminders.filter(
        (r) =>
          r.data.title.toLowerCase().includes(q) ||
          r.data.note.toLowerCase().includes(q) ||
          r.data.category.toLowerCase().includes(q)
      ),
      files: files.filter(
        (f) =>
          f.data.originalName.toLowerCase().includes(q) ||
          f.data.note.toLowerCase().includes(q)
      ),
    };
  }, [notes, bookmarks, totps, reminders, files, q]);

  const totalPinned =
    pinnedNotes.length +
    pinnedBookmarks.length +
    pinnedTotps.length +
    pinnedReminders.length +
    pinnedFiles.length;

  const activeRemindersCount = useMemo(
    () => reminders.filter((r) => !r.isCompleted).length,
    [reminders]
  );

  const expiringCount = useMemo(() => {
    const soon = Date.now() + 24 * 60 * 60 * 1000;
    const isSoon = (exp: string | null) =>
      Boolean(exp && new Date(exp).getTime() <= soon);
    return (
      notes.filter((x) => isSoon(x.expiresAt)).length +
      bookmarks.filter((x) => isSoon(x.expiresAt)).length +
      totps.filter((x) => isSoon(x.expiresAt)).length +
      reminders.filter((x) => isSoon(x.expiresAt)).length +
      files.filter((x) => isSoon(x.expiresAt)).length
    );
  }, [notes, bookmarks, totps, reminders, files]);

  const searchTotal = searchResults
    ? searchResults.notes.length +
      searchResults.bookmarks.length +
      searchResults.totps.length +
      searchResults.reminders.length +
      searchResults.files.length
    : 0;

  return (
    <AppShell>
      <div className="space-y-7">
        {/* Top iOS Large Title + Live Date/Time + Quick Actions */}
        <header className="space-y-3 md:flex md:items-center md:justify-between md:space-y-0">
          {/* Mobile Header */}
          <div className="space-y-3 md:hidden">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <XHomeLogo size={36} />
                <XHomeWordmark className="text-[18px]" />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  disabled={allVaultRefreshing}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-500/12 text-[var(--ios-text)] transition hover:bg-zinc-500/20 active:scale-90"
                  title={t("common.refreshData")}
                >
                  <RefreshCw
                    className={`h-4 w-4 ${allVaultRefreshing ? "animate-spin" : ""}`}
                  />
                </button>
                <Link
                  href="/notes?new=1"
                  className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  {t("home.quickNote")}
                </Link>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <h1 className="truncate text-[26px] font-bold leading-tight tracking-tight">
                {t("home.greeting", {
                  username: user?.username || t("home.friend"),
                })}
              </h1>
              <HomeLiveClock compact />
            </div>
          </div>

          {/* Desktop Left: Live Date & Time */}
          <div className="hidden md:block">
            <HomeLiveClock />
          </div>

          {/* Desktop Right: Quick Actions */}
          <div className="hidden items-center gap-2 md:flex">
            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={allVaultRefreshing}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-500/12 text-[var(--ios-text)] transition hover:bg-zinc-500/20 active:scale-90"
              title={t("common.refreshData")}
            >
              <RefreshCw
                className={`h-4 w-4 ${allVaultRefreshing ? "animate-spin" : ""}`}
              />
            </button>
            <Link
              href="/notes?new=1"
              className="ios-btn-primary inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-2.5 text-sm font-semibold"
            >
              <Plus className="h-4 w-4" />
              {t("home.quickNote")}
            </Link>
          </div>
        </header>

        {/* Dismissible Tip for Email-Registered Auto-Assigned Random Usernames */}
        {isAutoAssignedUsername && user && (
          <div className="ios-card flex items-start justify-between gap-3 rounded-[20px] border border-[var(--ios-tint)]/20 bg-[var(--ios-tint)]/[0.06] px-4 py-3">
            <div className="flex min-w-0 items-start gap-3">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--ios-tint)]/14 text-[var(--ios-tint)]">
                <UserPen className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--ios-text)]">
                  {t("home.randomUsernameBannerTitle", {
                    username: user.username,
                  })}
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--ios-subtext)]">
                  {t("home.randomUsernameBannerDesc")}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Link
                href="/settings?tab=credentials"
                className="ios-btn-primary inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-semibold"
              >
                {t("home.randomUsernameBannerBtn")}
              </Link>
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => {
                  setDismissedRandomBanner(true);
                  try {
                    window.sessionStorage.setItem(
                      `xhome:dismiss-rand-u:${user.id}`,
                      "1"
                    );
                  } catch {
                    // ignore
                  }
                }}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--ios-subtext)] transition hover:bg-zinc-500/15"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Spotlight Global In-Memory Search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("home.searchPlaceholder")}
            className="ios-input w-full rounded-2xl py-3.5 pl-11 pr-4 text-sm"
          />
        </div>

        {/* Search Results Mode */}
        {searchResults ? (
          <section className="space-y-4">
            <h2 className="text-sm font-semibold text-[var(--ios-subtext)]">
              {t("home.searchResultsCount", { count: searchTotal })}
            </h2>
            {searchTotal === 0 ? (
              <div className="ios-card rounded-[22px] p-8 text-center text-sm text-[var(--ios-subtext)]">
                {t("home.searchEmpty", { query })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {searchResults.notes.map((n) => (
                  <div key={n.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF9500]">
                        <StickyNote className="h-3.5 w-3.5" />{" "}
                        {t("home.typeNote")}
                      </span>
                      <TtlBadge expiresAt={n.expiresAt} />
                    </div>
                    <h3 className="mt-2 truncate font-semibold">
                      {n.data.title || t("home.untitledNote")}
                    </h3>
                    <p className="mt-1 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                      {n.data.content}
                    </p>
                    <div className="mt-3 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() =>
                          copyText(n.data.content, t("home.copyNoteContent"))
                        }
                        className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2.5 py-1 text-xs font-medium hover:bg-zinc-500/20"
                      >
                        <Copy className="h-3 w-3" /> {t("common.copy")}
                      </button>
                      <Link
                        href="/notes"
                        className="text-xs font-medium text-[var(--ios-tint)]"
                      >
                        {t("common.viewDetails")}
                      </Link>
                    </div>
                  </div>
                ))}
                {searchResults.bookmarks.map((b) => (
                  <div key={b.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#5856D6] dark:text-[#7D7AFF]">
                        <Globe className="h-3.5 w-3.5" />{" "}
                        {t("home.typeBookmark")}
                      </span>
                      <TtlBadge expiresAt={b.expiresAt} />
                    </div>
                    <h3 className="mt-2 truncate font-semibold">{b.data.title}</h3>
                    <p className="mt-0.5 truncate text-xs text-[var(--ios-subtext)]">
                      {b.data.url}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {b.data.username && (
                        <button
                          type="button"
                          onClick={() =>
                            copyText(b.data.username, t("home.copyUsername"))
                          }
                          className="rounded-full bg-zinc-500/10 px-2.5 py-1 text-xs font-medium hover:bg-zinc-500/20"
                        >
                          {t("home.copyAccountBtn")}
                        </button>
                      )}
                      {b.data.password && (
                        <button
                          type="button"
                          onClick={() =>
                            copyText(b.data.password, t("home.copyPassword"))
                          }
                          className="rounded-full bg-[#5856D6]/12 px-2.5 py-1 text-xs font-medium text-[#5856D6] dark:text-[#7D7AFF] hover:bg-[#5856D6]/20"
                        >
                          {t("home.copyPasswordBtn")}
                        </button>
                      )}
                      {b.data.totp?.secret && (
                        <TotpCodeDisplay
                          config={b.data.totp}
                          variant="pill"
                          label={b.data.title}
                        />
                      )}
                    </div>
                  </div>
                ))}
                {searchResults.totps.map((item) => (
                  <div key={item.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#008E88] dark:text-[#30D5C8]">
                        <ShieldCheck className="h-3.5 w-3.5" />{" "}
                        {t("home.typeTotp")}
                      </span>
                      <TtlBadge expiresAt={item.expiresAt} />
                    </div>
                    <h3 className="mt-2 truncate font-semibold">
                      {item.data.issuer}
                    </h3>
                    {item.data.account && (
                      <p className="mt-0.5 truncate text-xs text-[var(--ios-subtext)]">
                        {item.data.account}
                      </p>
                    )}
                    <TotpCodeDisplay
                      config={{
                        secret: item.data.secret,
                        algorithm: item.data.algorithm,
                        digits: item.data.digits,
                        period: item.data.period,
                      }}
                      variant="card"
                      label={item.data.issuer}
                    />
                  </div>
                ))}
                {searchResults.reminders.map((r) => (
                  <div key={r.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF3B30]">
                        <Bell className="h-3.5 w-3.5" />{" "}
                        {t("home.typeReminder")}
                      </span>
                      <span className="text-[11px] text-[var(--ios-subtext)]">
                        {r.isCompleted
                          ? t("common.completed")
                          : formatRepeatLabel(r.data, locale)}
                      </span>
                    </div>
                    <h3 className="mt-2 truncate font-semibold">
                      {r.data.title}
                    </h3>
                    <p className="mt-0.5 font-mono text-xs text-[var(--ios-subtext)]">
                      {formatReminderDateTime(r.nextTriggerAt, locale)}
                    </p>
                    <div className="mt-3 flex items-center justify-between">
                      {!r.isCompleted ? (
                        <button
                          type="button"
                          disabled={completingReminderId === r.id}
                          onClick={() => void handleCompleteReminder(r)}
                          className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-xs font-semibold text-[#248A3D] dark:text-[#30D158]"
                        >
                          <Check className="h-3 w-3" /> {t("common.complete")}
                        </button>
                      ) : (
                        <span className="text-xs text-[#248A3D] dark:text-[#30D158]">
                          {t("home.closedStatus")}
                        </span>
                      )}
                      <Link
                        href="/reminders"
                        className="text-xs font-medium text-[var(--ios-tint)]"
                      >
                        {t("common.viewDetails")}
                      </Link>
                    </div>
                  </div>
                ))}
                {searchResults.files.map((f) => (
                  <div key={f.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#248A3D] dark:text-[#30D158]">
                        <FolderArchive className="h-3.5 w-3.5" />{" "}
                        {t("home.typeFile")}
                      </span>
                      <TtlBadge expiresAt={f.expiresAt} />
                    </div>
                    <h3 className="mt-2 truncate font-semibold">
                      {f.data.originalName}
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
                      {formatFileSize(f.data.originalSize)} · AES-256 ZIP
                    </p>
                    <div className="mt-3 flex justify-end">
                      <Link
                        href="/files"
                        className="text-xs font-medium text-[var(--ios-tint)]"
                      >
                        {t("home.goDecryptDownload")}
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : (
          <>
            {/* Section A: Pinned Bento Grid */}
            <section className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-[19px] font-bold tracking-tight">
                  <Pin className="h-4 w-4 text-[#FF9500]" />
                  {t("home.pinnedSection")}
                </h2>
                <span className="text-xs text-[var(--ios-subtext)]">
                  {t("home.pinnedCount", { count: totalPinned })}
                </span>
              </div>

              {loading ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="ios-card h-32 animate-pulse rounded-[22px] p-4"
                    />
                  ))}
                </div>
              ) : totalPinned === 0 ? (
                <div className="ios-card flex flex-col items-center justify-center rounded-[24px] px-6 py-9 text-center">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FF9500]/12 text-[#FF9500]">
                    <Sparkles className="h-6 w-6" />
                  </div>
                  <p className="text-sm font-semibold">
                    {t("home.pinnedEmptyTitle")}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                    {t("home.pinnedEmptyDesc")}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                  {pinnedNotes.map((note) => (
                    <motion.div
                      key={`n-${note.id}`}
                      whileHover={{ y: -2 }}
                      className="ios-card flex flex-col justify-between rounded-[22px] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF9500]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#FF9500]">
                            <StickyNote className="h-3 w-3" />{" "}
                            {t("home.pinnedNoteBadge")}
                          </span>
                          <TtlBadge expiresAt={note.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {note.data.title || t("home.unnamedNote")}
                        </h3>
                        <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-[var(--ios-subtext)]">
                          {note.data.content}
                        </p>
                        {note.data.attachments &&
                          note.data.attachments.length > 0 && (
                            <p className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ios-subtext)]">
                              <Paperclip className="h-2.5 w-2.5" />
                              {t("home.attachmentsCount", {
                                count: note.data.attachments.length,
                              })}
                            </p>
                          )}
                      </div>
                      <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              note.data.content,
                              t("home.copyNoteContent")
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-3 py-1 text-xs font-medium transition hover:bg-zinc-500/20"
                        >
                          <Copy className="h-3 w-3" /> {t("home.copyContent")}
                        </button>
                        <Link
                          href="/notes"
                          className="text-xs font-medium text-[var(--ios-tint)]"
                        >
                          {t("common.manage")}
                        </Link>
                      </div>
                    </motion.div>
                  ))}

                  {pinnedBookmarks.map((bm) => (
                    <motion.div
                      key={`b-${bm.id}`}
                      whileHover={{ y: -2 }}
                      className="ios-card flex flex-col justify-between rounded-[22px] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#5856D6]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#5856D6] dark:text-[#7D7AFF]">
                            <Globe className="h-3 w-3" />{" "}
                            {t("home.pinnedBookmarkBadge")}
                          </span>
                          <TtlBadge expiresAt={bm.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {bm.data.title}
                        </h3>
                        <p className="mt-0.5 truncate text-xs text-[var(--ios-subtext)]">
                          {bm.data.url}
                        </p>
                        {bm.data.username && (
                          <p className="mt-1.5 truncate text-xs text-[var(--ios-subtext)]">
                            {t("home.accountPrefix", {
                              username: bm.data.username,
                            })}
                          </p>
                        )}
                      </div>
                      <div className="mt-3.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--ios-border)] pt-2.5">
                        {(() => {
                          const safeHref = toSafeBookmarkHref(bm.data.url);
                          return safeHref ? (
                            <a
                              href={safeHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--ios-tint)]/12 px-2.5 py-1 text-xs font-medium text-[var(--ios-tint)]"
                            >
                              <ExternalLink className="h-3 w-3" />{" "}
                              {t("home.openLink")}
                            </a>
                          ) : null;
                        })()}
                        {bm.data.username && (
                          <button
                            type="button"
                            onClick={() =>
                              copyText(bm.data.username, t("home.copyUsername"))
                            }
                            className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2.5 py-1 text-xs font-medium hover:bg-zinc-500/20"
                          >
                            <Copy className="h-3 w-3" />{" "}
                            {t("home.accountShort")}
                          </button>
                        )}
                        {bm.data.password && (
                          <button
                            type="button"
                            onClick={() =>
                              copyText(bm.data.password, t("home.copyPassword"))
                            }
                            className="inline-flex items-center gap-1 rounded-full bg-[#5856D6]/12 px-2.5 py-1 text-xs font-medium text-[#5856D6] dark:text-[#7D7AFF]"
                          >
                            <KeyRound className="h-3 w-3" />{" "}
                            {t("home.passwordShort")}
                          </button>
                        )}
                        {bm.data.totp?.secret && (
                          <TotpCodeDisplay
                            config={bm.data.totp}
                            variant="pill"
                            label={bm.data.title}
                          />
                        )}
                      </div>
                    </motion.div>
                  ))}

                  {pinnedTotps.map((item) => (
                    <motion.div
                      key={`t-${item.id}`}
                      whileHover={{ y: -2 }}
                      className="ios-card flex flex-col justify-between rounded-[22px] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#00B8B0]/14 px-2.5 py-0.5 text-[11px] font-semibold text-[#008E88] dark:text-[#30D5C8]">
                            <ShieldCheck className="h-3 w-3" />{" "}
                            {t("home.pinnedTotpBadge")}
                          </span>
                          <TtlBadge expiresAt={item.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {item.data.issuer}
                        </h3>
                        {item.data.account && (
                          <p className="mt-0.5 truncate text-xs text-[var(--ios-subtext)]">
                            {item.data.account}
                          </p>
                        )}
                        <TotpCodeDisplay
                          config={{
                            secret: item.data.secret,
                            algorithm: item.data.algorithm,
                            digits: item.data.digits,
                            period: item.data.period,
                          }}
                          variant="card"
                          label={item.data.issuer}
                        />
                      </div>
                      <div className="mt-3 flex items-center justify-between border-t border-[var(--ios-border)] pt-2">
                        <span className="text-[11px] text-[var(--ios-subtext)]">
                          {item.data.category || "App"}
                        </span>
                        <Link
                          href="/totp"
                          className="text-xs font-medium text-[var(--ios-tint)]"
                        >
                          {t("common.manage")}
                        </Link>
                      </div>
                    </motion.div>
                  ))}

                  {pinnedReminders.map((r) => (
                    <motion.div
                      key={`r-${r.id}`}
                      whileHover={{ y: -2 }}
                      className="ios-card flex flex-col justify-between rounded-[22px] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF3B30]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#FF3B30]">
                            <Bell className="h-3 w-3" />{" "}
                            {t("home.pinnedReminderBadge")}
                          </span>
                          <TtlBadge expiresAt={r.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {r.data.title}
                        </h3>
                        <p className="mt-1 font-mono text-xs text-[var(--ios-subtext)]">
                          {formatReminderDateTime(r.nextTriggerAt, locale)}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <ReminderCountdownBadge
                            targetIso={r.nextTriggerAt}
                            isCompleted={r.isCompleted}
                            compact
                          />
                          <span className="text-[11px] text-[var(--ios-tint)]">
                            {formatRepeatLabel(r.data, locale)}
                          </span>
                        </div>
                      </div>
                      <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                        <button
                          type="button"
                          disabled={completingReminderId === r.id}
                          onClick={() => void handleCompleteReminder(r)}
                          className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-3 py-1 text-xs font-semibold text-[#248A3D] transition hover:bg-[#34C759]/25 dark:text-[#30D158]"
                        >
                          <Check className="h-3 w-3" /> {t("common.complete")}
                        </button>
                        <Link
                          href="/reminders"
                          className="text-xs font-medium text-[var(--ios-tint)]"
                        >
                          {t("common.manage")}
                        </Link>
                      </div>
                    </motion.div>
                  ))}

                  {pinnedFiles.map((f) => (
                    <motion.div
                      key={`f-${f.id}`}
                      whileHover={{ y: -2 }}
                      className="ios-card flex flex-col justify-between rounded-[22px] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#34C759]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                            <FolderArchive className="h-3 w-3" />{" "}
                            {t("home.pinnedFileBadge")}
                          </span>
                          <TtlBadge expiresAt={f.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {f.data.originalName}
                        </h3>
                        <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                          {t("home.fileSizeSummary", {
                            orig: formatFileSize(f.data.originalSize),
                            enc: formatFileSize(f.fileSize),
                          })}
                        </p>
                        {f.data.note && (
                          <p className="mt-1 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                            {f.data.note}
                          </p>
                        )}
                      </div>
                      <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                        <span className="text-[11px] font-medium text-[#248A3D] dark:text-[#30D158]">
                          AES-256 ZIP
                        </span>
                        <Link
                          href="/files"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ios-tint)]"
                        >
                          {t("home.decryptDownload")}{" "}
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    </motion.div>
                  ))}
                </div>
              )}
            </section>

            {/* Section 0: Calendar Widget + Today's Reminders Widget */}
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <HomeCalendarWidget
                reminders={reminders}
                completingId={completingReminderId}
                onComplete={handleCompleteReminder}
              />
              <HomeTodayRemindersWidget
                reminders={reminders}
                loading={loading}
                completingId={completingReminderId}
                onComplete={handleCompleteReminder}
              />
            </section>

            {/* Section B: Category Bento Tiles */}
            <section className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="text-[19px] font-bold tracking-tight">
                  {t("home.categoriesSection")}
                </h2>
                {expiringCount > 0 && (
                  <span className="rounded-full bg-[#FF9500]/12 px-2.5 py-0.5 text-xs font-medium text-[#FF9500]">
                    {t("home.expiringSoonBadge", { count: expiringCount })}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                <Link
                  href="/notes"
                  className="ios-card group flex flex-col justify-between rounded-[24px] p-5 transition hover:scale-[1.01] active:scale-[0.99]"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-12 w-12 items-center justify-center rounded-[16px] bg-gradient-to-br from-[#FF9F0A] to-[#FF9500] text-white shadow-md shadow-orange-500/25">
                      <StickyNote className="h-6 w-6" />
                    </div>
                    <span className="text-2xl font-bold tabular-nums">
                      {notes.length}
                    </span>
                  </div>
                  <div className="mt-5 flex items-center justify-between">
                    <div>
                      <h3 className="text-base font-bold">
                        {t("home.catNotesTitle")}
                      </h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        {t("home.catNotesDesc")}
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
                  </div>
                </Link>

                <Link
                  href="/bookmarks"
                  className="ios-card group flex flex-col justify-between rounded-[24px] p-5 transition hover:scale-[1.01] active:scale-[0.99]"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-12 w-12 items-center justify-center rounded-[16px] bg-gradient-to-br from-[#5E5CE6] to-[#5856D6] text-white shadow-md shadow-indigo-500/25">
                      <Globe className="h-6 w-6" />
                    </div>
                    <span className="text-2xl font-bold tabular-nums">
                      {bookmarks.length}
                    </span>
                  </div>
                  <div className="mt-5 flex items-center justify-between">
                    <div>
                      <h3 className="text-base font-bold">
                        {t("home.catBookmarksTitle")}
                      </h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        {t("home.catBookmarksDesc")}
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
                  </div>
                </Link>

                <Link
                  href="/totp"
                  className="ios-card group flex flex-col justify-between rounded-[24px] p-5 transition hover:scale-[1.01] active:scale-[0.99]"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-12 w-12 items-center justify-center rounded-[16px] bg-gradient-to-br from-[#00C7BE] to-[#0A84FF] text-white shadow-md shadow-cyan-500/25">
                      <ShieldCheck className="h-6 w-6" />
                    </div>
                    <span className="text-2xl font-bold tabular-nums">
                      {totps.length}
                    </span>
                  </div>
                  <div className="mt-5 flex items-center justify-between">
                    <div>
                      <h3 className="text-base font-bold">
                        {t("home.catTotpTitle")}
                      </h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        {t("home.catTotpDesc")}
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
                  </div>
                </Link>

                <Link
                  href="/reminders"
                  className="ios-card group flex flex-col justify-between rounded-[24px] p-5 transition hover:scale-[1.01] active:scale-[0.99]"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-12 w-12 items-center justify-center rounded-[16px] bg-gradient-to-br from-[#FF3B30] to-[#FF2D55] text-white shadow-md shadow-rose-500/25">
                      <Bell className="h-6 w-6" />
                    </div>
                    <span className="text-2xl font-bold tabular-nums">
                      {activeRemindersCount}
                    </span>
                  </div>
                  <div className="mt-5 flex items-center justify-between">
                    <div>
                      <h3 className="text-base font-bold">
                        {t("home.catRemindersTitle")}
                      </h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        {t("home.catRemindersDesc")}
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
                  </div>
                </Link>

                <Link
                  href="/files"
                  className="ios-card group flex flex-col justify-between rounded-[24px] p-5 transition hover:scale-[1.01] active:scale-[0.99]"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-12 w-12 items-center justify-center rounded-[16px] bg-gradient-to-br from-[#30D158] to-[#34C759] text-white shadow-md shadow-green-500/25">
                      <FolderArchive className="h-6 w-6" />
                    </div>
                    <span className="text-2xl font-bold tabular-nums">
                      {files.length}
                    </span>
                  </div>
                  <div className="mt-5 flex items-center justify-between">
                    <div>
                      <h3 className="text-base font-bold">
                        {t("home.catFilesTitle")}
                      </h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        {t("home.catFilesDesc")}
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
                  </div>
                </Link>
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
