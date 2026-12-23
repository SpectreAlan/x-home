"use client";

import React, { useEffect, useState } from "react";
import { Check, Copy, ShieldCheck } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { copyTextToClipboard } from "@/lib/clipboard";
import {
  generateTotpCode,
  type GeneratedTotp,
  type TotpConfig,
} from "@/lib/crypto/totp";

// Single shared 1s clock subscription so dozens of live TOTP cards share one timer
const tickListeners = new Set<() => void>();
let sharedInterval: number | null = null;

function subscribeClock(listener: () => void): () => void {
  tickListeners.add(listener);
  if (sharedInterval === null && typeof window !== "undefined") {
    sharedInterval = window.setInterval(() => {
      tickListeners.forEach((fn) => fn());
    }, 1000);
  }
  return () => {
    tickListeners.delete(listener);
    if (tickListeners.size === 0 && sharedInterval !== null) {
      window.clearInterval(sharedInterval);
      sharedInterval = null;
    }
  };
}

export function useLiveTotp(config: TotpConfig | null | undefined): {
  totp: GeneratedTotp | null;
  error: boolean;
} {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [computed, setComputed] = useState<{
    code: string;
    formattedCode: string;
    counter: number;
    key: string;
  } | null>(null);
  const [error, setError] = useState(false);

  const secret = config?.secret || "";
  const algorithm = config?.algorithm || "SHA1";
  const digits = config?.digits || 6;
  const period = Math.max(5, config?.period || 30);

  useEffect(() => {
    if (!secret) return;
    setNowMs(Date.now());
    return subscribeClock(() => setNowMs(Date.now()));
  }, [secret]);

  const nowSec = Math.floor(nowMs / 1000);
  const counter = Math.floor(nowSec / period);
  const remainingSeconds = period - (nowSec % period);
  const progress = remainingSeconds / period;
  const configKey = `${secret}|${algorithm}|${digits}|${period}`;

  // Only invoke WebCrypto importKey + HMAC when the secret/params or 30s counter window changes (30x fewer crypto ops)
  useEffect(() => {
    if (!secret) {
      setComputed(null);
      setError(false);
      return;
    }
    let active = true;
    generateTotpCode({ secret, algorithm, digits, period }, counter * period * 1000)
      .then((res) => {
        if (active) {
          setComputed({
            code: res.code,
            formattedCode: res.formattedCode,
            counter,
            key: configKey,
          });
          setError(false);
        }
      })
      .catch(() => {
        if (active) {
          setComputed(null);
          setError(true);
        }
      });
    return () => {
      active = false;
    };
  }, [secret, algorithm, digits, period, counter, configKey]);

  const totp: GeneratedTotp | null =
    computed && computed.key === configKey
      ? {
          code: computed.code,
          formattedCode: computed.formattedCode,
          remainingSeconds,
          period,
          progress,
        }
      : null;

  return { totp, error };
}

function CountdownRing({
  progress,
  remaining,
  size = 28,
  title,
}: {
  progress: number;
  remaining: number;
  size?: number;
  title: string;
}) {
  const strokeWidth = size >= 32 ? 3 : 2.5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, progress));
  const dashOffset = circumference * (1 - clamped);
  const color =
    remaining <= 5 ? "#FF3B30" : remaining <= 10 ? "#FF9500" : "#00B8B0";

  return (
    <div
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      title={title}
    >
      <svg
        width={size}
        height={size}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-zinc-500/20"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{ transition: "stroke-dashoffset 0.35s linear, stroke 0.2s" }}
        />
      </svg>
      <span
        className="absolute text-[9px] font-bold tabular-nums"
        style={{ color }}
      >
        {remaining}
      </span>
    </div>
  );
}

