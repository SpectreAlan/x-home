# xHome — iOS 风格严格零知识个人加密工作空间

<p align="left">
  <strong>简体中文</strong> | <a href="./README.en.md">English</a>
</p>

基于 **Next.js 15 (App Router)** + **Neon Postgres (Vercel 免费版)** + **Cloudflare R2 对象存储（10 GB 免费 + 零出口流量费）** + **多渠道可插拔推送 2FA（PushDeer / Bark / ntfy / Telegram Bot / Email Resend）** + **Vercel BotID** 构建的无独立后端、严格零知识端到端加密个人工作台。

---

## 核心功能模块

- **首页工作台（`/`）**：全局纯内存即时搜索、快捷统计卡片、月度待办日历小组件、当日待办（支持一键完成/推进下轮重复周期）、常用置顶区（便签 / 收藏网站 / 2FA 令牌 / 文件）。
- **工作便签（`/notes`）**：彩色标签分类、置顶、自定义销毁时效（TTL）、支持粘贴剪贴板截图与上传多附件（客户端 AES-256 加密直传 Cloudflare R2，删除便签原子级联清理附件）。
- **收藏网站密码库（`/bookmarks`）**：加密保存网址、账号、密码、备注、强密码生成器、内嵌可选 **2FA TOTP 实时动态码**与一键复制。
- **独立 2FA 令牌验证器（`/totp`）**：纯浏览器端 RFC 6238 Web Crypto 计算（支持 SHA1 / SHA256 / SHA512、6/8 位、自定义周期），支持手动输入、`otpauth://` 链接粘贴与本地 Canvas + `jsQR` 二维码图片/截图离线识别（图片不上传服务器）。
- **提醒事项（`/reminders`）**：支持单次 / 每天 / 每周 / 每月 / 每年（公历 & **农历**）/ 自定义天数重复、自定义分钟/小时/天提前提醒、网页弹窗 + Web Audio 响铃 + 浏览器通知 + 离线定时手机推送（优先默认渠道并自动容灾切换，原子 CAS 去重防多端重复推送）。
- **加密文件备份（`/files`）**：浏览器端自动生成 12 位无偏随机字母数字密码压缩为 WinZip **AES-256 加密 ZIP**（内部条目名匿名化为 `payload.dat`），按 2.2 MB 分片经加密信道上传至 Cloudflare R2 存储桶；支持一键浏览器本地解密下载与时效自动销毁（物理删除即时释放空间）。
- **安全与设置（`/settings`）**：**中英文双语国际化（登录/注册页实时切换，语言偏好写入数据库 `users.locale`，登录后自动按用户配置渲染并支持跨设备同步）**、服务端同步定时自动锁定（1~1440 分钟，按最后一次操作重新倒计时，切后台持续计时）、一键悬浮锁屏、外观主题切换、**账号修改（30 天限改 1 次）**、修改登录密码、**多推送渠道管理（PushDeer / Bark / ntfy / Telegram Bot / Email 新增/编辑/删除/设默认，支持邮箱注册与绑定邮箱登录）**、在线轮换个人数据密钥（Vault Key）。
- **严格零知识管理员控制台（`/admin`）**：仅保留系统注册通道开关、**普通用户存储配额在线调整（默认 `100 MB`，管理员无限制）**、账号启停、级联删号（同步清理数据库与 Cloudflare R2 备份文件）及全站/单用户条数与存储配额统计，**无任何解密或查看其他用户资料的后门**。

---

## 系统架构总览

### 分层架构图

