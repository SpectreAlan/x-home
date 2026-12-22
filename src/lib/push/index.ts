import {
  PUSH_ADAPTER_REGISTRY,
  type PushSendOptions,
} from "./providers";
import { sortPushChannelsDefaultFirst } from "./store";
import type {
  PushChannelConfig,
  PushChannelType,
  PushMessage,
  PushResult,
  StoredPushChannel,
} from "./types";

export * from "./types";
export * from "./store";
export {
  isPrivateOrReservedIp,
  validatePublicHttpsUrl,
  normalizeBaseUrl,
  normalizePushDeerEndpoint,
} from "./ssrf";
export {
  PUSH_ADAPTER_REGISTRY,
  type PushProviderAdapter,
  type PushSendOptions,
} from "./providers";

/**
 * 通过指定渠道配置发送推送消息
 */
export async function sendPushViaConfig(
  config: PushChannelConfig,
  message: PushMessage,
  opts?: PushSendOptions
): Promise<PushResult> {
  const adapter = PUSH_ADAPTER_REGISTRY[config.type];
  if (!adapter) {
    return { ok: false, error: `不支持的推送渠道类型: ${String(config.type)}` };
  }
  return adapter.send(config, message, opts);
}

/**
 * 通过指定的已保存渠道发送推送消息
 */
export async function sendPushViaChannel(
  channel: StoredPushChannel,
  message: PushMessage,
  opts?: PushSendOptions
): Promise<PushResult> {
  return sendPushViaConfig(channel.config, message, opts);
}

/**
 * 优先使用默认渠道发送，失败时自动顺延至其余已配置渠道容灾降级
 */
export async function sendPushWithFallback(
  channels: StoredPushChannel[],
  message: PushMessage,
  opts?: PushSendOptions
): Promise<
  PushResult & {
    usedChannelId?: string;
    usedChannelType?: PushChannelType;
  }
> {
  const ordered = sortPushChannelsDefaultFirst(channels);
  if (ordered.length === 0) {
    return { ok: false, error: "尚未配置任何可用的推送渠道" };
  }

  let lastError = "推送发送失败";
  for (const ch of ordered) {
    const res = await sendPushViaChannel(ch, message, opts);
    if (res.ok) {
      return {
        ok: true,
        usedChannelId: ch.id,
        usedChannelType: ch.config.type,
      };
    }
    lastError = res.error || lastError;
  }

  return { ok: false, error: lastError };
}

/**
 * 并行推送到指定的一组渠道（任一渠道送达即视为成功，避免单个渠道故障影响其他渠道）
 */
export async function sendPushToAll(
  channels: StoredPushChannel[],
  message: PushMessage,
  opts?: PushSendOptions
): Promise<
  PushResult & {
    deliveredChannelIds: string[];
    totalTargets: number;
  }
> {
  if (channels.length === 0) {
    return {
      ok: false,
      error: "尚未配置任何可用的推送渠道",
      deliveredChannelIds: [],
      totalTargets: 0,
    };
  }

  const results = await Promise.all(
    channels.map(async (ch) => {
      try {
        const res = await sendPushViaChannel(ch, message, opts);
        return { ch, res };
      } catch (err) {
        return {
          ch,
          res: {
            ok: false,
            error: err instanceof Error ? err.message : "推送发送异常",
          } as PushResult,
        };
      }
    })
  );

  const deliveredChannelIds: string[] = [];
  let lastError = "推送发送失败";
  for (const item of results) {
    if (item.res.ok) {
      deliveredChannelIds.push(item.ch.id);
    } else if (item.res.error) {
      lastError = item.res.error;
    }
  }

  if (deliveredChannelIds.length > 0) {
    return {
      ok: true,
      deliveredChannelIds,
      totalTargets: channels.length,
    };
  }

  return {
    ok: false,
    error: lastError,
    deliveredChannelIds: [],
    totalTargets: channels.length,
  };
}

/**
 * 解析事件提醒实际推送的目标渠道列表：
 * - mode === "all"（默认）：返回全部已绑定渠道（默认渠道排前）
 * - mode === "selected"：返回选中的已绑定渠道；若所选渠道均已失效/被删除，则优雅回退至全部渠道列表交由容灾兜底
 */
export function resolveReminderPushTargets(
  channels: StoredPushChannel[],
  mode: "all" | "selected" = "all",
  selectedChannelIds?: string[] | null
): { targets: StoredPushChannel[]; usedFallback: boolean } {
  const ordered = sortPushChannelsDefaultFirst(channels);
  if (mode === "selected" && Array.isArray(selectedChannelIds) && selectedChannelIds.length > 0) {
    const idSet = new Set(selectedChannelIds);
    const matched = ordered.filter((c) => idSet.has(c.id));
    if (matched.length > 0) {
      return { targets: matched, usedFallback: false };
    }
    return { targets: ordered, usedFallback: true };
  }
  return { targets: ordered, usedFallback: false };
}

export async function sendLoginOtpViaChannel(
  channel: StoredPushChannel,
  username: string,
  code: string,
  opts?: PushSendOptions
): Promise<PushResult> {
  const title = `xHome 登录验证码：${code}`;
  const body = [
    `账号：${username}`,
    `验证码：${code}`,
    `有效期：5 分钟`,
    `如非本人操作，请立即修改登录密码。`,
  ].join("\n");
  const markdownBody = [
    `### xHome 安全登录验证`,
    `- 账号：**${username}**`,
    `- 验证码：**\`${code}\`**`,
    `- 有效期：5 分钟`,
    `- 如非本人操作，请立即修改登录密码。`,
  ].join("\n");

  return sendPushViaChannel(
    channel,
    {
      title,
      body,
      markdownBody,
      otpCode: code,
      priority: "high",
    },
    opts
  );
}

