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
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { TotpCodeDisplay } from "@/components/ui/TotpCodeDisplay";
import { TtlBadge } from "@/components/ui/TtlSelector";
import { XHomeLogo, XHomeWordmark } from "@/components/ui/XHomeLogo";
import {
  HomeCalendarWidget,
  HomeTodayRemindersWidget,
} from "@/components/widgets/HomeReminderWidgets";
import {
  formatReminderDateTime,
  formatRepeatLabel,
} from "@/lib/reminder-schedule";
import type {
  DecryptedBookmark,
  DecryptedFile,
  DecryptedNote,
  DecryptedReminder,
  DecryptedTotp,
} from "@/lib/types";
import {
  completeReminder,
  fetchBookmarks,
  fetchFiles,
  fetchNotes,
  fetchReminders,
  fetchTotpEntries,
  formatFileSize,
} from "@/lib/vault-service";

export default function HomePage() {
  const { user, dek, isUnlocked } = useVault();
  const { showToast } = useToast();

  const [notes, setNotes] = useState<DecryptedNote[]>([]);
  const [bookmarks, setBookmarks] = useState<DecryptedBookmark[]>([]);
  const [totps, setTotps] = useState<DecryptedTotp[]>([]);
  const [reminders, setReminders] = useState<DecryptedReminder[]>([]);
  const [files, setFiles] = useState<DecryptedFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [completingReminderId, setCompletingReminderId] = useState<
    string | null
  >(null);

  const loadAll = useCallback(async () => {
    if (!dek) return;
    setLoading(true);
    try {
      const [n, b, t, r, f] = await Promise.all([
        fetchNotes(dek, user?.id),
        fetchBookmarks(dek, user?.id),
        fetchTotpEntries(dek, user?.id),
        fetchReminders(dek, user?.id),
        fetchFiles(dek, user?.id),
      ]);
      setNotes(n);
      setBookmarks(b);
      setTotps(t);
      setReminders(r);
      setFiles(f);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载数据失败", "error");
    } finally {
      setLoading(false);
    }
  }, [dek, user?.id, showToast]);

  useEffect(() => {
    if (isUnlocked) {
      loadAll();
    }
  }, [isUnlocked, loadAll]);

  useEffect(() => {
    const onRemindersChanged = () => {
      if (!isUnlocked || !dek) return;
      fetchReminders(dek, user?.id)
        .then(setReminders)
        .catch(() => {});
    };
    window.addEventListener("xhome:reminders-changed", onRemindersChanged);
    return () =>
      window.removeEventListener("xhome:reminders-changed", onRemindersChanged);
  }, [isUnlocked, dek, user?.id]);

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
            ? `已完成本轮，下次提醒：${formatReminderDateTime(res.item.nextTriggerAt)}`
            : `已完成并关闭「${reminder.data.title}」`,
          "success"
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "操作失败", "error");
      } finally {
        setCompletingReminderId(null);
      }
    },
    [dek, user?.id, showToast]
  );

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制${label}`, "success");
    } catch {
      showToast("复制失败，请手动复制", "error");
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
            n.data.tags.some((t) => t.toLowerCase().includes(q)))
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
        (t) =>
          t.isPinned &&
          (!q ||
            t.data.issuer.toLowerCase().includes(q) ||
            t.data.account.toLowerCase().includes(q) ||
            t.data.note.toLowerCase().includes(q))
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
          n.data.tags.some((t) => t.toLowerCase().includes(q))
      ),
      bookmarks: bookmarks.filter(
        (b) =>
          b.data.title.toLowerCase().includes(q) ||
          b.data.url.toLowerCase().includes(q) ||
          b.data.username.toLowerCase().includes(q) ||
          b.data.note.toLowerCase().includes(q)
      ),
      totps: totps.filter(
        (t) =>
          t.data.issuer.toLowerCase().includes(q) ||
          t.data.account.toLowerCase().includes(q) ||
          t.data.category.toLowerCase().includes(q) ||
          t.data.note.toLowerCase().includes(q)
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

  return (
    <AppShell>
      <div className="space-y-7">
        {/* Top iOS Large Title + Quick Actions */}
        <header className="space-y-3 md:flex md:items-end md:justify-between md:space-y-0">
          {/* Mobile Header: Row 1 = Logo + Quick Actions, Row 2 = "你好，xxx" (large) + "xHome 端到端加密工作台" (small right) */}
          <div className="space-y-3 md:hidden">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <XHomeLogo size={36} />
                <XHomeWordmark className="text-[18px]" />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={loadAll}
                  disabled={loading}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-500/12 text-[var(--ios-text)] transition hover:bg-zinc-500/20 active:scale-90"
                  title="刷新数据"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
                  />
                </button>
                <Link
                  href="/notes?new=1"
                  className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  记一条便签
                </Link>
              </div>
            </div>

            <div className="flex items-baseline justify-between gap-2">
              <h1 className="truncate text-[26px] font-bold leading-tight tracking-tight">
                你好，{user?.username || "朋友"}
              </h1>
              <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold tracking-wide text-[var(--ios-tint)]">
                xHome 端到端加密工作台
              </span>
            </div>
          </div>

          {/* Desktop Header */}
          <div className="hidden md:block">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ios-tint)]">
              xHome 端到端加密工作台
            </p>
            <h1 className="mt-1 text-[34px] font-bold tracking-tight">
              你好，{user?.username || "朋友"}
            </h1>
          </div>
          <div className="hidden items-center gap-2 md:flex">
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-500/12 text-[var(--ios-text)] transition hover:bg-zinc-500/20 active:scale-90"
              title="刷新数据"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <Link
              href="/notes?new=1"
              className="ios-btn-primary inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-2.5 text-sm font-semibold"
            >
              <Plus className="h-4 w-4" />
              记一条便签
            </Link>
          </div>
        </header>

        {/* Spotlight Global In-Memory Search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="全局搜索已解密的便签、收藏网站、2FA 令牌、提醒事项或备份文件..."
            className="ios-input w-full rounded-2xl py-3.5 pl-11 pr-4 text-sm"
          />
        </div>

        {/* Search Results Mode */}
        {searchResults ? (
          <section className="space-y-4">
            <h2 className="text-sm font-semibold text-[var(--ios-subtext)]">
              搜索结果（
              {searchResults.notes.length +
                searchResults.bookmarks.length +
                searchResults.totps.length +
                searchResults.reminders.length +
                searchResults.files.length}{" "}
              项）
            </h2>
            {searchResults.notes.length +
              searchResults.bookmarks.length +
              searchResults.totps.length +
              searchResults.reminders.length +
              searchResults.files.length ===
            0 ? (
              <div className="ios-card rounded-[22px] p-8 text-center text-sm text-[var(--ios-subtext)]">
                未找到匹配「{query}」的记录
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {searchResults.notes.map((n) => (
                  <div key={n.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF9500]">
                        <StickyNote className="h-3.5 w-3.5" /> 便签
                      </span>
                      <TtlBadge expiresAt={n.expiresAt} />
                    </div>
                    <h3 className="mt-2 truncate font-semibold">
                      {n.data.title || "无标题便签"}
                    </h3>
                    <p className="mt-1 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                      {n.data.content}
                    </p>
                    <div className="mt-3 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => copyText(n.data.content, "便签内容")}
                        className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2.5 py-1 text-xs font-medium hover:bg-zinc-500/20"
                      >
                        <Copy className="h-3 w-3" /> 复制
                      </button>
                      <Link
                        href="/notes"
                        className="text-xs font-medium text-[var(--ios-tint)]"
                      >
                        查看详情
                      </Link>
                    </div>
                  </div>
                ))}
                {searchResults.bookmarks.map((b) => (
                  <div key={b.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#5856D6]">
                        <Globe className="h-3.5 w-3.5" /> 收藏网站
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
                          onClick={() => copyText(b.data.username, "用户名")}
                          className="rounded-full bg-zinc-500/10 px-2.5 py-1 text-xs font-medium hover:bg-zinc-500/20"
                        >
                          复制账号
                        </button>
                      )}
                      {b.data.password && (
                        <button
                          type="button"
                          onClick={() => copyText(b.data.password, "密码")}
                          className="rounded-full bg-[#5856D6]/12 px-2.5 py-1 text-xs font-medium text-[#5856D6] hover:bg-[#5856D6]/20"
                        >
                          复制密码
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
                {searchResults.totps.map((t) => (
                  <div key={t.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#008E88] dark:text-[#30D5C8]">
                        <ShieldCheck className="h-3.5 w-3.5" /> 2FA 令牌
                      </span>
                      <TtlBadge expiresAt={t.expiresAt} />
                    </div>
                    <h3 className="mt-2 truncate font-semibold">
                      {t.data.issuer}
                    </h3>
                    {t.data.account && (
                      <p className="mt-0.5 truncate text-xs text-[var(--ios-subtext)]">
                        {t.data.account}
                      </p>
                    )}
                    <TotpCodeDisplay
                      config={{
                        secret: t.data.secret,
                        algorithm: t.data.algorithm,
                        digits: t.data.digits,
                        period: t.data.period,
                      }}
                      variant="card"
                      label={t.data.issuer}
                    />
                  </div>
                ))}
                {searchResults.reminders.map((r) => (
                  <div key={r.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF3B30]">
                        <Bell className="h-3.5 w-3.5" /> 提醒事项
                      </span>
                      <span className="text-[11px] text-[var(--ios-subtext)]">
                        {r.isCompleted ? "已完成" : formatRepeatLabel(r.data)}
                      </span>
                    </div>
                    <h3 className="mt-2 truncate font-semibold">
                      {r.data.title}
                    </h3>
                    <p className="mt-0.5 font-mono text-xs text-[var(--ios-subtext)]">
                      {formatReminderDateTime(r.nextTriggerAt)}
                    </p>
                    <div className="mt-3 flex items-center justify-between">
                      {!r.isCompleted ? (
                        <button
                          type="button"
                          disabled={completingReminderId === r.id}
                          onClick={() => void handleCompleteReminder(r)}
                          className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-xs font-semibold text-[#248A3D] dark:text-[#30D158]"
                        >
                          <Check className="h-3 w-3" /> 完成
                        </button>
                      ) : (
                        <span className="text-xs text-[#34C759]">已关闭</span>
                      )}
                      <Link
                        href="/reminders"
                        className="text-xs font-medium text-[var(--ios-tint)]"
                      >
                        查看详情
                      </Link>
                    </div>
                  </div>
                ))}
                {searchResults.files.map((f) => (
                  <div key={f.id} className="ios-card rounded-[20px] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#34C759]">
                        <FolderArchive className="h-3.5 w-3.5" /> 加密文件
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
                        前往解密下载
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : (
          <>
            {/* Section 0: 日历小组件 + 当日待办事项小组件 */}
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

            {/* Section A: 常用区 (Pinned Bento Grid) */}
            <section className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-[19px] font-bold tracking-tight">
                  <Pin className="h-4 w-4 text-[#FF9500]" />
                  常用置顶区
                </h2>
                <span className="text-xs text-[var(--ios-subtext)]">
                  共 {totalPinned} 项常用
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
                  <p className="text-sm font-semibold">常用区还没有置顶项目</p>
                  <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                    在便签、收藏网站或文件备份中开启「置顶到常用区」，即可在此一键直达。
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
                            <StickyNote className="h-3 w-3" /> 常用便签
                          </span>
                          <TtlBadge expiresAt={note.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {note.data.title || "未命名便签"}
                        </h3>
                        <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-[var(--ios-subtext)]">
                          {note.data.content}
                        </p>
                        {note.data.attachments &&
                          note.data.attachments.length > 0 && (
                            <p className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ios-subtext)]">
                              <Paperclip className="h-2.5 w-2.5" />
                              {note.data.attachments.length} 个加密附件
                            </p>
                          )}
                      </div>
                      <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                        <button
                          type="button"
                          onClick={() => copyText(note.data.content, "便签内容")}
                          className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-3 py-1 text-xs font-medium transition hover:bg-zinc-500/20"
                        >
                          <Copy className="h-3 w-3" /> 复制正文
                        </button>
                        <Link
                          href="/notes"
                          className="text-xs font-medium text-[var(--ios-tint)]"
                        >
                          管理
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
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#5856D6]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#5856D6]">
                            <Globe className="h-3 w-3" /> 常用网站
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
                            账号：{bm.data.username}
                          </p>
                        )}
                      </div>
                      <div className="mt-3.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--ios-border)] pt-2.5">
                        {bm.data.url && (
                          <a
                            href={
                              bm.data.url.startsWith("http")
                                ? bm.data.url
                                : `https://${bm.data.url}`
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--ios-tint)]/12 px-2.5 py-1 text-xs font-medium text-[var(--ios-tint)]"
                          >
                            <ExternalLink className="h-3 w-3" /> 打开
                          </a>
                        )}
                        {bm.data.username && (
                          <button
                            type="button"
                            onClick={() => copyText(bm.data.username, "用户名")}
                            className="inline-flex items-center gap-1 rounded-full bg-zinc-500/10 px-2.5 py-1 text-xs font-medium hover:bg-zinc-500/20"
                          >
                            <Copy className="h-3 w-3" /> 账号
                          </button>
                        )}
                        {bm.data.password && (
                          <button
                            type="button"
                            onClick={() => copyText(bm.data.password, "密码")}
                            className="inline-flex items-center gap-1 rounded-full bg-[#5856D6]/12 px-2.5 py-1 text-xs font-medium text-[#5856D6]"
                          >
                            <KeyRound className="h-3 w-3" /> 密码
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

                  {pinnedTotps.map((t) => (
                    <motion.div
                      key={`t-${t.id}`}
                      whileHover={{ y: -2 }}
                      className="ios-card flex flex-col justify-between rounded-[22px] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#00B8B0]/14 px-2.5 py-0.5 text-[11px] font-semibold text-[#008E88] dark:text-[#30D5C8]">
                            <ShieldCheck className="h-3 w-3" /> 常用 2FA
                          </span>
                          <TtlBadge expiresAt={t.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {t.data.issuer}
                        </h3>
                        {t.data.account && (
                          <p className="mt-0.5 truncate text-xs text-[var(--ios-subtext)]">
                            {t.data.account}
                          </p>
                        )}
                        <TotpCodeDisplay
                          config={{
                            secret: t.data.secret,
                            algorithm: t.data.algorithm,
                            digits: t.data.digits,
                            period: t.data.period,
                          }}
                          variant="card"
                          label={t.data.issuer}
                        />
                      </div>
                      <div className="mt-3 flex items-center justify-between border-t border-[var(--ios-border)] pt-2">
                        <span className="text-[11px] text-[var(--ios-subtext)]">
                          {t.data.category || "App"}
                        </span>
                        <Link
                          href="/totp"
                          className="text-xs font-medium text-[var(--ios-tint)]"
                        >
                          管理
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
                            <Bell className="h-3 w-3" /> 置顶提醒
                          </span>
                          <TtlBadge expiresAt={r.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {r.data.title}
                        </h3>
                        <p className="mt-1 font-mono text-xs text-[var(--ios-subtext)]">
                          {formatReminderDateTime(r.nextTriggerAt)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-[var(--ios-tint)]">
                          {formatRepeatLabel(r.data)}
                        </p>
                      </div>
                      <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                        <button
                          type="button"
                          disabled={completingReminderId === r.id}
                          onClick={() => void handleCompleteReminder(r)}
                          className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-3 py-1 text-xs font-semibold text-[#248A3D] transition hover:bg-[#34C759]/25 dark:text-[#30D158]"
                        >
                          <Check className="h-3 w-3" /> 完成
                        </button>
                        <Link
                          href="/reminders"
                          className="text-xs font-medium text-[var(--ios-tint)]"
                        >
                          管理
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
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#34C759]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#34C759]">
                            <FolderArchive className="h-3 w-3" /> 常用文件
                          </span>
                          <TtlBadge expiresAt={f.expiresAt} />
                        </div>
                        <h3 className="mt-2.5 truncate text-[15px] font-semibold">
                          {f.data.originalName}
                        </h3>
                        <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                          原大小 {formatFileSize(f.data.originalSize)} · 加密包{" "}
                          {formatFileSize(f.fileSize)}
                        </p>
                        {f.data.note && (
                          <p className="mt-1 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                            {f.data.note}
                          </p>
                        )}
                      </div>
                      <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                        <span className="text-[11px] font-medium text-[#34C759]">
                          AES-256 ZIP
                        </span>
                        <Link
                          href="/files"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ios-tint)]"
                        >
                          解密下载 <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    </motion.div>
                  ))}
                </div>
              )}
            </section>

            {/* Section B: 功能分类 (Category Bento Tiles) */}
            <section className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="text-[19px] font-bold tracking-tight">
                  功能分类
                </h2>
                {expiringCount > 0 && (
                  <span className="rounded-full bg-[#FF9500]/12 px-2.5 py-0.5 text-xs font-medium text-[#FF9500]">
                    {expiringCount} 项将在 24 小时内自动销毁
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
                      <h3 className="text-base font-bold">工作便签</h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        随时记录想法与工作备忘，支持定时销毁
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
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
                      <h3 className="text-base font-bold">收藏网站与密码</h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        加密保存网址、密码与网站 2FA，一键复制
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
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
                      <h3 className="text-base font-bold">2FA 令牌</h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        App 独立动态验证码，二维码导入一键复制
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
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
                      <h3 className="text-base font-bold">提醒事项</h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        公历/农历重复、提前提醒、响铃与 PushDeer
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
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
                      <h3 className="text-base font-bold">加密文件备份</h3>
                      <p className="text-xs text-[var(--ios-subtext)]">
                        本地 AES-256 压缩加密后同步至 GitHub 仓库
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-[var(--ios-subtext)] transition group-hover:translate-x-0.5 group-hover:text-[var(--ios-tint)]" />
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
