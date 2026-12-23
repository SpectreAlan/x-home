import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { decryptWithServerKey } from "@/lib/crypto/server-crypto";
import {
  parseStoredPushChannels,
  sendPushToAll,
  sendPushViaChannel,
  sortPushChannelsDefaultFirst,
} from "@/lib/push";
import { consumeRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export const ALL_PUSH_CHANNELS_SENTINEL = "__ALL__";

const customPushSchema = z.object({
  /** 目标推送渠道 ID，传入 "__ALL__" 时向当前账号全部已绑定渠道并发推送 */
  channelId: z.string().trim().min(1, "请选择消息通道").max(64),
  /** 自定义推送内容 */
  content: z
    .string()
    .trim()
    .min(1, "请输入推送内容")
    .max(4000, "推送内容最多支持 4000 字"),
});

/**
 * 已登录且已解锁会话专用的自定义消息推送接口：
 * - 严格校验当前会话身份，仅允许向当前用户自身已绑定的推送渠道发送消息；
 * - 实施入口限流与单用户限流，防止推送额度滥用；
 * - 邮件通道使用固定脱敏主题，避免自定义内容出现在第三方邮件后台主题列表中。
 */
export const POST = withEncryptedApi(
  {
    requireAuth: true,
    sharedIngressLimit: {
      keyPrefix: "custom-push-ingress",
      maxPerIp: 20,
      maxGlobal: 120,
      windowSeconds: 600,
    },
  },
  async ({ req, body, session }) => {
    const parsed = customPushSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        parsed.error.issues[0]?.message || "推送参数格式不正确",
        400
      );
    }

    const userLimit = await consumeRateLimit({
      key: `custom-push-user:${session!.uid}`,
      maxRequests: 15,
      windowSeconds: 300,
    });
    if (!userLimit.allowed) {
      throw new ApiError(
        `推送过于频繁，请 ${userLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    const db = getDb();
    const [user] = await db
      .select({ pushdeerKeyEnc: users.pushdeerKeyEnc })
      .from(users)
      .where(eq(users.id, session!.uid))
      .limit(1);

    if (!user) {
      throw new ApiError("账号不存在", 404);
    }

    const channels = sortPushChannelsDefaultFirst(
      parseStoredPushChannels(decryptWithServerKey(user.pushdeerKeyEnc))
    );

    if (channels.length === 0) {
      throw new ApiError("尚未绑定任何消息通道，请先在安全与设置中添加", 400);
    }

    const isEn = req.headers.get("x-xhome-locale") === "en";
    const title = isEn ? "xHome Custom Message" : "xHome 消息推送";
    const content = parsed.data.content;
    const message = {
      title,
      body: content,
      markdownBody: content,
      priority: "normal" as const,
    };

    if (parsed.data.channelId === ALL_PUSH_CHANNELS_SENTINEL) {
      const res = await sendPushToAll(channels, message);
      if (!res.ok) {
        throw new ApiError(res.error || "消息推送失败", 400);
      }
      return {
        sent: true,
        deliveredCount: res.deliveredChannelIds.length,
        totalTargets: res.totalTargets,
      };
    }

    const target = channels.find((c) => c.id === parsed.data.channelId);
    if (!target) {
      throw new ApiError("目标消息通道不存在或已移除", 404);
    }

    const res = await sendPushViaChannel(target, message);
    if (!res.ok) {
      throw new ApiError(res.error || "消息推送失败", 400);
    }

    return {
      sent: true,
      deliveredCount: 1,
      totalTargets: 1,
      channelId: target.id,
    };
  }
);
