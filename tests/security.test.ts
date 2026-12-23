import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  generateRandomUsername,
  normalizeEmail,
  validateAccountPassword,
  validateEmail,
  validateUsername,
} from "../src/lib/auth-validation";
import { PROTECTED_BOTID_ROUTES } from "../src/lib/botid-routes";
import {
  DEFAULT_USER_STORAGE_QUOTA_MB,
  parseUserStorageQuotaMb,
  validateAdminInitCredentials,
} from "../src/lib/bootstrap";
import { bytesToBase64, randomBytes } from "../src/lib/crypto/encoding";
import {
  ARCHIVE_PASSWORD_LENGTH,
  OPAQUE_ZIP_ENTRY_NAME,
  compressAndEncryptFile,
  decryptAndExtractFile,
  generateArchivePassword,
} from "../src/lib/crypto/file-crypto";
import {
  DEK_PROOF_STORAGE_PREFIX,
  canDecryptWithPrimaryKeyOnly,
  decryptWithServerKey,
  encryptWithServerKey,
  getCandidateOtpHashes,
  hashDekProofForStorage,
  hashOtpCode,
  hashPasswordAsync,
  isCurrentStoredDekProofFormat,
  needsServerKeyReencryption,
  reencryptWithActiveServerKey,
  runServerKeyRotationEngine,
  sha256Hex,
  validateServerDataKeyRotationConfig,
  verifyPasswordAsync,
  verifyStoredDekProof,
} from "../src/lib/crypto/server-crypto";
import {
  buildOtpAuthUri,
  generateTotpCode,
  normalizeBase32Secret,
  parseOtpAuthUri,
} from "../src/lib/crypto/totp";
import {
  decryptServerRequest,
  encryptServerResponse,
  getServerTransportPublicKeyBase64,
  validateEnvelopeStructure,
} from "../src/lib/crypto/transport-server";
import {
  decryptClientResponse,
  encryptClientRequest,
} from "../src/lib/crypto/transport-shared";
import {
  PBKDF2_V2_ITERATIONS,
  computeDekProof,
  decryptPayload,
  deriveKEK,
  encryptPayload,
  generateRawDEK,
  generateVersionedVaultSalt,
  importDEK,
  isValidStrictVaultSalt,
  parseVaultSalt,
  unwrapBytesWithKEK,
  verifyRotatedVaultMaterial,
  wrapBytesWithKEK,
} from "../src/lib/crypto/vault";
import {
  assertSafeStoragePath,
  buildStoragePath,
  deleteChunkFromR2,
  downloadChunkFromR2,
  inspectR2Object,
  isSafeStoragePath,
  isValidStorageEtag,
  normalizeStorageEtag,
  signR2Request,
  uploadChunkToR2,
  type R2StorageConfig,
} from "../src/lib/r2-storage";
import {
  enMessages,
  normalizeLocale,
  toHtmlLang,
  toIntlLocale,
  translate,
  zhMessages,
  type TranslationKey,
} from "../src/lib/i18n";
import {
  createStoredPushChannel,
  extractPrimaryEmailFromChannels,
  isPrivateOrReservedIp,
  maskClientIp,
  maskPushChannelHint,
  mergeEditedChannelConfig,
  parseBarkQuickInput,
  parseStoredPushChannels,
  resolveReminderPushTargets,
  sendLoginOtpViaChannel,
  sendPushToAll,
  sendPushViaConfig,
  sendPushWithFallback,
  sendReminderAlert,
  sendSuspiciousLoginAlert,
  serializePushChannelStore,
  toPublicPushChannels,
  validatePublicHttpsUrl,
  type StoredPushChannel,
} from "../src/lib/push";
import {
  computeAdvanceTriggerAt,
  computeNextOccurrence,
  expandReminderDaysInMonth,
  formatAdvanceLabel,
  formatReminderDateTime,
  formatRepeatLabel,
  resolveLunarDateToGregorian,
  wallClockToUtcDate,
} from "../src/lib/reminder-schedule";
import {
  checkIngressBurstLimit,
  getTrustedClientIp,
  resolveTrustProxyMode,
} from "../src/lib/rate-limit";
import { sanitizeSafeRedirectPath } from "../src/lib/safe-redirect";
import {
  isSafeInlinePreviewImage,
  sanitizeDownloadMimeType,
  toSafeBookmarkHref,
  validateAndNormalizeBookmarkUrl,
} from "../src/lib/safe-url";
import {
  signOtpSelectToken,
  signPushChannelOtpToken,
  signPushChannelVerifiedToken,
  signRegisterOtpToken,
  signSessionToken,
  signTrustedDeviceToken,
  verifyOtpSelectToken,
  verifyPushChannelOtpToken,
  verifyPushChannelVerifiedToken,
  verifyRegisterOtpToken,
  verifySessionToken,
  verifyTrustedDeviceToken,
} from "../src/lib/session";
import { computeExpiresAt, formatRemainingTtl } from "../src/lib/ttl";
import { normalizeUuid } from "../src/lib/uuid";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const FILE_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FILE_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function testR2StoragePathAndEtagValidation() {
  const singlePath = buildStoragePath(USER_A, FILE_1, 0, 1);
  assert.equal(singlePath, `xhome-files/${USER_A}/${FILE_1}.zip`);
  assert.equal(isSafeStoragePath(singlePath, USER_A, FILE_1), true);

  const partPath = buildStoragePath(USER_A, FILE_1, 2, 5);
  assert.equal(partPath, `xhome-files/${USER_A}/${FILE_1}.zip.part2`);
  assert.equal(isSafeStoragePath(partPath, USER_A, FILE_1), true);

  // Non-reusable server-generated objectNonce paths (Round 5 P2-6)
  const nonceSingle = buildStoragePath(USER_A, FILE_1, 0, 1, "a1b2c3d4e5f6");
  assert.equal(nonceSingle, `xhome-files/${USER_A}/${FILE_1}-a1b2c3d4e5f6.zip`);
  assert.equal(isSafeStoragePath(nonceSingle, USER_A, FILE_1), true);
  assert.equal(isSafeStoragePath(nonceSingle, USER_B, FILE_1), false);
  assert.equal(isSafeStoragePath(nonceSingle, USER_A, FILE_2), false);

  const noncePart = buildStoragePath(USER_A, FILE_1, 1, 3, "ABCDEF012345");
  assert.equal(
    noncePart,
    `xhome-files/${USER_A}/${FILE_1}-abcdef012345.zip.part1`
  );
  assert.equal(isSafeStoragePath(noncePart, USER_A, FILE_1), true);

  // 128-bit (32-hex) objectNonce + mixed-case UUID canonicalization (Round 6 P3-7)
  const nonce128 = "0123456789abcdef0123456789abcdef";
  const upperUser = USER_A.toUpperCase();
  const upperFile = FILE_1.toUpperCase();
  const canonical128 = buildStoragePath(upperUser, upperFile, 0, 1, nonce128);
  assert.equal(
    canonical128,
    `xhome-files/${USER_A}/${FILE_1}-${nonce128}.zip`
  );
  assert.equal(isSafeStoragePath(canonical128, upperUser, upperFile), true);
  assert.equal(isSafeStoragePath(canonical128, USER_A, FILE_1), true);
  assert.equal(normalizeUuid(upperUser), USER_A);
  assert.equal(normalizeUuid(`  ${upperFile}  `), FILE_1);

  // Invalid nonce formats MUST be rejected
  assert.throws(() => buildStoragePath(USER_A, FILE_1, 0, 1, "short"));
  assert.throws(() => buildStoragePath(USER_A, FILE_1, 0, 1, "a".repeat(33)));
  assert.throws(() => buildStoragePath(USER_A, FILE_1, 0, 1, "zzzzzzzzzzzz"));
  assert.equal(
    isSafeStoragePath(`xhome-files/${USER_A}/${FILE_1}-short.zip`, USER_A, FILE_1),
    false
  );
  assert.equal(
    isSafeStoragePath(`xhome-files/${USER_A}/${FILE_1}-zzzzzzzzzzzz.zip`, USER_A, FILE_1),
    false
  );

  // Cross-user access MUST be rejected
  assert.equal(isSafeStoragePath(singlePath, USER_B, FILE_1), false);
  assert.throws(() => assertSafeStoragePath(singlePath, USER_B, FILE_1));

  // Cross-file access MUST be rejected
  assert.equal(isSafeStoragePath(singlePath, USER_A, FILE_2), false);

  // Path traversal & root repository paths MUST be rejected
  assert.equal(
    isSafeStoragePath(`xhome-files/${USER_A}/../${USER_B}/${FILE_1}.zip`, USER_A, FILE_1),
    false
  );
  assert.equal(isSafeStoragePath("README.md", USER_A, FILE_1), false);
  assert.equal(
    isSafeStoragePath(`xhome-files/${USER_A}/${FILE_1}.zip/../../etc`, USER_A, FILE_1),
    false
  );
  assert.equal(
    isSafeStoragePath(`xhome-files/${USER_A}/${FILE_1}.zip.part-1`, USER_A, FILE_1),
    false
  );

  // Invalid chunk indices
  assert.throws(() => buildStoragePath(USER_A, FILE_1, 3, 3));
  assert.throws(() => buildStoragePath(USER_A, FILE_1, -1, 3));
  assert.throws(() => buildStoragePath("../evil", FILE_1, 0, 1));

  // R2 ETag validation
  assert.equal(isValidStorageEtag("a".repeat(32)), true);
  assert.equal(isValidStorageEtag(`${"a".repeat(32)}-2`), true);
  assert.equal(normalizeStorageEtag(`"${"a".repeat(32)}"`), "a".repeat(32));
  assert.equal(isValidStorageEtag("pending"), false);
  assert.equal(isValidStorageEtag("reconcile"), false);
  assert.equal(isValidStorageEtag("not-an-etag"), false);

  console.log("[PASS] 1. Cloudflare R2 storage path ownership, traversal & ETag checks");
}

async function testProdAdminCredentialsGuard() {
  // Unset NODE_ENV (e.g. CLI db:seed against prod DB) without credentials MUST throw
  assert.throws(() =>
    validateAdminInitCredentials({
      nodeEnv: undefined,
      password: "",
      vaultKey: "",
      pushKey: "",
    })
  );

  // Even NODE_ENV=development MUST throw unless ALLOW_DEV_DEFAULT_ADMIN="true"
  assert.throws(() =>
    validateAdminInitCredentials({
      nodeEnv: "development",
      password: "",
      vaultKey: "",
      pushKey: "",
    })
  );

  // Explicit opt-in dev defaults only work in development
  const devOk = validateAdminInitCredentials({
    nodeEnv: "development",
    allowDevDefaultAdmin: "true",
  });
  assert.ok(devOk.password.length >= 12);

  // Explicit opt-in dev flag MUST NOT bypass production guard
  assert.throws(() =>
    validateAdminInitCredentials({
      nodeEnv: "production",
      allowDevDefaultAdmin: "true",
      password: "",
      vaultKey: "",
      pushKey: "",
    })
  );

  // Missing env vars in production MUST throw
  assert.throws(() =>
    validateAdminInitCredentials({
      nodeEnv: "production",
      password: "",
      vaultKey: "",
      pushKey: "",
    })
  );

  // Example placeholder values MUST throw in production
  assert.throws(() =>
    validateAdminInitCredentials({
      nodeEnv: "production",
      password: "ChangeMe!StrongPassword2026",
      vaultKey: "StrongUniqueVaultKey!9999",
      pushKey: "PDURealKey12345678",
    })
  );

  // Identical password and vaultKey MUST throw in production
  assert.throws(() =>
    validateAdminInitCredentials({
      nodeEnv: "production",
      password: "SameStrongSecretValue!2026",
      vaultKey: "SameStrongSecretValue!2026",
      pushKey: "PDURealKey12345678",
    })
  );

  // Valid distinct production credentials succeed
  const ok = validateAdminInitCredentials({
    nodeEnv: "production",
    password: "ProdAdminPassword!8848#",
    vaultKey: "ProdAdminVaultKey!9921$",
    pushKey: "PDURealKey12345678",
  });
  assert.equal(ok.password, "ProdAdminPassword!8848#");
  assert.equal(ok.vaultKey, "ProdAdminVaultKey!9921$");

  console.log("[PASS] 2. Production admin initialization credentials guard");
}

async function testSessionTokenSecurity() {
  const sid = "33333333-3333-4333-8333-333333333333";
  const token = await signSessionToken({
    sid,
    uid: USER_A,
    username: "xHome",
    role: "admin",
  });
  const verified = await verifySessionToken(token);
  assert.equal(verified?.sid, sid);
  assert.equal(verified?.uid, USER_A);

  // Tampered token MUST fail
  assert.equal(await verifySessionToken(`${token}x`), null);

  // Expired token MUST fail
  const expired = await signSessionToken(
    { sid, uid: USER_A, username: "xHome", role: "admin" },
    -10
  );
  assert.equal(await verifySessionToken(expired), null);

  console.log("[PASS] 3. Session token signing, sid binding & expiration");
}

async function testAsyncPasswordHashing() {
  const hashes = await Promise.all([
    hashPasswordAsync("StrongPass#1"),
    hashPasswordAsync("StrongPass#2"),
    hashPasswordAsync("StrongPass#3"),
  ]);
  assert.equal(await verifyPasswordAsync("StrongPass#1", hashes[0]), true);
  assert.equal(await verifyPasswordAsync("WrongPass", hashes[0]), false);
  assert.equal(await verifyPasswordAsync("StrongPass#2", hashes[1]), true);

  console.log("[PASS] 4. Concurrent async scrypt password hashing");
}

