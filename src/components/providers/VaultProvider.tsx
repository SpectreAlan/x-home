"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import { useToast } from "@/components/providers/ToastProvider";
import { ClientApiError, securePost } from "@/lib/api-client";
import {
  computeDekProof,
  deriveKEK,
  generateVersionedVaultSalt,
  importAdminPrivateKey,
  importDEK,
  unwrapBytesWithKEK,
  unwrapDEKWithAdminPrivateKey,
  verifyRotatedVaultMaterial,
  wrapBytesWithKEK,
} from "@/lib/crypto/vault";
import type { UserProfile } from "@/lib/types";

const HEARTBEAT_MIN_INTERVAL_MS = 60_000;

export interface UnlockOptions {
  profileOverride?: UserProfile;
}

interface VaultContextValue {
  user: UserProfile | null;
  dek: CryptoKey | null;
  adminPrivateKey: CryptoKey | null;
  loading: boolean;
  isUnlocked: boolean;
  serverLockSyncFailed: boolean;
  serverLogoutFailed: boolean;
  unlockWithVaultKey: (
    vaultKey: string,
    opts?: UnlockOptions
  ) => Promise<void>;
  lockVault: (reason?: "manual" | "timeout") => Promise<void>;
  retryServerLock: () => Promise<boolean>;
  updateAutoLock: (
    enabled: boolean,
    minutes: number,
    currentPassword?: string
  ) => Promise<void>;
  updatePushDeerKey: (params: {
    currentPassword: string;
    currentVaultKey: string;
    pushdeerKey: string;
  }) => Promise<void>;
  changeVaultKey: (params: {
    currentPassword: string;
    currentVaultKey: string;
    newVaultKey: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
  unwrapTargetUserDek: (dekWrappedAdmin: string) => Promise<CryptoKey>;
}

const VaultContext = createContext<VaultContextValue | null>(null);

const PUBLIC_PATHS = ["/login", "/register"];

export function VaultProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { showToast } = useToast();

  const [user, setUser] = useState<UserProfile | null>(null);
  const [dek, setDek] = useState<CryptoKey | null>(null);
  const [adminPrivateKey, setAdminPrivateKey] = useState<CryptoKey | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [serverLockSyncFailed, setServerLockSyncFailed] = useState(false);
  const [serverLogoutFailed, setServerLogoutFailed] = useState(false);

  const dekRef = useRef<CryptoKey | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const lastThrottleRef = useRef<number>(0);
  const lastHeartbeatRef = useRef<number>(Date.now());
  const lockingRef = useRef<boolean>(false);

  useEffect(() => {
    dekRef.current = dek;
  }, [dek]);

  const isPublicPage = PUBLIC_PATHS.some((p) => pathname.startsWith(p));

  const clearMemoryVault = useCallback(() => {
    dekRef.current = null;
    setDek(null);
    setAdminPrivateKey(null);
  }, []);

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
      if (res.user.isLocked) {
        clearMemoryVault();
      }
      return res.user;
    } catch (err) {
      setUser(null);
      clearMemoryVault();
      if (
        err instanceof ClientApiError &&
        err.status === 401 &&
        !isPublicPage
      ) {
        window.location.replace("/login");
      }
      return null;
    }
  }, [clearMemoryVault, isPublicPage]);

  useEffect(() => {
    if (isPublicPage) {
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
      setUser(null);
      if (!PUBLIC_PATHS.some((p) => window.location.pathname.startsWith(p))) {
        showToast("当前会话已失效，请重新登录", "error");
        window.location.replace("/login");
      }
    };
    const onAntiDebugLock = () => {
      clearMemoryVault();
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      securePost("/api/auth/lock-state", { action: "lock" }).catch(() => {});
    };
    window.addEventListener("xhome:server-locked", onServerLocked);
    window.addEventListener("xhome:session-revoked", onSessionRevoked);
    window.addEventListener("xhome:anti-debug-lock", onAntiDebugLock);
    return () => {
      window.removeEventListener("xhome:server-locked", onServerLocked);
      window.removeEventListener("xhome:session-revoked", onSessionRevoked);
      window.removeEventListener("xhome:anti-debug-lock", onAntiDebugLock);
    };
  }, [clearMemoryVault, refreshProfile, showToast]);

  const logout = useCallback(async () => {
    // Always wipe local keys immediately
    clearMemoryVault();
    try {
      await securePost<{ loggedOut: boolean; serverRevoked: boolean }>(
        "/api/auth/logout",
        {}
      );
      setServerLogoutFailed(false);
      setServerLockSyncFailed(false);
      setUser(null);
      window.location.replace("/login");
    } catch {
      // Do NOT falsely claim server logout succeeded when revocation request failed
      setServerLogoutFailed(true);
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      showToast(
        "本地密钥已清除，但服务端会话撤销失败，请检查网络后重试退出",
        "error"
      );
    }
  }, [clearMemoryVault, showToast]);

  const retryServerLock = useCallback(async (): Promise<boolean> => {
    try {
      await securePost("/api/auth/lock-state", { action: "lock" });
      setServerLockSyncFailed(false);
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      showToast("服务端锁定状态已同步完成", "success");
      return true;
    } catch {
      setServerLockSyncFailed(true);
      showToast("服务端锁定仍未同步，请检查网络或退出账号", "error");
      return false;
    }
  }, [showToast]);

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
            showToast("长时间无操作，已自动锁定（服务端已同步）", "info");
          } else {
            showToast("页面已安全锁定（服务端已同步）", "info");
          }
        } catch {
          setServerLockSyncFailed(true);
          showToast(
            "本地密钥已清除，但服务端锁定同步失败，请重试锁定或退出账号",
            "error"
          );
        }
      } finally {
        lockingRef.current = false;
      }
    },
    [clearMemoryVault, showToast]
  );

  const isUnlocked = Boolean(user && dek && !user.isLocked);

  // Unified local inactivity countdown + throttled server activity heartbeat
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
    const nowInit = Date.now();
    lastActivityRef.current = nowInit;
    lastHeartbeatRef.current = nowInit;

    const recordActivity = () => {
      const now = Date.now();
      if (now - lastThrottleRef.current < 1000) return;
      lastThrottleRef.current = now;
      lastActivityRef.current = now;

      // Sync active usage to server sessions.last_seen_at (at most once per 60s)
      if (now - lastHeartbeatRef.current >= HEARTBEAT_MIN_INTERVAL_MS) {
        lastHeartbeatRef.current = now;
        securePost("/api/auth/lock-state", { action: "heartbeat" }).catch(
          () => {}
        );
      }
    };

    const checkTimeout = () => {
      if (Date.now() - lastActivityRef.current >= timeoutMs) {
        void lockVault("timeout");
      }
    };

    const events: (keyof WindowEventMap)[] = [
      "mousemove",
      "mousedown",
      "keydown",
      "touchstart",
      "scroll",
      "wheel",
      "pointerdown",
    ];

    events.forEach((ev) =>
      window.addEventListener(ev, recordActivity, { passive: true })
    );
    document.addEventListener("visibilitychange", checkTimeout);
    const timer = window.setInterval(checkTimeout, 2000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, recordActivity));
      document.removeEventListener("visibilitychange", checkTimeout);
      window.clearInterval(timer);
    };
  }, [user, isUnlocked, isPublicPage, lockVault]);

  const unlockWithVaultKey = useCallback(
    async (vaultKey: string, opts?: UnlockOptions) => {
      const profile = opts?.profileOverride || user;
      if (!profile) {
        throw new Error("未获取到用户信息，请重新登录");
      }

      const isFromLockScreen = !opts?.profileOverride;
      const kek = await deriveKEK(vaultKey, profile.vaultSalt);

      let rawDek: Uint8Array | null = null;
      let privBytes: Uint8Array | null = null;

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
              clearMemoryVault();
              setUser(null);
              showToast("连续 3 次输错个人密钥，已自动退出当前账号", "error");
              window.location.replace("/login");
              return;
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
            throw new Error(
              `个人密钥不正确，还可重试 ${failRes.remaining} 次（连续 3 次错误将自动退出登录）`
            );
          }
          throw new Error("个人密钥不正确，无法解密数据");
        }

        const importedDek = await importDEK(rawDek);
        let importedAdminPriv: CryptoKey | null = null;

        if (profile.role === "admin" && profile.adminPrivateKeyEnc) {
          try {
            privBytes = await unwrapBytesWithKEK(
              profile.adminPrivateKeyEnc,
              kek
            );
            importedAdminPriv = await importAdminPrivateKey(privBytes);
          } catch {
            throw new Error("管理员私钥解包失败，请检查个人密钥");
          }
        }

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
            clearMemoryVault();
            setUser(null);
            showToast("连续 3 次验证失败，已自动退出当前账号", "error");
            window.location.replace("/login");
            return;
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
          const remainingText =
            typeof unlockRes.remaining === "number"
              ? `（剩余 ${unlockRes.remaining} 次机会）`
              : "";
          throw new Error(
            `服务端解锁校验未通过${remainingText}，请重试、重新登录或联系管理员处理`
          );
        }

        const unlockedProfile: UserProfile = {
          ...profile,
          isLocked: false,
          lockFailedAttempts: 0,
        };

        dekRef.current = importedDek;
        setServerLockSyncFailed(false);
        setServerLogoutFailed(false);
        setUser(unlockedProfile);
        setDek(importedDek);
        setAdminPrivateKey(importedAdminPriv);
        const now = Date.now();
        lastActivityRef.current = now;
        lastHeartbeatRef.current = now;
      } finally {
        rawDek?.fill(0);
        privBytes?.fill(0);
      }
    },
    [user, clearMemoryVault, showToast]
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
      lastActivityRef.current = Date.now();
    },
    []
  );

  const updatePushDeerKey = useCallback(
    async (params: {
      currentPassword: string;
      currentVaultKey: string;
      pushdeerKey: string;
    }) => {
      if (!user) throw new Error("未获取到当前账号信息");
      const kek = await deriveKEK(params.currentVaultKey, user.vaultSalt);
      let rawDek: Uint8Array | null = null;
      try {
        try {
          rawDek = await unwrapBytesWithKEK(user.dekWrappedUser, kek);
        } catch {
          throw new Error("当前个人数据密钥不正确");
        }
        const dekProof = await computeDekProof(rawDek, user.vaultSalt);
        await securePost("/api/auth/update-settings", {
          action: "update-pushdeer",
          currentPassword: params.currentPassword,
          dekProof,
          pushdeerKey: params.pushdeerKey.trim(),
        });
      } finally {
        rawDek?.fill(0);
      }
    },
    [user]
  );

  const changeVaultKey = useCallback(
    async (params: {
      currentPassword: string;
      currentVaultKey: string;
      newVaultKey: string;
    }) => {
      if (!user) {
        throw new Error("未获取到当前账号信息");
      }
      const minLen = user.role === "admin" ? 12 : 10;
      if (params.newVaultKey.length < minLen) {
        throw new Error(
          user.role === "admin"
            ? "管理员个人数据密钥至少需要 12 位"
            : "新的个人数据密钥至少需要 10 位"
        );
      }
      if (params.newVaultKey === params.currentPassword) {
        throw new Error("个人数据密钥不得与登录密码相同");
      }

      const oldKek = await deriveKEK(params.currentVaultKey, user.vaultSalt);
      let rawDek: Uint8Array | null = null;
      let adminPrivBytes: Uint8Array | null = null;

      try {
        try {
          rawDek = await unwrapBytesWithKEK(user.dekWrappedUser, oldKek);
        } catch {
          throw new Error("当前个人数据密钥不正确");
        }

        if (user.role === "admin" && user.adminPrivateKeyEnc) {
          try {
            adminPrivBytes = await unwrapBytesWithKEK(
              user.adminPrivateKeyEnc,
              oldKek
            );
          } catch {
            throw new Error("当前个人密钥无法解包管理员私钥");
          }
        }

        // Upgrade KDF to versioned OWASP PBKDF2-SHA256 600,000 iterations AND rotate unlock proof!
        const newVaultSalt = generateVersionedVaultSalt();
        const newKek = await deriveKEK(params.newVaultKey, newVaultSalt);
        const [newDekWrappedUser, newAdminPrivateKeyEnc, dekProof, newDekProof] =
          await Promise.all([
            wrapBytesWithKEK(rawDek, newKek),
            adminPrivBytes
              ? wrapBytesWithKEK(adminPrivBytes, newKek)
              : Promise.resolve(null),
            computeDekProof(rawDek, user.vaultSalt),
            computeDekProof(rawDek, newVaultSalt),
          ]);

        // Pre-submit local cryptographic self-verification: re-derive KEK from newVaultKey + newVaultSalt,
        // unwrap new DEK (+ admin RSA private key), verify exact byte equality & recomputed proof BEFORE touching DB!
        await verifyRotatedVaultMaterial({
          newVaultKey: params.newVaultKey,
          newVaultSalt,
          expectedRawDek: rawDek,
          newDekWrappedUser,
          newDekProof,
          expectedAdminPrivBytes: adminPrivBytes,
          newAdminPrivateKeyEnc,
        });

        const res = await securePost<{
          vaultSalt: string;
          dekWrappedUser: string;
          adminPrivateKeyEnc: string | null;
        }>("/api/auth/update-settings", {
          action: "update-vault-key",
          currentPassword: params.currentPassword,
          dekProof,
          newDekProof,
          vaultSalt: newVaultSalt,
          dekWrappedUser: newDekWrappedUser,
          adminPrivateKeyEnc: newAdminPrivateKeyEnc,
        });

        setUser((prev) =>
          prev
            ? {
                ...prev,
                vaultSalt: res.vaultSalt,
                dekWrappedUser: res.dekWrappedUser,
                adminPrivateKeyEnc: res.adminPrivateKeyEnc,
              }
            : prev
        );
      } finally {
        rawDek?.fill(0);
        adminPrivBytes?.fill(0);
      }
    },
    [user]
  );

  const unwrapTargetUserDek = useCallback(
    async (dekWrappedAdmin: string): Promise<CryptoKey> => {
      if (!adminPrivateKey) {
        throw new Error("管理员私钥未解锁，请重新输入个人密钥解锁");
      }
      const rawTargetDek = await unwrapDEKWithAdminPrivateKey(
        dekWrappedAdmin,
        adminPrivateKey
      );
      try {
        return await importDEK(rawTargetDek);
      } finally {
        rawTargetDek.fill(0);
      }
    },
    [adminPrivateKey]
  );

  return (
    <VaultContext.Provider
      value={{
        user,
        dek,
        adminPrivateKey,
        loading,
        isUnlocked,
        serverLockSyncFailed,
        serverLogoutFailed,
        unlockWithVaultKey,
        lockVault,
        retryServerLock,
        updateAutoLock,
        updatePushDeerKey,
        changeVaultKey,
        logout,
        refreshProfile,
        unwrapTargetUserDek,
      }}
    >
      {children}
    </VaultContext.Provider>
  );
}

export function useVault() {
  const ctx = useContext(VaultContext);
  if (!ctx) throw new Error("useVault must be used within VaultProvider");
  return ctx;
}
