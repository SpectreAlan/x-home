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
import { useVault } from "@/components/providers/VaultProvider";
import { securePost } from "@/lib/api-client";
import type {
  AdminUserSummary,
  DecryptedBookmark,
  DecryptedFile,
  DecryptedNote,
  DecryptedReminder,
  DecryptedTotp,
} from "@/lib/types";
import {
  fetchAllVaultSync,
  fetchBookmarks,
  fetchFilesWithQuota,
  fetchNotes,
  fetchReminders,
  fetchTotpEntries,
  type FilesQuotaInfo,
} from "@/lib/vault-service";

const VAULT_SYNC_KEYS = [
  "notes",
  "bookmarks",
  "totps",
  "reminders",
  "files",
] as const;

type ResourceKey =
  | "notes"
  | "bookmarks"
  | "totps"
  | "reminders"
  | "files"
  | "admin";

/** Avoid hammering the server on rapid back-and-forth route clicks within 3s unless forced */
const SILENT_REVALIDATE_COOLDOWN_MS = 3_000;

export interface RefreshOptions {
  /** Bypass the short 3s cooldown (used by manual refresh buttons and post-mutation sync) */
  force?: boolean;
  /** Suppress throwing errors during background silent refresh when cached data already exists */
  silent?: boolean;
  /** Marks a passive background poll so the server does not reset `sessions.last_seen_at` */
  backgroundPoll?: boolean;
}

export interface AdminOverviewData {
  registrationEnabled: boolean;
  userStorageQuotaMb: number;
  users: AdminUserSummary[];
}

interface VaultDataContextValue {
  // Decrypted in-memory slices
  notes: DecryptedNote[];
  bookmarks: DecryptedBookmark[];
  totps: DecryptedTotp[];
  reminders: DecryptedReminder[];
  files: DecryptedFile[];
  filesQuota: FilesQuotaInfo | null;
  adminOverview: AdminOverviewData;

  // Initial load flags (true once first fetch succeeds -> skeletons only show while false)
  notesLoaded: boolean;
  bookmarksLoaded: boolean;
  totpsLoaded: boolean;
  remindersLoaded: boolean;
  filesLoaded: boolean;
  adminLoaded: boolean;
  allVaultLoaded: boolean;

  // Background silent refresh indicators (for subtle spinning refresh button, never hides list)
  notesRefreshing: boolean;
  bookmarksRefreshing: boolean;
  totpsRefreshing: boolean;
  remindersRefreshing: boolean;
  filesRefreshing: boolean;
  adminRefreshing: boolean;
  allVaultRefreshing: boolean;

  // Direct store updaters for instant cross-page consistency on CRUD
  setNotes: React.Dispatch<React.SetStateAction<DecryptedNote[]>>;
  setBookmarks: React.Dispatch<React.SetStateAction<DecryptedBookmark[]>>;
  setTotps: React.Dispatch<React.SetStateAction<DecryptedTotp[]>>;
  setReminders: React.Dispatch<React.SetStateAction<DecryptedReminder[]>>;
  setFiles: React.Dispatch<React.SetStateAction<DecryptedFile[]>>;
  setAdminOverview: React.Dispatch<React.SetStateAction<AdminOverviewData>>;

  // Deduplicated SWR refreshers
  refreshNotes: (opts?: RefreshOptions) => Promise<void>;
  refreshBookmarks: (opts?: RefreshOptions) => Promise<void>;
  refreshTotps: (opts?: RefreshOptions) => Promise<void>;
  refreshReminders: (opts?: RefreshOptions) => Promise<void>;
  refreshFiles: (opts?: RefreshOptions) => Promise<void>;
  refreshAdminOverview: (opts?: RefreshOptions) => Promise<void>;
  refreshAllVault: (opts?: RefreshOptions) => Promise<void>;
}

const EMPTY_ADMIN: AdminOverviewData = {
  registrationEnabled: true,
  userStorageQuotaMb: 100,
  users: [],
};

const VaultDataContext = createContext<VaultDataContextValue | null>(null);

