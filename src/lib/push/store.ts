import { z } from "zod";
import { EMAIL_MAX_LENGTH, EMAIL_REGEX, normalizeEmail } from "../auth-validation";
import {
  MAX_PUSH_CHANNELS_PER_USER,
  PUSH_PROVIDER_META,
  type PublicPushChannel,
  type PushChannelConfig,
  type PushChannelConfigPatch,
  type PushChannelType,
  type StoredPushChannel,
  type StoredPushChannelStoreV1,
} from "./types";

const optionalHttpsUrlSchema = z
  .string()
  .trim()
  .max(256, "服务地址过长")
  .optional()
  .transform((v) => (v ? v.replace(/\/+$/, "") : undefined))
  .refine(
    (v) => !v || /^https:\/\/[^\s]+$/i.test(v),
    "自定义服务地址必须以 https:// 开头"
  );

export const pushDeerConfigSchema = z.object({
  type: z.literal("pushdeer"),
  pushKey: z
    .string()
    .trim()
    .min(6, "PushDeer Key 长度至少 6 位")
    .max(200, "PushDeer Key 长度不能超过 200 位"),
  serverUrl: optionalHttpsUrlSchema,
});

export const barkConfigSchema = z.object({
  type: z.literal("bark"),
  deviceKey: z
    .string()
    .trim()
    .min(6, "Bark 设备 Key 长度至少 6 位")
    .max(200, "Bark 设备 Key 长度不能超过 200 位")
    .regex(
      /^[A-Za-z0-9_-]+$/,
      "Bark 设备 Key 仅支持字母、数字、下划线和连字符（若粘贴完整 URL 请先拆分）"
    ),
  serverUrl: optionalHttpsUrlSchema,
});

export const ntfyConfigSchema = z.object({
  type: z.literal("ntfy"),
  topic: z
    .string()
    .trim()
    .min(6, "ntfy Topic 至少 6 位（建议使用随机不可猜的字符串）")
    .max(128, "ntfy Topic 最多 128 位")
    .regex(/^[A-Za-z0-9_-]+$/, "ntfy Topic 仅支持字母、数字、下划线和连字符"),
  serverUrl: optionalHttpsUrlSchema,
  accessToken: z
    .string()
    .trim()
    .max(256, "Access Token 过长")
    .optional()
    .transform((v) => (v ? v : undefined)),
});

export const telegramConfigSchema = z.object({
  type: z.literal("telegram"),
  botToken: z
    .string()
    .trim()
    .regex(
      /^\d{6,15}:[A-Za-z0-9_-]{20,80}$/,
      "Telegram Bot Token 格式无效（形如 123456789:AAH...）"
    ),
  chatId: z
    .string()
    .trim()
    .regex(/^-?\d{4,20}$/, "Telegram Chat ID 必须为数字 ID（群组以 - 开头）"),
  apiBaseUrl: optionalHttpsUrlSchema,
});

export const emailConfigSchema = z.object({
  type: z.literal("email"),
  email: z
    .string()
    .trim()
    .max(EMAIL_MAX_LENGTH, "邮箱地址过长")
    .transform((v) => normalizeEmail(v))
    .refine((v) => EMAIL_REGEX.test(v), "请输入有效的邮箱地址"),
});

export const pushChannelConfigSchema = z.discriminatedUnion("type", [
  pushDeerConfigSchema,
  barkConfigSchema,
  ntfyConfigSchema,
  telegramConfigSchema,
  emailConfigSchema,
]);

export const pushChannelPatchConfigSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("pushdeer"),
    pushKey: z.string().trim().max(200).optional(),
    serverUrl: z.string().trim().max(256).optional(),
  }),
  z.object({
    type: z.literal("bark"),
    deviceKey: z.string().trim().max(200).optional(),
    serverUrl: z.string().trim().max(256).optional(),
  }),
  z.object({
    type: z.literal("ntfy"),
    topic: z.string().trim().max(128).optional(),
    serverUrl: z.string().trim().max(256).optional(),
    accessToken: z.string().trim().max(256).optional(),
    clearAccessToken: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("telegram"),
    botToken: z.string().trim().max(120).optional(),
    chatId: z.string().trim().max(32).optional(),
    apiBaseUrl: z.string().trim().max(256).optional(),
  }),
  z.object({
    type: z.literal("email"),
    email: z.string().trim().max(EMAIL_MAX_LENGTH).optional(),
  }),
]);

