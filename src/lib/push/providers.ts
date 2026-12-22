import {
  normalizeBaseUrl,
  normalizePushDeerEndpoint,
  validatePublicHttpsUrl,
} from "./ssrf";
import type {
  BarkConfig,
  NtfyConfig,
  PushChannelConfig,
  PushChannelType,
  PushDeerConfig,
  PushMessage,
  PushResult,
  TelegramConfig,
} from "./types";

const DEFAULT_PUSHDEER_ENDPOINT = "https://api2.pushdeer.com/message/push";
const DEFAULT_BARK_SERVER = "https://api.day.app";
const DEFAULT_NTFY_SERVER = "https://ntfy.sh";
const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";
const PUSH_TIMEOUT_MS = 8_000;

export interface PushSendOptions {
  fetchImpl?: typeof fetch;
  /** 仅用于测试或环境变量覆盖默认 PushDeer 端点 */
  endpointOverride?: string;
  /** 单测注入 mock fetch 时可跳过真实 DNS 解析，仍执行协议与内网 IP 静态校验 */
  skipDnsLookup?: boolean;
}

export interface PushProviderAdapter<
  T extends PushChannelConfig = PushChannelConfig,
> {
  readonly type: T["type"];
  readonly displayName: string;
  send(
    config: T,
    message: PushMessage,
    opts?: PushSendOptions
  ): Promise<PushResult>;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function getPlainBody(message: PushMessage): string {
  if (message.body && message.body.trim()) return message.body.trim();
  if (message.markdownBody && message.markdownBody.trim()) {
    return message.markdownBody
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
  }
  return message.title;
}

function handleNetworkError(providerName: string, err: unknown): PushResult {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return { ok: false, error: `${providerName} 推送超时，请稍后重试` };
    }
    if (err.message.includes("redirect")) {
      return {
        ok: false,
        error: `${providerName} 目标地址发生了不安全重定向，已拒绝`,
      };
    }
  }
  return {
    ok: false,
    error: `${providerName} 服务暂时不可用，请检查配置或网络后重试`,
  };
}

/**
 * 1. PushDeer 适配器
 * 严格校验 HTTP 2xx 且返回 JSON `code === 0`
 */
const pushDeerAdapter: PushProviderAdapter<PushDeerConfig> = {
  type: "pushdeer",
  displayName: "PushDeer",
  async send(config, message, opts) {
    const pushKey = config.pushKey.trim();
    if (!pushKey) {
      return { ok: false, error: "PushDeer Key 不能为空" };
    }

    const defaultEndpoint =
      opts?.endpointOverride ||
      process.env.PUSHDEER_ENDPOINT ||
      DEFAULT_PUSHDEER_ENDPOINT;
    const endpoint = normalizePushDeerEndpoint(
      config.serverUrl,
      defaultEndpoint
    );

    try {
      await validatePublicHttpsUrl(endpoint, {
        skipDnsLookup: opts?.skipDnsLookup ?? Boolean(opts?.fetchImpl),
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "PushDeer 服务地址无效",
      };
    }

    const fetchImpl = opts?.fetchImpl ?? fetch;
    try {
      const form = new URLSearchParams();
      form.set("pushkey", pushKey);
      form.set("text", message.title);
      const desp = message.markdownBody ?? message.body;
      if (desp && desp.trim()) {
        form.set("desp", desp.trim());
        form.set("type", message.markdownBody ? "markdown" : "text");
      } else {
        form.set("type", "text");
      }

      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });

      const data = (await response.json().catch(() => null)) as {
        code?: unknown;
        error?: unknown;
      } | null;

      const apiError =
        data && typeof data === "object" && typeof data.error === "string"
          ? data.error.slice(0, 120)
          : undefined;

      if (!response.ok) {
        return {
          ok: false,
          error: apiError || `PushDeer 推送失败 (HTTP ${response.status})`,
        };
      }

      if (!data || typeof data !== "object" || data.code !== 0) {
        return {
          ok: false,
          error: apiError || "PushDeer 响应格式异常或推送被拒绝",
        };
      }

      return { ok: true };
    } catch (err) {
      return handleNetworkError("PushDeer", err);
    }
  },
};

/**
 * 2. Bark 适配器（iOS / macOS APNs 原生推送）
 * 使用 JSON POST `<serverUrl>/push`，严格校验 HTTP 2xx 且 `code === 200`
 */
const barkAdapter: PushProviderAdapter<BarkConfig> = {
  type: "bark",
  displayName: "Bark",
  async send(config, message, opts) {
    const deviceKey = config.deviceKey.trim();
    if (!deviceKey) {
      return { ok: false, error: "Bark 设备 Key 不能为空" };
    }

    const baseUrl = normalizeBaseUrl(config.serverUrl, DEFAULT_BARK_SERVER);
    const endpoint = `${baseUrl}/push`;

    try {
      await validatePublicHttpsUrl(endpoint, {
        skipDnsLookup: opts?.skipDnsLookup ?? Boolean(opts?.fetchImpl),
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Bark 服务地址无效",
      };
    }

    const fetchImpl = opts?.fetchImpl ?? fetch;
    try {
      const payload: Record<string, unknown> = {
        device_key: deviceKey,
        title: message.title,
        body: getPlainBody(message),
        group: "xHome",
        level: message.priority === "urgent" ? "timeSensitive" : "active",
        isArchive: 1,
      };
      if (message.otpCode) {
        payload.copy = message.otpCode;
        payload.level = "timeSensitive";
      }

      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(payload),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });

      const data = (await response.json().catch(() => null)) as {
        code?: unknown;
        message?: unknown;
      } | null;

      const apiMsg =
        data && typeof data === "object" && typeof data.message === "string"
          ? data.message.slice(0, 120)
          : undefined;

      if (!response.ok) {
        return {
          ok: false,
          error: apiMsg || `Bark 推送失败 (HTTP ${response.status})`,
        };
      }

      if (!data || typeof data !== "object" || data.code !== 200) {
        return {
          ok: false,
          error: apiMsg || "Bark 响应格式异常或设备 Key 无效",
        };
      }

      return { ok: true };
    } catch (err) {
      return handleNetworkError("Bark", err);
    }
  },
};

