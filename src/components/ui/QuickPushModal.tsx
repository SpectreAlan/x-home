"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Check,
  Loader2,
  RadioTower,
  Send,
  Settings,
  Star,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { PushProviderIcon } from "@/components/ui/PushChannelFields";
import { securePost } from "@/lib/api-client";
import { PUSH_PROVIDER_META } from "@/lib/push/types";
import { useFieldErrors } from "@/lib/use-field-errors";

export const OPEN_QUICK_PUSH_EVENT = "xhome:open-quick-push";
const ALL_CHANNELS_VALUE = "__ALL__";
const MAX_CONTENT_LENGTH = 4000;

export function dispatchOpenQuickPush(channelId?: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(OPEN_QUICK_PUSH_EVENT, {
      detail: { channelId },
    })
  );
}

interface QuickPushModalProps {
  open: boolean;
  onClose: () => void;
  initialChannelId?: string;
}

/**
 * 自定义消息推送弹窗：
 * - 极简两项表单：目标消息通道选择 + 自定义内容多行输入框（textarea）；
 * - 支持选择任意已绑定通道或一键群发至全部通道，支持 Cmd/Ctrl + Enter 快捷发送。
 */
export function QuickPushModal({
  open,
  onClose,
  initialChannelId,
}: QuickPushModalProps) {
  const { user } = useVault();
  const { showToast } = useToast();
  const { t } = useI18n();

  const channels = useMemo(() => {
    const list = user?.pushChannels ?? [];
    return [...list].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }, [user?.pushChannels]);

  const defaultChannelId = useMemo(() => {
    if (
      initialChannelId &&
      (initialChannelId === ALL_CHANNELS_VALUE ||
        channels.some((c) => c.id === initialChannelId))
    ) {
      return initialChannelId;
    }
    return channels.find((c) => c.isDefault)?.id ?? channels[0]?.id ?? "";
  }, [channels, initialChannelId]);

  const [selectedChannelId, setSelectedChannelId] = useState("");
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<"channel" | "content">();

  // Reset form selection whenever the modal opens
  useEffect(() => {
    if (!open) return;
    clearAllErrors();
    setSelectedChannelId(defaultChannelId);
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [open, defaultChannelId, clearAllErrors]);

  const handleClose = () => {
    if (sending) return;
    onClose();
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (sending) return;

    if (!selectedChannelId) {
      markInvalid("channel");
      showToast(t("quickPush.selectChannelRequired"), "error");
      return;
    }

    const trimmed = content.trim();
    if (!trimmed) {
      markInvalid("content");
      showToast(t("quickPush.contentRequired"), "error");
      return;
    }

    setSending(true);
    try {
      const res = await securePost<{
        sent: boolean;
        deliveredCount: number;
        totalTargets: number;
      }>("/api/push/send", {
        channelId: selectedChannelId,
        content: trimmed,
      });

      if (selectedChannelId === ALL_CHANNELS_VALUE && res.totalTargets > 1) {
        showToast(
          t("quickPush.sentAllSuccess", {
            delivered: res.deliveredCount,
            total: res.totalTargets,
          }),
          "success"
        );
      } else {
        showToast(t("quickPush.sentSuccess"), "success");
      }
      setContent("");
      onClose();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("quickPush.sendFailed"),
        "error"
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <IosModal
      open={open}
      onClose={handleClose}
      title={t("quickPush.modalTitle")}
      subtitle={t("quickPush.modalSubtitle")}
      maxWidthClass="max-w-md"
      disableClose={sending}
    >
      {channels.length === 0 ? (
        <div className="flex flex-col items-center py-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#007AFF]/12 text-[#007AFF]">
            <Send className="h-5 w-5" />
          </div>
          <p className="text-[15px] font-semibold">
            {t("quickPush.noChannelsTitle")}
          </p>
          <p className="mt-1 max-w-xs text-xs leading-relaxed text-[var(--ios-subtext)]">
            {t("quickPush.noChannelsDesc")}
          </p>
          <Link
            href="/settings"
            onClick={handleClose}
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[var(--ios-tint)] px-4 py-2.5 text-sm font-semibold text-white shadow-sm shadow-blue-500/25 transition active:scale-95"
          >
            <Settings className="h-4 w-4" />
            {t("quickPush.goBindChannel")}
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Field 1: Push Channel Selector */}
          <div>
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
              {t("quickPush.channelLabel")}
            </label>
            <div
              className={`max-h-[196px] space-y-1.5 overflow-y-auto rounded-2xl p-1 transition ${fieldErrorClass(
                "channel"
              )}`}
            >
              {channels.length > 1 && (
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => {
                    clearFieldError("channel");
                    setSelectedChannelId(ALL_CHANNELS_VALUE);
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                    selectedChannelId === ALL_CHANNELS_VALUE
                      ? "border-[var(--ios-tint)] bg-[var(--ios-tint)]/10 shadow-xs"
                      : "border-[var(--ios-border)] bg-zinc-500/5 hover:bg-zinc-500/10"
                  }`}
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#38BDF8] to-[#007AFF] text-white">
                    <RadioTower className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-semibold">
                      {t("quickPush.allChannelsOption", {
                        count: channels.length,
                      })}
                    </div>
                    <div className="truncate text-[11px] text-[var(--ios-subtext)]">
                      {t("quickPush.allChannelsDesc")}
                    </div>
                  </div>
                  {selectedChannelId === ALL_CHANNELS_VALUE && (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--ios-tint)] text-white">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                </button>
              )}

              {channels.map((ch) => {
                const meta = PUSH_PROVIDER_META[ch.type];
                const active = selectedChannelId === ch.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    disabled={sending}
                    onClick={() => {
                      clearFieldError("channel");
                      setSelectedChannelId(ch.id);
                    }}
                    className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                      active
                        ? "border-[var(--ios-tint)] bg-[var(--ios-tint)]/10 shadow-xs"
                        : "border-[var(--ios-border)] bg-zinc-500/5 hover:bg-zinc-500/10"
                    }`}
                  >
                    <div
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${meta.accentBg} ${meta.accentText}`}
                    >
                      <PushProviderIcon type={ch.type} className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-semibold">
                          {ch.label}
                        </span>
                        {ch.isDefault && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[#FF9500]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#FF9500]">
                            <Star className="h-2.5 w-2.5 fill-current" />
                            {t("quickPush.defaultBadge")}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[11px] text-[var(--ios-subtext)]">
                        {meta.shortName} · {ch.maskedHint}
                      </div>
                    </div>
                    {active && (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--ios-tint)] text-white">
                        <Check className="h-3 w-3" strokeWidth={3} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Field 2: Custom Message Content Textarea */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label
                htmlFor="quick-push-content"
                className="text-xs font-semibold uppercase tracking-wider text-[var(--ios-subtext)]"
              >
                {t("quickPush.contentLabel")}
              </label>
              <span className="text-[11px] tabular-nums text-[var(--ios-subtext)]">
                {content.length} / {MAX_CONTENT_LENGTH}
              </span>
            </div>
            <textarea
              ref={textareaRef}
              id="quick-push-content"
              rows={5}
              maxLength={MAX_CONTENT_LENGTH}
              disabled={sending}
              value={content}
              onFocus={() => clearFieldError("content")}
              onChange={(e) => {
                clearFieldError("content");
                setContent(e.target.value);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder={t("quickPush.contentPlaceholder")}
              className={`ios-input min-h-[132px] w-full resize-none rounded-2xl px-4 py-3 text-sm leading-relaxed ${fieldErrorClass(
                "content"
              )}`}
            />
            <p className="mt-1.5 text-[11px] text-[var(--ios-subtext)]">
              {t("quickPush.shortcutHint")}
            </p>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              disabled={sending}
              onClick={handleClose}
              className="rounded-xl bg-zinc-500/12 px-4 py-2.5 text-sm font-medium transition hover:bg-zinc-500/20 disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={sending}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ios-tint)] px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-blue-500/25 transition hover:brightness-105 active:scale-95 disabled:opacity-60"
            >
              {sending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("quickPush.sending")}
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" />
                  {t("quickPush.sendButton")}
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </IosModal>
  );
}
