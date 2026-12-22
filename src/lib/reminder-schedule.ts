import { Lunar, LunarMonth, LunarYear, Solar } from "lunar-javascript";

export type RepeatType =
  | "none"
  | "daily"
  | "weekly"
  | "monthly"
  | "yearly"
  | "yearly_lunar"
  | "custom_days";

export type AdvanceUnit = "minutes" | "hours" | "days";

export interface ReminderScheduleConfig {
  repeatType: RepeatType;
  customRepeatDays?: number;
  hour: number;
  minute: number;
  /** Matches Date.prototype.getTimezoneOffset() (e.g. -480 for UTC+8) */
  timezoneOffsetMinutes: number;
  anchorDay?: number;
  anchorMonth?: number;
  lunarMonth?: number; // 1..12
  lunarDay?: number; // 1..30
  lunarIsLeapMonth?: boolean;
  advanceEnabled: boolean;
  advanceValue?: number;
  advanceUnit?: AdvanceUnit;
}

export const LUNAR_MONTH_NAMES = [
  "正月",
  "二月",
  "三月",
  "四月",
  "五月",
  "六月",
  "七月",
  "八月",
  "九月",
  "十月",
  "冬月",
  "腊月",
];

export const LUNAR_DAY_NAMES = [
  "初一",
  "初二",
  "初三",
  "初四",
  "初五",
  "初六",
  "初七",
  "初八",
  "初九",
  "初十",
  "十一",
  "十二",
  "十三",
  "十四",
  "十五",
  "十六",
  "十七",
  "十八",
  "十九",
  "二十",
  "廿一",
  "廿二",
  "廿三",
  "廿四",
  "廿五",
  "廿六",
  "廿七",
  "廿八",
  "廿九",
  "三十",
];

export function daysInGregorianMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Converts wall-clock date/time in a fixed timezone offset (minutes matching getTimezoneOffset, e.g. -480 for UTC+8)
 * into a UTC Date instance.
 */
export function wallClockToUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezoneOffsetMinutes: number
): Date {
  const utcMs =
    Date.UTC(year, month - 1, day, hour, minute, 0, 0) +
    timezoneOffsetMinutes * 60_000;
  return new Date(utcMs);
}

/**
 * Extracts wall-clock date/time parts in the given timezone offset.
 */
