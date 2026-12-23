/**
 * 多渠道可插拔推送类型与前端安全元数据（零 Node.js 依赖，前后端共用）
 */

export const PUSH_CHANNEL_TYPES = [
  "pushdeer",
  "bark",
  "ntfy",
  "telegram",
  "email",
] as const;

export type PushChannelType = (typeof PUSH_CHANNEL_TYPES)[number];

export const MAX_PUSH_CHANNELS_PER_USER = 8;

export interface PushDeerConfig {
  type: "pushdeer";
  pushKey: string;
  /** 可选：自建 PushDeer 服务地址（默认官方 api2.pushdeer.com） */
  serverUrl?: string;
}

export interface BarkConfig {
  type: "bark";
  deviceKey: string;
  /** 可选：自建 Bark 服务地址（默认 https://api.day.app） */
  serverUrl?: string;
}

export interface NtfyConfig {
  type: "ntfy";
  topic: string;
  /** 可选：自建 ntfy 服务地址（默认 https://ntfy.sh） */
  serverUrl?: string;
  /** 可选：Access Token（Bearer 鉴权，用于私有主题或自建鉴权服务） */
  accessToken?: string;
}

export interface TelegramConfig {
  type: "telegram";
  botToken: string;
  chatId: string;
  /** 可选：Telegram Bot API 反代地址（默认 https://api.telegram.org） */
  apiBaseUrl?: string;
}

export interface EmailConfig {
  type: "email";
  /** 收件邮箱（规范化为小写） */
  email: string;
}

export type PushChannelConfig =
  | PushDeerConfig
  | BarkConfig
  | NtfyConfig
  | TelegramConfig
  | EmailConfig;

/** 编辑已有同类型渠道时的局部更新配置（留空密钥字段将保留原值） */
export type PushChannelConfigPatch =
  | {
      type: "pushdeer";
      pushKey?: string;
      serverUrl?: string;
    }
  | {
      type: "bark";
      deviceKey?: string;
      serverUrl?: string;
    }
  | {
      type: "ntfy";
      topic?: string;
      serverUrl?: string;
      accessToken?: string;
      clearAccessToken?: boolean;
    }
  | {
      type: "telegram";
      botToken?: string;
      chatId?: string;
      apiBaseUrl?: string;
    }
  | {
      type: "email";
      email?: string;
    };

export interface StoredPushChannel {
  id: string;
  label: string;
  isDefault: boolean;
  config: PushChannelConfig;
  createdAt: string;
  updatedAt: string;
}

export interface StoredPushChannelStoreV1 {
  v: 1;
  channels: StoredPushChannel[];
}

/** 仅用于前端展示的脱敏推送渠道摘要（绝不暴露原始 Key / Token） */
export interface PublicPushChannel {
  id: string;
  type: PushChannelType;
  label: string;
  maskedHint: string;
  isDefault: boolean;
  /** 可选非敏感自定义服务地址（仅登录后编辑表单预填用） */
  serverUrl?: string;
  /** ntfy 是否有配置 Access Token（布尔标记，不暴露明文） */
  hasAccessToken?: boolean;
}

export interface PushMessage {
  title: string;
  /** 纯文本正文（供 Bark / ntfy / 通用回退使用） */
  body?: string;
  /** Markdown 正文（供 PushDeer 使用；未提供时回退至 body） */
  markdownBody?: string;
  /** 可选 6 位验证码（用于 Bark 一键复制 / Telegram <code> 点击复制） */
  otpCode?: string;
  /** 通知紧急程度 */
  priority?: "normal" | "high" | "urgent";
  /** 纯自定义内容模式：不附加标题与装饰模板，直接推送原始正文 */
  rawContent?: boolean;
  /** 邮件渠道专用主题（在 rawContent 模式下覆盖默认主题） */
  emailSubject?: string;
}

export interface PushResult {
  ok: boolean;
  error?: string;
}