```mermaid
flowchart TB
  subgraph Client["浏览器客户端（纯内存零知识运行区）"]
    UI["iOS 风格 UI · App Router<br/>(首页 / 便签 / 网站 / 2FA / 提醒 / 文件 / 设置 / 管理)"]
    Store["VaultDataProvider<br/>纯内存 SWR 状态缓存（锁屏/退出即清零）"]
    Vault["VaultProvider & Web Crypto<br/>PBKDF2-SHA256(600k) · AES-256-GCM · RFC 6238 · zip.js AES-256"]
    TransportC["api-client.ts<br/>临时 ECDH P-256 + HKDF + AES-256-GCM 传输加密"]
    BotIdC["Vercel BotID 客户端隐形挑战"]
  end

  subgraph Edge["Vercel Edge / Serverless API 网关"]
    MW["middleware.ts<br/>Edge 会话快速路由守卫"]
    GW["withEncryptedApi (api-wrapper.ts)<br/>Origin 校验 → BotID → 限流 → 信封结构校验<br/>→ 会话实时核验 → ECDH 解密 & Nonce 防重放 → 锁屏/超时强拦截"]
    APIs["业务与认证 Route Handlers<br/>严格绑定 session.uid 单用户归属"]
    Cron["/api/cron/cleanup<br/>TTL 物理清理 · 事务性 Outbox 排水 · 离线提醒推送"]
  end

  subgraph Infra["外部基础设施（免费层）"]
    PG[("Neon PostgreSQL<br/>仅存业务密文 / 哈希 / 会话 / Outbox")]
    GH[("Cloudflare R2 存储桶<br/>仅存 AES-256 加密 ZIP 分片")]
    PD["多渠道可插拔推送<br/>PushDeer / Bark / ntfy / Telegram<br/>登录 2FA 验证码 / 异常告警 / 提醒推送"]
  end

  UI <--> Store
  Store <--> Vault
  Vault <--> TransportC
  TransportC -- "全链路加密信封 + BotID Header" --> GW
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

### 目录结构说明

```text
src/
├── app/
│   ├── layout.tsx                    # 根布局：AntiDebugGuard → Theme → Toast → Confirm → Vault → VaultData
│   ├── page.tsx                      # 首页工作台（全局内存搜索、日历/今日待办、置顶常用区）
│   ├── login/ & register/            # 登录（账号密码 + 多渠道自由选择 OTP + Vault Key）与注册页
│   ├── notes/ bookmarks/ totp/       # 加密便签（含附件）、收藏网站密码库、2FA 令牌
│   ├── reminders/ files/             # 提醒事项（含农历/提前提醒）、加密文件备份
│   ├── settings/ admin/              # 安全与设置（含多推送渠道管理）、严格零知识管理员控制台
│   └── api/
│       ├── handshake/                # 下发服务端 ECDH P-256 传输公钥
│       ├── auth/                     # login-init / login-verify / register / logout / me / lock-state / update-settings / test-push / public-config
│       ├── notes/ bookmarks/ totp/   # 业务 CRUD（严格单用户隔离 + 事务性配额锁）
│       ├── reminders/                # 提醒 CRUD + 周期推进 + 多渠道原子 CAS 去重推送触发
│       ├── files/                    # upload-chunk / finalize / download-chunk / list-update-delete
│       ├── admin/                    # 严格零知识管理接口（仅开关/启停/级联删号/配额统计）
│       └── cron/cleanup/             # 定时清理（GitHub Actions 每 10 分钟 + Vercel Cron 兜底）
├── components/
│   ├── providers/
│   │   ├── VaultProvider.tsx         # 身份会话、非导出 CryptoKey 内存管理、自动锁屏倒计时与心跳
│   │   ├── VaultDataProvider.tsx     # 全局纯内存 SWR 状态缓存（首次骨架屏，切页秒开 + 无感刷新）
│   │   └── ConfirmProvider.tsx       # 全局 iOS 毛玻璃删除确认弹窗
│   ├── ui/                           # VaultLockOverlay / ReminderWatcher / TotpCodeDisplay / IosModal 等
│   └── security/AntiDebugGuard.tsx   # 生产环境反控制台调试与自动锁屏触发
├── db/
│   ├── schema.ts & sync.ts           # Drizzle PostgreSQL 表结构与幂等建表 DDL
│   ├── push.ts & seed.ts             # 建表脚本与管理员初始化脚本
│   └── rotate-server-key.ts          # 服务端数据密钥 v2:<kid> 零停机全量轮换脚本
└── lib/
    ├── api-wrapper.ts                # 统一加密 API 网关（鉴权 / BotID / 限流 / 防重放 / 锁屏门禁）
    ├── push/                         # 可插拔多渠道推送（PushDeer / Bark / ntfy / Telegram）+ SSRF 防护 + 容灾回退
    ├── crypto/
    │   ├── vault.ts                  # 零知识信封加密（PBKDF2 600k / DEK / salt 绑定 Proof / v2 AAD）
    │   ├── transport-shared.ts       # 客户端与服务端共享的 ECDH + HKDF + AES-GCM 传输加密
    │   ├── transport-server.ts       # 服务端信封结构预检、ECDH 解密与 PostgreSQL used_nonces 防重放
    │   ├── server-crypto.ts          # 异步 scrypt 并发控制、v2:<kid> 服务端密钥环、v2s 加盐 Proof 校验
    │   ├── file-crypto.ts            # 12 位无偏随机密码生成与 WinZip AES-256 匿名 ZIP 加解密
    │   └── totp.ts                   # RFC 6238 TOTP 本地计算与 otpauth:// 解析
    ├── session.ts                    # HttpOnly 会话 Cookie 与域分离受信任设备 Cookie HMAC-SHA256
    ├── rate-limit.ts                 # 内存突发限流 + PostgreSQL 原子共享入口限流 + 可信代理 IP 提取
    ├── file-deletion.ts & cleanup.ts # 事务性 Outbox 清理、三态引用保护、僵尸分片恢复与离线提醒派发
    └── r2-storage.ts                 # Cloudflare R2 S3 SigV4 零依赖存取、404 存储桶鉴权消歧与路径防穿越校验
