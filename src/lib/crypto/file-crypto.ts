import {
  BlobReader,
  BlobWriter,
  ZipReader,
  ZipWriter,
  configure,
} from "@zip.js/zip.js";

// Avoid external web worker URL issues under Next.js + obfuscation
configure({ useWebWorkers: false });

export const ARCHIVE_PASSWORD_LENGTH = 12;
export const MIN_ARCHIVE_PASSWORD_LENGTH = 12;
export const OPAQUE_ZIP_ENTRY_NAME = "payload.bin";

const ALPHANUMERIC_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Generates an unbiased cryptographically random alphanumeric password (default: 12 chars, 62^12 keyspace)
 * using rejection sampling over WebCrypto `getRandomValues`.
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

/**
 * Compress a File in browser into a standard WinZip AES-256 encrypted .zip Blob.
 * - Requires strong password (>= 12 chars, auto-generated 12-char alphanumeric by default).
 * - Uses opaque ZIP entry name (`payload.bin`) so the original filename is NOT leaked in plaintext ZIP headers!
 */
export async function compressAndEncryptFile(
  file: File,
  password: string,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  if (!password || password.length < MIN_ARCHIVE_PASSWORD_LENGTH) {
    throw new Error(
      `压缩包加密密码至少需要 ${MIN_ARCHIVE_PASSWORD_LENGTH} 位字符`
    );
  }

  const blobWriter = new BlobWriter("application/zip");
  const zipWriter = new ZipWriter(blobWriter, {
    password,
    encryptionStrength: 3, // WinZip AES-256
    level: 6,
  });

  await zipWriter.add(OPAQUE_ZIP_ENTRY_NAME, new BlobReader(file), {
    onprogress: async (progress, total) => {
      if (onProgress && total > 0) {
        onProgress(Math.min(99, Math.round((progress / total) * 100)));
      }
    },
  });

  const encryptedZipBlob = await zipWriter.close();
  onProgress?.(100);
  return encryptedZipBlob;
}

/**
 * Decrypt and extract the original file from an AES-256 encrypted .zip Blob.
 */
export async function decryptAndExtractFile(
  zipBlob: Blob,
  password: string,
  onProgress?: (percent: number) => void
): Promise<{ filename: string; blob: Blob }> {
  const zipReader = new ZipReader(new BlobReader(zipBlob), {
    password,
  });

  try {
    const entries = await zipReader.getEntries();
    if (!entries.length) {
      throw new Error("压缩包为空或已损坏");
    }
    const fileEntry = entries.find((e) => !e.directory);
    if (!fileEntry || fileEntry.directory || !fileEntry.getData) {
      throw new Error("无法读取压缩包内的文件条目");
    }
    const writer = new BlobWriter();
    const extractedBlob = await fileEntry.getData(writer, {
      password,
      onprogress: async (progress: number, total: number) => {
        if (onProgress && total > 0) {
          onProgress(Math.min(99, Math.round((progress / total) * 100)));
        }
      },
    });
    onProgress?.(100);
    return {
      filename: fileEntry.filename,
      blob: extractedBlob,
    };
  } finally {
    await zipReader.close();
  }
}
