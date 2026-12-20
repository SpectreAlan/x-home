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
import { securePost } from "@/lib/api-client";
import { base64ToBytes, bytesToBase64, randomBytes } from "@/lib/crypto/encoding";
import {
  computeDekProof,
  deriveKEK,
  importDEK,
  unwrapBytesWithKEK,
  unwrapDEKWithAdminPrivateKey,
  wrapBytesWithKEK,
} from "@/lib/crypto/vault";
import type { UserProfile } from "@/lib/types";

const STORAGE_DEK_KEY = "xhome_v1_dek";
const STORAGE_ADMIN_PRIV_KEY = "xhome_v1_admin_priv";
const STORAGE_UID_KEY = "xhome_v1_uid";

interface VaultContextValue {
  user: UserProfile | null;
  dek: CryptoKey | null;
  adminPrivateKey: Uint8Array | null;
  loading: boolean;
  isUnlocked: boolean;
  unlockWithVaultKey: (
    vaultKey: string,
    profileOverride?: UserProfile
  ) => Promise<void>;
  lockVault: (reason?: "manual" | "timeout") => Promise<void>;
  updateAutoLock: (enabled: boolean, minutes: number) => Promise<void>;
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
  const [adminPrivateKey, setAdminPrivateKey] = useState<Uint8Array | null>(
    null
  );
  const [loading, setLoading] = useState(true);

  const lastActivityRef = useRef<number>(Date.now());
  const lastThrottleRef = useRef<number>(0);
  const lockingRef = useRef<boolean>(false);

  const isPublicPage = PUBLIC_PATHS.some((p) => pathname.startsWith(p));

  const clearSessionVault = useCallback(() => {
    setDek(null);
    setAdminPrivateKey(null);
    try {
      sessionStorage.removeItem(STORAGE_DEK_KEY);
      sessionStorage.removeItem(STORAGE_ADMIN_PRIV_KEY);
      sessionStorage.removeItem(STORAGE_UID_KEY);
    } catch {
      // ignore
    }
  }, []);

  const restoreFromSessionStorage = useCallback(
    async (profile: UserProfile) => {
      // Server DB is the authoritative source of truth for lock state!
      if (profile.isLocked) {
        clearSessionVault();
        return false;
      }

      try {
        const storedUid = sessionStorage.getItem(STORAGE_UID_KEY);
        const storedDekB64 = sessionStorage.getItem(STORAGE_DEK_KEY);
        if (storedUid !== profile.id || !storedDekB64) return false;

        const importedDek = await importDEK(base64ToBytes(storedDekB64));
        setDek(importedDek);

        if (profile.role === "admin") {
          const storedAdminPriv = sessionStorage.getItem(STORAGE_ADMIN_PRIV_KEY);
          if (storedAdminPriv) {
            setAdminPrivateKey(base64ToBytes(storedAdminPriv));
          }
        }
        lastActivityRef.current = Date.now();
        return true;
      } catch {
        clearSessionVault();
        return false;
      }
    },
    [clearSessionVault]
  );