export function utcDateToWallClock(
  date: Date,
  timezoneOffsetMinutes: number
): { year: number; month: number; day: number; hour: number; minute: number } {
  const shifted = new Date(date.getTime() - timezoneOffsetMinutes * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

export function getGregorianToLunarParts(
  year: number,
  month: number,
  day: number
): {
  lunarYear: number;
  lunarMonth: number;
  lunarDay: number;
  isLeapMonth: boolean;
  monthLabel: string;
  dayLabel: string;
  fullLabel: string;
  shortCalendarLabel: string;
  isMonthStart: boolean;
} {
  const lunar = Solar.fromYmd(year, month, day).getLunar();
  const rawMonth = lunar.getMonth();
  const isLeapMonth = rawMonth < 0;
  const lunarMonth = Math.abs(rawMonth);
  const lunarDay = lunar.getDay();
  const monthLabel = `${isLeapMonth ? "闰" : ""}${lunar.getMonthInChinese()}月`;
  const dayLabel = lunar.getDayInChinese();
  const jieQi = lunar.getJieQi();

  return {
    lunarYear: lunar.getYear(),
    lunarMonth,
    lunarDay,
    isLeapMonth,
    monthLabel,
    dayLabel,
    fullLabel: `${monthLabel}${dayLabel}`,
    shortCalendarLabel: jieQi || (lunarDay === 1 ? monthLabel : dayLabel),
    isMonthStart: lunarDay === 1 || Boolean(jieQi),
  };
}

/**
 * Resolves a Chinese lunar (year, month, day, isLeapMonth) to the corresponding Gregorian Y/M/D,
 * safely handling leap-month fallback and 29-day minor months (e.g. 腊月三十 -> 腊月廿九).
 */
export function resolveLunarDateToGregorian(
  lunarYear: number,
  lunarMonth: number,
  lunarDay: number,
  preferLeapMonth = false
): { year: number; month: number; day: number } {
  const safeMonth = Math.max(1, Math.min(12, Math.floor(lunarMonth)));
  const yearLeapMonth = LunarYear.fromYear(lunarYear).getLeapMonth();
  const signedMonth =
    preferLeapMonth && yearLeapMonth === safeMonth ? -safeMonth : safeMonth;

  const lm = LunarMonth.fromYm(lunarYear, signedMonth);
  const maxDays = lm ? lm.getDayCount() : 29;
  const clampedDay = Math.max(1, Math.min(maxDays, Math.floor(lunarDay)));
  const solar = Lunar.fromYmd(lunarYear, signedMonth, clampedDay).getSolar();

  return {
    year: solar.getYear(),
    month: solar.getMonth(),
    day: solar.getDay(),
  };
}

/**
 * Resolves the upcoming Gregorian trigger Date for a user-picked lunar month/day + HH:mm
 * starting from `referenceDate` (defaults to now).
 */
export function resolveUpcomingLunarTriggerAt(params: {
  lunarMonth: number;
  lunarDay: number;
  lunarIsLeapMonth?: boolean;
  hour: number;
  minute: number;
  timezoneOffsetMinutes: number;
  referenceDate?: Date;
}): Date {
  const ref = params.referenceDate ?? new Date();
  const refWall = utcDateToWallClock(ref, params.timezoneOffsetMinutes);
  const refLunar = Solar.fromYmd(
    refWall.year,
    refWall.month,
    refWall.day
  ).getLunar();
  const startLunarYear = refLunar.getYear();

  for (let offset = 0; offset <= 2; offset++) {
    const candidateYmd = resolveLunarDateToGregorian(
      startLunarYear + offset,
      params.lunarMonth,
      params.lunarDay,
      Boolean(params.lunarIsLeapMonth)
    );
    const candidateUtc = wallClockToUtcDate(
      candidateYmd.year,
      candidateYmd.month,
      candidateYmd.day,
      params.hour,
      params.minute,
      params.timezoneOffsetMinutes
    );
    if (candidateUtc.getTime() > ref.getTime()) {
      return candidateUtc;
    }
  }

  const fallback = resolveLunarDateToGregorian(
    startLunarYear + 1,
    params.lunarMonth,
    params.lunarDay,
    Boolean(params.lunarIsLeapMonth)
  );
  return wallClockToUtcDate(
    fallback.year,
    fallback.month,
    fallback.day,
    params.hour,
    params.minute,
    params.timezoneOffsetMinutes
  );
}

export function computeAdvanceOffsetMs(
  enabled: boolean,
  value?: number,
  unit?: AdvanceUnit
): number | null {
  if (!enabled) return null;
  if (!value || !Number.isFinite(value) || value <= 0) return null;
  const n = Math.floor(value);
  if (n <= 0) return null;
  switch (unit) {
    case "days":
      return n * 24 * 60 * 60_000;
    case "hours":
      return n * 60 * 60_000;
    case "minutes":
    default:
      return n * 60_000;
  }
}

export function computeAdvanceTriggerAt(
  nextTriggerAt: Date,
  config: Pick<
    ReminderScheduleConfig,
    "advanceEnabled" | "advanceValue" | "advanceUnit"
  >
): Date | null {
  const offsetMs = computeAdvanceOffsetMs(
    config.advanceEnabled,
    config.advanceValue,
    config.advanceUnit
  );
  if (offsetMs === null) return null;
  return new Date(nextTriggerAt.getTime() - offsetMs);
}

/**
 * Advances a reminder from `currentTriggerAt` to its next scheduled occurrence
 * based on `repeatType`. Returns `null` for non-repeating reminders.
 */
export function computeNextOccurrence(
  currentTriggerAt: Date,
  config: ReminderScheduleConfig
): Date | null {
  if (config.repeatType === "none") return null;

  const tz = config.timezoneOffsetMinutes;
  const wall = utcDateToWallClock(currentTriggerAt, tz);
  const hour = Number.isInteger(config.hour) ? config.hour : wall.hour;
  const minute = Number.isInteger(config.minute) ? config.minute : wall.minute;

  if (config.repeatType === "daily") {
    const nextUtc = new Date(
      Date.UTC(wall.year, wall.month - 1, wall.day + 1, hour, minute, 0, 0) +
        tz * 60_000
    );
    return nextUtc;
  }

  if (config.repeatType === "weekly") {
    const nextUtc = new Date(
      Date.UTC(wall.year, wall.month - 1, wall.day + 7, hour, minute, 0, 0) +
        tz * 60_000
    );
    return nextUtc;
  }

  if (config.repeatType === "custom_days") {
    const stepDays = Math.max(
      1,
      Math.min(3650, Math.floor(config.customRepeatDays || 1))
    );
    return new Date(
      Date.UTC(
        wall.year,
        wall.month - 1,
        wall.day + stepDays,
        hour,
        minute,
        0,
        0
      ) +
        tz * 60_000
    );
  }

  if (config.repeatType === "monthly") {
    const anchorDay = Math.max(1, Math.min(31, config.anchorDay || wall.day));
    let nextYear = wall.year;
    let nextMonth = wall.month + 1;
    if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }
    const clampedDay = Math.min(
      anchorDay,
      daysInGregorianMonth(nextYear, nextMonth)
    );
    return wallClockToUtcDate(nextYear, nextMonth, clampedDay, hour, minute, tz);
  }

  if (config.repeatType === "yearly") {
    const anchorMonth = Math.max(
      1,
      Math.min(12, config.anchorMonth || wall.month)
    );
    const anchorDay = Math.max(1, Math.min(31, config.anchorDay || wall.day));
    const nextYear = wall.year + 1;
    const clampedDay = Math.min(
      anchorDay,
      daysInGregorianMonth(nextYear, anchorMonth)
    );
    return wallClockToUtcDate(
      nextYear,
      anchorMonth,
      clampedDay,
      hour,
      minute,
      tz
    );
  }

  if (config.repeatType === "yearly_lunar") {
    const currentLunar = Solar.fromYmd(
      wall.year,
      wall.month,
      wall.day
    ).getLunar();
    const targetMonth = Math.max(
      1,
      Math.min(12, config.lunarMonth || Math.abs(currentLunar.getMonth()))
    );
    const targetDay = Math.max(
      1,
      Math.min(30, config.lunarDay || currentLunar.getDay())
    );
    const preferLeap = Boolean(config.lunarIsLeapMonth);

    // Try next lunar year (and +2 as safeguard) to guarantee strictly greater timestamp
    for (let addYear = 1; addYear <= 2; addYear++) {
      const nextSolar = resolveLunarDateToGregorian(
        currentLunar.getYear() + addYear,
        targetMonth,
        targetDay,
        preferLeap
      );
      const nextDate = wallClockToUtcDate(
        nextSolar.year,
        nextSolar.month,
        nextSolar.day,
        hour,
        minute,
        tz
      );
      if (nextDate.getTime() > currentTriggerAt.getTime()) {
        return nextDate;
      }
    }
  }

  return null;
}

/**
 * Expands all calendar day numbers (1..31) in Gregorian `(year, month)` on which
 * an uncompleted reminder occurs, so the Home monthly calendar accurately previews
 * recurring events when switching months.
 */
export function expandReminderDaysInMonth(
  nextTriggerAtIso: string,
  config: ReminderScheduleConfig,
  year: number,
  month: number,
  viewerTzOffsetMinutes: number
): number[] {
  const anchorDate = new Date(nextTriggerAtIso);
  if (Number.isNaN(anchorDate.getTime())) return [];

  const monthStartUtc = wallClockToUtcDate(
    year,
    month,
    1,
    0,
    0,
    viewerTzOffsetMinutes
  );
  const lastDay = daysInGregorianMonth(year, month);
  const monthEndUtc = new Date(
    wallClockToUtcDate(
      year,
      month,
      lastDay,
      23,
      59,
      viewerTzOffsetMinutes
    ).getTime() + 59_999
  );

  // Don't project recurring reminders backward before their active nextTriggerAt day
  const anchorWall = utcDateToWallClock(anchorDate, viewerTzOffsetMinutes);
  const anchorDayStartUtc = wallClockToUtcDate(
    anchorWall.year,
    anchorWall.month,
    anchorWall.day,
    0,
    0,
    viewerTzOffsetMinutes
  );
  if (monthEndUtc.getTime() < anchorDayStartUtc.getTime()) {
    return [];
  }

  const days = new Set<number>();

  if (config.repeatType === "none") {
    if (anchorWall.year === year && anchorWall.month === month) {
      days.add(anchorWall.day);
    }
    return Array.from(days);
  }

  if (config.repeatType === "daily") {
    const startDay =
      anchorWall.year === year && anchorWall.month === month
        ? anchorWall.day
        : 1;
    for (let d = startDay; d <= lastDay; d++) days.add(d);
    return Array.from(days);
  }

  if (config.repeatType === "weekly" || config.repeatType === "custom_days") {
    const stepDays =
      config.repeatType === "weekly"
        ? 7
        : Math.max(1, Math.min(3650, Math.floor(config.customRepeatDays || 1)));
    const dayMs = 86_400_000;
    const diffDays = Math.floor(
      (monthStartUtc.getTime() - anchorDayStartUtc.getTime()) / dayMs
    );
    const firstK = diffDays > 0 ? Math.floor(diffDays / stepDays) : 0;

    for (let k = Math.max(0, firstK - 1); k <= firstK + 40; k++) {
      const candidate = new Date(
        Date.UTC(
          anchorWall.year,
          anchorWall.month - 1,
          anchorWall.day + k * stepDays,
          config.hour,
          config.minute,
          0,
          0
        ) +
          config.timezoneOffsetMinutes * 60_000
      );
      if (candidate.getTime() > monthEndUtc.getTime()) break;
      if (candidate.getTime() >= monthStartUtc.getTime()) {
        const w = utcDateToWallClock(candidate, viewerTzOffsetMinutes);
        if (w.year === year && w.month === month) {
          days.add(w.day);
        }
      }
    }
    return Array.from(days).sort((a, b) => a - b);
  }

  if (config.repeatType === "monthly") {
    const anchorDay = Math.max(
      1,
      Math.min(31, config.anchorDay || anchorWall.day)
    );
    const clampedDay = Math.min(anchorDay, lastDay);
    const candidate = wallClockToUtcDate(
      year,
      month,
      clampedDay,
      config.hour,
      config.minute,
      config.timezoneOffsetMinutes
    );
    if (candidate.getTime() >= anchorDate.getTime() - 86_400_000) {
      const w = utcDateToWallClock(candidate, viewerTzOffsetMinutes);
      if (w.year === year && w.month === month) {
        days.add(w.day);
      }
    }
    return Array.from(days);
  }

  if (config.repeatType === "yearly") {
    const targetMonth = Math.max(
      1,
      Math.min(12, config.anchorMonth || anchorWall.month)
    );
    if (targetMonth !== month) return [];
    const anchorDay = Math.max(
      1,
      Math.min(31, config.anchorDay || anchorWall.day)
    );
    const clampedDay = Math.min(anchorDay, lastDay);
    const candidate = wallClockToUtcDate(
      year,
      month,
      clampedDay,
      config.hour,
      config.minute,
      config.timezoneOffsetMinutes
    );
    if (candidate.getTime() >= anchorDayStartUtc.getTime()) {
      days.add(clampedDay);
    }
    return Array.from(days);
  }

  if (config.repeatType === "yearly_lunar") {
    const anchorLunar = Solar.fromYmd(
      anchorWall.year,
      anchorWall.month,
      anchorWall.day
    ).getLunar();
    const targetMonth = Math.max(
      1,
      Math.min(12, config.lunarMonth || Math.abs(anchorLunar.getMonth()))
    );
    const targetDay = Math.max(
      1,
      Math.min(30, config.lunarDay || anchorLunar.getDay())
    );
    const preferLeap = Boolean(config.lunarIsLeapMonth);

    // Check lunar years around Gregorian `year` (year-1, year, year+1)
    for (const ly of [year - 1, year, year + 1]) {
      const solar = resolveLunarDateToGregorian(
        ly,
        targetMonth,
        targetDay,
        preferLeap
      );
      if (solar.year === year && solar.month === month) {
        const candidate = wallClockToUtcDate(
          solar.year,
          solar.month,
          solar.day,
          config.hour,
          config.minute,
          config.timezoneOffsetMinutes
        );
        if (candidate.getTime() >= anchorDayStartUtc.getTime()) {
          days.add(solar.day);
        }
      }
    }
    return Array.from(days).sort((a, b) => a - b);
  }

  return [];
}

export function formatRepeatLabel(
  config: ReminderScheduleConfig,
  locale: "zh" | "en" = "zh"
): string {
  const isEn = locale === "en";
  switch (config.repeatType) {
    case "daily":
      return isEn ? "Daily" : "每天重复";
    case "weekly":
      return isEn ? "Weekly" : "每周重复";
    case "monthly":
      return isEn
        ? `Monthly (Day ${config.anchorDay || 1})`
        : `每月 ${config.anchorDay || 1} 日`;
    case "yearly":
      return isEn
        ? `Yearly (${config.anchorMonth || 1}/${config.anchorDay || 1})`
        : `每年 ${config.anchorMonth || 1}月${config.anchorDay || 1}日`;
    case "yearly_lunar": {
      if (isEn) {
        return `Lunar Yearly (${config.lunarIsLeapMonth ? "Leap " : ""}M${config.lunarMonth || 1} D${config.lunarDay || 1})`;
      }
      const mName =
        LUNAR_MONTH_NAMES[Math.max(0, Math.min(11, (config.lunarMonth || 1) - 1))];
      const dName =
        LUNAR_DAY_NAMES[Math.max(0, Math.min(29, (config.lunarDay || 1) - 1))];
      return `每年农历 ${config.lunarIsLeapMonth ? "闰" : ""}${mName}${dName}`;
    }
    case "custom_days": {
      const days = Math.max(1, config.customRepeatDays || 1);
      return isEn ? `Every ${days}d` : `每 ${days} 天重复`;
    }
    default:
      return isEn ? "One-time" : "单次提醒";
  }
}

export function formatAdvanceLabel(
  config: Pick<
    ReminderScheduleConfig,
    "advanceEnabled" | "advanceValue" | "advanceUnit"
  >,
  locale: "zh" | "en" = "zh"
): string | null {
  if (!config.advanceEnabled || !config.advanceValue || config.advanceValue <= 0) {
    return null;
  }
  if (locale === "en") {
    const unitEn: Record<AdvanceUnit, string> = {
      minutes: "min",
      hours: "hr",
      days: "d",
    };
    return `${config.advanceValue}${unitEn[config.advanceUnit || "minutes"]} early`;
  }
  const unitMap: Record<AdvanceUnit, string> = {
    minutes: "分钟",
    hours: "小时",
    days: "天",
  };
  return `提前 ${config.advanceValue} ${unitMap[config.advanceUnit || "minutes"]}`;
}

export function formatReminderDateTime(
  iso: string,
  locale: "zh" | "en" = "zh"
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale === "en" ? "en-US" : "zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function isSameLocalDate(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}
