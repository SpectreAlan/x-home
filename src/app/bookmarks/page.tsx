"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  Copy,
  Dices,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Pencil,
  Pin,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  User,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/components/providers/ConfirmProvider";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVaultData } from "@/components/providers/VaultDataProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { QUICK_CREATE_EVENT } from "@/components/ui/FloatingRobotDock";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TotpCodeDisplay } from "@/components/ui/TotpCodeDisplay";
import { TotpQrImportBox } from "@/components/ui/TotpQrImportBox";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  normalizeBase32Secret,
  type ParsedOtpAuth,
  type TotpAlgorithm,
} from "@/lib/crypto/totp";
import {
  toSafeBookmarkHref,
  validateAndNormalizeBookmarkUrl,
} from "@/lib/safe-url";
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type {
  BookmarkPayload,
  BookmarkTotpConfig,
  DecryptedBookmark,
} from "@/lib/types";
import { useFieldErrors } from "@/lib/use-field-errors";
import {
  createBookmark,
  deleteBookmark,
  updateBookmark,
} from "@/lib/vault-service";

const ALL_CAT = "__ALL__";

function generateStrongPassword(length = 16): string {
  const charset =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*_-";
  const arr = new Uint32Array(length);
  globalThis.crypto.getRandomValues(arr);
  return Array.from(arr, (n) => charset[n % charset.length]).join("");
}

function getDomainInitial(url: string, title: string): string {
  try {
    const u = new URL(url.startsWith("http") ? url : `https://${url}`);
    return u.hostname.replace(/^www\./, "").slice(0, 2).toUpperCase();
  } catch {
    return (title || "W").slice(0, 2).toUpperCase();
  }
}