export interface PushProviderMeta {
  type: PushChannelType;
  name: string;
  shortName: string;
  badgeText: string;
  tagline: string;
  defaultLabel: string;
  defaultServerUrl: string;
  accentBg: string;
  accentText: string;
  setupHint: string;
}

export const PUSH_PROVIDER_META: Record<PushChannelType, PushProviderMeta> = {
  pushdeer: {
    type: "pushdeer",
    name: "PushDeer",
    shortName: "PushDeer",
    badgeText: "全平台",
    tagline: "iOS / Android / 微信轻应用",
    defaultLabel: "PushDeer 推送",
    defaultServerUrl: "https://api2.pushdeer.com/message/push",
    accentBg: "bg-[#007AFF]/12",
    accentText: "text-[#007AFF]",
    setupHint: "在 PushDeer App 中创建 Key（以 PDU 开头），支持自建 HTTPS 服务。",
  },
  bark: {
    type: "bark",
    name: "Bark",
    shortName: "Bark",
    badgeText: "iOS / Mac",
    tagline: "Apple 原生 APNs 秒级送达",
    defaultLabel: "Bark 推送",
    defaultServerUrl: "https://api.day.app",
    accentBg: "bg-[#FF9500]/12",
    accentText: "text-[#FF9500]",
    setupHint:
      "在 Bark App 复制你的设备 Key（或直接粘贴完整 Bark URL，将自动拆分地址与 Key）。",
  },
  ntfy: {
    type: "ntfy",
    name: "ntfy",
    shortName: "ntfy",
    badgeText: "跨平台开源",
    tagline: "iOS / Android / 桌面端",
    defaultLabel: "ntfy 推送",
    defaultServerUrl: "https://ntfy.sh",
    accentBg: "bg-[#34C759]/12",
    accentText: "text-[#248A3D] dark:text-[#30D158]",
    setupHint:
      "在 ntfy App 订阅同一个随机高强度 Topic 名称；若使用公共 ntfy.sh 请务必使用随机不可猜的 Topic。",
  },
  telegram: {
    type: "telegram",
    name: "Telegram Bot",
    shortName: "Telegram",
    badgeText: "全平台免费",
    tagline: "官方 Bot API · 零限额",
    defaultLabel: "Telegram Bot",
    defaultServerUrl: "https://api.telegram.org",
    accentBg: "bg-[#32ADE6]/12",
    accentText: "text-[#0088CC] dark:text-[#32ADE6]",
    setupHint:
      "通过 @BotFather 获取 Bot Token，向机器人发一条消息后获取你的 Chat ID（支持自定义反代地址）。",
  },
  email: {
    type: "email",
    name: "Email",
    shortName: "Email",
    badgeText: "邮箱直达",
    tagline: "收验证码 · 支持邮箱登录",
    defaultLabel: "电子邮箱",
    defaultServerUrl: "https://api.resend.com/emails",
    accentBg: "bg-[#5856D6]/12",
    accentText: "text-[#5856D6] dark:text-[#7D7AFF]",
    setupHint:
      "输入你的收件邮箱地址，通过 Resend 发送 6 位验证码与事件提醒；绑定后可直接使用该邮箱登录。",
  },
};

/**
 * 智能解析用户粘贴到 Bark 输入框的完整 URL（如 `https://api.day.app/AbCdEfGh/`），
 * 自动拆分为 `{ serverUrl, deviceKey }`。
 */
export function parseBarkQuickInput(raw: string): {
  serverUrl?: string;
  deviceKey: string;
} {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { deviceKey: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length >= 1) {
      const origin = parsed.origin;
      const key = segments[0];
      return {
        serverUrl:
          origin.toLowerCase() === "https://api.day.app" ? undefined : origin,
        deviceKey: key,
      };
    }
  } catch {
    // 非合法 URL，原样交由校验提示
  }
  return { deviceKey: trimmed };
}

/**
 * 生成高熵随机 ntfy Topic（防止公共 ntfy.sh 主题名被他人猜测订阅）
 */
export function generateRandomNtfyTopic(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < bytes.length; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `xhome-${suffix}`;
}
