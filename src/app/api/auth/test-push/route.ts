import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getSystemPublicConfig } from "@/lib/bootstrap";
import { decryptWithServerKey, sha256Hex } from "@/lib/crypto/server-crypto";
import {
  PUSH_PROVIDER_META,
  getPushChannelFingerprint,
  mergeEditedChannelConfig,
  parseStoredPushChannels,
  pushChannelConfigSchema,
  pushChannelPatchConfigSchema,
  sendPushViaConfig,
  type PushChannelConfig,
} from "@/lib/push";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  /** 仅在登录态编辑已有渠道且沿用旧密钥时传入 */
  channelId: z.string().trim().min(1).max(64).optional(),
  config: pushChannelPatchConfigSchema,
});

export const POST = withEncryptedApi(
  {
    requireAuth: false,
    requireBotId: true,
    sharedIngressLimit: {
      keyPrefix: "test-push-ingress",
      maxPerIp: 10,
      maxGlobal: 60,
      windowSeconds: 600,
    },
  },
  async ({ req, body, session }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "推送配置参数错误", 400);
    }

    let resolvedConfig: PushChannelConfig;

    if (session) {
      // Never allow a locked or auto-lock-expired session to bypass the lock gate via test-push!
      if (session.isLocked) {
        throw new ApiError("当前会话处于锁定状态，请先输入个人密钥解锁", 423);
      }
      if (session.autoLockEnabled) {
        const idleMs = Date.now() - session.lastSeenAt.getTime();
        if (idleMs > Math.max(1, session.autoLockMinutes) * 60_000) {
          const neonSql = getNeonSql();
          await neonSql.transaction((tx) => [
            tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${session.uid}`}))`,
            tx`
              UPDATE sessions
              SET is_locked = true
              WHERE id = ${session.sid}::uuid
                AND user_id = ${session.uid}::uuid
                AND revoked_at IS NULL
            `,
          ]);
          throw new ApiError("长时间无操作，当前会话已自动锁定", 423);
        }
      }

      const userLimit = await consumeRateLimit({
        key: `test-push-user:${session.uid}`,
        maxRequests: 6,
        windowSeconds: 600,
      });
      if (!userLimit.allowed) {
        throw new ApiError(
          `测试推送过于频繁，请 ${userLimit.retryAfterSeconds} 秒后再试`,
          429
        );
      }

      if (parsed.data.channelId) {
        const db = getDb();
        const [user] = await db
          .select({ pushdeerKeyEnc: users.pushdeerKeyEnc })
          .from(users)
          .where(eq(users.id, session.uid))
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
    } else {
      // Anonymous test push is ONLY allowed when registration is enabled, with strict shared budgets
      const cfg = await getSystemPublicConfig();
      if (!cfg.registrationEnabled) {
        throw new ApiError("当前未开放注册，匿名测试推送已关闭", 403);
      }

      const fullCheck = pushChannelConfigSchema.safeParse(parsed.data.config);
      if (!fullCheck.success) {
        throw new ApiError(
          fullCheck.error.issues[0]?.message || "请完整填写推送渠道配置",
          400
        );
      }
      resolvedConfig = fullCheck.data;

      const targetHash = sha256Hex(getPushChannelFingerprint(resolvedConfig));
      const ip = getTrustedClientIp(req);
      const [ipLimit, keyLimit, globalLimit] = await Promise.all([
        consumeRateLimit({
          key: `test-push-ip:${sha256Hex(ip)}`,
          maxRequests: 4,
          windowSeconds: 600,
        }),
        consumeRateLimit({
          key: `test-push-key:${targetHash}`,
          maxRequests: 2,
          windowSeconds: 600,
        }),
        consumeRateLimit({
          key: "test-push-anon-global",
          maxRequests: 25,
          windowSeconds: 3600,
        }),
      ]);

      if (!ipLimit.allowed || !keyLimit.allowed || !globalLimit.allowed) {
        const wait = Math.max(
          ipLimit.retryAfterSeconds,
          keyLimit.retryAfterSeconds,
          globalLimit.retryAfterSeconds
        );
        throw new ApiError(`测试推送频率超限，请 ${wait} 秒后再试`, 429);
      }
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
