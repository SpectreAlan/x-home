import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { pendingStorageDeletions, type StorageChunkRef } from "@/db/schema";
import { normalizeUuid } from "./uuid";

const R2_TIMEOUT_MS = 20_000;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** S3 / R2 ETag: hex MD5 (32 chars), multipart ETag (`<hex>-<parts>`), or SHA-256 fallback (64 hex) */
const SAFE_ETAG_REGEX = /^[0-9a-f]{16,64}(?:-\d{1,5})?$/i;

export class R2UploadError extends Error {
  status?: number;
  /** True ONLY when R2 explicitly rejected the request (4xx) before writing the object */
  definiteNotWritten: boolean;

  constructor(
    message: string,
    opts?: { status?: number; definiteNotWritten?: boolean }
  ) {
    super(message);
    this.name = "R2UploadError";
    this.status = opts?.status;
    this.definiteNotWritten = Boolean(opts?.definiteNotWritten);
  }
}

export interface R2StorageConfig {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint: string;
  baseDir: string;
}

export function getStorageBaseDir(): string {
  return (process.env.R2_KEY_PREFIX || "xhome-files").replace(/^\/+|\/+$/g, "");
}

function getConfig(): R2StorageConfig {
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET_NAME || "").trim();
  const customEndpoint = (process.env.R2_ENDPOINT || "")
    .trim()
    .replace(/\/+$/g, "");

  if (!accessKeyId || !secretAccessKey || !bucket) {
    throw new Error(
      "未完整配置 Cloudflare R2 环境变量（R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME）"
    );
  }
  const endpoint =
    customEndpoint ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");
  if (!endpoint) {
    throw new Error("未配置 R2_ACCOUNT_ID 或 R2_ENDPOINT 环境变量");
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint,
    baseDir: getStorageBaseDir(),
  };
}

