"use client";

import React, { useEffect, useState } from "react";
import {
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Dices,
  Globe,
  Mail,
  Radio,
  Send,
  Smartphone,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { normalizeEmail, validateEmail } from "@/lib/auth-validation";
import { copyTextToClipboard } from "@/lib/clipboard";
import { translate, type Locale, type TranslationKey } from "@/lib/i18n";
import {
  PUSH_CHANNEL_TYPES,
  PUSH_PROVIDER_META,
  generateRandomNtfyTopic,
  parseBarkQuickInput,
  type PublicPushChannel,
  type PushChannelConfig,
  type PushChannelConfigPatch,
  type PushChannelType,
} from "@/lib/push/types";

export interface PushChannelDraft {
  type: PushChannelType;
  label: string;
  // PushDeer
  pushdeerKey: string;
  pushdeerServerUrl: string;
  // Bark
  barkDeviceKey: string;
  barkServerUrl: string;
  // ntfy
  ntfyTopic: string;
  ntfyServerUrl: string;
  ntfyAccessToken: string;
  ntfyClearAccessToken: boolean;
  // Telegram
  telegramBotToken: string;
  telegramChatId: string;
  telegramApiBaseUrl: string;
  // Email (Resend)
  emailAddress: string;
}

export function createEmptyPushDraft(
  type: PushChannelType = "pushdeer"
): PushChannelDraft {
  return {
    type,
    label: "",
    pushdeerKey: "",
    pushdeerServerUrl: "",
    barkDeviceKey: "",
    barkServerUrl: "",
    ntfyTopic: "",
    ntfyServerUrl: "",
    ntfyAccessToken: "",
    ntfyClearAccessToken: false,
    telegramBotToken: "",
    telegramChatId: "",
    telegramApiBaseUrl: "",
    emailAddress: "",
  };
}

export function createDraftFromPublicChannel(
  ch: PublicPushChannel
): PushChannelDraft {
  const base = createEmptyPushDraft(ch.type);
  base.label = ch.label;
  if (ch.type === "pushdeer" && ch.serverUrl) {
    base.pushdeerServerUrl = ch.serverUrl;
  } else if (ch.type === "bark" && ch.serverUrl) {
    base.barkServerUrl = ch.serverUrl;
  } else if (ch.type === "ntfy" && ch.serverUrl) {
    base.ntfyServerUrl = ch.serverUrl;
  } else if (ch.type === "telegram" && ch.serverUrl) {
    base.telegramApiBaseUrl = ch.serverUrl;
  }
  return base;
}

/**
 * 构建提交到 `/api/auth/register`、`/api/auth/test-push` 或 `/api/auth/update-settings` 的配置对象
 */
export function buildPushConfigPatch(
  draft: PushChannelDraft
): PushChannelConfigPatch {
  switch (draft.type) {
    case "pushdeer":
      return {
        type: "pushdeer",
        pushKey: draft.pushdeerKey.trim() || undefined,
        serverUrl: draft.pushdeerServerUrl.trim(),
      };
    case "bark":
      return {
        type: "bark",
        deviceKey: draft.barkDeviceKey.trim() || undefined,
        serverUrl: draft.barkServerUrl.trim(),
      };
    case "ntfy":
      return {
        type: "ntfy",
        topic: draft.ntfyTopic.trim() || undefined,
        serverUrl: draft.ntfyServerUrl.trim(),
        accessToken: draft.ntfyAccessToken.trim() || undefined,
        clearAccessToken: draft.ntfyClearAccessToken || undefined,
      };
    case "telegram":
      return {
        type: "telegram",
        botToken: draft.telegramBotToken.trim() || undefined,
        chatId: draft.telegramChatId.trim() || undefined,
        apiBaseUrl: draft.telegramApiBaseUrl.trim(),
      };
    case "email":
      return {
        type: "email",
        email: draft.emailAddress.trim()
          ? normalizeEmail(draft.emailAddress)
          : undefined,
      };
  }
}

export type PushFieldKey =
  | "pushdeerKey"
  | "pushdeerServerUrl"
  | "barkDeviceKey"
  | "barkServerUrl"
  | "ntfyTopic"
  | "ntfyServerUrl"
  | "telegramBotToken"
  | "telegramChatId"
  | "telegramApiBaseUrl"
  | "emailAddress";

/**
 * 构建完整配置（用于注册 / 新增渠道 / 更换类型时强校验）
 */
export function buildStrictPushConfig(
  draft: PushChannelDraft,
  locale: Locale = "zh"
):
  | { ok: true; config: PushChannelConfig }
  | { ok: false; error: string; field: PushFieldKey } {
  const checkOptionalHttps = (url: string, nameKey: TranslationKey) => {
    const trimmed = url.trim();
    if (!trimmed) return null;
    if (!/^https:\/\/[^\s]+$/i.test(trimmed)) {
      return translate(locale, "push.errHttpsRequired", {
        name: translate(locale, nameKey),
      });
    }
    return null;
  };

  switch (draft.type) {
    case "pushdeer": {
      const key = draft.pushdeerKey.trim();
      if (key.length < 6) {
        return {
          ok: false,
          error: translate(locale, "push.errPushdeerKey"),
          field: "pushdeerKey",
        };
      }
      const urlErr = checkOptionalHttps(
        draft.pushdeerServerUrl,
        "push.serverNamePushdeer"
      );
      if (urlErr) {
        return { ok: false, error: urlErr, field: "pushdeerServerUrl" };
      }
      return {
        ok: true,
        config: {
          type: "pushdeer",
          pushKey: key,
          serverUrl: draft.pushdeerServerUrl.trim() || undefined,
        },
      };
    }
    case "bark": {
      const key = draft.barkDeviceKey.trim();
      if (key.length < 6 || !/^[A-Za-z0-9_-]+$/.test(key)) {
        return {
          ok: false,
          error: translate(locale, "push.errBarkKey"),
          field: "barkDeviceKey",
        };
      }
      const urlErr = checkOptionalHttps(
        draft.barkServerUrl,
        "push.serverNameBark"
      );
      if (urlErr) {
        return { ok: false, error: urlErr, field: "barkServerUrl" };
      }
      return {
        ok: true,
        config: {
          type: "bark",
          deviceKey: key,
          serverUrl: draft.barkServerUrl.trim() || undefined,
        },
      };
    }
    case "ntfy": {
      const topic = draft.ntfyTopic.trim();
      if (topic.length < 6 || !/^[A-Za-z0-9_-]+$/.test(topic)) {
        return {
          ok: false,
          error: translate(locale, "push.errNtfyTopic"),
          field: "ntfyTopic",
        };
      }
      const urlErr = checkOptionalHttps(
        draft.ntfyServerUrl,
        "push.serverNameNtfy"
      );
      if (urlErr) {
        return { ok: false, error: urlErr, field: "ntfyServerUrl" };
      }
      return {
        ok: true,
        config: {
          type: "ntfy",
          topic,
          serverUrl: draft.ntfyServerUrl.trim() || undefined,
          accessToken: draft.ntfyAccessToken.trim() || undefined,
        },
      };
    }
    case "telegram": {
      const token = draft.telegramBotToken.trim();
      const chatId = draft.telegramChatId.trim();
      if (!/^\d{6,15}:[A-Za-z0-9_-]{20,80}$/.test(token)) {
        return {
          ok: false,
          error: translate(locale, "push.errTgToken"),
          field: "telegramBotToken",
        };
      }
      if (!/^-?\d{4,20}$/.test(chatId)) {
        return {
          ok: false,
          error: translate(locale, "push.errTgChatId"),
          field: "telegramChatId",
        };
      }
      const urlErr = checkOptionalHttps(
        draft.telegramApiBaseUrl,
        "push.serverNameTelegram"
      );
      if (urlErr) {
        return { ok: false, error: urlErr, field: "telegramApiBaseUrl" };
      }
      return {
        ok: true,
        config: {
          type: "telegram",
          botToken: token,
          chatId,
          apiBaseUrl: draft.telegramApiBaseUrl.trim() || undefined,
        },
      };
    }
    case "email": {
      const check = validateEmail(draft.emailAddress, locale);
      if (!check.ok) {
        return {
          ok: false,
          error: check.error,
          field: "emailAddress",
        };
      }
      return {
        ok: true,
        config: {
          type: "email",
          email: normalizeEmail(draft.emailAddress),
        },
      };
    }
  }
}

export function PushProviderIcon({
  type,
  className = "h-4 w-4",
}: {
  type: PushChannelType;
  className?: string;
}) {
  switch (type) {
    case "pushdeer":
      return <BellRing className={className} />;
    case "bark":
      return <Smartphone className={className} />;
    case "ntfy":
      return <Radio className={className} />;
    case "telegram":
      return <Send className={className} />;
    case "email":
      return <Mail className={className} />;
  }
}

const BADGE_KEYS: Record<PushChannelType, TranslationKey> = {
  pushdeer: "push.badge.pushdeer",
  bark: "push.badge.bark",
  ntfy: "push.badge.ntfy",
  telegram: "push.badge.telegram",
  email: "push.badge.email",
};

const HINT_KEYS: Record<PushChannelType, TranslationKey> = {
  pushdeer: "push.hint.pushdeer",
  bark: "push.hint.bark",
  ntfy: "push.hint.ntfy",
  telegram: "push.hint.telegram",
  email: "push.hint.email",
};

interface PushChannelFieldsProps {
  draft: PushChannelDraft;
  onChange: (next: PushChannelDraft) => void;
  /** 编辑现有渠道时传入，用于在同类型编辑下允许留空敏感密钥以保留旧值 */
  editingChannel?: PublicPushChannel | null;
  invalidField?: PushFieldKey | null;
  onClearInvalidField?: (field: PushFieldKey) => void;
  onTestPush?: () => void;
  testingPush?: boolean;
  pushTested?: boolean;
  showLabelField?: boolean;
  compact?: boolean;
  /** 禁用特定渠道类型及原因文案（例如已绑定 1 个 Email 时禁止重复新增） */
  disabledTypes?: Partial<Record<PushChannelType, string>>;
  onNotify?: (msg: string, type: "success" | "info" | "error") => void;
}

export function PushChannelFields({
  draft,
  onChange,
  editingChannel,
  invalidField = null,
  onClearInvalidField,
  onTestPush,
  testingPush = false,
  pushTested = false,
  showLabelField = true,
  compact = false,
  disabledTypes,
  onNotify,
}: PushChannelFieldsProps) {
  const { t } = useI18n();
  const [showAdvanced, setShowAdvanced] = useState(() =>
    Boolean(
      draft.pushdeerServerUrl ||
        draft.barkServerUrl ||
        draft.ntfyServerUrl ||
        draft.ntfyAccessToken ||
        draft.telegramApiBaseUrl ||
        editingChannel?.hasAccessToken
    )
  );

  const isAdvancedInvalid =
    invalidField === "pushdeerServerUrl" ||
    invalidField === "barkServerUrl" ||
    invalidField === "ntfyServerUrl" ||
    invalidField === "telegramApiBaseUrl";
  const advancedOpen = showAdvanced || isAdvancedInvalid;

  const errCls = (field: PushFieldKey) =>
    invalidField === field ? "ios-input-error" : "";

  useEffect(() => {
    if (
      invalidField &&
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
    ) {
      document.activeElement.blur();
    }
  }, [invalidField]);

  const meta = PUSH_PROVIDER_META[draft.type];
  const isEditingSameType = Boolean(
    editingChannel && editingChannel.type === draft.type
  );

  const update = (patch: Partial<PushChannelDraft>) => {
    onChange({ ...draft, ...patch });
  };

  return (
    <div className="space-y-3">
      {/* 2x2 iOS-style Provider Selector */}
      <div>
        <span className="mb-1.5 block text-xs font-medium text-[var(--ios-subtext)]">
          {t("push.selectProviderLabel")}
        </span>
        <div className="grid grid-cols-2 gap-2">
          {PUSH_CHANNEL_TYPES.map((typeKey, idx) => {
            const p = PUSH_PROVIDER_META[typeKey];
            const active = draft.type === typeKey;
            const disabledReason = disabledTypes?.[typeKey];
            const isDisabled = Boolean(disabledReason) && !active;
            const spanFull =
              PUSH_CHANNEL_TYPES.length % 2 === 1 &&
              idx === PUSH_CHANNEL_TYPES.length - 1;
            return (
              <button
                key={typeKey}
                type="button"
                disabled={isDisabled}
                title={disabledReason}
                onClick={() => {
                  if (!isDisabled) update({ type: typeKey });
                }}
                className={`flex items-center gap-2.5 rounded-2xl border px-3 py-2.5 text-left transition ${
                  spanFull ? "col-span-2" : ""
                } ${
                  isDisabled
                    ? "cursor-not-allowed border-[var(--ios-border)] bg-zinc-500/[0.03] opacity-45"
                    : active
                      ? "border-[var(--ios-tint)] bg-[var(--ios-tint)]/10 shadow-xs"
                      : "border-[var(--ios-border)] bg-zinc-500/[0.04] hover:bg-zinc-500/[0.09]"
                }`}
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${p.accentBg} ${p.accentText}`}
                >
                  <PushProviderIcon type={typeKey} className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold">
                      {p.shortName}
                    </span>
                  </div>
                  <p className="truncate text-[10px] text-[var(--ios-subtext)]">
                    {disabledReason || t(BADGE_KEYS[typeKey])}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--ios-subtext)]">
          {t(HINT_KEYS[draft.type])}
        </p>
      </div>

      {/* Optional Channel Remark Label */}
      {showLabelField && (
        <div>
          <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
            {t("push.remarkLabel")}
          </label>
          <input
            type="text"
            maxLength={32}
            value={draft.label}
            onChange={(e) => update({ label: e.target.value })}
            placeholder={t("push.remarkPlaceholder", {
              defaultLabel: meta.shortName,
            })}
            className={`ios-input w-full rounded-2xl px-3.5 text-sm ${
              compact ? "py-2.5" : "py-3"
            }`}
          />
        </div>
      )}

      {isEditingSameType && (
        <div className="rounded-xl bg-[var(--ios-tint)]/8 px-3 py-2 text-[11px] text-[var(--ios-tint)]">
          {t("push.editingCurrentSummary")}
          <span className="font-mono">{editingChannel?.maskedHint}</span>
          {t("push.editingKeepSecretHint")}
        </div>
      )}

      {/* Provider-specific fields */}
      {draft.type === "pushdeer" && (
        <div className="space-y-2.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("push.pushdeerKeyLabel")}{" "}
              {!isEditingSameType && <span className="text-[#FF3B30]">*</span>}
            </label>
            <input
              type="text"
              value={draft.pushdeerKey}
              onFocus={() => onClearInvalidField?.("pushdeerKey")}
              onChange={(e) => update({ pushdeerKey: e.target.value })}
              placeholder={
                isEditingSameType
                  ? t("push.pushdeerKeyPlaceholderEdit")
                  : t("push.pushdeerKeyPlaceholderNew")
              }
              className={`ios-input w-full rounded-2xl px-3.5 text-sm ${
                compact ? "py-2.5" : "py-3"
              } ${errCls("pushdeerKey")}`}
            />
          </div>
        </div>
      )}

      {draft.type === "bark" && (
        <div className="space-y-2.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("push.barkKeyLabel")}{" "}
              {!isEditingSameType && <span className="text-[#FF3B30]">*</span>}
            </label>
            <input
              type="text"
              value={draft.barkDeviceKey}
              onFocus={() => onClearInvalidField?.("barkDeviceKey")}
              onChange={(e) => {
                const raw = e.target.value;
                if (/^https?:\/\//i.test(raw.trim())) {
                  const parsed = parseBarkQuickInput(raw);
                  update({
                    barkDeviceKey: parsed.deviceKey,
                    ...(parsed.serverUrl
                      ? { barkServerUrl: parsed.serverUrl }
                      : {}),
                  });
                  if (parsed.serverUrl) {
                    setShowAdvanced(true);
                  }
                  onNotify?.(t("push.barkAutoParsed"), "info");
                } else {
                  update({ barkDeviceKey: raw });
                }
              }}
              placeholder={
                isEditingSameType
                  ? t("push.barkKeyPlaceholderEdit")
                  : t("push.barkKeyPlaceholderNew")
              }
              className={`ios-input w-full rounded-2xl px-3.5 text-sm ${
                compact ? "py-2.5" : "py-3"
              } ${errCls("barkDeviceKey")}`}
            />
          </div>
        </div>
      )}

      {draft.type === "ntfy" && (
        <div className="space-y-2.5">
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-[var(--ios-subtext)]">
                {t("push.ntfyTopicLabel")}{" "}
                {!isEditingSameType && <span className="text-[#FF3B30]">*</span>}
              </label>
              <button
                type="button"
                onClick={async (e) => {
                  const topic = generateRandomNtfyTopic();
                  update({ ntfyTopic: topic });
                  const ok = await copyTextToClipboard(topic, e.currentTarget);
                  onNotify?.(
                    ok
                      ? t("push.ntfyRandomTopicCopied", { topic })
                      : t("push.ntfyRandomTopicGenerated", { topic }),
                    ok ? "success" : "info"
                  );
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-[#34C759]/12 px-2 py-0.5 text-[11px] font-semibold text-[#248A3D] transition hover:bg-[#34C759]/20 dark:text-[#30D158]"
              >
                <Dices className="h-3 w-3" /> {t("push.ntfyRandomTopicBtn")}
              </button>
            </div>
            <input
              type="text"
              value={draft.ntfyTopic}
              onFocus={() => onClearInvalidField?.("ntfyTopic")}
              onChange={(e) => update({ ntfyTopic: e.target.value })}
              placeholder={
                isEditingSameType
                  ? t("push.ntfyTopicPlaceholderEdit")
                  : t("push.ntfyTopicPlaceholderNew")
              }
              className={`ios-input w-full rounded-2xl px-3.5 font-mono text-sm placeholder:font-sans ${
                compact ? "py-2.5" : "py-3"
              } ${errCls("ntfyTopic")}`}
            />
          </div>
        </div>
      )}

      {draft.type === "telegram" && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("push.tgBotTokenLabel")}{" "}
              {!isEditingSameType && <span className="text-[#FF3B30]">*</span>}
            </label>
            <input
              type="password"
              autoComplete="off"
              value={draft.telegramBotToken}
              onFocus={() => onClearInvalidField?.("telegramBotToken")}
              onChange={(e) => update({ telegramBotToken: e.target.value })}
              placeholder={
                isEditingSameType
                  ? t("push.tgBotTokenPlaceholderEdit")
                  : t("push.tgBotTokenPlaceholderNew")
              }
              className={`ios-input w-full rounded-2xl px-3.5 text-sm ${
                compact ? "py-2.5" : "py-3"
              } ${errCls("telegramBotToken")}`}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
              {t("push.tgChatIdLabel")}{" "}
              {!isEditingSameType && <span className="text-[#FF3B30]">*</span>}
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={draft.telegramChatId}
              onFocus={() => onClearInvalidField?.("telegramChatId")}
              onChange={(e) => update({ telegramChatId: e.target.value })}
              placeholder={
                isEditingSameType
                  ? t("push.tgChatIdPlaceholderEdit")
                  : t("push.tgChatIdPlaceholderNew")
              }
              className={`ios-input w-full rounded-2xl px-3.5 text-sm ${
                compact ? "py-2.5" : "py-3"
              } ${errCls("telegramChatId")}`}
            />
          </div>
        </div>
      )}

      {draft.type === "email" && (
        <div>
          <label className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]">
            {t("push.emailLabel")}{" "}
            {!isEditingSameType && <span className="text-[#FF3B30]">*</span>}
          </label>
          <input
            type="email"
            autoComplete="email"
            value={draft.emailAddress}
            onFocus={() => onClearInvalidField?.("emailAddress")}
            onChange={(e) => update({ emailAddress: e.target.value })}
            placeholder={
              isEditingSameType
                ? t("push.emailPlaceholderEdit")
                : t("push.emailPlaceholderNew")
            }
            className={`ios-input w-full rounded-2xl px-3.5 text-sm ${
              compact ? "py-2.5" : "py-3"
            } ${errCls("emailAddress")}`}
          />
        </div>
      )}

      {/* Collapsible Advanced Options (Custom HTTPS Server / ntfy Access Token) */}
      {draft.type !== "email" && (
      <div>
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ios-subtext)] transition hover:text-[var(--ios-text)]"
        >
          <Globe className="h-3 w-3" />
          {t("push.advancedOptions", {
            extra: draft.type === "ntfy" ? t("push.advancedExtraNtfy") : "",
          })}
          {advancedOpen ? (
            <ChevronUp className="h-3 w-3" />
          ) : (
            <ChevronDown className="h-3 w-3" />
          )}
        </button>

        {advancedOpen && (
          <div className="mt-2 space-y-2.5 rounded-2xl border border-[var(--ios-border)] bg-zinc-500/[0.03] p-3">
            {draft.type === "pushdeer" && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ios-subtext)]">
                  {t("push.pushdeerServerLabel")}
                </label>
                <input
                  type="url"
                  value={draft.pushdeerServerUrl}
                  onFocus={() => onClearInvalidField?.("pushdeerServerUrl")}
                  onChange={(e) => update({ pushdeerServerUrl: e.target.value })}
                  placeholder="https://api2.pushdeer.com/message/push"
                  className={`ios-input w-full rounded-xl px-3 py-2 text-xs ${errCls("pushdeerServerUrl")}`}
                />
              </div>
            )}

            {draft.type === "bark" && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ios-subtext)]">
                  {t("push.barkServerLabel")}
                </label>
                <input
                  type="url"
                  value={draft.barkServerUrl}
                  onFocus={() => onClearInvalidField?.("barkServerUrl")}
                  onChange={(e) => update({ barkServerUrl: e.target.value })}
                  placeholder="https://api.day.app"
                  className={`ios-input w-full rounded-xl px-3 py-2 text-xs ${errCls("barkServerUrl")}`}
                />
              </div>
            )}

            {draft.type === "ntfy" && (
              <>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ios-subtext)]">
                    {t("push.ntfyServerLabel")}
                  </label>
                  <input
                    type="url"
                    value={draft.ntfyServerUrl}
                    onFocus={() => onClearInvalidField?.("ntfyServerUrl")}
                    onChange={(e) => update({ ntfyServerUrl: e.target.value })}
                    placeholder="https://ntfy.sh"
                    className={`ios-input w-full rounded-xl px-3 py-2 text-xs ${errCls("ntfyServerUrl")}`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--ios-subtext)]">
                    {t("push.ntfyTokenLabel")}
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={draft.ntfyAccessToken}
                    disabled={draft.ntfyClearAccessToken}
                    onChange={(e) => update({ ntfyAccessToken: e.target.value })}
                    placeholder={
                      isEditingSameType && editingChannel?.hasAccessToken
                        ? t("push.ntfyTokenPlaceholderEdit")
                        : "tk_..."
                    }
                    className="ios-input w-full rounded-xl px-3 py-2 text-xs disabled:opacity-50"
                  />
                  {isEditingSameType && editingChannel?.hasAccessToken && (
                    <label className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--ios-subtext)]">
                      <input
                        type="checkbox"
                        checked={draft.ntfyClearAccessToken}
                        onChange={(e) =>
                          update({
                            ntfyClearAccessToken: e.target.checked,
                            ntfyAccessToken: e.target.checked
                              ? ""
                              : draft.ntfyAccessToken,
                          })
                        }
                        className="rounded"
                      />
                      {t("push.ntfyClearToken")}
                    </label>
                  )}
                </div>
              </>
            )}

            {draft.type === "telegram" && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--ios-subtext)]">
                  {t("push.tgApiBaseLabel")}
                </label>
                <input
                  type="url"
                  value={draft.telegramApiBaseUrl}
                  onFocus={() => onClearInvalidField?.("telegramApiBaseUrl")}
                  onChange={(e) => update({ telegramApiBaseUrl: e.target.value })}
                  placeholder="https://api.telegram.org"
                  className={`ios-input w-full rounded-xl px-3 py-2 text-xs ${errCls("telegramApiBaseUrl")}`}
                />
              </div>
            )}
          </div>
        )}
      </div>
      )}

      {/* Optional inline Test Push button */}
      {onTestPush && (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] text-[var(--ios-subtext)]">
            {t("push.testHint")}
          </span>
          <button
            type="button"
            onClick={onTestPush}
            disabled={testingPush}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-500/14 px-3.5 py-2 text-xs font-semibold transition hover:bg-zinc-500/22 disabled:opacity-50"
          >
            {pushTested ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-[#34C759]" />
            ) : null}
            {testingPush ? t("push.testing") : t("push.testButton")}
          </button>
        </div>
      )}
    </div>
  );
}
