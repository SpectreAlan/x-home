"use client";

import React, { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { toIntlLocale } from "@/lib/i18n";

/**
 * 首页顶部实时日期与时间组件（独立 1s 状态，避免触发首页大树每秒重渲染）。
 */
export function HomeLiveClock({ compact = false }: { compact?: boolean }) {
  const { locale } = useI18n();
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  if (!now) {
    return compact ? (
      <div className="h-4 w-24 shrink-0 rounded bg-zinc-500/10" aria-hidden="true" />
    ) : (
      <div className="h-11 w-56 rounded-2xl bg-zinc-500/8" aria-hidden="true" />
    );
  }

  const intl = toIntlLocale(locale);
  const timeText = now.toLocaleTimeString(intl, {
    hour: "2-digit",
    minute: "2-digit",
    second: compact ? undefined : "2-digit",
    hour12: false,
  });

  if (compact) {
    const shortDate = now.toLocaleDateString(intl, {
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
    });
    return (
      <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-zinc-500/10 px-2.5 py-1 text-[11px] font-medium tabular-nums text-[var(--ios-subtext)]">
        <span>{shortDate}</span>
        <span className="font-mono font-semibold text-[var(--ios-text)]">
          {timeText}
        </span>
      </div>
    );
  }

  const fullDate = now.toLocaleDateString(intl, {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  });

  return (
    <div className="flex items-center gap-3 select-none">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--ios-tint)]/12 text-[var(--ios-tint)]">
        <CalendarDays className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2.5">
          <span className="font-mono text-2xl font-bold leading-none tracking-tight tabular-nums text-[var(--ios-text)]">
            {timeText}
          </span>
          <span className="truncate text-xs font-medium text-[var(--ios-subtext)]">
            {fullDate}
          </span>
        </div>
      </div>
    </div>
  );
}
