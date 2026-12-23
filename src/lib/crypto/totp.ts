import { getActiveClientLocale } from "../i18n/types";
import { toArrayBuffer } from "./encoding";

export type TotpAlgorithm = "SHA1" | "SHA256" | "SHA512";

export interface TotpConfig {
  secret: string;
  algorithm?: TotpAlgorithm;
  digits?: 6 | 8;
  period?: number;
}

export interface GeneratedTotp {
  code: string;
  formattedCode: string;
  remainingSeconds: number;
  period: number;
  progress: number; // 0..1 remaining fraction
}

export interface ParsedOtpAuth {
  issuer: string;
  account: string;
  secret: string;
  algorithm: TotpAlgorithm;
  digits: 6 | 8;
  period: number;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BASE32_LOOKUP = new Map<string, number>(
  Array.from(BASE32_ALPHABET).map((ch, idx) => [ch, idx])
);

const VALID_ALGORITHMS = new Set<TotpAlgorithm>(["SHA1", "SHA256", "SHA512"]);

/**
 * Strips whitespace/hyphens, uppercases, removes optional `=` padding,
 * and validates RFC 4648 Base32 secret format.
 */
export function normalizeBase32Secret(raw: string): string {
  const isEn = getActiveClientLocale() === "en";
  const cleaned = raw
    .trim()
    .replace(/[\s-]+/g, "")
    .toUpperCase()
    .replace(/=+$/, "");

  if (cleaned.length < 8) {
    throw new Error(
      isEn
        ? "2FA secret is too short. Enter a valid Base32 secret (at least 8 chars)."
        : "2FA 密钥长度过短，请输入有效的 Base32 密钥（至少 8 位）"
    );
  }
  if (cleaned.length > 256) {
    throw new Error(
      isEn
        ? "2FA secret is too long. Please check your input."
        : "2FA 密钥过长，请检查输入内容"
    );
  }
  for (let i = 0; i < cleaned.length; i++) {
    if (!BASE32_LOOKUP.has(cleaned[i])) {
      throw new Error(
        isEn
          ? `2FA secret contains invalid character "${cleaned[i]}" (only Base32 A-Z, 2-7 allowed).`
          : `2FA 密钥包含非法字符「${cleaned[i]}」，仅支持 Base32 字符（A-Z、2-7）`
      );
    }
  }
  return cleaned;
}

export function isValidBase32Secret(raw: string): boolean {
  try {
    normalizeBase32Secret(raw);
    return true;
  } catch {
    return false;
  }
}

export function decodeBase32(rawSecret: string): Uint8Array {
  const normalized = normalizeBase32Secret(rawSecret);
  const isEn = getActiveClientLocale() === "en";
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (let i = 0; i < normalized.length; i++) {
    const idx = BASE32_LOOKUP.get(normalized[i]);
    if (idx === undefined) {
      throw new Error(isEn ? "Invalid Base32 secret" : "无效的 Base32 密钥");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  if (output.length === 0) {
    throw new Error(isEn ? "Invalid Base32 secret" : "无效的 Base32 密钥");
  }
  return new Uint8Array(output);
}

function toWebCryptoHash(algorithm: TotpAlgorithm): string {
  switch (algorithm) {
    case "SHA256":
      return "SHA-256";
    case "SHA512":
      return "SHA-512";
    default:
      return "SHA-1";
  }
}

export function formatTotpCode(code: string): string {
  if (code.length === 6) {
    return `${code.slice(0, 3)} ${code.slice(3)}`;
  }
  if (code.length === 8) {
    return `${code.slice(0, 4)} ${code.slice(4)}`;
  }
  return code;
}

/**
 * 纯浏览器端遵循 RFC 6238 标准计算 TOTP 动态验证码（Web Crypto HMAC-SHA1/SHA256/SHA512）。
 * 密钥字节在使用完成后于 finally 块中立即清零，绝不向服务端发送明文密钥。
 */
export async function generateTotpCode(
  config: TotpConfig,
  timestampMs = Date.now()
): Promise<GeneratedTotp> {
  const algorithm: TotpAlgorithm =
    config.algorithm && VALID_ALGORITHMS.has(config.algorithm)
      ? config.algorithm
      : "SHA1";
  const digits: 6 | 8 = config.digits === 8 ? 8 : 6;
  const period =
    typeof config.period === "number" &&
    Number.isInteger(config.period) &&
    config.period >= 10 &&
    config.period <= 120
      ? config.period
      : 30;

  const keyBytes = decodeBase32(config.secret);
  const unixSeconds = Math.floor(timestampMs / 1000);
  const counter = Math.floor(unixSeconds / period);
  const elapsedInWindow = ((unixSeconds % period) + period) % period;
  const remainingSeconds = period - elapsedInWindow;

  const counterBytes = new Uint8Array(8);
  let remainingCounter = BigInt(counter);
  for (let i = 7; i >= 0; i--) {
    counterBytes[i] = Number(remainingCounter & BigInt(0xff));
    remainingCounter >>= BigInt(8);
  }

  try {
    const hmacKey = await globalThis.crypto.subtle.importKey(
      "raw",
      toArrayBuffer(keyBytes),
      { name: "HMAC", hash: toWebCryptoHash(algorithm) },
      false,
      ["sign"]
    );
    const mac = new Uint8Array(
      await globalThis.crypto.subtle.sign(
        "HMAC",
        hmacKey,
        toArrayBuffer(counterBytes)
      )
    );

    const offset = mac[mac.length - 1] & 0x0f;
    const binary =
      ((mac[offset] & 0x7f) << 24) |
      ((mac[offset + 1] & 0xff) << 16) |
      ((mac[offset + 2] & 0xff) << 8) |
      (mac[offset + 3] & 0xff);

    const mod = 10 ** digits;
    const code = (binary % mod).toString().padStart(digits, "0");

    return {
      code,
      formattedCode: formatTotpCode(code),
      remainingSeconds,
      period,
      progress: remainingSeconds / period,
    };
  } finally {
    keyBytes.fill(0);
  }
}

/**
 * Parses standard `otpauth://totp/...` URIs (from QR codes or authenticator exports).
 */
export function parseOtpAuthUri(raw: string): ParsedOtpAuth {
  const isEn = getActiveClientLocale() === "en";
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith("otpauth://")) {
    throw new Error(
      isEn
        ? "Not a valid otpauth:// QR code or URI"
        : "不是有效的 otpauth:// 二维码或链接"
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      isEn ? "Failed to parse otpauth:// URI format" : "无法解析 otpauth:// 链接格式"
    );
  }

  const otpType = parsed.hostname.toLowerCase();
  if (otpType !== "totp") {
    throw new Error(
      otpType === "hotp"
        ? isEn
          ? "Only time-based TOTP tokens are supported (counter-based HOTP is unsupported)"
          : "暂仅支持基于时间的 TOTP 令牌（不支持计数器型 HOTP）"
        : isEn
          ? `Unsupported 2FA protocol type: ${otpType}`
          : `不支持的 2FA 协议类型：${otpType}`
    );
  }

  const secretParam = parsed.searchParams.get("secret");
  if (!secretParam) {
    throw new Error(
      isEn
        ? "Missing secret parameter in QR code or URI"
        : "二维码或链接中缺少 secret 密钥参数"
    );
  }
  const secret = normalizeBase32Secret(secretParam);

  const rawLabel = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  let labelIssuer = "";
  let account = rawLabel.trim();
  const colonIdx = rawLabel.indexOf(":");
  if (colonIdx !== -1) {
    labelIssuer = rawLabel.slice(0, colonIdx).trim();
    account = rawLabel.slice(colonIdx + 1).trim();
  }

  const issuerParam = (parsed.searchParams.get("issuer") || "").trim();
  const issuer =
    issuerParam || labelIssuer || account || (isEn ? "Untitled Service" : "未命名服务");

  const rawAlgo = (parsed.searchParams.get("algorithm") || "SHA1")
    .trim()
    .toUpperCase()
    .replace(/-/g, "");
  const algorithm: TotpAlgorithm = VALID_ALGORITHMS.has(
    rawAlgo as TotpAlgorithm
  )
    ? (rawAlgo as TotpAlgorithm)
    : "SHA1";

  const rawDigits = Number(parsed.searchParams.get("digits") || "6");
  const digits: 6 | 8 = rawDigits === 8 ? 8 : 6;

  const rawPeriod = Number(parsed.searchParams.get("period") || "30");
  const period =
    Number.isInteger(rawPeriod) && rawPeriod >= 10 && rawPeriod <= 120
      ? rawPeriod
      : 30;

  return {
    issuer: issuer.slice(0, 80),
    account: account.slice(0, 120),
    secret,
    algorithm,
    digits,
    period,
  };
}

export function buildOtpAuthUri(params: {
  issuer: string;
  account?: string;
  secret: string;
  algorithm?: TotpAlgorithm;
  digits?: 6 | 8;
  period?: number;
}): string {
  const secret = normalizeBase32Secret(params.secret);
  const issuer = (params.issuer || "xHome").trim();
  const account = (params.account || "").trim();
  const label = account
    ? `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
    : encodeURIComponent(issuer);

  const query = new URLSearchParams();
  query.set("secret", secret);
  query.set("issuer", issuer);
  if (params.algorithm && params.algorithm !== "SHA1") {
    query.set("algorithm", params.algorithm);
  }
  if (params.digits && params.digits !== 6) {
    query.set("digits", String(params.digits));
  }
  if (params.period && params.period !== 30) {
    query.set("period", String(params.period));
  }

  return `otpauth://totp/${label}?${query.toString()}`;
}
