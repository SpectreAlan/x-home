"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { ClientApiError, securePost } from "@/lib/api-client";
import {
  computeDekProof,
  deriveKEK,
  generateVersionedVaultSalt,
  importDEK,
  unwrapBytesWithKEK,
  verifyRotatedVaultMaterial,
  wrapBytesWithKEK,
} from "@/lib/crypto/vault";
import type { Locale } from "@/lib/i18n/types";
import type {
  PublicPushChannel,
  PushChannelConfigPatch,
} from "@/lib/push/types";
import type { ReminderPushMode, UserProfile } from "@/lib/types";

const MAX_HEARTBEAT_INTERVAL_MS = 25_000;
const MIN_HEARTBEAT_INTERVAL_MS = 10_000;

export interface UnlockOptions {
  profileOverride?: UserProfile;
}

interface VaultContextValue {
  user: UserProfile | null;
  dek: CryptoKey | null;
  loading: boolean;
  isUnlocked: boolean;
  redirectingToLogin: boolean;
  serverLockSyncFailed: boolean;
  serverLogoutFailed: boolean;
  unlockWithVaultKey: (
    vaultKey: string,
    opts?: UnlockOptions
  ) => Promise<boolean>;
  lockVault: (reason?: "manual" | "timeout") => Promise<void>;
  retryServerLock: () => Promise<boolean>;
  updateAutoLock: (
    enabled: boolean,
    minutes: number,
    currentPassword?: string
  ) => Promise<void>;
  updateLocale: (next: Locale) => Promise<void>;
  updateReminderPrefs: (prefs: {
    reminderSoundEnabled: boolean;
    reminderPushEnabled: boolean;
    reminderPushMode?: ReminderPushMode;
    reminderPushChannelIds?: string[];
  }) => Promise<void>;
  upsertPushChannel: (params: {
    currentPassword: string;
    currentVaultKey: string;
    channelId?: string;
    label?: string;
    isDefault?: boolean;
    config: PushChannelConfigPatch;
    verifiedToken?: string;
  }) => Promise<PublicPushChannel[]>;
  deletePushChannel: (params: {
    currentPassword: string;
    currentVaultKey: string;
    channelId: string;
  }) => Promise<PublicPushChannel[]>;
  setDefaultPushChannel: (params: {
    currentPassword: string;
    currentVaultKey: string;
    channelId: string;
  }) => Promise<PublicPushChannel[]>;
  changeVaultKey: (params: {
    currentPassword: string;
    currentVaultKey: string;
    newVaultKey: string;
  }) => Promise<void>;
  updateUsername: (params: {
    currentPassword: string;
    newUsername: string;
  }) => Promise<{ username: string; usernameChangedAt: string }>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
}

const VaultContext = createContext<VaultContextValue | null>(null);

const PUBLIC_PATHS = ["/login", "/register"];

/**
 * 全局零知识保险库会话上下文：
 * - 用户 DEK 以不可导出 CryptoKey 仅驻留内存，页面硬刷新即自动回落至服务端同步锁屏态；
 * - 统一管理手动锁屏、空闲倒计时自动锁屏（按最后一次交互重置，切后台持续按墙钟计时）与服务端心跳同步；
 * - 连续 3 次解锁失败立即清空内存密钥并从锁屏页直接 `location.replace("/login")`，不闪现底层页面内容。
 */
