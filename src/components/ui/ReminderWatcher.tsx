"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { BellRing, CheckCircle2, Clock, Volume2, X } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useVaultData } from "@/components/providers/VaultDataProvider";
import { useVault } from "@/components/providers/VaultProvider";
import {
  formatAdvanceLabel,
  formatReminderDateTime,
  formatRepeatLabel,
} from "@/lib/reminder-format";
import { playReminderChime, primeReminderAudio } from "@/lib/reminder-sound";
import type { DecryptedReminder } from "@/lib/types";
import { completeReminder, triggerReminderPush } from "@/lib/vault-service";

interface ActiveAlert {
  key: string;
  phase: "advance" | "due";
  reminder: DecryptedReminder;
  triggeredAt: number;
}

export function ReminderWatcher() {
  const { user, dek, isUnlocked } = useVault();
  const { reminders, setReminders, refreshReminders } = useVaultData();
  const { showToast } = useToast();
  const { locale, t } = useI18n();

  const remindersRef = useRef<DecryptedReminder[]>([]);
  const reminderSoundEnabledRef = useRef<boolean>(true);
  const firedKeysRef = useRef<Set<string>>(new Set());
  const [alerts, setAlerts] = useState<ActiveAlert[]>([]);
  const [completingId, setCompletingId] = useState<string | null>(null);

  useEffect(() => {
    remindersRef.current = reminders;
    // Keep onscreen alert banners in sync when reminders are completed, rescheduled, or deleted elsewhere
    setAlerts((prev) => {
      if (prev.length === 0) return prev;
      const byId = new Map(reminders.map((r) => [r.id, r]));
      let changed = false;
      const next: ActiveAlert[] = [];
      for (const a of prev) {
        const latest = byId.get(a.reminder.id);
        if (
          !latest ||
          latest.isCompleted ||
          latest.nextTriggerAt !== a.reminder.nextTriggerAt
        ) {
          changed = true;
          continue;
        }
        next.push(latest === a.reminder ? a : { ...a, reminder: latest });
        if (latest !== a.reminder) changed = true;
      }
      return changed ? next : prev;
    });
  }, [reminders]);

  useEffect(() => {
    reminderSoundEnabledRef.current = user?.reminderSoundEnabled ?? true;
  }, [user?.reminderSoundEnabled]);

  useEffect(() => {
    primeReminderAudio();
  }, []);

  useEffect(() => {
    if (!isUnlocked || !dek || !user?.id) {
      remindersRef.current = [];
      firedKeysRef.current.clear();
      setAlerts([]);
      return;
    }

    // 延后一个 microtask 触发首次拉取：在首页解锁时让 HomePage 的 refreshAllVault (/api/vault/sync)
    // 先占位 inFlightRef.reminders，从而复用同一次聚合请求，彻底省掉重复的 /api/reminders 往返。
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void refreshReminders({ silent: true, backgroundPoll: true }).catch(
        () => {}
      );
    });

    const syncTimer = window.setInterval(() => {
      // Pause foreground polling while tab is hidden (offline alerts are delivered by Cron)
      // and mark backgroundPoll so server-side idle auto-lock is never inadvertently extended.
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      void refreshReminders({
        force: true,
        silent: true,
        backgroundPoll: true,
      }).catch(() => {});
    }, 60_000);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refreshReminders({ silent: true, backgroundPoll: true }).catch(
          () => {}
        );
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(syncTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isUnlocked, dek, user?.id, refreshReminders]);

  useEffect(() => {
    if (!isUnlocked || !dek || !user?.id) return;

    const checkDue = () => {
      const now = Date.now();
      const list = remindersRef.current;

      for (const r of list) {
        if (r.isCompleted) continue;

        const dueMs = new Date(r.nextTriggerAt).getTime();
        const advMs = r.advanceTriggerAt
          ? new Date(r.advanceTriggerAt).getTime()
          : null;

        const triggerPhase = (phase: "advance" | "due") => {
          const triggerIso =
            phase === "advance"
              ? r.advanceTriggerAt || r.nextTriggerAt
              : r.nextTriggerAt;
          const fireKey = `${r.id}:${triggerIso}:${phase}`;
          if (firedKeysRef.current.has(fireKey)) return;
          firedKeysRef.current.add(fireKey);

          const advanceLabel = formatAdvanceLabel(r.data, locale);
          const repeatLabel = formatRepeatLabel(r.data, locale);
          const eventTimeText = formatReminderDateTime(r.nextTriggerAt, locale);

          // 1. Play crisp iOS Web Audio chime (respects user's DB-backed preference)
          if (reminderSoundEnabledRef.current) {
            void playReminderChime(phase);
          }

          // 2. Pop in-app iOS reminder banner + Toast
          setAlerts((prev) => {
            if (prev.some((a) => a.key === fireKey)) return prev;
            return [
              { key: fireKey, phase, reminder: r, triggeredAt: now },
              ...prev.slice(0, 4),
            ];
          });

          showToast(
            phase === "advance"
              ? t("reminderWatcher.advanceToast", {
                  title: r.data.title,
                  label: advanceLabel || t("reminderWatcher.startingSoon"),
                })
              : t("reminderWatcher.dueToast", { title: r.data.title }),
            "info"
          );

          // 3. Optional native browser Notification if granted
          if (
            typeof window !== "undefined" &&
            "Notification" in window &&
            Notification.permission === "granted"
          ) {
            try {
              new Notification(
                phase === "advance"
                  ? t("reminderWatcher.notifAdvanceTitle", {
                      title: r.data.title,
                    })
                  : t("reminderWatcher.notifDueTitle", {
                      title: r.data.title,
                    }),
                {
                  body:
                    phase === "advance"
                      ? t("reminderWatcher.notifAdvanceBody", {
                          label:
                            advanceLabel || t("reminderWatcher.startingSoon"),
                          time: eventTimeText,
                        })
                      : t("reminderWatcher.notifDueBody", {
                          time: eventTimeText,
                          repeat: repeatLabel,
                        }),
                  icon: "/icon.svg",
                  tag: fireKey,
                }
              );
            } catch {
              // Ignore browser Notification exceptions
            }
          }

          // 4. Push via configured channels (server atomically CAS-deduplicates across tabs & Cron)
          void triggerReminderPush({
            id: r.id,
            phase,
            title: r.data.title,
            advanceLabel,
            repeatLabel,
            eventTimeText,
          })
            .then(() => {
              const notifiedAt = new Date().toISOString();
              setReminders((prev) =>
                prev.map((item) =>
                  item.id === r.id
                    ? phase === "advance"
                      ? { ...item, advanceNotifiedAt: notifiedAt }
                      : { ...item, dueNotifiedAt: notifiedAt }
                    : item
                )
              );
            })
            .catch(() => {});
        };

        // Check due phase first
        if (!Number.isNaN(dueMs) && now >= dueMs && !r.dueNotifiedAt) {
          triggerPhase("due");
          continue;
        }

        // Check advance phase when due hasn't passed yet
        if (
          advMs !== null &&
          !Number.isNaN(advMs) &&
          now >= advMs &&
          now < dueMs &&
          !r.advanceNotifiedAt
        ) {
          triggerPhase("advance");
        }
      }
    };

    checkDue();
    const timer = window.setInterval(checkDue, 5_000);
    return () => window.clearInterval(timer);
  }, [isUnlocked, dek, user?.id, setReminders, showToast, locale, t]);

  const handleCompleteFromAlert = async (alert: ActiveAlert) => {
    if (!dek || !user?.id) return;
    setCompletingId(alert.reminder.id);
    try {
      const res = await completeReminder(dek, alert.reminder, {
        ownerUserId: user.id,
      });
      setReminders((prev) =>
        prev.map((x) => (x.id === alert.reminder.id ? res.item : x))
      );
      setAlerts((prev) =>
        prev.filter((a) => a.reminder.id !== alert.reminder.id)
      );
      showToast(
        res.advancedToNextCycle
          ? t("reminderWatcher.advancedToast", {
              time: formatReminderDateTime(res.item.nextTriggerAt, locale),
            })
          : t("reminderWatcher.completedToast", {
              title: alert.reminder.data.title,
            }),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("common.operationFailed"),
        "error"
      );
    } finally {
      setCompletingId(null);
    }
  };

  if (alerts.length === 0) return null;

  return (
    <div
      aria-live="assertive"
      className="pointer-events-none fixed right-4 top-4 z-[60] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2.5 sm:right-6 sm:top-6"
    >
      <AnimatePresence>
        {alerts.map((alert) => {
          const isAdvance = alert.phase === "advance";
          const advLabel = formatAdvanceLabel(alert.reminder.data, locale);
          return (
            <motion.div
              key={alert.key}
              initial={{ opacity: 0, y: -16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.96 }}
              className="ios-glass pointer-events-auto rounded-[24px] border border-[var(--ios-border)] p-4 shadow-2xl shadow-black/20"
            >
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-white shadow-sm ${
                    isAdvance
                      ? "bg-gradient-to-br from-[#FF9F0A] to-[#FF9500]"
                      : "bg-gradient-to-br from-[#FF3B30] to-[#FF2D55]"
                  }`}
                >
                  <BellRing className="h-5 w-5 animate-bounce" />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isAdvance
                          ? "bg-[#FF9500]/15 text-[#FF9500]"
                          : "bg-[#FF3B30]/15 text-[#FF3B30]"
                      }`}
                    >
                      <Clock className="h-3 w-3" />
                      {isAdvance
                        ? t("reminderWatcher.advanceBadge", {
                            suffix: advLabel ? ` · ${advLabel}` : "",
                          })
                        : t("reminderWatcher.dueBadge")}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setAlerts((prev) =>
                          prev.filter((x) => x.key !== alert.key)
                        )
                      }
                      aria-label={t("reminderWatcher.closeBanner")}
                      className="rounded-full p-1 text-[var(--ios-subtext)] hover:bg-zinc-500/15"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <h4 className="mt-1 truncate text-sm font-bold">
                    {alert.reminder.data.title}
                  </h4>
                  <p className="mt-0.5 text-[11px] text-[var(--ios-subtext)]">
                    {t("reminderWatcher.scheduledTime", {
                      time: formatReminderDateTime(
                        alert.reminder.nextTriggerAt,
                        locale
                      ),
                    })}
                    {" · "}
                    {formatRepeatLabel(alert.reminder.data, locale)}
                  </p>
                  {alert.reminder.data.note && (
                    <p className="mt-1 line-clamp-2 text-[11px] text-[var(--ios-subtext)]">
                      {alert.reminder.data.note}
                    </p>
                  )}

                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={completingId === alert.reminder.id}
                      onClick={() => void handleCompleteFromAlert(alert)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#34C759] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {completingId === alert.reminder.id
                        ? t("common.processing")
                        : alert.reminder.data.repeatType === "none"
                          ? t("reminderWatcher.completeAndClose")
                          : t("reminderWatcher.completeNextCycle")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void playReminderChime(alert.phase)}
                      title={t("reminderWatcher.replayChime")}
                      className="rounded-xl bg-zinc-500/12 p-1.5 text-[var(--ios-text)] transition hover:bg-zinc-500/20"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
