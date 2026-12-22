import { enMessages } from "./en";
import { DEFAULT_LOCALE, normalizeLocale, type Locale } from "./types";
import { zhMessages, type TranslationKey } from "./zh";

export * from "./types";
export { zhMessages, type TranslationKey } from "./zh";
export { enMessages } from "./en";

export const MESSAGES: Record<Locale, Record<TranslationKey, string>> = {
  zh: zhMessages,
  en: enMessages,
};

export type TranslationParams = Record<string, string | number | null | undefined>;

/**
 * 强类型词条翻译函数，支持 `{{param}}` 插值替换
 */
export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: TranslationParams
): string {
  const safeLocale = normalizeLocale(locale);
  const template = MESSAGES[safeLocale][key] ?? MESSAGES[DEFAULT_LOCALE][key] ?? key;
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const val = params[name];
    return val === undefined || val === null ? "" : String(val);
  });
}
