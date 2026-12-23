"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  Bell,
  BellRing,
  Calendar,
  Check,
  Clock,
  Pencil,
  Pin,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Trash2,
  Volume2,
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
import { ReminderCountdownBadge } from "@/components/ui/ReminderCountdownBadge";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
import type { Locale, TranslationKey } from "@/lib/i18n";
import {
  LUNAR_DAY_NAMES,
  LUNAR_MONTH_NAMES,
  computeAdvanceTriggerAt,
  formatAdvanceLabel,
  formatReminderDateTime,
  formatRepeatLabel,
  getGregorianToLunarParts,
  resolveUpcomingLunarTriggerAt,
  wallClockToUtcDate,
  type AdvanceUnit,
  type RepeatType,
} from "@/lib/reminder-schedule";
import { playReminderChime } from "@/lib/reminder-sound";
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type { DecryptedReminder, ReminderPayload } from "@/lib/types";
import { useFieldErrors } from "@/lib/use-field-errors";
import {
  completeReminder,
  createReminder,
  deleteReminder,
  updateReminder,
} from "@/lib/vault-service";

const REPEAT_OPTION_KEYS: Array<{ value: RepeatType; labelKey: TranslationKey }> = [
  { value: "none", labelKey: "reminders.repeat.none" },
  { value: "daily", labelKey: "reminders.repeat.daily" },
  { value: "weekly", labelKey: "reminders.repeat.weekly" },
  { value: "monthly", labelKey: "reminders.repeat.monthly" },
  { value: "yearly", labelKey: "reminders.repeat.yearly" },
  { value: "yearly_lunar", labelKey: "reminders.repeat.yearly_lunar" },
  { value: "custom_days", labelKey: "reminders.repeat.custom_days" },
];

function formatLunarDisplay(
  lunar: ReturnType<typeof getGregorianToLunarParts>,
  locale: Locale
): string {
  if (locale === "en") {
    return `${lunar.isLeapMonth ? "Leap " : ""}M${lunar.lunarMonth} D${lunar.lunarDay}`;
  }
  return lunar.fullLabel;
}

