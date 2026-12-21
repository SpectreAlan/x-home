"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TotpCodeDisplay } from "@/components/ui/TotpCodeDisplay";
import { TotpQrImportBox } from "@/components/ui/TotpQrImportBox";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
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
import {
  createBookmark,
  deleteBookmark,
  fetchBookmarks,
  updateBookmark,
} from "@/lib/vault-service";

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
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  const [bookmarks, setBookmarks] = useState<DecryptedBookmark[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedCat, setSelectedCat] = useState("全部");
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecryptedBookmark | null>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showFormPwd, setShowFormPwd] = useState(false);
  const [category, setCategory] = useState("工作");
  const [note, setNote] = useState("");
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpSecret, setTotpSecret] = useState("");
  const [showTotpSecret, setShowTotpSecret] = useState(false);
  const [totpAlgorithm, setTotpAlgorithm] = useState<TotpAlgorithm>("SHA1");
  const [totpDigits, setTotpDigits] = useState<6 | 8>(6);
  const [totpPeriod, setTotpPeriod] = useState(30);
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);

  const loadBookmarks = useCallback(async () => {
    if (!dek) return;
    setLoading(true);
    try {
      const list = await fetchBookmarks(dek, user?.id);
      setBookmarks(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载网站失败", "error");
    } finally {
      setLoading(false);
    }
  }, [dek, user?.id, showToast]);

  useEffect(() => {
    if (isUnlocked) loadBookmarks();
  }, [isUnlocked, loadBookmarks]);

  const openCreate = () => {
    setEditing(null);
    setTitle("");
    setUrl("");
    setUsername("");
    setPassword("");
    setShowFormPwd(false);
    setCategory("工作");
    setNote("");
    setTotpEnabled(false);
    setTotpSecret("");
    setShowTotpSecret(false);
    setTotpAlgorithm("SHA1");
    setTotpDigits(6);
    setTotpPeriod(30);
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setModalOpen(true);
  };

  const openEdit = (bm: DecryptedBookmark) => {
    setEditing(bm);
    setTitle(bm.data.title);
    setUrl(bm.data.url);
    setUsername(bm.data.username);
    setPassword(bm.data.password);
    setShowFormPwd(false);
    setCategory(bm.data.category || "工作");
    setNote(bm.data.note || "");
    if (bm.data.totp?.secret) {
      setTotpEnabled(true);
      setTotpSecret(bm.data.totp.secret);
      setTotpAlgorithm(bm.data.totp.algorithm || "SHA1");
      setTotpDigits(bm.data.totp.digits === 8 ? 8 : 6);
      setTotpPeriod(bm.data.totp.period || 30);
    } else {
      setTotpEnabled(false);
      setTotpSecret("");
      setTotpAlgorithm("SHA1");
      setTotpDigits(6);
      setTotpPeriod(30);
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
    setTotpPeriod(parsed.period);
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
      showToast("请填写网站名称和网址", "error");
      return;
    }

    const urlCheck = validateAndNormalizeBookmarkUrl(url);
    if (!urlCheck.ok) {
      showToast(urlCheck.error, "error");
      return;
    }

    let totpConfig: BookmarkTotpConfig | null = null;
    if (totpEnabled) {
      let normalizedSecret: string;
      try {
        normalizedSecret = normalizeBase32Secret(totpSecret);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "2FA 密钥格式无效",
          "error"
        );
        return;
      }
      if (
        !Number.isInteger(totpPeriod) ||
        totpPeriod < 10 ||
        totpPeriod > 120
      ) {
        showToast("2FA 刷新周期须为 10–120 秒之间的整数", "error");
        return;
      }
      totpConfig = {
        secret: normalizedSecret,
        algorithm: totpAlgorithm,
        digits: totpDigits,
        period: totpPeriod,
      };
    }

    const expiresAt = computeExpiresAt(
      ttlPreset,
      customDate ? new Date(customDate).toISOString() : null
    );
    if (
      ttlPreset === "custom" &&
      (!expiresAt || new Date(expiresAt) <= new Date())
    ) {
      showToast("自定义销毁时间必须晚于当前时间", "error");
      return;
    }

    const payload: BookmarkPayload = {
      title: title.trim(),
      url: urlCheck.url,
      username: username.trim(),
      password,
      category: category.trim() || "默认",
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
        showToast("收藏网站已加密更新", "success");
      } else {
        const created = await createBookmark(dek, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setBookmarks((prev) => [created, ...prev]);
        showToast("收藏网站已加密保存", "success");
      }
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (bm: DecryptedBookmark) => {
    if (!dek) return;
    try {
      const updated = await updateBookmark(dek, bm.id, bm.data, {
        isPinned: !bm.isPinned,
        expiresAt: bm.expiresAt,
        ownerUserId: user?.id,
      });
      setBookmarks((prev) => prev.map((b) => (b.id === bm.id ? updated : b)));
      showToast(updated.isPinned ? "已置顶到首页常用区" : "已取消置顶", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleDelete = async (bm: DecryptedBookmark) => {
    const ok = await confirm({
      title: "删除收藏网站",
      itemName: bm.data.title,
      description: bm.data.totp?.secret
        ? "删除后该网站的账号密码及绑定的 2FA 令牌密钥将一并永久移除，无法恢复。"
        : "删除后该网站的账号与密码记录将永久移除，无法恢复。",
      confirmText: "删除",
    });
    if (!ok) return;
    try {
      await deleteBookmark(bm.id);
      setBookmarks((prev) => prev.filter((b) => b.id !== bm.id));
      showToast("已删除", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const copySecret = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制${label}`, "success");
    } catch {
      showToast("复制失败", "error");
    }
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => {
      const next = !prev[id];
      if (next) {
        window.setTimeout(() => {
          setRevealedIds((curr) => ({ ...curr, [id]: false }));
        }, 12_000);
      }
      return { ...prev, [id]: next };
    });
  };

  const categories = useMemo(() => {
    const set = new Set<string>();
    bookmarks.forEach((b) => {
      if (b.data.category) set.add(b.data.category);
    });
    return ["全部", ...Array.from(set)];
  }, [bookmarks]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bookmarks
      .filter((b) => {
        if (selectedCat !== "全部" && b.data.category !== selectedCat) {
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
              收藏网站与密码
            </h1>
            <button
              type="button"
              onClick={openCreate}
              className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              收藏网站
            </button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            网址、账号与密码全字段密文入库 · 共 {bookmarks.length} 个站点
          </p>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label="搜索收藏网站"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索网站名、域名、账号或备注..."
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
                  {cat}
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
              <p className="text-sm font-semibold">还没有收藏任何网站</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                支持安全保存网址、登录用户名、密码与定时自动销毁
              </p>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#5856D6]/60" />
              <p className="text-sm font-semibold">未找到匹配的收藏网站</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                当前搜索或分类筛选条件下没有符合的结果
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSelectedCat("全部");
                }}
                className="mt-4 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                清除搜索与筛选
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
                              <span className="shrink-0 rounded-full bg-[#5856D6]/12 px-2 py-0.5 text-[10px] font-semibold text-[#5856D6]">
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
                              {bm.data.url}（无效链接）
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleTogglePin(bm)}
                        title={bm.isPinned ? "取消常用置顶" : "置顶到首页常用区"}
                        aria-label={
                          bm.isPinned
                            ? `取消置顶 ${bm.data.title}`
                            : `置顶 ${bm.data.title}`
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
                            {bm.data.username || "（未填用户名）"}
                          </span>
                        </div>
                        {bm.data.username && (
                          <button
                            type="button"
                            onClick={() => copySecret(bm.data.username, "用户名")}
                            title="复制用户名"
                            aria-label={`复制 ${bm.data.title} 用户名`}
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
                              : "（未填密码）"}
                          </span>
                        </div>
                        {bm.data.password && (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => toggleReveal(bm.id)}
                              className="rounded-lg bg-white/80 px-2 py-1 shadow-xs transition hover:bg-white dark:bg-zinc-800 dark:hover:bg-zinc-700"
                              title={revealed ? "隐藏密码" : "显示密码 (12秒后自动隐藏)"}
                              aria-label={
                                revealed
                                  ? `隐藏 ${bm.data.title} 密码`
                                  : `显示 ${bm.data.title} 密码`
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
                              onClick={() => copySecret(bm.data.password, "密码")}
                              className="rounded-lg bg-[#5856D6] px-2 py-1 text-white shadow-xs transition hover:opacity-90"
                              title="复制密码"
                              aria-label={`复制 ${bm.data.title} 密码`}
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
                        title="编辑收藏网站"
                        aria-label={`编辑 ${bm.data.title}`}
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(bm)}
                        title="删除收藏网站"
                        aria-label={`删除 ${bm.data.title}`}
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
        onClose={() => setModalOpen(false)}
        title={editing ? "编辑收藏网站" : "新增收藏网站"}
        subtitle="网址、账号、密码全部加密存储，数据库备份无法还原明文"
      >
        <form onSubmit={handleSave} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="bm-title"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                网站名称 *
              </label>
              <input
                id="bm-title"
                name="title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：公司内网后台"
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="bm-category"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                分类
              </label>
              <input
                id="bm-category"
                name="category"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="工作 / 服务器 / 常用"
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="bm-url"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              网址 (URL) *
            </label>
            <input
              id="bm-url"
              name="url"
              type="text"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com 或 192.168.1.1:8080"
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="bm-username"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              登录用户名 / 邮箱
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
                登录密码
              </label>
              <button
                type="button"
                onClick={() => {
                  setPassword(generateStrongPassword(16));
                  setShowFormPwd(true);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ios-tint)]"
              >
                <Dices className="h-3.5 w-3.5" /> 随机生成强密码
              </button>
            </div>
            <div className="relative">
              <input
                id="bm-password"
                name="password"
                type={showFormPwd ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码"
                className="ios-input w-full rounded-2xl py-2.5 pl-3.5 pr-10 font-mono text-sm"
              />
              <button
                type="button"
                aria-label={showFormPwd ? "隐藏密码" : "显示密码"}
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
                    2FA 令牌（动态验证码）
                  </span>
                  <span className="block text-[11px] text-[var(--ios-subtext)]">
                    开启后可在该网站卡片直接生成并一键复制 2FA 验证码
                  </span>
                </div>
              </div>
              <IosSwitch
                ariaLabel="启用 2FA 令牌"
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
                    2FA 密钥（Base32 手动输入） *
                  </label>
                  <div className="relative">
                    <input
                      id="bm-totp-secret"
                      type={showTotpSecret ? "text" : "password"}
                      value={totpSecret}
                      onChange={(e) => setTotpSecret(e.target.value)}
                      placeholder="输入 Base32 密钥或通过上方二维码导入"
                      className="ios-input w-full rounded-2xl py-2.5 pl-3.5 pr-10 font-mono text-sm"
                    />
                    <button
                      type="button"
                      aria-label={showTotpSecret ? "隐藏 2FA 密钥" : "显示 2FA 密钥"}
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
                      算法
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
                      位数
                    </label>
                    <select
                      value={totpDigits}
                      onChange={(e) =>
                        setTotpDigits(Number(e.target.value) === 8 ? 8 : 6)
                      }
                      className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                    >
                      <option value={6}>6 位</option>
                      <option value={8}>8 位</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                      周期(秒)
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={120}
                      value={totpPeriod}
                      onChange={(e) =>
                        setTotpPeriod(Number(e.target.value) || 30)
                      }
                      className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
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
              备注
            </label>
            <textarea
              id="bm-note"
              name="note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="可选：二步验证说明、端口或用途备注"
              className="ios-input w-full resize-none rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <span className="text-xs font-medium">置顶到首页常用区</span>
            <IosSwitch
              ariaLabel="置顶到首页常用区"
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
              onClick={() => setModalOpen(false)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold"
            >
              {saving ? "加密保存中..." : "加密保存"}
            </button>
          </div>
        </form>
      </IosModal>
    </AppShell>
  );
}
