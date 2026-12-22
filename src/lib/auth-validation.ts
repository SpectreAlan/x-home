import type { Locale } from "./i18n/types";

export const USERNAME_MIN_LENGTH = 4;
export const USERNAME_MAX_LENGTH = 12;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 18;

/**
 * 用户名规则：4～12 位，仅支持字母/数字/_/-，必须以字母开头（天然排除纯数字/纯符号）
 */
export const USERNAME_ALLOWED_CHARS_REGEX = /^[A-Za-z0-9_-]+$/;
export const USERNAME_REGEX = /^[A-Za-z][A-Za-z0-9_-]{3,11}$/;

/**
 * 登录密码规则：8～18 位，仅支持数字/英文字母/英文 ASCII 可见特殊字符（0x21-0x7E，不含空格），
 * 且必须同时包含大写字母、小写字母与英文特殊字符。
 */
export const PASSWORD_ALLOWED_CHARS_REGEX = /^[\x21-\x7e]+$/;
export const PASSWORD_UPPERCASE_REGEX = /[A-Z]/;
export const PASSWORD_LOWERCASE_REGEX = /[a-z]/;
export const PASSWORD_SPECIAL_REGEX = /[^A-Za-z0-9]/;

export type ValidationResult = { ok: true } | { ok: false; error: string };

export function validateUsername(
  raw: string,
  locale: Locale = "zh"
): ValidationResult {
  const isEn = locale === "en";
  const value = raw.trim();

  if (value.length < USERNAME_MIN_LENGTH || value.length > USERNAME_MAX_LENGTH) {
    return {
      ok: false,
      error: isEn
        ? `Username must be ${USERNAME_MIN_LENGTH}–${USERNAME_MAX_LENGTH} characters`
        : `用户名长度须为 ${USERNAME_MIN_LENGTH}～${USERNAME_MAX_LENGTH} 位`,
    };
  }

  if (!USERNAME_ALLOWED_CHARS_REGEX.test(value)) {
    return {
      ok: false,
      error: isEn
        ? "Username may only contain letters, digits, underscores (_), and hyphens (-)"
        : "用户名仅支持字母、数字、下划线(_)和连字符(-)",
    };
  }

  if (!USERNAME_REGEX.test(value)) {
    return {
      ok: false,
      error: isEn
        ? "Username must start with a letter and cannot be all digits or symbols"
        : "用户名必须以字母开头，且不能为纯数字或纯符号",
    };
  }

  return { ok: true };
}

export function validateAccountPassword(
  password: string,
  locale: Locale = "zh"
): ValidationResult {
  const isEn = locale === "en";

  if (
    password.length < PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH
  ) {
    return {
      ok: false,
      error: isEn
        ? `Password must be ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} characters`
        : `登录密码长度须为 ${PASSWORD_MIN_LENGTH}～${PASSWORD_MAX_LENGTH} 位`,
    };
  }

  if (!PASSWORD_ALLOWED_CHARS_REGEX.test(password)) {
    return {
      ok: false,
      error: isEn
        ? "Password may only contain letters, digits, and English special characters (no spaces)"
        : "登录密码仅支持数字、英文字母和英文特殊字符（不可含空格或非英文字符）",
    };
  }

  if (
    !PASSWORD_UPPERCASE_REGEX.test(password) ||
    !PASSWORD_LOWERCASE_REGEX.test(password) ||
    !PASSWORD_SPECIAL_REGEX.test(password)
  ) {
    return {
      ok: false,
      error: isEn
        ? "Password must include uppercase, lowercase, and an English special character"
        : "登录密码必须同时包含大写字母、小写字母和英文特殊字符",
    };
  }

  return { ok: true };
}
