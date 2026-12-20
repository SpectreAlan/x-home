"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { securePost } from "@/lib/api-client";
import { base64ToBytes, bytesToBase64 } from "@/lib/crypto/encoding";
import {
  deriveKEK,
  importDEK,
  unwrapBytesWithKEK,
  unwrapDEKWithAdminPrivateKey,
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
  lockVault: () => void;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<UserProfile | null>;
  unwrapTargetUserDek: (dekWrappedAdmin: string) => Promise<CryptoKey>;
}

const VaultContext = createContext<VaultContextValue | null>(null);

const PUBLIC_PATHS = ["/login", "/register"];

export function VaultProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [dek, setDek] = useState<CryptoKey | null>(null);
  const [adminPrivateKey, setAdminPrivateKey] = useState<Uint8Array | null>(
    null
  );
  const [loading, setLoading] = useState(true);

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

  useEffect(() => {
    const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));
    if (isPublic) {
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
  }, [pathname, refreshProfile]);

  const unlockWithVaultKey = useCallback(
    async (vaultKey: string, profileOverride?: UserProfile) => {
      const profile = profileOverride || user;
      if (!profile) {
        throw new Error("未获取到用户信息，请重新登录");
      }

      const kek = await deriveKEK(vaultKey, profile.vaultSalt);
      let rawDek: Uint8Array;
      try {
        rawDek = await unwrapBytesWithKEK(profile.dekWrappedUser, kek);
      } catch {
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

      setUser(profile);
      setDek(importedDek);
      setAdminPrivateKey(privBytes);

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
    [user]
  );

  const lockVault = useCallback(() => {
    clearSessionVault();
  }, [clearSessionVault]);

  const logout = useCallback(async () => {
    try {
      await securePost("/api/auth/logout", {});
    } catch {
      // ignore
    }
    clearSessionVault();
    setUser(null);
    router.replace("/login");
    router.refresh();
  }, [clearSessionVault, router]);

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
        isUnlocked: Boolean(user && dek),
        unlockWithVaultKey,
        lockVault,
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