```

---

## 加密架构与安全设计详解

xHome 采用 **“四层纵深加密 + 严格零知识单信封隔离”** 架构：

### 第一层：传输层全链路应用加密（防抓包明文 / 防重放 / 防篡改）
- 除握手获取公钥（`GET /api/handshake`）与 Cron 接口外，**所有业务与认证 API 请求体与响应体均无明文 JSON**。
- 每次请求在浏览器内生成**一次性临时 ECDH P-256 密钥对**，与服务端公钥协商共享密钥后，经 `HKDF-SHA256`（绑定 16 字节随机 `nonce`）派生出两把独立的 256-bit 对称密钥：
  - `reqKey`（`info = "xhome-transport-req-v2"`）：加密请求体；
  - `resKey`（`info = "xhome-transport-res-v2"`）：加密对应响应体。
- **防跨接口重放**：AES-256-GCM 的 AAD 严格绑定 `${METHOD}|${PATHNAME}|${TS}|${NONCE}`；时间窗限制 ±120 秒，且在**认证解密成功后**才将 `nonce` 写入内存缓存与 PostgreSQL `used_nonces` 唯一表，既阻断跨实例重放，又避免垃圾请求污染数据库。

### 第二层：严格零知识单信封数据加密（用户数据主权）

```mermaid
flowchart LR
  VK["用户个人数据密钥<br/>Vault Key（永不离端）"] -->|"PBKDF2-SHA256<br/>600,000 次 + 16B 随机盐"| KEK["KEK (256-bit)<br/>仅用于解包 DEK"]
  DEK["随机 256-bit DEK<br/>(WebCrypto extractable=false)"] -->|"AES-256-GCM 封装"| WDEK[("users.dek_wrapped_user<br/>数据库唯一 DEK 副本")]
  KEK -.->|"封装 / 解包"| WDEK
  DEK -->|"AES-256-GCM<br/>v2 AAD = recordType:userId:recordId"| REC[("notes / bookmarks / totp_entries<br/>reminders / files 密文")]
  DEK -->|"SHA-256(v2:vaultSalt:rawDek)"| PROOF["客户端 dekProof"]
  PROOF -->|"服务端随机盐二次哈希"| SPROOF[("users.dek_proof_hash<br/>v2s:<salt>:<sha256>")]
