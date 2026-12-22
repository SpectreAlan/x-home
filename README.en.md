# xHome — iOS-Style Strict Zero-Knowledge Encrypted Personal Workspace

<p align="left">
  <a href="./README.md">简体中文</a> | <strong>English</strong>
</p>

A serverless, zero-cost, **strict zero-knowledge** end-to-end encrypted personal workspace built with **Next.js 15 (App Router)**, **Neon Postgres (Vercel Free Tier)**, **Cloudflare R2 Object Storage (10 GB Free + Zero Egress)**, **Pluggable Multi-Channel Push 2FA (PushDeer / Bark / ntfy / Telegram Bot / Email via Resend)**, and **Vercel BotID**.

---

## Core Modules

- **Home Dashboard (`/`)**: Instant global in-memory search, quick stats cards, monthly reminder calendar widget, today's to-do widget (one-click complete / advance to next recurring cycle), and pinned shortcuts (Notes / Bookmarks / 2FA Tokens / Files).
- **Encrypted Notes (`/notes`)**: Color tags, pinning, custom self-destruct TTL, clipboard screenshot paste, and multi-file attachments (client-side AES-256 encrypted and uploaded to Cloudflare R2; deleting a note atomically purges all attached files).
- **Bookmark & Password Vault (`/bookmarks`)**: Encrypted storage for URLs, usernames, passwords, notes, built-in strong password generator, plus optional embedded **2FA TOTP live codes** with one-click copy.
- **Standalone 2FA Authenticator (`/totp`)**: Pure browser-side RFC 6238 TOTP generator via Web Crypto (SHA1 / SHA256 / SHA512, 6/8 digits, custom periods); supports manual entry, `otpauth://` URI paste, and offline QR code image/screenshot decoding via Canvas + `jsQR` (images never leave your browser).
- **Reminders (`/reminders`)**: Supports one-time / daily / weekly / monthly / yearly (Gregorian & **Chinese Lunar calendar**) / custom day intervals, custom advance alerts (minutes/hours/days), in-app iOS banners + Web Audio chime + browser notifications + offline Cron multi-channel push delivery (default channel first with automatic fallback, atomic CAS deduplication prevents duplicate pushes across open tabs and Cron).
- **Encrypted File Backup (`/files`)**: Auto-generates an unbiased 12-character random alphanumeric password in the browser, packages files into WinZip **AES-256 encrypted ZIPs** (internal entry name obfuscated as `payload.dat`), and uploads in 2.2 MB chunks over encrypted API transport to Cloudflare R2; supports one-click in-browser decryption & download and TTL auto-destruction with immediate space reclamation.
- **Security & Settings (`/settings`)**: **Chinese / English i18n (switchable on Login & Register, persisted per user in PostgreSQL `users.locale`, automatically applied after login across devices)**, server-synchronized inactivity auto-lock (1–1440 min; resets on activity and keeps wall-clock timing in background tabs), floating one-click manual lock, theme switcher, **username change (30-day cooldown)**, password change, **pluggable multi-channel push management (PushDeer, Bark, ntfy, Telegram Bot, and Email via Resend; supports email registration & email sign-in)**, and online personal Vault Key rotation.
- **Strict Zero-Knowledge Admin Console (`/admin`)**: Retains **only** registration channel toggle, **configurable regular-user storage quota (default `100 MB`; unlimited for admins)**, user enable/disable, cascade account deletion (purges DB rows & Cloudflare R2 chunks), and per-user record count & storage quota statistics — **zero admin key escrow or cross-user decryption backdoors**.

---

## System Architecture

### Layered Architecture Diagram