async function testTransportEnvelopeAndAadBinding() {
  const serverPk = getServerTransportPublicKeyBase64();
  const payload = { action: "list", secret: "classified-payload" };

  const { envelope, resKey, aad } = await encryptClientRequest(
    serverPk,
    payload,
    { method: "POST", pathname: "/api/notes" }
  );

  // Cross-endpoint replay MUST fail AAD verification
  await assert.rejects(() =>
    decryptServerRequest(envelope, {
      method: "POST",
      pathname: "/api/admin",
      persistNonce: false,
    })
  );

  // Cross-method replay MUST fail AAD verification
  await assert.rejects(() =>
    decryptServerRequest(envelope, {
      method: "GET",
      pathname: "/api/notes",
      persistNonce: false,
    })
  );

  // Missing/NaN timestamp MUST fail schema validation
  await assert.rejects(() =>
    decryptServerRequest(
      { ...envelope, ts: undefined },
      { method: "POST", pathname: "/api/notes", persistNonce: false }
    )
  );
  await assert.rejects(() =>
    decryptServerRequest(
      { ...envelope, ts: Date.now() - 300_000 },
      { method: "POST", pathname: "/api/notes", persistNonce: false }
    )
  );

  // Malformed ciphertext MUST NOT pollute nonce cache
  await assert.rejects(() =>
    decryptServerRequest(
      { ...envelope, data: bytesToBase64(randomBytes(32)) },
      { method: "POST", pathname: "/api/notes", persistNonce: false }
    )
  );

  // Legitimate request STILL succeeds after malformed attempt with same nonce!
  const dec = await decryptServerRequest<typeof payload>(envelope, {
    method: "POST",
    pathname: "/api/notes",
    persistNonce: false,
  });
  assert.deepEqual(dec.payload, payload);

  // Response encryption & decryption
  const encRes = await encryptServerResponse(
    { ok: true, data: { count: 7 } },
    dec.resKey,
    dec.aad
  );
  const clientRes = await decryptClientResponse<{ ok: boolean; data: { count: number } }>(
    encRes,
    resKey,
    aad
  );
  assert.equal(clientRes.data.count, 7);

  // Immediate replay of valid envelope MUST be blocked
  await assert.rejects(
    () =>
      decryptServerRequest(envelope, {
        method: "POST",
        pathname: "/api/notes",
        persistNonce: false,
      }),
    /replay/i
  );

  console.log("[PASS] 5. Transport encryption, method+path AAD binding & anti-replay");
}

async function testStrictZeroKnowledgeEnvelopeAndNonExtractableKeys() {
  // Admin and regular user each have strictly independent Vault Keys, salts, and random DEKs (zero escrow)
  const adminSalt = generateVersionedVaultSalt();
  const adminKek = await deriveKEK("AdminSuperVaultKey!2026", adminSalt);
  const adminRawDek = generateRawDEK();
  const adminDek = await importDEK(adminRawDek);
  assert.equal(adminDek.extractable, false);

  const userSalt = generateVersionedVaultSalt();
  const userKek = await deriveKEK("UserVaultKey!2026", userSalt);
  const rawDek = generateRawDEK();
  const dekProof1 = await computeDekProof(rawDek, userSalt);
  const dekProof2 = await computeDekProof(rawDek, userSalt);
  assert.equal(dekProof1, dekProof2);

  const dekWrappedUser = await wrapBytesWithKEK(rawDek, userKek);

  const userDek = await importDEK(rawDek);
  assert.equal(userDek.extractable, false);

  const secretData = { title: "机密凭据", password: "S3cr3t!Password" };
  const recAad = { recordType: "bookmark" as const, userId: USER_A, recordId: FILE_1 };
  const enc = await encryptPayload(userDek, secretData, recAad);

  // User unwraps own DEK and decrypts own data
  const unwrappedOwn = await unwrapBytesWithKEK(dekWrappedUser, userKek);
  const ownDek = await importDEK(unwrappedOwn);
  const decryptedOwn = await decryptPayload<typeof secretData>(
    ownDek,
    enc.ciphertext,
    enc.iv,
    recAad
  );
  assert.deepEqual(decryptedOwn, secretData);

  // Wrong vault key fails unwrap
  const wrongKek = await deriveKEK("WrongKey!", userSalt);
  await assert.rejects(() => unwrapBytesWithKEK(dekWrappedUser, wrongKek));

  // Strict Zero-Knowledge guarantee: Admin's Vault Key & Admin's DEK CANNOT unwrap or decrypt User A's data!
  const adminKekOnUserSalt = await deriveKEK("AdminSuperVaultKey!2026", userSalt);
  await assert.rejects(() => unwrapBytesWithKEK(dekWrappedUser, adminKek));
  await assert.rejects(() => unwrapBytesWithKEK(dekWrappedUser, adminKekOnUserSalt));
  await assert.rejects(() =>
    decryptPayload<typeof secretData>(adminDek, enc.ciphertext, enc.iv, recAad)
  );

  console.log("[PASS] 6. Strict zero-knowledge single-envelope encryption, non-extractable keys & admin isolation");
}

async function testTtlExpirationHelpers() {
  assert.equal(computeExpiresAt("permanent"), null);
  const exp5m = computeExpiresAt("5m");
  assert.ok(exp5m && new Date(exp5m).getTime() > Date.now() + 4 * 60_000);

  const past = new Date(Date.now() - 10_000).toISOString();
  const pastInfo = formatRemainingTtl(past);
  assert.equal(pastInfo.isExpired, true);
  assert.equal(pastInfo.label, "已过期");

  console.log("[PASS] 7. TTL expiration calculations");
}

async function testTrustedProxyAndIngressLimit() {
  const spoofedHeaders = new Headers({
    "x-forwarded-for": "1.2.3.4",
    "x-real-ip": "5.6.7.8",
    "cf-connecting-ip": "9.10.11.12",
    "x-vercel-forwarded-for": "13.14.15.16",
  });

  // Self-hosted default ("none") ignores ALL spoofable headers
  assert.equal(resolveTrustProxyMode({ trustProxyMode: "", vercel: "" }), "none");
  assert.equal(getTrustedClientIp({ headers: spoofedHeaders }, "none"), "direct");

  // Vercel mode ONLY trusts x-vercel-forwarded-for
  assert.equal(resolveTrustProxyMode({ vercel: "1" }), "vercel");
  assert.equal(
    getTrustedClientIp({ headers: spoofedHeaders }, "vercel"),
    "13.14.15.16"
  );
  assert.equal(
    getTrustedClientIp(
      { headers: new Headers({ "x-forwarded-for": "1.2.3.4" }) },
      "vercel"
    ),
    "unknown"
  );

  // Cloudflare mode ONLY trusts cf-connecting-ip
  assert.equal(
    getTrustedClientIp({ headers: spoofedHeaders }, "cloudflare"),
    "9.10.11.12"
  );

  // Pre-decrypt in-memory ingress burst limit blocks excess anonymous requests before DB write
  const bucket = `test-burst-${Date.now()}`;
  assert.equal(
    checkIngressBurstLimit({ bucket, ip: "10.0.0.1", maxRequests: 2, windowMs: 60_000 }).allowed,
    true
  );
  assert.equal(
    checkIngressBurstLimit({ bucket, ip: "10.0.0.1", maxRequests: 2, windowMs: 60_000 }).allowed,
    true
  );
  assert.equal(
    checkIngressBurstLimit({ bucket, ip: "10.0.0.1", maxRequests: 2, windowMs: 60_000 }).allowed,
    false
  );

  console.log("[PASS] 8. Trusted proxy IP extraction & pre-decrypt ingress burst guard");
}

async function testR2SigV4UploadDownloadAnd404Disambiguation() {
  const fakeCfg: R2StorageConfig = {
    accountId: "0123456789abcdef0123456789abcdef",
    accessKeyId: "AKIA_MOCK_R2_ACCESS_KEY",
    secretAccessKey: "MOCK_R2_SECRET_ACCESS_KEY_0123456789abcdef",
    bucket: "xhome-vault",
    endpoint: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    baseDir: "xhome-files",
  };
  const validPath = buildStoragePath(USER_A, FILE_1, 0, 1);
  const validEtag = "0123456789abcdef0123456789abcdef";

  // 0. AWS SigV4 deterministic signing & required headers
  const fixedNow = new Date("2026-12-22T10:00:00.000Z");
  const signedA = signR2Request({
    method: "PUT",
    cfg: fakeCfg,
    objectKey: validPath,
    body: new Uint8Array([1, 2, 3, 4]),
    contentType: "application/octet-stream",
    now: fixedNow,
  });
  const signedB = signR2Request({
    method: "PUT",
    cfg: fakeCfg,
    objectKey: validPath,
    body: new Uint8Array([1, 2, 3, 4]),
    contentType: "application/octet-stream",
    now: fixedNow,
  });
  assert.equal(signedA.url, `${fakeCfg.endpoint}/xhome-vault/${validPath}`);
  assert.equal(signedA.headers.Authorization, signedB.headers.Authorization);
  assert.ok(
    signedA.headers.Authorization.startsWith(
      "AWS4-HMAC-SHA256 Credential=AKIA_MOCK_R2_ACCESS_KEY/20261222/auto/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature="
    )
  );
  assert.equal(signedA.headers["x-amz-date"], "20261222T100000Z");

  // 0b. Upload & download round-trip with binary bytes
  const sampleBytes = new Uint8Array([80, 75, 3, 4, 99, 100]);
  let capturedMethod = "";
  let capturedAuth = "";
  const upRes = await uploadChunkToR2({
    path: validPath,
    contentBytes: sampleBytes,
    cfgOverride: fakeCfg,
    fetchImpl: async (_input, init) => {
      capturedMethod = init?.method || "";
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization || "");
      return new Response(null, {
        status: 200,
        headers: { ETag: `"${validEtag}"` },
      });
    },
  });
  assert.equal(capturedMethod, "PUT");
  assert.ok(capturedAuth.startsWith("AWS4-HMAC-SHA256 "));
  assert.equal(upRes.path, validPath);
  assert.equal(upRes.etag, validEtag);

  const downBytes = await downloadChunkFromR2(
    validPath,
    { userId: USER_A, fileId: FILE_1 },
    {
      cfgOverride: fakeCfg,
      fetchImpl: async () => new Response(Buffer.from(sampleBytes), { status: 200 }),
    }
  );
  assert.deepEqual(Array.from(downBytes), Array.from(sampleBytes));

  // Case A: DELETE 404 + bucket HEAD accessible (200) -> genuinely already deleted
  const mockGenuineNotFound: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.method === "HEAD" && url === `${fakeCfg.endpoint}/xhome-vault`) {
      return new Response(null, { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };
  const resA = await deleteChunkFromR2(
    { path: validPath },
    { userId: USER_A, fileId: FILE_1 },
    { fetchImpl: mockGenuineNotFound, cfgOverride: fakeCfg }
  );
  assert.equal(resA.ok, true);
  assert.equal(resA.notFound, true);

  // Case B: DELETE 404 + invalid R2 credentials (bucket check returns 403) -> MUST fail!
  const mockExpiredCreds: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.method === "HEAD" && url === `${fakeCfg.endpoint}/xhome-vault`) {
      return new Response("Forbidden", { status: 403 });
    }
    return new Response("Not Found", { status: 404 });
  };
  const resB = await deleteChunkFromR2(
    { path: validPath },
    { userId: USER_A, fileId: FILE_1 },
    { fetchImpl: mockExpiredCreds, cfgOverride: fakeCfg }
  );
  assert.equal(resB.ok, false);

  // Case C: DELETE 404 + nonexistent bucket (bucket check returns 404) -> MUST fail!
  const mockInaccessibleBucket: typeof fetch = async () =>
    new Response("Not Found", { status: 404 });
  const resC = await deleteChunkFromR2(
    { path: validPath },
    { userId: USER_A, fileId: FILE_1 },
    { fetchImpl: mockInaccessibleBucket, cfgOverride: fakeCfg }
  );
  assert.equal(resC.ok, false);

  // Case D: inspectR2Object returns exists / not_found / error accurately
  const mockExists: typeof fetch = async () =>
    new Response(null, { status: 200, headers: { ETag: `"${validEtag}"` } });
  const inspExists = await inspectR2Object(validPath, mockExists, fakeCfg);
  assert.deepEqual(inspExists, { status: "exists", etag: validEtag });

  const inspMissing = await inspectR2Object(
    validPath,
    mockGenuineNotFound,
    fakeCfg
  );
  assert.deepEqual(inspMissing, { status: "not_found" });

  const inspErr = await inspectR2Object(validPath, mockExpiredCreds, fakeCfg);
  assert.equal(inspErr.status, "error");

  console.log(
    "[PASS] 9. Cloudflare R2 SigV4 signing, binary PUT/GET & DELETE 404 vs bucket/auth failure disambiguation"
  );
}

async function testSafeRedirectValidation() {
  const origin = "https://xhome.example.com";

  // Valid in-app paths
  assert.equal(sanitizeSafeRedirectPath("/", origin), "/");
  assert.equal(sanitizeSafeRedirectPath("/notes", origin), "/notes");
  assert.equal(
    sanitizeSafeRedirectPath("/bookmarks?cat=work#top", origin),
    "/bookmarks?cat=work#top"
  );
  assert.equal(sanitizeSafeRedirectPath("/files", origin), "/files");
  assert.equal(sanitizeSafeRedirectPath("/settings", origin), "/settings");
  assert.equal(sanitizeSafeRedirectPath("/admin", origin), "/admin");

  // External, protocol-relative, backslash, encoded backslash, control char, disallowed routes
  const badTargets = [
    "//evil.com",
    "/\\evil.com",
    "/%5cevil.com",
    "/%5Cevil.com",
    "https://evil.com/notes",
    "javascript:alert(1)",
    "/notes\r\nX-Injected: 1",
    "/notes/%00bad",
    "/login",
    "/api/admin",
    "/unknown-route",
  ];
  for (const t of badTargets) {
    assert.equal(
      sanitizeSafeRedirectPath(t, origin),
      "/",
      `Expected bad redirect "${t}" to sanitize to "/"`
    );
  }

  console.log("[PASS] 10. Post-login redirect URL strict origin & route validation");
}

async function testPreDbEnvelopeStructuralValidation() {
  const serverPk = getServerTransportPublicKeyBase64();
  const { envelope } = await encryptClientRequest(
    serverPk,
    { username: "alice", password: "secret" },
    { method: "POST", pathname: "/api/auth/login-init" }
  );

  // Legitimate envelope passes pre-DB structural check
  assert.equal(validateEnvelopeStructure(envelope), true);

  // Arbitrary valid JSON payloads MUST fail before touching rate_limits DB table
  assert.equal(validateEnvelopeStructure({}), false);
  assert.equal(validateEnvelopeStructure({ hello: "world" }), false);
  assert.equal(validateEnvelopeStructure(null), false);
  assert.equal(validateEnvelopeStructure({ ...envelope, v: 2 }), false);
  assert.equal(
    validateEnvelopeStructure({ ...envelope, ts: Date.now() - 300_000 }),
    false
  );
  // Invalid public key prefix (must be 65-byte uncompressed P-256 starting with 0x04)
  const badPk = new Uint8Array(65);
  badPk[0] = 0x02;
  assert.equal(
    validateEnvelopeStructure({ ...envelope, cpk: bytesToBase64(badPk) }),
    false
  );
  // Wrong nonce length
  assert.equal(
    validateEnvelopeStructure({
      ...envelope,
      nonce: bytesToBase64(randomBytes(12)),
    }),
    false
  );

  console.log(
    "[PASS] 11. Pre-DB encrypted envelope structural guard (zero DB writes on junk JSON)"
  );
}

