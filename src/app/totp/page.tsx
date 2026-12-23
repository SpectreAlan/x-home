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
import {
  normalizeBase32Secret,
  type ParsedOtpAuth,
  type TotpAlgorithm,
} from "@/lib/crypto/totp";
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type { DecryptedTotp, TotpPayload } from "@/lib/types";
import { useFieldErrors } from "@/lib/use-field-errors";
import {
  createTotpEntry,
  deleteTotpEntry,
  updateTotpEntry,
} from "@/lib/vault-service";

const ALL_FILTER = "__ALL__";

function getIssuerInitial(issuer: string): string {
  const clean = (issuer || "2F").trim();
  return clean.slice(0, 2).toUpperCase();
}

export default function TotpPage() {
  const { user, dek, isUnlocked } = useVault();
  const {
    totps: entries,
    totpsLoaded,
    setTotps: setEntries,
    refreshTotps,
  } = useVaultData();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const { t } = useI18n();

  const loading = !totpsLoaded;
  const [query, setQuery] = useState("");
  const [selectedCat, setSelectedCat] = useState(ALL_FILTER);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecryptedTotp | null>(null);
  const [issuer, setIssuer] = useState("");
  const [account, setAccount] = useState("");
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [algorithm, setAlgorithm] = useState<TotpAlgorithm>("SHA1");
  const [digits, setDigits] = useState<6 | 8>(6);
  const [periodInput, setPeriodInput] = useState("30");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [category, setCategory] = useState("App");
  const [note, setNote] = useState("");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [pinningIds, setPinningIds] = useState<Set<string>>(() => new Set());
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<"issuer" | "secret" | "period">();

  useEffect(() => {
    if (isUnlocked) {
      refreshTotps({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : t("totp.loadFailed"),
          "error"
        );
      });
    }
  }, [isUnlocked, refreshTotps, showToast, t]);

  const openCreate = useCallback(() => {
    clearAllErrors();
    setEditing(null);
    setIssuer("");
    setAccount("");
    setSecret("");
    setShowSecret(false);
    setAlgorithm("SHA1");
    setDigits(6);
    setPeriodInput("30");
    setShowAdvanced(false);
    setCategory("App");
    setNote("");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setModalOpen(true);
  }, [clearAllErrors]);

  // Support `/totp?new=1` and same-page Robot Dock quick-create event
  useEffect(() => {
    if (!isUnlocked || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") === "1") {
      openCreate();
      window.history.replaceState({}, "", "/totp");
    }
    const onQuickCreate = (e: Event) => {
      const detail = (e as CustomEvent<{ target?: string }>).detail;
      if (detail?.target === "totp") {
        openCreate();
      }
    };
    window.addEventListener(QUICK_CREATE_EVENT, onQuickCreate);
    return () => window.removeEventListener(QUICK_CREATE_EVENT, onQuickCreate);
  }, [isUnlocked, openCreate]);

  const openEdit = (entry: DecryptedTotp) => {
    clearAllErrors();
    setEditing(entry);
    setIssuer(entry.data.issuer);
    setAccount(entry.data.account || "");
    setSecret(entry.data.secret);
    setShowSecret(false);
    setAlgorithm(entry.data.algorithm || "SHA1");
    setDigits(entry.data.digits === 8 ? 8 : 6);
    setPeriodInput(String(entry.data.period || 30));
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
    setPeriodInput(String(parsed.period));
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
      markInvalid("issuer");
      showToast(t("totp.fillIssuer"), "error");
      return;
    }

    let normalizedSecret: string;
    try {
      normalizedSecret = normalizeBase32Secret(secret);
    } catch (err) {
      markInvalid("secret");
      showToast(
        err instanceof Error ? err.message : t("bookmarks.invalidTotpSecret"),
        "error"
      );
      return;
    }

    const parsedPeriod = Number(periodInput.trim());
    if (
      !periodInput.trim() ||
      !Number.isInteger(parsedPeriod) ||
      parsedPeriod < 10 ||
      parsedPeriod > 120
    ) {
      markInvalid("period");
      showToast(t("totp.invalidPeriod"), "error");
      return;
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

    const payload: TotpPayload = {
      issuer: issuer.trim(),
      account: account.trim(),
      secret: normalizedSecret,
      algorithm,
      digits,
      period: parsedPeriod,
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
        showToast(t("totp.updatedToast"), "success");
      } else {
        const created = await createTotpEntry(dek, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setEntries((prev) => [created, ...prev]);
        showToast(t("totp.savedToast"), "success");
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

  const handleTogglePin = async (entry: DecryptedTotp) => {
    if (!dek || pinningIds.has(entry.id)) return;
    setPinningIds((prev) => {
      const next = new Set(prev);
      next.add(entry.id);
      return next;
    });
    try {
      const updated = await updateTotpEntry(dek, entry.id, entry.data, {
        isPinned: !entry.isPinned,
        expiresAt: entry.expiresAt,
        ownerUserId: user?.id,
      });
      setEntries((prev) => prev.map((x) => (x.id === entry.id ? updated : x)));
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
        next.delete(entry.id);
        return next;
      });
    }
  };

  const handleDelete = async (entry: DecryptedTotp) => {
    const ok = await confirm({
      title: t("totp.deleteTitle"),
      itemName: entry.data.issuer,
      description: t("totp.deleteDesc"),
      confirmText: t("common.confirmDelete"),
    });
    if (!ok) return;
    try {
      await deleteTotpEntry(entry.id);
      setEntries((prev) => prev.filter((x) => x.id !== entry.id));
      showToast(t("totp.deletedToast"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.deleteFailed"),
        "error"
      );
    }
  };

  const categories = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (e.data.category) set.add(e.data.category);
    });
    return [ALL_FILTER, ...Array.from(set)];
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .filter((e) => {
        if (selectedCat !== ALL_FILTER && e.data.category !== selectedCat) {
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
              {t("totp.title")}
            </h1>
            <button
              type="button"
              onClick={openCreate}
              className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
            >
              <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              {t("totp.addBtn")}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            {t("totp.subtitle", { count: entries.length })}
          </p>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label={t("totp.searchAria")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("totp.searchPlaceholder")}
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
                  {cat === ALL_FILTER ? t("common.all") : cat}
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
              <p className="text-sm font-semibold">{t("totp.emptyTitle")}</p>
              <p className="mt-1 max-w-sm text-xs text-[var(--ios-subtext)]">
                {t("totp.emptyDesc")}
              </p>
              <button
                type="button"
                onClick={openCreate}
                className="ios-btn-primary mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" />
                {t("totp.addFirstBtn")}
              </button>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#00B8B0]/60" />
              <p className="text-sm font-semibold">{t("totp.noMatchTitle")}</p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSelectedCat(ALL_FILTER);
                }}
                className="mt-4 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                {t("common.clearSearchAndFilter")}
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
                          {entry.data.account || t("totp.noAccount")}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleTogglePin(entry)}
                      title={
                        entry.isPinned
                          ? t("common.unpin")
                          : t("common.pinToHome")
                      }
                      aria-label={
                        entry.isPinned
                          ? t("common.unpin")
                          : t("common.pinToHome")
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
                        {t("totp.paramsTag", {
                          algo: entry.data.algorithm,
                          digits: entry.data.digits,
                          period: entry.data.period,
                        })}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEdit(entry)}
                      title={t("totp.editTitle")}
                      aria-label={t("totp.editTitle")}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(entry)}
                      title={t("totp.deleteTitle")}
                      aria-label={t("totp.deleteTitle")}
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
        onClose={() => !saving && setModalOpen(false)}
        disableClose={saving}
        title={editing ? t("totp.editTitle") : t("totp.addModalTitle")}
        subtitle={t("totp.modalSubtitle")}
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
                {t("totp.issuerLabel")}
              </label>
              <input
                id="totp-issuer"
                type="text"
                value={issuer}
                onFocus={() => clearFieldError("issuer")}
                onChange={(e) => setIssuer(e.target.value)}
                placeholder={t("totp.issuerPlaceholder")}
                className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("issuer")}`}
              />
            </div>
            <div>
              <label
                htmlFor="totp-category"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("common.category")}
              </label>
              <input
                id="totp-category"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder={t("totp.categoryPlaceholder")}
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="totp-account"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("totp.accountLabel")}
            </label>
            <input
              id="totp-account"
              type="text"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              placeholder={t("totp.accountPlaceholder")}
              className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="totp-secret"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("bookmarks.totpSecretLabel")}
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
              <input
                id="totp-secret"
                type={showSecret ? "text" : "password"}
                value={secret}
                onFocus={() => clearFieldError("secret")}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={t("totp.secretPlaceholder")}
                className={`ios-input w-full rounded-2xl py-2.5 pl-10 pr-10 font-mono text-sm ${fieldErrorClass("secret")}`}
              />
              <button
                type="button"
                aria-label={
                  showSecret ? t("totp.hideSecret") : t("totp.showSecret")
                }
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
                {t("totp.advancedParams", {
                  algo: algorithm,
                  digits,
                  period: Number(periodInput) || 30,
                })}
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
                    {t("totp.hashAlgo")}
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
                    {t("totp.codeDigits")}
                  </label>
                  <select
                    value={digits}
                    onChange={(e) =>
                      setDigits(Number(e.target.value) === 8 ? 8 : 6)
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
                    {t("totp.refreshPeriod")}
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={120}
                    value={periodInput}
                    onFocus={() => clearFieldError("period")}
                    onChange={(e) => setPeriodInput(e.target.value)}
                    className={`ios-input w-full rounded-xl px-2.5 py-2 text-xs ${fieldErrorClass("period")}`}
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
              {t("totp.noteLabel")}
            </label>
            <textarea
              id="totp-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("totp.notePlaceholder")}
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
