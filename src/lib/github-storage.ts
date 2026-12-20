import { getDb } from "@/db";
import { pendingStorageDeletions, type StorageChunkRef } from "@/db/schema";

const GITHUB_TIMEOUT_MS = 15_000;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SHA_REGEX = /^[0-9a-f]{40}$/i;

export interface GitHubStorageConfig {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  baseDir: string;
}

export function getStorageBaseDir(): string {
  return (process.env.GITHUB_STORAGE_DIR || "xhome-files").replace(
    /^\/+|\/+$/g,
    ""
  );
}

function getConfig(): GitHubStorageConfig {
  const token = process.env.GITHUB_STORAGE_TOKEN;
  if (!token) {
    throw new Error("未配置 GITHUB_STORAGE_TOKEN 环境变量");
  }
  return {
    token,
    owner: process.env.GITHUB_STORAGE_OWNER || "SpectreAlan",
    repo: process.env.GITHUB_STORAGE_REPO || "images",
    branch: process.env.GITHUB_STORAGE_BRANCH || "main",
    baseDir: getStorageBaseDir(),
  };
}

function buildContentsUrl(cfg: GitHubStorageConfig, filePath: string): string {
  const segments = filePath.split("/");
  if (
    segments.some(
      (seg) => !seg || seg === "." || seg === ".." || seg.includes("\\")
    )
  ) {
    throw new Error("非法存储路径片段");
  }
  const encodedPath = segments.map((seg) => encodeURIComponent(seg)).join("/");
  return `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodedPath}`;
}

export function buildStoragePath(
  userId: string,
  fileId: string,
  chunkIndex: number,
  totalChunks: number
): string {
  if (!UUID_REGEX.test(userId) || !UUID_REGEX.test(fileId)) {
    throw new Error("非法的用户或文件标识");
  }
  if (
    !Number.isInteger(chunkIndex) ||
    !Number.isInteger(totalChunks) ||
    totalChunks < 1 ||
    chunkIndex < 0 ||
    chunkIndex >= totalChunks
  ) {
    throw new Error("非法的分片索引");
  }
  const baseDir = getStorageBaseDir();
  const suffix = totalChunks > 1 ? `.zip.part${chunkIndex}` : `.zip`;
  return `${baseDir}/${userId}/${fileId}${suffix}`;
}

/**
 * Strictly validates that a storage path belongs to the exact (userId, fileId) scope
 * under the configured base directory and contains no traversal segments.
 */
export function isSafeStoragePath(
  storagePath: string,
  expectedUserId: string,
  expectedFileId: string
): boolean {
  if (!UUID_REGEX.test(expectedUserId) || !UUID_REGEX.test(expectedFileId)) {
    return false;
  }
  const baseDir = getStorageBaseDir();
  const prefix = `${baseDir}/${expectedUserId}/${expectedFileId}`;
  if (!storagePath.startsWith(prefix)) return false;
  const suffix = storagePath.slice(prefix.length);
  return /^\.zip(\.part(?:0|[1-9]\d*))?$/.test(suffix);
}

export function assertSafeStoragePath(
  storagePath: string,
  expectedUserId: string,
  expectedFileId: string
): void {
  if (!isSafeStoragePath(storagePath, expectedUserId, expectedFileId)) {
    throw new Error("文件路径归属校验失败，已拒绝访问");
  }
}

export function isValidGitSha(sha: string): boolean {
  return SAFE_SHA_REGEX.test(sha);
}

/**
 * Upload a single base64-encoded encrypted file or chunk to GitHub via Contents API.
 */
