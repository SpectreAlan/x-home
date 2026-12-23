"use client";

import React, { useEffect, useState } from "react";
import {
  BellRing,
  CheckCircle2,
  Pencil,
  Plus,
  Send,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import {
  PushChannelFields,
  PushProviderIcon,
  buildPushConfigPatch,
  buildStrictPushConfig,
  createDraftFromPublicChannel,
  createEmptyPushDraft,
  type PushChannelDraft,
  type PushFieldKey,
} from "@/components/ui/PushChannelFields";
import { securePost } from "@/lib/api-client";
import { useFieldErrors } from "@/lib/use-field-errors";
import {
  MAX_PUSH_CHANNELS_PER_USER,
  PUSH_PROVIDER_META,
  type PublicPushChannel,
} from "@/lib/push/types";

export function PushChannelsPanel() {
  const { user, upsertPushChannel, deletePushChannel, setDefaultPushChannel } =
    useVault();
  const { showToast } = useToast();
  const { locale, t } = useI18n();

  const pushChannels = user?.pushChannels ?? [];

  // Add / Edit Push Channel modal state
  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [editingChannel, setEditingChannel] =
    useState<PublicPushChannel | null>(null);
  const [channelDraft, setChannelDraft] = useState<PushChannelDraft>(() =>
    createEmptyPushDraft("pushdeer")
  );
  const [channelSetDefault, setChannelSetDefault] = useState(false);
  const [pushLoginPassword, setPushLoginPassword] = useState("");
  const [pushVaultKey, setPushVaultKey] = useState("");
  const [savingPush, setSavingPush] = useState(false);

  // Direct 6-digit OTP send & verify state (required for new channels AND edited targets/secrets)
  const [otpToken, setOtpToken] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [verifiedToken, setVerifiedToken] = useState("");
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);

  // Re-auth modal for Delete / Set-Default channel
  const [pendingAction, setPendingAction] = useState<{
    kind: "delete" | "set-default";
    channel: PublicPushChannel;
  } | null>(null);
  const [actionPassword, setActionPassword] = useState("");
  const [actionVaultKey, setActionVaultKey] = useState("");
  const [submittingAction, setSubmittingAction] = useState(false);

  const [invalidPushField, setInvalidPushField] = useState<PushFieldKey | null>(
    null
  );
  const { markInvalid, clearFieldError, clearAllErrors, fieldErrorClass } =
    useFieldErrors<
      | "otpCode"
      | "pushLoginPassword"
      | "pushVaultKey"
      | "actionPassword"
      | "actionVaultKey"
    >();

  const isOtpCoolingDown = otpCooldown > 0;
  useEffect(() => {
    if (!isOtpCoolingDown) return;
    const timer = window.setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOtpCoolingDown]);

  const resetNewChannelOtpState = () => {
    setOtpToken("");
    setOtpCode("");
    setVerifiedToken("");
    setOtpCooldown(0);
    clearFieldError("otpCode");
  };

  const hasPushConfigChanged = (
    prev: PushChannelDraft,
    next: PushChannelDraft
  ): boolean => {
    return (
      prev.type !== next.type ||
      prev.pushdeerKey !== next.pushdeerKey ||
      prev.pushdeerServerUrl !== next.pushdeerServerUrl ||
      prev.barkDeviceKey !== next.barkDeviceKey ||
      prev.barkServerUrl !== next.barkServerUrl ||
      prev.ntfyTopic !== next.ntfyTopic ||
      prev.ntfyServerUrl !== next.ntfyServerUrl ||
      prev.ntfyAccessToken !== next.ntfyAccessToken ||
      prev.ntfyClearAccessToken !== next.ntfyClearAccessToken ||
      prev.telegramBotToken !== next.telegramBotToken ||
      prev.telegramChatId !== next.telegramChatId ||
      prev.telegramApiBaseUrl !== next.telegramApiBaseUrl ||
      prev.emailAddress !== next.emailAddress
    );
  };

  const isEditTargetChanged = (
    editing: PublicPushChannel | null,
    draft: PushChannelDraft
  ): boolean => {
    if (!editing) return true;
    if (editing.type !== draft.type) return true;
    const oldServer = (editing.serverUrl || "").trim().replace(/\/+$/, "");
    switch (draft.type) {
      case "pushdeer":
        return (
          draft.pushdeerKey.trim() !== "" ||
          draft.pushdeerServerUrl.trim().replace(/\/+$/, "") !== oldServer
        );
      case "bark":
        return (
          draft.barkDeviceKey.trim() !== "" ||
          draft.barkServerUrl.trim().replace(/\/+$/, "") !== oldServer
        );
      case "ntfy":
        return (
          draft.ntfyTopic.trim() !== "" ||
          draft.ntfyAccessToken.trim() !== "" ||
          draft.ntfyClearAccessToken ||
          draft.ntfyServerUrl.trim().replace(/\/+$/, "") !== oldServer
        );
      case "telegram":
        return (
          draft.telegramBotToken.trim() !== "" ||
          draft.telegramChatId.trim() !== "" ||
          draft.telegramApiBaseUrl.trim().replace(/\/+$/, "") !== oldServer
        );
      case "email":
        return draft.emailAddress.trim() !== "";
    }
  };

  const requiresOtpVerification = isEditTargetChanged(
    editingChannel,
    channelDraft
  );
  const hasOtherEmailChannel = pushChannels.some(
    (c) => c.type === "email" && c.id !== editingChannel?.id
  );

  const openAddChannelModal = () => {
    setEditingChannel(null);
    setChannelDraft(createEmptyPushDraft("bark"));
    setChannelSetDefault(pushChannels.length === 0);
    setPushLoginPassword("");
    setPushVaultKey("");
    setInvalidPushField(null);
    resetNewChannelOtpState();
    clearAllErrors();
    setChannelModalOpen(true);
  };

  const openEditChannelModal = (ch: PublicPushChannel) => {
    setEditingChannel(ch);
    setChannelDraft(createDraftFromPublicChannel(ch));
    setChannelSetDefault(ch.isDefault);
    setPushLoginPassword("");
    setPushVaultKey("");
    setInvalidPushField(null);
    resetNewChannelOtpState();
    clearAllErrors();
    setChannelModalOpen(true);
  };

  const closeChannelModal = () => {
    setChannelModalOpen(false);
    setEditingChannel(null);
    setPushLoginPassword("");
    setPushVaultKey("");
    setInvalidPushField(null);
    resetNewChannelOtpState();
    clearAllErrors();
  };

  const handleSendChannelOtp = async () => {
    const isEditingSameType = Boolean(
      editingChannel && editingChannel.type === channelDraft.type
    );
    let configToSend: ReturnType<typeof buildPushConfigPatch>;
    if (!isEditingSameType) {
      const strict = buildStrictPushConfig(channelDraft, locale);
      if (!strict.ok) {
        setInvalidPushField(strict.field);
        showToast(strict.error, "error");
        return;
      }
      configToSend = strict.config;
    } else {
      configToSend = buildPushConfigPatch(channelDraft);
    }
    setInvalidPushField(null);
    clearFieldError("otpCode");

    setSendingOtp(true);
    try {
      const res = await securePost<{
        sent: boolean;
        otpToken: string;
        expiresInSeconds: number;
      }>("/api/auth/push-channel-otp", {
        action: "send",
        editingChannelId: editingChannel?.id,
        label: channelDraft.label.trim() || undefined,
        config: configToSend,
        locale,
      });
      setOtpToken(res.otpToken);
      setOtpCode("");
      setVerifiedToken("");
      setOtpCooldown(60);
      showToast(
        t("settings.channelOtpSentToast", {
          provider: PUSH_PROVIDER_META[channelDraft.type].name,
        }),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.channelOtpSendFailed"),
        "error"
      );
    } finally {
      setSendingOtp(false);
    }
  };

  const verifyChannelOtpNow = async (): Promise<string | null> => {
    const isEditingSameType = Boolean(
      editingChannel && editingChannel.type === channelDraft.type
    );
    let configToSend: ReturnType<typeof buildPushConfigPatch>;
    if (!isEditingSameType) {
      const strict = buildStrictPushConfig(channelDraft, locale);
      if (!strict.ok) {
        setInvalidPushField(strict.field);
        showToast(strict.error, "error");
        return null;
      }
      configToSend = strict.config;
    } else {
      configToSend = buildPushConfigPatch(channelDraft);
    }
    if (!otpToken) {
      markInvalid(["otpCode"]);
      showToast(t("settings.channelOtpSendFirst"), "error");
      return null;
    }
    const cleanCode = otpCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      markInvalid(["otpCode"]);
      showToast(t("settings.channelOtpInvalidCode"), "error");
      return null;
    }
    setInvalidPushField(null);
    clearFieldError("otpCode");

    setVerifyingOtp(true);
    try {
      const res = await securePost<{
        verified: boolean;
        verifiedToken: string;
      }>("/api/auth/push-channel-otp", {
        action: "verify",
        editingChannelId: editingChannel?.id,
        otpToken,
        otpCode: cleanCode,
        config: configToSend,
        locale,
      });
      setVerifiedToken(res.verifiedToken);
      showToast(t("settings.channelOtpVerifiedToast"), "success");
      return res.verifiedToken;
    } catch (err) {
      markInvalid(["otpCode"]);
      showToast(
        err instanceof Error
          ? err.message
          : t("settings.channelOtpVerifyFailed"),
        "error"
      );
      return null;
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    const isEditingSameType = Boolean(
      editingChannel && editingChannel.type === channelDraft.type
    );

    if (!isEditingSameType) {
      const strict = buildStrictPushConfig(channelDraft, locale);
      if (!strict.ok) {
        setInvalidPushField(strict.field);
        showToast(strict.error, "error");
        return;
      }
    }

    // Adding a new channel OR modifying a channel's delivery target/secret requires 6-digit OTP verification
    if (requiresOtpVerification && !verifiedToken) {
      if (!otpToken) {
        markInvalid(["otpCode"]);
        showToast(t("settings.channelOtpSendFirst"), "error");
        return;
      }
      if (!/^\d{6}$/.test(otpCode.trim())) {
        markInvalid(["otpCode"]);
        showToast(t("settings.channelOtpInvalidCode"), "error");
        return;
      }
    }

    if (!pushLoginPassword || !pushVaultKey) {
      const missing: Array<"pushLoginPassword" | "pushVaultKey"> = [];
      if (!pushLoginPassword) missing.push("pushLoginPassword");
      if (!pushVaultKey) missing.push("pushVaultKey");
      markInvalid(missing);
      showToast(t("settings.channelNeedReauth"), "error");
      return;
    }
    setInvalidPushField(null);
    clearAllErrors();

    setSavingPush(true);
    try {
      let activeVerifiedToken = verifiedToken;
      if (requiresOtpVerification && !activeVerifiedToken) {
        const verified = await verifyChannelOtpNow();
        if (!verified) {
          return;
        }
        activeVerifiedToken = verified;
      }

      await upsertPushChannel({
        currentPassword: pushLoginPassword,
        currentVaultKey: pushVaultKey,
        channelId: editingChannel?.id,
        label: channelDraft.label.trim() || undefined,
        isDefault: channelSetDefault,
        config: buildPushConfigPatch(channelDraft),
        verifiedToken: requiresOtpVerification
          ? activeVerifiedToken
          : undefined,
      });
      showToast(
        editingChannel
          ? t("settings.channelUpdatedToast")
          : t("settings.channelAddedToast"),
        "success"
      );
      closeChannelModal();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("settings.channelSaveFailed"),
        "error"
      );
    } finally {
      setSavingPush(false);
    }
  };

  const handleConfirmPendingAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingAction) return;
    if (!actionPassword || !actionVaultKey) {
      const missing: Array<"actionPassword" | "actionVaultKey"> = [];
      if (!actionPassword) missing.push("actionPassword");
      if (!actionVaultKey) missing.push("actionVaultKey");
      markInvalid(missing);
      showToast(t("settings.actionNeedReauth"), "error");
      return;
    }
    clearAllErrors();
    setSubmittingAction(true);
    try {
      if (pendingAction.kind === "delete") {
        await deletePushChannel({
          currentPassword: actionPassword,
          currentVaultKey: actionVaultKey,
          channelId: pendingAction.channel.id,
        });
        showToast(
          t("settings.channelDeletedToast", {
            label: pendingAction.channel.label,
          }),
          "success"
        );
      } else {
        await setDefaultPushChannel({
          currentPassword: actionPassword,
          currentVaultKey: actionVaultKey,
          channelId: pendingAction.channel.id,
        });
        showToast(
          t("settings.channelDefaultSetToast", {
            label: pendingAction.channel.label,
          }),
          "success"
        );
      }
      setPendingAction(null);
      setActionPassword("");
      setActionVaultKey("");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
    } finally {
      setSubmittingAction(false);
    }
  };

  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <p className="px-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
              {t("settings.tab.push")}
            </p>
            {pushChannels.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                <CheckCircle2 className="h-3 w-3" />
                {t("settings.pushBoundCount", { count: pushChannels.length })}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={pushChannels.length >= MAX_PUSH_CHANNELS_PER_USER}
            onClick={openAddChannelModal}
            className="ios-btn-primary inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-semibold disabled:opacity-45"
          >
            <Plus className="h-3.5 w-3.5" /> {t("settings.addChannelBtn")}
          </button>
        </div>

        <section className="ios-card overflow-hidden rounded-[22px]">
          <div className="flex items-start gap-3 border-b border-[var(--ios-border)] p-4 sm:p-5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[#FF9500] text-white shadow-xs">
              <BellRing className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-bold leading-snug">
                {t("settings.pushTitle")}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                {t("settings.pushDesc")}
              </p>
            </div>
          </div>

          {pushChannels.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--ios-subtext)]">
              {t("settings.noChannelsHint")}
            </div>
          ) : (
            <div className="divide-y divide-[var(--ios-border)]">
              {pushChannels.map((ch) => {
                const meta = PUSH_PROVIDER_META[ch.type];
                const canDelete = pushChannels.length > 1;
                return (
                  <div
                    key={ch.id}
                    className="flex flex-col justify-between gap-3 px-4 py-3.5 transition hover:bg-zinc-500/[0.02] sm:flex-row sm:items-center sm:px-5"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${meta.accentBg} ${meta.accentText}`}
                      >
                        <PushProviderIcon type={ch.type} className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold">
                            {ch.label}
                          </span>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${meta.accentBg} ${meta.accentText}`}
                          >
                            {meta.shortName}
                          </span>
                          {ch.isDefault && (
                            <span className="inline-flex items-center gap-0.5 rounded-md bg-[#FF9500]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#C46B00] dark:text-[#FF9F0A]">
                              <Star className="h-2.5 w-2.5 fill-current" />
                              {t("common.default")}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--ios-subtext)]">
                          {ch.maskedHint}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center justify-end gap-1.5">
                      {!ch.isDefault && (
                        <button
                          type="button"
                          onClick={() => {
                            setPendingAction({
                              kind: "set-default",
                              channel: ch,
                            });
                            setActionPassword("");
                            setActionVaultKey("");
                          }}
                          className="inline-flex items-center gap-1 rounded-xl bg-zinc-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/18"
                        >
                          <Star className="h-3 w-3" />
                          {t("settings.setDefaultBtn")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditChannelModal(ch)}
                        className="inline-flex items-center gap-1 rounded-xl bg-[var(--ios-tint)]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/18"
                      >
                        <Pencil className="h-3 w-3" /> {t("common.edit")}
                      </button>
                      <button
                        type="button"
                        disabled={!canDelete}
                        title={
                          canDelete
                            ? t("settings.removeChannelTitle")
                            : t("settings.keepOneChannelTitle")
                        }
                        onClick={() => {
                          setPendingAction({ kind: "delete", channel: ch });
                          setActionPassword("");
                          setActionVaultKey("");
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-[#FF3B30]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#FF3B30] transition hover:bg-[#FF3B30]/18 disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <Trash2 className="h-3 w-3" /> {t("common.delete")}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <p className="px-3 text-[11px] leading-relaxed text-[var(--ios-subtext)]">
          {t("settings.pushSecurityFoot")}
        </p>
      </div>

      {/* Add / Edit Push Channel Modal */}
      <IosModal
        open={channelModalOpen}
        onClose={() => !savingPush && closeChannelModal()}
        disableClose={savingPush}
        title={
          editingChannel
            ? t("settings.editChannelTitle")
            : t("settings.addChannelTitle")
        }
        subtitle={
          editingChannel
            ? t("settings.channelModalSubtitle")
            : t("settings.addChannelModalSubtitle")
        }
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveChannel} className="space-y-4">
          <PushChannelFields
            draft={channelDraft}
            onChange={(next) => {
              const configChanged = hasPushConfigChanged(channelDraft, next);
              setChannelDraft(next);
              if (next.type !== channelDraft.type) {
                setInvalidPushField(null);
              }
              if (configChanged && (otpToken || verifiedToken || otpCode)) {
                setOtpToken("");
                setOtpCode("");
                setVerifiedToken("");
              }
            }}
            editingChannel={editingChannel}
            invalidField={invalidPushField}
            onClearInvalidField={(f) => {
              if (invalidPushField === f) setInvalidPushField(null);
            }}
            disabledTypes={
              hasOtherEmailChannel
                ? { email: t("push.emailAlreadyBoundShort") }
                : undefined
            }
            showLabelField
            compact
            onNotify={(msg, kind) => showToast(msg, kind)}
          />

          {/* Direct 6-digit OTP push & verification for newly added channels OR edited delivery targets */}
          {requiresOtpVerification && (
            <div className="space-y-2.5 rounded-2xl border border-[var(--ios-border)] bg-zinc-500/[0.03] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="settings-new-channel-otp"
                  className="text-xs font-semibold text-[var(--ios-text)]"
                >
                  {editingChannel
                    ? t("settings.editChannelOtpLabel")
                    : t("settings.channelOtpLabel")}
                </label>
                {verifiedToken && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-0.5 text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {t("settings.channelOtpVerifiedBadge")}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <div className="relative min-w-0 flex-1">
                  <BellRing className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
                  <input
                    id="settings-new-channel-otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    disabled={Boolean(verifiedToken)}
                    value={otpCode}
                    onFocus={() => clearFieldError("otpCode")}
                    onChange={(e) =>
                      setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    placeholder={t("settings.channelOtpPlaceholder")}
                    className={`ios-input w-full rounded-xl py-2.5 pl-9 pr-3 font-mono text-sm tracking-[0.35em] placeholder:font-sans placeholder:tracking-normal disabled:opacity-60 ${fieldErrorClass("otpCode")}`}
                  />
                </div>

                <button
                  type="button"
                  disabled={sendingOtp || otpCooldown > 0 || Boolean(verifiedToken)}
                  onClick={() => void handleSendChannelOtp()}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition disabled:opacity-50 ${
                    otpToken
                      ? "bg-[#34C759]/14 text-[#248A3D] hover:bg-[#34C759]/22 dark:text-[#30D158]"
                      : "bg-[var(--ios-tint)]/14 text-[var(--ios-tint)] hover:bg-[var(--ios-tint)]/22"
                  }`}
                >
                  {otpToken ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {sendingOtp
                    ? t("settings.channelOtpSendingBtn")
                    : otpCooldown > 0
                      ? t("settings.channelOtpResendBtn", {
                          seconds: otpCooldown,
                        })
                      : t("settings.channelOtpSendBtn")}
                </button>

                {otpToken && !verifiedToken && (
                  <button
                    type="button"
                    disabled={verifyingOtp || otpCode.trim().length !== 6}
                    onClick={() => void verifyChannelOtpNow()}
                    className="ios-btn-primary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-semibold disabled:opacity-45"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {verifyingOtp
                      ? t("settings.channelOtpVerifyingBtn")
                      : t("settings.channelOtpVerifyBtn")}
                  </button>
                )}
              </div>

              <p className="text-[11px] leading-relaxed text-[var(--ios-subtext)]">
                {editingChannel
                  ? t("settings.editChannelOtpHint")
                  : t("settings.channelOtpHint")}
              </p>
            </div>
          )}

          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/[0.05] px-3.5 py-2.5">
            <div>
              <p className="text-xs font-semibold">
                {t("settings.setDefaultSwitchTitle")}
              </p>
              <p className="text-[11px] text-[var(--ios-subtext)]">
                {t("settings.setDefaultSwitchDesc")}
              </p>
            </div>
            <IosSwitch
              id="settings-channel-default-switch"
              ariaLabel={t("settings.setDefaultSwitchTitle")}
              checked={channelSetDefault}
              onChange={setChannelSetDefault}
              disabled={Boolean(editingChannel?.isDefault)}
            />
          </div>

          <div className="space-y-2.5 border-t border-[var(--ios-border)] pt-3.5">
            <p className="text-xs font-semibold text-[var(--ios-subtext)]">
              {t("settings.reauthHeader")}
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <input
                type="password"
                autoComplete="current-password"
                value={pushLoginPassword}
                onFocus={() => clearFieldError("pushLoginPassword")}
                onChange={(e) => setPushLoginPassword(e.target.value)}
                placeholder={t("settings.currentPwdPlaceholder")}
                className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("pushLoginPassword")}`}
              />
              <input
                type="password"
                value={pushVaultKey}
                onFocus={() => clearFieldError("pushVaultKey")}
                onChange={(e) => setPushVaultKey(e.target.value)}
                placeholder={t("settings.currentVkPlaceholder")}
                className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("pushVaultKey")}`}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={savingPush}
              onClick={closeChannelModal}
              className="rounded-2xl bg-zinc-500/12 px-4 py-2.5 text-xs font-semibold transition hover:bg-zinc-500/20 disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={savingPush}
              className="ios-btn-primary rounded-2xl px-5 py-2.5 text-xs font-semibold"
            >
              {savingPush
                ? t("settings.verifyingAndSaving")
                : editingChannel
                  ? t("settings.verifyAndUpdateChannel")
                  : t("settings.verifyAndAddChannel")}
            </button>
          </div>
        </form>
      </IosModal>

      {/* Delete / Set-Default Re-auth Modal */}
      <IosModal
        open={Boolean(pendingAction)}
        onClose={() => {
          if (submittingAction) return;
          setPendingAction(null);
          setActionPassword("");
          setActionVaultKey("");
        }}
        disableClose={submittingAction}
        title={
          pendingAction?.kind === "delete"
            ? t("settings.confirmDeleteChannelTitle")
            : t("settings.confirmSetDefaultTitle")
        }
        subtitle={
          pendingAction
            ? t("settings.targetChannelSubtitle", {
                label: pendingAction.channel.label,
                provider: PUSH_PROVIDER_META[pendingAction.channel.type].shortName,
                hint: pendingAction.channel.maskedHint,
              })
            : undefined
        }
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleConfirmPendingAction} className="space-y-4">
          <p className="text-xs leading-relaxed text-[var(--ios-subtext)]">
            {pendingAction?.kind === "delete"
              ? t("settings.confirmDeleteChannelBody")
              : t("settings.confirmSetDefaultBody")}
          </p>

          <div className="space-y-2.5">
            <input
              type="password"
              autoComplete="current-password"
              value={actionPassword}
              onFocus={() => clearFieldError("actionPassword")}
              onChange={(e) => setActionPassword(e.target.value)}
              placeholder={t("settings.currentPwdPlaceholder")}
              className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("actionPassword")}`}
            />
            <input
              type="password"
              value={actionVaultKey}
              onFocus={() => clearFieldError("actionVaultKey")}
              onChange={(e) => setActionVaultKey(e.target.value)}
              placeholder={t("settings.currentVkPlaceholder")}
              className={`ios-input w-full rounded-2xl px-3.5 py-2.5 text-sm ${fieldErrorClass("actionVaultKey")}`}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={submittingAction}
              onClick={() => {
                setPendingAction(null);
                setActionPassword("");
                setActionVaultKey("");
              }}
              className="rounded-2xl bg-zinc-500/12 px-4 py-2.5 text-xs font-semibold transition hover:bg-zinc-500/20 disabled:opacity-50"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={submittingAction}
              className={`rounded-2xl px-5 py-2.5 text-xs font-semibold text-white transition disabled:opacity-50 ${
                pendingAction?.kind === "delete"
                  ? "bg-[#FF3B30] hover:bg-[#E0352B]"
                  : "ios-btn-primary"
              }`}
            >
              {submittingAction
                ? t("common.processing")
                : pendingAction?.kind === "delete"
                  ? t("settings.verifyAndRemove")
                  : t("settings.verifyAndSetDefault")}
            </button>
          </div>
        </form>
      </IosModal>
    </>
  );
}