async function testPushDeerStrictResponseValidation() {
  const secretKey = "PDU_SUPER_SECRET_KEY_12345";
  const cfg = { type: "pushdeer" as const, pushKey: secretKey };

  // 1. Valid 200 JSON with code === 0 -> ok
  const okRes = await sendPushViaConfig(
    cfg,
    { title: "test", markdownBody: "body" },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 0, content: { result: ["ok"] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }
  );
  assert.equal(okRes.ok, true);

  // 2. HTTP 200 with non-JSON HTML (e.g. proxy splash/error page) -> MUST FAIL
  const htmlRes = await sendPushViaConfig(
    cfg,
    { title: "test" },
    {
      fetchImpl: async () =>
        new Response("<html><body>Gateway OK</body></html>", { status: 200 }),
    }
  );
  assert.equal(htmlRes.ok, false);
  assert.ok(!htmlRes.error?.includes(secretKey));

  // 3. HTTP 200 with non-zero business code -> MUST FAIL
  const badCodeRes = await sendPushViaConfig(
    cfg,
    { title: "test" },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 80403, error: "invalid pushkey" }), {
          status: 200,
        }),
    }
  );
  assert.equal(badCodeRes.ok, false);

  // 4. HTTP 200 with JSON missing `code` -> MUST FAIL
  const missingCodeRes = await sendPushViaConfig(
    cfg,
    { title: "test" },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
    }
  );
  assert.equal(missingCodeRes.ok, false);

  // 5. TimeoutError -> MUST FAIL cleanly without leaking key
  const timeoutRes = await sendPushViaConfig(
    cfg,
    { title: "test" },
    {
      fetchImpl: async () => {
        const err = new Error("timed out");
        err.name = "TimeoutError";
        throw err;
      },
    }
  );
  assert.equal(timeoutRes.ok, false);
  assert.ok(timeoutRes.error?.includes("超时"));
  assert.ok(!timeoutRes.error?.includes(secretKey));

  console.log(
    "[PASS] 12. PushDeer strict HTTP 2xx + JSON code===0 validation & timeout handling"
  );
}

async function testBookmarkUrlValidationAndNormalization() {
  const validCases: Array<[string, string]> = [
    ["https://example.com", "https://example.com/"],
    ["example.com/dashboard?a=1", "https://example.com/dashboard?a=1"],
    ["http://localhost:3000/login", "http://localhost:3000/login"],
    ["192.168.1.1:8080/admin", "https://192.168.1.1:8080/admin"],
    ["http://intranet.internal/panel", "http://intranet.internal/panel"],
  ];
  for (const [input, expected] of validCases) {
    const res = validateAndNormalizeBookmarkUrl(input);
    assert.equal(res.ok, true, `Expected valid URL for "${input}"`);
    if (res.ok) assert.equal(res.url, expected);
    assert.equal(toSafeBookmarkHref(input), expected);
  }

  const invalidCases = [
    "",
    "   ",
    "not-a-url",
    "justsomeword",
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://files.example.com/a.zip",
    "https://bad host.example.com",
    "https://999.999.999.999",
  ];
  for (const bad of invalidCases) {
    const res = validateAndNormalizeBookmarkUrl(bad);
    assert.equal(res.ok, false, `Expected invalid URL rejection for "${bad}"`);
    assert.equal(toSafeBookmarkHref(bad), null);
  }

  console.log(
    "[PASS] 13. Bookmark URL strict http/https parsing, normalization & unsafe-scheme blocking"
  );
}

async function testSaltedDekProofAntiReplay() {
  const rawDek = generateRawDEK();
  const salt1 = generateVersionedVaultSalt();
  const salt2 = generateVersionedVaultSalt();
  const clientProof1 = await computeDekProof(rawDek, salt1);
  const clientProof2 = await computeDekProof(rawDek, salt2);

  // Rotating vaultSalt rotates the unlock proof even for the same DEK!
  assert.notEqual(clientProof1, clientProof2);

  const storedV2s = hashDekProofForStorage(clientProof1);
  assert.ok(storedV2s.startsWith(DEK_PROOF_STORAGE_PREFIX));
  assert.notEqual(storedV2s, clientProof1);
  assert.equal(isCurrentStoredDekProofFormat(storedV2s), true);

  // Authentic salt-bound client proof matches current v2s: format
  assert.equal(verifyStoredDekProof(clientProof1, storedV2s), true);

  // STRICT v2s-only: historical `v2:` stored proof MUST BE REJECTED!
  const legacySaltHex = "0123456789abcdef0123456789abcdef";
  const legacyV2Stored = `v2:${legacySaltHex}:${sha256Hex(`xhome-dek-proof-store-v2:${legacySaltHex}:${clientProof1}`)}`;
  assert.equal(isCurrentStoredDekProofFormat(legacyV2Stored), false);
  assert.equal(verifyStoredDekProof(clientProof1, legacyV2Stored), false);

  // Replaying the raw DB column value from a backup MUST FAIL!
  assert.equal(verifyStoredDekProof(storedV2s, storedV2s), false);

  // Legacy unhashed v1, null, empty, and malformed v2s rows MUST BE REJECTED!
  assert.equal(isCurrentStoredDekProofFormat(clientProof1), false);
  assert.equal(isCurrentStoredDekProofFormat(null), false);
  assert.equal(isCurrentStoredDekProofFormat(""), false);
  assert.equal(isCurrentStoredDekProofFormat("v2s:short:bad"), false);
  assert.equal(verifyStoredDekProof(clientProof1, clientProof1), false);
  assert.equal(verifyStoredDekProof(clientProof1, null), false);
  assert.equal(verifyStoredDekProof(clientProof1, ""), false);
  assert.equal(verifyStoredDekProof(clientProof1, "v2s:short:bad"), false);

  // After Vault Key rotation overwrites stored hash with proof2, old leaked proof1 MUST FAIL!
  const rotatedStored = hashDekProofForStorage(clientProof2);
  assert.ok(rotatedStored.startsWith("v2s:"));
  assert.equal(verifyStoredDekProof(clientProof1, rotatedStored), false);
  assert.equal(verifyStoredDekProof(clientProof2, rotatedStored), true);

  console.log(
    "[PASS] 14. Strict v2s-only salted DEK proof rejects legacy v1/v2, prevents replay & rotates on key change"
  );
}

async function testVersionedKdfStrictFormatOnly() {
  const v2Salt = generateVersionedVaultSalt();
  assert.ok(v2Salt.startsWith(`pbkdf2-sha256$${PBKDF2_V2_ITERATIONS}$`));
  const parsedV2 = parseVaultSalt(v2Salt);
  assert.equal(parsedV2.version, 2);
  assert.equal(parsedV2.iterations, 600_000);
  assert.equal(parsedV2.saltBytes.byteLength, 16);

  // Legacy bare Base64 salt MUST BE REJECTED!
  const legacyRawSalt = bytesToBase64(randomBytes(16));
  assert.throws(() => parseVaultSalt(legacyRawSalt));

  // Unknown KDF prefix, weak/out-of-range iterations, short salt, and invalid Base64 MUST BE REJECTED!
  assert.throws(() => parseVaultSalt(`pbkdf2-sha1$600000$${legacyRawSalt}`));
  assert.throws(() => parseVaultSalt(`pbkdf2-sha256$1000$${legacyRawSalt}`));
  assert.throws(() => parseVaultSalt(`pbkdf2-sha256$99999999$${legacyRawSalt}`));
  assert.throws(() => parseVaultSalt(`pbkdf2-sha256$600000$${bytesToBase64(randomBytes(8))}`));
  assert.throws(() => parseVaultSalt("pbkdf2-sha256$600000$***not-base64***"));
  assert.throws(() => parseVaultSalt(""));

  // Server-shared `isValidStrictVaultSalt` MUST match `parseVaultSalt` & reject non-multiple-of-4 base64 / <600k / <16B
  assert.equal(isValidStrictVaultSalt(v2Salt), true);
  assert.equal(isValidStrictVaultSalt(legacyRawSalt), false);
  assert.equal(isValidStrictVaultSalt(`pbkdf2-sha256$310000$${legacyRawSalt}`), false);
  assert.equal(isValidStrictVaultSalt(`pbkdf2-sha256$600000$${bytesToBase64(randomBytes(12))}`), false);
  assert.equal(isValidStrictVaultSalt("pbkdf2-sha256$600000$AAAAAAAAAAAAAAAAAAAAAAA=="), false); // 25 chars (not % 4)
  assert.equal(isValidStrictVaultSalt("pbkdf2-sha256$600000$AAAAAAAAAAAAAAAAAAAAAA"), false); // missing == padding

  // Current KDF round-trip wrap/unwrap succeeds
  const rawDek = generateRawDEK();
  const kekV2 = await deriveKEK("StrongVaultKey!2026", v2Salt);
  const wrappedV2 = await wrapBytesWithKEK(rawDek, kekV2);
  const unwrappedV2 = await unwrapBytesWithKEK(wrappedV2, kekV2);
  assert.deepEqual(unwrappedV2, rawDek);

  console.log(
    "[PASS] 15. Strict versioned KDF (OWASP 600k PBKDF2-SHA256) rejects legacy bare salt & bad params"
  );
}

async function testVersionedRecordAadAntiSwap() {
  const rawDek = generateRawDEK();
  const dek = await importDEK(rawDek);

  const noteData = { title: "机密便签", content: "secret", tags: ["work"] };
  const aadCtx = {
    recordType: "note" as const,
    userId: USER_A,
    recordId: FILE_1,
  };

  const encV2 = await encryptPayload(dek, noteData, aadCtx);
  assert.ok(encV2.iv.startsWith("v2:"));

  // Exact matching AAD succeeds (case-insensitive UUID canonicalization)
  const decOk = await decryptPayload<typeof noteData>(dek, encV2.ciphertext, encV2.iv, {
    recordType: "note",
    userId: USER_A.toUpperCase(),
    recordId: FILE_1.toUpperCase(),
  });
  assert.deepEqual(decOk, noteData);

  // Swapping ciphertext+IV to a different recordId MUST FAIL
  await assert.rejects(() =>
    decryptPayload(dek, encV2.ciphertext, encV2.iv, {
      recordType: "note",
      userId: USER_A,
      recordId: FILE_2,
    })
  );

  // Swapping ciphertext+IV to a different recordType MUST FAIL
  await assert.rejects(() =>
    decryptPayload(dek, encV2.ciphertext, encV2.iv, {
      recordType: "bookmark",
      userId: USER_A,
      recordId: FILE_1,
    })
  );

  // Swapping ciphertext+IV to a different userId MUST FAIL
  await assert.rejects(() =>
    decryptPayload(dek, encV2.ciphertext, encV2.iv, {
      recordType: "note",
      userId: USER_B,
      recordId: FILE_1,
    })
  );

  // Strict v2-only: legacy non-v2 IV/ciphertext MUST BE REJECTED (eliminates v1 bypass!)
  const fakeLegacyIv = bytesToBase64(randomBytes(12));
  await assert.rejects(
    () => decryptPayload(dek, encV2.ciphertext, fakeLegacyIv, aadCtx),
    /v2 AAD required/i
  );

  console.log(
    "[PASS] 16. Strict v2-only AES-256-GCM record AAD blocks swap & legacy downgrade bypass"
  );
}

async function testAutoGeneratedArchivePasswordAndOpaqueZipFilename() {
  const generated = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const pwd = generateArchivePassword();
    assert.equal(pwd.length, ARCHIVE_PASSWORD_LENGTH);
    assert.match(pwd, /^[A-Za-z0-9]{12}$/);
    generated.add(pwd);
  }
  assert.equal(generated.size, 30);

  const secretFilename = "TOP_SECRET_SALARY_2026.pdf";
  const secretContent = "Confidential payroll bytes 2026";
  const syntheticFile = new File([secretContent], secretFilename, {
    type: "application/pdf",
  });

  // Weak password (< 12 chars) MUST be rejected
  await assert.rejects(() =>
    compressAndEncryptFile(syntheticFile, "weak1234")
  );

  const strongPwd = generateArchivePassword(12);
  const zipBlob = await compressAndEncryptFile(syntheticFile, strongPwd);
  const zipBytes = Buffer.from(await zipBlob.arrayBuffer());

  // Original filename MUST NOT appear in plaintext ZIP headers!
  assert.equal(
    zipBytes.includes(Buffer.from("TOP_SECRET_SALARY_2026", "utf8")),
    false,
    "ZIP central directory MUST NOT expose original filename"
  );
  assert.equal(
    zipBytes.includes(Buffer.from(OPAQUE_ZIP_ENTRY_NAME, "utf8")),
    true
  );

  // Wrong password MUST fail extraction
  await assert.rejects(() => decryptAndExtractFile(zipBlob, "WrongPass123"));

  // Correct 12-char password extracts exact plaintext bytes
  const extracted = await decryptAndExtractFile(zipBlob, strongPwd);
  assert.equal(extracted.filename, OPAQUE_ZIP_ENTRY_NAME);
  assert.equal(await extracted.blob.text(), secretContent);

  console.log(
    "[PASS] 17. Auto-generated 12-char alphanumeric ZIP password & opaque payload.dat entry name"
  );
}

