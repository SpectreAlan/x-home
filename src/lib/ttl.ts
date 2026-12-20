export type TtlPreset =
  | "permanent"
  | "5m"
  | "30m"
  | "2h"
  | "24h"
  | "7d"
  | "30d"
  | "custom";

export const TTL_PRESET_OPTIONS: { value: TtlPreset; label: string; ms: number | null }[] = [
  { value: "permanent", label: "永久", ms: null },
  { value: "5m", label: "5 分钟", ms: 5 * 60 * 1000 },
  { value: "30m", label: "30 分钟", ms: 30 * 60 * 1000 },
  { value: "2h", label: "2 小时", ms: 2 * 60 * 60 * 1000 },
  { value: "24h", label: "24 小时", ms: 24 * 60 * 60 * 1000 },
  { value: "7d", label: "7 天", ms: 7 * 24 * 60 * 60 * 1000 },
  { value: "30d", label: "30 天", ms: 30 * 24 * 60 * 60 * 1000 },
  { value: "custom", label: "自定义", ms: null },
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

export function formatRemainingTtl(expiresAt: string | null | undefined): {
  label: string;
  isExpiringSoon: boolean;
  isExpired: boolean;
} {
  if (!expiresAt) {
    return { label: "永久", isExpiringSoon: false, isExpired: false };
  }
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (diffMs <= 0) {
    return { label: "已过期", isExpiringSoon: true, isExpired: true };
  }
  const mins = Math.floor(diffMs / 60_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(diffMs / 86_400_000);

  if (mins < 1) {
    return {
      label: `${Math.max(1, Math.ceil(diffMs / 1000))}秒后销毁`,
      isExpiringSoon: true,
      isExpired: false,
    };
  }
  if (mins < 60) {
    return {
      label: `${mins}分钟后销毁`,
      isExpiringSoon: true,
      isExpired: false,
    };
  }
  if (hours < 24) {
    return {
      label: `${hours}小时后销毁`,
      isExpiringSoon: hours <= 2,
      isExpired: false,
    };
  }
  return {
    label: `${days}天后销毁`,
    isExpiringSoon: false,
    isExpired: false,
  };
}
