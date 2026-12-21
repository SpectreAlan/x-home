import { z } from "zod";
import { getNeonSql } from "@/db";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import { getSystemPublicConfig } from "@/lib/bootstrap";
import { sha256Hex } from "@/lib/crypto/server-crypto";
import { sendPushDeerMessage } from "@/lib/pushdeer";
import { consumeRateLimit, getTrustedClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  pushdeerKey: z.string().trim().min(6, "请输入有效的 PushDeer Key").max(200),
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
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const keyHash = sha256Hex(parsed.data.pushdeerKey);

    if (session) {
      // Never allow a locked or auto-lock-expired session to bypass the lock gate via test-pushdeer!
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

      // Authenticated unlocked user updating PushDeer binding in settings
      const userLimit = await consumeRateLimit({
        key: `test-push-user:${session.uid}`,
        maxRequests: 5,
        windowSeconds: 600,
      });
      if (!userLimit.allowed) {
        throw new ApiError(
          `测试推送过于频繁，请 ${userLimit.retryAfterSeconds} 秒后再试`,
          429
        );
      }
    } else {
      // Anonymous test push is ONLY allowed when registration is enabled, with strict shared budgets
      const cfg = await getSystemPublicConfig();
      if (!cfg.registrationEnabled) {
        throw new ApiError("当前未开放注册，匿名测试推送已关闭", 403);
      }

      const ip = getTrustedClientIp(req);
      const [ipLimit, keyLimit, globalLimit] = await Promise.all([
        consumeRateLimit({
          key: `test-push-ip:${sha256Hex(ip)}`,
          maxRequests: 3,
          windowSeconds: 600,
        }),
        consumeRateLimit({
          key: `test-push-key:${keyHash}`,
          maxRequests: 2,
          windowSeconds: 600,
        }),
        consumeRateLimit({
          key: "test-push-anon-global",
          maxRequests: 20,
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

    const res = await sendPushDeerMessage(
      parsed.data.pushdeerKey,
      "xHome PushDeer 绑定测试成功",
      "收到此消息说明你的 **PushDeer Key** 配置正确，可以用于接收 xHome 登录验证码。"
    );

    if (!res.ok) {
      throw new ApiError(res.error || "PushDeer 推送测试失败", 400);
    }

    return { sent: true };
  }
);