async function testVersionedServerDataKeyRotation() {
  const masterKey = "m".repeat(64);
  const dataKeyV1 = "d".repeat(64);
  const dataKeyV2 = "e".repeat(64);
  const secretPushKey = "PDU_TEST_KEY_ROTATION_987654321";

  // 1. Single-key SERVER_MASTER_KEY mode (when SERVER_DATA_KEY is unset) -> v2:master:...
  const envMasterOnly = { nodeEnv: "production", serverMasterKey: masterKey };
  const ctMaster = encryptWithServerKey(secretPushKey, envMasterOnly);
  assert.ok(ctMaster.startsWith("v2:master:"));
  assert.equal(decryptWithServerKey(ctMaster, envMasterOnly), secretPushKey);

  // 2. Independent SERVER_DATA_KEY mode MUST NOT fall back to SERVER_MASTER_KEY!
  const envDataV1 = {
    nodeEnv: "production",
    serverMasterKey: masterKey,
    serverDataKey: dataKeyV1,
    serverDataKeyId: "data-v1",
  };
  assert.throws(() => decryptWithServerKey(ctMaster, envDataV1));

  // 3. Encrypt under data-v1 & rotate data-v1 -> data-v2 (same-format v2:<kid> rotation)
  const ctDataV1 = encryptWithServerKey(secretPushKey, envDataV1);
  assert.ok(ctDataV1.startsWith("v2:data-v1:"));
  assert.equal(needsServerKeyReencryption(ctDataV1, envDataV1), false);
  assert.equal(decryptWithServerKey(ctDataV1, envDataV1), secretPushKey);

  const envRotateV2 = {
    nodeEnv: "production",
    serverDataKey: dataKeyV2,
    serverDataKeyId: "data-v2",
    serverDataKeyPrevious: dataKeyV1,
    serverDataKeyPreviousId: "data-v1",
  };
  assert.equal(needsServerKeyReencryption(ctDataV1, envRotateV2), true);
  assert.equal(decryptWithServerKey(ctDataV1, envRotateV2), secretPushKey);
  const ctDataV2 = reencryptWithActiveServerKey(ctDataV1, envRotateV2);
  assert.ok(ctDataV2.startsWith("v2:data-v2:"));
  assert.equal(needsServerKeyReencryption(ctDataV2, envRotateV2), false);

  // 4. Reject legacy unversioned `iv.tag.data`, unknown versions, malformed payloads, and tampered kid AAD!
  const legacyUnversioned = ctDataV2.slice("v2:data-v2:".length);
  assert.throws(() => decryptWithServerKey(legacyUnversioned, envRotateV2));
  assert.throws(() => decryptWithServerKey(`v1:data-v2:${legacyUnversioned}`, envRotateV2));
  assert.throws(() => decryptWithServerKey(`v3:data-v2:${legacyUnversioned}`, envRotateV2));
  assert.throws(() => decryptWithServerKey("v2:data-v2:not.valid", envRotateV2));
  assert.throws(() => decryptWithServerKey("v2:bad kid:aa.bb.cc", envRotateV2));
  assert.throws(() => decryptWithServerKey("", envRotateV2));

  const tamperedKid = ctDataV2.replace("v2:data-v2:", "v2:data-v1:");
  assert.throws(() => decryptWithServerKey(tamperedKid, envRotateV2));

  console.log(
    "[PASS] 18. Strict v2:<kid> server data keyring supports same-format rotation & rejects legacy/tampered payloads"
  );
}

async function testStrictKeyRotationEngineAndRollingDeployOtp() {
  const keyV1 = "1".repeat(64);
  const keyV2 = "2".repeat(64);
  const otpSecretV1 = "a".repeat(64);
  const otpSecretV2 = "b".repeat(64);
  const pushKeyA = "PDU_USER_A_SECRET_KEY";
  const pushKeyB = "PDU_USER_B_SECRET_KEY";

  // 1. Config validation MUST reject missing/default kid, reserved "master", duplicate kid, identical key
  assert.throws(
    () =>
      validateServerDataKeyRotationConfig({
        serverDataKey: keyV2,
        serverDataKeyId: "",
      }),
    /SERVER_DATA_KEY_ID/
  );
  assert.throws(
    () =>
      validateServerDataKeyRotationConfig({
        serverDataKey: keyV2,
        serverDataKeyId: "master",
      }),
    /保留名称 master/
  );
  assert.throws(
    () =>
      validateServerDataKeyRotationConfig({
        serverDataKey: keyV2,
        serverDataKeyId: "data-v1",
        serverDataKeyPrevious: keyV1,
        serverDataKeyPreviousId: "data-v1",
      }),
    /不得相同/
  );
  assert.throws(
    () =>
      validateServerDataKeyRotationConfig({
        serverDataKey: keyV1,
        serverDataKeyId: "data-v2",
        serverDataKeyPrevious: keyV1,
        serverDataKeyPreviousId: "data-v1",
      }),
    /密钥内容不得相同/
  );

  // 2. Same-kid old ciphertext MUST NOT be skipped by prefix check!
  const ctOldSameKid = encryptWithServerKey(pushKeyA, {
    nodeEnv: "production",
    serverDataKey: keyV1,
    serverDataKeyId: "data-v1",
  });
  assert.equal(
    canDecryptWithPrimaryKeyOnly(ctOldSameKid, {
      nodeEnv: "production",
      serverDataKey: keyV2,
      serverDataKeyId: "data-v1",
    }),
    false,
    "Old ciphertext with reused kid MUST fail primary-only decryption check!"
  );

  // Corrupted ciphertext MUST fail primary-only check
  const ctCorrupted = `${ctOldSameKid.slice(0, -4)}AAAA`;
  assert.equal(
    canDecryptWithPrimaryKeyOnly(ctCorrupted, {
      nodeEnv: "production",
      serverDataKey: keyV1,
      serverDataKeyId: "data-v1",
    }),
    false
  );

  // 3. 3-step zero-downtime rolling deploy: old instance configured with NEXT decrypts new instance's ciphertexts
  const envOldWithNext = {
    nodeEnv: "production",
    serverDataKey: keyV1,
    serverDataKeyId: "data-v1",
    serverDataKeyNext: keyV2,
    serverDataKeyNextId: "data-v2",
  };
  const envNewWithPrev = {
    nodeEnv: "production",
    serverDataKey: keyV2,
    serverDataKeyId: "data-v2",
    serverDataKeyPrevious: keyV1,
    serverDataKeyPreviousId: "data-v1",
  };
  const ctWrittenByNewInstance = encryptWithServerKey(pushKeyA, envNewWithPrev);
  assert.equal(
    decryptWithServerKey(ctWrittenByNewInstance, envOldWithNext),
    pushKeyA
  );

  // 4. Rotation engine handles concurrent CAS conflict via retry AND passes full-table primary-only verification
  const rows = [
    {
      id: USER_A,
      username: "alice",
      pushdeerKeyEnc: encryptWithServerKey(pushKeyA, {
        nodeEnv: "production",
        serverDataKey: keyV1,
        serverDataKeyId: "data-v1",
      }),
    },
    {
      id: USER_B,
      username: "bob",
      pushdeerKeyEnc: encryptWithServerKey(pushKeyB, {
        nodeEnv: "production",
        serverDataKey: keyV1,
        serverDataKeyId: "data-v1",
      }),
    },
  ];

  let simulatedConflictDone = false;
  let skippedEvents = 0;
  const rotRes = await runServerKeyRotationEngine(
    {
      fetchAllRows: async () => rows.map((r) => ({ ...r })),
      compareAndSwap: async (id, expected, next) => {
        const target = rows.find((r) => r.id === id);
        if (!target) return false;
        // Simulate a concurrent user PushDeer update on bob during pass 1 (still encrypted with old keyV1)
        if (id === USER_B && !simulatedConflictDone) {
          simulatedConflictDone = true;
          target.pushdeerKeyEnc = encryptWithServerKey("PDU_USER_B_UPDATED", {
            nodeEnv: "production",
            serverDataKey: keyV1,
            serverDataKeyId: "data-v1",
          });
          return false;
        }
        if (target.pushdeerKeyEnc !== expected) return false;
        target.pushdeerKeyEnc = next;
        return true;
      },
      onConcurrentSkip: () => {
        skippedEvents++;
      },
    },
    { env: envNewWithPrev, maxPasses: 3 }
  );

  assert.equal(skippedEvents, 1);
  assert.equal(rotRes.passesUsed, 2);
  assert.equal(rotRes.rotatedCount, 2);
  assert.equal(rotRes.totalRows, 2);
  // Verify BOTH rows decrypt with ONLY keyV2 (no keyV1 at all!)
  const envV2Only = {
    nodeEnv: "production",
    serverDataKey: keyV2,
    serverDataKeyId: "data-v2",
  };
  assert.equal(decryptWithServerKey(rows[0].pushdeerKeyEnc, envV2Only), pushKeyA);
  assert.equal(
    decryptWithServerKey(rows[1].pushdeerKeyEnc, envV2Only),
    "PDU_USER_B_UPDATED"
  );

  // 5. Persistent concurrent conflict or corrupted row MUST abort with DO NOT remove previous key error
  const stuckRows = [
    {
      id: USER_A,
      username: "stuck-user",
      pushdeerKeyEnc: encryptWithServerKey(pushKeyA, {
        nodeEnv: "production",
        serverDataKey: keyV1,
        serverDataKeyId: "data-v1",
      }),
    },
  ];
  await assert.rejects(
    () =>
      runServerKeyRotationEngine(
        {
          fetchAllRows: async () => stuckRows.map((r) => ({ ...r })),
          compareAndSwap: async () => false,
        },
        { env: envNewWithPrev, maxPasses: 2 }
      ),
    /DO NOT remove SERVER_DATA_KEY_PREVIOUS/
  );

  // 6. Rolling deploy OTP continuity across SERVER_DATA_KEY and SERVER_OTP_SECRET rotation
  const challengeId = FILE_1;
  const otpCode = "482910";
  const hashIssuedByOldDataKey = hashOtpCode(otpCode, challengeId, {
    nodeEnv: "production",
    serverDataKey: keyV1,
  });
  const candidatesOnNewDataKey = getCandidateOtpHashes(
    otpCode,
    challengeId,
    envNewWithPrev
  );
  assert.equal(candidatesOnNewDataKey.includes(hashIssuedByOldDataKey), true);
  assert.equal(
    getCandidateOtpHashes("000000", challengeId, envNewWithPrev).includes(
      hashIssuedByOldDataKey
    ),
    false
  );

  const hashIssuedByOldOtpSecret = hashOtpCode(otpCode, challengeId, {
    nodeEnv: "production",
    serverOtpSecret: otpSecretV1,
  });
  const candidatesOnNewOtpSecret = getCandidateOtpHashes(otpCode, challengeId, {
    nodeEnv: "production",
    serverMasterKey: "m".repeat(64),
    serverDataKey: keyV1,
    serverOtpSecret: otpSecretV2,
    serverOtpSecretPrevious: otpSecretV1,
  });
  assert.equal(candidatesOnNewOtpSecret.includes(hashIssuedByOldOtpSecret), true);
  // Dedicated SERVER_OTP_SECRET domain MUST NOT fall back to SERVER_DATA_KEY or SERVER_MASTER_KEY
  assert.equal(candidatesOnNewOtpSecret.includes(hashIssuedByOldDataKey), false);

  console.log(
    "[PASS] 19. Strict key rotation validation, concurrent retry, primary-only verify & rolling OTP"
  );
}

async function testVaultKeyRotationSelfCheck() {
  const userRawDek = generateRawDEK();

  // Client pre-submit self-check (`verifyRotatedVaultMaterial`) under strict zero-knowledge
  const newVaultKey = "NewStrongVaultKey!2026";
  const newVaultSalt = generateVersionedVaultSalt();
  const newKek = await deriveKEK(newVaultKey, newVaultSalt);
  const newDekWrappedUser = await wrapBytesWithKEK(userRawDek, newKek);
  const newDekProof = await computeDekProof(userRawDek, newVaultSalt);

  // Valid rotation passes
  await verifyRotatedVaultMaterial({
    newVaultKey,
    newVaultSalt,
    expectedRawDek: userRawDek,
    newDekWrappedUser,
    newDekProof,
  });

  // Wrong/mismatched newDekProof MUST fail BEFORE server submission
  const staleSalt = generateVersionedVaultSalt();
  const staleProof = await computeDekProof(userRawDek, staleSalt);
  await assert.rejects(
    () =>
      verifyRotatedVaultMaterial({
        newVaultKey,
        newVaultSalt,
        expectedRawDek: userRawDek,
        newDekWrappedUser,
        newDekProof: staleProof,
      }),
    /proof/i
  );

  // Wrapping a different DEK than expectedRawDek MUST fail
  const wrongDek = generateRawDEK();
  const wrongDekWrapped = await wrapBytesWithKEK(wrongDek, newKek);
  await assert.rejects(
    () =>
      verifyRotatedVaultMaterial({
        newVaultKey,
        newVaultSalt,
        expectedRawDek: userRawDek,
        newDekWrappedUser: wrongDekWrapped,
        newDekProof,
      }),
    /原始 DEK 不一致/
  );

  // Corrupted wrapped ciphertext MUST fail
  await assert.rejects(
    () =>
      verifyRotatedVaultMaterial({
        newVaultKey,
        newVaultSalt,
        expectedRawDek: userRawDek,
        newDekWrappedUser: `${newDekWrappedUser.slice(0, -4)}XXXX`,
        newDekProof,
      }),
    /无法使用新密钥解包 DEK/
  );

  console.log(
    "[PASS] 20. Pre-submit Vault Key rotation self-check rejects mismatched proof & broken wrapping"
  );
}

async function testHardeningMimeSanitizationRedirectsAndBotId() {
  // 1. Active/scriptable attachment MIME types MUST downgrade to application/octet-stream
  for (const dangerous of [
    "image/svg+xml",
    "image/svg+xml; charset=utf-8",
    "text/html",
    "application/xhtml+xml",
    "text/javascript",
    "application/javascript",
    "text/xml",
    "application/xml",
    "",
  ]) {
    assert.equal(sanitizeDownloadMimeType(dangerous), "application/octet-stream");
  }
  assert.equal(sanitizeDownloadMimeType("image/png"), "image/png");
  assert.equal(sanitizeDownloadMimeType("application/pdf"), "application/pdf");

  // 2. Inline image preview MUST reject SVG by both MIME type and file extension
  assert.equal(isSafeInlinePreviewImage("image/svg+xml", "vector.svg"), false);
  assert.equal(isSafeInlinePreviewImage("application/octet-stream", "icon.SVG"), false);
  assert.equal(isSafeInlinePreviewImage("image/png", "icon.svg"), false);
  assert.equal(isSafeInlinePreviewImage("image/png", "shot.png"), true);
  assert.equal(isSafeInlinePreviewImage("", "photo.webp"), true);

  // 3. Post-login redirect whitelist covers /totp and /reminders while blocking external/bypass paths
  const origin = "https://x.vercelpro.com";
  assert.equal(sanitizeSafeRedirectPath("/totp", origin), "/totp");
  assert.equal(sanitizeSafeRedirectPath("/reminders?new=1", origin), "/reminders?new=1");
  assert.equal(sanitizeSafeRedirectPath("//evil.com/totp", origin), "/");
  assert.equal(sanitizeSafeRedirectPath("/\\evil.com", origin), "/");

  console.log(
    "[PASS] 21. SVG/HTML MIME downgrade, inline preview guard & /totp+/reminders safe redirect"
  );
}

