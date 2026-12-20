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
import { bytesToBase64, randomBytes } from "@/lib/crypto/encoding";
import {
  computeDekProof,
  deriveKEK,
  importAdminPrivateKey,
  importDEK,
  unwrapBytesWithKEK,
  unwrapDEKWithAdminPrivateKey,
  wrapBytesWithKEK,
} from "@/lib/crypto/vault";
import type { UserProfile } from "@/lib/types";

const LEGACY_STORAGE_KEYS = [
  "xhome_v1_dek",
  "xhome_v1_admin_priv",
  "xhome_v1_uid",
];

interface VaultContextValue {
  user: UserProfile | null;
  dek: CryptoKey | null;
  adminPrivateKey: CryptoKey | null;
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

function purgeLegacyBrowserStorage() {
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export function VaultProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { showToast } = useToast();

  // Keys are strictly kept in memory as non-extractable CryptoKey objects (never stored in sessionStorage/localStorage)
  const [user, setUser] = useState<UserProfile | null>(null);
  const [dek, setDek] = useState<CryptoKey | null>(null);
  const [adminPrivateKey, setAdminPrivateKey] = useState<CryptoKey | null>(
    null
  );
  const [loading, setLoading] = useState(true);

  const lastActivityRef = useRef<number>(Date.now());
  const lastThrottleRef = useRef<number>(0);
  const lockingRef = useRef<boolean>(false);

  const isPublicPage = PUBLIC_PATHS.some((p) => pathname.startsWith(p));

  const clearMemoryVault = useCallback(() => {
    setDek(null);
    setAdminPrivateKey(null);
    purgeLegacyBrowserStorage();
  }, []);

  useEffect(() => {
    purgeLegacyBrowserStorage();
  }, []);

  const refreshProfile = useCallback(async (): Promise<UserProfile | null> => {
    try {
      const res = await securePost<{ user: UserProfile }>("/api/auth/me", {});
      setUser(res.user);
      if (res.user.isLocked) {
        clearMemoryVault();
      }
      return res.user;
    } catch {
      setUser(null);
      clearMemoryVault();
      return null;
    }
  }, [clearMemoryVault]);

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
      setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
      void refreshProfile();
    };
    window.addEventListener("xhome:server-locked", onServerLocked);
    return () =>
      window.removeEventListener("xhome:server-locked", onServerLocked);
  }, [clearMemoryVault, refreshProfile]);

  const logout = useCallback(async () => {
    try {
      await securePost("/api/auth/logout", {});
    } catch {
      // ignore
    }
    clearMemoryVault();
    setUser(null);
    window.location.replace("/login");
  }, [clearMemoryVault]);

  const lockVault = useCallback(
    async (reason: "manual" | "timeout" = "manual") => {
      if (lockingRef.current) return;
      lockingRef.current = true;
      try {
        clearMemoryVault();
        setUser((prev) => (prev ? { ...prev, isLocked: true } : prev));
        try {
          await securePost("/api/auth/lock-state", { action: "lock" });
        } catch {
          // Local memory keys are already cleared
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
    [clearMemoryVault, showToast]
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
  }, [user, isUnlocked, isPublicPage, lockVault]);

  const unlockWithVaultKey = useCallback(
    async (vaultKey: string, profileOverride?: UserProfile) => {
      const profile = profileOverride || user;
      if (!profile) {
        throw new Error("未获取到用户信息，请重新登录");
      }

      const isFromLockScreen = !profileOverride;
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
            clearMemoryVault();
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
        setAdminPrivateKey(importedAdminPriv);
        lastActivityRef.current = Date.now();
      } finally {
        // Zero out raw key buffers immediately after importing as non-extractable CryptoKeys
        rawDek?.fill(0);
        privBytes?.fill(0);
      }
    },
    [user, clearMemoryVault, showToast]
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

        const newVaultSalt = bytesToBase64(randomBytes(16));
        const newKek = await deriveKEK(params.newVaultKey, newVaultSalt);
        const [newDekWrappedUser, newAdminPrivateKeyEnc, dekProof] =
          await Promise.all([
            wrapBytesWithKEK(rawDek, newKek),
            adminPrivBytes
              ? wrapBytesWithKEK(adminPrivBytes, newKek)
              : Promise.resolve(null),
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
