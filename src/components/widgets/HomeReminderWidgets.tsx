"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Bell,
  Calendar as CalendarIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plus,
  Repeat,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { ReminderCountdownBadge } from "@/components/ui/ReminderCountdownBadge";
import { toIntlLocale, type Locale } from "@/lib/i18n";
import {
  daysInGregorianMonth,
  expandReminderDaysInMonth,
  formatAdvanceLabel,
  formatReminderDateTime,
  formatRepeatLabel,
  getGregorianToLunarParts,
  isSameLocalDate,
} from "@/lib/reminder-schedule";
import type { DecryptedReminder } from "@/lib/types";

const WEEKDAYS_ZH = ["一", "二", "三", "四", "五", "六", "日"];
const WEEKDAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const EN_MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function formatTimeOnly(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(toIntlLocale(locale), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function HomeCalendarWidget({
  reminders,
  completingId,
  onComplete,
}: {
  reminders: DecryptedReminder[];
  completingId: string | null;
  onComplete: (reminder: DecryptedReminder) => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const today = useMemo(() => new Date(), []);
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth() + 1); // 1..12
  const [selectedDay, setSelectedDay] = useState<number>(today.getDate());

  const viewerTz = useMemo(() => new Date().getTimezoneOffset(), []);

  const activeReminders = useMemo(
    () => reminders.filter((r) => !r.isCompleted),
    [reminders]
  );

  // Map day (1..31) -> list of reminders occurring on that day in (viewYear, viewMonth)
  const dayReminderMap = useMemo(() => {
    const map = new Map<number, DecryptedReminder[]>();
    for (const r of activeReminders) {
      const days = expandReminderDaysInMonth(
        r.nextTriggerAt,
        r.data,
        viewYear,
        viewMonth,
        viewerTz
      );
      for (const d of days) {
        const list = map.get(d);
        if (list) list.push(r);
        else map.set(d, [r]);
      }
    }
    return map;
  }, [activeReminders, viewYear, viewMonth, viewerTz]);

  const totalDays = daysInGregorianMonth(viewYear, viewMonth);
  const firstWeekdayMon0 = useMemo(() => {
    const raw = new Date(viewYear, viewMonth - 1, 1).getDay(); // 0=Sun..6=Sat
    return (raw + 6) % 7; // 0=Mon..6=Sun
  }, [viewYear, viewMonth]);

  const calendarCells = useMemo(() => {
    const cells: Array<{
      day: number | null;
      lunarShort?: string;
      isMonthStart?: boolean;
    }> = [];
    for (let i = 0; i < firstWeekdayMon0; i++) {
      cells.push({ day: null });
    }
    for (let d = 1; d <= totalDays; d++) {
      const lunar = getGregorianToLunarParts(viewYear, viewMonth, d);
      cells.push({
        day: d,
        lunarShort:
          locale === "en"
            ? `${lunar.lunarMonth}/${lunar.lunarDay}`
            : lunar.shortCalendarLabel,
        isMonthStart: lunar.isMonthStart,
      });
    }
    return cells;
  }, [firstWeekdayMon0, totalDays, viewYear, viewMonth, locale]);

  const goPrevMonth = () => {
    if (viewMonth === 1) {
      setViewYear((y) => y - 1);
      setViewMonth(12);
    } else {
      setViewMonth((m) => m - 1);
    }
    setSelectedDay(1);
  };

  const goNextMonth = () => {
    if (viewMonth === 12) {
      setViewYear((y) => y + 1);
      setViewMonth(1);
    } else {
      setViewMonth((m) => m + 1);
    }
    setSelectedDay(1);
  };

  const goToday = () => {
    const now = new Date();
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth() + 1);
    setSelectedDay(now.getDate());
  };

  const clampedSelectedDay = Math.min(selectedDay, totalDays);
  const selectedDayItems = dayReminderMap.get(clampedSelectedDay) || [];
  const selectedLunar = useMemo(
    () => getGregorianToLunarParts(viewYear, viewMonth, clampedSelectedDay),
    [viewYear, viewMonth, clampedSelectedDay]
  );

  const selectedLunarText =
    locale === "en"
      ? `${selectedLunar.isLeapMonth ? "Leap " : ""}M${selectedLunar.lunarMonth} D${selectedLunar.lunarDay}`
      : selectedLunar.fullLabel;

  const isViewingTodayMonth =
    viewYear === today.getFullYear() && viewMonth === today.getMonth() + 1;

  const weekdays = locale === "en" ? WEEKDAYS_EN : WEEKDAYS_ZH;

  return (
    <div className="ios-card flex flex-col justify-between rounded-[24px] p-4 sm:p-5">
      <div>
        {/* Calendar Header */}
        <div className="mb-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF3B30] to-[#FF2D55] text-white shadow-sm">
              <CalendarIcon className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[16px] font-bold tracking-tight">
                {t("homeWidgets.calendarTitle", {
                  year: viewYear,
                  month:
                    locale === "en" ? EN_MONTH_NAMES[viewMonth - 1] : viewMonth,
                })}
              </h2>
              <p className="text-[11px] text-[var(--ios-subtext)]">
                {t("homeWidgets.calendarSubtitle", {
                  lunar: selectedLunarText,
                  days: dayReminderMap.size,
                })}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={goPrevMonth}
              aria-label={t("homeWidgets.prevMonth")}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-500/10 text-[var(--ios-text)] transition hover:bg-zinc-500/20"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={goToday}
              className="rounded-full bg-zinc-500/10 px-2.5 py-1 text-[11px] font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
            >
              {t("homeWidgets.today")}
            </button>
            <button
              type="button"
              onClick={goNextMonth}
              aria-label={t("homeWidgets.nextMonth")}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-500/10 text-[var(--ios-text)] transition hover:bg-zinc-500/20"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Weekday Headers */}
        <div className="mb-1.5 grid grid-cols-7 text-center text-[11px] font-semibold text-[var(--ios-subtext)]">
          {weekdays.map((w) => (
            <div key={w} className="py-1">
              {w}
            </div>
          ))}
        </div>

        {/* Month Grid */}
        <div className="grid grid-cols-7 gap-1">
          {calendarCells.map((cell, idx) => {
            if (cell.day === null) {
              return <div key={`empty-${idx}`} className="h-12" />;
            }
            const day = cell.day;
            const items = dayReminderMap.get(day) || [];
            const isToday = isViewingTodayMonth && day === today.getDate();
            const isSelected = day === clampedSelectedDay;
            const hasItems = items.length > 0;

            return (
              <button
                key={`day-${day}`}
                type="button"
                onClick={() => setSelectedDay(day)}
                className={`relative flex h-12 flex-col items-center justify-center rounded-2xl transition active:scale-95 ${
                  isSelected
                    ? "bg-[var(--ios-tint)] text-white shadow-sm shadow-blue-500/25"
                    : isToday
                      ? "bg-[#FF3B30]/12 text-[#FF3B30] ring-1 ring-[#FF3B30]/35"
                      : "hover:bg-zinc-500/10"
                }`}
              >
                <span className="text-[13px] font-semibold leading-none tabular-nums">
                  {day}
                </span>
                <span
                  className={`mt-0.5 max-w-full truncate px-0.5 text-[9px] leading-none ${
                    isSelected
                      ? "text-white/85"
                      : cell.isMonthStart
                        ? "font-semibold text-[#FF3B30]"
                        : "text-[var(--ios-subtext)]"
                  }`}
                >
                  {cell.lunarShort}
                </span>
                {hasItems && (
                  <span
                    className={`mt-0.5 h-1.5 w-1.5 rounded-full ${
                      isSelected
                        ? "bg-white"
                        : isToday
                          ? "bg-[#FF3B30]"
                          : "bg-[var(--ios-tint)]"
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Day Preview List */}
      <div className="mt-4 border-t border-[var(--ios-border)] pt-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold text-[var(--ios-subtext)]">
            {t("homeWidgets.selectedDaySummary", {
              month: viewMonth,
              day: clampedSelectedDay,
              lunar: selectedLunarText,
              count: selectedDayItems.length,
            })}
          </span>
          <Link
            href="/reminders"
            className="text-[11px] font-semibold text-[var(--ios-tint)] hover:underline"
          >
            {t("homeWidgets.manageAll")}
          </Link>
        </div>

        {selectedDayItems.length === 0 ? (
          <p className="rounded-xl bg-zinc-500/6 py-3 text-center text-xs text-[var(--ios-subtext)]">
            {t("homeWidgets.noRemindersOnDay")}
          </p>
        ) : (
          <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
            {selectedDayItems.map((r) => {
              const isCurrentCycleDay = isSameLocalDate(
                new Date(r.nextTriggerAt),
                new Date(viewYear, viewMonth - 1, clampedSelectedDay)
              );
              return (
                <div
                  key={`cal-${r.id}`}
                  className="flex items-center justify-between gap-2 rounded-xl bg-zinc-500/8 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{r.data.title}</p>
                    <p className="text-[10px] text-[var(--ios-subtext)]">
                      {String(r.data.hour).padStart(2, "0")}:
                      {String(r.data.minute).padStart(2, "0")} ·{" "}
                      {formatRepeatLabel(r.data, locale)}
                    </p>
                  </div>
                  {isCurrentCycleDay ? (
                    <button
                      type="button"
                      disabled={completingId === r.id}
                      onClick={() => void onComplete(r)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#34C759]/15 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] transition hover:bg-[#34C759]/25 disabled:opacity-50 dark:text-[#30D158]"
                    >
                      <Check className="h-3 w-3" />
                      {completingId === r.id ? "..." : t("common.complete")}
                    </button>
                  ) : (
                    <span className="shrink-0 rounded-full bg-[var(--ios-tint)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ios-tint)]">
                      {t("homeWidgets.cyclePreview")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function HomeTodayRemindersWidget({
  reminders,
  loading,
  completingId,
  onComplete,
}: {
  reminders: DecryptedReminder[];
  loading: boolean;
  completingId: string | null;
  onComplete: (reminder: DecryptedReminder) => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const now = new Date();
  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999
  ).getTime();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0
  ).getTime();

  // Include all active reminders due today OR overdue (before today / past due)
  const todayList = useMemo(() => {
    return reminders
      .filter((r) => {
        if (r.isCompleted) return false;
        const tMs = new Date(r.nextTriggerAt).getTime();
        return !Number.isNaN(tMs) && tMs <= endOfToday;
      })
      .sort(
        (a, b) =>
          new Date(a.nextTriggerAt).getTime() -
          new Date(b.nextTriggerAt).getTime()
      );
  }, [reminders, endOfToday]);

  const upcomingCount = useMemo(
    () =>
      reminders.filter(
        (r) => !r.isCompleted && new Date(r.nextTriggerAt).getTime() > endOfToday
      ).length,
    [reminders, endOfToday]
  );

  return (
    <div className="ios-card flex flex-col justify-between rounded-[24px] p-4 sm:p-5">
      <div>
        <div className="mb-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF9F0A] to-[#FF3B30] text-white shadow-sm">
              <Bell className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[16px] font-bold tracking-tight">
                {t("homeWidgets.todayTitle")}
              </h2>
              <p className="text-[11px] text-[var(--ios-subtext)]">
                {t("homeWidgets.todaySubtitle", {
                  today: todayList.length,
                  upcoming: upcomingCount,
                })}
              </p>
            </div>
          </div>

          <Link
            href="/reminders?new=1"
            className="inline-flex items-center gap-1 rounded-full bg-[var(--ios-tint)]/12 px-3 py-1.5 text-xs font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/20"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("homeWidgets.newReminder")}
          </Link>
        </div>

        {loading ? (
          <div className="space-y-2.5">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-16 animate-pulse rounded-2xl bg-zinc-500/10"
              />
            ))}
          </div>
        ) : todayList.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl bg-zinc-500/6 px-4 py-10 text-center">
            <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-2xl bg-[#34C759]/14 text-[#34C759]">
              <Check className="h-5 w-5" />
            </div>
            <p className="text-sm font-semibold">
              {t("homeWidgets.allClearTitle")}
            </p>
            <p className="mt-1 text-xs text-[var(--ios-subtext)]">
              {t("homeWidgets.allClearDesc")}
            </p>
          </div>
        ) : (
          <div className="max-h-[340px] space-y-2.5 overflow-y-auto pr-0.5">
            {todayList.map((r) => {
              const dueMs = new Date(r.nextTriggerAt).getTime();
              const isOverdue = dueMs < now.getTime();
              const isBeforeToday = dueMs < startOfToday;
              const advLabel = formatAdvanceLabel(r.data, locale);

              return (
                <div
                  key={r.id}
                  className={`flex items-start justify-between gap-3 rounded-2xl border p-3 transition ${
                    isOverdue
                      ? "border-[#FF3B30]/30 bg-[#FF3B30]/6"
                      : "border-[var(--ios-border)] bg-zinc-500/6"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="truncate text-sm font-bold">
                        {r.data.title}
                      </h3>
                      {isOverdue && (
                        <span className="shrink-0 rounded-full bg-[#FF3B30]/15 px-2 py-0.5 text-[10px] font-semibold text-[#FF3B30]">
                          {isBeforeToday
                            ? t("homeWidgets.overdue")
                            : t("homeWidgets.dueNow")}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ios-subtext)]">
                      <span className="inline-flex items-center gap-1 font-mono font-medium">
                        <Clock className="h-3 w-3" />
                        {isBeforeToday
                          ? formatReminderDateTime(r.nextTriggerAt, locale)
                          : t("homeWidgets.todayTime", {
                              time: formatTimeOnly(r.nextTriggerAt, locale),
                            })}
                      </span>
                      <ReminderCountdownBadge
                        targetIso={r.nextTriggerAt}
                        isCompleted={r.isCompleted}
                        compact
                      />
                      {r.data.repeatType !== "none" && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--ios-tint)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--ios-tint)]">
                          <Repeat className="h-2.5 w-2.5" />
                          {formatRepeatLabel(r.data, locale)}
                        </span>
                      )}
                      {advLabel && (
                        <span className="rounded-full bg-[#FF9500]/12 px-2 py-0.5 text-[10px] font-medium text-[#C46B00] dark:text-[#FF9F0A]">
                          {advLabel}
                        </span>
                      )}
                    </div>

                    {r.data.note && (
                      <p className="mt-1 line-clamp-1 text-[11px] text-[var(--ios-subtext)]">
                        {r.data.note}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={completingId === r.id}
                    onClick={() => void onComplete(r)}
                    title={
                      r.data.repeatType === "none"
                        ? t("homeWidgets.completeSingleTitle")
                        : t("homeWidgets.completeRepeatTitle")
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#34C759] px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:opacity-90 active:scale-95 disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {completingId === r.id ? "..." : t("common.complete")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="mt-3.5 flex items-center justify-between border-t border-[var(--ios-border)] pt-2.5 text-xs">
        <span className="text-[11px] text-[var(--ios-subtext)]">
          {t("homeWidgets.todayFooterHint")}
        </span>
        <Link
          href="/reminders"
          className="font-semibold text-[var(--ios-tint)] hover:underline"
        >
          {t("homeWidgets.allReminders")}
        </Link>
      </div>
    </div>
  );
}
