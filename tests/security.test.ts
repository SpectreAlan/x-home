import assert from "node:assert/strict";
import { PROTECTED_BOTID_ROUTES } from "../src/lib/botid-routes";
import { validateAdminInitCredentials } from "../src/lib/bootstrap";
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
  generateAdminRSAKeyPair,
  generateRawDEK,
  generateVersionedVaultSalt,
  importAdminPrivateKey,
  importDEK,
  isValidStrictVaultSalt,
  parseVaultSalt,
  unwrapBytesWithKEK,
  unwrapDEKWithAdminPrivateKey,
  verifyLockPasswordMaterial,
  verifyRotatedVaultMaterial,
  wrapBytesWithKEK,
  wrapDEKWithAdminPublicKey,
} from "../src/lib/crypto/vault";
import {
  assertSafeStoragePath,
  buildStoragePath,
  deleteChunkFromGitHub,
  inspectGitHubObject,
  isSafeStoragePath,
  isValidGitSha,
  type GitHubStorageConfig,
} from "../src/lib/github-storage";
import {
  maskClientIp,
  sendPushDeerMessage,
  sendReminderAlertViaPushDeer,
  sendSuspiciousLoginAlertViaPushDeer,
} from "../src/lib/pushdeer";
import {
  computeAdvanceTriggerAt,
  computeNextOccurrence,
  expandReminderDaysInMonth,
  formatAdvanceLabel,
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
  toSafeBookmarkHref,
  validateAndNormalizeBookmarkUrl,
} from "../src/lib/safe-url";
import {
  signSessionToken,
  signTrustedDeviceToken,
  verifySessionToken,
  verifyTrustedDeviceToken,
} from "../src/lib/session";
import { computeExpiresAt, formatRemainingTtl } from "../src/lib/ttl";
import { normalizeUuid } from "../src/lib/uuid";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const FILE_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FILE_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function testGitHubStoragePathValidation() {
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

  // Git SHA validation
  assert.equal(isValidGitSha("a".repeat(40)), true);
  assert.equal(isValidGitSha("not-a-sha"), false);
  assert.equal(isValidGitSha("g".repeat(40)), false);

  console.log("[PASS] 1. GitHub storage path ownership & traversal checks");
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

async function testDualKeyEnvelopeAndNonExtractableKeys() {
  const adminRsa = await generateAdminRSAKeyPair();
  const adminPrivCryptoKey = await importAdminPrivateKey(
    adminRsa.privateKeyPkcs8Bytes
  );
  assert.equal(adminPrivCryptoKey.extractable, false);

  const userSalt = generateVersionedVaultSalt();
  const userKek = await deriveKEK("UserVaultKey!2026", userSalt);
  const rawDek = generateRawDEK();
  const dekProof1 = await computeDekProof(rawDek, userSalt);
  const dekProof2 = await computeDekProof(rawDek, userSalt);
  assert.equal(dekProof1, dekProof2);

  const dekWrappedUser = await wrapBytesWithKEK(rawDek, userKek);
  const dekWrappedAdmin = await wrapDEKWithAdminPublicKey(
    rawDek,
    adminRsa.publicKeySpkiBase64
  );

  const userDek = await importDEK(rawDek);
  assert.equal(userDek.extractable, false);

  const secretData = { title: "机密凭据", password: "S3cr3t!Password" };
  const recAad = { recordType: "bookmark" as const, userId: USER_A, recordId: FILE_1 };
  const enc = await encryptPayload(userDek, secretData, recAad);

  // Wrong vault key fails unwrap
  const wrongKek = await deriveKEK("WrongKey!", userSalt);
  await assert.rejects(() => unwrapBytesWithKEK(dekWrappedUser, wrongKek));

  // Admin unwraps user DEK via non-extractable CryptoKey
  const unwrappedByAdmin = await unwrapDEKWithAdminPrivateKey(
    dekWrappedAdmin,
    adminPrivCryptoKey
  );
  const adminTargetDek = await importDEK(unwrappedByAdmin);
  const decryptedByAdmin = await decryptPayload<typeof secretData>(
    adminTargetDek,
    enc.ciphertext,
    enc.iv,
    recAad
  );
  assert.deepEqual(decryptedByAdmin, secretData);

  console.log("[PASS] 6. Dual-key envelope encryption, non-extractable keys & DEK proof");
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

async function testGitHub404DisambiguationAndInspect() {
  const fakeCfg: GitHubStorageConfig = {
    token: "ghp_mock_token",
    owner: "SpectreAlan",
    repo: "images",
    branch: "main",
    baseDir: "xhome-files",
  };
  const validPath = buildStoragePath(USER_A, FILE_1, 0, 1);
  const validSha = "a".repeat(40);

  // Case A: DELETE 404 + branch accessible (200) -> genuinely already deleted
  const mockGenuineNotFound: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/branches/")) return new Response("{}", { status: 200 });
    return new Response("Not Found", { status: 404 });
  };
  const resA = await deleteChunkFromGitHub(
    { path: validPath, sha: validSha },
    { userId: USER_A, fileId: FILE_1 },
    { fetchImpl: mockGenuineNotFound, cfgOverride: fakeCfg }
  );
  assert.equal(resA.ok, true);
  assert.equal(resA.notFound, true);

  // Case B: DELETE 404 + expired token (branch check returns 401) -> MUST fail (do NOT drop DB index!)
  const mockExpiredToken: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/branches/")) return new Response("Unauthorized", { status: 401 });
    return new Response("Not Found", { status: 404 });
  };
  const resB = await deleteChunkFromGitHub(
    { path: validPath, sha: validSha },
    { userId: USER_A, fileId: FILE_1 },
    { fetchImpl: mockExpiredToken, cfgOverride: fakeCfg }
  );
  assert.equal(resB.ok, false);

  // Case C: DELETE 404 + wrong/inaccessible private repo (branch check returns 404) -> MUST fail!
  const mockInaccessibleRepo: typeof fetch = async () =>
    new Response("Not Found", { status: 404 });
  const resC = await deleteChunkFromGitHub(
    { path: validPath, sha: validSha },
    { userId: USER_A, fileId: FILE_1 },
    { fetchImpl: mockInaccessibleRepo, cfgOverride: fakeCfg }
  );
  assert.equal(resC.ok, false);

  // Case D: inspectGitHubObject returns exists / not_found / error accurately
  const mockExists: typeof fetch = async () =>
    new Response(JSON.stringify({ sha: validSha }), { status: 200 });
  const inspExists = await inspectGitHubObject(validPath, mockExists, fakeCfg);
  assert.deepEqual(inspExists, { status: "exists", sha: validSha });

  const inspMissing = await inspectGitHubObject(
    validPath,
    mockGenuineNotFound,
    fakeCfg
  );
  assert.deepEqual(inspMissing, { status: "not_found" });

  const inspErr = await inspectGitHubObject(
    validPath,
    mockExpiredToken,
    fakeCfg
  );
  assert.equal(inspErr.status, "error");

  console.log("[PASS] 9. GitHub DELETE 404 vs token/repo auth failure disambiguation");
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

  // 1. Valid 200 JSON with code === 0 -> ok
  const okRes = await sendPushDeerMessage(secretKey, "test", "body", {
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: 0, content: { result: ["ok"] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  });
  assert.equal(okRes.ok, true);

  // 2. HTTP 200 with non-JSON HTML (e.g. proxy splash/error page) -> MUST FAIL
  const htmlRes = await sendPushDeerMessage(secretKey, "test", undefined, {
    fetchImpl: async () =>
      new Response("<html><body>Gateway OK</body></html>", { status: 200 }),
  });
  assert.equal(htmlRes.ok, false);
  assert.ok(!htmlRes.error?.includes(secretKey));

  // 3. HTTP 200 with non-zero business code -> MUST FAIL
  const badCodeRes = await sendPushDeerMessage(secretKey, "test", undefined, {
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: 80403, error: "invalid pushkey" }), {
        status: 200,
      }),
  });
  assert.equal(badCodeRes.ok, false);

  // 4. HTTP 200 with JSON missing `code` -> MUST FAIL
  const missingCodeRes = await sendPushDeerMessage(secretKey, "test", undefined, {
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });
  assert.equal(missingCodeRes.ok, false);

  // 5. TimeoutError -> MUST FAIL cleanly without leaking key
  const timeoutRes = await sendPushDeerMessage(secretKey, "test", undefined, {
    fetchImpl: async () => {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    },
  });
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
    "[PASS] 17. Auto-generated 12-char alphanumeric ZIP password & opaque payload.bin entry name"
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
  // 1. Setup admin RSA keypair + regular user DEK
  const { privateKeyPkcs8Bytes } = await generateAdminRSAKeyPair();
  const userRawDek = generateRawDEK();

  // 2. Test client pre-submit self-check (`verifyRotatedVaultMaterial`) for admin & regular user
  const newVaultKey = "NewStrongVaultKey!2026";
  const newVaultSalt = generateVersionedVaultSalt();
  const newKek = await deriveKEK(newVaultKey, newVaultSalt);
  const newDekWrappedUser = await wrapBytesWithKEK(userRawDek, newKek);
  const newAdminPrivateKeyEnc = await wrapBytesWithKEK(
    privateKeyPkcs8Bytes,
    newKek
  );
  const newDekProof = await computeDekProof(userRawDek, newVaultSalt);

  // Valid admin rotation passes
  await verifyRotatedVaultMaterial({
    newVaultKey,
    newVaultSalt,
    expectedRawDek: userRawDek,
    newDekWrappedUser,
    newDekProof,
    expectedAdminPrivBytes: privateKeyPkcs8Bytes,
    newAdminPrivateKeyEnc,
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

  // Admin missing or corrupted newAdminPrivateKeyEnc MUST fail
  await assert.rejects(
    () =>
      verifyRotatedVaultMaterial({
        newVaultKey,
        newVaultSalt,
        expectedRawDek: userRawDek,
        newDekWrappedUser,
        newDekProof,
        expectedAdminPrivBytes: privateKeyPkcs8Bytes,
        newAdminPrivateKeyEnc: null,
      }),
    /缺少重新封装的管理员私钥/
  );

  console.log(
    "[PASS] 20. Pre-submit Vault Key rotation self-check rejects mismatched proof & broken wrapping"
  );
}

async function testEncryptedLockPasswordDoubleEnvelopeAndRotation() {
  const { privateKeyPkcs8Bytes } = await generateAdminRSAKeyPair();
  const rawDek = generateRawDEK();
  const lockPassword = "2580"; // minimum 4-char custom lock password
  const lockSalt = generateVersionedVaultSalt();
  const lockKek = await deriveKEK(lockPassword, lockSalt);

  const clientDekWrappedLock = await wrapBytesWithKEK(rawDek, lockKek);
  const clientAdminWrappedLock = await wrapBytesWithKEK(
    privateKeyPkcs8Bytes,
    lockKek
  );

  // 1. Pre-submit self-check passes for valid admin & regular lock wrapping
  await verifyLockPasswordMaterial({
    lockPassword,
    lockSalt,
    expectedRawDek: rawDek,
    dekWrappedLock: clientDekWrappedLock,
    expectedAdminPrivBytes: privateKeyPkcs8Bytes,
    adminPrivateKeyLockEnc: clientAdminWrappedLock,
  });

  // Wrong lock password / mismatched DEK / missing admin key MUST fail self-check
  await assert.rejects(
    () =>
      verifyLockPasswordMaterial({
        lockPassword: "9999",
        lockSalt,
        expectedRawDek: rawDek,
        dekWrappedLock: clientDekWrappedLock,
      }),
    /无法使用锁屏密码解包 DEK/
  );
  await assert.rejects(
    () =>
      verifyLockPasswordMaterial({
        lockPassword,
        lockSalt,
        expectedRawDek: generateRawDEK(),
        dekWrappedLock: clientDekWrappedLock,
      }),
    /原始 DEK 不一致/
  );
  await assert.rejects(
    () =>
      verifyLockPasswordMaterial({
        lockPassword,
        lockSalt,
        expectedRawDek: rawDek,
        dekWrappedLock: clientDekWrappedLock,
        expectedAdminPrivBytes: privateKeyPkcs8Bytes,
        adminPrivateKeyLockEnc: null,
      }),
    /缺少重新封装的管理员私钥/
  );

  // 2. Server-side scrypt hash + double-layer AES-GCM encryption protects 4-char PIN from offline DB dump brute-force
  const lockHash = await hashPasswordAsync(lockPassword);
  assert.ok(lockHash.startsWith("scrypt:"));
  assert.equal(await verifyPasswordAsync(lockPassword, lockHash), true);
  assert.equal(await verifyPasswordAsync("0000", lockHash), false);

  const keyV1 = "1".repeat(64);
  const keyV2 = "2".repeat(64);
  const envV1 = { nodeEnv: "production", serverDataKey: keyV1, serverDataKeyId: "data-v1" };
  const envRotate = {
    nodeEnv: "production",
    serverDataKey: keyV2,
    serverDataKeyId: "data-v2",
    serverDataKeyPrevious: keyV1,
    serverDataKeyPreviousId: "data-v1",
  };
  const envV2Only = { nodeEnv: "production", serverDataKey: keyV2, serverDataKeyId: "data-v2" };

  const serverEncDekLock = encryptWithServerKey(clientDekWrappedLock, envV1);
  const serverEncAdminLock = encryptWithServerKey(clientAdminWrappedLock, envV1);
  assert.ok(serverEncDekLock.startsWith("v2:data-v1:"));

  // 3. Server key rotation engine rotates BOTH pushdeerKeyEnc AND lock-wrapped DEK / admin key!
  const rows = [
    {
      id: USER_A,
      username: "admin",
      pushdeerKeyEnc: encryptWithServerKey("PDU_ADMIN_KEY", envV1),
      dekWrappedLockEnc: serverEncDekLock,
      adminPrivateKeyLockEnc: serverEncAdminLock,
    },
  ];

  const rot = await runServerKeyRotationEngine(
    {
      fetchAllRows: async () => rows.map((r) => ({ ...r })),
      compareAndSwap: async (id, expectedPush, nextPush, extra) => {
        const target = rows.find((r) => r.id === id);
        if (!target || target.pushdeerKeyEnc !== expectedPush) return false;
        if (target.dekWrappedLockEnc !== extra?.expectedDekWrappedLockEnc) return false;
        if (target.adminPrivateKeyLockEnc !== extra?.expectedAdminPrivateKeyLockEnc) return false;
        target.pushdeerKeyEnc = nextPush;
        target.dekWrappedLockEnc = extra?.newDekWrappedLockEnc ?? "";
        target.adminPrivateKeyLockEnc = extra?.newAdminPrivateKeyLockEnc ?? "";
        return true;
      },
    },
    { env: envRotate, maxPasses: 2 }
  );
  assert.equal(rot.rotatedCount, 1);
  assert.equal(decryptWithServerKey(rows[0].dekWrappedLockEnc, envV2Only), clientDekWrappedLock);
  assert.equal(decryptWithServerKey(rows[0].adminPrivateKeyLockEnc, envV2Only), clientAdminWrappedLock);

  // Full end-to-end unwrap after server key rotation recovers exact DEK!
  const recoveredDek = await unwrapBytesWithKEK(
    decryptWithServerKey(rows[0].dekWrappedLockEnc, envV2Only),
    await deriveKEK(lockPassword, lockSalt)
  );
  assert.deepEqual(recoveredDek, rawDek);

  console.log(
    "[PASS] 21. Encrypted 4+ char lock password double-envelope, self-check & server key rotation"
  );
}

async function testBotIdRoutesTrustedDeviceAndSuspiciousAlert() {
  // 1. BotID protected routes must cover public auth mutation endpoints and exclude cron endpoints
  const routeKeys = PROTECTED_BOTID_ROUTES.map((r) => `${r.method}:${r.path}`);
  assert.ok(routeKeys.includes("POST:/api/auth/login-init"));
  assert.ok(routeKeys.includes("POST:/api/auth/login-verify"));
  assert.ok(routeKeys.includes("POST:/api/auth/register"));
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

  const warnRes = await sendSuspiciousLoginAlertViaPushDeer(
    "PDU_TEST_KEY",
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

  const tripRes = await sendSuspiciousLoginAlertViaPushDeer(
    "PDU_TEST_KEY",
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
  const advPush = await sendReminderAlertViaPushDeer(
    "PDU_TEST",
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

async function main() {
  await testGitHubStoragePathValidation();
  await testProdAdminCredentialsGuard();
  await testSessionTokenSecurity();
  await testAsyncPasswordHashing();
  await testTransportEnvelopeAndAadBinding();
  await testDualKeyEnvelopeAndNonExtractableKeys();
  await testTtlExpirationHelpers();
  await testTrustedProxyAndIngressLimit();
  await testGitHub404DisambiguationAndInspect();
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
  await testEncryptedLockPasswordDoubleEnvelopeAndRotation();
  await testBotIdRoutesTrustedDeviceAndSuspiciousAlert();
  await testTotpRfc6238AndOtpAuthAndAad();
  await testReminderSchedulingLunarRepeatAdvanceAndAad();
  console.log("\nALL 24 SECURITY TEST SUITES PASSED!");
}

main().catch((err) => {
  console.error("SECURITY TEST FAILED:", err);
  process.exit(1);
});
