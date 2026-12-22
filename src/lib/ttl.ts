import type { Locale } from "./i18n/types";

export type TtlPreset =
  | "permanent"
  | "5m"
  | "30m"
  | "2h"
  | "24h"
  | "7d"
  | "30d"
  | "custom";

export const TTL_PRESET_OPTIONS: {
  value: TtlPreset;
  label: string;
  labelEn: string;
  ms: number | null;
}[] = [
  { value: "permanent", label: "永久", labelEn: "Permanent", ms: null },
  { value: "5m", label: "5 分钟", labelEn: "5 min", ms: 5 * 60 * 1000 },
  { value: "30m", label: "30 分钟", labelEn: "30 min", ms: 30 * 60 * 1000 },
  { value: "2h", label: "2 小时", labelEn: "2 hours", ms: 2 * 60 * 60 * 1000 },
  { value: "24h", label: "24 小时", labelEn: "24 hours", ms: 24 * 60 * 60 * 1000 },
  { value: "7d", label: "7 天", labelEn: "7 days", ms: 7 * 24 * 60 * 60 * 1000 },
  { value: "30d", label: "30 天", labelEn: "30 days", ms: 30 * 24 * 60 * 60 * 1000 },
  { value: "custom", label: "自定义", labelEn: "Custom", ms: null },
];

export function computeExpiresAt(
  preset: TtlPreset,
  customDateIso?: string | null
): string | null {
  if (preset === "permanent") return null;
  if (preset === "custom") {
    if (!customDateIso) return null;
    const dt = new Date(customDateIso);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toISOString();
  }
  const found = TTL_PRESET_OPTIONS.find((o) => o.value === preset);
  if (!found || !found.ms) return null;
  return new Date(Date.now() + found.ms).toISOString();
}

export function formatRemainingTtl(
  expiresAt: string | null | undefined,
  locale: Locale = "zh"
): {
  label: string;
  isExpiringSoon: boolean;
  isExpired: boolean;
} {
  const isEn = locale === "en";
  if (!expiresAt) {
    return {
      label: isEn ? "Permanent" : "永久",
      isExpiringSoon: false,
      isExpired: false,
    };
  }
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) {
    return {
      label: isEn ? "Expired" : "已过期",
      isExpiringSoon: true,
      isExpired: true,
    };
  }
  const mins = Math.floor(diffMs / 60_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(diffMs / 86_400_000);

  if (mins < 1) {
    const secs = Math.max(1, Math.ceil(diffMs / 1000));
    return {
      label: isEn ? `Expires in ${secs}s` : `${secs}秒后销毁`,
      isExpiringSoon: true,
      isExpired: false,
    };
  }
  if (mins < 60) {
    return {
      label: isEn ? `Expires in ${mins}m` : `${mins}分钟后销毁`,
      isExpiringSoon: true,
      isExpired: false,
    };
  }
  if (hours < 24) {
    return {
      label: isEn ? `Expires in ${hours}h` : `${hours}小时后销毁`,
      isExpiringSoon: hours <= 2,
      isExpired: false,
    };
  }
  return {
    label: isEn ? `Expires in ${days}d` : `${days}天后销毁`,
    isExpiringSoon: false,
    isExpired: false,
  };
}
