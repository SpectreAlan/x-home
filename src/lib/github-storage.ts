import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { pendingStorageDeletions, type StorageChunkRef } from "@/db/schema";
import { normalizeUuid } from "./uuid";

const GITHUB_TIMEOUT_MS = 15_000;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SHA_REGEX = /^[0-9a-f]{40}$/i;

export class GitHubUploadError extends Error {
  status?: number;
  /** True ONLY when GitHub explicitly rejected the request (4xx) before writing the object */
  definiteNotWritten: boolean;

  constructor(
    message: string,
    opts?: { status?: number; definiteNotWritten?: boolean }
  ) {
    super(message);
    this.name = "GitHubUploadError";
    this.status = opts?.status;
    this.definiteNotWritten = Boolean(opts?.definiteNotWritten);
  }
}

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
  totalChunks: number,
  objectNonceHex?: string
): string {
  const normUserId = normalizeUuid(userId);
  const normFileId = normalizeUuid(fileId);
  if (!UUID_REGEX.test(normUserId) || !UUID_REGEX.test(normFileId)) {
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
  if (
    objectNonceHex !== undefined &&
    !/^[0-9a-f]{12,32}$/i.test(objectNonceHex)
  ) {
    throw new Error("非法的对象防复用标识");
  }
  const baseDir = getStorageBaseDir();
  const noncePart = objectNonceHex ? `-${objectNonceHex.toLowerCase()}` : "";
  const suffix = totalChunks > 1 ? `.zip.part${chunkIndex}` : `.zip`;
  return `${baseDir}/${normUserId}/${normFileId}${noncePart}${suffix}`;
}

export function isSafeStoragePath(
  storagePath: string,
  expectedUserId: string,
  expectedFileId: string
): boolean {
  const normUserId = normalizeUuid(expectedUserId);
  const normFileId = normalizeUuid(expectedFileId);
  if (!UUID_REGEX.test(normUserId) || !UUID_REGEX.test(normFileId)) {
    return false;
  }
  const baseDir = getStorageBaseDir();
  const prefix = `${baseDir}/${normUserId}/${normFileId}`;
  if (!storagePath.startsWith(prefix)) return false;
  const suffix = storagePath.slice(prefix.length);
  // Supports 128-bit (32 hex) & 48-bit (12 hex) non-reusable suffixes AND legacy `.zip(.partN)?`
  return /^(?:-[0-9a-f]{12,32})?\.zip(\.part(?:0|[1-9]\d*))?$/i.test(suffix);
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
 * Verifies that the configured GitHub PAT can actually access the storage repository and branch.
 * Used to distinguish genuine object 404 (already deleted) from permission/token/repo 404!
 */
export async function verifyGitHubBranchAccess(
  fetchImpl: typeof fetch = fetch,
  cfgOverride?: GitHubStorageConfig
): Promise<{ accessible: boolean; error?: string }> {
  try {
    const cfg = cfgOverride ?? getConfig();
    const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/branches/${encodeURIComponent(cfg.branch)}`;
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "xHome-Vault",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      return { accessible: true };
    }
    return {
      accessible: false,
      error: `Branch access check failed (HTTP ${res.status})`,
    };
  } catch (err) {
    return {
      accessible: false,
      error: err instanceof Error ? err.message : "Branch check network error",
    };
  }
}

/**
 * Inspects whether a deterministic storage path exists on GitHub (for pending_reconcile recovery).
 */
export async function inspectGitHubObject(
  path: string,
  fetchImpl: typeof fetch = fetch,
  cfgOverride?: GitHubStorageConfig
): Promise<
  | { status: "exists"; sha: string }
  | { status: "not_found" }
  | { status: "error"; error: string }
> {
  try {
    const cfg = cfgOverride ?? getConfig();
    const url = `${buildContentsUrl(cfg, path)}?ref=${encodeURIComponent(cfg.branch)}`;
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "xHome-Vault",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });

    if (res.status === 404) {
      const branchCheck = await verifyGitHubBranchAccess(fetchImpl, cfg);
      if (branchCheck.accessible) {
        return { status: "not_found" };
      }
      return {
        status: "error",
        error: branchCheck.error || "404 with inaccessible repo/branch",
      };
    }

    if (!res.ok) {
      return { status: "error", error: `HTTP ${res.status}` };
    }

    const data = (await res.json()) as { sha?: string };
    if (!data.sha || !isValidGitSha(data.sha)) {
      return { status: "error", error: "Missing valid SHA in inspect response" };
    }
    return { status: "exists", sha: data.sha };
  } catch (err) {
    return {
      status: "error",
      error: err instanceof Error ? err.message : "Inspect network error",
    };
  }
}

export async function uploadChunkToGitHub(params: {
  path: string;
  contentBase64: string;
  commitMessage: string;
}): Promise<{ path: string; sha: string }> {
  const cfg = getConfig();
  const url = buildContentsUrl(cfg, params.path);

  let response: Response;
  try {
    response = await fetch(url, {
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
  } catch (err) {
    // Network timeout or transport error: remote write outcome is UNCERTAIN
    throw new GitHubUploadError(
      err instanceof Error && err.name === "TimeoutError"
        ? "GitHub 存储上传超时"
        : "GitHub 存储上传网络异常",
      { definiteNotWritten: false }
    );
  }

  if (!response.ok) {
    const status = response.status;
    // Only explicit client/auth rejections (400/401/403/404/422) guarantee object was NOT written
    const definiteNotWritten =
      status === 400 ||
      status === 401 ||
      status === 403 ||
      status === 404 ||
      status === 422;
    throw new GitHubUploadError(`GitHub 存储上传失败 (HTTP ${status})`, {
      status,
      definiteNotWritten,
    });
  }

  const data = (await response.json()) as {
    content?: { path?: string; sha?: string };
  };

  if (!data.content?.sha || !isValidGitSha(data.content.sha)) {
    throw new GitHubUploadError("GitHub 存储未返回有效校验摘要", {
      definiteNotWritten: false,
    });
  }

  return {
    path: data.content.path || params.path,
    sha: data.content.sha,
  };
}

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
 * Deletes a single file/chunk from GitHub repository.
 * On HTTP 404, verifies branch accessibility before concluding the object truly does not exist
 * (prevents private-repo auth failures from being misclassified as successful deletion!).
 */
export async function deleteChunkFromGitHub(
  chunk: Pick<StorageChunkRef, "path" | "sha">,
  expectedOwner?: { userId: string; fileId: string },
  opts?: { fetchImpl?: typeof fetch; cfgOverride?: GitHubStorageConfig }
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

  const fetchImpl = opts?.fetchImpl ?? fetch;

  try {
    const cfg = opts?.cfgOverride ?? getConfig();
    const url = buildContentsUrl(cfg, chunk.path);

    const response = await fetchImpl(url, {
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
      const accessCheck = await verifyGitHubBranchAccess(fetchImpl, cfg);
      if (accessCheck.accessible) {
        return { ok: true, notFound: true };
      }
      return {
        ok: false,
        error: `DELETE returned 404 and branch check failed: ${accessCheck.error || "inaccessible"}`,
      };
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

export const RECONCILE_SHA_SENTINEL = "reconcile";

/**
 * Enqueues a deterministic storage path whose GitHub SHA is unknown (e.g. timed-out upload)
 * into `pending_storage_deletions` for delayed remote inspection and cleanup.
 */
export async function enqueuePendingReconcileDeletion(
  storagePath: string,
  expectedOwner: { userId: string; fileId: string }
): Promise<void> {
  assertSafeStoragePath(
    storagePath,
    expectedOwner.userId,
    expectedOwner.fileId
  );
  const db = getDb();
  await db.insert(pendingStorageDeletions).values({
    storagePath,
    storageSha: RECONCILE_SHA_SENTINEL,
    attempts: 0,
    lastError: "Pending remote reconciliation for uncertain upload",
    nextRetryAt: new Date(Date.now() + 2 * 60_000),
  });
}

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
      const db = getDb();
      await db.insert(pendingStorageDeletions).values({
        storagePath: chunk.path,
        storageSha: chunk.sha,
        attempts: 1,
        lastError: (res.error || "Unknown error").slice(0, 300),
        nextRetryAt: new Date(Date.now() + 5 * 60_000),
      });
      queuedCount++;
    }
  }

  return { deletedCount, queuedCount };
}

export interface ClaimedOutboxTask {
  id: string;
  storagePath: string;
  storageSha: string;
}

/**
 * Best-effort immediate drainer for transactional outbox rows already persisted in
 * `pending_storage_deletions` under `claimToken`.
 * - On GitHub DELETE success: removes the outbox row.
 * - On GitHub DELETE failure: increments `attempts`, releases lease, sets 5m backoff.
 * - On time-budget exhaustion: releases lease on remaining tasks with immediate `nextRetryAt`
 *   so background Cron picks them up without waiting for lease expiry.
 */
export async function drainClaimedOutboxTasks(
  tasks: ClaimedOutboxTask[],
  claimToken: string,
  opts?: {
    timeBudgetMs?: number;
    fetchImpl?: typeof fetch;
    cfgOverride?: GitHubStorageConfig;
  }
): Promise<{ deletedCount: number; deferredCount: number }> {
  if (tasks.length === 0) {
    return { deletedCount: 0, deferredCount: 0 };
  }

  const db = getDb();
  const deadline = Date.now() + (opts?.timeBudgetMs ?? 8_000);
  let deletedCount = 0;
  let deferredCount = 0;

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task.storageSha === RECONCILE_SHA_SENTINEL) {
      deferredCount++;
      continue;
    }

    const ownedCond = and(
      eq(pendingStorageDeletions.id, task.id),
      eq(pendingStorageDeletions.claimToken, claimToken)
    );

    if (Date.now() >= deadline) {
      await db
        .update(pendingStorageDeletions)
        .set({
          claimToken: null,
          leaseExpiresAt: null,
          nextRetryAt: new Date(),
        })
        .where(ownedCond)
        .catch(() => {});
      deferredCount++;
      continue;
    }

    const res = await deleteChunkFromGitHub(
      { path: task.storagePath, sha: task.storageSha },
      undefined,
      { fetchImpl: opts?.fetchImpl, cfgOverride: opts?.cfgOverride }
    );

    if (res.ok) {
      await db
        .delete(pendingStorageDeletions)
        .where(ownedCond)
        .catch(() => {});
      deletedCount++;
    } else {
      await db
        .update(pendingStorageDeletions)
        .set({
          attempts: 1,
          claimToken: null,
          leaseExpiresAt: null,
          lastError: (res.error || "Immediate outbox delete failed").slice(
            0,
            300
          ),
          nextRetryAt: new Date(Date.now() + 5 * 60_000),
        })
        .where(ownedCond)
        .catch(() => {});
      deferredCount++;
    }
  }

  return { deletedCount, deferredCount };
}