```mermaid
flowchart TB
  subgraph Client["Browser Client (In-Memory Zero-Knowledge Zone)"]
    UI["iOS-Style UI · App Router<br/>(Home / Notes / Bookmarks / 2FA / Reminders / Files / Settings / Admin)"]
    Store["VaultDataProvider<br/>In-Memory SWR Cache (Instantly Wiped on Lock/Logout)"]
    Vault["VaultProvider & Web Crypto<br/>PBKDF2-SHA256(600k) · AES-256-GCM · RFC 6238 · zip.js AES-256"]
    TransportC["api-client.ts<br/>Ephemeral ECDH P-256 + HKDF + AES-256-GCM Transport"]
    BotIdC["Vercel BotID Invisible Client Challenge"]
  end

  subgraph Edge["Vercel Edge / Serverless API Gateway"]
    MW["middleware.ts<br/>Edge Fast Session Route Guard"]
    GW["withEncryptedApi (api-wrapper.ts)<br/>Origin Check → BotID → Rate Limit → Envelope Validation<br/>→ Live Session Check → ECDH Decrypt & Nonce Anti-Replay → Lock/Idle Gate"]
    APIs["Vault & Auth Route Handlers<br/>Strictly Bound to session.uid"]
    Cron["/api/cron/cleanup<br/>TTL Physical Purge · Outbox Drainer · Offline Reminder Dispatch"]
  end

  subgraph Infra["External Infrastructure (Free Tier)"]
    PG[("Neon PostgreSQL<br/>Ciphertexts / Hashes / Sessions / Outbox")]
    GH[("Cloudflare R2 Bucket<br/>AES-256 Encrypted ZIP Chunks Only")]
    PD["Pluggable Multi-Channel Push<br/>PushDeer / Bark / ntfy / Telegram<br/>Login 2FA OTP / Security Alerts / Reminders"]
  end

  UI <--> Store
  Store <--> Vault
  Vault <--> TransportC
  TransportC -- "Encrypted Envelope + BotID Header" --> GW
  BotIdC -.-> TransportC
  MW --> UI
  GW --> APIs
  APIs <--> PG
  APIs <--> GH
  APIs --> PD
  Cron <--> PG
  Cron --> GH
  Cron --> PD
```

### Project Directory Layout

```text
src/
├── app/
│   ├── layout.tsx                    # Root layout: AntiDebugGuard → Theme → Toast → Confirm → Vault → VaultData
│   ├── page.tsx                      # Home dashboard (global in-memory search, calendar/today widgets, pinned items)
│   ├── login/ & register/            # 3-factor login (Password + Multi-Channel OTP Selection + Vault Key) & registration
│   ├── notes/ bookmarks/ totp/       # Encrypted notes (with attachments), bookmark vault, 2FA authenticator
│   ├── reminders/ files/             # Reminders (Gregorian/Lunar + advance alerts), encrypted file backup
│   ├── settings/ admin/              # Security settings (multi-channel push manager) & strict zero-knowledge admin console
│   └── api/
│       ├── handshake/                # Serves server ECDH P-256 transport public key
│       ├── auth/                     # login-init / login-verify / register / logout / me / lock-state / update-settings / test-push / public-config
│       ├── notes/ bookmarks/ totp/   # Vault CRUD (strict single-owner isolation + transactional quota locks)
│       ├── reminders/                # Reminder CRUD + cycle advancement + atomic CAS multi-channel push trigger
│       ├── files/                    # upload-chunk / finalize / download-chunk / list-update-delete
│       ├── admin/                    # Strict zero-knowledge admin API (toggle/disable/cascade-delete/quotas only)
│       └── cron/cleanup/             # Scheduled cleanup (GitHub Actions every 10m + Vercel Cron fallback)
├── components/
│   ├── providers/
│   │   ├── VaultProvider.tsx         # Session state, non-extractable CryptoKey in RAM, auto-lock timer & heartbeat
│   │   ├── VaultDataProvider.tsx     # In-memory SWR store (skeleton on first load, instant switch + silent revalidate)
│   │   └── ConfirmProvider.tsx       # Global iOS frosted-glass delete confirmation modal
│   ├── ui/                           # VaultLockOverlay / ReminderWatcher / TotpCodeDisplay / IosModal, etc.
│   └── security/AntiDebugGuard.tsx   # Production anti-DevTools & auto-lock guard
├── db/
│   ├── schema.ts & sync.ts           # Drizzle PostgreSQL schema & idempotent DDL
│   ├── push.ts & seed.ts             # Schema sync & initial admin bootstrap scripts
│   └── rotate-server-key.ts          # Zero-downtime v2:<kid> server data key rotation script
└── lib/
    ├── api-wrapper.ts                # Unified encrypted API gateway (auth / BotID / rate-limit / replay / lock gate)
    ├── push/                         # Pluggable multi-channel push (PushDeer / Bark / ntfy / Telegram) + SSRF guard + failover
    ├── crypto/
    │   ├── vault.ts                  # Zero-knowledge envelope crypto (PBKDF2 600k / DEK / salt-bound Proof / v2 AAD)
    │   ├── transport-shared.ts       # Shared ECDH + HKDF + AES-GCM transport encryption primitives
    │   ├── transport-server.ts       # Pre-DB envelope validation, ECDH decrypt & PostgreSQL used_nonces anti-replay
    │   ├── server-crypto.ts          # Async scrypt concurrency semaphore, v2:<kid> keyring, v2s salted Proof verify
    │   ├── file-crypto.ts            # Unbiased 12-char password generator & WinZip AES-256 opaque ZIP crypto
    │   └── totp.ts                   # RFC 6238 browser-local TOTP engine & otpauth:// URI parser
    ├── session.ts                    # HttpOnly session cookie & domain-separated trusted-device HMAC-SHA256 cookies
    ├── rate-limit.ts                 # In-memory burst guard, atomic PG shared ingress limiter & trusted proxy IP parser
    ├── file-deletion.ts & cleanup.ts # Transactional Outbox purge, 3-state ref guard, lease recovery & offline push
    └── r2-storage.ts                 # Zero-dependency Cloudflare R2 S3 SigV4 client, 404 bucket disambiguation & path traversal guard
```