```

1. **零管理员托管**：数据库不存在任何管理员公钥、管理员私钥托管列或跨用户解包逻辑。每个用户的随机 256-bit `DEK` **仅使用该用户本人的 Vault Key（600,000 次 PBKDF2-SHA256）封装**存储在 `users.dek_wrapped_user`。
2. **强制 `v2:` 记录级 AAD 认证**：所有业务记录加密时均强制附带 AAD：`xhome-rec-v2:${recordType}:${userId}:${recordId}`，解密端拒绝任何非 `v2:` 前缀的历史或降级密文，杜绝数据库管理员/攻击者篡改或跨记录、跨表、跨用户调换密文。
3. **可轮换且防备份重放的 `v2s:` 解锁证明**：客户端解包 DEK 后计算 `dekProof = SHA-256("xhome-dek-proof-v2:" + vaultSalt + ":" + rawDek)`；服务端再加 16 字节随机盐二次哈希存为 `v2s:<salt>:<digest>`。轮换 Vault Key 时同步更换 `vaultSalt` 与 `credential_version`，旧证明立即失效且注销其他设备会话。
4. **纯内存零落盘**：解包后的 `DEK` 以 `extractable: false` 导入 Web Crypto，原始字节在 `finally` 块中 `.fill(0)` 清零；业务缓存（`VaultDataProvider`）仅驻留内存，锁屏或退出立即销毁。

### 第三层：加密文件备份（浏览器端双重加密 + 事务性清理）
- **加密**：文件（含便签附件与粘贴截图）在浏览器端使用拒绝采样生成的 **12 位无偏随机字母数字密码**（$62^{12}$ 空间）打包为 WinZip **AES-256 加密 ZIP**；ZIP 内部文件名统一写死为 `payload.dat`，真实文件名与解压密码仅存放在 DEK 加密的数据库记录内，Cloudflare R2 中不暴露任何文件名或内容明文。
- **防穿越与防残留**：对象键严格规范为 `xhome-files/<userId>/<fileId>-<128bitNonce>.zip(.partN)`，上传/下载/删除均校验路径归属；删除文件、删除含附件便签、删除账号或 TTL 过期均在单条 PostgreSQL `DELETE ... RETURNING` 事务中原子写入 `pending_storage_deletions`（Transactional Outbox），由即时排水 + Cron 结合三态引用检查（`live` / `deleting` / `none`）和 R2 存储桶 `HEAD` 可达性校验确保零残留且零误删。
- **前端预览安全**：便签内联预览拦截 `.svg` / `image/svg+xml`，并对 `text/html`、`image/svg+xml`、`text/javascript` 等可脚本化 MIME 强制降级为 `application/octet-stream`。

### 第四层：认证、防撞库与锁屏门禁
- **三因素登录**：
  1. 账号密码（异步 `scrypt` 校验 + 并发信号量保护 + 不存在用户恒定时间 dummy `scrypt` 防计时枚举）；
  2. 多渠道 6 位动态验证码（支持 PushDeer / Bark / ntfy / Telegram Bot；配置多个渠道时登录可自由选择，HMAC-SHA256 存库，5 分钟有效，最多 5 次尝试，绑定 `credential_version`；所有自定义服务器强制 HTTPS + DNS 公网 IP 校验防 SSRF）；
  3. 本地输入 Vault Key 解包 DEK 并提交 `dekProof` 通过服务端 `/api/auth/lock-state` 核验后，服务端会话才从锁定态切换为解锁态（解锁前任何业务与管理接口均硬拦截返回 `HTTP 423`）。
- **防脚本撞库四重防线**：
  1. **Vercel BotID**：`/api/auth/login-init`、`/api/auth/login-verify`、`/api/auth/register`、`/api/auth/test-push` 在解密与写库前先执行无感机器人拦截；
  2. **多维度原子限流**：内存突发限流 + PostgreSQL 原子共享入口限流（单 IP 优先判断，全局超额零写库）+ `(IP, 账号)` 组合限流；
  3. **账号级失败熔断 + 受信任设备免锁**：15 分钟内连续失败 15 次自动熔断陌生设备（防随机 IP 分布式撞库）；成功登录签发的域分离 `xhome_trusted_device` Cookie（绑定 `uid + credential_version`）可豁免熔断并隔离配额池，避免误伤机主；
  4. **异常登录实时告警**：连续失败达到阈值后异步推送脱敏 IP 告警通知（优先默认渠道并自动容灾切换）。
- **统一 Vault Key 锁屏**：支持一键悬浮锁屏与服务端同步的空闲倒计时自动锁屏（支持点击/滚轮/键盘/容器滚动重置计时，切后台持续计时）；锁屏解锁受单会话限流 + `user-sec` 串行事务锁保护，连续 3 次输错立即吊销会话并静默跳转登录页。

---

## 安全边界说明（透明披露）

| 威胁场景 | 普通用户核心数据（便签/密码/2FA/提醒备注/文件） | 备注 |
| :--- | :--- | :--- |
| 仅泄露源码 + 数据库备份 + 管理员账号/密码/Vault Key | **不可破解** | 无管理员托管密钥，零跨用户接口 |
| 离线泄露源码 + 数据库备份 + Vercel 全部环境变量 | **核心业务数据不可破解** | 提醒标题 `reminders.push_title_enc` 为支持离线 Cron 推送采用服务端密钥加密，此场景下仅提醒标题与推送渠道配置可被解出 |
| 攻击者接管 Vercel / GitHub 账号并篡改线上前端代码 | 历史未登录用户数据仍不可破解；**后续在线输入 Vault Key 的用户会被恶意前端截获** | 所有 Web 端加密应用的固有物理边界；请务必为 GitHub 与 Vercel 账号开启 2FA，并在初始化后删除运行环境中的 `ADMIN_INIT_*` 临时密钥 |

---

## 快速部署指南（Vercel 全免费方案）

> **初始化前提**：首次部署请使用**全新空库**执行建表与初始化。

### 1. 配置环境变量

复制 [.env.example](./.env.example) 为本地 `.env.local`，并在 Vercel Project Settings → Environment Variables 中配置：

| 变量名 | 必填 | 说明 |
| :--- | :---: | :--- |
| `DATABASE_URL` | 是 | Neon Postgres 连接串（Vercel Marketplace 添加 Neon 后自动注入，亦兼容 `POSTGRES_URL`） |
| `SERVER_MASTER_KEY` | 是 | 服务端主密钥（`openssl rand -hex 32`）；未单独配置域密钥时派生用于会话/数据/传输三域 |
| `SERVER_SESSION_SECRET` / `SERVER_DATA_KEY` / `SERVER_DATA_KEY_ID` / `SERVER_OTP_SECRET` / `SERVER_TRANSPORT_SECRET` | 推荐 | 生产环境按域独立隔离密钥（各 ≥32 位；配置 `SERVER_DATA_KEY` 后需显式指定唯一 `kid`） |
| `CRON_SECRET` | 是 | `/api/cron/cleanup` Bearer 鉴权密钥（`openssl rand -hex 24`） |
| `ADMIN_USERNAME` | 是 | 管理员用户名（默认 `xHome`） |
| `ADMIN_INIT_PASSWORD` / `ADMIN_INIT_VAULT_KEY` / `ADMIN_INIT_PUSHKEY` | 仅首次 | 管理员初始化凭证（密码与 Vault Key 均 ≥12 位且互不相同）。**初始化完成后请离线备份并从线上环境变量删除！** |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET_NAME` / `R2_KEY_PREFIX` | 是 | Cloudflare R2 对象存储配置（S3 兼容 API 令牌，需目标桶 `Object Read & Write` 权限；可选 `R2_ENDPOINT` 指定自定义/EU 端点） |
| `PUSHDEER_ENDPOINT` | 否 | 默认 `https://api2.pushdeer.com/message/push` |
| `ENABLE_OBFUSCATION` / `NEXT_PUBLIC_DISABLE_ANTIDEBUG` | 否 | 生产默认开启前端混淆与反调试保护 |

