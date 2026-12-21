const DEFAULT_PUSHDEER_ENDPOINT = "https://api2.pushdeer.com/message/push";
const PUSHDEER_TIMEOUT_MS = 8_000;

export interface PushDeerResult {
  ok: boolean;
  error?: string;
}

export async function sendPushDeerMessage(
  pushkey: string,
  title: string,
  markdownBody?: string,
  opts?: { fetchImpl?: typeof fetch; endpointOverride?: string }
): Promise<PushDeerResult> {
  if (!pushkey || !pushkey.trim()) {
    return { ok: false, error: "PushDeer Key 不能为空" };
  }

  const endpoint =
    opts?.endpointOverride ||
    process.env.PUSHDEER_ENDPOINT ||
    DEFAULT_PUSHDEER_ENDPOINT;
  const fetchImpl = opts?.fetchImpl ?? fetch;

  try {
    const form = new URLSearchParams();
    form.set("pushkey", pushkey.trim());
    form.set("text", title);
    if (markdownBody) {
      form.set("desp", markdownBody);
      form.set("type", "markdown");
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
      signal: AbortSignal.timeout(PUSHDEER_TIMEOUT_MS),
    });

    const data = (await response.json().catch(() => null)) as {
      code?: unknown;
      error?: unknown;
      content?: { result?: string[] };
    } | null;

    const apiError =
      data && typeof data === "object" && typeof data.error === "string"
        ? data.error
        : undefined;

    // Strictly require BOTH HTTP 2xx AND valid JSON object with `code === 0`!
    // Prevents 2xx HTML/proxy/non-JSON responses from falsely reporting delivery success.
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
    if (err instanceof Error && err.name === "TimeoutError") {
      return { ok: false, error: "PushDeer 推送超时，请稍后重试" };
    }
    return {
      ok: false,
      error: "PushDeer 服务暂时不可用，请稍后重试",
    };
  }
}

export async function sendLoginOtpViaPushDeer(
  pushkey: string,
  username: string,
  code: string
): Promise<PushDeerResult> {
  const title = `xHome 登录验证码：${code}`;
  const body = [
    `### xHome 安全登录验证`,
    `- 账号：**${username}**`,
    `- 验证码：**\`${code}\`**`,
    `- 有效期：5 分钟`,
    `- 如非本人操作，请立即修改登录密码。`,
  ].join("\n");

  return sendPushDeerMessage(pushkey, title, body);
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

export async function sendSuspiciousLoginAlertViaPushDeer(
  pushkey: string,
  params: {
    username: string;
    failedCount: number;
    windowMinutes: number;
    clientIp: string;
    circuitBreakerTriggered: boolean;
  },
  opts?: { fetchImpl?: typeof fetch; endpointOverride?: string }
): Promise<PushDeerResult> {
  const maskedIp = maskClientIp(params.clientIp);
  const title = params.circuitBreakerTriggered
    ? `xHome 安全熔断：账号 ${params.username} 异常登录已临时拦截`
    : `xHome 安全告警：账号 ${params.username} 检测到异常登录尝试`;

  const body = [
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

  return sendPushDeerMessage(pushkey, title, body, opts);
}

export async function sendReminderAlertViaPushDeer(
  pushkey: string,
  params: {
    title: string;
    phase: "advance" | "due";
    eventTimeText?: string;
    advanceLabel?: string | null;
    repeatLabel?: string | null;
  },
  opts?: { fetchImpl?: typeof fetch; endpointOverride?: string }
): Promise<PushDeerResult> {
  const safeTitle = (params.title || "未命名提醒事项").trim().slice(0, 120);
  const heading =
    params.phase === "advance"
      ? `⏰ xHome 提前提醒：${safeTitle}`
      : `🔔 xHome 到点提醒：${safeTitle}`;

  const lines = [
    params.phase === "advance"
      ? `### ⏰ 提醒事项 · 提前通知${params.advanceLabel ? `（${params.advanceLabel}）` : ""}`
      : `### 🔔 提醒事项 · 到点通知`,
    `- 事项：**${safeTitle}**`,
  ];
  if (params.eventTimeText) {
    lines.push(`- 计划时间：\`${params.eventTimeText}\``);
  }
  if (params.repeatLabel) {
    lines.push(`- 重复规则：${params.repeatLabel}`);
  }
  lines.push(`- 提示：完成后可在 xHome 首页或提醒事项页点击「完成」关闭或进入下一周期。`);

  return sendPushDeerMessage(pushkey, heading, lines.join("\n"), opts);
}