/** RFC 3986 strict URI encoding required by AWS Signature V4 */
function encodeRfc3986(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeObjectKey(objectKey: string): string {
  const segments = objectKey.split("/");
  if (
    segments.some(
      (seg) => !seg || seg === "." || seg === ".." || seg.includes("\\")
    )
  ) {
    throw new Error("非法存储路径片段");
  }
  return segments.map(encodeRfc3986).join("/");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256HexBytes(data: Uint8Array | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso, // YYYYMMDDTHHMMSSZ
    dateStamp: iso.slice(0, 8), // YYYYMMDD
  };
}

/**
 * 零依赖 AWS Signature Version 4 签名器（Cloudflare R2 S3 兼容接口，region="auto", service="s3"）
 */
export function signR2Request(params: {
  method: "GET" | "PUT" | "HEAD" | "DELETE";
  cfg: R2StorageConfig;
  objectKey?: string;
  body?: Uint8Array;
  contentType?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const { method, cfg, objectKey, body, contentType } = params;
  const endpointUrl = new URL(cfg.endpoint);
  const encodedBucket = encodeRfc3986(cfg.bucket);
  const canonicalUri = objectKey
    ? `/${encodedBucket}/${encodeObjectKey(objectKey)}`
    : `/${encodedBucket}`;
  const fullUrl = `${endpointUrl.origin}${canonicalUri}`;

  const payloadHash = sha256HexBytes(body ?? "");
  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date());
  const region = "auto";
  const service = "s3";

  const canonicalHeadersMap: Record<string, string> = {
    host: endpointUrl.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) {
    canonicalHeadersMap["content-type"] = contentType;
  }

  const sortedHeaderKeys = Object.keys(canonicalHeadersMap).sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${canonicalHeadersMap[k].trim()}\n`)
    .join("");
  const signedHeaders = sortedHeaderKeys.join(";");

  const canonicalRequest = [
    method,
    canonicalUri,
    "", // canonical query string (none used for object PUT/GET/HEAD/DELETE)
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256HexBytes(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Authorization: authorization,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    "User-Agent": "xHome-Vault",
  };
  if (contentType) {
    headers["Content-Type"] = contentType;
  }

  return { url: fullUrl, headers };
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

export function normalizeStorageEtag(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "");
}

export function isValidStorageEtag(etag: string): boolean {
  return SAFE_ETAG_REGEX.test(etag);
}

/**
 * 核验 Cloudflare R2 存储桶与 API 令牌是否可正常访问（HEAD /<bucket>），
 * 用于在对象返回 404 时区分「对象确实已删除」与「存储桶配置错误/鉴权失效」。
 */
export async function verifyR2BucketAccess(
  fetchImpl: typeof fetch = fetch,
  cfgOverride?: R2StorageConfig
): Promise<{ accessible: boolean; error?: string }> {
  try {
    const cfg = cfgOverride ?? getConfig();
    const { url, headers } = signR2Request({ method: "HEAD", cfg });
    const res = await fetchImpl(url, {
      method: "HEAD",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      return { accessible: true };
    }
    return {
      accessible: false,
      error: `R2 bucket access check failed (HTTP ${res.status})`,
    };
  } catch (err) {
    return {
      accessible: false,
      error: err instanceof Error ? err.message : "R2 bucket check network error",
    };
  }
}

/**
 * 探测指定对象是否存在于 Cloudflare R2（用于 pending_reconcile 对账恢复）
 */
export async function inspectR2Object(
  path: string,
  fetchImpl: typeof fetch = fetch,
  cfgOverride?: R2StorageConfig
): Promise<
  | { status: "exists"; etag: string }
  | { status: "not_found" }
  | { status: "error"; error: string }
> {
  try {
    const cfg = cfgOverride ?? getConfig();
    const { url, headers } = signR2Request({
      method: "HEAD",
      cfg,
      objectKey: path,
    });
    const res = await fetchImpl(url, {
      method: "HEAD",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(R2_TIMEOUT_MS),
    });

    if (res.status === 404) {
      const bucketCheck = await verifyR2BucketAccess(fetchImpl, cfg);
      if (bucketCheck.accessible) {
        return { status: "not_found" };
      }
      return {
        status: "error",
        error: bucketCheck.error || "404 with inaccessible R2 bucket",
      };
    }

    if (!res.ok) {
      return { status: "error", error: `HTTP ${res.status}` };
    }

    const etag = normalizeStorageEtag(res.headers.get("etag"));
    if (!isValidStorageEtag(etag)) {
      return { status: "error", error: "Missing valid ETag in R2 HEAD response" };
    }
    return { status: "exists", etag };
  } catch (err) {
    return {
      status: "error",
      error: err instanceof Error ? err.message : "R2 inspect network error",
    };
  }
}

/**
 * 将加密后的二进制分片直接上传至 Cloudflare R2（原始二进制流，无 Base64 膨胀）
 */
export async function uploadChunkToR2(params: {
  path: string;
  contentBytes: Uint8Array;
  fetchImpl?: typeof fetch;
  cfgOverride?: R2StorageConfig;
}): Promise<{ path: string; etag: string }> {
  const cfg = params.cfgOverride ?? getConfig();
  const fetchImpl = params.fetchImpl ?? fetch;
  const { url, headers } = signR2Request({
    method: "PUT",
    cfg,
    objectKey: params.path,
    body: params.contentBytes,
    contentType: "application/octet-stream",
  });

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "PUT",
      headers,
      body: Buffer.from(params.contentBytes),
      signal: AbortSignal.timeout(R2_TIMEOUT_MS),
    });
  } catch (err) {
    // Network timeout or transport error: remote write outcome is UNCERTAIN
    throw new R2UploadError(
      err instanceof Error && err.name === "TimeoutError"
        ? "Cloudflare R2 上传超时"
        : "Cloudflare R2 上传网络异常",
      { definiteNotWritten: false }
    );
  }

  if (!response.ok) {
    const status = response.status;
    // Only explicit client/auth rejections guarantee object was NOT written
    const definiteNotWritten =
      status === 400 ||
      status === 401 ||
      status === 403 ||
      status === 404 ||
      status === 405 ||
      status === 411 ||
      status === 413 ||
      status === 422;
    throw new R2UploadError(`Cloudflare R2 上传失败 (HTTP ${status})`, {
      status,
      definiteNotWritten,
    });
  }

  const responseEtag = normalizeStorageEtag(response.headers.get("etag"));
  const etag = isValidStorageEtag(responseEtag)
    ? responseEtag
    : sha256HexBytes(params.contentBytes);

  return {
    path: params.path,
    etag,
  };
}

export async function downloadChunkFromR2(
  path: string,
  expectedOwner?: { userId: string; fileId: string },
  opts?: { fetchImpl?: typeof fetch; cfgOverride?: R2StorageConfig }
): Promise<Uint8Array> {
  if (expectedOwner) {
    assertSafeStoragePath(path, expectedOwner.userId, expectedOwner.fileId);
  }
  const cfg = opts?.cfgOverride ?? getConfig();
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const { url, headers } = signR2Request({
    method: "GET",
    cfg,
    objectKey: path,
  });

  const response = await fetchImpl(url, {
    method: "GET",
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(R2_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Cloudflare R2 下载失败 (HTTP ${response.status})`);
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
 * 从 Cloudflare R2 物理删除单个加密分片（立即释放存储配额，无 Git 历史残留）。
 * S3/R2 DELETE 为幂等操作（204/200 均表示对象已不存在）；若返回 404，会二次核验存储桶可访问性，
 * 防止存储桶名错误或权限异常被误判为删除成功。
 */
export async function deleteChunkFromR2(
  chunk: Pick<StorageChunkRef, "path">,
  expectedOwner?: { userId: string; fileId: string },
  opts?: { fetchImpl?: typeof fetch; cfgOverride?: R2StorageConfig }
): Promise<ChunkDeleteResult> {
  if (expectedOwner) {
    assertSafeStoragePath(
      chunk.path,
      expectedOwner.userId,
      expectedOwner.fileId
    );
  }

  const fetchImpl = opts?.fetchImpl ?? fetch;

  try {
    const cfg = opts?.cfgOverride ?? getConfig();
    const { url, headers } = signR2Request({
      method: "DELETE",
      cfg,
      objectKey: chunk.path,
    });

    const response = await fetchImpl(url, {
      method: "DELETE",
      headers,
      signal: AbortSignal.timeout(R2_TIMEOUT_MS),
    });

    if (response.status === 404) {
      const accessCheck = await verifyR2BucketAccess(fetchImpl, cfg);
      if (accessCheck.accessible) {
        return { ok: true, notFound: true };
      }
      return {
        ok: false,
        error: `R2 DELETE returned 404 and bucket check failed: ${accessCheck.error || "inaccessible"}`,
      };
    }

    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "R2 delete failed",
    };
  }
}

