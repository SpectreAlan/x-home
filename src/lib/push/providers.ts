import {
  normalizeBaseUrl,
  normalizePushDeerEndpoint,
  validatePublicHttpsUrl,
} from "./ssrf";
import type {
  BarkConfig,
  EmailConfig,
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
const DEFAULT_RESEND_API_URL = "https://api.resend.com/emails";
const DEFAULT_PUSH_TIMEOUT_MS = 15_000;
const MIN_PUSH_TIMEOUT_MS = 3_000;
const MAX_PUSH_TIMEOUT_MS = 25_000;

function resolvePushTimeoutMs(override?: number): number {
  const candidate =
    typeof override === "number"
      ? override
      : Number.parseInt(process.env.PUSH_TIMEOUT_MS || "", 10);
  if (!Number.isFinite(candidate) || candidate <= 0) {
    return DEFAULT_PUSH_TIMEOUT_MS;
  }
  return Math.min(
    Math.max(candidate, MIN_PUSH_TIMEOUT_MS),
    MAX_PUSH_TIMEOUT_MS
  );
}

export interface PushSendOptions {
  fetchImpl?: typeof fetch;
  /** 仅用于测试或环境变量覆盖默认 PushDeer 端点 */
  endpointOverride?: string;
  /** 单次出站推送超时时间（毫秒，默认 15000，支持环境变量 PUSH_TIMEOUT_MS 配置，范围 3000~25000） */
  timeoutMs?: number;
  /** 仅用于测试注入 Resend 凭据 */
  resendConfigOverride?: {
    apiKey: string;
    from: string;
    apiUrl?: string;
  };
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
      if (message.rawContent || !message.title.trim()) {
        form.set("text", getPlainBody(message));
        form.set("type", "text");
      } else {
        form.set("text", message.title);
        const desp = message.markdownBody ?? message.body;
        if (desp && desp.trim()) {
          form.set("desp", desp.trim());
          form.set("type", message.markdownBody ? "markdown" : "text");
        } else {
          form.set("type", "text");
        }
      }

      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(resolvePushTimeoutMs(opts?.timeoutMs)),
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
        body: getPlainBody(message),
        group: "xHome",
        level: message.priority === "urgent" ? "timeSensitive" : "active",
        isArchive: 1,
      };
      if (!message.rawContent && message.title.trim()) {
        payload.title = message.title;
      }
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
        signal: AbortSignal.timeout(resolvePushTimeoutMs(opts?.timeoutMs)),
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

      const ntfyPayload: Record<string, unknown> = {
        topic,
        message: getPlainBody(message),
        priority,
        tags: [message.otpCode ? "key" : "bell"],
      };
      if (!message.rawContent && message.title.trim()) {
        ntfyPayload.title = message.title;
      }

      const response = await fetchImpl(baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(ntfyPayload),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(resolvePushTimeoutMs(opts?.timeoutMs)),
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
      const trimmedTitle = message.rawContent ? "" : message.title.trim();
      const safeTitle = trimmedTitle ? escapeHtml(trimmedTitle) : "";
      let safeBody = escapeHtml(getPlainBody(message));
      if (message.otpCode) {
        const escapedCode = escapeHtml(message.otpCode);
        safeBody = safeBody.replace(
          escapedCode,
          `<code>${escapedCode}</code>`
        );
      }
      const htmlText = safeTitle ? `<b>${safeTitle}</b>\n\n${safeBody}` : safeBody;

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
        signal: AbortSignal.timeout(resolvePushTimeoutMs(opts?.timeoutMs)),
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
 * 5. Email 适配器（Resend HTTP API）
 * 使用零依赖原生 fetch 调用 `https://api.resend.com/emails`，
 * 严格校验 HTTP 2xx 且返回 JSON 包含有效邮件 `id`。
 * 为防止在 Resend 后台邮件列表或邮件头日志中直接暴露验证码，自动从邮件主题中剥离 otpCode。
 */
function sanitizeEmailSubject(message: PushMessage): string {
  let subject = message.title.trim();
  const code = message.otpCode?.trim();
  if (code) {
    const escapedCode = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    subject = subject
      .replace(new RegExp(`[：:\\-\\s]*${escapedCode}`, "g"), "")
      .replace(/[：:\-\s]+$/g, "")
      .trim();
  }
  return subject || "xHome 安全验证通知";
}

function buildEmailHtml(message: PushMessage, displayTitle: string): string {
  const safeTitle = escapeHtml(displayTitle);
  const plainLines = getPlainBody(message)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const otpBlock = message.otpCode
    ? `<div style="margin:20px 0;padding:18px 20px;border-radius:16px;background:#F2F2F7;text-align:center;">
         <div style="font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#6E6E73;margin-bottom:6px;">Verification Code</div>
         <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:32px;font-weight:700;letter-spacing:0.28em;color:#007AFF;">${escapeHtml(message.otpCode)}</div>
       </div>`
    : "";

  const bodyHtml = plainLines
    .map(
      (line) =>
        `<p style="margin:0 0 8px;font-size:14px;line-height:1.65;color:#1C1C1E;">${escapeHtml(line)}</p>`
    )
    .join("");

  return `<!doctype html>
<html>
<body style="margin:0;padding:24px 12px;background:#F5F5F7;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',Roboto,sans-serif;">
  <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border-radius:20px;padding:28px 24px;border:1px solid #E5E5EA;box-shadow:0 6px 24px rgba(0,0,0,0.04);">
    <div style="font-size:12px;font-weight:700;color:#007AFF;letter-spacing:0.04em;margin-bottom:8px;">xHome Vault</div>
    <h1 style="margin:0 0 14px;font-size:18px;line-height:1.4;color:#1C1C1E;">${safeTitle}</h1>
    ${otpBlock}
    <div>${bodyHtml}</div>
    <div style="margin-top:20px;padding-top:14px;border-top:1px solid #F2F2F7;font-size:11px;color:#8E8E93;">
      xHome Zero-Knowledge Encrypted Workspace
    </div>
  </div>
</body>
</html>`;
}

const emailAdapter: PushProviderAdapter<EmailConfig> = {
  type: "email",
  displayName: "Email",
  async send(config, message, opts) {
    const recipient = config.email.trim().toLowerCase();
    if (!recipient || !recipient.includes("@")) {
      return { ok: false, error: "收件邮箱地址无效" };
    }

    const apiKey = (
      opts?.resendConfigOverride?.apiKey ??
      process.env.RESEND_API_KEY ??
      ""
    ).trim();
    const from = (
      opts?.resendConfigOverride?.from ??
      process.env.RESEND_FROM_EMAIL ??
      ""
    ).trim();
    const apiUrl = (
      opts?.resendConfigOverride?.apiUrl ??
      process.env.RESEND_API_URL ??
      DEFAULT_RESEND_API_URL
    ).trim();

    if (!apiKey || !from) {
      return {
        ok: false,
        error: "服务端尚未配置 Resend 邮件环境变量（RESEND_API_KEY / RESEND_FROM_EMAIL）",
      };
    }

    const emailSubject = message.rawContent
      ? message.emailSubject?.trim() || "来自xHome的自定义消息"
      : sanitizeEmailSubject(message);
    const plainBody = getPlainBody(message);
    const emailPayload: Record<string, unknown> = {
      from,
      to: [recipient],
      subject: emailSubject,
      text: plainBody,
    };
    if (!message.rawContent) {
      emailPayload.html = buildEmailHtml(message, emailSubject);
    }

    const fetchImpl = opts?.fetchImpl ?? fetch;
    try {
      const response = await fetchImpl(apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(emailPayload),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(resolvePushTimeoutMs(opts?.timeoutMs)),
      });

      const data = (await response.json().catch(() => null)) as {
        id?: unknown;
        message?: unknown;
        name?: unknown;
      } | null;

      const apiMsg =
        data && typeof data === "object" && typeof data.message === "string"
          ? data.message.slice(0, 140)
          : undefined;

      if (!response.ok) {
        return {
          ok: false,
          error: apiMsg || `Resend 邮件发送失败 (HTTP ${response.status})`,
        };
      }

      if (!data || typeof data !== "object" || typeof data.id !== "string" || !data.id) {
        return {
          ok: false,
          error: apiMsg || "Resend 响应异常，未能确认邮件已投递",
        };
      }

      return { ok: true };
    } catch (err) {
      return handleNetworkError("Email (Resend)", err);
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
  email: emailAdapter,
};