async function testBotIdRoutesTrustedDeviceAndSuspiciousAlert() {
  // 1. BotID protected routes must cover public auth mutation endpoints (including test-push) and exclude cron endpoints
  const routeKeys = PROTECTED_BOTID_ROUTES.map((r) => `${r.method}:${r.path}`);
  assert.ok(routeKeys.includes("POST:/api/auth/login-init"));
  assert.ok(routeKeys.includes("POST:/api/auth/login-verify"));
  assert.ok(routeKeys.includes("POST:/api/auth/register"));
  assert.ok(routeKeys.includes("POST:/api/auth/test-push"));
  assert.ok(
    !PROTECTED_BOTID_ROUTES.some((r) => r.path.includes("/api/cron")),
    "Cron routes must never be gated by browser BotID"
  );

  // 2. Trusted-device HMAC cookie signing, verification, tamper/expiry rejection, and domain separation
  const tdToken = await signTrustedDeviceToken({ uid: USER_A, cv: 2 }, 3600);
  const tdVerified = await verifyTrustedDeviceToken(tdToken);
  assert.ok(tdVerified);
  assert.equal(tdVerified.uid, USER_A);
  assert.equal(tdVerified.cv, 2);

  // Tampered payload or signature must fail
  assert.equal(await verifyTrustedDeviceToken(`${tdToken}x`), null);
  const [tdBody, tdSig] = tdToken.split(".");
  assert.equal(
    await verifyTrustedDeviceToken(`${tdBody.slice(0, -2)}AA.${tdSig}`),
    null
  );

  // Expired trusted-device token must fail
  const expiredTd = await signTrustedDeviceToken({ uid: USER_A, cv: 2 }, -5);
  assert.equal(await verifyTrustedDeviceToken(expiredTd), null);

  // Strict domain separation: trusted-device token cannot verify as session token & vice versa
  assert.equal(await verifySessionToken(tdToken), null);
  const sessionToken = await signSessionToken(
    {
      sid: "33333333-3333-4333-8333-333333333333",
      uid: USER_A,
      username: "alan",
      role: "admin",
    },
    3600
  );
  assert.equal(await verifyTrustedDeviceToken(sessionToken), null);

  // 3. IP masking and PushDeer suspicious login / circuit breaker alerts
  assert.equal(maskClientIp("203.0.113.42"), "203.0.*.*");
  assert.equal(maskClientIp("2001:db8:85a3::8a2e:370:7334"), "2001:db8:*:*");
  assert.equal(maskClientIp("unknown"), "未知来源");

  let capturedBody = "";
  const mockFetch: typeof fetch = async (_input, init) => {
    capturedBody = String(init?.body || "");
    return new Response(JSON.stringify({ code: 0, content: { result: [] } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const alertChannels: StoredPushChannel[] = parseStoredPushChannels("PDU_TEST_KEY");
  const warnRes = await sendSuspiciousLoginAlert(
    alertChannels,
    {
      username: "alan",
      failedCount: 5,
      windowMinutes: 15,
      clientIp: "203.0.113.42",
      circuitBreakerTriggered: false,
    },
    { fetchImpl: mockFetch }
  );
  assert.equal(warnRes.ok, true);
  assert.ok(decodeURIComponent(capturedBody).includes("安全告警"));
  assert.ok(decodeURIComponent(capturedBody).includes("203.0.*.*"));

  const tripRes = await sendSuspiciousLoginAlert(
    alertChannels,
    {
      username: "alan",
      failedCount: 15,
      windowMinutes: 15,
      clientIp: "198.51.100.7",
      circuitBreakerTriggered: true,
    },
    { fetchImpl: mockFetch }
  );
  assert.equal(tripRes.ok, true);
  assert.ok(decodeURIComponent(capturedBody).includes("安全熔断"));
  assert.ok(decodeURIComponent(capturedBody).includes("受信任浏览器"));

  console.log(
    "[PASS] 22. BotID route coverage, domain-separated trusted device cookie & PushDeer brute-force alerts"
  );
}

async function testTotpRfc6238AndOtpAuthAndAad() {
  // 1. Official RFC 6238 Appendix B test vectors (timestamp = 59s -> counter = 1, 8 digits)
  // SHA-1 seed: ASCII "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
  const rfcSha1 = await generateTotpCode(
    {
      secret: "GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ",
      algorithm: "SHA1",
      digits: 8,
      period: 30,
    },
    59_000
  );
  assert.equal(rfcSha1.code, "94287082");
  assert.equal(rfcSha1.formattedCode, "9428 7082");
  assert.equal(rfcSha1.remainingSeconds, 1);

  // SHA-256 seed: ASCII "12345678901234567890123456789012" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA"
  const rfcSha256 = await generateTotpCode(
    {
      secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA",
      algorithm: "SHA256",
      digits: 8,
      period: 30,
    },
    59_000
  );
  assert.equal(rfcSha256.code, "46119246");

  // SHA-512 seed: 64-byte ASCII "1234567890..." -> Base32
  const rfcSha512 = await generateTotpCode(
    {
      secret:
        "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA",
      algorithm: "SHA512",
      digits: 8,
      period: 30,
    },
    59_000
  );
  assert.equal(rfcSha512.code, "90693936");

  // Standard 6-digit formatting check
  const sixDigit = await generateTotpCode(
    { secret: "JBSWY3DPEHPK3PXP", algorithm: "SHA1", digits: 6, period: 30 },
    59_000
  );
  assert.equal(sixDigit.code.length, 6);
  assert.equal(sixDigit.formattedCode, `${sixDigit.code.slice(0, 3)} ${sixDigit.code.slice(3)}`);

  // 2. Base32 normalization & rejection of invalid inputs
  assert.equal(normalizeBase32Secret(" jbsw-y3dp ehpk 3pxp== "), "JBSWY3DPEHPK3PXP");
  assert.throws(() => normalizeBase32Secret("1234"), /过短/);
  assert.throws(() => normalizeBase32Secret("INVALID0189SECRET"), /非法字符/);

  // 3. otpauth:// URI parsing & roundtrip
  const parsed = parseOtpAuthUri(
    "otpauth://totp/GitHub:alan%40example.com?secret=jbswy3dpehpk3pxp&issuer=GitHub&algorithm=SHA256&digits=6&period=30"
  );
  assert.equal(parsed.issuer, "GitHub");
  assert.equal(parsed.account, "alan@example.com");
  assert.equal(parsed.secret, "JBSWY3DPEHPK3PXP");
  assert.equal(parsed.algorithm, "SHA256");
  assert.equal(parsed.digits, 6);
  assert.equal(parsed.period, 30);

  const rebuilt = buildOtpAuthUri(parsed);
  const reparsed = parseOtpAuthUri(rebuilt);
  assert.deepEqual(reparsed, parsed);

  assert.throws(
    () => parseOtpAuthUri("otpauth://hotp/Test?secret=JBSWY3DPEHPK3PXP"),
    /HOTP/
  );
  assert.throws(
    () => parseOtpAuthUri("https://example.com/?secret=JBSWY3DPEHPK3PXP"),
    /otpauth/
  );

  // 4. v2 AAD record binding for `totp` rejects cross-type replay to `bookmark`
  const dek = await importDEK(generateRawDEK());
  const totpId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const enc = await encryptPayload(
    dek,
    { issuer: "Steam", secret: "JBSWY3DPEHPK3PXP" },
    { recordType: "totp", userId: USER_A, recordId: totpId }
  );
  const dec = await decryptPayload<{ issuer: string; secret: string }>(
    dek,
    enc.ciphertext,
    enc.iv,
    { recordType: "totp", userId: USER_A, recordId: totpId }
  );
  assert.equal(dec.secret, "JBSWY3DPEHPK3PXP");
  await assert.rejects(() =>
    decryptPayload(dek, enc.ciphertext, enc.iv, {
      recordType: "bookmark",
      userId: USER_A,
      recordId: totpId,
    })
  );

  console.log(
    "[PASS] 23. TOTP RFC 6238 SHA1/SHA256/SHA512 vectors, Base32/otpauth parsing & v2 AAD binding"
  );
}

async function testReminderSchedulingLunarRepeatAdvanceAndAad() {
  const tzUtc8 = -480;

  // 1. Non-repeating returns null on complete
  const base = wallClockToUtcDate(2026, 1, 31, 9, 30, tzUtc8);
  assert.equal(
    computeNextOccurrence(base, {
      repeatType: "none",
      hour: 9,
      minute: 30,
      timezoneOffsetMinutes: tzUtc8,
      advanceEnabled: false,
    }),
    null
  );

  // 2. Daily, Weekly, Custom Days
  const nextDaily = computeNextOccurrence(base, {
    repeatType: "daily",
    hour: 9,
    minute: 30,
    timezoneOffsetMinutes: tzUtc8,
    advanceEnabled: false,
  });
  assert.equal(
    nextDaily?.toISOString(),
    wallClockToUtcDate(2026, 2, 1, 9, 30, tzUtc8).toISOString()
  );

  const nextWeekly = computeNextOccurrence(base, {
    repeatType: "weekly",
    hour: 9,
    minute: 30,
    timezoneOffsetMinutes: tzUtc8,
    advanceEnabled: false,
  });
  assert.equal(
    nextWeekly?.toISOString(),
    wallClockToUtcDate(2026, 2, 7, 9, 30, tzUtc8).toISOString()
  );

  const nextCustom = computeNextOccurrence(base, {
    repeatType: "custom_days",
    customRepeatDays: 5,
    hour: 9,
    minute: 30,
    timezoneOffsetMinutes: tzUtc8,
    advanceEnabled: false,
  });
  assert.equal(
    nextCustom?.toISOString(),
    wallClockToUtcDate(2026, 2, 5, 9, 30, tzUtc8).toISOString()
  );

  // 3. Monthly clamping (Jan 31 -> Feb 28 -> Mar 31 using anchorDay=31)
  const monthlyCfg = {
    repeatType: "monthly" as const,
    anchorDay: 31,
    hour: 9,
    minute: 30,
    timezoneOffsetMinutes: tzUtc8,
    advanceEnabled: false,
  };
  const febMonthly = computeNextOccurrence(base, monthlyCfg)!;
  assert.equal(
    febMonthly.toISOString(),
    wallClockToUtcDate(2026, 2, 28, 9, 30, tzUtc8).toISOString()
  );
  const marMonthly = computeNextOccurrence(febMonthly, monthlyCfg)!;
  assert.equal(
    marMonthly.toISOString(),
    wallClockToUtcDate(2026, 3, 31, 9, 30, tzUtc8).toISOString()
  );

  // 4. Yearly Gregorian + Yearly Lunar (Chinese New Year 2026-02-17 -> 2027-02-06, plus 腊月三十 minor-month clamp)
  const cny2026 = wallClockToUtcDate(2026, 2, 17, 8, 0, tzUtc8);
  const cny2027 = computeNextOccurrence(cny2026, {
    repeatType: "yearly_lunar",
    lunarMonth: 1,
    lunarDay: 1,
    lunarIsLeapMonth: false,
    hour: 8,
    minute: 0,
    timezoneOffsetMinutes: tzUtc8,
    advanceEnabled: false,
  })!;
  assert.equal(
    cny2027.toISOString(),
    wallClockToUtcDate(2027, 2, 6, 8, 0, tzUtc8).toISOString()
  );
  // 2027 lunar month 12 has 29 days -> 腊月三十 must clamp cleanly without throwing
  const clampedLunar = resolveLunarDateToGregorian(2027, 12, 30, false);
  assert.ok(clampedLunar.year >= 2028 && clampedLunar.month >= 1);

  // 5. Advance reminders (minutes / hours / days)
  const advMin = computeAdvanceTriggerAt(base, {
    advanceEnabled: true,
    advanceValue: 15,
    advanceUnit: "minutes",
  });
  assert.equal(base.getTime() - advMin!.getTime(), 15 * 60_000);

  const advHours = computeAdvanceTriggerAt(base, {
    advanceEnabled: true,
    advanceValue: 2,
    advanceUnit: "hours",
  });
  assert.equal(base.getTime() - advHours!.getTime(), 2 * 3600_000);

  const advDays = computeAdvanceTriggerAt(base, {
    advanceEnabled: true,
    advanceValue: 3,
    advanceUnit: "days",
  });
  assert.equal(base.getTime() - advDays!.getTime(), 3 * 86_400_000);

  assert.equal(
    formatAdvanceLabel({
      advanceEnabled: true,
      advanceValue: 2,
      advanceUnit: "days",
    }),
    "提前 2 天"
  );
  assert.equal(
    formatRepeatLabel({
      repeatType: "yearly_lunar",
      lunarMonth: 8,
      lunarDay: 15,
      hour: 9,
      minute: 0,
      timezoneOffsetMinutes: tzUtc8,
      advanceEnabled: false,
    }),
    "每年农历 八月十五"
  );

  // 6. Calendar month expansion for lunar yearly & weekly reminders
  const lunarDaysFeb2027 = expandReminderDaysInMonth(
    cny2026.toISOString(),
    {
      repeatType: "yearly_lunar",
      lunarMonth: 1,
      lunarDay: 1,
      hour: 8,
      minute: 0,
      timezoneOffsetMinutes: tzUtc8,
      advanceEnabled: false,
    },
    2027,
    2,
    tzUtc8
  );
  assert.deepEqual(lunarDaysFeb2027, [6]);

  // 7. PushDeer reminder alert formatting (advance & due)
  let captured = "";
  const mockFetch: typeof fetch = async (_input, init) => {
    captured = decodeURIComponent(String(init?.body || ""));
    return new Response(JSON.stringify({ code: 0, content: { result: [] } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const advPush = await sendReminderAlert(
    parseStoredPushChannels("PDU_TEST"),
    {
      title: "交房租",
      phase: "advance",
      advanceLabel: "提前 1 天",
      repeatLabel: "每月 1 日",
      eventTimeText: "2026/02/01 09:00",
    },
    { fetchImpl: mockFetch }
  );
  assert.equal(advPush.ok, true);
  assert.ok(captured.includes("提前提醒"));
  assert.ok(captured.includes("交房租"));

  // 8. v2 AAD record binding for `reminder` rejects cross-type replay to `note`
  const dek = await importDEK(generateRawDEK());
  const remId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const enc = await encryptPayload(
    dek,
    { title: "交房租", repeatType: "monthly" },
    { recordType: "reminder", userId: USER_A, recordId: remId }
  );
  const dec = await decryptPayload<{ title: string }>(
    dek,
    enc.ciphertext,
    enc.iv,
    { recordType: "reminder", userId: USER_A, recordId: remId }
  );
  assert.equal(dec.title, "交房租");
  await assert.rejects(() =>
    decryptPayload(dek, enc.ciphertext, enc.iv, {
      recordType: "note",
      userId: USER_A,
      recordId: remId,
    })
  );

  console.log(
    "[PASS] 24. Reminders scheduling (daily/weekly/monthly/yearly/lunar/custom), advance alerts, calendar projection & v2 AAD"
  );
}

async function testMultiChannelPushSsrfFallbackAndSelectToken() {
  // 1. Strict SSRF validation blocks private/loopback/cloud-metadata/non-HTTPS/credentials/privileged ports
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.5.10",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
  ]) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Must classify ${ip} as private/reserved`);
  }
  assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);
  assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
  assert.equal(isPrivateOrReservedIp("2606:4700:4700::1111"), false);

  for (const badUrl of [
    "http://api.day.app/push",
    "https://localhost/push",
    "https://127.0.0.1/push",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/push",
    "https://user:pass@api.day.app/push",
    "https://internal/push",
    "https://foo.local/push",
    "https://api.day.app:22/push",
  ]) {
    await assert.rejects(
      () => validatePublicHttpsUrl(badUrl, { skipDnsLookup: true }),
      `SSRF guard must reject ${badUrl}`
    );
  }
  const okUrl = await validatePublicHttpsUrl("https://api.day.app/push", {
    skipDnsLookup: true,
  });
  assert.equal(okUrl.hostname, "api.day.app");

  // 2. Bark adapter: JSON POST with copy=otpCode + strict code===200 + smart URL splitter
  assert.deepEqual(parseBarkQuickInput("https://api.day.app/AbCdEf123456/"), {
    serverUrl: undefined,
    deviceKey: "AbCdEf123456",
  });
  assert.deepEqual(parseBarkQuickInput("https://bark.example.com/MyKey999/test"), {
    serverUrl: "https://bark.example.com",
    deviceKey: "MyKey999",
  });

  let barkCaptured: { url: string; body: Record<string, unknown> } | null = null;
  const barkCh = createStoredPushChannel({
    id: "ch-bark",
    label: "主力 iPhone",
    isDefault: true,
    config: { type: "bark", deviceKey: "BarkDeviceKey123456" },
  });
  const barkOk = await sendLoginOtpViaChannel(barkCh, "alan", "654321", {
    fetchImpl: async (input, init) => {
      barkCaptured = {
        url: String(input),
        body: JSON.parse(String(init?.body || "{}")),
      };
      return new Response(JSON.stringify({ code: 200, message: "success" }), {
        status: 200,
      });
    },
  });
  assert.equal(barkOk.ok, true);
  assert.equal(barkCaptured!.url, "https://api.day.app/push");
  assert.equal(barkCaptured!.body.device_key, "BarkDeviceKey123456");
  assert.equal(barkCaptured!.body.copy, "654321");

  // Bark rejects non-200 JSON code
  const barkBad = await sendPushViaConfig(
    barkCh.config,
    { title: "t" },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 400, message: "bad key" }), {
          status: 200,
        }),
    }
  );
  assert.equal(barkBad.ok, false);

  // 3. ntfy adapter: JSON UTF-8 root publish + Bearer auth + strict topic/id verification
  let ntfyCaptured: {
    url: string;
    auth: string | null;
    body: Record<string, unknown>;
  } | null = null;
  const ntfyCh = createStoredPushChannel({
    id: "ch-ntfy",
    label: "备用 Android",
    isDefault: false,
    config: {
      type: "ntfy",
      topic: "xhome-a1b2c3d4e5f6",
      accessToken: "tk_secret_token_999",
    },
  });
  const ntfyOk = await sendLoginOtpViaChannel(ntfyCh, "alan", "112233", {
    fetchImpl: async (input, init) => {
      const headers = new Headers(init?.headers);
      ntfyCaptured = {
        url: String(input),
        auth: headers.get("authorization"),
        body: JSON.parse(String(init?.body || "{}")),
      };
      return new Response(
        JSON.stringify({ id: "msg_abc123", topic: "xhome-a1b2c3d4e5f6" }),
        { status: 200 }
      );
    },
  });
  assert.equal(ntfyOk.ok, true);
  assert.equal(ntfyCaptured!.url, "https://ntfy.sh");
  assert.equal(ntfyCaptured!.auth, "Bearer tk_secret_token_999");
  assert.equal(ntfyCaptured!.body.topic, "xhome-a1b2c3d4e5f6");
  assert.ok(String(ntfyCaptured!.body.title).includes("112233"));

  // 4. Telegram Bot adapter: HTML escaping + <code> tap-to-copy + strict ok===true
  let tgCaptured: { url: string; body: Record<string, unknown> } | null = null;
  const tgCh = createStoredPushChannel({
    id: "ch-tg",
    label: "Telegram",
    isDefault: false,
    config: {
      type: "telegram",
      botToken: "123456789:AAH_testBotToken_1234567890abcdef",
      chatId: "987654321",
    },
  });
  const tgOk = await sendLoginOtpViaChannel(tgCh, "a<script>&b", "778899", {
    fetchImpl: async (input, init) => {
      tgCaptured = {
        url: String(input),
        body: JSON.parse(String(init?.body || "{}")),
      };
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
      });
    },
  });
  assert.equal(tgOk.ok, true);
  assert.equal(
    tgCaptured!.url,
    "https://api.telegram.org/bot123456789:AAH_testBotToken_1234567890abcdef/sendMessage"
  );
  assert.equal(tgCaptured!.body.parse_mode, "HTML");
  assert.ok(String(tgCaptured!.body.text).includes("<code>778899</code>"));
  assert.ok(String(tgCaptured!.body.text).includes("a&lt;script&gt;&amp;b"));

  // 5. Multi-channel store serialization, legacy compatibility, secret-preserving edit merge & public masking
  const legacyParsed = parseStoredPushChannels("PDU_LEGACY_KEY_8888");
  assert.equal(legacyParsed.length, 1);
  assert.equal(legacyParsed[0].config.type, "pushdeer");
  assert.equal(legacyParsed[0].isDefault, true);

  const serialized = serializePushChannelStore([barkCh, ntfyCh, tgCh]);
  const restored = parseStoredPushChannels(serialized);
  assert.equal(restored.length, 3);
  const pub = toPublicPushChannels(restored, { includeServerUrl: true });
  assert.equal(pub[0].id, "ch-bark");
  assert.equal(pub[0].isDefault, true);
  // Public DTO must NEVER leak raw secrets
  const pubJson = JSON.stringify(pub);
  assert.ok(!pubJson.includes("BarkDeviceKey123456"));
  assert.ok(!pubJson.includes("tk_secret_token_999"));
  assert.ok(!pubJson.includes("AAH_testBotToken"));

  // Same-type edit leaving secret blank preserves original secret & marks configChanged=false
  const unchanged = mergeEditedChannelConfig(tgCh.config, {
    type: "telegram",
    botToken: "",
    chatId: "",
  });
  assert.equal(unchanged.configChanged, false);
  assert.equal(
    (unchanged.config as { botToken: string }).botToken,
    "123456789:AAH_testBotToken_1234567890abcdef"
  );

  // 6. Automatic fallback delivery: default channel fails -> backup succeeds
  let attemptCount = 0;
  const fallbackRes = await sendPushWithFallback(
    [barkCh, ntfyCh],
    { title: "告警测试", body: "fallback body" },
    {
      fetchImpl: async (input) => {
        attemptCount++;
        if (String(input).includes("api.day.app")) {
          return new Response("Internal Error", { status: 500 });
        }
        return new Response(
          JSON.stringify({ id: "msg_fb", topic: "xhome-a1b2c3d4e5f6" }),
          { status: 200 }
        );
      },
    }
  );
  assert.equal(fallbackRes.ok, true);
  assert.equal(attemptCount, 2);
  assert.equal(fallbackRes.usedChannelId, "ch-ntfy");

  // 7. OTP channel selection token: HMAC verify, expiry, and strict domain separation
  const selectToken = await signOtpSelectToken({ uid: USER_A, cv: 3 }, 300);
  const verifiedSelect = await verifyOtpSelectToken(selectToken);
  assert.ok(verifiedSelect);
  assert.equal(verifiedSelect.uid, USER_A);
  assert.equal(verifiedSelect.cv, 3);
  assert.equal(await verifySessionToken(selectToken), null);
  assert.equal(await verifyTrustedDeviceToken(selectToken), null);
  const expiredSelect = await signOtpSelectToken({ uid: USER_A, cv: 3 }, -5);
  assert.equal(await verifyOtpSelectToken(expiredSelect), null);

  console.log(
    "[PASS] 25. Multi-channel pluggable push (PushDeer/Bark/ntfy/Telegram), SSRF guard, fallback & OTP select token"
  );
}

async function testI18nDictionaryParityNormalizationAndHelpers() {
  // 1. Strict 100% key parity, non-empty values, and identical {{placeholder}} sets
  const zhKeys = Object.keys(zhMessages) as TranslationKey[];
  const enKeys = Object.keys(enMessages) as TranslationKey[];
  assert.ok(zhKeys.length > 700, "Expected comprehensive translation dictionary");
  assert.equal(zhKeys.length, enKeys.length, "zh/en key count must match");

  for (const key of zhKeys) {
    assert.ok(key in enMessages, `Missing English key: ${key}`);
    const zhVal = zhMessages[key];
    const enVal = enMessages[key];
    assert.ok(zhVal.trim().length > 0, `Empty zh value for ${key}`);
    assert.ok(enVal.trim().length > 0, `Empty en value for ${key}`);
    if (key !== "common.langZh") {
      assert.equal(
        /[\u4e00-\u9fff]/.test(enVal),
        false,
        `Unexpected CJK character in English translation [${key}]: ${enVal}`
      );
    }

    const extractPlaceholders = (s: string) =>
      Array.from(s.matchAll(/\{\{(\w+)\}\}/g))
        .map((m) => m[1])
        .sort()
        .join(",");
    assert.equal(
      extractPlaceholders(zhVal),
      extractPlaceholders(enVal),
      `Placeholder mismatch on key ${key}`
    );
  }

  // 2. Locale normalization & HTML/Intl helpers
  assert.equal(normalizeLocale("en"), "en");
  assert.equal(normalizeLocale("en-US"), "en");
  assert.equal(normalizeLocale("EN-GB"), "en");
  assert.equal(normalizeLocale("zh"), "zh");
  assert.equal(normalizeLocale("zh-CN"), "zh");
  assert.equal(normalizeLocale("fr"), "zh");
  assert.equal(normalizeLocale(null), "zh");
  assert.equal(normalizeLocale(undefined), "zh");
  assert.equal(toHtmlLang("zh"), "zh-CN");
  assert.equal(toHtmlLang("en"), "en");
  assert.equal(toIntlLocale("zh"), "zh-CN");
  assert.equal(toIntlLocale("en"), "en-US");

  // 3. Interpolation
  assert.equal(
    translate("zh", "home.greeting", { username: "Alice" }),
    "你好，Alice"
  );
  assert.equal(
    translate("en", "home.greeting", { username: "Alice" }),
    "Hello, Alice"
  );

  // 4. Localized TTL & Reminder schedule helpers
  assert.equal(formatRemainingTtl(null, "zh").label, "永久");
  assert.equal(formatRemainingTtl(null, "en").label, "Permanent");
  const inTwoHours = new Date(Date.now() + 2 * 60 * 60 * 1000 + 30_000).toISOString();
  assert.match(formatRemainingTtl(inTwoHours, "zh").label, /小时后销毁/);
  assert.match(formatRemainingTtl(inTwoHours, "en").label, /Expires in \d+h/);

  const baseSchedule = {
    hour: 9,
    minute: 0,
    timezoneOffsetMinutes: -480,
    advanceEnabled: false,
  };
  assert.equal(
    formatRepeatLabel({ ...baseSchedule, repeatType: "daily" }, "zh"),
    "每天重复"
  );
  assert.equal(
    formatRepeatLabel({ ...baseSchedule, repeatType: "daily" }, "en"),
    "Daily"
  );
  assert.equal(
    formatRepeatLabel(
      { ...baseSchedule, repeatType: "custom_days", customRepeatDays: 5 },
      "en"
    ),
    "Every 5d"
  );
  assert.equal(
    formatAdvanceLabel(
      { advanceEnabled: true, advanceValue: 15, advanceUnit: "minutes" },
      "zh"
    ),
    "提前 15 分钟"
  );
  assert.equal(
    formatAdvanceLabel(
      { advanceEnabled: true, advanceValue: 15, advanceUnit: "minutes" },
      "en"
    ),
    "15min early"
  );
  assert.ok(formatReminderDateTime(inTwoHours, "zh").length > 5);
  assert.ok(formatReminderDateTime(inTwoHours, "en").length > 5);

  console.log(
    "[PASS] 26. i18n zh/en dictionary parity (786+ keys), placeholder match, normalization & localized formatters"
  );
}

async function testStrictUsernameAndAccountPasswordValidation() {
  // 1. Valid usernames: 4-12 chars, start with letter, letters/digits/_/-
  for (const valid of ["xHome", "a123", "A_-9", "User_01-ok", "Abcdef123456"]) {
    assert.equal(validateUsername(valid, "zh").ok, true, `Expected valid username: ${valid}`);
    assert.equal(validateUsername(valid, "en").ok, true, `Expected valid username (en): ${valid}`);
  }

  // 2. Invalid usernames
  const invalidUsernames = [
    "",
    "abc", // 3 chars (too short)
    "Abcdef1234567", // 13 chars (too long)
    "1234", // pure digits
    "12345678", // pure digits
    "1abc", // starts with digit
    "____", // pure symbols
    "----", // pure symbols
    "_-__-", // pure symbols
    "_abc", // starts with underscore
    "-abc", // starts with hyphen
    "ab cd", // space
    "abc@1", // disallowed symbol
    "用户abc", // non-ASCII
  ];
  for (const invalid of invalidUsernames) {
    const rZh = validateUsername(invalid, "zh");
    const rEn = validateUsername(invalid, "en");
    assert.equal(rZh.ok, false, `Expected invalid username: ${invalid}`);
    assert.equal(rEn.ok, false, `Expected invalid username (en): ${invalid}`);
    assert.ok(rZh.error.length > 0 && rEn.error.length > 0);
  }

  // 3. Valid account passwords: 8-18 chars, digits/letters/English ASCII symbols, must have upper + lower + special
  for (const valid of [
    "Abcdef1!", // 8 chars
    "Abcd!@#$", // 8 chars without digits (digits optional, upper+lower+special required)
    "Pass_Word-2026", // 14 chars
    "A1b2C3d4E5f6G7h8!@", // 18 chars
    "xH~`[{}]|\\:;\"',.<>", // 18 chars with diverse English punctuation
  ]) {
    assert.equal(validateAccountPassword(valid, "zh").ok, true, `Expected valid password: ${valid}`);
    assert.equal(validateAccountPassword(valid, "en").ok, true, `Expected valid password (en): ${valid}`);
  }

  // 4. Invalid account passwords
  const invalidPasswords = [
    "",
    "Ab1!567", // 7 chars (too short)
    "Ab1!567890123456789", // 19 chars (too long)
    "abcdefgh!", // missing uppercase
    "ABCDEFGH!", // missing lowercase
    "Abcdef12", // missing special char
    "12345678!", // missing upper & lower
    "Abcd 123!", // space not allowed
    "Abcd123！", // full-width Chinese exclamation (not English ASCII symbol)
    "Abcd123中文!", // non-ASCII Chinese chars
    "Abcd123!\t", // control whitespace
  ];
  for (const invalid of invalidPasswords) {
    const rZh = validateAccountPassword(invalid, "zh");
    const rEn = validateAccountPassword(invalid, "en");
    assert.equal(rZh.ok, false, `Expected invalid password: ${invalid}`);
    assert.equal(rEn.ok, false, `Expected invalid password (en): ${invalid}`);
    assert.ok(rZh.error.length > 0 && rEn.error.length > 0);
  }

  console.log(
    "[PASS] 27. Strict username (4-12, letter-first, [A-Za-z0-9_-]) & account password (8-18, upper+lower+ASCII symbol) validation"
  );
}

async function testRegisterOtpTokenSecurityAndDomainSeparation() {
  const jti = "11111111-2222-4333-8444-555555555555";
  const uHash = sha256Hex("alice_2026");
  const fpHash = sha256Hex("pushdeer|https://api2.pushdeer.com|PDU_TEST_KEY_123456");
  const code = "482913";
  const codeHash = hashOtpCode(code, jti);

  const token = await signRegisterOtpToken({
    jti,
    u: uHash,
    fp: fpHash,
    ch: codeHash,
  });

  // 1. Valid verification
  const verified = await verifyRegisterOtpToken(token);
  assert.ok(verified);
  assert.equal(verified.jti, jti);
  assert.equal(verified.u, uHash);
  assert.equal(verified.fp, fpHash);
  assert.equal(verified.ch, codeHash);
  assert.ok(getCandidateOtpHashes(code, verified.jti).includes(verified.ch));
  assert.ok(!getCandidateOtpHashes("000000", verified.jti).includes(verified.ch));

  // 2. Strict domain separation: MUST NOT verify as session, trusted device, or login OTP select token
  assert.equal(await verifySessionToken(token), null);
  assert.equal(await verifyTrustedDeviceToken(token), null);
  assert.equal(await verifyOtpSelectToken(token), null);

  // Reverse domain separation: session / select token MUST NOT verify as register OTP token
  const selectTok = await signOtpSelectToken({ uid: USER_A, cv: 1 });
  assert.equal(await verifyRegisterOtpToken(selectTok), null);

  // 3. Tampering rejected
  const tampered = `${token.slice(0, -2)}AA`;
  assert.equal(await verifyRegisterOtpToken(tampered), null);

  // 4. Expired token rejected
  const expired = await signRegisterOtpToken(
    { jti, u: uHash, fp: fpHash, ch: codeHash },
    -5
  );
  assert.equal(await verifyRegisterOtpToken(expired), null);

  console.log(
    "[PASS] 28. Registration 2FA OTP token HMAC binding, domain separation, tamper & expiry rejection"
  );
}

async function testReminderPushAllVsSelectedChannelBroadcast() {
  const chBark = createStoredPushChannel({
    id: "rem-ch-bark",
    label: "iPhone Bark",
    isDefault: true,
    config: {
      type: "bark",
      serverUrl: "https://api.day.app",
      deviceKey: "BarkKeyRemTest123456",
    },
  });
  const chNtfy = createStoredPushChannel({
    id: "rem-ch-ntfy",
    label: "Android ntfy",
    isDefault: false,
    config: {
      type: "ntfy",
      topic: "xhome-rem-test-topic",
      accessToken: "tk_rem_test_999",
    },
  });
  const chTg = createStoredPushChannel({
    id: "rem-ch-tg",
    label: "Telegram Bot",
    isDefault: false,
    config: {
      type: "telegram",
      botToken: "123456789:AAH_remTestToken_1234567890abcdef",
      chatId: "987654321",
    },
  });
  const allChannels: StoredPushChannel[] = [chNtfy, chBark, chTg];

  // 1. resolveReminderPushTargets: "all" orders default-first and uses no fallback
  const rAll = resolveReminderPushTargets(allChannels, "all", ["rem-ch-tg"]);
  assert.equal(rAll.usedFallback, false);
  assert.deepEqual(
    rAll.targets.map((c) => c.id),
    ["rem-ch-bark", "rem-ch-ntfy", "rem-ch-tg"]
  );

  // 2. resolveReminderPushTargets: "selected" picks exact matching channels
  const rSel = resolveReminderPushTargets(allChannels, "selected", [
    "rem-ch-tg",
    "rem-ch-bark",
  ]);
  assert.equal(rSel.usedFallback, false);
  assert.deepEqual(
    rSel.targets.map((c) => c.id),
    ["rem-ch-bark", "rem-ch-tg"]
  );

  // 3. resolveReminderPushTargets: deleted/stale IDs trigger fallback flag
  const rDeleted = resolveReminderPushTargets(allChannels, "selected", [
    "non-existent-id",
  ]);
  assert.equal(rDeleted.usedFallback, true);
  assert.equal(rDeleted.targets.length, 3);

  const makeMockFetch = (
    calledUrls: string[],
    failSubstr?: string
  ): typeof fetch => {
    return async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (failSubstr && url.includes(failSubstr)) {
        return new Response("Simulated failure", { status: 500 });
      }
      if (url.includes("api.day.app")) {
        return new Response(JSON.stringify({ code: 200, message: "success" }), {
          status: 200,
        });
      }
      if (url.includes("ntfy.sh")) {
        return new Response(
          JSON.stringify({ id: "msg_ok", topic: "xhome-rem-test-topic" }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 42 } }),
        { status: 200 }
      );
    };
  };

  // 4. sendReminderAlert default (mode omitted -> "all") broadcasts to ALL 3 channels
  const urlsAll: string[] = [];
  const resAll = await sendReminderAlert(
    allChannels,
    { title: "提交周报", phase: "due" },
    { fetchImpl: makeMockFetch(urlsAll) }
  );
  assert.equal(resAll.ok, true);
  assert.equal(urlsAll.length, 3);
  assert.deepEqual(resAll.deliveredChannelIds, [
    "rem-ch-bark",
    "rem-ch-ntfy",
    "rem-ch-tg",
  ]);

  // 5. Partial failure in "all" mode: 1 channel fails, remaining 2 still deliver -> ok=true
  const urlsPartial: string[] = [];
  const resPartial = await sendPushToAll(
    allChannels,
    { title: "Partial test", body: "body", priority: "high" },
    { fetchImpl: makeMockFetch(urlsPartial, "ntfy.sh") }
  );
  assert.equal(resPartial.ok, true);
  assert.equal(urlsPartial.length, 3);
  assert.equal(resPartial.totalTargets, 3);
  assert.deepEqual(resPartial.deliveredChannelIds.sort(), [
    "rem-ch-bark",
    "rem-ch-tg",
  ]);

  // 6. sendReminderAlert mode="selected" delivers ONLY to the selected 2 channels
  const urlsSelected: string[] = [];
  const resSelected = await sendReminderAlert(
    allChannels,
    {
      title: "体检提醒",
      phase: "advance",
      advanceLabel: "提前 30 分钟",
      mode: "selected",
      selectedChannelIds: ["rem-ch-bark", "rem-ch-tg"],
    },
    { fetchImpl: makeMockFetch(urlsSelected) }
  );
  assert.equal(resSelected.ok, true);
  assert.equal(urlsSelected.length, 2);
  assert.equal(
    urlsSelected.some((u) => u.includes("ntfy.sh")),
    false,
    "Unselected channel must NOT receive reminder alert"
  );
  assert.deepEqual(resSelected.deliveredChannelIds, [
    "rem-ch-bark",
    "rem-ch-tg",
  ]);

  // 7. sendReminderAlert mode="selected" with stale deleted IDs falls back cleanly to default-first single delivery
  const urlsFallback: string[] = [];
  const resFallback = await sendReminderAlert(
    allChannels,
    {
      title: "兜底测试",
      phase: "due",
      mode: "selected",
      selectedChannelIds: ["deleted-channel-id"],
    },
    { fetchImpl: makeMockFetch(urlsFallback) }
  );
  assert.equal(resFallback.ok, true);
  assert.equal(urlsFallback.length, 1);
  assert.deepEqual(resFallback.deliveredChannelIds, ["rem-ch-bark"]);

  console.log(
    "[PASS] 29. Reminder push broadcast (all channels default vs selected channels vs partial failure & deleted-ID fallback)"
  );
}

async function testPushChannelOtpAndVerifiedTokenDomainSeparation() {
  const jtiOtp = "33333333-4444-4555-8666-777777777777";
  const jtiVer = "44444444-5555-4666-8777-888888888888";
  const sid = "55555555-6666-4777-8888-999999999999";
  const fp = sha256Hex("bark|https://api.day.app|BarkDeviceKeyNewChannel99");
  const code = "639204";
  const ch = hashOtpCode(code, jtiOtp);

  const otpTok = await signPushChannelOtpToken({
    jti: jtiOtp,
    uid: USER_A,
    sid,
    fp,
    ch,
  });
  const verTok = await signPushChannelVerifiedToken({
    jti: jtiVer,
    uid: USER_A,
    sid,
    fp,
  });

  // 1. Valid verification & OTP hash matching
  const parsedOtp = await verifyPushChannelOtpToken(otpTok);
  assert.ok(parsedOtp);
  assert.equal(parsedOtp.jti, jtiOtp);
  assert.equal(parsedOtp.uid, USER_A);
  assert.equal(parsedOtp.sid, sid);
  assert.equal(parsedOtp.fp, fp);
  assert.ok(getCandidateOtpHashes(code, parsedOtp.jti).includes(parsedOtp.ch));
  assert.ok(!getCandidateOtpHashes("111111", parsedOtp.jti).includes(parsedOtp.ch));

  const parsedVer = await verifyPushChannelVerifiedToken(verTok);
  assert.ok(parsedVer);
  assert.equal(parsedVer.jti, jtiVer);
  assert.equal(parsedVer.uid, USER_A);
  assert.equal(parsedVer.sid, sid);
  assert.equal(parsedVer.fp, fp);

  // 2. Strict domain separation across ALL token families and between otpTok <-> verTok
  assert.equal(await verifyPushChannelVerifiedToken(otpTok), null);
  assert.equal(await verifyPushChannelOtpToken(verTok), null);
  assert.equal(await verifySessionToken(otpTok), null);
  assert.equal(await verifySessionToken(verTok), null);
  assert.equal(await verifyTrustedDeviceToken(verTok), null);
  assert.equal(await verifyOtpSelectToken(verTok), null);
  assert.equal(await verifyRegisterOtpToken(otpTok), null);
  assert.equal(await verifyRegisterOtpToken(verTok), null);

  // 3. Tamper & expiry rejection
  assert.equal(
    await verifyPushChannelOtpToken(`${otpTok.slice(0, -2)}ZZ`),
    null
  );
  assert.equal(
    await verifyPushChannelVerifiedToken(`${verTok.slice(0, -2)}ZZ`),
    null
  );
  const expiredOtp = await signPushChannelOtpToken(
    { jti: jtiOtp, uid: USER_A, sid, fp, ch },
    -5
  );
  const expiredVer = await signPushChannelVerifiedToken(
    { jti: jtiVer, uid: USER_A, sid, fp },
    -5
  );
  assert.equal(await verifyPushChannelOtpToken(expiredOtp), null);
  assert.equal(await verifyPushChannelVerifiedToken(expiredVer), null);

  console.log(
    "[PASS] 30. New push channel OTP & verified proof tokens: session/fingerprint binding, domain separation, tamper & expiry checks"
  );
}

async function testEmailChannelRandomUsernameAndQuotaConfig() {
  // 1. Email validation & normalization
  assert.equal(normalizeEmail("  Alice.Test@Example.COM "), "alice.test@example.com");
  assert.equal(validateEmail("alice@example.com").ok, true);
  assert.equal(validateEmail("Alice.Bob+tag@sub.domain.co").ok, true);
  assert.equal(validateEmail("").ok, false);
  assert.equal(validateEmail("not-an-email").ok, false);
  assert.equal(validateEmail("a@localhost").ok, false);
  assert.equal(validateEmail("a b@example.com").ok, false);
  assert.equal(validateEmail(`${"a".repeat(115)}@example.com`).ok, false);

  // 2. Auto-assigned random usernames for email signups MUST pass strict validateUsername
  const seenUsernames = new Set<string>();
  for (let i = 0; i < 25; i++) {
    const u = generateRandomUsername();
    assert.ok(u.startsWith("u_"), `Random username must start with u_: ${u}`);
    assert.equal(validateUsername(u).ok, true, `Generated username failed validation: ${u}`);
    seenUsernames.add(u);
  }
  assert.ok(seenUsernames.size >= 24, "Random usernames must have high entropy");

  // 3. Email push channel storage, masking, and primary email extraction
  const emailChannel = createStoredPushChannel({
    id: "ch-email-1",
    label: "Work Email",
    isDefault: true,
    config: { type: "email", email: "alice.wonder@example.com" },
  });
  const masked = maskPushChannelHint(emailChannel.config);
  assert.ok(masked.includes("@example.com") && masked.includes("***"), `Unexpected email mask: ${masked}`);
  assert.equal(extractPrimaryEmailFromChannels([emailChannel]), "alice.wonder@example.com");
  assert.equal(extractPrimaryEmailFromChannels([]), null);

  // 4. Resend HTTP API adapter via mocked fetch
  let capturedUrl = "";
  let capturedAuth = "";
  const captured: {
    body?: { to?: string[]; from?: string; subject?: string; html?: string };
  } = {};
  const mockResendFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    const headers = init?.headers as Record<string, string> | undefined;
    capturedAuth = headers?.Authorization || "";
    captured.body = JSON.parse(String(init?.body || "{}"));
    return new Response(JSON.stringify({ id: "re_test_msg_12345" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const okRes = await sendPushViaConfig(
    { type: "email", email: "alice.wonder@example.com" },
    {
      title: "xHome 登录验证码：849201",
      body: "验证码：849201",
      otpCode: "849201",
      priority: "high",
    },
    {
      fetchImpl: mockResendFetch,
      resendConfigOverride: {
        apiKey: "re_test_key_999",
        from: "xHome <noreply@example.com>",
      },
    }
  );
  assert.equal(okRes.ok, true);
  assert.equal(capturedUrl, "https://api.resend.com/emails");
  assert.equal(capturedAuth, "Bearer re_test_key_999");
  assert.deepEqual(captured.body?.to, ["alice.wonder@example.com"]);
  assert.equal(captured.body?.from, "xHome <noreply@example.com>");
  assert.equal(captured.body?.subject, "xHome 登录验证码");
  assert.equal(
    String(captured.body?.subject || "").includes("849201"),
    false,
    "Email subject must NEVER expose the OTP code in Resend dashboard logs"
  );
  assert.ok(String(captured.body?.html || "").includes("849201"));

  // 5. Resend HTTP error & missing-id responses MUST fail closed
  const fail422 = await sendPushViaConfig(
    { type: "email", email: "alice.wonder@example.com" },
    { title: "Test", body: "Hello" },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: "Domain not verified" }), {
          status: 422,
        }),
      resendConfigOverride: {
        apiKey: "re_test_key_999",
        from: "xHome <noreply@example.com>",
      },
    }
  );
  assert.equal(fail422.ok, false);
  assert.ok(fail422.error?.includes("Domain not verified"));

  const failNoId = await sendPushViaConfig(
    { type: "email", email: "alice.wonder@example.com" },
    { title: "Test", body: "Hello" },
    {
      fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      resendConfigOverride: {
        apiKey: "re_test_key_999",
        from: "xHome <noreply@example.com>",
      },
    }
  );
  assert.equal(failNoId.ok, false);

  // 6. Configurable user storage quota parser (default 100 MB, bounds 1..10240 MB)
  assert.equal(DEFAULT_USER_STORAGE_QUOTA_MB, 100);
  assert.equal(parseUserStorageQuotaMb(null), 100);
  assert.equal(parseUserStorageQuotaMb(""), 100);
  assert.equal(parseUserStorageQuotaMb("0"), 100);
  assert.equal(parseUserStorageQuotaMb("-50"), 100);
  assert.equal(parseUserStorageQuotaMb("99999"), 100);
  assert.equal(parseUserStorageQuotaMb("12.5"), 100);
  assert.equal(parseUserStorageQuotaMb("1"), 1);
  assert.equal(parseUserStorageQuotaMb("250"), 250);
  assert.equal(parseUserStorageQuotaMb("10240"), 10240);

  console.log(
    "[PASS] 31. Email registration & Resend push channel, random username generator, email masking & configurable storage quota"
  );
}

async function testRound15SecurityAuditRemediations() {
  // 1. Push channel edit target-change detection (drives mandatory OTP on edited targets)
  const existingEmail = { type: "email" as const, email: "old@example.com" };
  const emailUnchanged = mergeEditedChannelConfig(existingEmail, {
    type: "email",
    email: "",
  });
  assert.equal(emailUnchanged.configChanged, false);

  const emailSameCaseDiff = mergeEditedChannelConfig(existingEmail, {
    type: "email",
    email: "OLD@Example.COM",
  });
  assert.equal(emailSameCaseDiff.configChanged, false);

  const emailChanged = mergeEditedChannelConfig(existingEmail, {
    type: "email",
    email: "new@example.com",
  });
  assert.equal(emailChanged.configChanged, true);

  const existingPushDeer = {
    type: "pushdeer" as const,
    pushKey: "PDU_ORIGINAL_SECRET_KEY",
  };
  const switchedToEmail = mergeEditedChannelConfig(existingPushDeer, {
    type: "email",
    email: "victim@example.com",
  });
  assert.equal(switchedToEmail.configChanged, true);

  const serverChangedOnly = mergeEditedChannelConfig(
    { type: "bark", deviceKey: "BarkKey123456" },
    { type: "bark", deviceKey: "", serverUrl: "https://bark.example.com" }
  );
  assert.equal(serverChangedOnly.configChanged, true);
  assert.equal(
    serverChangedOnly.config.type === "bark" && serverChangedOnly.config.deviceKey,
    "BarkKey123456"
  );

  // 2. Source-level security regression guards for all Round 15 audit fixes
  const readSrc = (rel: string) =>
    fs.readFileSync(path.join(process.cwd(), rel), "utf8");

  // (a) bootstrap.ts checks role='admin' rather than username so renaming admin never creates shadow admins
  const bootstrapSrc = readSrc("src/lib/bootstrap.ts");
  assert.ok(bootstrapSrc.includes('eq(users.role, "admin")'));
  assert.ok(
    bootstrapSrc.includes("WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')")
  );

  // (b) test-push route strictly requires authentication (anonymous relay closed)
  const testPushSrc = readSrc("src/app/api/auth/test-push/route.ts");
  assert.ok(testPushSrc.includes("requireAuth: true"));
  assert.equal(testPushSrc.includes("requireAuth: false"), false);

  // (c) update-settings requires OTP verifiedToken whenever requiresOtpProof (new OR edited target)
  const updateSettingsSrc = readSrc("src/app/api/auth/update-settings/route.ts");
  assert.ok(updateSettingsSrc.includes("requiresOtpProof = merged.configChanged"));
  assert.ok(updateSettingsSrc.includes("if (requiresOtpProof)"));
  assert.equal(updateSettingsSrc.includes("sendPushViaChannel("), false);
  assert.ok(updateSettingsSrc.includes("lower(u2.username) = lower("));

  // (d) finalize enforces noteId ownership & live userQuotaBytes
  const finalizeSrc = readSrc("src/app/api/files/finalize/route.ts");
  assert.ok(finalizeSrc.includes("SELECT 1 FROM notes"));
  assert.ok(finalizeSrc.includes("user_id = ${ownerId}::uuid"));
  assert.ok(finalizeSrc.includes("getUserStorageQuotaMb"));

  // (e) login-init unifies brute-force tracking by canonical user.id and case-insensitive username lookup
  const loginInitSrc = readSrc("src/app/api/auth/login-init/route.ts");
  assert.ok(loginInitSrc.includes("lower(${users.username}) = lower("));
  assert.ok(loginInitSrc.includes("`uid:${normalizeUuid(user.id)}`"));

  // (f) admin/route.ts returns userStorageQuotaBytes matching admin/page.tsx
  const adminRouteSrc = readSrc("src/app/api/admin/route.ts");
  assert.ok(adminRouteSrc.includes("userStorageQuotaBytes:"));

  // (g) cleanup.ts atomically enqueues expired-note attached files into pending_storage_deletions
  const cleanupSrc = readSrc("src/lib/cleanup.ts");
  assert.ok(cleanupSrc.includes("deleted_note_files"));
  assert.ok(cleanupSrc.includes("enqueued_note_chunks"));

  // (h) rotate-server-key.ts runs full multi-pass engine on BOTH users and reminders
  const rotateSrc = readSrc("src/db/rotate-server-key.ts");
  const engineCalls = rotateSrc.match(/runServerKeyRotationEngine\(/g) || [];
  assert.ok(
    engineCalls.length >= 2,
    "rotate-server-key must run full rotation engine for both users and reminders"
  );

  // (i) reminders/route.ts skips session touch on passive backgroundPoll
  const remindersRouteSrc = readSrc("src/app/api/reminders/route.ts");
  assert.ok(remindersRouteSrc.includes("shouldTouchSession"));
  assert.ok(remindersRouteSrc.includes("backgroundPoll"));

  // (j) custom push route strictly requires auth, per-user rate limit & uid-bound channel ownership; /tools is safe redirect
  const customPushSrc = readSrc("src/app/api/push/send/route.ts");
  assert.ok(customPushSrc.includes("requireAuth: true"));
  assert.ok(customPushSrc.includes("consumeRateLimit"));
  assert.ok(customPushSrc.includes("eq(users.id, session!.uid)"));
  assert.ok(customPushSrc.includes("rawContent: true"));
  assert.ok(customPushSrc.includes("来自xHome的自定义消息"));
  assert.equal(
    sanitizeSafeRedirectPath("/tools", "https://vault.example.com"),
    "/tools"
  );

  // (k) rawContent custom push sends pure content without title across all 5 channels,
  //     and email uses subject "来自xHome的自定义消息" with plain text body only (no extra HTML wrapper)
  const rawMsg = {
    title: "",
    body: "明天上午十点开会\n带好笔记本",
    rawContent: true,
    emailSubject: "来自xHome的自定义消息",
    priority: "normal" as const,
  };
  let capturedPushDeerBody = "";
  const pdRawRes = await sendPushViaConfig(
    { type: "pushdeer", pushKey: "PDU_TEST_RAW_KEY" },
    rawMsg,
    {
      skipDnsLookup: true,
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        capturedPushDeerBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      }) as typeof fetch,
    }
  );
  assert.equal(pdRawRes.ok, true);
  const pdParams = new URLSearchParams(capturedPushDeerBody);
  assert.equal(pdParams.get("text"), rawMsg.body);
  assert.equal(pdParams.get("desp"), null);

  let capturedBarkPayload: Record<string, unknown> = {};
  const barkRawRes = await sendPushViaConfig(
    { type: "bark", deviceKey: "BARK_RAW_KEY" },
    rawMsg,
    {
      skipDnsLookup: true,
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        capturedBarkPayload = JSON.parse(String(init?.body ?? "{}"));
        return new Response(JSON.stringify({ code: 200 }), { status: 200 });
      }) as typeof fetch,
    }
  );
  assert.equal(barkRawRes.ok, true);
  assert.equal("title" in capturedBarkPayload, false);
  assert.equal(capturedBarkPayload.body, rawMsg.body);

  let capturedNtfyPayload: Record<string, unknown> = {};
  const ntfyRawRes = await sendPushViaConfig(
    { type: "ntfy", topic: "xhome-raw-topic" },
    rawMsg,
    {
      skipDnsLookup: true,
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        capturedNtfyPayload = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({ id: "msg_1", topic: "xhome-raw-topic" }),
          { status: 200 }
        );
      }) as typeof fetch,
    }
  );
  assert.equal(ntfyRawRes.ok, true);
  assert.equal("title" in capturedNtfyPayload, false);
  assert.equal(capturedNtfyPayload.message, rawMsg.body);

  let capturedTgPayload: Record<string, unknown> = {};
  const tgRawRes = await sendPushViaConfig(
    { type: "telegram", botToken: "123:ABC", chatId: "987654" },
    rawMsg,
    {
      skipDnsLookup: true,
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        capturedTgPayload = JSON.parse(String(init?.body ?? "{}"));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    }
  );
  assert.equal(tgRawRes.ok, true);
  assert.equal(capturedTgPayload.text, rawMsg.body);

  let capturedEmailPayload: Record<string, unknown> = {};
  const emailRawRes = await sendPushViaConfig(
    { type: "email", email: "user@example.com" },
    rawMsg,
    {
      resendConfigOverride: {
        apiKey: "re_test_raw",
        from: "xHome <no-reply@example.com>",
      },
      fetchImpl: (async (_url: unknown, init?: RequestInit) => {
        capturedEmailPayload = JSON.parse(String(init?.body ?? "{}"));
        return new Response(JSON.stringify({ id: "email_raw_1" }), {
          status: 200,
        });
      }) as typeof fetch,
    }
  );
  assert.equal(emailRawRes.ok, true);
  assert.equal(capturedEmailPayload.subject, "来自xHome的自定义消息");
  assert.equal(capturedEmailPayload.text, rawMsg.body);
  assert.equal("html" in capturedEmailPayload, false);

  // 3. Reminder metadata multi-pass CAS rotation engine test (reusing runServerKeyRotationEngine)
  const keyV1 = "1".repeat(64);
  const keyV2 = "2".repeat(64);
  const remRows = [
    {
      id: FILE_1,
      username: "reminder:test-1",
      pushdeerKeyEnc: encryptWithServerKey(JSON.stringify({ title: "交房租" }), {
        nodeEnv: "production",
        serverDataKey: keyV1,
        serverDataKeyId: "rem-v1",
      }),
    },
  ];
  const remRot = await runServerKeyRotationEngine(
    {
      fetchAllRows: async () => remRows.map((r) => ({ ...r })),
      compareAndSwap: async (id, expected, next) => {
        const row = remRows.find((r) => r.id === id);
        if (!row || row.pushdeerKeyEnc !== expected) return false;
        row.pushdeerKeyEnc = next;
        return true;
      },
    },
    {
      env: {
        nodeEnv: "production",
        serverDataKey: keyV2,
        serverDataKeyId: "rem-v2",
        serverDataKeyPrevious: keyV1,
        serverDataKeyPreviousId: "rem-v1",
      },
    }
  );
  assert.equal(remRot.rotatedCount, 1);
  assert.equal(
    canDecryptWithPrimaryKeyOnly(remRows[0].pushdeerKeyEnc, {
      nodeEnv: "production",
      serverDataKey: keyV2,
      serverDataKeyId: "rem-v2",
    }),
    true
  );

  console.log(
    "[PASS] 32. Audit remediations: role-based admin bootstrap, mandatory OTP on channel edits, noteId ownership & quota on finalize, closed anon test-push, unified uid lockout, safe note cleanup & full reminder key rotation"
  );
}