export async function uploadChunkToGitHub(params: {
  path: string;
  contentBase64: string;
  commitMessage: string;
}): Promise<{ path: string; sha: string }> {
  const cfg = getConfig();
  const url = buildContentsUrl(cfg, params.path);

  const response = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "xHome-Vault",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({
      message: params.commitMessage,
      content: params.contentBase64,
      branch: cfg.branch,
    }),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });

  if (!response.ok) {
    const status = response.status;
    throw new Error(`GitHub 存储上传失败 (HTTP ${status})`);
  }

  const data = (await response.json()) as {
    content?: { path?: string; sha?: string };
  };

  if (!data.content?.sha || !isValidGitSha(data.content.sha)) {
    throw new Error("GitHub 存储未返回有效校验摘要");
  }

  return {
    path: data.content.path || params.path,
    sha: data.content.sha,
  };
}

/**
 * Download raw bytes of a verified file/chunk from GitHub via Contents API.
 */
export async function downloadChunkFromGitHub(
  path: string,
  expectedOwner?: { userId: string; fileId: string }
): Promise<Uint8Array> {
  if (expectedOwner) {
    assertSafeStoragePath(path, expectedOwner.userId, expectedOwner.fileId);
  }
  const cfg = getConfig();
  const url = `${buildContentsUrl(cfg, path)}?ref=${encodeURIComponent(cfg.branch)}`;

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github.raw+json",
      "User-Agent": "xHome-Vault",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`GitHub 存储下载失败 (HTTP ${response.status})`);
  }

  const arr = await response.arrayBuffer();
  return new Uint8Array(arr);
}

export interface ChunkDeleteResult {
  ok: boolean;
  notFound?: boolean;
  error?: string;
}

/**
 * Delete a single file/chunk from GitHub repository.
 */
export async function deleteChunkFromGitHub(
  chunk: Pick<StorageChunkRef, "path" | "sha">,
  expectedOwner?: { userId: string; fileId: string }
): Promise<ChunkDeleteResult> {
  if (expectedOwner) {
    assertSafeStoragePath(
      chunk.path,
      expectedOwner.userId,
      expectedOwner.fileId
    );
  }
  if (!isValidGitSha(chunk.sha)) {
    return { ok: false, error: "Invalid SHA format" };
  }

  try {
    const cfg = getConfig();
    const url = buildContentsUrl(cfg, chunk.path);

    const response = await fetch(url, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "xHome-Vault",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({
        message: `chore(xhome): purge ${chunk.path}`,
        sha: chunk.sha,
        branch: cfg.branch,
      }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });

    if (response.status === 404) {
      return { ok: true, notFound: true };
    }
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Delete failed",
    };
  }
}

/**
 * Deletes chunks sequentially and persists any failed deletions to `pending_storage_deletions`
 * so orphaned GitHub files are retried reliably on subsequent cleanup cycles.
 */
export async function deleteFileChunksWithRetryQueue(
  chunks: Array<Pick<StorageChunkRef, "path" | "sha">>,
  expectedOwner?: { userId: string; fileId: string }
): Promise<{ deletedCount: number; queuedCount: number }> {
  if (!chunks || chunks.length === 0) {
    return { deletedCount: 0, queuedCount: 0 };
  }

  let deletedCount = 0;
  let queuedCount = 0;

  for (const chunk of chunks) {
    if (
      expectedOwner &&
      !isSafeStoragePath(chunk.path, expectedOwner.userId, expectedOwner.fileId)
    ) {
      console.warn(
        "[github-storage] Skipping unsafe storage path during deletion"
      );
      continue;
    }

    const res = await deleteChunkFromGitHub(chunk, expectedOwner);
    if (res.ok) {
      deletedCount++;
    } else {
      queuedCount++;
      try {
        const db = getDb();
        await db.insert(pendingStorageDeletions).values({
          storagePath: chunk.path,
          storageSha: chunk.sha,
          attempts: 1,
          lastError: (res.error || "Unknown error").slice(0, 300),
          nextRetryAt: new Date(Date.now() + 5 * 60_000),
        });
      } catch (queueErr) {
        console.error(
          "[github-storage] Failed to enqueue pending deletion:",
          queueErr
        );
      }
    }
  }

  return { deletedCount, queuedCount };
}
