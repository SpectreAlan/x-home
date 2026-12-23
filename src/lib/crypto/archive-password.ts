export const ARCHIVE_PASSWORD_LENGTH = 12;
export const MIN_ARCHIVE_PASSWORD_LENGTH = 12;

/**
 * 匿名化后的 ZIP 内部条目名：
 * 选用 `.dat` 而非 `.bin`，避免 macOS 归档实用工具将 `.bin` 误识别为 MacBinary 二次压缩包而报「无法解压缩」。
 */
export const OPAQUE_ZIP_ENTRY_NAME = "payload.dat";
export const LEGACY_OPAQUE_ZIP_ENTRY_NAMES = new Set([
  OPAQUE_ZIP_ENTRY_NAME,
  "payload.bin",
]);

const ALPHANUMERIC_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * 使用 WebCrypto `getRandomValues` + 拒绝采样（maxUnbiased = 248）生成无偏随机字母数字密码，
 * 默认 12 位（62^12 密钥空间），彻底消除取模偏差，用于客户端 WinZip AES-256 加密及强密钥生成。
 * 独立于 `@zip.js/zip.js`，避免轻量页面（如 `/register`、`/settings`）静态打包压缩库。
 */
export function generateArchivePassword(
  length = ARCHIVE_PASSWORD_LENGTH
): string {
  const alphabetLen = ALPHANUMERIC_ALPHABET.length; // 62
  const maxUnbiased = 256 - (256 % alphabetLen); // 248
  const chars: string[] = [];
  const buf = new Uint8Array(length * 2);

  while (chars.length < length) {
    globalThis.crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && chars.length < length; i++) {
      if (buf[i] < maxUnbiased) {
        chars.push(ALPHANUMERIC_ALPHABET[buf[i] % alphabetLen]);
      }
    }
  }
  return chars.join("");
}