export const RECONCILE_ETAG_SENTINEL = "reconcile";

/**
 * 将上传结果不确定的对象路径入队 `pending_storage_deletions`，延迟由后台 Cron 对账清理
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
    storageEtag: RECONCILE_ETAG_SENTINEL,
    attempts: 0,
    lastError: "Pending remote R2 reconciliation for uncertain upload",
    nextRetryAt: new Date(Date.now() + 2 * 60_000),
  });
}

export async function deleteFileChunksWithRetryQueue(
  chunks: Array<Pick<StorageChunkRef, "path" | "etag">>,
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
        "[r2-storage] Skipping unsafe storage path during deletion"
      );
      continue;
    }

    const res = await deleteChunkFromR2(chunk, expectedOwner);
    if (res.ok) {
      deletedCount++;
    } else {
      const db = getDb();
      await db.insert(pendingStorageDeletions).values({
        storagePath: chunk.path,
        storageEtag: chunk.etag,
        attempts: 1,
        lastError: (res.error || "Unknown R2 delete error").slice(0, 300),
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
  storageEtag: string;
}

/**
 * 事务性 Outbox 立即清理器：在 Serverless 请求预算内尽快物理删除 R2 分片；
 * 若失败或超出预算，则释放租约交由后台 Cron 指数退避重试直至彻底清空。
 */
export async function drainClaimedOutboxTasks(
  tasks: ClaimedOutboxTask[],
  claimToken: string,
  opts?: {
    timeBudgetMs?: number;
    fetchImpl?: typeof fetch;
    cfgOverride?: R2StorageConfig;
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
    if (task.storageEtag === RECONCILE_ETAG_SENTINEL) {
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

    const res = await deleteChunkFromR2(
      { path: task.storagePath },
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
          lastError: (res.error || "Immediate R2 outbox delete failed").slice(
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