> **Vercel BotID**：部署至 Vercel（`VERCEL=1`）时自动启用，请在 Vercel Dashboard → **Firewall → BotID** 中开启项目级 BotID 开关。

### 2. 初始化数据库与管理员账号

```bash
pnpm install
pnpm db:push   # 在空库创建全部 13 张表与索引
pnpm db:seed   # 按环境变量初始化管理员账号与系统配置
```

初始化并验证管理员登录解锁正常后，请立即将管理员登录密码与 Vault Key 离线备份，然后从 Vercel Project Settings 与 `.env.local` 中移除 `ADMIN_INIT_PASSWORD`、`ADMIN_INIT_VAULT_KEY`、`ADMIN_INIT_PUSHKEY`（仅保留 `ADMIN_USERNAME`）。

### 3. 开启每 10 分钟定时清理与离线提醒推送

在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加：
- `XHOME_SITE_URL`：你的线上域名（如 `https://x.vercelpro.com`）
- `CRON_SECRET`：与 Vercel 中一致的 `CRON_SECRET`

内置工作流 [.github/workflows/ttl-cleanup.yml](./.github/workflows/ttl-cleanup.yml) 将每 10 分钟自动调用 `/api/cron/cleanup` 执行 TTL 物理清理、Cloudflare R2 删除重试队列排水与离线提醒多渠道推送；[vercel.json](./vercel.json) 同时保留每日凌晨兜底 Cron。

---

## 常用开发与运维命令

```bash
pnpm dev                  # 启动本地开发服务器（不启用混淆与反调试）
pnpm build                # 生产构建（关闭 SourceMap，默认启用客户端代码混淆）
pnpm build:plain          # 无混淆生产构建（用于排查构建问题）
pnpm test:security        # 运行全部 24 组安全与密码学单元测试
pnpm test:concurrency     # 针对独立测试 PostgreSQL 运行并发与故障注入测试
pnpm db:push              # 幂等创建 PostgreSQL 表结构
pnpm db:seed              # 初始化管理员账号与系统配置
pnpm db:rotate-server-key # 服务端 v2:<kid> 数据密钥零停机全量轮换与独立主密钥核验
```