---

## Encryption Architecture & Security Model

xHome implements **4-layer defense-in-depth encryption** with **strict zero-knowledge single-envelope isolation**:

### Layer 1: End-to-End Application Transport Encryption (Anti-Sniffing / Anti-Replay / Anti-Tamper)
- Except for public-key handshake (`GET /api/handshake`) and Cron cleanup, **no plaintext JSON is ever sent in API request or response bodies**.
- Every API call generates a **fresh ephemeral ECDH P-256 keypair** in the browser, derives a shared secret with the server's transport public key, and runs `HKDF-SHA256` (salted with a 16-byte random `nonce`) to produce two direction-separated 256-bit keys:
  - `reqKey` (`info = "xhome-transport-req-v2"`): encrypts the request payload;
  - `resKey` (`info = "xhome-transport-res-v2"`): encrypts the corresponding response payload.
- **Cross-Endpoint Anti-Replay**: AES-256-GCM AAD binds `${METHOD}|${PATHNAME}|${TS}|${NONCE}` within a ±120s window. Nonces are persisted to PostgreSQL `used_nonces` **only after authenticated decryption succeeds**, preventing both cross-instance replay and junk-packet DB pollution.

### Layer 2: Strict Zero-Knowledge Single-Envelope Data Encryption

```mermaid
flowchart LR
  VK["User Personal Vault Key<br/>(Never Leaves Browser)"] -->|"PBKDF2-SHA256<br/>600,000 iters + 16B Salt"| KEK["KEK (256-bit)<br/>Unwraps DEK Only"]
  DEK["Random 256-bit DEK<br/>(WebCrypto extractable=false)"] -->|"AES-256-GCM Wrap"| WDEK[("users.dek_wrapped_user<br/>Sole DEK Copy in DB")]
  KEK -.->|"Wrap / Unwrap"| WDEK
  DEK -->|"AES-256-GCM<br/>v2 AAD = recordType:userId:recordId"| REC[("notes / bookmarks / totp_entries<br/>reminders / files Ciphertexts")]
  DEK -->|"SHA-256(v2:vaultSalt:rawDek)"| PROOF["Client dekProof"]
  PROOF -->|"Server Per-User Salted Re-Hash"| SPROOF[("users.dek_proof_hash<br/>v2s:<salt>:<sha256>")]
```

1. **Zero Admin Escrow**: No admin public key, admin private key escrow column, or cross-user unwrapping exists anywhere in the database or codebase. Every user's random 256-bit `DEK` is wrapped **exclusively** by their own personal Vault Key (600,000-iteration PBKDF2-SHA256) in `users.dek_wrapped_user`.
2. **Mandatory `v2:` Record AAD Binding**: Every vault record is encrypted with AAD `xhome-rec-v2:${recordType}:${userId}:${recordId}`. Decryption strictly rejects any ciphertext without the `v2:` prefix, blocking ciphertext downgrade and cross-record/cross-table/cross-user swapping.
3. **Rotatable, Replay-Proof `v2s:` Unlock Proof**: Clients compute `dekProof = SHA-256("xhome-dek-proof-v2:" + vaultSalt + ":" + rawDek)`; the server re-hashes it with a random 16-byte salt into `v2s:<salt>:<digest>`. Rotating Vault Key generates a new `vaultSalt` and bumps `credential_version`, instantly invalidating old proofs and other sessions.
4. **Pure In-Memory Lifecycle**: The unwrapped `DEK` is imported as `extractable: false`, raw key bytes are zeroed via `.fill(0)` in `finally` blocks, and the SWR cache (`VaultDataProvider`) stays strictly in React memory — wiped immediately upon lock or logout.

