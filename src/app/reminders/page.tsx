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
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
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
import {
  completeReminder,
  createReminder,
  deleteReminder,
  fetchReminders,
  updateReminder,
} from "@/lib/vault-service";

const REPEAT_OPTIONS: Array<{ value: RepeatType; label: string }> = [
  { value: "none", label: "不重复（单次）" },
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
  { value: "yearly", label: "每年（公历）" },
  { value: "yearly_lunar", label: "每年（农历）" },
  { value: "custom_days", label: "自定义天数" },
];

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
  const { showToast } = useToast();
  const { confirm } = useConfirm();

  const [reminders, setReminders] = useState<DecryptedReminder[]>([]);
  const [loading, setLoading] = useState(true);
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
  const [category, setCategory] = useState("日常");
  const [note, setNote] = useState("");
  const [dateStr, setDateStr] = useState("");
  const [timeStr, setTimeStr] = useState("09:00");
  const [repeatType, setRepeatType] = useState<RepeatType>("none");
  const [customRepeatDays, setCustomRepeatDays] = useState(3);
  const [lunarMonth, setLunarMonth] = useState(1);
  const [lunarDay, setLunarDay] = useState(1);
  const [lunarIsLeapMonth, setLunarIsLeapMonth] = useState(false);
  const [advanceEnabled, setAdvanceEnabled] = useState(false);
  const [advanceValue, setAdvanceValue] = useState(15);
  const [advanceUnit, setAdvanceUnit] = useState<AdvanceUnit>("minutes");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setNotifPermission(Notification.permission);
    }
  }, []);

  const loadReminders = useCallback(async () => {
    if (!dek) return;
    setLoading(true);
    try {
      const list = await fetchReminders(dek, user?.id);
      setReminders(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载提醒事项失败", "error");
    } finally {
      setLoading(false);
    }
  }, [dek, user?.id, showToast]);

  useEffect(() => {
    if (isUnlocked) loadReminders();
  }, [isUnlocked, loadReminders]);

  useEffect(() => {
    const onChanged = () => {
      if (isUnlocked && dek) void loadReminders();
    };
    window.addEventListener("xhome:reminders-changed", onChanged);
    return () => window.removeEventListener("xhome:reminders-changed", onChanged);
  }, [isUnlocked, dek, loadReminders]);

  const openCreate = useCallback(() => {
    const soon = new Date(Date.now() + 30 * 60_000);
    soon.setSeconds(0, 0);
    const lunarNow = getGregorianToLunarParts(
      soon.getFullYear(),
      soon.getMonth() + 1,
      soon.getDate()
    );

    setEditing(null);
    setTitle("");
    setCategory("日常");
    setNote("");
    setDateStr(toLocalDateStr(soon));
    setTimeStr(toLocalTimeStr(soon));
    setRepeatType("none");
    setCustomRepeatDays(3);
    setLunarMonth(lunarNow.lunarMonth);
    setLunarDay(lunarNow.lunarDay);
    setLunarIsLeapMonth(lunarNow.isLeapMonth);
    setAdvanceEnabled(false);
    setAdvanceValue(15);
    setAdvanceUnit("minutes");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setModalOpen(true);
  }, []);

  // Support `/reminders?new=1` quick launch from Home widget
  useEffect(() => {
    if (!isUnlocked || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") === "1") {
      openCreate();
      window.history.replaceState({}, "", "/reminders");
    }
  }, [isUnlocked, openCreate]);

  const openEdit = (r: DecryptedReminder) => {
    const dt = new Date(r.nextTriggerAt);
    const lunar = getGregorianToLunarParts(
      dt.getFullYear(),
      dt.getMonth() + 1,
      dt.getDate()
    );

    setEditing(r);
    setTitle(r.data.title);
    setCategory(r.data.category || "日常");
    setNote(r.data.note || "");
    setDateStr(toLocalDateStr(dt));
    setTimeStr(toLocalTimeStr(dt));
    setRepeatType(r.data.repeatType || "none");
    setCustomRepeatDays(r.data.customRepeatDays || 3);
    setLunarMonth(r.data.lunarMonth || lunar.lunarMonth);
    setLunarDay(r.data.lunarDay || lunar.lunarDay);
    setLunarIsLeapMonth(Boolean(r.data.lunarIsLeapMonth));
    setAdvanceEnabled(Boolean(r.data.advanceEnabled));
    setAdvanceValue(r.data.advanceValue || 15);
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
    const advDate = computeAdvanceTriggerAt(triggerDate, {
      advanceEnabled,
      advanceValue,
      advanceUnit,
    });

    return {
      triggerDate,
      lunarFull: lunarInfo.fullLabel,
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
    advanceValue,
    advanceUnit,
  ]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;
    if (!title.trim()) {
      showToast("请填写提醒事项标题", "error");
      return;
    }
    if (!schedulePreview) {
      showToast("请选择有效的提醒日期与时间", "error");
      return;
    }

    if (
      repeatType === "custom_days" &&
      (!Number.isInteger(customRepeatDays) ||
        customRepeatDays < 1 ||
        customRepeatDays > 3650)
    ) {
      showToast("自定义重复天数须为 1–3650 的整数", "error");
      return;
    }

    if (
      advanceEnabled &&
      (!Number.isInteger(advanceValue) || advanceValue < 1 || advanceValue > 36500)
    ) {
      showToast("请输入有效的提前提醒数值（正整数）", "error");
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

    const [hh, mm] = (timeStr || "09:00").split(":").map(Number);
    const hour = Number.isFinite(hh) ? Math.max(0, Math.min(23, hh)) : 9;
    const minute = Number.isFinite(mm) ? Math.max(0, Math.min(59, mm)) : 0;
    const tz = new Date().getTimezoneOffset();
    const triggerDate = schedulePreview.triggerDate;

    const payload: ReminderPayload = {
      title: title.trim(),
      note: note.trim(),
      category: category.trim() || "日常",
      repeatType,
      customRepeatDays:
        repeatType === "custom_days" ? customRepeatDays : undefined,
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
      advanceValue: advanceEnabled ? advanceValue : undefined,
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
        showToast("提醒事项已加密更新", "success");
      } else {
        const created = await createReminder(dek, payload, {
          nextTriggerAt: triggerDate,
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setReminders((prev) => [created, ...prev]);
        showToast("提醒事项已加密创建", "success");
      }
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败", "error");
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
          ? `已完成本轮，已自动安排下次提醒：${formatReminderDateTime(res.item.nextTriggerAt)}`
          : `已完成并关闭「${r.data.title}」`,
        "success"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setCompletingId(null);
    }
  };

  const handleReopen = async (r: DecryptedReminder) => {
    if (!dek) return;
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
      showToast("已重新开启该提醒事项", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleTogglePin = async (r: DecryptedReminder) => {
    if (!dek) return;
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
      showToast(updated.isPinned ? "已置顶到首页常用区" : "已取消置顶", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleDelete = async (r: DecryptedReminder) => {
    const ok = await confirm({
      title: "删除提醒事项",
      itemName: r.data.title,
      description: "删除后将不再触发弹窗、响铃及 PushDeer 推送提醒，且无法恢复。",
      confirmText: "删除",
    });
    if (!ok) return;
    try {
      await deleteReminder(r.id);
      setReminders((prev) => prev.filter((x) => x.id !== r.id));
      showToast("已删除提醒事项", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const handleRequestBrowserNotification = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      showToast("当前浏览器不支持桌面系统通知", "info");
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifPermission(perm);
    if (perm === "granted") {
      showToast("已开启浏览器桌面通知权限", "success");
    } else {
      showToast("未授予桌面通知权限，仍会在页面内弹窗、响铃并推送 PushDeer", "info");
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
              提醒事项
            </h1>
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {notifPermission === "default" && (
                <button
                  type="button"
                  onClick={() => void handleRequestBrowserNotification()}
                  title="允许桌面通知"
                  className="hidden items-center gap-1.5 whitespace-nowrap rounded-full bg-zinc-500/12 px-3 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20 sm:inline-flex"
                >
                  <Bell className="h-3.5 w-3.5 text-[var(--ios-tint)]" />
                  允许桌面通知
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const ok = await playReminderChime("due");
                  showToast(
                    ok
                      ? "已播放提醒响铃（浏览器音频已就绪）"
                      : "当前浏览器不支持响铃播放",
                    ok ? "info" : "error"
                  );
                }}
                title="试听响铃"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-zinc-500/12 px-3 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                <Volume2 className="h-3.5 w-3.5 text-[#FF9500]" />
                <span className="hidden sm:inline">试听响铃</span>
              </button>
              <button
                type="button"
                onClick={openCreate}
                className="ios-btn-primary inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3.5 py-2 text-xs font-semibold sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
                新建提醒
              </button>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            到点与提前提醒自动弹窗 + 响铃 + PushDeer 推送 · 支持公历与农历重复 · 进行中{" "}
            {activeCount} 项
          </p>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label="搜索提醒事项"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索提醒标题、分类或备注..."
              className="ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "active", label: `进行中 (${activeCount})` },
                { key: "today", label: "今日与逾期" },
                { key: "completed", label: `已完成 (${completedCount})` },
                { key: "all", label: `全部 (${reminders.length})` },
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
                ? "还没有创建任何提醒事项"
                : "当前筛选条件下没有提醒事项"}
            </p>
            <p className="mt-1 max-w-md text-xs text-[var(--ios-subtext)]">
              支持单次、每天/每周/每月/每年（含农历）/自定义天数重复，以及自定义分钟/小时/天提前提醒
            </p>
            {reminders.length === 0 && (
              <button
                type="button"
                onClick={openCreate}
                className="ios-btn-primary mt-4 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" />
                立即创建第一条提醒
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
              const advLabel = formatAdvanceLabel(r.data);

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
                            <span className="rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-semibold text-[#34C759]">
                              已完成
                            </span>
                          ) : isOverdue ? (
                            <span className="rounded-full bg-[#FF3B30]/14 px-2 py-0.5 text-[10px] font-semibold text-[#FF3B30]">
                              已到点 / 逾期
                            </span>
                          ) : isToday ? (
                            <span className="rounded-full bg-[#FF9500]/14 px-2 py-0.5 text-[10px] font-semibold text-[#FF9500]">
                              今日待办
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-2 space-y-1 text-xs">
                          <div className="flex flex-wrap items-center gap-2 text-[var(--ios-text)]">
                            <span className="inline-flex items-center gap-1 font-mono font-semibold">
                              <Calendar className="h-3.5 w-3.5 text-[#FF3B30]" />
                              {formatReminderDateTime(r.nextTriggerAt)}
                            </span>
                            <span className="text-[11px] text-[var(--ios-subtext)]">
                              农历 {lunar.fullLabel}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ios-tint)]/12 px-2.5 py-0.5 text-[11px] font-medium text-[var(--ios-tint)]">
                              <Repeat className="h-3 w-3" />
                              {formatRepeatLabel(r.data)}
                            </span>
                            {advLabel && r.advanceTriggerAt && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[#FF9500]/12 px-2.5 py-0.5 text-[11px] font-medium text-[#C46B00] dark:text-[#FF9F0A]">
                                <Clock className="h-3 w-3" />
                                {advLabel}（
                                {formatReminderDateTime(r.advanceTriggerAt)}）
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleTogglePin(r)}
                        title={r.isPinned ? "取消常用置顶" : "置顶到首页常用区"}
                        className={`shrink-0 rounded-full p-1.5 transition ${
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
                            ? "处理中..."
                            : r.data.repeatType === "none"
                              ? "完成并关闭"
                              : "完成进入下轮"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleReopen(r)}
                          className="inline-flex items-center gap-1 rounded-xl bg-zinc-500/12 px-3 py-1.5 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          重新开启
                        </button>
                      )}
                      <TtlBadge expiresAt={r.expiresAt} />
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(r)}
                        title="编辑提醒"
                        className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(r)}
                        title="删除提醒"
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
        onClose={() => setModalOpen(false)}
        title={editing ? "编辑提醒事项" : "新建提醒事项"}
        subtitle="支持到点与提前提醒（弹窗 + 响铃 + PushDeer 推送），支持公历与农历周期重复"
      >
        <form onSubmit={handleSave} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="rem-title"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                提醒事项标题 *
              </label>
              <input
                id="rem-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：交房租 / 妈妈生日 / 续费域名"
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="rem-category"
                className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
              >
                分类
              </label>
              <input
                id="rem-category"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="日常 / 工作 / 生日 / 账单"
                className="ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          {/* Repeat Cycle Selector */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]">
              重复提醒周期
            </label>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {REPEAT_OPTIONS.map((opt) => (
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
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Custom Days Input */}
          {repeatType === "custom_days" && (
            <div className="flex items-center gap-2 rounded-2xl bg-zinc-500/8 px-3.5 py-2.5 text-xs">
              <span className="font-medium">每隔</span>
              <input
                type="number"
                min={1}
                max={3650}
                value={customRepeatDays}
                onChange={(e) =>
                  setCustomRepeatDays(Math.max(1, Number(e.target.value) || 1))
                }
                className="ios-input w-20 rounded-xl px-2.5 py-1.5 text-center font-mono text-sm"
              />
              <span className="font-medium">天重复一次</span>
            </div>
          )}

          {/* Date & Time Picker (Gregorian or Lunar Yearly) */}
          {repeatType === "yearly_lunar" ? (
            <div className="space-y-3 rounded-2xl border border-[#FF3B30]/25 bg-[#FF3B30]/5 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#FF3B30]">
                  农历日期设置（每年农历重复）
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium">
                  <input
                    type="checkbox"
                    checked={lunarIsLeapMonth}
                    onChange={(e) => setLunarIsLeapMonth(e.target.checked)}
                    className="rounded"
                  />
                  优先闰月
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    农历月份
                  </label>
                  <select
                    value={lunarMonth}
                    onChange={(e) => setLunarMonth(Number(e.target.value))}
                    className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                  >
                    {LUNAR_MONTH_NAMES.map((name, idx) => (
                      <option key={name} value={idx + 1}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    农历日期
                  </label>
                  <select
                    value={lunarDay}
                    onChange={(e) => setLunarDay(Number(e.target.value))}
                    className="ios-input w-full rounded-xl px-2.5 py-2 text-xs"
                  >
                    {LUNAR_DAY_NAMES.map((name, idx) => (
                      <option key={name} value={idx + 1}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--ios-subtext)]">
                    提醒时间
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
                  下一次公历触发时间：
                  <span className="font-mono font-semibold text-[var(--ios-text)]">
                    {formatReminderDateTime(
                      schedulePreview.triggerDate.toISOString()
                    )}
                  </span>
                  （农历 {schedulePreview.lunarFull}）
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
                    提醒日期 *
                  </label>
                  <input
                    id="rem-date"
                    type="date"
                    value={dateStr}
                    onChange={(e) => setDateStr(e.target.value)}
                    className="ios-input w-full rounded-2xl px-3.5 py-2.5 font-mono text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor="rem-time"
                    className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
                  >
                    提醒时间 *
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
                  对应农历：{schedulePreview.lunarFull}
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
                    开启提前提醒
                  </span>
                  <span className="block text-[11px] text-[var(--ios-subtext)]">
                    到达提前时间时同样弹窗 + 响铃 + 推送 PushDeer
                  </span>
                </div>
              </div>
              <IosSwitch
                ariaLabel="开启提前提醒"
                checked={advanceEnabled}
                onChange={setAdvanceEnabled}
              />
            </div>

            {advanceEnabled && (
              <div className="space-y-2 border-t border-[var(--ios-border)] pt-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium">提前</span>
                  <input
                    type="number"
                    min={1}
                    max={36500}
                    value={advanceValue}
                    onChange={(e) =>
                      setAdvanceValue(Math.max(1, Number(e.target.value) || 1))
                    }
                    className="ios-input w-24 rounded-xl px-3 py-2 text-center font-mono text-sm"
                  />
                  <select
                    value={advanceUnit}
                    onChange={(e) =>
                      setAdvanceUnit(e.target.value as AdvanceUnit)
                    }
                    className="ios-input rounded-xl px-3 py-2 text-xs font-medium"
                  >
                    <option value="minutes">分钟</option>
                    <option value="hours">小时</option>
                    <option value="days">天</option>
                  </select>
                  <span className="text-xs font-medium">提醒</span>
                </div>
                {schedulePreview?.advDate && (
                  <p className="text-[11px] text-[#C46B00] dark:text-[#FF9F0A]">
                    提前提醒触发时间：
                    <span className="font-mono font-semibold">
                      {formatReminderDateTime(
                        schedulePreview.advDate.toISOString()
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
              备注（可选）
            </label>
            <textarea
              id="rem-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="可选：补充说明、地点或准备清单"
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
