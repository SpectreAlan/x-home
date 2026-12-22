"use client";

import React, { useState } from "react";
import {
  BellRing,
  CheckCircle2,
  Pencil,
  Plus,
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
  const [testingPush, setTestingPush] = useState(false);
  const [pushTested, setPushTested] = useState(false);
  const [savingPush, setSavingPush] = useState(false);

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
      "pushLoginPassword" | "pushVaultKey" | "actionPassword" | "actionVaultKey"
    >();

  const openAddChannelModal = () => {
    setEditingChannel(null);
    setChannelDraft(createEmptyPushDraft("bark"));
    setChannelSetDefault(pushChannels.length === 0);
    setPushLoginPassword("");
    setPushVaultKey("");
    setPushTested(false);
    setInvalidPushField(null);
    clearAllErrors();
    setChannelModalOpen(true);
  };

  const openEditChannelModal = (ch: PublicPushChannel) => {
    setEditingChannel(ch);
    setChannelDraft(createDraftFromPublicChannel(ch));
    setChannelSetDefault(ch.isDefault);
    setPushLoginPassword("");
    setPushVaultKey("");
    setPushTested(false);
    setInvalidPushField(null);
    clearAllErrors();
    setChannelModalOpen(true);
  };

  const closeChannelModal = () => {
    setChannelModalOpen(false);
    setEditingChannel(null);
    setPushLoginPassword("");
    setPushVaultKey("");
    setPushTested(false);
    setInvalidPushField(null);
    clearAllErrors();
  };

  const handleTestPush = async () => {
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
    setInvalidPushField(null);

    setTestingPush(true);
    try {
      await securePost("/api/auth/test-push", {
        channelId: isEditingSameType ? editingChannel?.id : undefined,
        config: buildPushConfigPatch(channelDraft),
      });
      setPushTested(true);
      showToast(
        t("register.testPushSent", {
          provider: PUSH_PROVIDER_META[channelDraft.type].name,
        }),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("register.testPushFailed"),
        "error"
      );
    } finally {
      setTestingPush(false);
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
      await upsertPushChannel({
        currentPassword: pushLoginPassword,
        currentVaultKey: pushVaultKey,
        channelId: editingChannel?.id,
        label: channelDraft.label.trim() || undefined,
        isDefault: channelSetDefault,
        config: buildPushConfigPatch(channelDraft),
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
              <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#34C759]">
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
        onClose={closeChannelModal}
        title={
          editingChannel
            ? t("settings.editChannelTitle")
            : t("settings.addChannelTitle")
        }
        subtitle={t("settings.channelModalSubtitle")}
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSaveChannel} className="space-y-4">
          <PushChannelFields
            draft={channelDraft}
            onChange={(next) => {
              setChannelDraft(next);
              if (next.type !== channelDraft.type) {
                setInvalidPushField(null);
              }
              setPushTested(false);
            }}
            editingChannel={editingChannel}
            invalidField={invalidPushField}
            onClearInvalidField={(f) => {
              if (invalidPushField === f) setInvalidPushField(null);
            }}
            onTestPush={handleTestPush}
            testingPush={testingPush}
            pushTested={pushTested}
            showLabelField
            compact
            onNotify={(msg, kind) => showToast(msg, kind)}
          />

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
              onClick={closeChannelModal}
              className="rounded-2xl bg-zinc-500/12 px-4 py-2.5 text-xs font-semibold transition hover:bg-zinc-500/20"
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
          setPendingAction(null);
          setActionPassword("");
          setActionVaultKey("");
        }}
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
              onClick={() => {
                setPendingAction(null);
                setActionPassword("");
                setActionVaultKey("");
              }}
              className="rounded-2xl bg-zinc-500/12 px-4 py-2.5 text-xs font-semibold transition hover:bg-zinc-500/20"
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