### Layer 3: Encrypted File Storage (Client-Side AES-256 ZIP + Transactional Outbox)
- **Encryption**: Files (including note attachments & pasted screenshots) are compressed in the browser with an unbiased rejection-sampled **12-char random alphanumeric password** ($62^{12}$ keyspace) into a WinZip **AES-256 encrypted ZIP**. Internal ZIP filenames are fixed to `payload.dat` so Cloudflare R2 never sees original filenames or file contents.
- **Ownership & Zero-Orphan Purge**: Object keys strictly follow `xhome-files/<userId>/<fileId>-<128bitNonce>.zip(.partN)`. File deletions, note deletions, account deletions, and TTL expirations atomically delete DB rows and enqueue `pending_storage_deletions` (Transactional Outbox) inside a single PostgreSQL `DELETE ... RETURNING` statement, drained immediately and via Cron with 3-state reference protection (`live` / `deleting` / `none`) and R2 bucket `HEAD` access disambiguation.
- **Safe Attachment Handling**: Inline preview explicitly blocks `.svg` / `image/svg+xml`, and active MIME types (`text/html`, `image/svg+xml`, `text/javascript`, `text/xml`, etc.) are downgraded to `application/octet-stream`.

### Layer 4: Authentication, Anti-Stuffing & Lock-Screen Gate
- **Three-Factor Login**:
  1. Username + Password (async `scrypt` with concurrency semaphore + constant-time dummy `scrypt` for nonexistent usernames to mitigate timing enumeration);
  2. Multi-channel 6-digit OTP (PushDeer / Bark / ntfy / Telegram Bot; users with multiple configured channels freely choose one at login; HMAC-SHA256 stored, 5-minute TTL, max 5 attempts, bound to `credential_version`; custom endpoints enforce HTTPS + public DNS IP checks against SSRF);
  3. Local Vault Key decryption + server-verified `dekProof` via `/api/auth/lock-state` (until unlocked, all vault & admin endpoints return `HTTP 423`).
- **Four-Layer Brute-Force Defense**:
  1. **Vercel BotID**: Enforced pre-decrypt and pre-DB on `/api/auth/login-init`, `/api/auth/login-verify`, `/api/auth/register`, and `/api/auth/test-push`;
  2. **Multi-Dimensional Atomic Rate Limits**: In-memory burst limiter + PostgreSQL atomic shared ingress budgets + `(IP, username)` pair limits;
  3. **Account Circuit Breaker + Trusted Device Bypass**: 15 failed attempts in 15 minutes trips a circuit breaker for untrusted devices (stopping distributed random-IP stuffing), while the owner's domain-separated `xhome_trusted_device` cookie (bound to `uid + credential_version`) bypasses lockout on an isolated quota bucket;
  4. **Real-Time Security Alerts**: Throttled asynchronous alerts with masked source IPs on repeated login failures (default channel first with automatic fallback).
- **Unified Vault Key Lock Screen**: Supports one-click floating lock and server-synced inactivity countdown (resets on real user interaction and continues timing in background tabs). Unlocking is serialized under per-session burst limiting + PostgreSQL `user-sec` advisory lock; 3 failed attempts immediately revoke the session and redirect silently to `/login`.

---

## Threat Model & Security Boundaries

| Threat Scenario | Other Users' Core Data (Notes / Passwords / 2FA / Reminder Notes / Files) | Notes |
| :--- | :--- | :--- |
| Leaked source code + DB backup + ALL admin credentials (incl. Admin Vault Key) | **Unbreakable** | Zero admin escrow keys; zero cross-user APIs |
| Offline leak of source code + DB backup + ALL Vercel env vars | **Core vault data unbreakable** | Reminder titles (`reminders.push_title_enc`) are server-key encrypted to support offline Cron alerts, so only reminder titles & push channel configs are exposed in this scenario |
| Attacker compromises Vercel / GitHub account and deploys malicious frontend JS | Historical offline users remain safe; **future online users entering their Vault Key can be intercepted** | Inherent physical boundary of all web-based E2EE apps; always enable 2FA on GitHub & Vercel and remove `ADMIN_INIT_*` env vars after bootstrap |

