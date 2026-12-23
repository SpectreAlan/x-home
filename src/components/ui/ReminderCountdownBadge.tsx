"use client";

import React, { useEffect, useState } from "react";
import { Hourglass } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { formatReminderCountdown } from "@/lib/reminder-format";

// Single shared 15s clock so all visible reminder countdown badges refresh smoothly without parent re-renders
const listeners = new Set<() => void>();
let sharedTimer: number | null = null;

function subscribeCountdownClock(fn: () => void): () => void {
  listeners.add(fn);
  if (sharedTimer === null && typeof window !== "undefined") {
    sharedTimer = window.setInterval(() => {
      listeners.forEach((cb) => cb());
    }, 15_000);
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && sharedTimer !== null) {
      window.clearInterval(sharedTimer);
      sharedTimer = null;
    }
  };
}

export function ReminderCountdownBadge({
  targetIso,
  isCompleted = false,
  compact = false,
}: {
  targetIso: string;
  isCompleted?: boolean;
  compact?: boolean;
}) {
  const { locale, t } = useI18n();
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (isCompleted) return;
    setNowMs(Date.now());
    return subscribeCountdownClock(() => setNowMs(Date.now()));
  }, [isCompleted]);

  if (isCompleted) return null;
  const countdown = formatReminderCountdown(targetIso, nowMs, locale);
  if (!countdown) return null;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full bg-[#5856D6]/12 font-semibold tabular-nums text-[#5856D6] dark:text-[#7D7AFF] ${
        compact ? "px-2 py-0.5 text-[10px]" : "px-2.5 py-0.5 text-[11px]"
      }`}
    >
      <Hourglass className={compact ? "h-2.5 w-2.5 shrink-0" : "h-3 w-3 shrink-0"} />
      {t("reminders.startsIn", { time: countdown })}
    </span>
  );
}