export function VaultProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { showToast } = useToast();
  const { locale, setLocale, syncLocaleFromUser, t } = useI18n();

  const [user, setUser] = useState<UserProfile | null>(null);
  const [dek, setDek] = useState<CryptoKey | null>(null);
  const [loading, setLoading] = useState(true);
  const [redirectingToLogin, setRedirectingToLogin] = useState(false);
  const [serverLockSyncFailed, setServerLockSyncFailed] = useState(false);
  const [serverLogoutFailed, setServerLogoutFailed] = useState(false);

  const dekRef = useRef<CryptoKey | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const lastThrottleRef = useRef<number>(0);
  const lastHeartbeatRef = useRef<number>(Date.now());
  const lockingRef = useRef<boolean>(false);
  const loggingOutRef = useRef<boolean>(false);

  useEffect(() => {
    dekRef.current = dek;
  }, [dek]);

  const isPublicPage = PUBLIC_PATHS.some((p) => pathname.startsWith(p));

  const clearMemoryVault = useCallback(() => {
    dekRef.current = null;
    setDek(null);
  }, []);

  const redirectToLoginImmediately = useCallback(() => {
    clearMemoryVault();
    setRedirectingToLogin(true);
    window.location.replace("/login");
  }, [clearMemoryVault]);

  const refreshProfile = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const res = await securePost<{ user: UserProfile }>("/api/auth/me", {});
      // If memory DEK is absent (e.g., after hard browser refresh) while server session is still unlocked,
      // immediately synchronize server session into locked state so UI and server stay consistent!
      if (!dekRef.current && !res.user.isLocked) {
        try {
          await securePost("/api/auth/lock-state", { action: "lock" });
          res.user.isLocked = true;
          setServerLockSyncFailed(false);
        } catch {
          setServerLockSyncFailed(true);
        }
      }
      setUser(res.user);
      syncLocaleFromUser(res.user.locale);
      if (res.user.isLocked) {
        clearMemoryVault();
      }
      return res.user;
    } catch (err) {
      clearMemoryVault();
      if (
        err instanceof ClientApiError &&
        err.status === 401 &&
        !isPublicPage
      ) {
        setRedirectingToLogin(true);
        setUser(null);
        window.location.replace("/login");
        return null;
      }
      setUser(null);
      return null;
    }
  }, [clearMemoryVault, isPublicPage, syncLocaleFromUser]);

  useEffect(() => {
    if (isPublicPage) {
      setRedirectingToLogin(false);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    refreshProfile().finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [isPublicPage, refreshProfile]);

  useEffect(() => {
    const onServerLocked = () => {
      clearMemoryVault();
      setServerLockSyncFailed(false);
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      void refreshProfile();
    };
    const onSessionRevoked = () => {
      clearMemoryVault();
      if (!PUBLIC_PATHS.some((p) => window.location.pathname.startsWith(p))) {
        setRedirectingToLogin(true);
        showToast(t("vault.sessionExpired"), "error");
        window.location.replace("/login");
      } else {
        setUser(null);
      }
    };
    window.addEventListener("xhome:server-locked", onServerLocked);
    window.addEventListener("xhome:session-revoked", onSessionRevoked);
    return () => {
      window.removeEventListener("xhome:server-locked", onServerLocked);
      window.removeEventListener("xhome:session-revoked", onSessionRevoked);
    };
  }, [clearMemoryVault, refreshProfile, showToast, t]);

  const logout = useCallback(async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    // Always wipe local keys immediately
    clearMemoryVault();
    try {
      await securePost<{ loggedOut: boolean; serverRevoked: boolean }>(
        "/api/auth/logout",
        {}
      );
      setServerLogoutFailed(false);
      setServerLockSyncFailed(false);
      redirectToLoginImmediately();
    } catch {
      // Do NOT falsely claim server logout succeeded when revocation request failed
      loggingOutRef.current = false;
      setServerLogoutFailed(true);
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      showToast(t("vault.logoutServerFailed"), "error");
    }
  }, [clearMemoryVault, redirectToLoginImmediately, showToast, t]);

  const retryServerLock = useCallback(async (): Promise<boolean> => {
    try {
      await securePost("/api/auth/lock-state", { action: "lock" });
      setServerLockSyncFailed(false);
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      showToast(t("vault.serverLockSynced"), "success");
      return true;
    } catch {
      setServerLockSyncFailed(true);
      showToast(t("vault.serverLockRetryFailed"), "error");
      return false;
    }
  }, [showToast, t]);

  const lockVault = useCallback(
    async (reason: "manual" | "timeout" = "manual") => {
      if (lockingRef.current) return;
      lockingRef.current = true;
      try {
        clearMemoryVault();
        setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
        try {
          await securePost("/api/auth/lock-state", { action: "lock" });
          setServerLockSyncFailed(false);
          if (reason === "timeout") {
            showToast(t("vault.lockedTimeoutToast"), "info");
          } else {
            showToast(t("vault.lockedManualToast"), "info");
          }
        } catch {
          setServerLockSyncFailed(true);
          showToast(t("vault.lockSyncFailedToast"), "error");
        }
      } finally {
        lockingRef.current = false;
      }
    },
    [clearMemoryVault, showToast, t]
  );

  const isUnlocked = Boolean(user && dek && !user.isLocked);

  // Unified local inactivity countdown + dynamic server activity heartbeat
  // Resets countdown on real user interactions (click/touch/scroll/wheel/keydown) while visible;
  // continues wall-clock timing when tab is hidden or browser is backgrounded.
  useEffect(() => {
    if (
      !user ||
      !isUnlocked ||
      isPublicPage ||
      !user.autoLockEnabled ||
      user.isLocked
    ) {
      return;
    }

    const timeoutMs = Math.max(1, user.autoLockMinutes) * 60_000;
    // Keep server `sessions.last_seen_at` strictly fresher than `timeoutMs` (e.g. 15s for 1-minute auto-lock)
    const heartbeatIntervalMs = Math.min(
      MAX_HEARTBEAT_INTERVAL_MS,
      Math.max(MIN_HEARTBEAT_INTERVAL_MS, Math.floor(timeoutMs / 4))
    );
    const nowInit = Date.now();
    lastActivityRef.current = nowInit;
    lastHeartbeatRef.current = nowInit;
    lastThrottleRef.current = 0;

    let heartbeatInFlight = false;
    const sendHeartbeat = (now: number) => {
      if (heartbeatInFlight || document.hidden) return;
      heartbeatInFlight = true;
      lastHeartbeatRef.current = now;
      securePost("/api/auth/lock-state", { action: "heartbeat" })
        .catch(() => {})
        .finally(() => {
          heartbeatInFlight = false;
        });
    };

    const recordActivity = () => {
      if (document.hidden) return;
      const now = Date.now();
      // If wall-clock inactivity already exceeded timeout (e.g. tab just woke up), lock immediately
      if (now - lastActivityRef.current >= timeoutMs) {
        void lockVault("timeout");
        return;
      }
      if (now - lastThrottleRef.current < 500) return;
      lastThrottleRef.current = now;
      lastActivityRef.current = now;

      if (now - lastHeartbeatRef.current >= heartbeatIntervalMs) {
        sendHeartbeat(now);
      }
    };

    const checkTimeoutAndSync = () => {
      const now = Date.now();
      if (now - lastActivityRef.current >= timeoutMs) {
        void lockVault("timeout");
        return;
      }
      // Flush any unsynced recent activity to server so server `last_seen_at` never lags past `timeoutMs`
      if (
        !document.hidden &&
        lastActivityRef.current > lastHeartbeatRef.current &&
        now - lastHeartbeatRef.current >= heartbeatIntervalMs
      ) {
        sendHeartbeat(now);
      }
    };

    const windowEvents: (keyof WindowEventMap)[] = [
      "click",
      "mousedown",
      "pointerdown",
      "touchstart",
      "keydown",
      "wheel",
    ];

    windowEvents.forEach((ev) =>
      window.addEventListener(ev, recordActivity, {
        passive: true,
        capture: true,
      })
    );
    // Use capture on document so scroll inside inner overflow containers (lists/modals) also resets timer
    document.addEventListener("scroll", recordActivity, {
      passive: true,
      capture: true,
    });
    document.addEventListener("visibilitychange", checkTimeoutAndSync);
    window.addEventListener("focus", checkTimeoutAndSync);
    const timer = window.setInterval(checkTimeoutAndSync, 1000);

    return () => {
      windowEvents.forEach((ev) =>
        window.removeEventListener(ev, recordActivity, { capture: true })
      );
      document.removeEventListener("scroll", recordActivity, { capture: true });
      document.removeEventListener("visibilitychange", checkTimeoutAndSync);
      window.removeEventListener("focus", checkTimeoutAndSync);
      window.clearInterval(timer);
    };
  }, [
    user?.id,
    user?.autoLockEnabled,
    user?.autoLockMinutes,
    user?.isLocked,
    isUnlocked,
    isPublicPage,
    lockVault,
  ]);

  const unlockWithVaultKey = useCallback(
    async (vaultKey: string, opts?: UnlockOptions): Promise<boolean> => {
      const profile = opts?.profileOverride || user;
      if (!profile) {
        throw new Error(t("vault.noUserRelogin"));
      }

      const isFromLockScreen = !opts?.profileOverride;
      const kek = await deriveKEK(vaultKey, profile.vaultSalt);

      let rawDek: Uint8Array | null = null;

      try {
        try {
          rawDek = await unwrapBytesWithKEK(profile.dekWrappedUser, kek);
        } catch {
          if (isFromLockScreen) {
            const failRes = await securePost<{
              loggedOut: boolean;
              failedAttempts: number;
              remaining: number;
            }>("/api/auth/lock-state", { action: "unlock-failed" });

            if (failRes.loggedOut) {
              redirectToLoginImmediately();
              return false;
            }

            setUser((prev) =>
              prev
                ? {
                    ...prev,
                    isLocked: true,
                    lockFailedAttempts: failRes.failedAttempts,
                  }
                : prev
            );
            throw new Error(t("vault.invalidVaultKey"));
          }
          throw new Error(t("vault.invalidVaultKeyDecrypt"));
        }

        const importedDek = await importDEK(rawDek);

        const dekProof = await computeDekProof(rawDek, profile.vaultSalt);
        const unlockRes = await securePost<{
          unlocked: boolean;
          loggedOut?: boolean;
          failedAttempts?: number;
          remaining?: number;
        }>("/api/auth/lock-state", {
          action: "unlock",
          dekProof,
        });

        if (!unlockRes.unlocked) {
          if (unlockRes.loggedOut) {
            redirectToLoginImmediately();
            return false;
          }
          if (typeof unlockRes.failedAttempts === "number") {
            setUser((prev) =>
              prev
                ? {
                    ...prev,
                    isLocked: true,
                    lockFailedAttempts: unlockRes.failedAttempts!,
                  }
                : prev
            );
          }
          throw new Error(t("vault.unlockVerifyFailed"));
        }

        const unlockedProfile: UserProfile = {
          ...profile,
          isLocked: false,
          lockFailedAttempts: 0,
        };

        dekRef.current = importedDek;
        setServerLockSyncFailed(false);
        setServerLogoutFailed(false);
        setRedirectingToLogin(false);
        setUser(unlockedProfile);
        syncLocaleFromUser(unlockedProfile.locale);
        setDek(importedDek);
        const now = Date.now();
        lastActivityRef.current = now;
        lastHeartbeatRef.current = now;
        return true;
      } finally {
        rawDek?.fill(0);
      }
    },
    [user, redirectToLoginImmediately, syncLocaleFromUser, t]
  );

  const updateLocale = useCallback(
    async (next: Locale) => {
      const prevLocale = user?.locale || locale;
      setLocale(next);
      setUser((prev) => (prev ? { ...prev, locale: next } : prev));
      try {
        await securePost<{ updated: boolean; locale: Locale }>(
          "/api/auth/update-settings",
          {
            action: "update-locale",
            locale: next,
          }
        );
      } catch (err) {
        setLocale(prevLocale);
        setUser((prev) => (prev ? { ...prev, locale: prevLocale } : prev));
        throw err;
      }
    },
    [locale, setLocale, user?.locale]
  );

  const updateReminderPrefs = useCallback(
    async (prefs: {
      reminderSoundEnabled: boolean;
      reminderPushEnabled: boolean;
      reminderPushMode?: ReminderPushMode;
      reminderPushChannelIds?: string[];
    }) => {
      const prevSound = user?.reminderSoundEnabled ?? true;
      const prevPush = user?.reminderPushEnabled ?? true;
      const prevMode: ReminderPushMode =
        user?.reminderPushMode === "selected" ? "selected" : "all";
      const prevIds = user?.reminderPushChannelIds ?? [];

      const nextMode = prefs.reminderPushMode ?? prevMode;
      const nextIds = prefs.reminderPushChannelIds ?? prevIds;

      setUser((prev) =>
        prev
          ? {
              ...prev,
              reminderSoundEnabled: prefs.reminderSoundEnabled,
              reminderPushEnabled: prefs.reminderPushEnabled,
              reminderPushMode: nextMode,
              reminderPushChannelIds: nextIds,
            }
          : prev
      );
      try {
        const res = await securePost<{
          reminderSoundEnabled: boolean;
          reminderPushEnabled: boolean;
          reminderPushMode: ReminderPushMode;
          reminderPushChannelIds: string[];
        }>("/api/auth/update-settings", {
          action: "update-reminder-prefs",
          reminderSoundEnabled: prefs.reminderSoundEnabled,
          reminderPushEnabled: prefs.reminderPushEnabled,
          reminderPushMode: nextMode,
          reminderPushChannelIds: nextIds,
        });
        setUser((prev) =>
          prev
            ? {
                ...prev,
                reminderSoundEnabled: res.reminderSoundEnabled,
                reminderPushEnabled: res.reminderPushEnabled,
                reminderPushMode:
                  res.reminderPushMode === "selected" ? "selected" : "all",
                reminderPushChannelIds: Array.isArray(
                  res.reminderPushChannelIds
                )
                  ? res.reminderPushChannelIds
                  : [],
              }
            : prev
        );
      } catch (err) {
        setUser((prev) =>
          prev
            ? {
                ...prev,
                reminderSoundEnabled: prevSound,
                reminderPushEnabled: prevPush,
                reminderPushMode: prevMode,
                reminderPushChannelIds: prevIds,
              }
            : prev
        );
        throw err;
      }
    },
    [
      user?.reminderPushChannelIds,
      user?.reminderPushEnabled,
      user?.reminderPushMode,
      user?.reminderSoundEnabled,
    ]
  );

  const updateAutoLock = useCallback(
    async (enabled: boolean, minutes: number, currentPassword?: string) => {
      const res = await securePost<{
        autoLockEnabled: boolean;
        autoLockMinutes: number;
      }>("/api/auth/update-settings", {
        action: "update-auto-lock",
        autoLockEnabled: enabled,
        autoLockMinutes: minutes,
        currentPassword: currentPassword || undefined,
      });

      setUser((prev) =>
        prev
          ? {
              ...prev,
              autoLockEnabled: res.autoLockEnabled,
              autoLockMinutes: res.autoLockMinutes,
            }
          : prev
      );
      const now = Date.now();
      lastActivityRef.current = now;
      lastHeartbeatRef.current = now;
    },
    []
  );

  const computeCurrentDekProof = useCallback(
    async (currentVaultKey: string): Promise<string> => {
      if (!user) throw new Error(t("vault.noCurrentAccount"));
      const kek = await deriveKEK(currentVaultKey, user.vaultSalt);
      let rawDek: Uint8Array | null = null;
      try {
        try {
          rawDek = await unwrapBytesWithKEK(user.dekWrappedUser, kek);
        } catch {
          throw new Error(t("vault.invalidCurrentVaultKey"));
        }
        return await computeDekProof(rawDek, user.vaultSalt);
      } finally {
        rawDek?.fill(0);
      }
    },
    [user, t]
  );

  const upsertPushChannel = useCallback(
    async (params: {
      currentPassword: string;
      currentVaultKey: string;
      channelId?: string;
      label?: string;
      isDefault?: boolean;
      config: PushChannelConfigPatch;
      verifiedToken?: string;
    }): Promise<PublicPushChannel[]> => {
      const dekProof = await computeCurrentDekProof(params.currentVaultKey);
      const res = await securePost<{
        updated: boolean;
        email?: string | null;
        pushChannels: PublicPushChannel[];
      }>("/api/auth/update-settings", {
        action: "upsert-push-channel",
        currentPassword: params.currentPassword,
        dekProof,
        channelId: params.channelId,
        label: params.label,
        isDefault: params.isDefault,
        config: params.config,
        verifiedToken: params.verifiedToken,
      });
      setUser((prev) =>
        prev
          ? {
              ...prev,
              email: res.email !== undefined ? res.email : prev.email,
              hasPushKey: res.pushChannels.length > 0,
              pushChannels: res.pushChannels,
            }
          : prev
      );
      return res.pushChannels;
    },
    [computeCurrentDekProof]
  );

  const deletePushChannel = useCallback(
    async (params: {
      currentPassword: string;
      currentVaultKey: string;
      channelId: string;
    }): Promise<PublicPushChannel[]> => {
      const dekProof = await computeCurrentDekProof(params.currentVaultKey);
      const res = await securePost<{
        updated: boolean;
        email?: string | null;
        pushChannels: PublicPushChannel[];
        reminderPushChannelIds?: string[];
      }>("/api/auth/update-settings", {
        action: "delete-push-channel",
        currentPassword: params.currentPassword,
        dekProof,
        channelId: params.channelId,
      });
      setUser((prev) =>
        prev
          ? {
              ...prev,
              email: res.email !== undefined ? res.email : prev.email,
              hasPushKey: res.pushChannels.length > 0,
              pushChannels: res.pushChannels,
              reminderPushChannelIds: Array.isArray(res.reminderPushChannelIds)
                ? res.reminderPushChannelIds
                : prev.reminderPushChannelIds.filter(
                    (id) => id !== params.channelId
                  ),
            }
          : prev
      );
      return res.pushChannels;
    },
    [computeCurrentDekProof]
  );

  const setDefaultPushChannel = useCallback(
    async (params: {
      currentPassword: string;
      currentVaultKey: string;
      channelId: string;
    }): Promise<PublicPushChannel[]> => {
      const dekProof = await computeCurrentDekProof(params.currentVaultKey);
      const res = await securePost<{
        updated: boolean;
        pushChannels: PublicPushChannel[];
      }>("/api/auth/update-settings", {
        action: "set-default-push-channel",
        currentPassword: params.currentPassword,
        dekProof,
        channelId: params.channelId,
      });
      setUser((prev) =>
        prev
          ? {
              ...prev,
              hasPushKey: res.pushChannels.length > 0,
              pushChannels: res.pushChannels,
            }
          : prev
      );
      return res.pushChannels;
    },
    [computeCurrentDekProof]
  );

  const changeVaultKey = useCallback(
    async (params: {
      currentPassword: string;
      currentVaultKey: string;
      newVaultKey: string;
    }) => {
      if (!user) {
        throw new Error(t("vault.noCurrentAccount"));
      }
      const minLen = user.role === "admin" ? 12 : 10;
      if (params.newVaultKey.length < minLen) {
        throw new Error(
          user.role === "admin"
            ? t("vault.adminVaultKeyMin")
            : t("vault.userVaultKeyMin")
        );
      }
      if (params.newVaultKey === params.currentPassword) {
        throw new Error(t("vault.vaultKeySameAsPassword"));
      }

      const oldKek = await deriveKEK(params.currentVaultKey, user.vaultSalt);
      let rawDek: Uint8Array | null = null;

      try {
        try {
          rawDek = await unwrapBytesWithKEK(user.dekWrappedUser, oldKek);
        } catch {
          throw new Error(t("vault.invalidCurrentVaultKey"));
        }

        // Upgrade KDF to versioned OWASP PBKDF2-SHA256 600,000 iterations AND rotate unlock proof!
        const newVaultSalt = generateVersionedVaultSalt();
        const newKek = await deriveKEK(params.newVaultKey, newVaultSalt);
        const [newDekWrappedUser, dekProof, newDekProof] = await Promise.all([
          wrapBytesWithKEK(rawDek, newKek),
          computeDekProof(rawDek, user.vaultSalt),
          computeDekProof(rawDek, newVaultSalt),
        ]);

        // Pre-submit local cryptographic self-verification: re-derive KEK from newVaultKey + newVaultSalt,
        // unwrap new DEK, verify exact byte equality & recomputed proof BEFORE touching DB!
        await verifyRotatedVaultMaterial({
          newVaultKey: params.newVaultKey,
          newVaultSalt,
          expectedRawDek: rawDek,
          newDekWrappedUser,
          newDekProof,
        });

        const res = await securePost<{
          vaultSalt: string;
          dekWrappedUser: string;
        }>("/api/auth/update-settings", {
          action: "update-vault-key",
          currentPassword: params.currentPassword,
          dekProof,
          newDekProof,
          vaultSalt: newVaultSalt,
          dekWrappedUser: newDekWrappedUser,
        });

        setUser((prev) =>
          prev
            ? {
                ...prev,
                vaultSalt: res.vaultSalt,
                dekWrappedUser: res.dekWrappedUser,
              }
            : prev
        );
      } finally {
        rawDek?.fill(0);
      }
    },
    [user, t]
  );

  const updateUsername = useCallback(
    async (params: { currentPassword: string; newUsername: string }) => {
      const res = await securePost<{
        updated: boolean;
        username: string;
        usernameChangedAt: string;
      }>("/api/auth/update-settings", {
        action: "update-username",
        currentPassword: params.currentPassword,
        newUsername: params.newUsername,
      });
      setUser((prev) =>
        prev
          ? {
              ...prev,
              username: res.username,
              usernameChangedAt: res.usernameChangedAt,
            }
          : prev
      );
      return {
        username: res.username,
        usernameChangedAt: res.usernameChangedAt,
      };
    },
    []
  );

  const contextValue = useMemo(
    () => ({
      user,
      dek,
      loading,
      isUnlocked,
      redirectingToLogin,
      serverLockSyncFailed,
      serverLogoutFailed,
      unlockWithVaultKey,
      lockVault,
      retryServerLock,
      updateAutoLock,
      updateLocale,
      updateReminderPrefs,
      upsertPushChannel,
      deletePushChannel,
      setDefaultPushChannel,
      changeVaultKey,
      updateUsername,
      logout,
      refreshProfile,
    }),
    [
      user,
      dek,
      loading,
      isUnlocked,
      redirectingToLogin,
      serverLockSyncFailed,
      serverLogoutFailed,
      unlockWithVaultKey,
      lockVault,
      retryServerLock,
      updateAutoLock,
      updateLocale,
      updateReminderPrefs,
      upsertPushChannel,
      deletePushChannel,
      setDefaultPushChannel,
      changeVaultKey,
      updateUsername,
      logout,
      refreshProfile,
    ]
  );

  return (
    <VaultContext.Provider value={contextValue}>
      {children}
    </VaultContext.Provider>
  );
}

export function useVault() {
  const ctx = useContext(VaultContext);
  if (!ctx) throw new Error("useVault must be used within VaultProvider");
  return ctx;
}