---

## Quick Deployment Guide (Vercel Free Tier)

> **Prerequisite**: Always initialize on a **fresh empty PostgreSQL database**.

### 1. Configure Environment Variables

Copy [.env.example](./.env.example) to `.env.local` (and configure in Vercel Project Settings → Environment Variables):

| Variable | Required | Description |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | Neon Postgres connection string (auto-injected by Vercel Marketplace; falls back to `POSTGRES_URL`) |
| `SERVER_MASTER_KEY` | Yes | Server master secret (`openssl rand -hex 32`); derives session/data/transport keys if domain keys are unset |
| `SERVER_SESSION_SECRET` / `SERVER_DATA_KEY` / `SERVER_DATA_KEY_ID` / `SERVER_OTP_SECRET` / `SERVER_TRANSPORT_SECRET` | Recommended | Independent domain-separated keys (≥32 chars each; explicit unique `kid` required when `SERVER_DATA_KEY` is set) |
| `CRON_SECRET` | Yes | Bearer secret for `/api/cron/cleanup` (`openssl rand -hex 24`) |
| `ADMIN_USERNAME` | Yes | Admin username (default `xHome`) |
| `ADMIN_INIT_PASSWORD` / `ADMIN_INIT_VAULT_KEY` / `ADMIN_INIT_PUSHKEY` | Initial only | Initial admin credentials (password & Vault Key ≥12 chars and distinct). **Back up offline and remove from runtime env vars after bootstrap!** |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET_NAME` / `R2_KEY_PREFIX` | Yes | Cloudflare R2 S3-compatible bucket settings (API token with `Object Read & Write` on target bucket; optional `R2_ENDPOINT` for custom/EU endpoints) |
| `PUSHDEER_ENDPOINT` | No | Defaults to `https://api2.pushdeer.com/message/push` |
| `ENABLE_OBFUSCATION` / `NEXT_PUBLIC_DISABLE_ANTIDEBUG` | No | Production enables client obfuscation & anti-DevTools by default |

> **Vercel BotID**: Automatically activated on Vercel (`VERCEL=1`). Enable BotID in **Vercel Dashboard → Firewall → BotID**.

### 2. Initialize Database Schema & Admin Account

```bash
pnpm install
pnpm db:push   # Create all 13 PostgreSQL tables & indexes idempotently
pnpm db:seed   # Bootstrap admin account & initial system config
```

After verifying admin login & unlock, back up your admin credentials offline and remove `ADMIN_INIT_PASSWORD`, `ADMIN_INIT_VAULT_KEY`, and `ADMIN_INIT_PUSHKEY` from Vercel Project Settings and `.env.local` (keep only `ADMIN_USERNAME`).

### 3. Enable 10-Minute TTL Cleanup & Offline Reminder Cron

Add two secrets under your GitHub repository's **Settings → Secrets and variables → Actions**:
- `XHOME_SITE_URL`: Your production URL (e.g. `https://x.vercelpro.com`)
- `CRON_SECRET`: Must match `CRON_SECRET` in Vercel

[.github/workflows/ttl-cleanup.yml](./.github/workflows/ttl-cleanup.yml) triggers `/api/cron/cleanup` every 10 minutes for TTL purging, Cloudflare R2 deletion outbox draining, and offline multi-channel reminder pushes; [vercel.json](./vercel.json) provides a daily fallback schedule.

---

## Development & Operations Commands

```bash
pnpm dev                  # Start local dev server (obfuscation & anti-debug disabled)
pnpm build                # Production build (SourceMaps off, client obfuscation enabled)
pnpm build:plain          # Production build without obfuscation (for build diagnostics)
pnpm test:security        # Run all 24 security & cryptography unit test suites
pnpm test:concurrency     # Run concurrency & fault-injection tests against an isolated test DB
pnpm db:push              # Idempotently create PostgreSQL schema
pnpm db:seed              # Bootstrap initial admin account & config
pnpm db:rotate-server-key # Zero-downtime v2:<kid> server data key rotation & primary-only verification
```
