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
        LUNAR_MONTH_NAMES[
          Math.max(0, Math.min(11, (config.lunarMonth || 1) - 1))
        ];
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

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * 格式化距离提醒事项开始还剩多久：
 * - 超过（满）1 天：x天（en: xd）
 * - 不足 1 天且满 1 小时：x小时y分钟（en: xh ym）
 * - 不足 1 小时且满 1 分钟：x分钟（en: xm）
 * - 不足 1 分钟：<1分钟（en: <1m）
 * - 已到期或无效时间：返回 null
 */
export function formatReminderCountdown(
  targetIso: string,
  nowMs: number = Date.now(),
  locale: "zh" | "en" = "zh"
): string | null {
  const targetMs = new Date(targetIso).getTime();
  if (Number.isNaN(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return null;

  const isEn = locale === "en";
  if (diffMs >= DAY_MS) {
    const days = Math.floor(diffMs / DAY_MS);
    return isEn ? `${days}d` : `${days}天`;
  }
  if (diffMs >= HOUR_MS) {
    const hours = Math.floor(diffMs / HOUR_MS);
    const minutes = Math.floor((diffMs % HOUR_MS) / MINUTE_MS);
    return isEn ? `${hours}h ${minutes}m` : `${hours}小时${minutes}分钟`;
  }
  if (diffMs >= MINUTE_MS) {
    const minutes = Math.floor(diffMs / MINUTE_MS);
    return isEn ? `${minutes}m` : `${minutes}分钟`;
  }
  return isEn ? "<1m" : "<1分钟";
}