/**
 * 3. ntfy 适配器（跨平台开源推送）
 * 使用 JSON Root Publish (`POST <serverUrl>`) 原生支持 UTF-8 中文标题与正文，
 * 严格校验 HTTP 2xx 且返回 JSON 中 `id` 为非空字符串且 `topic` 匹配。
 */
const ntfyAdapter: PushProviderAdapter<NtfyConfig> = {
  type: "ntfy",
  displayName: "ntfy",
  async send(config, message, opts) {
    const topic = config.topic.trim();
    if (!topic) {
      return { ok: false, error: "ntfy Topic 不能为空" };
    }

    const baseUrl = normalizeBaseUrl(config.serverUrl, DEFAULT_NTFY_SERVER);

    try {
      await validatePublicHttpsUrl(baseUrl, {
        skipDnsLookup: opts?.skipDnsLookup ?? Boolean(opts?.fetchImpl),
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "ntfy 服务地址无效",
      };
    }

    const fetchImpl = opts?.fetchImpl ?? fetch;
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json; charset=utf-8",
      };
      if (config.accessToken?.trim()) {
        headers.Authorization = `Bearer ${config.accessToken.trim()}`;
      }

      const priority =
        message.priority === "urgent"
          ? 5
          : message.priority === "high" || message.otpCode
            ? 4
            : 3;

      const response = await fetchImpl(baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          topic,
          title: message.title,
          message: getPlainBody(message),
          priority,
          tags: [message.otpCode ? "key" : "bell"],
        }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });

      const data = (await response.json().catch(() => null)) as {
        id?: unknown;
        topic?: unknown;
        error?: unknown;
      } | null;

      const apiErr =
        data && typeof data === "object" && typeof data.error === "string"
          ? data.error.slice(0, 120)
          : undefined;

      if (!response.ok) {
        return {
          ok: false,
          error: apiErr || `ntfy 推送失败 (HTTP ${response.status})`,
        };
      }

      if (
        !data ||
        typeof data !== "object" ||
        typeof data.id !== "string" ||
        !data.id ||
        data.topic !== topic
      ) {
        return {
          ok: false,
          error: apiErr || "ntfy 响应格式异常或推送被拒绝",
        };
      }

      return { ok: true };
    } catch (err) {
      return handleNetworkError("ntfy", err);
    }
  },
};

/**
 * 4. Telegram Bot 适配器
 * 使用 HTML 模式 + 严格转义（避免 MarkdownV2 特殊字符转义出错），验证码包裹 `<code>` 支持点按即复制。
 * 严格校验 HTTP 2xx 且返回 JSON `ok === true`。
 */
const telegramAdapter: PushProviderAdapter<TelegramConfig> = {
  type: "telegram",
  displayName: "Telegram Bot",
  async send(config, message, opts) {
    const botToken = config.botToken.trim();
    const chatId = config.chatId.trim();
    if (!botToken || !chatId) {
      return { ok: false, error: "Telegram Bot Token 与 Chat ID 不能为空" };
    }

    const baseUrl = normalizeBaseUrl(
      config.apiBaseUrl,
      DEFAULT_TELEGRAM_API_BASE
    );
    const endpoint = `${baseUrl}/bot${botToken}/sendMessage`;

    try {
      await validatePublicHttpsUrl(baseUrl, {
        skipDnsLookup: opts?.skipDnsLookup ?? Boolean(opts?.fetchImpl),
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Telegram API 地址无效",
      };
    }

    const fetchImpl = opts?.fetchImpl ?? fetch;
    try {
      const safeTitle = escapeHtml(message.title);
      let safeBody = escapeHtml(getPlainBody(message));
      if (message.otpCode) {
        const escapedCode = escapeHtml(message.otpCode);
        safeBody = safeBody.replace(
          escapedCode,
          `<code>${escapedCode}</code>`
        );
      }
      const htmlText = `<b>${safeTitle}</b>\n\n${safeBody}`;

      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          chat_id: chatId,
          text: htmlText,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });

      const data = (await response.json().catch(() => null)) as {
        ok?: unknown;
        description?: unknown;
      } | null;

      const apiDesc =
        data &&
        typeof data === "object" &&
        typeof data.description === "string"
          ? data.description.slice(0, 120)
          : undefined;

      if (!response.ok) {
        return {
          ok: false,
          error: apiDesc || `Telegram 推送失败 (HTTP ${response.status})`,
        };
      }

      if (!data || typeof data !== "object" || data.ok !== true) {
        return {
          ok: false,
          error: apiDesc || "Telegram Bot 响应异常或推送被拒绝",
        };
      }

      return { ok: true };
    } catch (err) {
      return handleNetworkError("Telegram Bot", err);
    }
  },
};

/**
 * 可插拔推送渠道注册表：新增渠道仅需实现 PushProviderAdapter 并注册到此处
 */
export const PUSH_ADAPTER_REGISTRY: Record<
  PushChannelType,
  PushProviderAdapter<any>
> = {
  pushdeer: pushDeerAdapter,
  bark: barkAdapter,
  ntfy: ntfyAdapter,
  telegram: telegramAdapter,
};