/**
 * 全局纯内存 SWR 业务数据状态仓库（挂在 VaultProvider 内，跨页面切换不卸载）：
 * 1. 首次进入模块展示骨架屏，后续切换页面直接渲染内存缓存（秒开零闪烁）并在后台无感刷新；
 * 2. 内置 inFlightRef 并发请求去重与 3 秒静默防抖，消除多组件重复拉取；
 * 3. 严格零知识安全：绝不写入 localStorage / sessionStorage，一旦锁屏或退出立即清空全部缓存，
 *    并通过单调递增 generationRef 丢弃锁屏前发起的在途旧响应。
 */
export function VaultDataProvider({ children }: { children: React.ReactNode }) {
  const { user, dek, isUnlocked } = useVault();

  // Strictly in-memory decrypted state (NEVER persisted to localStorage/sessionStorage)
  const [notes, setNotes] = useState<DecryptedNote[]>([]);
  const [bookmarks, setBookmarks] = useState<DecryptedBookmark[]>([]);
  const [totps, setTotps] = useState<DecryptedTotp[]>([]);
  const [reminders, setReminders] = useState<DecryptedReminder[]>([]);
  const [files, setFiles] = useState<DecryptedFile[]>([]);
  const [filesQuota, setFilesQuota] = useState<FilesQuotaInfo | null>(null);
  const [adminOverview, setAdminOverview] =
    useState<AdminOverviewData>(EMPTY_ADMIN);

  const [notesLoaded, setNotesLoaded] = useState(false);
  const [bookmarksLoaded, setBookmarksLoaded] = useState(false);
  const [totpsLoaded, setTotpsLoaded] = useState(false);
  const [remindersLoaded, setRemindersLoaded] = useState(false);
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [adminLoaded, setAdminLoaded] = useState(false);

  const [notesRefreshing, setNotesRefreshing] = useState(false);
  const [bookmarksRefreshing, setBookmarksRefreshing] = useState(false);
  const [totpsRefreshing, setTotpsRefreshing] = useState(false);
  const [remindersRefreshing, setRemindersRefreshing] = useState(false);
  const [filesRefreshing, setFilesRefreshing] = useState(false);
  const [adminRefreshing, setAdminRefreshing] = useState(false);

  // Monotonic generation counter: incremented on every lock/logout/user change so
  // any in-flight request from a prior session/unlock is strictly discarded.
  const generationRef = useRef(0);
  const inFlightRef = useRef<Partial<Record<ResourceKey, Promise<void>>>>({});
  const allVaultSyncInFlightRef = useRef<Promise<void> | null>(null);
  const lastFetchedRef = useRef<Partial<Record<ResourceKey, number>>>({});
  const loadedRef = useRef<Record<ResourceKey, boolean>>({
    notes: false,
    bookmarks: false,
    totps: false,
    reminders: false,
    files: false,
    admin: false,
  });

  // Immediately wipe all decrypted data from RAM whenever vault locks or user logs out
  useEffect(() => {
    if (!isUnlocked || !dek || !user?.id) {
      generationRef.current += 1;
      inFlightRef.current = {};
      allVaultSyncInFlightRef.current = null;
      lastFetchedRef.current = {};
      loadedRef.current = {
        notes: false,
        bookmarks: false,
        totps: false,
        reminders: false,
        files: false,
        admin: false,
      };
      setNotes([]);
      setBookmarks([]);
      setTotps([]);
      setReminders([]);
      setFiles([]);
      setFilesQuota(null);
      setAdminOverview(EMPTY_ADMIN);
      setNotesLoaded(false);
      setBookmarksLoaded(false);
      setTotpsLoaded(false);
      setRemindersLoaded(false);
      setFilesLoaded(false);
      setAdminLoaded(false);
      setNotesRefreshing(false);
      setBookmarksRefreshing(false);
      setTotpsRefreshing(false);
      setRemindersRefreshing(false);
      setFilesRefreshing(false);
      setAdminRefreshing(false);
    }
  }, [isUnlocked, dek, user?.id]);

  const runDeduplicatedFetch = useCallback(
    async <T,>(
      key: ResourceKey,
      fetcher: () => Promise<T>,
      applyData: (data: T) => void,
      setLoaded: (v: boolean) => void,
      setRefreshing: (v: boolean) => void,
      opts?: RefreshOptions
    ): Promise<void> => {
      if (!isUnlocked || !dek || !user?.id) return;

      const existing = inFlightRef.current[key];
      if (existing) {
        return existing;
      }

      const alreadyLoaded = loadedRef.current[key];
      const lastTs = lastFetchedRef.current[key] || 0;
      if (
        !opts?.force &&
        alreadyLoaded &&
        Date.now() - lastTs < SILENT_REVALIDATE_COOLDOWN_MS
      ) {
        return;
      }

      const reqGen = generationRef.current;
      setRefreshing(true);

      let promise: Promise<void> | null = null;
      promise = (async () => {
        try {
          const data = await fetcher();
          if (generationRef.current !== reqGen) return;
          applyData(data);
          loadedRef.current[key] = true;
          lastFetchedRef.current[key] = Date.now();
          setLoaded(true);
        } catch (err) {
          if (generationRef.current !== reqGen) return;
          // During silent background revalidation when cached data is already visible, swallow transient errors
          if (opts?.silent && loadedRef.current[key]) {
            return;
          }
          throw err;
        } finally {
          if (inFlightRef.current[key] === promise) {
            delete inFlightRef.current[key];
          }
          if (generationRef.current === reqGen) {
            setRefreshing(false);
          }
        }
      })();

      inFlightRef.current[key] = promise;
      return promise;
    },
    [isUnlocked, dek, user?.id]
  );

  const userId = user?.id;
  const userRole = user?.role;

  const refreshNotes = useCallback(
    (opts?: RefreshOptions) =>
      runDeduplicatedFetch(
        "notes",
        () => fetchNotes(dek!, userId!),
        setNotes,
        setNotesLoaded,
        setNotesRefreshing,
        opts
      ),
    [runDeduplicatedFetch, dek, userId]
  );

  const refreshBookmarks = useCallback(
    (opts?: RefreshOptions) =>
      runDeduplicatedFetch(
        "bookmarks",
        () => fetchBookmarks(dek!, userId!),
        setBookmarks,
        setBookmarksLoaded,
        setBookmarksRefreshing,
        opts
      ),
    [runDeduplicatedFetch, dek, userId]
  );

  const refreshTotps = useCallback(
    (opts?: RefreshOptions) =>
      runDeduplicatedFetch(
        "totps",
        () => fetchTotpEntries(dek!, userId!),
        setTotps,
        setTotpsLoaded,
        setTotpsRefreshing,
        opts
      ),
    [runDeduplicatedFetch, dek, userId]
  );

  const refreshReminders = useCallback(
    (opts?: RefreshOptions) =>
      runDeduplicatedFetch(
        "reminders",
        () =>
          fetchReminders(dek!, userId!, {
            backgroundPoll: opts?.backgroundPoll,
          }),
        setReminders,
        setRemindersLoaded,
        setRemindersRefreshing,
        opts
      ),
    [runDeduplicatedFetch, dek, userId]
  );

  const refreshFiles = useCallback(
    (opts?: RefreshOptions) =>
      runDeduplicatedFetch(
        "files",
        () => fetchFilesWithQuota(dek!, userId!),
        (res) => {
          setFiles(res.items);
          setFilesQuota(res.quota);
        },
        setFilesLoaded,
        setFilesRefreshing,
        opts
      ),
    [runDeduplicatedFetch, dek, userId]
  );

  const refreshAdminOverview = useCallback(
    (opts?: RefreshOptions) => {
      if (userRole !== "admin") return Promise.resolve();
      return runDeduplicatedFetch(
        "admin",
        () =>
          securePost<AdminOverviewData>("/api/admin", { action: "overview" }),
        setAdminOverview,
        setAdminLoaded,
        setAdminRefreshing,
        opts
      );
    },
    [runDeduplicatedFetch, userRole]
  );

  const refreshAllVault = useCallback(
    async (opts?: RefreshOptions) => {
      if (!isUnlocked || !dek || !userId) return;

      if (allVaultSyncInFlightRef.current) {
        return allVaultSyncInFlightRef.current;
      }

      const now = Date.now();
      const allAlreadyLoaded = VAULT_SYNC_KEYS.every((k) => loadedRef.current[k]);
      const allFresh = VAULT_SYNC_KEYS.every(
        (k) => now - (lastFetchedRef.current[k] || 0) < SILENT_REVALIDATE_COOLDOWN_MS
      );
      if (!opts?.force && allAlreadyLoaded && allFresh) {
        return;
      }

      const reqGen = generationRef.current;
      setNotesRefreshing(true);
      setBookmarksRefreshing(true);
      setTotpsRefreshing(true);
      setRemindersRefreshing(true);
      setFilesRefreshing(true);

      let promise: Promise<void> | null = null;
      promise = (async () => {
        try {
          const synced = await fetchAllVaultSync(dek, userId, {
            backgroundPoll: opts?.backgroundPoll,
          });
          if (generationRef.current !== reqGen) return;

          const fetchedAt = Date.now();
          setNotes(synced.notes);
          setBookmarks(synced.bookmarks);
          setTotps(synced.totps);
          setReminders(synced.reminders);
          setFiles(synced.files);
          setFilesQuota(synced.filesQuota);

          for (const k of VAULT_SYNC_KEYS) {
            loadedRef.current[k] = true;
            lastFetchedRef.current[k] = fetchedAt;
          }
          setNotesLoaded(true);
          setBookmarksLoaded(true);
          setTotpsLoaded(true);
          setRemindersLoaded(true);
          setFilesLoaded(true);
        } catch (err) {
          if (generationRef.current !== reqGen) return;
          if (
            opts?.silent &&
            VAULT_SYNC_KEYS.every((k) => loadedRef.current[k])
          ) {
            return;
          }
          throw err;
        } finally {
          if (allVaultSyncInFlightRef.current === promise) {
            allVaultSyncInFlightRef.current = null;
          }
          for (const k of VAULT_SYNC_KEYS) {
            if (inFlightRef.current[k] === promise) {
              delete inFlightRef.current[k];
            }
          }
          if (generationRef.current === reqGen) {
            setNotesRefreshing(false);
            setBookmarksRefreshing(false);
            setTotpsRefreshing(false);
            setRemindersRefreshing(false);
            setFilesRefreshing(false);
          }
        }
      })();

      allVaultSyncInFlightRef.current = promise;
      for (const k of VAULT_SYNC_KEYS) {
        if (!inFlightRef.current[k]) {
          inFlightRef.current[k] = promise;
        }
      }
      return promise;
    },
    [isUnlocked, dek, userId]
  );

  const allVaultLoaded =
    notesLoaded &&
    bookmarksLoaded &&
    totpsLoaded &&
    remindersLoaded &&
    filesLoaded;

  const allVaultRefreshing =
    notesRefreshing ||
    bookmarksRefreshing ||
    totpsRefreshing ||
    remindersRefreshing ||
    filesRefreshing;

  const contextValue = useMemo(
    () => ({
      notes,
      bookmarks,
      totps,
      reminders,
      files,
      filesQuota,
      adminOverview,
      notesLoaded,
      bookmarksLoaded,
      totpsLoaded,
      remindersLoaded,
      filesLoaded,
      adminLoaded,
      allVaultLoaded,
      notesRefreshing,
      bookmarksRefreshing,
      totpsRefreshing,
      remindersRefreshing,
      filesRefreshing,
      adminRefreshing,
      allVaultRefreshing,
      setNotes,
      setBookmarks,
      setTotps,
      setReminders,
      setFiles,
      setAdminOverview,
      refreshNotes,
      refreshBookmarks,
      refreshTotps,
      refreshReminders,
      refreshFiles,
      refreshAdminOverview,
      refreshAllVault,
    }),
    [
      notes,
      bookmarks,
      totps,
      reminders,
      files,
      filesQuota,
      adminOverview,
      notesLoaded,
      bookmarksLoaded,
      totpsLoaded,
      remindersLoaded,
      filesLoaded,
      adminLoaded,
      allVaultLoaded,
      notesRefreshing,
      bookmarksRefreshing,
      totpsRefreshing,
      remindersRefreshing,
      filesRefreshing,
      adminRefreshing,
      allVaultRefreshing,
      refreshNotes,
      refreshBookmarks,
      refreshTotps,
      refreshReminders,
      refreshFiles,
      refreshAdminOverview,
      refreshAllVault,
    ]
  );

  return (
    <VaultDataContext.Provider value={contextValue}>
      {children}
    </VaultDataContext.Provider>
  );
}

export function useVaultData() {
  const ctx = useContext(VaultDataContext);
  if (!ctx) {
    throw new Error("useVaultData must be used within VaultDataProvider");
  }
  return ctx;
}
