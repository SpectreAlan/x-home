import type { StorageChunkRef } from "@/db/schema";

interface GitHubStorageConfig {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  baseDir: string;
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
    baseDir: (process.env.GITHUB_STORAGE_DIR || "xhome-files").replace(
      /^\/+|\/+$/g,
      ""
    ),
  };
}

function buildContentsUrl(cfg: GitHubStorageConfig, filePath: string): string {
  const encodedPath = filePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodedPath}`;
}

export function buildStoragePath(
  userId: string,
  fileId: string,
  chunkIndex: number,
  totalChunks: number
): string {
  const cfg = getConfig();
  const suffix = totalChunks > 1 ? `.zip.part${chunkIndex}` : `.zip`;
  return `${cfg.baseDir}/${userId}/${fileId}${suffix}`;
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
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `GitHub 文件上传失败 (HTTP ${response.status}): ${errText.slice(0, 200)}`
    );
  }

  const data = (await response.json()) as {
    content?: { path?: string; sha?: string };
  };

  if (!data.content?.sha) {
    throw new Error("GitHub API 未返回文件 SHA");
  }

  return {
    path: data.content.path || params.path,
    sha: data.content.sha,
  };
}

/**
 * Download raw bytes of a file/chunk from GitHub via Contents API (raw media type supports up to 100MB).
 */
export async function downloadChunkFromGitHub(
  path: string
): Promise<Uint8Array> {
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
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `GitHub 文件下载失败 (HTTP ${response.status}): ${errText.slice(0, 200)}`
    );
  }

  const arr = await response.arrayBuffer();
  return new Uint8Array(arr);
}

/**
 * Delete a single file/chunk from GitHub repository. Ignores 404 (already deleted).
 */
export async function deleteChunkFromGitHub(
  chunk: Pick<StorageChunkRef, "path" | "sha">
): Promise<void> {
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
  });

  if (!response.ok && response.status !== 404) {
    const errText = await response.text().catch(() => "");
    console.error(
      `[github-storage] Failed to delete ${chunk.path} (${response.status}): ${errText}`
    );
  }
}

export async function deleteFileChunksFromGitHub(
  chunks: StorageChunkRef[]
): Promise<void> {
  if (!chunks || chunks.length === 0) return;
  // Delete sequentially to avoid GitHub branch ref lock conflicts (409)
  for (const chunk of chunks) {
    try {
      await deleteChunkFromGitHub(chunk);
    } catch (err) {
      console.error("[github-storage] Chunk delete error:", chunk.path, err);
    }
  }
}