export function TotpCodeDisplay({
  config,
  variant = "card",
  label,
}: {
  config: TotpConfig;
  variant?: "card" | "inline" | "pill";
  label?: string;
}) {
  const { showToast } = useToast();
  const { t } = useI18n();
  const { totp, error } = useLiveTotp(config);
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e?: React.MouseEvent<HTMLElement>) => {
    e?.stopPropagation();
    if (!totp?.code) return;
    const ok = await copyTextToClipboard(totp.code, e?.currentTarget);
    if (ok) {
      setCopied(true);
      showToast(
        label
          ? t("totpDisplay.copiedWithLabel", { label })
          : t("totpDisplay.copiedGeneric"),
        "success"
      );
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      showToast(t("common.copyFailed"), "error");
    }
  };

  if (error) {
    return (
      <span className="text-xs font-medium text-[#FF3B30]">
        {t("totpDisplay.invalidSecret")}
      </span>
    );
  }

  if (!totp) {
    return (
      <span className="font-mono text-xs text-[var(--ios-subtext)]">
        {t("totpDisplay.calculating")}
      </span>
    );
  }

  const urgent = totp.remainingSeconds <= 5;
  const ringTitle = t("totpDisplay.refreshTooltip", {
    seconds: totp.remainingSeconds,
  });

  if (variant === "pill") {
    return (
      <button
        type="button"
        onClick={handleCopy}
        title={t("totpDisplay.pillTooltip", { seconds: totp.remainingSeconds })}
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition active:scale-95 ${
          urgent
            ? "bg-[#FF3B30]/12 text-[#FF3B30] hover:bg-[#FF3B30]/20"
            : "bg-[#00B8B0]/14 text-[#008E88] hover:bg-[#00B8B0]/22 dark:text-[#30D5C8]"
        }`}
      >
        <ShieldCheck className="h-3 w-3 shrink-0" />
        <span className="font-mono tracking-wider tabular-nums">
          {totp.formattedCode}
        </span>
        <span className="text-[10px] opacity-75 tabular-nums">
          {totp.remainingSeconds}s
        </span>
        {copied ? (
          <Check className="h-3 w-3 shrink-0" />
        ) : (
          <Copy className="h-3 w-3 shrink-0 opacity-80" />
        )}
      </button>
    );
  }

  if (variant === "inline") {
    return (
      <div className="flex items-center justify-between gap-2 border-t border-[var(--ios-border)] pt-2">
        <button
          type="button"
          onClick={handleCopy}
          title={t("totpDisplay.clickToCopy")}
          className="flex min-w-0 items-center gap-2 text-left transition hover:opacity-85"
        >
          <CountdownRing
            progress={totp.progress}
            remaining={totp.remainingSeconds}
            size={24}
            title={ringTitle}
          />
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-[#008E88] dark:text-[#30D5C8]">
              2FA
            </span>
            <span
              className={`font-mono text-[15px] font-bold tracking-[0.14em] tabular-nums ${
                urgent ? "text-[#FF3B30]" : "text-[var(--ios-text)]"
              }`}
            >
              {totp.formattedCode}
            </span>
          </div>
        </button>
        <button
          type="button"
          onClick={handleCopy}
          title={t("totpDisplay.clickToCopy")}
          aria-label={
            label
              ? t("totpDisplay.copyAriaNamed", { label })
              : t("totpDisplay.copyAria")
          }
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#00B8B0] px-2.5 py-1 text-[11px] font-semibold text-white shadow-xs transition hover:opacity-90 active:scale-95"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3" />
              {t("common.copied")}
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              {t("common.copy")}
            </>
          )}
        </button>
      </div>
    );
  }

  return (
    <div className="mt-3.5 flex items-center justify-between gap-3 rounded-2xl bg-zinc-500/8 px-3.5 py-3">
      <button
        type="button"
        onClick={handleCopy}
        title={t("totpDisplay.clickToCopy")}
        className="flex min-w-0 items-center gap-3 text-left transition hover:opacity-85 active:scale-[0.99]"
      >
        <CountdownRing
          progress={totp.progress}
          remaining={totp.remainingSeconds}
          size={36}
          title={ringTitle}
        />
        <span
          className={`font-mono text-2xl font-bold tracking-[0.16em] tabular-nums sm:text-[28px] ${
            urgent ? "text-[#FF3B30]" : "text-[var(--ios-text)]"
          }`}
        >
          {totp.formattedCode}
        </span>
      </button>

      <button
        type="button"
        onClick={handleCopy}
        aria-label={
          label
            ? t("totpDisplay.copyAriaNamed", { label })
            : t("totpDisplay.copyAria")
        }
        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-br from-[#00C7BE] to-[#0A84FF] px-3 py-2 text-xs font-semibold text-white shadow-sm shadow-cyan-500/20 transition hover:opacity-95 active:scale-95"
      >
        {copied ? (
          <>
            <Check className="h-3.5 w-3.5" />
            {t("common.copied")}
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5" />
            {t("totpDisplay.oneClickCopy")}
          </>
        )}
      </button>
    </div>
  );
}
