import {
  BlobReader,
  BlobWriter,
  ZipReader,
  ZipWriter,
  configure,
} from "@zip.js/zip.js";
import { getActiveClientLocale } from "../i18n";
import {
  ARCHIVE_PASSWORD_LENGTH,
  LEGACY_OPAQUE_ZIP_ENTRY_NAMES,
  MIN_ARCHIVE_PASSWORD_LENGTH,
  OPAQUE_ZIP_ENTRY_NAME,
  generateArchivePassword,
} from "./archive-password";

export {
  ARCHIVE_PASSWORD_LENGTH,
  LEGACY_OPAQUE_ZIP_ENTRY_NAMES,
  MIN_ARCHIVE_PASSWORD_LENGTH,
  OPAQUE_ZIP_ENTRY_NAME,
  generateArchivePassword,
};

// Avoid external web worker URL issues under Next.js
configure({ useWebWorkers: false });

/**
 * 在浏览器端将原始文件压缩并加密为标准 WinZip AES-256（strength=3）.zip Blob：
 * - 强制要求 ≥12 位随机密码；
 * - ZIP 内部文件名固定匿名化为 `payload.dat`，避免在 Cloudflare R2 的 ZIP 中央目录明文泄露真实文件名，且避免 macOS 误将 `.bin` 识别为 MacBinary 归档。
 */
export async function compressAndEncryptFile(
  file: File,
  password: string,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  const isEn = getActiveClientLocale() === "en";
  if (!password || password.length < MIN_ARCHIVE_PASSWORD_LENGTH) {
    throw new Error(
      isEn
        ? `Archive encryption password must be at least ${MIN_ARCHIVE_PASSWORD_LENGTH} characters`
        : `压缩包加密密码至少需要 ${MIN_ARCHIVE_PASSWORD_LENGTH} 位字符`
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
  const isEn = getActiveClientLocale() === "en";
  const zipReader = new ZipReader(new BlobReader(zipBlob), {
    password,
  });

  try {
    const entries = await zipReader.getEntries();
    if (!entries.length) {
      throw new Error(isEn ? "Archive is empty or corrupted" : "压缩包为空或已损坏");
    }
    const fileEntry = entries.find((e) => !e.directory);
    if (!fileEntry || fileEntry.directory || !fileEntry.getData) {
      throw new Error(
        isEn ? "Unable to read file entry inside archive" : "无法读取压缩包内的文件条目"
      );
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
