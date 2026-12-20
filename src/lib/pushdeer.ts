const DEFAULT_PUSHDEER_ENDPOINT = "https://api2.pushdeer.com/message/push";
const PUSHDEER_TIMEOUT_MS = 8_000;

export interface PushDeerResult {
  ok: boolean;
  error?: string;
}

export async function sendPushDeerMessage(
  pushkey: string,
  title: string,
  markdownBody?: string
): Promise<PushDeerResult> {
  if (!pushkey || !pushkey.trim()) {
    return { ok: false, error: "PushDeer Key 不能为空" };
  }

  const endpoint = process.env.PUSHDEER_ENDPOINT || DEFAULT_PUSHDEER_ENDPOINT;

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

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(PUSHDEER_TIMEOUT_MS),
    });

    const data = (await response.json().catch(() => null)) as {
      code?: number;
      error?: string;
      content?: { result?: string[] };
    } | null;

    if (!response.ok || (data && data.code !== 0)) {
      return {
        ok: false,
        error: data?.error || `PushDeer 推送失败 (HTTP ${response.status})`,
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
