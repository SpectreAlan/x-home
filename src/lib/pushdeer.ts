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