async function main() {
  await testR2StoragePathAndEtagValidation();
  await testProdAdminCredentialsGuard();
  await testSessionTokenSecurity();
  await testAsyncPasswordHashing();
  await testTransportEnvelopeAndAadBinding();
  await testStrictZeroKnowledgeEnvelopeAndNonExtractableKeys();
  await testTtlExpirationHelpers();
  await testTrustedProxyAndIngressLimit();
  await testR2SigV4UploadDownloadAnd404Disambiguation();
  await testSafeRedirectValidation();
  await testPreDbEnvelopeStructuralValidation();
  await testPushDeerStrictResponseValidation();
  await testBookmarkUrlValidationAndNormalization();
  await testSaltedDekProofAntiReplay();
  await testVersionedKdfStrictFormatOnly();
  await testVersionedRecordAadAntiSwap();
  await testAutoGeneratedArchivePasswordAndOpaqueZipFilename();
  await testVersionedServerDataKeyRotation();
  await testStrictKeyRotationEngineAndRollingDeployOtp();
  await testVaultKeyRotationSelfCheck();
  await testHardeningMimeSanitizationRedirectsAndBotId();
  await testBotIdRoutesTrustedDeviceAndSuspiciousAlert();
  await testTotpRfc6238AndOtpAuthAndAad();
  await testReminderSchedulingLunarRepeatAdvanceAndAad();
  await testMultiChannelPushSsrfFallbackAndSelectToken();
  await testI18nDictionaryParityNormalizationAndHelpers();
  await testStrictUsernameAndAccountPasswordValidation();
  await testRegisterOtpTokenSecurityAndDomainSeparation();
  await testReminderPushAllVsSelectedChannelBroadcast();
  await testPushChannelOtpAndVerifiedTokenDomainSeparation();
  await testEmailChannelRandomUsernameAndQuotaConfig();
  await testRound15SecurityAuditRemediations();
  console.log("\nALL 32 SECURITY TEST SUITES PASSED!");
}

main().catch((err) => {
  console.error("SECURITY TEST FAILED:", err);
  process.exit(1);
});