export const pushChannelLabelSchema = z
  .string()
  .trim()
  .max(32, "渠道名称最多 32 个字符")
  .optional();

function maskSecret(raw: string, prefixLen = 4, suffixLen = 4): string {
  const s = raw.trim();
  if (s.length <= prefixLen + suffixLen) {
    if (s.length <= 2) return "****";
    return `${s.slice(0, 1)}****${s.slice(-1)}`;
  }
  return `${s.slice(0, prefixLen)}****${s.slice(-suffixLen)}`;
}

function extractSafeHost(url?: string, fallbackHost?: string): string {
  if (!url) return fallbackHost || "";
  try {
    return new URL(url).host;
  } catch {
    return fallbackHost || "";
  }
}

function maskEmailAddress(raw: string): string {
  const email = normalizeEmail(raw);
  const atIdx = email.indexOf("@");
  if (atIdx <= 0) return "****";
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);
  if (local.length <= 2) {
    return `${local[0] || "*"}***@${domain}`;
  }
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

export function maskPushChannelHint(config: PushChannelConfig): string {
  switch (config.type) {
    case "pushdeer": {
      const masked = maskSecret(config.pushKey, 4, 4);
      if (config.serverUrl) {
        return `${extractSafeHost(config.serverUrl)} · ${masked}`;
      }
      return masked;
    }
    case "bark": {
      const host = extractSafeHost(config.serverUrl, "api.day.app");
      return `${host} · ${maskSecret(config.deviceKey, 4, 4)}`;
    }
    case "ntfy": {
      const host = extractSafeHost(config.serverUrl, "ntfy.sh");
      return `${host} · ${maskSecret(config.topic, 4, 4)}`;
    }
    case "telegram": {
      const maskedChat = maskSecret(config.chatId, 2, 2);
      if (config.apiBaseUrl) {
        return `${extractSafeHost(config.apiBaseUrl)} · Chat ${maskedChat}`;
      }
      return `Chat ${maskedChat}`;
    }
    case "email": {
      return maskEmailAddress(config.email);
    }
  }
}

export function getPushChannelFingerprint(config: PushChannelConfig): string {
  switch (config.type) {
    case "pushdeer":
      return `pushdeer:${(config.serverUrl || "default").toLowerCase()}:${config.pushKey.trim()}`;
    case "bark":
      return `bark:${(config.serverUrl || "https://api.day.app").toLowerCase()}:${config.deviceKey.trim()}`;
    case "ntfy":
      return `ntfy:${(config.serverUrl || "https://ntfy.sh").toLowerCase()}:${config.topic.trim()}`;
    case "telegram":
      return `telegram:${(config.apiBaseUrl || "https://api.telegram.org").toLowerCase()}:${config.botToken.trim()}:${config.chatId.trim()}`;
    case "email":
      return `email:${normalizeEmail(config.email)}`;
  }
}

export function extractPrimaryEmailFromChannels(
  channels: StoredPushChannel[]
): string | null {
  const ordered = sortPushChannelsDefaultFirst(channels);
  const found = ordered.find((c) => c.config.type === "email");
  if (!found || found.config.type !== "email") return null;
  return normalizeEmail(found.config.email);
}

export function getDefaultLabelForType(type: PushChannelType): string {
  return PUSH_PROVIDER_META[type].defaultLabel;
}

