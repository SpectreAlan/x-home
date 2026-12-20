import {
  BlobReader,
  BlobWriter,
  ZipReader,
  ZipWriter,
  configure,
} from "@zip.js/zip.js";

// Avoid external web worker URL issues under Next.js + obfuscation
configure({ useWebWorkers: false });

/**
 * Compress a File in browser into a standard WinZip AES-256 encrypted .zip Blob.
 * encryptionStrength: 3 => AES-256.
 */
export async function compressAndEncryptFile(
  file: File,
  password: string,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  if (!password || password.length < 4) {
    throw new Error("压缩包加密密码至少需要 4 位字符");
  }

  const blobWriter = new BlobWriter("application/zip");
  const zipWriter = new ZipWriter(blobWriter, {
    password,
    encryptionStrength: 3, // WinZip AES-256
    level: 6,
  });

  await zipWriter.add(file.name, new BlobReader(file), {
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