  const refreshProfile = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const res = await securePost<{ user: UserProfile }>("/api/auth/me", {});
      setUser(res.user);
      await restoreFromSessionStorage(res.user);
      return res.user;
    } catch {
      setUser(null);
      clearSessionVault();
      return null;
    }
  }, [clearSessionVault, restoreFromSessionStorage]);

  // Query DB lock status & profile on mount and route navigation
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

  // Immediately sync lock screen if any API returns 423 Locked (e.g. locked from another tab)
  useEffect(() => {
    const onServerLocked = () => {
      clearSessionVault();
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      void refreshProfile();
    };
    window.addEventListener("xhome:server-locked", onServerLocked);
    return () =>
      window.removeEventListener("xhome:server-locked", onServerLocked);
  }, [clearSessionVault, refreshProfile]);

  const logout = useCallback(async () => {
    try {
      await securePost("/api/auth/logout", {});
    } catch {
      // ignore
    }
    clearSessionVault();
    setUser(null);
    window.location.replace("/login");
  }, [clearSessionVault]);

  const lockVault = useCallback(
    async (reason: "manual" | "timeout" = "manual") => {
      if (lockingRef.current) return;
      lockingRef.current = true;
      try {
        clearSessionVault();
        setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
        try {
          await securePost("/api/auth/lock-state", { action: "lock" });
        } catch {
          // Even if network fails temporarily, local DEK is already wiped
        }
        if (reason === "timeout") {
          showToast("长时间无操作，已自动锁定", "info");
        } else {
          showToast("页面已安全锁定", "info");
        }
      } finally {
        lockingRef.current = false;
      }
    },
    [clearSessionVault, showToast]
  );

  const isUnlocked = Boolean(user && dek && !user.isLocked);

  // Auto-lock inactivity countdown (driven by DB autoLockEnabled & autoLockMinutes)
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
    lastActivityRef.current = Date.now();

    const recordActivity = () => {
      const now = Date.now();
      if (now - lastThrottleRef.current < 1000) return;
      lastThrottleRef.current = now;
      lastActivityRef.current = now;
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
  }, [
    user,
    isUnlocked,
    isPublicPage,
    lockVault,
  ]);

  const unlockWithVaultKey = useCallback(
    async (vaultKey: string, profileOverride?: UserProfile) => {
      const profile = profileOverride || user;
      if (!profile) {
        throw new Error("未获取到用户信息，请重新登录");
      }

      const isFromLockScreen = !profileOverride;
      const kek = await deriveKEK(vaultKey, profile.vaultSalt);

      let rawDek: Uint8Array;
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
            clearSessionVault();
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
      let privBytes: Uint8Array | null = null;
      if (profile.role === "admin" && profile.adminPrivateKeyEnc) {
        try {
          privBytes = await unwrapBytesWithKEK(profile.adminPrivateKeyEnc, kek);
        } catch {
          throw new Error("管理员私钥解包失败，请检查个人密钥");
        }
      }

      // Sync unlock state & verify DEK proof with PostgreSQL
      const dekProof = await computeDekProof(rawDek);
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
          clearSessionVault();
          setUser(null);
          showToast("连续 3 次验证失败，已自动退出当前账号", "error");
          window.location.replace("/login");
          return;
        }
        throw new Error("服务端解锁校验未通过，请重试");
      }

      const unlockedProfile: UserProfile = {
        ...profile,
        isLocked: false,
        lockFailedAttempts: 0,
      };

      setUser(unlockedProfile);
      setDek(importedDek);
      setAdminPrivateKey(privBytes);
      lastActivityRef.current = Date.now();

      try {
        sessionStorage.setItem(STORAGE_UID_KEY, profile.id);
        sessionStorage.setItem(STORAGE_DEK_KEY, bytesToBase64(rawDek));
        if (privBytes) {
          sessionStorage.setItem(
            STORAGE_ADMIN_PRIV_KEY,
            bytesToBase64(privBytes)
          );
        } else {
          sessionStorage.removeItem(STORAGE_ADMIN_PRIV_KEY);
        }
      } catch {
        // ignore storage quota errors
      }
    },
    [user, clearSessionVault, showToast]
  );

  const updateAutoLock = useCallback(
    async (enabled: boolean, minutes: number) => {
      const res = await securePost<{
        autoLockEnabled: boolean;
        autoLockMinutes: number;
      }>("/api/auth/update-settings", {
        action: "update-auto-lock",
        autoLockEnabled: enabled,
        autoLockMinutes: minutes,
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

  const changeVaultKey = useCallback(
    async (params: {
      currentPassword: string;
      currentVaultKey: string;
      newVaultKey: string;
    }) => {
      if (!user) {
        throw new Error("未获取到当前账号信息");
      }
      if (params.newVaultKey.length < 6) {
        throw new Error("新的个人数据密钥至少需要 6 位");
      }

      // 1. Verify current vault key by unwrapping DEK (and admin RSA private key if admin)
      const oldKek = await deriveKEK(params.currentVaultKey, user.vaultSalt);
      let rawDek: Uint8Array;
      try {
        rawDek = await unwrapBytesWithKEK(user.dekWrappedUser, oldKek);
      } catch {
        throw new Error("当前个人数据密钥不正确");
      }

      let adminPrivBytes: Uint8Array | null = null;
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

      // 2. Re-wrap the exact same DEK & admin private key with a fresh salt + new KEK
      const newVaultSalt = bytesToBase64(randomBytes(16));
      const newKek = await deriveKEK(params.newVaultKey, newVaultSalt);
      const [newDekWrappedUser, newAdminPrivateKeyEnc, dekProof] =
        await Promise.all([
          wrapBytesWithKEK(rawDek, newKek),
          adminPrivBytes ? wrapBytesWithKEK(adminPrivBytes, newKek) : Promise.resolve(null),
          computeDekProof(rawDek),
        ]);

      const res = await securePost<{
        vaultSalt: string;
        dekWrappedUser: string;
        adminPrivateKeyEnc: string | null;
      }>("/api/auth/update-settings", {
        action: "update-vault-key",
        currentPassword: params.currentPassword,
        dekProof,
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
      return importDEK(rawTargetDek);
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
        unlockWithVaultKey,
        lockVault,
        updateAutoLock,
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