export function sortPushChannelsDefaultFirst(
  channels: StoredPushChannel[]
): StoredPushChannel[] {
  return [...channels].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function toPublicPushChannel(
  ch: StoredPushChannel,
  opts?: { includeServerUrl?: boolean }
): PublicPushChannel {
  const base: PublicPushChannel = {
    id: ch.id,
    type: ch.config.type,
    label: ch.label,
    maskedHint: maskPushChannelHint(ch.config),
    isDefault: ch.isDefault,
  };
  if (opts?.includeServerUrl) {
    if (ch.config.type === "telegram") {
      base.serverUrl = ch.config.apiBaseUrl;
    } else if ("serverUrl" in ch.config) {
      base.serverUrl = ch.config.serverUrl;
    }
    if (ch.config.type === "ntfy") {
      base.hasAccessToken = Boolean(ch.config.accessToken);
    }
  }
  return base;
}

export function toPublicPushChannels(
  channels: StoredPushChannel[],
  opts?: { includeServerUrl?: boolean }
): PublicPushChannel[] {
  return sortPushChannelsDefaultFirst(channels).map((ch) =>
    toPublicPushChannel(ch, opts)
  );
}

/**
 * 解析服务端密钥解密后的 `users.pushdeer_key_enc` 内容：
 * - 新格式：`{"v":1,"channels":[...]}` 多渠道 JSON 仓库；
 * - 历史兼容：纯文本 PushDeer PushKey（如 `PDU...`）自动映射为单个默认 PushDeer 渠道，
 *   保证已部署线上库零停机、免迁移平滑升级。
 */
export function parseStoredPushChannels(
  decryptedRaw: string | null | undefined
): StoredPushChannel[] {
  const trimmed = (decryptedRaw || "").trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<StoredPushChannelStoreV1>;
      if (parsed && parsed.v === 1 && Array.isArray(parsed.channels)) {
        const valid: StoredPushChannel[] = [];
        for (const item of parsed.channels) {
          if (!item || typeof item !== "object") continue;
          const cfgCheck = pushChannelConfigSchema.safeParse(item.config);
          if (!cfgCheck.success) continue;
          const id =
            typeof item.id === "string" && item.id.trim()
              ? item.id.trim()
              : `ch-${valid.length + 1}`;
          const label =
            typeof item.label === "string" && item.label.trim()
              ? item.label.trim().slice(0, 32)
              : getDefaultLabelForType(cfgCheck.data.type);
          valid.push({
            id,
            label,
            isDefault: Boolean(item.isDefault),
            config: cfgCheck.data,
            createdAt:
              typeof item.createdAt === "string"
                ? item.createdAt
                : new Date(0).toISOString(),
            updatedAt:
              typeof item.updatedAt === "string"
                ? item.updatedAt
                : new Date(0).toISOString(),
          });
          if (valid.length >= MAX_PUSH_CHANNELS_PER_USER) break;
        }
        return normalizeDefaultFlag(valid);
      }
    } catch {
      // Fall through to legacy plain-string handling if somehow not JSON
    }
  }

  // Legacy single PushDeer key string
  const nowIso = new Date(0).toISOString();
  return [
    {
      id: "legacy-pushdeer",
      label: "PushDeer（默认）",
      isDefault: true,
      config: {
        type: "pushdeer",
        pushKey: trimmed,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
}

export function normalizeDefaultFlag(
  channels: StoredPushChannel[]
): StoredPushChannel[] {
  if (channels.length === 0) return [];
  let seenDefault = false;
  const out = channels.map((ch) => {
    if (ch.isDefault && !seenDefault) {
      seenDefault = true;
      return ch;
    }
    return { ...ch, isDefault: false };
  });
  if (!seenDefault) {
    out[0] = { ...out[0], isDefault: true };
  }
  return out;
}

export function serializePushChannelStore(
  channels: StoredPushChannel[]
): string {
  const normalized = normalizeDefaultFlag(channels).slice(
    0,
    MAX_PUSH_CHANNELS_PER_USER
  );
  const store: StoredPushChannelStoreV1 = {
    v: 1,
    channels: normalized,
  };
  return JSON.stringify(store);
}

export function createStoredPushChannel(params: {
  id: string;
  label?: string;
  isDefault: boolean;
  config: PushChannelConfig;
  nowIso?: string;
}): StoredPushChannel {
  const ts = params.nowIso || new Date().toISOString();
  const cleanLabel =
    (params.label || "").trim().slice(0, 32) ||
    getDefaultLabelForType(params.config.type);
  return {
    id: params.id,
    label: cleanLabel,
    isDefault: params.isDefault,
    config: params.config,
    createdAt: ts,
    updatedAt: ts,
  };
}

/**
 * 编辑已有渠道时，将局部修改与旧配置安全合并（同类型时允许留空敏感密钥以沿用旧值），
 * 返回合并校验后的完整配置以及是否发生了投递目标变更（需重新触发联通性测试）。
 */
export function mergeEditedChannelConfig(
  existing: PushChannelConfig,
  patch: PushChannelConfigPatch
): { config: PushChannelConfig; configChanged: boolean } {
  if (existing.type !== patch.type) {
    const full = pushChannelConfigSchema.safeParse(patch);
    if (!full.success) {
      throw new Error(
        full.error.issues[0]?.message || "切换渠道类型时请完整填写新渠道配置"
      );
    }
    return { config: full.data, configChanged: true };
  }

  let mergedCandidate: unknown;
  switch (existing.type) {
    case "pushdeer": {
      const p = patch as Extract<PushChannelConfigPatch, { type: "pushdeer" }>;
      const nextKey = p.pushKey?.trim() || existing.pushKey;
      const nextServer =
        p.serverUrl !== undefined
          ? p.serverUrl.trim() || undefined
          : existing.serverUrl;
      mergedCandidate = {
        type: "pushdeer",
        pushKey: nextKey,
        serverUrl: nextServer,
      };
      break;
    }
    case "bark": {
      const p = patch as Extract<PushChannelConfigPatch, { type: "bark" }>;
      const nextKey = p.deviceKey?.trim() || existing.deviceKey;
      const nextServer =
        p.serverUrl !== undefined
          ? p.serverUrl.trim() || undefined
          : existing.serverUrl;
      mergedCandidate = {
        type: "bark",
        deviceKey: nextKey,
        serverUrl: nextServer,
      };
      break;
    }
    case "ntfy": {
      const p = patch as Extract<PushChannelConfigPatch, { type: "ntfy" }>;
      const nextTopic = p.topic?.trim() || existing.topic;
      const nextServer =
        p.serverUrl !== undefined
          ? p.serverUrl.trim() || undefined
          : existing.serverUrl;
      const nextToken = p.clearAccessToken
        ? undefined
        : p.accessToken?.trim() || existing.accessToken;
      mergedCandidate = {
        type: "ntfy",
        topic: nextTopic,
        serverUrl: nextServer,
        accessToken: nextToken,
      };
      break;
    }
    case "telegram": {
      const p = patch as Extract<PushChannelConfigPatch, { type: "telegram" }>;
      const nextBotToken = p.botToken?.trim() || existing.botToken;
      const nextChatId = p.chatId?.trim() || existing.chatId;
      const nextBase =
        p.apiBaseUrl !== undefined
          ? p.apiBaseUrl.trim() || undefined
          : existing.apiBaseUrl;
      mergedCandidate = {
        type: "telegram",
        botToken: nextBotToken,
        chatId: nextChatId,
        apiBaseUrl: nextBase,
      };
      break;
    }
    case "email": {
      const p = patch as Extract<PushChannelConfigPatch, { type: "email" }>;
      const nextEmail = p.email?.trim()
        ? normalizeEmail(p.email)
        : existing.email;
      mergedCandidate = {
        type: "email",
        email: nextEmail,
      };
      break;
    }
  }

  const parsed = pushChannelConfigSchema.safeParse(mergedCandidate);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message || "推送渠道配置格式有误");
  }

  const changed =
    JSON.stringify(existing) !== JSON.stringify(parsed.data);
  return { config: parsed.data, configChanged: changed };
}
