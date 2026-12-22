import crypto from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  decryptWithServerKey,
  getCandidateOtpHashes,
  hashOtpCode,
  sha256Hex,
} from "@/lib/crypto/server-crypto";
import {
  MAX_PUSH_CHANNELS_PER_USER,
  PUSH_PROVIDER_META,
  getPushChannelFingerprint,
  mergeEditedChannelConfig,
  parseStoredPushChannels,
  pushChannelConfigSchema,
  pushChannelLabelSchema,
  pushChannelPatchConfigSchema,
  sendPushViaConfig,
  type PushChannelConfig,
} from "@/lib/push";
import { consumeRateLimit } from "@/lib/rate-limit";
import {
  PUSH_CHANNEL_OTP_TOKEN_MAX_AGE_SECONDS,
  PUSH_CHANNEL_VERIFIED_TOKEN_MAX_AGE_SECONDS,
  signPushChannelOtpToken,
  signPushChannelVerifiedToken,
  verifyPushChannelOtpToken,
} from "@/lib/session";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const MAX_CHANNEL_OTP_ATTEMPTS = 5;

const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("send"),
    editingChannelId: z.string().trim().min(1).max(64).optional(),
    label: pushChannelLabelSchema,
    config: pushChannelPatchConfigSchema,
    locale: z.enum(["zh", "en"]).default("zh"),
  }),
  z.object({
    action: z.literal("verify"),
    editingChannelId: z.string().trim().min(1).max(64).optional(),
    otpToken: z.string().min(20, "请先发送验证码").max(2048),
    otpCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "请输入 6 位数字验证码"),
    config: pushChannelPatchConfigSchema,
    locale: z.enum(["zh", "en"]).default("zh"),
  }),
]);

