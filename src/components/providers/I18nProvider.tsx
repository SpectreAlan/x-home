"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  toHtmlLang,
  translate,
  type Locale,
  type TranslationKey,
  type TranslationParams,
} from "@/lib/i18n";

interface I18nContextValue {
  locale: Locale;
  /** 本地切换语言（用于未登录的登录/注册页，或作为乐观更新同步） */
  setLocale: (next: Locale) => void;
  /** 登录后由服务端返回的 `user.locale` 覆盖本地显示语言 */
  syncLocaleFromUser: (serverLocale: Locale | string | null | undefined) => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(DEFAULT_LOCALE);

  // Hydrate initial locale from localStorage on client mount (avoids SSR mismatch)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved) {
        setLocaleState(normalizeLocale(saved));
      }
    } catch {
      // Ignore storage access errors in restricted environments
    }
  }, []);

  // Synchronize <html lang> and document.title with active locale
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.lang = toHtmlLang(locale);
    document.title = translate(locale, "meta.title");
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    const normalized = normalizeLocale(next);
    setLocaleState(normalized);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
    } catch {
      // Ignore
    }
  }, []);

  const syncLocaleFromUser = useCallback(
    (serverLocale: Locale | string | null | undefined) => {
      if (!serverLocale) return;
      const normalized = normalizeLocale(serverLocale);
      setLocaleState(normalized);
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
      } catch {
        // Ignore
      }
    },
    []
  );

  const t = useCallback(
    (key: TranslationKey, params?: TranslationParams) =>
      translate(locale, key, params),
    [locale]
  );

  const value = useMemo(
    () => ({
      locale,
      setLocale,
      syncLocaleFromUser,
      t,
    }),
    [locale, setLocale, syncLocaleFromUser, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
