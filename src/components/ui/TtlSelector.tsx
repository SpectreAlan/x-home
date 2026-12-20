"use client";

import React from "react";
import { Clock } from "lucide-react";
import {
  TTL_PRESET_OPTIONS,
  formatRemainingTtl,
  type TtlPreset,
} from "@/lib/ttl";

interface TtlSelectorProps {
  preset: TtlPreset;
  customDate: string;
  onPresetChange: (preset: TtlPreset) => void;
  onCustomDateChange: (val: string) => void;
}

export function TtlSelector({
  preset,
  customDate,
  onPresetChange,
  onCustomDateChange,
}: TtlSelectorProps) {
  return (
    <div className="space-y-2.5">
      <label className="flex items-center gap-1.5 text-xs font-medium text-[var(--ios-subtext)]">
        <Clock className="h-3.5 w-3.5" />
        自动销毁时效（到期自动从数据库/仓库永久删除）
      </label>
      <div className="flex flex-wrap gap-1.5">
        {TTL_PRESET_OPTIONS.map((opt) => {
          const active = preset === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onPresetChange(opt.value)}
              className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? "bg-[var(--ios-tint)] text-white shadow-sm"
                  : "bg-zinc-500/12 text-[var(--ios-text)] hover:bg-zinc-500/20"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      {preset === "custom" && (
        <input
          type="datetime-local"
          value={customDate}
          onChange={(e) => onCustomDateChange(e.target.value)}
          className="ios-input w-full rounded-xl px-3.5 py-2 text-sm"
        />
      )}
    </div>
  );
}

export function TtlBadge({ expiresAt }: { expiresAt: string | null }) {
  if (!expiresAt) return null;
  const info = formatRemainingTtl(expiresAt);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
        info.isExpiringSoon
          ? "bg-[#FF3B30]/12 text-[#FF3B30]"
          : "bg-[#FF9500]/12 text-[#FF9500]"
      }`}
    >
      <Clock className="h-3 w-3" />
      {info.label}
    </span>
  );
}
