"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  Pin,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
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
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type { DecryptedTotp, TotpPayload } from "@/lib/types";
import {
  createTotpEntry,
  deleteTotpEntry,
  fetchTotpEntries,
  updateTotpEntry,
} from "@/lib/vault-service";

function getIssuerInitial(issuer: string): string {
  const clean = (issuer || "2F").trim();
  return clean.slice(0, 2).toUpperCase();
}

export default function TotpPage() {
  const { user, dek, isUnlocked } = useVault();
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  const [entries, setEntries] = useState<DecryptedTotp[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedCat, setSelectedCat] = useState("全部");

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecryptedTotp | null>(null);
  const [issuer, setIssuer] = useState("");
  const [account, setAccount] = useState("");
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [algorithm, setAlgorithm] = useState<TotpAlgorithm>("SHA1");
  const [digits, setDigits] = useState<6 | 8>(6);
  const [period, setPeriod] = useState(30);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [category, setCategory] = useState("App");
  const [note, setNote] = useState("");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);

  const loadEntries = useCallback(async () => {
    if (!dek) return;
    setLoading(true);
    try {
      const list = await fetchTotpEntries(dek, user?.id);
      setEntries(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载 2FA 令牌失败", "error");
    } finally {
      setLoading(false);
    }
  }, [dek, user?.id, showToast]);

  useEffect(() => {
    if (isUnlocked) loadEntries();
  }, [isUnlocked, loadEntries]);

  const openCreate = () => {
    setEditing(null);
    setIssuer("");
    setAccount("");
    setSecret("");
    setShowSecret(false);
    setAlgorithm("SHA1");
    setDigits(6);
    setPeriod(30);
    setShowAdvanced(false);
    setCategory("App");
    setNote("");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setModalOpen(true);
  };

  const openEdit = (entry: DecryptedTotp) => {
    setEditing(entry);
    setIssuer(entry.data.issuer);
    setAccount(entry.data.account || "");
    setSecret(entry.data.secret);
    setShowSecret(false);
    setAlgorithm(entry.data.algorithm || "SHA1");
    setDigits(entry.data.digits === 8 ? 8 : 6);
    setPeriod(entry.data.period || 30);
    setShowAdvanced(
      Boolean(
        (entry.data.algorithm && entry.data.algorithm !== "SHA1") ||
          entry.data.digits === 8 ||
          (entry.data.period && entry.data.period !== 30)
      )
    );
    setCategory(entry.data.category || "App");
    setNote(entry.data.note || "");
    setIsPinned(entry.isPinned);
    if (entry.expiresAt) {
      setTtlPreset("custom");
      const localDt = new Date(
        new Date(entry.expiresAt).getTime() -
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

  const applyParsedQr = (parsed: ParsedOtpAuth) => {
    setIssuer(parsed.issuer);
    if (parsed.account) setAccount(parsed.account);
    setSecret(parsed.secret);
    setAlgorithm(parsed.algorithm);
    setDigits(parsed.digits);
    setPeriod(parsed.period);
    if (
      parsed.algorithm !== "SHA1" ||
      parsed.digits !== 6 ||
      parsed.period !== 30
    ) {
      setShowAdvanced(true);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;
    if (!issuer.trim()) {
      showToast("请填写 App / 服务名称", "error");
      return;
    }

    let normalizedSecret: string;
    try {
      normalizedSecret = normalizeBase32Secret(secret);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "2FA 密钥格式无效", "error");
      return;
    }

    if (!Number.isInteger(period) || period < 10 || period > 120) {
      showToast("刷新周期须为 10–120 秒之间的整数", "error");
      return;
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

    const payload: TotpPayload = {
      issuer: issuer.trim(),
      account: account.trim(),
      secret: normalizedSecret,
      algorithm,
      digits,
      period,
      category: category.trim() || "App",
      note: note.trim(),
    };

    setSaving(true);
    try {
      if (editing) {
        const updated = await updateTotpEntry(dek, editing.id, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setEntries((prev) =>
          prev.map((x) => (x.id === editing.id ? updated : x))
        );
        showToast("2FA 令牌已加密更新", "success");
      } else {
        const created = await createTotpEntry(dek, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setEntries((prev) => [created, ...prev]);
        showToast("2FA 令牌已加密保存", "success");
      }
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (entry: DecryptedTotp) => {
    if (!dek) return;
    try {
      const updated = await updateTotpEntry(dek, entry.id, entry.data, {
        isPinned: !entry.isPinned,
        expiresAt: entry.expiresAt,
        ownerUserId: user?.id,
      });
      setEntries((prev) => prev.map((x) => (x.id === entry.id ? updated : x)));
      showToast(updated.isPinned ? "已置顶到首页常用区" : "已取消置顶", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleDelete = async (entry: DecryptedTotp) => {
    const ok = await confirm({
      title: "删除 2FA 令牌",
      itemName: entry.data.issuer,
      description: "删除后将无法恢复该动态验证码密钥，请确认你已备份或在目标平台解绑。",
      confirmText: "确认删除",
    });
    if (!ok) return;
    try {
      await deleteTotpEntry(entry.id);
      setEntries((prev) => prev.filter((x) => x.id !== entry.id));
      showToast("已删除 2FA 令牌", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const categories = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (e.data.category) set.add(e.data.category);
    });
    return ["全部", ...Array.from(set)];
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .filter((e) => {
        if (selectedCat !== "全部" && e.data.category !== selectedCat) {
          return false;
        }
        if (!q) return true;
        return (
          e.data.issuer.toLowerCase().includes(q) ||
          e.data.account.toLowerCase().includes(q) ||
          e.data.category.toLowerCase().includes(q) ||
          e.data.note.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned));
  }, [entries, query, selectedCat]);

  return (
    <AppShell>
      <div className="space-y-5">
        <header className="space-y-1">
          <div className="flex items-center justify-between gap-3">
            <h1 className="truncate text-2xl font-bold tracking-tight sm:text-3xl">
              2FA 令牌
            </h1>
            <button
              type="button"
              onClick={openCreate}
              className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              添加令牌
            </button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            App 与独立账号动态验证码 · 本地实时计算、密钥全密文存储 · 共{" "}
            {entries.length} 个令牌
          </p>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label="搜索 2FA 令牌"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 App 名称、账号邮箱、分类或备注..."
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
                      ? "bg-[#00B8B0] text-white"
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
          entries.length === 0 ? (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <ShieldCheck className="mb-3 h-10 w-10 text-[#00B8B0]/70" />
              <p className="text-sm font-semibold">还没有添加任何 2FA 令牌</p>
              <p className="mt-1 max-w-sm text-xs text-[var(--ios-subtext)]">
                支持手动输入 Base32 密钥、导入二维码图片或粘贴 otpauth:// 链接，纯浏览器本地生成动态验证码
              </p>
              <button
                type="button"
                onClick={openCreate}
                className="ios-btn-primary mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" />
                立即添加首个 2FA 令牌
              </button>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#00B8B0]/60" />
              <p className="text-sm font-semibold">未找到匹配的 2FA 令牌</p>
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
            {filtered.map((entry) => (
              <motion.article
                key={entry.id}
                layout
                className="ios-card flex flex-col justify-between rounded-[22px] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] bg-gradient-to-br from-[#00C7BE] to-[#0A84FF] text-sm font-bold text-white shadow-sm">
                        {getIssuerInitial(entry.data.issuer)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-[16px] font-bold">
                            {entry.data.issuer}
                          </h3>
                          {entry.data.category && (
                            <span className="shrink-0 rounded-full bg-[#00B8B0]/14 px-2 py-0.5 text-[10px] font-semibold text-[#008E88] dark:text-[#30D5C8]">
                              {entry.data.category}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-[var(--ios-subtext)]">
                          {entry.data.account || "未填写账号标识"}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleTogglePin(entry)}
                      title={entry.isPinned ? "取消常用置顶" : "置顶到首页常用区"}
                      aria-label={
                        entry.isPinned
                          ? `取消置顶 ${entry.data.issuer}`
                          : `置顶 ${entry.data.issuer}`
                      }
                      className={`shrink-0 rounded-full p-1.5 transition ${
                        entry.isPinned
                          ? "bg-[#FF9500]/15 text-[#FF9500]"
                          : "text-[var(--ios-subtext)] hover:bg-zinc-500/12"
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Live 2FA Code + Countdown + One-Click Copy */}
                  <TotpCodeDisplay
                    config={{
                      secret: entry.data.secret,
                      algorithm: entry.data.algorithm,
                      digits: entry.data.digits,
                      period: entry.data.period,
                    }}
                    variant="card"
                    label={entry.data.issuer}
                  />

                  {entry.data.note && (
                    <p className="mt-2.5 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                      {entry.data.note}
                    </p>
                  )}
                </div>

                <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5">
                  <div className="flex items-center gap-2">
                    <TtlBadge expiresAt={entry.expiresAt} />
                    {(entry.data.algorithm !== "SHA1" ||
                      entry.data.digits !== 6 ||
                      entry.data.period !== 30) && (
                      <span className="rounded-full bg-zinc-500/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ios-subtext)]">
                        {entry.data.algorithm} · {entry.data.digits}位 ·{" "}
                        {entry.data.period}s
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEdit(entry)}
                      title="编辑 2FA 令牌"
                      aria-label={`编辑 ${entry.data.issuer}`}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(entry)}
                      title="删除 2FA 令牌"
                      aria-label={`删除 ${entry.data.issuer}`}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-[#FF3B30]/12 hover:text-[#FF3B30]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </motion.article>
            ))}
          </div>
        )}
      </div>

      <IosModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? "编辑 2FA 令牌" : "添加 2FA 令牌"}
        subtitle="支持二维码导入与手动输入，密钥经本地 AES-256-GCM 加密后入库"
      >
        <form onSubmit={handleSave} className="space-y-3.5">
          {/* QR Image / otpauth:// Quick Import */}
          <TotpQrImportBox onParsed={applyParsedQr} />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="totp-issuer"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                App / 服务名称 *
              </label>
              <input
                id="totp-issuer"
                type="text"
                value={issuer}
                onChange={(e) => setIssuer(e.target.value)}
                placeholder="例如：Steam / Apple / 微信"
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="totp-category"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                分类
              </label>
              <input
                id="totp-category"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="App / 工作 / 金融 / 社交"
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="totp-account"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              账号 / 邮箱（可选）
            </label>
            <input
              id="totp-account"
              type="text"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              placeholder="例如：name@example.com"
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="totp-secret"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              2FA 密钥（Base32 手动输入） *
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
              <input
                id="totp-secret"
                type={showSecret ? "text" : "password"}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="输入如 JBSW Y3DP EHPK 3PXP（自动忽略空格与大小写）"
                className="ios-input w-full rounded-2xl py-2.5 pl-10 pr-10 font-mono text-sm"
              />
              <button
                type="button"
                aria-label={showSecret ? "隐藏密钥" : "显示密钥"}
                onClick={() => setShowSecret((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ios-subtext)]"
              >
                {showSecret ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* Collapsible Advanced TOTP Parameters */}
          <div className="rounded-2xl bg-zinc-500/8 px-3.5 py-2.5">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between text-xs font-medium text-[var(--ios-subtext)]"
            >
              <span>
                高级参数（默认 {algorithm} · {digits} 位 · {period} 秒）
              </span>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
            {showAdvanced && (
              <div className="mt-3 grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    哈希算法
                  </label>
                  <select
                    value={algorithm}
                    onChange={(e) =>
                      setAlgorithm(e.target.value as TotpAlgorithm)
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
                    验证码位数
                  </label>
                  <select
                    value={digits}
                    onChange={(e) =>
                      setDigits(Number(e.target.value) === 8 ? 8 : 6)
                    }
                    className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                  >
                    <option value={6}>6 位</option>
                    <option value={8}>8 位</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    刷新周期(秒)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={120}
                    value={period}
                    onChange={(e) => setPeriod(Number(e.target.value) || 30)}
                    className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="totp-note"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              备注（可选）
            </label>
            <textarea
              id="totp-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="可选：恢复码提示或用途说明"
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