function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function toLocalTimeStr(d: Date): string {
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

export default function RemindersPage() {
  const { user, dek, isUnlocked } = useVault();
  const { reminders, remindersLoaded, setReminders, refreshReminders } =
    useVaultData();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const { locale, t } = useI18n();

  const loading = !remindersLoaded;
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "active" | "today" | "completed" | "all"
  >("active");
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [notifPermission, setNotifPermission] = useState<string>("default");

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecryptedReminder | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [note, setNote] = useState("");
  const [dateStr, setDateStr] = useState("");
  const [timeStr, setTimeStr] = useState("09:00");
  const [repeatType, setRepeatType] = useState<RepeatType>("none");
  const [customRepeatDaysInput, setCustomRepeatDaysInput] = useState("3");
  const [lunarMonth, setLunarMonth] = useState(1);
  const [lunarDay, setLunarDay] = useState(1);
  const [lunarIsLeapMonth, setLunarIsLeapMonth] = useState(false);
  const [advanceEnabled, setAdvanceEnabled] = useState(false);
  const [advanceValueInput, setAdvanceValueInput] = useState("15");
  const [advanceUnit, setAdvanceUnit] = useState<AdvanceUnit>("minutes");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [pinningIds, setPinningIds] = useState<Set<string>>(() => new Set());
  const [reopeningIds, setReopeningIds] = useState<Set<string>>(
    () => new Set()
  );
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<"title" | "dateStr" | "customRepeatDays" | "advanceValue">();

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setNotifPermission(Notification.permission);
    }
  }, []);

  useEffect(() => {
    if (isUnlocked) {
      refreshReminders({ silent: true }).catch((err) => {
        showToast(
          err instanceof Error ? err.message : t("reminders.loadFailed"),
          "error"
        );
      });
    }
  }, [isUnlocked, refreshReminders, showToast, t]);

  const openCreate = useCallback(() => {
    clearAllErrors();
    const soon = new Date(Date.now() + 30 * 60_000);
    soon.setSeconds(0, 0);
    const lunarNow = getGregorianToLunarParts(
      soon.getFullYear(),
      soon.getMonth() + 1,
      soon.getDate()
    );

    setEditing(null);
    setTitle("");
    setCategory(t("reminders.defaultCategory"));
    setNote("");
    setDateStr(toLocalDateStr(soon));
    setTimeStr(toLocalTimeStr(soon));
    setRepeatType("none");
    setCustomRepeatDaysInput("3");
    setLunarMonth(lunarNow.lunarMonth);
    setLunarDay(lunarNow.lunarDay);
    setLunarIsLeapMonth(lunarNow.isLeapMonth);
    setAdvanceEnabled(false);
    setAdvanceValueInput("15");
    setAdvanceUnit("minutes");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setModalOpen(true);
  }, [clearAllErrors, t]);

  // Support `/reminders?new=1` quick launch from Home widget or Robot Dock
  useEffect(() => {
    if (!isUnlocked || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") === "1") {
      openCreate();
      window.history.replaceState({}, "", "/reminders");
    }
    const onQuickCreate = (e: Event) => {
      const detail = (e as CustomEvent<{ target?: string }>).detail;
      if (detail?.target === "reminders") {
        openCreate();
      }
    };
    window.addEventListener(QUICK_CREATE_EVENT, onQuickCreate);
    return () => window.removeEventListener(QUICK_CREATE_EVENT, onQuickCreate);
  }, [isUnlocked, openCreate]);

  const openEdit = (r: DecryptedReminder) => {
    clearAllErrors();
    const dt = new Date(r.nextTriggerAt);
    const lunar = getGregorianToLunarParts(
      dt.getFullYear(),
      dt.getMonth() + 1,
      dt.getDate()
    );

    setEditing(r);
    setTitle(r.data.title);
    setCategory(r.data.category || t("reminders.defaultCategory"));
    setNote(r.data.note || "");
    setDateStr(toLocalDateStr(dt));
    setTimeStr(toLocalTimeStr(dt));
    setRepeatType(r.data.repeatType || "none");
    setCustomRepeatDaysInput(String(r.data.customRepeatDays || 3));
    setLunarMonth(r.data.lunarMonth || lunar.lunarMonth);
    setLunarDay(r.data.lunarDay || lunar.lunarDay);
    setLunarIsLeapMonth(Boolean(r.data.lunarIsLeapMonth));
    setAdvanceEnabled(Boolean(r.data.advanceEnabled));
    setAdvanceValueInput(String(r.data.advanceValue || 15));
    setAdvanceUnit(r.data.advanceUnit || "minutes");
    setIsPinned(r.isPinned);

    if (r.expiresAt) {
      setTtlPreset("custom");
      const localDt = new Date(
        new Date(r.expiresAt).getTime() -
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

  // Sync lunar picker automatically when user switches repeatType to yearly_lunar from Gregorian date
  const handleRepeatTypeChange = (nextType: RepeatType) => {
    setRepeatType(nextType);
    if (nextType === "yearly_lunar" && dateStr) {
      const [y, m, d] = dateStr.split("-").map(Number);
      if (y && m && d) {
        const l = getGregorianToLunarParts(y, m, d);
        setLunarMonth(l.lunarMonth);
        setLunarDay(l.lunarDay);
        setLunarIsLeapMonth(l.isLeapMonth);
      }
    }
  };

  // Compute live preview of trigger date + advance trigger date inside modal
  const schedulePreview = useMemo(() => {
    const [hh, mm] = (timeStr || "09:00").split(":").map(Number);
    const hour = Number.isFinite(hh) ? Math.max(0, Math.min(23, hh)) : 9;
    const minute = Number.isFinite(mm) ? Math.max(0, Math.min(59, mm)) : 0;
    const tz = new Date().getTimezoneOffset();

    let triggerDate: Date | null = null;
    if (repeatType === "yearly_lunar") {
      triggerDate = resolveUpcomingLunarTriggerAt({
        lunarMonth,
        lunarDay,
        lunarIsLeapMonth,
        hour,
        minute,
        timezoneOffsetMinutes: tz,
      });
    } else if (dateStr) {
      const [y, m, d] = dateStr.split("-").map(Number);
      if (y && m && d) {
        triggerDate = wallClockToUtcDate(y, m, d, hour, minute, tz);
      }
    }

    if (!triggerDate || Number.isNaN(triggerDate.getTime())) {
      return null;
    }

    const lunarInfo = getGregorianToLunarParts(
      triggerDate.getFullYear(),
      triggerDate.getMonth() + 1,
      triggerDate.getDate()
    );
    const parsedPreviewAdv = Number(advanceValueInput.trim());
    const advDate =
      Number.isInteger(parsedPreviewAdv) && parsedPreviewAdv >= 1
        ? computeAdvanceTriggerAt(triggerDate, {
            advanceEnabled,
            advanceValue: parsedPreviewAdv,
            advanceUnit,
          })
        : null;

    return {
      triggerDate,
      lunarFull: formatLunarDisplay(lunarInfo, locale),
      advDate,
    };
  }, [
    dateStr,
    timeStr,
    repeatType,
    lunarMonth,
    lunarDay,
    lunarIsLeapMonth,
    advanceEnabled,
    advanceValueInput,
    advanceUnit,
    locale,
  ]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;
    if (!title.trim()) {
      markInvalid("title");
      showToast(t("reminders.fillTitle"), "error");
      return;
    }
    if (!schedulePreview) {
      markInvalid("dateStr");
      showToast(t("reminders.selectValidDateTime"), "error");
      return;
    }

    const parsedCustomDays = Number(customRepeatDaysInput.trim());
    if (
      repeatType === "custom_days" &&
      (!customRepeatDaysInput.trim() ||
        !Number.isInteger(parsedCustomDays) ||
        parsedCustomDays < 1 ||
        parsedCustomDays > 3650)
    ) {
      markInvalid("customRepeatDays");
      showToast(t("reminders.invalidCustomDays"), "error");
      return;
    }

    const parsedAdvanceValue = Number(advanceValueInput.trim());
    if (
      advanceEnabled &&
      (!advanceValueInput.trim() ||
        !Number.isInteger(parsedAdvanceValue) ||
        parsedAdvanceValue < 1 ||
        parsedAdvanceValue > 36500)
    ) {
      markInvalid("advanceValue");
      showToast(t("reminders.invalidAdvanceValue"), "error");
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

    const [hh, mm] = (timeStr || "09:00").split(":").map(Number);
    const hour = Number.isFinite(hh) ? Math.max(0, Math.min(23, hh)) : 9;
    const minute = Number.isFinite(mm) ? Math.max(0, Math.min(59, mm)) : 0;
    const tz = new Date().getTimezoneOffset();
    const triggerDate = schedulePreview.triggerDate;

    const payload: ReminderPayload = {
      title: title.trim(),
      note: note.trim(),
      category: category.trim() || t("reminders.defaultCategory"),
      repeatType,
      customRepeatDays:
        repeatType === "custom_days" ? parsedCustomDays : undefined,
      hour,
      minute,
      timezoneOffsetMinutes: tz,
      anchorMonth: triggerDate.getMonth() + 1,
      anchorDay: triggerDate.getDate(),
      lunarMonth: repeatType === "yearly_lunar" ? lunarMonth : undefined,
      lunarDay: repeatType === "yearly_lunar" ? lunarDay : undefined,
      lunarIsLeapMonth:
        repeatType === "yearly_lunar" ? lunarIsLeapMonth : undefined,
      advanceEnabled,
      advanceValue: advanceEnabled ? parsedAdvanceValue : undefined,
      advanceUnit: advanceEnabled ? advanceUnit : undefined,
    };

    setSaving(true);
    try {
      if (editing) {
        const updated = await updateReminder(dek, editing.id, payload, {
          nextTriggerAt: triggerDate,
          isPinned,
          isCompleted: false,
          resetNotifications: true,
          expiresAt,
          ownerUserId: user?.id,
        });
        setReminders((prev) =>
          prev.map((x) => (x.id === editing.id ? updated : x))
        );
        showToast(t("reminders.updatedToast"), "success");
      } else {
        const created = await createReminder(dek, payload, {
          nextTriggerAt: triggerDate,
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setReminders((prev) => [created, ...prev]);
        showToast(t("reminders.createdToast"), "success");
      }
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("common.saveFailed"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleComplete = async (r: DecryptedReminder) => {
    if (!dek) return;
    setCompletingId(r.id);
    try {
      const res = await completeReminder(dek, r, { ownerUserId: user?.id });
      setReminders((prev) =>
        prev.map((x) => (x.id === r.id ? res.item : x))
      );
      showToast(
        res.advancedToNextCycle
          ? t("reminders.advancedNextToast", {
              time: formatReminderDateTime(res.item.nextTriggerAt, locale),
            })
          : t("reminders.completedClosedToast", { title: r.data.title }),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
    } finally {
      setCompletingId(null);
    }
  };

  const handleReopen = async (r: DecryptedReminder) => {
    if (!dek || reopeningIds.has(r.id)) return;
    setReopeningIds((prev) => {
      const next = new Set(prev);
      next.add(r.id);
      return next;
    });
    try {
      const nextTime =
        new Date(r.nextTriggerAt).getTime() > Date.now()
          ? new Date(r.nextTriggerAt)
          : new Date(Date.now() + 30 * 60_000);
      const updated = await updateReminder(dek, r.id, r.data, {
        nextTriggerAt: nextTime,
        isPinned: r.isPinned,
        isCompleted: false,
        resetNotifications: true,
        expiresAt: r.expiresAt,
        ownerUserId: user?.id,
      });
      setReminders((prev) => prev.map((x) => (x.id === r.id ? updated : x)));
      showToast(t("reminders.reopenedToast"), "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
    } finally {
      setReopeningIds((prev) => {
        const next = new Set(prev);
        next.delete(r.id);
        return next;
      });
    }
  };

  const handleTogglePin = async (r: DecryptedReminder) => {
    if (!dek || pinningIds.has(r.id)) return;
    setPinningIds((prev) => {
      const next = new Set(prev);
      next.add(r.id);
      return next;
    });
    try {
      const updated = await updateReminder(dek, r.id, r.data, {
        nextTriggerAt: new Date(r.nextTriggerAt),
        isPinned: !r.isPinned,
        isCompleted: r.isCompleted,
        resetNotifications: false,
        expiresAt: r.expiresAt,
        ownerUserId: user?.id,
      });
      setReminders((prev) => prev.map((x) => (x.id === r.id ? updated : x)));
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
        next.delete(r.id);
        return next;
      });
    }
  };

  const handleDelete = async (r: DecryptedReminder) => {
    const ok = await confirm({
      title: t("reminders.deleteModalTitle"),
      itemName: r.data.title,
      description: t("reminders.deleteDesc"),
      confirmText: t("common.delete"),
    });
    if (!ok) return;
    try {
      await deleteReminder(r.id);
      setReminders((prev) => prev.filter((x) => x.id !== r.id));
      showToast(t("reminders.deletedToast"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.deleteFailed"),
        "error"
      );
    }
  };

  const handleRequestBrowserNotification = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      showToast(t("reminders.notifUnsupported"), "info");
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifPermission(perm);
    if (perm === "granted") {
      showToast(t("reminders.notifGranted"), "success");
    } else {
      showToast(t("reminders.notifDeniedFallback"), "info");
    }
  };

  const now = new Date();
  const endOfTodayMs = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999
  ).getTime();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return reminders
      .filter((r) => {
        if (statusFilter === "active" && r.isCompleted) return false;
        if (statusFilter === "completed" && !r.isCompleted) return false;
        if (statusFilter === "today") {
          if (r.isCompleted) return false;
          if (new Date(r.nextTriggerAt).getTime() > endOfTodayMs) return false;
        }
        if (!q) return true;
        return (
          r.data.title.toLowerCase().includes(q) ||
          r.data.note.toLowerCase().includes(q) ||
          r.data.category.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.isCompleted !== b.isCompleted) {
          return Number(a.isCompleted) - Number(b.isCompleted);
        }
        return (
          new Date(a.nextTriggerAt).getTime() -
          new Date(b.nextTriggerAt).getTime()
        );
      });
  }, [reminders, query, statusFilter, endOfTodayMs]);

  const activeCount = reminders.filter((r) => !r.isCompleted).length;
  const completedCount = reminders.filter((r) => r.isCompleted).length;

  return (
    <AppShell>
      <div className="space-y-5">
        <header className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h1 className="truncate text-2xl font-bold tracking-tight sm:text-3xl">
              {t("reminders.title")}
            </h1>
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {notifPermission === "default" && (
                <button
                  type="button"
                  onClick={() => void handleRequestBrowserNotification()}
                  title={t("reminders.allowDesktopNotif")}
                  className="hidden items-center gap-1.5 whitespace-nowrap rounded-full bg-zinc-500/12 px-3 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20 sm:inline-flex"
                >
                  <Bell className="h-3.5 w-3.5 text-[var(--ios-tint)]" />
                  {t("reminders.allowDesktopNotif")}
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const ok = await playReminderChime("due");
                  showToast(
                    ok
                      ? t("reminders.chimePlayed")
                      : t("reminders.chimeUnsupported"),
                    ok ? "info" : "error"
                  );
                }}
                title={t("reminders.testChime")}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-zinc-500/12 px-3 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                <Volume2 className="h-3.5 w-3.5 text-[#FF9500]" />
                <span className="hidden sm:inline">
                  {t("reminders.testChime")}
                </span>
              </button>
              <button
                type="button"
                onClick={openCreate}
                className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
                {t("reminders.newBtn")}
              </button>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            {t("reminders.subtitle", { count: activeCount })}
          </p>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label={t("reminders.searchAria")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("reminders.searchPlaceholder")}
              className="ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                {
                  key: "active",
                  label: t("reminders.tabActive", { count: activeCount }),
                },
                { key: "today", label: t("reminders.tabToday") },
                {
                  key: "completed",
                  label: t("reminders.tabCompleted", { count: completedCount }),
                },
                {
                  key: "all",
                  label: t("reminders.tabAll", { count: reminders.length }),
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusFilter(tab.key)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  statusFilter === tab.key
                    ? "bg-[#FF3B30] text-white"
                    : "bg-zinc-500/12 text-[var(--ios-text)] hover:bg-zinc-500/20"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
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
          <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
            <BellRing className="mb-3 h-10 w-10 text-[#FF3B30]/65" />
            <p className="text-sm font-semibold">
              {reminders.length === 0
                ? t("reminders.emptyTitle")
                : t("reminders.emptyFilterTitle")}
            </p>
            <p className="mt-1 max-w-md text-xs text-[var(--ios-subtext)]">
              {t("reminders.emptyDesc")}
            </p>
            {reminders.length === 0 ? (
              <button
                type="button"
                onClick={openCreate}
                className="ios-btn-primary mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" />
                {t("reminders.createFirstBtn")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setStatusFilter("all");
                }}
                className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                {t("common.clearSearchAndFilter")}
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {filtered.map((r) => {
              const dueDate = new Date(r.nextTriggerAt);
              const isOverdue = !r.isCompleted && dueDate.getTime() < now.getTime();
              const isToday =
                !r.isCompleted &&
                dueDate.getTime() <= endOfTodayMs &&
                !isOverdue;
              const lunar = getGregorianToLunarParts(
                dueDate.getFullYear(),
                dueDate.getMonth() + 1,
                dueDate.getDate()
              );
              const advLabel = formatAdvanceLabel(r.data, locale);

              return (
                <motion.article
                  key={r.id}
                  layout
                  className={`ios-card flex flex-col justify-between rounded-[22px] p-4 ${
                    r.isCompleted ? "opacity-70" : ""
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3
                            className={`truncate text-[16px] font-bold ${
                              r.isCompleted ? "line-through" : ""
                            }`}
                          >
                            {r.data.title}
                          </h3>
                          {r.data.category && (
                            <span className="shrink-0 rounded-full bg-zinc-500/12 px-2 py-0.5 text-[10px] font-semibold text-[var(--ios-subtext)]">
                              {r.data.category}
                            </span>
                          )}
                          {r.isCompleted ? (
                            <span className="rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                              {t("common.completed")}
                            </span>
                          ) : isOverdue ? (
                            <span className="rounded-full bg-[#FF3B30]/14 px-2 py-0.5 text-[10px] font-semibold text-[#FF3B30]">
                              {t("reminders.statusOverdue")}
                            </span>
                          ) : isToday ? (
                            <span className="rounded-full bg-[#FF9500]/14 px-2 py-0.5 text-[10px] font-semibold text-[#FF9500]">
                              {t("reminders.statusToday")}
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-2 space-y-1 text-xs">
                          <div className="flex flex-wrap items-center gap-2 text-[var(--ios-text)]">
                            <span className="inline-flex items-center gap-1 font-mono font-semibold">
                              <Calendar className="h-3.5 w-3.5 text-[#FF3B30]" />
                              {formatReminderDateTime(r.nextTriggerAt, locale)}
                            </span>
                            <span className="text-[11px] text-[var(--ios-subtext)]">
                              {t("reminders.lunarPrefix", {
                                lunar: formatLunarDisplay(lunar, locale),
                              })}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <ReminderCountdownBadge
                              targetIso={r.nextTriggerAt}
                              isCompleted={r.isCompleted}
                            />
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ios-tint)]/12 px-2.5 py-0.5 text-[11px] font-medium text-[var(--ios-tint)]">
                              <Repeat className="h-3 w-3" />
                              {formatRepeatLabel(r.data, locale)}
                            </span>
                            {advLabel && r.advanceTriggerAt && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[#FF9500]/12 px-2.5 py-0.5 text-[11px] font-medium text-[#C46B00] dark:text-[#FF9F0A]">
                                <Clock className="h-3 w-3" />
                                {advLabel} (
                                {formatReminderDateTime(
                                  r.advanceTriggerAt,
                                  locale
                                )}
                                )
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={pinningIds.has(r.id)}
                        onClick={() => handleTogglePin(r)}
                        aria-label={
                          r.isPinned
                            ? t("common.unpin")
                            : t("common.pinToHome")
                        }
                        title={
                          r.isPinned
                            ? t("common.unpin")
                            : t("common.pinToHome")
                        }
                        className={`shrink-0 rounded-full p-1.5 transition disabled:opacity-50 ${
                          r.isPinned
                            ? "bg-[#FF9500]/15 text-[#FF9500]"
                            : "text-[var(--ios-subtext)] hover:bg-zinc-500/12"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {r.data.note && (
                      <p className="mt-2.5 line-clamp-2 text-xs text-[var(--ios-subtext)]">
                        {r.data.note}
                      </p>
                    )}
                  </div>

                  <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--ios-border)] pt-3">
                    <div className="flex items-center gap-2">
                      {!r.isCompleted ? (
                        <button
                          type="button"
                          disabled={completingId === r.id}
                          onClick={() => void handleComplete(r)}
                          className="inline-flex items-center gap-1 rounded-xl bg-[#34C759] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:opacity-90 active:scale-95 disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {completingId === r.id
                            ? t("common.processing")
                            : r.data.repeatType === "none"
                              ? t("reminderWatcher.completeAndClose")
                              : t("reminderWatcher.completeNextCycle")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={reopeningIds.has(r.id)}
                          onClick={() => void handleReopen(r)}
                          className="inline-flex items-center gap-1 rounded-xl bg-zinc-500/12 px-3 py-1.5 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {reopeningIds.has(r.id)
                            ? t("common.processing")
                            : t("reminders.reopen")}
                        </button>
                      )}
                      <TtlBadge expiresAt={r.expiresAt} />
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(r)}
                        aria-label={t("reminders.editTitle")}
                        title={t("reminders.editTitle")}
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(r)}
                        aria-label={t("reminders.deleteTitle")}
                        title={t("reminders.deleteTitle")}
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

      {/* Create / Edit Reminder Modal */}
      <IosModal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        disableClose={saving}
        title={
          editing
            ? t("reminders.editModalTitle")
            : t("reminders.createModalTitle")
        }
        subtitle={t("reminders.modalSubtitle")}
      >
        <form onSubmit={handleSave} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="rem-title"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("reminders.titleLabel")}
              </label>
              <input
                id="rem-title"
                type="text"
                value={title}
                onFocus={() => clearFieldError("title")}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("reminders.titlePlaceholder")}
                className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("title")}`}
              />
            </div>
            <div>
              <label
                htmlFor="rem-category"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                {t("common.category")}
              </label>
              <input
                id="rem-category"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder={t("reminders.categoryPlaceholder")}
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          {/* Repeat Cycle Selector */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("reminders.repeatCycleLabel")}
            </label>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {REPEAT_OPTION_KEYS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => handleRepeatTypeChange(opt.value)}
                  className={`rounded-xl px-2.5 py-2 text-xs font-semibold transition ${
                    repeatType === opt.value
                      ? "bg-[var(--ios-tint)] text-white shadow-xs"
                      : "bg-zinc-500/10 text-[var(--ios-text)] hover:bg-zinc-500/20"
                  }`}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </div>
          </div>

          {/* Custom Days Input */}
          {repeatType === "custom_days" && (
            <div className="flex items-center gap-2 rounded-2xl bg-zinc-500/8 px-3.5 py-2.5 text-xs">
              <span className="font-medium">{t("reminders.customEvery")}</span>
              <input
                type="number"
                min={1}
                max={3650}
                value={customRepeatDaysInput}
                onFocus={() => clearFieldError("customRepeatDays")}
                onChange={(e) => setCustomRepeatDaysInput(e.target.value)}
                className={`ios-input w-20 rounded-xl px-2.5 py-1.5 text-center font-mono text-sm ${fieldErrorClass("customRepeatDays")}`}
              />
              <span className="font-medium">
                {t("reminders.customDaysUnit")}
              </span>
            </div>
          )}

          {/* Date & Time Picker (Gregorian or Lunar Yearly) */}
          {repeatType === "yearly_lunar" ? (
            <div className="space-y-3 rounded-2xl border border-[#FF3B30]/25 bg-[#FF3B30]/5 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#FF3B30]">
                  {t("reminders.lunarBoxTitle")}
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium">
                  <input
                    type="checkbox"
                    checked={lunarIsLeapMonth}
                    onChange={(e) => setLunarIsLeapMonth(e.target.checked)}
                    className="rounded"
                  />
                  {t("reminders.lunarLeapPrefer")}
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    {t("reminders.lunarMonth")}
                  </label>
                  <select
                    value={lunarMonth}
                    onChange={(e) => setLunarMonth(Number(e.target.value))}
                    className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                  >
                    {LUNAR_MONTH_NAMES.map((name, idx) => (
                      <option key={name} value={idx + 1}>
                        {locale === "en" ? `Month ${idx + 1}` : name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    {t("reminders.lunarDay")}
                  </label>
                  <select
                    value={lunarDay}
                    onChange={(e) => setLunarDay(Number(e.target.value))}
                    className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                  >
                    {LUNAR_DAY_NAMES.map((name, idx) => (
                      <option key={name} value={idx + 1}>
                        {locale === "en" ? `Day ${idx + 1}` : name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    {t("reminders.remindTime")}
                  </label>
                  <input
                    type="time"
                    value={timeStr}
                    onChange={(e) => setTimeStr(e.target.value)}
                    className="ios-input w-full rounded-xl px-2.5 py-2 font-mono text-xs"
                  />
                </div>
              </div>
              {schedulePreview && (
                <p className="text-[11px] text-[var(--ios-subtext)]">
                  {t("reminders.nextGregorianPreview")}
                  <span className="font-mono font-semibold text-[var(--ios-text)]">
                    {formatReminderDateTime(
                      schedulePreview.triggerDate.toISOString(),
                      locale
                    )}
                  </span>{" "}
                  ({t("reminders.lunarPrefix", { lunar: schedulePreview.lunarFull })})
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="rem-date"
                    className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    {t("reminders.dateLabel")}
                  </label>
                  <input
                    id="rem-date"
                    type="date"
                    value={dateStr}
                    onFocus={() => clearFieldError("dateStr")}
                    onChange={(e) => setDateStr(e.target.value)}
                    className={`ios-input w-full rounded-2xl px-3.5 py-2.5 font-mono text-sm ${fieldErrorClass("dateStr")}`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="rem-time"
                    className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    {t("reminders.timeLabel")}
                  </label>
                  <input
                    id="rem-time"
                    type="time"
                    value={timeStr}
                    onChange={(e) => setTimeStr(e.target.value)}
                    className="ios-input w-full rounded-2xl px-3.5 py-2.5 font-mono text-sm"
                  />
                </div>
              </div>
              {schedulePreview && (
                <p className="px-1 text-[11px] text-[var(--ios-subtext)]">
                  {t("reminders.correspondingLunar", {
                    lunar: schedulePreview.lunarFull,
                  })}
                </p>
              )}
            </div>
          )}

          {/* Advance Reminder Section */}
          <div className="space-y-3 rounded-2xl bg-zinc-500/8 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-[#FF9500]" />
                <div>
                  <span className="block text-xs font-semibold">
                    {t("reminders.advanceTitle")}
                  </span>
                  <span className="block text-[11px] text-[var(--ios-subtext)]">
                    {t("reminders.advanceDesc")}
                  </span>
                </div>
              </div>
              <IosSwitch
                ariaLabel={t("reminders.advanceTitle")}
                checked={advanceEnabled}
                onChange={setAdvanceEnabled}
              />
            </div>

            {advanceEnabled && (
              <div className="space-y-2 border-t border-[var(--ios-border)] pt-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium">
                    {t("reminders.advancePrefix")}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={36500}
                    value={advanceValueInput}
                    onFocus={() => clearFieldError("advanceValue")}
                    onChange={(e) => setAdvanceValueInput(e.target.value)}
                    className={`ios-input w-24 rounded-xl px-3 py-2 text-center font-mono text-sm ${fieldErrorClass("advanceValue")}`}
                  />
                  <select
                    value={advanceUnit}
                    onChange={(e) =>
                      setAdvanceUnit(e.target.value as AdvanceUnit)
                    }
                    className="ios-input rounded-xl px-3 py-2 text-xs font-medium"
                  >
                    <option value="minutes">{t("reminders.unit.minutes")}</option>
                    <option value="hours">{t("reminders.unit.hours")}</option>
                    <option value="days">{t("reminders.unit.days")}</option>
                  </select>
                  <span className="text-xs font-medium">
                    {t("reminders.advanceSuffix")}
                  </span>
                </div>
                {schedulePreview?.advDate && (
                  <p className="text-[11px] text-[#C46B00] dark:text-[#FF9F0A]">
                    {t("reminders.advanceTriggerPreview")}
                    <span className="font-mono font-semibold">
                      {formatReminderDateTime(
                        schedulePreview.advDate.toISOString(),
                        locale
                      )}
                    </span>
                  </p>
                )}
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="rem-note"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              {t("reminders.noteLabel")}
            </label>
            <textarea
              id="rem-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("reminders.notePlaceholder")}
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