function constantTimeHashMatch(
  expectedHex: string,
  candidates: string[]
): boolean {
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  for (const cand of candidates) {
    const candBuf = Buffer.from(cand, "utf8");
    if (
      candBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candBuf, expectedBuf)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 新建推送渠道专用验证码接口：
 * - action="send"：直接向待绑定的新推送渠道发送 6 位数字验证码，并签发域隔离的短期 HMAC 令牌；
 * - action="verify"：校验 6 位验证码、防暴力枚举限流并一次性消费 `used_nonces`，签发绑定当前会话与渠道指纹的校验凭证。
 */
export const POST = withEncryptedApi(
  {
    requireAuth: true,
    sharedIngressLimit: {
      keyPrefix: "push-ch-otp-ingress",
      maxPerIp: 24,
      maxGlobal: 120,
      windowSeconds: 600,
    },
  },
  async ({ body, session }) => {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const uid = normalizeUuid(session!.uid);
    const sid = normalizeUuid(session!.sid);
    const isEn = parsed.data.locale === "en";

    const db = getDb();
    const [user] = await db
      .select({
        id: users.id,
        username: users.username,
        pushdeerKeyEnc: users.pushdeerKeyEnc,
        isActive: users.isActive,
        deletingAt: users.deletingAt,
      })
      .from(users)
      .where(eq(users.id, uid))
      .limit(1);

    if (!user || !user.isActive || user.deletingAt) {
      throw new ApiError(
        isEn ? "Account not found or disabled" : "用户不存在或已停用",
        404
      );
    }

    const existingChannels = parseStoredPushChannels(
      decryptWithServerKey(user.pushdeerKeyEnc)
    );
    const editingChannelId = parsed.data.editingChannelId;
    let resolvedConfig: PushChannelConfig;

    if (editingChannelId) {
      const targetExisting = existingChannels.find(
        (c) => c.id === editingChannelId
      );
      if (!targetExisting) {
        throw new ApiError(
          isEn
            ? "Target push channel not found. Refresh and retry."
            : "要编辑的推送渠道不存在，请刷新后重试",
          404
        );
      }
      try {
        const merged = mergeEditedChannelConfig(
          targetExisting.config,
          parsed.data.config
        );
        resolvedConfig = merged.config;
      } catch (err) {
        throw new ApiError(
          err instanceof Error
            ? err.message
            : isEn
              ? "Invalid push channel configuration"
              : "推送渠道配置无效",
          400
        );
      }
    } else {
      if (existingChannels.length >= MAX_PUSH_CHANNELS_PER_USER) {
        throw new ApiError(
          isEn
            ? `Up to ${MAX_PUSH_CHANNELS_PER_USER} push channels allowed per account`
            : `每个账号最多绑定 ${MAX_PUSH_CHANNELS_PER_USER} 个推送渠道`,
          400
        );
      }
      const fullCheck = pushChannelConfigSchema.safeParse(parsed.data.config);
      if (!fullCheck.success) {
        throw new ApiError(
          fullCheck.error.issues[0]?.message ||
            (isEn ? "Please complete push channel settings" : "请完整填写新推送渠道配置"),
          400
        );
      }
      resolvedConfig = fullCheck.data;
    }

    if (resolvedConfig.type === "email") {
      if (
        existingChannels.some(
          (c) => c.id !== editingChannelId && c.config.type === "email"
        )
      ) {
        throw new ApiError(
          isEn
            ? "Each account can link at most 1 email push channel. Edit the existing email channel instead."
            : "每个账号仅支持绑定 1 个邮箱推送渠道，如需更换请直接编辑现有邮箱渠道",
          400
        );
      }
      const targetEmail = resolvedConfig.email.trim().toLowerCase();
      const conflict = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.email, targetEmail), ne(users.id, uid)))
        .limit(1);
      if (conflict.length > 0) {
        throw new ApiError(
          isEn
            ? "This email address is already linked to another account"
            : "该邮箱已被其他账号绑定",
          409
        );
      }
    }

    const fp = sha256Hex(getPushChannelFingerprint(resolvedConfig));

    // 1. Send 6-digit verification code directly to the target push channel
    if (parsed.data.action === "send") {
      const [userLimit, fpLimit] = await Promise.all([
        consumeRateLimit({
          key: `push-ch-otp-user:${uid}`,
          maxRequests: 6,
          windowSeconds: 600,
        }),
        consumeRateLimit({
          key: `push-ch-otp-fp:${fp}`,
          maxRequests: 4,
          windowSeconds: 600,
        }),
      ]);

      if (!userLimit.allowed || !fpLimit.allowed) {
        const wait = Math.max(
          userLimit.retryAfterSeconds,
          fpLimit.retryAfterSeconds
        );
        throw new ApiError(
          isEn
            ? `Too many verification code requests. Retry in ${wait}s`
            : `获取验证码过于频繁，请 ${wait} 秒后再试`,
          429
        );
      }

      const providerName = PUSH_PROVIDER_META[resolvedConfig.type].name;
      const channelLabel =
        (parsed.data.label || "").trim().slice(0, 32) || providerName;
      const code = String(crypto.randomInt(100000, 1000000));
      const jti = crypto.randomUUID();

      const pushRes = await sendPushViaConfig(resolvedConfig, {
        title: isEn
          ? `xHome Channel Verification Code: ${code}`
          : `xHome 推送渠道验证码：${code}`,
        body: isEn
          ? [
              `Account: ${user.username}`,
              `Channel: ${channelLabel} (${providerName})`,
              `Code: ${code}`,
              `Valid for: 5 minutes`,
              `Enter this code in xHome Settings to verify this push channel.`,
            ].join("\n")
          : [
              `账号：${user.username}`,
              `渠道：${channelLabel}（${providerName}）`,
              `验证码：${code}`,
              `有效期：5 分钟`,
              `请在 xHome 安全设置页输入此验证码以完成推送渠道校验。`,
            ].join("\n"),
        markdownBody: isEn
          ? [
              `### xHome Push Channel Verification`,
              `- Account: **${user.username}**`,
              `- Channel: **${channelLabel}** (${providerName})`,
              `- Code: **\`${code}\`**`,
              `- Valid for: 5 minutes`,
              `- Enter this code in xHome Settings to verify this push channel.`,
            ].join("\n")
          : [
              `### xHome 推送渠道验证`,
              `- 账号：**${user.username}**`,
              `- 渠道：**${channelLabel}**（${providerName}）`,
              `- 验证码：**\`${code}\`**`,
              `- 有效期：5 分钟`,
              `- 请在 xHome 安全设置页输入此验证码以完成推送渠道校验。`,
            ].join("\n"),
        otpCode: code,
        priority: "high",
      });

      if (!pushRes.ok) {
        throw new ApiError(
          pushRes.error ||
            (isEn
              ? `Failed to send verification code via ${providerName}`
              : `通过 ${providerName} 发送验证码失败，请检查配置是否正确`),
          400
        );
      }

      const otpToken = await signPushChannelOtpToken(
        {
          jti,
          uid,
          sid,
          fp,
          ch: hashOtpCode(code, jti),
        },
        PUSH_CHANNEL_OTP_TOKEN_MAX_AGE_SECONDS
      );

      return {
        sent: true,
        otpToken,
        expiresInSeconds: PUSH_CHANNEL_OTP_TOKEN_MAX_AGE_SECONDS,
        type: resolvedConfig.type,
      };
    }

    // 2. Verify 6-digit OTP code and issue single-use verified proof token
    const { otpToken, otpCode } = parsed.data;
    const tokenPayload = await verifyPushChannelOtpToken(otpToken);
    if (!tokenPayload) {
      throw new ApiError(
        isEn
          ? "Verification code expired or invalid. Please send a new code."
          : "验证码已过期或无效，请重新获取验证码",
        400
      );
    }

    if (tokenPayload.uid !== uid || tokenPayload.sid !== sid) {
      throw new ApiError(
        isEn
          ? "Verification token does not match current session. Please resend."
          : "验证码会话不匹配，请重新获取验证码",
        403
      );
    }

    if (tokenPayload.fp !== fp) {
      throw new ApiError(
        isEn
          ? "Push channel configuration changed after sending the code. Please send a new code."
          : "推送渠道配置已修改，请重新发送验证码后再校验",
        400
      );
    }

    const attemptLimit = await consumeRateLimit({
      key: `push-ch-otp-try:${tokenPayload.jti}`,
      maxRequests: MAX_CHANNEL_OTP_ATTEMPTS,
      windowSeconds: PUSH_CHANNEL_OTP_TOKEN_MAX_AGE_SECONDS,
    });
    if (!attemptLimit.allowed) {
      throw new ApiError(
        isEn
          ? "Too many wrong attempts. Please request a new verification code."
          : "验证码错误次数过多，已作废，请重新获取验证码",
        429
      );
    }

    const candidateHashes = getCandidateOtpHashes(otpCode, tokenPayload.jti);
    if (!constantTimeHashMatch(tokenPayload.ch, candidateHashes)) {
      const remaining = Math.max(
        0,
        MAX_CHANNEL_OTP_ATTEMPTS - attemptLimit.count
      );
      throw new ApiError(
        isEn
          ? `Incorrect verification code (${remaining} attempts remaining)`
          : `验证码错误（还可重试 ${remaining} 次）`,
        400
      );
    }

    // Atomically consume the OTP challenge nonce once (blocks replay)
    const neonSql = getNeonSql();
    const otpNonceKey = `push-ch-otp:${tokenPayload.jti}`;
    const otpNonceExpiresAt = new Date(
      (tokenPayload.exp + 60) * 1000
    ).toISOString();
    const consumed = (await neonSql`
      INSERT INTO used_nonces (nonce, expires_at)
      VALUES (${otpNonceKey}::text, ${otpNonceExpiresAt}::timestamptz)
      ON CONFLICT (nonce) DO NOTHING
      RETURNING nonce
    `) as Array<{ nonce: string }>;

    if (consumed.length === 0) {
      throw new ApiError(
        isEn
          ? "This verification code has already been used. Please request a new one."
          : "该验证码已被使用，请重新获取验证码",
        409
      );
    }

    const verifiedToken = await signPushChannelVerifiedToken(
      {
        jti: crypto.randomUUID(),
        uid,
        sid,
        fp,
      },
      PUSH_CHANNEL_VERIFIED_TOKEN_MAX_AGE_SECONDS
    );

    return {
      verified: true,
      verifiedToken,
      expiresInSeconds: PUSH_CHANNEL_VERIFIED_TOKEN_MAX_AGE_SECONDS,
    };
  }
);