export default function BookmarksPage() {
  const { user, dek, isUnlocked } = useVault();
  const { bookmarks, bookmarksLoaded, setBookmarks, refreshBookmarks } =
    useVaultData();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const { t } = useI18n();

  const loading = !bookmarksLoaded;
  const [query, setQuery] = useState("");
  const [selectedCat, setSelectedCat] = useState(ALL_CAT);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecryptedBookmark | null>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showFormPwd, setShowFormPwd] = useState(false);
  const [category, setCategory] = useState("");
  const [note, setNote] = useState("");
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpSecret, setTotpSecret] = useState("");
  const [showTotpSecret, setShowTotpSecret] = useState(false);
  const [totpAlgorithm, setTotpAlgorithm] = useState<TotpAlgorithm>("SHA1");
  const [totpDigits, setTotpDigits] = useState<6 | 8>(6);
  const [totpPeriodInput, setTotpPeriodInput] = useState("30");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [pinningIds, setPinningIds] = useState<Set<string>>(() => new Set());
  const revealTimersRef = useRef<Map<string, number>>(new Map());
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<"title" | "url" | "totpSecret" | "totpPeriod">();

  useEffect(() => {
    const timers = revealTimersRef.current;
    return () => {
      timers.forEach((tId) => window.clearTimeout(tId));
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (isUnlocked) {
      refreshBookmarks({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : t("bookmarks.loadFailed"),
          "error"
        );
      });
    }
  }, [isUnlocked, refreshBookmarks, showToast, t]);

  const openCreate = useCallback(() => {
    clearAllErrors();
    setEditing(null);
    setTitle("");
    setUrl("");
    setUsername("");
    setPassword("");
    setShowFormPwd(false);
    setCategory(t("bookmarks.defaultCategory"));
    setNote("");
    setTotpEnabled(false);
    setTotpSecret("");
    setShowTotpSecret(false);
    setTotpAlgorithm("SHA1");
    setTotpDigits(6);
    setTotpPeriodInput("30");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setModalOpen(true);
  }, [clearAllErrors, t]);

  // Support `/bookmarks?new=1` and same-page Robot Dock quick-create event
  useEffect(() => {
    if (!isUnlocked || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") === "1") {
      openCreate();
      window.history.replaceState({}, "", "/bookmarks");
    }
    const onQuickCreate = (e: Event) => {
      const detail = (e as CustomEvent<{ target?: string }>).detail;
      if (detail?.target === "bookmarks") {
        openCreate();
      }
    };
    window.addEventListener(QUICK_CREATE_EVENT, onQuickCreate);
    return () => window.removeEventListener(QUICK_CREATE_EVENT, onQuickCreate);
  }, [isUnlocked, openCreate]);

  const openEdit = (bm: DecryptedBookmark) => {
    clearAllErrors();
    setEditing(bm);
    setTitle(bm.data.title);
    setUrl(bm.data.url);
    setUsername(bm.data.username);
    setPassword(bm.data.password);
    setShowFormPwd(false);
    setCategory(bm.data.category || t("bookmarks.defaultCategory"));
    setNote(bm.data.note || "");
    if (bm.data.totp?.secret) {
      setTotpEnabled(true);
      setTotpSecret(bm.data.totp.secret);
      setTotpAlgorithm(bm.data.totp.algorithm || "SHA1");
      setTotpDigits(bm.data.totp.digits === 8 ? 8 : 6);
      setTotpPeriodInput(String(bm.data.totp.period || 30));
    } else {
      setTotpEnabled(false);
      setTotpSecret("");
      setTotpAlgorithm("SHA1");
      setTotpDigits(6);
      setTotpPeriodInput("30");
    }
    setShowTotpSecret(false);
    setIsPinned(bm.isPinned);
    if (bm.expiresAt) {
      setTtlPreset("custom");
      const localDt = new Date(
        new Date(bm.expiresAt).getTime() -
          new Date().getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(0, 16);
      setCustomDate(localDt);
    } else {
      setTtlPreset("permanent");
      setCustomDate("");
    }
    setModalOpen(true);
  };

  const applyBookmarkQr = (parsed: ParsedOtpAuth) => {
    setTotpEnabled(true);
    setTotpSecret(parsed.secret);
    setTotpAlgorithm(parsed.algorithm);
    setTotpDigits(parsed.digits);
    setTotpPeriodInput(String(parsed.period));
    if (!title.trim() && parsed.issuer) {
      setTitle(parsed.issuer);
    }
    if (!username.trim() && parsed.account) {
      setUsername(parsed.account);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;
    if (!title.trim() || !url.trim()) {
      const missing: Array<"title" | "url"> = [];
      if (!title.trim()) missing.push("title");
      if (!url.trim()) missing.push("url");
      markInvalid(missing);
      showToast(t("bookmarks.fillNameAndUrl"), "error");
      return;
    }

    const urlCheck = validateAndNormalizeBookmarkUrl(url);
    if (!urlCheck.ok) {
      markInvalid("url");
      showToast(urlCheck.error, "error");
      return;
    }

    let totpConfig: BookmarkTotpConfig | null = null;
    if (totpEnabled) {
      let normalizedSecret: string;
      try {
        normalizedSecret = normalizeBase32Secret(totpSecret);
      } catch (err) {
        markInvalid("totpSecret");
        showToast(
          err instanceof Error ? err.message : t("bookmarks.invalidTotpSecret"),
          "error"
        );
        return;
      }
      const parsedTotpPeriod = Number(totpPeriodInput.trim());
      if (
        !totpPeriodInput.trim() ||
        !Number.isInteger(parsedTotpPeriod) ||
        parsedTotpPeriod < 10 ||
        parsedTotpPeriod > 120
      ) {
        markInvalid("totpPeriod");
        showToast(t("bookmarks.invalidTotpPeriod"), "error");
        return;
      }
      totpConfig = {
        secret: normalizedSecret,
        algorithm: totpAlgorithm,
        digits: totpDigits,
        period: parsedTotpPeriod,
      };
    }
    clearAllErrors();

    const expiresAt = computeExpiresAt(
      ttlPreset,
      customDate ? new Date(customDate).toISOString() : null
    );
    if (
      ttlPreset === "custom" &&
      (!expiresAt || new Date(expiresAt) <= new Date())
    ) {
      showToast(t("common.customTtlMustBeFuture"), "error");
      return;
    }

    const payload: BookmarkPayload = {
      title: title.trim(),
      url: urlCheck.url,
      username: username.trim(),
      password,
      category: category.trim() || t("common.default"),
      note: note.trim(),
      totp: totpConfig,
    };

    setSaving(true);
    try {
      if (editing) {
        const updated = await updateBookmark(dek, editing.id, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setBookmarks((prev) =>
          prev.map((b) => (b.id === editing.id ? updated : b))
        );
        showToast(t("bookmarks.updatedToast"), "success");
      } else {
        const created = await createBookmark(dek, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setBookmarks((prev) => [created, ...prev]);
        showToast(t("bookmarks.savedToast"), "success");
      }
      setModalOpen(false);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.saveFailed"),
        "error"
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (bm: DecryptedBookmark) => {
    if (!dek || pinningIds.has(bm.id)) return;
    setPinningIds((prev) => {
      const next = new Set(prev);
      next.add(bm.id);
      return next;
    });
    try {
      const updated = await updateBookmark(dek, bm.id, bm.data, {
        isPinned: !bm.isPinned,
        expiresAt: bm.expiresAt,
        ownerUserId: user?.id,
      });
      setBookmarks((prev) => prev.map((b) => (b.id === bm.id ? updated : b)));
      showToast(
        updated.isPinned ? t("common.pinnedToast") : t("common.unpinnedToast"),
        "info"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
    } finally {
      setPinningIds((prev) => {
        const next = new Set(prev);
        next.delete(bm.id);
        return next;
      });
    }
  };

  const handleDelete = async (bm: DecryptedBookmark) => {
    const ok = await confirm({
      title: t("bookmarks.deleteTitle"),
      itemName: bm.data.title,
      description: bm.data.totp?.secret
        ? t("bookmarks.deleteDescWithTotp")
        : t("bookmarks.deleteDescPlain"),
      confirmText: t("common.delete"),
    });
    if (!ok) return;
    try {
      await deleteBookmark(bm.id);
      setBookmarks((prev) => prev.filter((b) => b.id !== bm.id));
      showToast(t("bookmarks.deletedToast"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.deleteFailed"),
        "error"
      );
    }
  };

  const copySecret = async (text: string, label: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      showToast(t("common.copiedItem", { label }), "success");
    } else {
      showToast(t("common.copyFailed"), "error");
    }
  };

  const toggleReveal = (id: string) => {
    const existingTimer = revealTimersRef.current.get(id);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      revealTimersRef.current.delete(id);
    }

    const willReveal = !revealedIds[id];
    setRevealedIds((prev) => ({ ...prev, [id]: willReveal }));

    if (willReveal) {
      const timerId = window.setTimeout(() => {
        revealTimersRef.current.delete(id);
        setRevealedIds((curr) => ({ ...curr, [id]: false }));
      }, 12_000);
      revealTimersRef.current.set(id, timerId);
    }
  };

  const categories = useMemo(() => {
    const set = new Set<string>();
    bookmarks.forEach((b) => {
      if (b.data.category) set.add(b.data.category);
    });
    return [ALL_CAT, ...Array.from(set)];
  }, [bookmarks]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bookmarks
      .filter((b) => {
        if (selectedCat !== ALL_CAT && b.data.category !== selectedCat) {
          return false;
        }
        if (!q) return true;
        return (
          b.data.title.toLowerCase().includes(q) ||
          b.data.url.toLowerCase().includes(q) ||
          b.data.username.toLowerCase().includes(q) ||
          b.data.note.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned));
  }, [bookmarks, query, selectedCat]);

  return (
    <AppShell>
      <div className="space-y-5">
        <header className="space-y-1">
          <div className="flex items-center justify-between gap-3">
            <h1 className="truncate text-2xl font-bold tracking-tight sm:text-3xl">
              {t("bookmarks.title")}
            </h1>
            <button
              type="button"
              onClick={openCreate}
              className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              {t("bookmarks.addBtn")}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            {t("bookmarks.subtitle", { count: bookmarks.length })}
          </p>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label={t("bookmarks.searchAria")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("bookmarks.searchPlaceholder")}
              className="ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm"
            />
          </div>

          {categories.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCat(cat)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    selectedCat === cat
                      ? "bg-[#5856D6] text-white"
                      : "bg-zinc-500/12 text-[var(--ios-text)] hover:bg-zinc-500/20"
                  }`}
                >
                  {cat === ALL_CAT ? t("common.all") : cat}
                </button>
              ))}
            </div>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="ios-card h-40 animate-pulse rounded-[22px]"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          bookmarks.length === 0 ? (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Globe className="mb-3 h-10 w-10 text-[#5856D6]/60" />
              <p className="text-sm font-semibold">
                {t("bookmarks.emptyTitle")}
              </p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                {t("bookmarks.emptyDesc")}
              </p>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#5856D6]/60" />
              <p className="text-sm font-semibold">
                {t("bookmarks.noMatchTitle")}
              </p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                {t("bookmarks.noMatchDesc")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSelectedCat(ALL_CAT);
                }}
                className="mt-4 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                {t("common.clearSearchAndFilter")}
              </button>
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {filtered.map((bm) => {
              const revealed = Boolean(revealedIds[bm.id]);
              const href = toSafeBookmarkHref(bm.data.url);
              return (
                <motion.article
                  key={bm.id}
                  layout
                  className="ios-card flex flex-col justify-between rounded-[22px] p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-gradient-to-br from-[#5E5CE6] to-[#0A84FF] text-sm font-bold text-white shadow-sm">
                          {getDomainInitial(bm.data.url, bm.data.title)}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h3 className="truncate text-[16px] font-bold">
                              {bm.data.title}
                            </h3>
                            {bm.data.category && (
                              <span className="shrink-0 rounded-full bg-[#5856D6]/12 px-2 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:text-[#7D7AFF]">
                                {bm.data.category}
                              </span>
                            )}
                            {bm.data.totp?.secret && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[#00B8B0]/14 px-2 py-0.5 text-[10px] font-semibold text-[#008E88] dark:text-[#30D5C8]">
                                <ShieldCheck className="h-2.5 w-2.5" />
                                2FA
                              </span>
                            )}
                          </div>
                          {href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate text-xs text-[var(--ios-tint)] hover:underline"
                            >
                              <span className="truncate">{bm.data.url}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </a>
                          ) : (
                            <span className="mt-0.5 block truncate text-xs text-[#FF3B30]">
                              {bm.data.url}
                              {t("bookmarks.invalidUrl")}
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleTogglePin(bm)}
                        title={
                          bm.isPinned ? t("common.unpin") : t("common.pinToHome")
                        }
                        aria-label={
                          bm.isPinned ? t("common.unpin") : t("common.pinToHome")
                        }
                        className={`shrink-0 rounded-full p-1.5 transition ${
                          bm.isPinned
                            ? "bg-[#FF9500]/15 text-[#FF9500]"
                            : "text-[var(--ios-subtext)] hover:bg-zinc-500/12"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Credentials Box */}
                    <div className="mt-3.5 space-y-2 rounded-2xl bg-zinc-500/8 p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <User className="h-3.5 w-3.5 shrink-0 text-[var(--ios-subtext)]" />
                          <span className="truncate font-mono">
                            {bm.data.username || t("bookmarks.noUsername")}
                          </span>
                        </div>
                        {bm.data.username && (
                          <button
                            type="button"
                            onClick={() =>
                              copySecret(bm.data.username, t("home.copyUsername"))
                            }
                            title={t("bookmarks.copyUsernameTitle")}
                            aria-label={t("bookmarks.copyUsernameTitle")}
                            className="shrink-0 rounded-lg bg-white/80 px-2 py-1 font-medium text-[var(--ios-text)] shadow-xs transition hover:bg-white dark:bg-zinc-800 dark:hover:bg-zinc-700"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-[var(--ios-border)] pt-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--ios-subtext)]" />
                          <span className="truncate font-mono">
                            {bm.data.password
                              ? revealed
                                ? bm.data.password
                                : "••••••••••••"
                              : t("bookmarks.noPassword")}
                          </span>
                        </div>
                        {bm.data.password && (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => toggleReveal(bm.id)}
                              className="rounded-lg bg-white/80 px-2 py-1 shadow-xs transition hover:bg-white dark:bg-zinc-800 dark:hover:bg-zinc-700"
                              title={
                                revealed
                                  ? t("bookmarks.hidePassword")
                                  : t("bookmarks.showPasswordTimed")
                              }
                              aria-label={
                                revealed
                                  ? t("bookmarks.hidePassword")
                                  : t("bookmarks.showPassword")
                              }
                            >
                              {revealed ? (
                                <EyeOff className="h-3 w-3" />
                              ) : (
                                <Eye className="h-3 w-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                copySecret(
                                  bm.data.password,
                                  t("home.copyPassword")
                                )
                              }
                              className="rounded-lg bg-[#5856D6] px-2 py-1 text-white shadow-xs transition hover:opacity-90"
                              title={t("bookmarks.copyPasswordTitle")}
                              aria-label={t("bookmarks.copyPasswordTitle")}
                            >
                              <Copy className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>

                      {bm.data.totp?.secret && (
                        <TotpCodeDisplay
                          config={bm.data.totp}
                          variant="inline"
                          label={bm.data.title}
                        />
                      )}
                    </div>

                    {bm.data.note && (
                      <p className="mt-2.5 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                        {bm.data.note}
                      </p>
                    )}
                  </div>

                  <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                    <div>
                      <TtlBadge expiresAt={bm.expiresAt} />
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(bm)}
                        title={t("bookmarks.editTitle")}
                        aria-label={t("bookmarks.editTitle")}
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(bm)}
                        title={t("bookmarks.deleteTitle")}
                        aria-label={t("bookmarks.deleteTitle")}
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-[#FF3B30]/12 hover:text-[#FF3B30]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </motion.article>
              );
            })}
          </div>
        )}
      </div>

      <IosModal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        disableClose={saving}
        title={
          editing ? t("bookmarks.editTitle") : t("bookmarks.addModalTitle")
        }
        subtitle={t("bookmarks.modalSubtitle")}
      >
        <form onSubmit={handleSave} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="bm-title"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("bookmarks.siteNameLabel")}
              </label>
              <input
                id="bm-title"
                name="title"
                type="text"
                value={title}
                onFocus={() => clearFieldError("title")}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("bookmarks.siteNamePlaceholder")}
                className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("title")}`}
              />
            </div>
            <div>
              <label
                htmlFor="bm-category"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("common.category")}
              </label>
              <input
                id="bm-category"
                name="category"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder={t("bookmarks.categoryPlaceholder")}
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="bm-url"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("bookmarks.urlLabel")}
            </label>
            <input
              id="bm-url"
              name="url"
              type="text"
              inputMode="url"
              value={url}
              onFocus={() => clearFieldError("url")}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t("bookmarks.urlPlaceholder")}
              className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("url")}`}
            />
          </div>

          <div>
            <label
              htmlFor="bm-username"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("bookmarks.usernameLabel")}
            </label>
            <input
              id="bm-username"
              name="username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin@company.com"
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="bm-password"
                className="text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("bookmarks.passwordLabel")}
              </label>
              <button
                type="button"
                onClick={() => {
                  setPassword(generateStrongPassword(16));
                  setShowFormPwd(true);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ios-tint)]"
              >
                <Dices className="h-3.5 w-3.5" />{" "}
                {t("bookmarks.generateStrongPwd")}
              </button>
            </div>
            <div className="relative">
              <input
                id="bm-password"
                name="password"
                type={showFormPwd ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("bookmarks.passwordPlaceholder")}
                className="ios-input w-full rounded-2xl py-2.5 pl-3.5 pr-10 font-mono text-sm"
              />
              <button
                type="button"
                aria-label={
                  showFormPwd
                    ? t("bookmarks.hidePassword")
                    : t("bookmarks.showPassword")
                }
                onClick={() => setShowFormPwd((s) => !s)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ios-subtext)]"
              >
                {showFormPwd ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* Optional 2FA Token Section */}
          <div className="space-y-3 rounded-2xl bg-zinc-500/8 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#00B8B0]" />
                <div>
                  <span className="block text-xs font-semibold">
                    {t("bookmarks.totpSectionTitle")}
                  </span>
                  <span className="block text-[11px] text-[var(--ios-subtext)]">
                    {t("bookmarks.totpSectionDesc")}
                  </span>
                </div>
              </div>
              <IosSwitch
                ariaLabel={t("bookmarks.totpSwitchAria")}
                checked={totpEnabled}
                onChange={setTotpEnabled}
              />
            </div>

            {totpEnabled && (
              <div className="space-y-3 border-t border-[var(--ios-border)] pt-3">
                <TotpQrImportBox compact onParsed={applyBookmarkQr} />

                <div>
                  <label
                    htmlFor="bm-totp-secret"
                    className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    {t("bookmarks.totpSecretLabel")}
                  </label>
                  <div className="relative">
                    <input
                      id="bm-totp-secret"
                      type={showTotpSecret ? "text" : "password"}
                      value={totpSecret}
                      onFocus={() => clearFieldError("totpSecret")}
                      onChange={(e) => setTotpSecret(e.target.value)}
                      placeholder={t("bookmarks.totpSecretPlaceholder")}
                      className={`ios-input w-full rounded-2xl py-2.5 pl-3.5 pr-10 font-mono text-sm ${fieldErrorClass("totpSecret")}`}
                    />
                    <button
                      type="button"
                      aria-label={
                        showTotpSecret
                          ? t("bookmarks.hideTotpSecret")
                          : t("bookmarks.showTotpSecret")
                      }
                      onClick={() => setShowTotpSecret((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ios-subtext)]"
                    >
                      {showTotpSecret ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                      {t("bookmarks.algo")}
                    </label>
                    <select
                      value={totpAlgorithm}
                      onChange={(e) =>
                        setTotpAlgorithm(e.target.value as TotpAlgorithm)
                      }
                      className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                    >
                      <option value="SHA1">SHA-1</option>
                      <option value="SHA256">SHA-256</option>
                      <option value="SHA512">SHA-512</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                      {t("bookmarks.digits")}
                    </label>
                    <select
                      value={totpDigits}
                      onChange={(e) =>
                        setTotpDigits(Number(e.target.value) === 8 ? 8 : 6)
                      }
                      className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                    >
                      <option value={6}>
                        {t("bookmarks.digitsOption", { count: 6 })}
                      </option>
                      <option value={8}>
                        {t("bookmarks.digitsOption", { count: 8 })}
                      </option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                      {t("bookmarks.periodSec")}
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={120}
                      value={totpPeriodInput}
                      onFocus={() => clearFieldError("totpPeriod")}
                      onChange={(e) => setTotpPeriodInput(e.target.value)}
                      className={`ios-input w-full rounded-xl px-2.5 py-2 text-xs ${fieldErrorClass("totpPeriod")}`}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="bm-note"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("common.note")}
            </label>
            <textarea
              id="bm-note"
              name="note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("bookmarks.notePlaceholder")}
              className="ios-input w-full resize-none rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <span className="text-xs font-medium">{t("common.pinToHome")}</span>
            <IosSwitch
              ariaLabel={t("common.pinToHome")}
              checked={isPinned}
              onChange={setIsPinned}
            />
          </div>

          <TtlSelector
            preset={ttlPreset}
            customDate={customDate}
            onPresetChange={setTtlPreset}
            onCustomDateChange={setCustomDate}
          />

          <div className="flex gap-2.5 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => setModalOpen(false)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold"
            >
              {saving
                ? t("common.encryptingAndSaving")
                : t("common.encryptAndSave")}
            </button>
          </div>
        </form>
      </IosModal>
    </AppShell>
  );
}
