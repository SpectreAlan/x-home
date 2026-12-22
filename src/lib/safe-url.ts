import { getActiveClientLocale, type Locale } from "./i18n/types";

const SCHEME_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isValidIpv4(host: string): boolean {
  if (!IPV4_REGEX.test(host)) return false;
  return host.split(".").every((part) => {
    const n = Number(part);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function isValidHostname(hostname: string): boolean {
  if (!hostname || hostname.length > 253) return false;
  const lower = hostname.toLowerCase();

  // Explicit loopback / IPv6 bracketed / valid IPv4 (personal workspace supports intranet hosts)
  if (lower === "localhost") return true;
  if (lower.startsWith("[") && lower.endsWith("]") && lower.includes(":")) {
    return true;
  }
  if (isValidIpv4(lower)) return true;

  // Reject bare single-label words like "not-a-url" without a dot
  if (!lower.includes(".")) return false;
  if (lower.startsWith(".") || lower.endsWith(".") || lower.includes("..")) {
    return false;
  }

  const labels = lower.split(".");
  if (labels.length < 2) return false;
  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
  );
}

/**
 * Validates and normalizes user-entered bookmark URLs.
 * - Only allows `http:` and `https:` protocols (rejects `javascript:`, `data:`, `file:`, etc.).
 * - Auto-prepends `https://` when scheme is omitted ONLY if the input parses to a valid host
 *   (rejects bare invalid strings such as `not-a-url`).
 * - Permits valid intranet/IPv4/localhost hosts for personal workspace usage.
 */
export function validateAndNormalizeBookmarkUrl(
  raw: string,
  locale?: Locale
): { ok: true; url: string } | { ok: false; error: string } {
  const isEn = (locale ?? getActiveClientLocale()) === "en";
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: isEn ? "Please enter a valid URL" : "请输入有效的网址",
    };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      ok: false,
      error: isEn
        ? "URL cannot contain spaces or control characters"
        : "网址不能包含空格或控制字符",
    };
  }

  const candidate = SCHEME_REGEX.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      error: isEn
        ? "Invalid URL format. Enter a valid address such as https://example.com"
        : "网址格式无效，请输入如 https://example.com 的有效地址",
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: isEn
        ? "Only http:// and https:// URLs are supported"
        : "仅支持 http:// 或 https:// 协议的网址",
    };
  }

  if (!isValidHostname(parsed.hostname)) {
    return {
      ok: false,
      error: isEn
        ? "Invalid domain or host format (e.g. https://example.com or 192.168.1.1:8080)"
        : "域名或主机名格式无效（示例：https://example.com 或 192.168.1.1:8080）",
    };
  }

  return { ok: true, url: parsed.href };
}

/**
 * Safely derives an anchor `href` for rendering stored bookmarks (blocks non-http/https schemes).
 */
export function toSafeBookmarkHref(raw: string): string | null {
  const res = validateAndNormalizeBookmarkUrl(raw);
  return res.ok ? res.url : null;
}

const DANGEROUS_INLINE_MIMES = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/xml",
  "application/xml",
]);

/**
 * Forces scriptable/active MIME types (SVG, HTML, XHTML, JS, XML) to `application/octet-stream`
 * so decrypted attachment Blobs can never execute scripts if opened in a same-origin tab.
 */
export function sanitizeDownloadMimeType(rawMime?: string): string {
  const normalized = (rawMime || "").split(";")[0].trim().toLowerCase();
  if (!normalized || DANGEROUS_INLINE_MIMES.has(normalized)) {
    return "application/octet-stream";
  }
  return normalized;
}

/**
 * Returns true ONLY for raster image attachments safe for inline `blob:` preview (explicitly blocks SVG).
 */
export function isSafeInlinePreviewImage(mime?: string, name?: string): boolean {
  const lowerMime = (mime || "").split(";")[0].trim().toLowerCase();
  const lowerName = (name || "").trim().toLowerCase();
  if (lowerMime.includes("svg") || lowerName.endsWith(".svg")) {
    return false;
  }
  if (lowerMime.startsWith("image/")) {
    return true;
  }
  return /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(lowerName);
}
