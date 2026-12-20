# xHome — iOS 风格个人加密工作空间

基于 **Next.js 15 (App Router)** + **Neon Postgres (Vercel 免费版)** + **GitHub API 文件存储** + **PushDeer 二次验证** 构建的无后端全免费个人主页。

## 核心特性

- **强制三因素登录 + PushDeer 2FA**：未登录自动拦截至登录页；登录需依次通过「账号密码 + PushDeer 6 位动态验证码 + 个人数据密钥（DEK Proof 服务端核验）」，未完成个人密钥核验前服务端会话保持锁定（所有业务与管理接口均返回 `HTTP 423`）。
- **端到端数据库加密（双钥匙信封加密）**：所有便签、收藏网站（网址/用户名/密码）、文件元数据在浏览器端 AES-256-GCM 加密后入库，数据库导出备份完全不可读；同时管理员 `xHome` 登录并解锁私钥后可完整管理所有用户资料。
- **全链路接口加密**：采用无状态临时 ECDH (P-256) + HKDF-SHA256 + AES-256-GCM 应用层加密，请求体与响应体均无明文传输，带时间戳与 Nonce 防重放。
- **浏览器端压缩加密文件备份**：上传前在本地打成 WinZip **AES-256 加密 ZIP**（用户输入密码），按需分片直传至 GitHub 仓库（`SpectreAlan/images`）。
- **时效自动销毁（TTL）**：所有便签/网站/文件均支持永久 / 5分钟 / 30分钟 / 2小时 / 24小时 / 7天 / 30天 / 自定义，结合「查询隔离 + 惰性即时清理 + GitHub Actions 每 10 分钟定时清理」自动物理删除。
- **管理员控制台 (`xHome`)**：支持全局开关注册通道、管理用户状态、查看/管理任意用户资料、删除账号并级联清空数据库与 GitHub 仓库备份文件。
- **iOS 风格全端兼容 + 生产混淆加固**：支持 PC 侧边栏工作台与手机端底部 TabBar / Bottom Sheet / PWA 主屏幕安装；生产构建默认关闭 SourceMap 并启用客户端代码混淆与反控制台调试保护。

---

## 快速部署指南（Vercel 全免费方案）

### 1. 准备环境变量

参考 [.env.example](./.env.example) 在本地 `.env.local` 或 Vercel Project Settings → Environment Variables 中配置：

| 变量名 | 说明 |
| :--- | :--- |
| `DATABASE_URL` | Vercel Marketplace 添加 **Neon Postgres** 免费版后自动注入（支持 `DATABASE_URL` 或 `POSTGRES_URL`） |
| `SERVER_MASTER_KEY` | 服务端主密钥，运行 `openssl rand -hex 32` 生成 |
| `CRON_SECRET` | 定时清理接口密钥，运行 `openssl rand -hex 24` 生成 |
| `ADMIN_USERNAME` | 默认 `xHome` |
| `ADMIN_INIT_PASSWORD` | 管理员 `xHome` 初始登录密码 |
| `ADMIN_INIT_VAULT_KEY` | 管理员 `xHome` 初始个人数据密钥（**请务必妥善保存**） |
| `ADMIN_INIT_PUSHKEY` | 管理员 `xHome` 绑定的 PushDeer PushKey |
| `GITHUB_STORAGE_TOKEN` | GitHub Fine-grained PAT（授予 `SpectreAlan/images` 的 `Contents: Read and write` 权限） |
| `GITHUB_STORAGE_OWNER` | 默认 `SpectreAlan` |
| `GITHUB_STORAGE_REPO` | 默认 `images` |
| `GITHUB_STORAGE_BRANCH` | 默认 `main` |

### 2. 初始化数据库表与管理员账号

```bash
pnpm install
pnpm db:push   # 推送 Drizzle Schema 到 Neon Postgres
pnpm db:seed   # 可选：首次访问登录页也会自动初始化管理员 xHome
```

### 3. 开启每 10 分钟自动过期清理（推荐）

在 `x-home` GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加两个 Secrets：
- `XHOME_SITE_URL`：你的 Vercel 线上域名（例如 `https://x-home.vercel.app`）
- `CRON_SECRET`：与 Vercel 中一致的 `CRON_SECRET`

仓库内置的 `.github/workflows/ttl-cleanup.yml` 将每 10 分钟自动触发物理清理。

---

## 本地开发命令

```bash
pnpm dev          # 启动本地开发服务器 (不启用混淆与反调试)
pnpm build        # 生产构建 (默认启用客户端代码混淆)
pnpm build:plain  # 无混淆生产构建 (用于排查构建问题)
```
