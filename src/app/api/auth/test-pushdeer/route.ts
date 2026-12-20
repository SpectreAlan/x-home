import { z } from "zod";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { sendPushDeerMessage } from "@/lib/pushdeer";

export const dynamic = "force-dynamic";

const schema = z.object({
  pushdeerKey: z.string().min(6, "请输入有效的 PushDeer Key").max(200),
});

export const POST = withEncryptedApi({ requireAuth: false }, async ({ body }) => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
  }

  const res = await sendPushDeerMessage(
    parsed.data.pushdeerKey,
    "xHome PushDeer 绑定测试成功",
    "收到此消息说明你的 **PushDeer Key** 配置正确，可以用于接收 xHome 登录验证码。"
  );

  if (!res.ok) {
    throw new ApiError(res.error || "PushDeer 推送测试失败", 400);
  }

  return { sent: true };
});
