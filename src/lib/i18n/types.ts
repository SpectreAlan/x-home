/**
 * xHome 国际化基础类型与语言规范化工具（前后端共用，零外部依赖）
 */

export const SUPPORTED_LOCALES = ["zh", "en"] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "zh";
export const LOCALE_STORAGE_KEY = "xhome_locale";

export function normalizeLocale(input: unknown): Locale {
  if (typeof input !== "string") return DEFAULT_LOCALE;
  const lower = input.trim().toLowerCase();
  if (lower === "en" || lower.startsWith("en-")) {
    return "en";
  }
  return "zh";
}

export function toHtmlLang(locale: Locale): string {
  return locale === "en" ? "en" : "zh-CN";
}

export function toIntlLocale(locale: Locale): string {
  return locale === "en" ? "en-US" : "zh-CN";
}

/**
 * 在浏览器端读取当前生效的界面语言（服务端或测试环境安全回退为默认语言）
 */
export function getActiveClientLocale(): Locale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  try {
    const htmlLang = document.documentElement?.lang;
    if (htmlLang) return normalizeLocale(htmlLang);
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved) return normalizeLocale(saved);
  } catch {
    // ignore storage errors
  }
  return DEFAULT_LOCALE;
}