export function maskClientIp(ip: string): string {
  const trimmed = (ip || "").trim();
  if (!trimmed || trimmed === "unknown" || trimmed === "direct") {
    return "未知来源";
  }
  const v4Parts = trimmed.split(".");
  if (v4Parts.length === 4) {
    return `${v4Parts[0]}.${v4Parts[1]}.*.*`;
  }
  if (trimmed.includes(":")) {
    const v6Parts = trimmed.split(":").filter(Boolean);
    if (v6Parts.length >= 2) {
      return `${v6Parts[0]}:${v6Parts[1]}:*:*`;
    }
  }
  return "已记录来源";
}

export async function sendSuspiciousLoginAlert(
  channels: StoredPushChannel[],
  params: {
    username: string;
    failedCount: number;
    windowMinutes: number;
    clientIp: string;
    circuitBreakerTriggered: boolean;
  },
  opts?: PushSendOptions
): Promise<PushResult> {
  const maskedIp = maskClientIp(params.clientIp);
  const title = params.circuitBreakerTriggered
    ? `xHome 安全熔断：账号 ${params.username} 异常登录已临时拦截`
    : `xHome 安全告警：账号 ${params.username} 检测到异常登录尝试`;

  const body = [
    `受影响账号：${params.username}`,
    `异常情况：近 ${params.windowMinutes} 分钟内已连续出现 ${params.failedCount} 次登录密码验证失败`,
    `最近请求来源：${maskedIp}`,
    params.circuitBreakerTriggered
      ? `防护动作：已自动熔断陌生设备的登录请求；你常用的受信任浏览器仍可正常登录。`
      : `防护状态：系统已自动收紧限流并延长退避时间；若失败次数继续增加将触发陌生设备熔断。`,
    `建议：如非本人操作，请确认登录密码强度，必要时登录后修改登录密码。`,
  ].join("\n");

  const markdownBody = [
    params.circuitBreakerTriggered
      ? `### 🛡️ xHome 账号登录熔断通知`
      : `### ⚠️ xHome 异常登录告警`,
    `- 受影响账号：**${params.username}**`,
    `- 异常情况：近 ${params.windowMinutes} 分钟内已连续出现 **${params.failedCount} 次** 登录密码验证失败`,
    `- 最近请求来源：\`${maskedIp}\``,
    params.circuitBreakerTriggered
      ? `- 防护动作：已自动熔断**陌生设备**的登录请求；你常用的受信任浏览器仍可正常登录。`
      : `- 防护状态：系统已自动收紧限流并延长退避时间；若失败次数继续增加将触发陌生设备熔断。`,
    `- 建议：如非本人操作，请确认登录密码强度，必要时登录后修改登录密码。`,
  ].join("\n");

  return sendPushWithFallback(
    channels,
    {
      title,
      body,
      markdownBody,
      priority: params.circuitBreakerTriggered ? "urgent" : "high",
    },
    opts
  );
}

export async function sendReminderAlert(
  channels: StoredPushChannel[],
  params: {
    title: string;
    phase: "advance" | "due";
    eventTimeText?: string;
    advanceLabel?: string | null;
    repeatLabel?: string | null;
    mode?: "all" | "selected";
    selectedChannelIds?: string[] | null;
  },
  opts?: PushSendOptions
): Promise<PushResult & { deliveredChannelIds?: string[] }> {
  const safeTitle = (params.title || "未命名提醒事项").trim().slice(0, 120);
  const heading =
    params.phase === "advance"
      ? `⏰ xHome 提前提醒：${safeTitle}`
      : `🔔 xHome 到点提醒：${safeTitle}`;

  const plainLines = [
    params.phase === "advance"
      ? `提醒事项 · 提前通知${params.advanceLabel ? `（${params.advanceLabel}）` : ""}`
      : `提醒事项 · 到点通知`,
    `事项：${safeTitle}`,
  ];
  const mdLines = [
    params.phase === "advance"
      ? `### ⏰ 提醒事项 · 提前通知${params.advanceLabel ? `（${params.advanceLabel}）` : ""}`
      : `### 🔔 提醒事项 · 到点通知`,
    `- 事项：**${safeTitle}**`,
  ];

  if (params.eventTimeText) {
    plainLines.push(`计划时间：${params.eventTimeText}`);
    mdLines.push(`- 计划时间：\`${params.eventTimeText}\``);
  }
  if (params.repeatLabel) {
    plainLines.push(`重复规则：${params.repeatLabel}`);
    mdLines.push(`- 重复规则：${params.repeatLabel}`);
  }
  plainLines.push(
    `提示：完成后可在 xHome 首页或提醒事项页点击「完成」关闭或进入下一周期。`
  );
  mdLines.push(
    `- 提示：完成后可在 xHome 首页或提醒事项页点击「完成」关闭或进入下一周期。`
  );

  const message: PushMessage = {
    title: heading,
    body: plainLines.join("\n"),
    markdownBody: mdLines.join("\n"),
    priority: "high",
  };

  const { targets, usedFallback } = resolveReminderPushTargets(
    channels,
    params.mode ?? "all",
    params.selectedChannelIds
  );

  // If selected channels were all deleted, gracefully fall back to default-first single delivery
  if (usedFallback) {
    const fb = await sendPushWithFallback(targets, message, opts);
    return {
      ok: fb.ok,
      error: fb.error,
      deliveredChannelIds: fb.usedChannelId ? [fb.usedChannelId] : [],
    };
  }

  return sendPushToAll(targets, message, opts);
}
