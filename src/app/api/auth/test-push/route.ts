import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { decryptWithServerKey } from "@/lib/crypto/server-crypto";
import {
  PUSH_PROVIDER_META,
  mergeEditedChannelConfig,
  parseStoredPushChannels,
  pushChannelConfigSchema,
  pushChannelPatchConfigSchema,
  sendPushViaConfig,
  type PushChannelConfig,
} from "@/lib/push";
import { consumeRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  /** 仅在登录态编辑已有渠道且沿用旧密钥时传入 */
  channelId: z.string().trim().min(1).max(64).optional(),
  config: pushChannelPatchConfigSchema,
});

/**
 * 已登录且已解锁会话专用的渠道测试推送接口（已彻底关闭匿名中继，防止滥用 Resend / 推送额度）。
 */
export const POST = withEncryptedApi(
  {
    requireAuth: true,
    requireBotId: true,
    sharedIngressLimit: {
      keyPrefix: "test-push-ingress",
      maxPerIp: 10,
      maxGlobal: 60,
      windowSeconds: 600,
    },
  },
  async ({ body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "推送配置参数错误", 400);
    }

    const userLimit = await consumeRateLimit({
      key: `test-push-user:${session!.uid}`,
      maxRequests: 6,
      windowSeconds: 600,
    });
    if (!userLimit.allowed) {
      throw new ApiError(
        `测试推送过于频繁，请 ${userLimit.retryAfterSeconds} 秒后再试`,
        429
      );
    }

    let resolvedConfig: PushChannelConfig;
    if (parsed.data.channelId) {
      const db = getDb();
      const [user] = await db
        .select({ pushdeerKeyEnc: users.pushdeerKeyEnc })
        .from(users)
        .where(eq(users.id, session!.uid))
        .limit(1);
      if (!user) {
        throw new ApiError("账号不存在", 404);
      }
      const existingChannels = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      const existing = existingChannels.find(
        (c) => c.id === parsed.data.channelId
      );
      if (!existing) {
        throw new ApiError("目标推送渠道不存在", 404);
      }
      try {
        resolvedConfig = mergeEditedChannelConfig(
          existing.config,
          parsed.data.config
        ).config;
      } catch (err) {
        throw new ApiError(
          err instanceof Error ? err.message : "推送渠道配置不完整",
          400
        );
      }
    } else {
      const fullCheck = pushChannelConfigSchema.safeParse(parsed.data.config);
      if (!fullCheck.success) {
        throw new ApiError(
          fullCheck.error.issues[0]?.message || "请完整填写推送渠道配置",
          400
        );
      }
      resolvedConfig = fullCheck.data;
    }

    const providerName = PUSH_PROVIDER_META[resolvedConfig.type].name;
    const res = await sendPushViaConfig(resolvedConfig, {
      title: `xHome ${providerName} 推送测试成功`,
      body: `收到此消息说明你的 ${providerName} 渠道配置正确，可以用于接收 xHome 登录验证码、安全告警与待办提醒。`,
      markdownBody: `收到此消息说明你的 **${providerName}** 渠道配置正确，可以用于接收 xHome 登录验证码、安全告警与待办提醒。`,
      priority: "normal",
    });

    if (!res.ok) {
      throw new ApiError(res.error || `${providerName} 推送测试失败`, 400);
    }

    return { sent: true, type: resolvedConfig.type };
  }
);
