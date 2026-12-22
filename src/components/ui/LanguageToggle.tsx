"use client";

import React from "react";
import { Languages } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import type { Locale } from "@/lib/i18n";

/**
 * iOS 风格紧凑型中/英文切换胶囊按钮
 * - 未登录页（登录/注册）：仅更新本地状态并写入 localStorage；
 * - 登录后（传入 onSelect）：可触发数据库持久化同步。
 */
export function LanguageToggle({
  onSelect,
  disabled = false,
  className = "",
}: {
  onSelect?: (next: Locale) => void | Promise<void>;
  disabled?: boolean;
  className?: string;
}) {
  const { locale, setLocale, t } = useI18n();

  const handleSwitch = (next: Locale) => {
    if (next === locale || disabled) return;
    if (onSelect) {
      void onSelect(next);
    } else {
      setLocale(next);
    }
  };

  return (
    <div
      role="group"
      aria-label={t("common.switchLanguage")}
      className={`ios-glass inline-flex items-center gap-0.5 rounded-full p-1 shadow-sm ${className}`}
    >
      <span className="flex h-6 w-6 items-center justify-center text-[var(--ios-subtext)]">
        <Languages className="h-3.5 w-3.5" />
      </span>
      {(
        [
          { code: "zh", label: "中文" },
          { code: "en", label: "EN" },
        ] as const
      ).map((opt) => {
        const active = locale === opt.code;
        return (
          <button
            key={opt.code}
            type="button"
            disabled={disabled}
            onClick={() => handleSwitch(opt.code)}
            className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
              active
                ? "bg-[var(--ios-tint)] text-white shadow-xs"
                : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
