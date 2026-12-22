import crypto from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  USERNAME_CHANGE_COOLDOWN_MS,
  validateAccountPassword,
  validateUsername,
} from "@/lib/auth-validation";
import {
  decryptWithServerKey,
  encryptWithServerKey,
  hashDekProofForStorage,
  hashPasswordAsync,
  sha256Hex,
  verifyPasswordAsync,
  verifyStoredDekProof,
} from "@/lib/crypto/server-crypto";
import { isValidStrictVaultSalt } from "@/lib/crypto/vault";
import {
  MAX_PUSH_CHANNELS_PER_USER,
  PUSH_PROVIDER_META,
  createStoredPushChannel,
  extractPrimaryEmailFromChannels,
  getDefaultLabelForType,
  getPushChannelFingerprint,
  mergeEditedChannelConfig,
  normalizeDefaultFlag,
  parseStoredPushChannels,
  pushChannelConfigSchema,
  pushChannelLabelSchema,
  pushChannelPatchConfigSchema,
  sendPushWithFallback,
  serializePushChannelStore,
  toPublicPushChannels,
  type StoredPushChannel,
} from "@/lib/push";
import { consumeRateLimit } from "@/lib/rate-limit";
import {
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  getSessionCookieOptions,
  signSessionToken,
  verifyPushChannelVerifiedToken,
} from "@/lib/session";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("upsert-push-channel"),
    currentPassword: z.string().min(1, "请输入当前登录密码以验证身份"),
    dekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
    channelId: z.string().trim().min(1).max(64).optional(),
    label: pushChannelLabelSchema,
    isDefault: z.boolean().optional(),
    config: pushChannelPatchConfigSchema,
    /** 新建渠道时必须传入 `/api/auth/push-channel-otp` 校验通过后签发的一次性凭证 */
    verifiedToken: z.string().min(20).max(2048).optional(),
  }),
  z.object({
    action: z.literal("delete-push-channel"),
    currentPassword: z.string().min(1, "请输入当前登录密码以验证身份"),
    dekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
    channelId: z.string().trim().min(1, "缺少渠道 ID").max(64),
  }),
  z.object({
    action: z.literal("set-default-push-channel"),
    currentPassword: z.string().min(1, "请输入当前登录密码以验证身份"),
    dekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
    channelId: z.string().trim().min(1, "缺少渠道 ID").max(64),
  }),
  z.object({
    action: z.literal("update-locale"),
    locale: z.enum(["zh", "en"]),
  }),
  z.object({
    action: z.literal("update-reminder-prefs"),
    reminderSoundEnabled: z.boolean(),
    reminderPushEnabled: z.boolean(),
    reminderPushMode: z.enum(["all", "selected"]).optional(),
    reminderPushChannelIds: z
      .array(z.string().trim().min(1).max(64))
      .max(20)
      .optional(),
  }),
  z.object({
    action: z.literal("update-username"),
    currentPassword: z.string().min(1, "请输入当前登录密码").max(128),
    newUsername: z
      .string()
      .trim()
      .superRefine((val, ctx) => {
        const check = validateUsername(val, "zh");
        if (!check.ok) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: check.error,
          });
        }
      }),
  }),
  z.object({
    action: z.literal("update-password"),
    currentPassword: z.string().min(1, "请输入当前密码").max(128),
    newPassword: z.string().superRefine((val, ctx) => {
      const check = validateAccountPassword(val, "zh");
      if (!check.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: check.error,
        });
      }
    }),
  }),
  z.object({
    action: z.literal("update-auto-lock"),
    autoLockEnabled: z.boolean(),
    autoLockMinutes: z
      .number()
      .int()
      .min(1, "最少 1 分钟")
      .max(1440, "最多 1440 分钟"),
    currentPassword: z.string().min(1).max(128).optional(),
  }),
  z.object({
    action: z.literal("update-vault-key"),
    currentPassword: z.string().min(1, "请输入当前登录密码"),
    dekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
    newDekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
    vaultSalt: z
      .string()
      .min(20)
      .max(96)
      .refine(
        (v) => isValidStrictVaultSalt(v),
        "KDF 参数必须为标准 PBKDF2-SHA256 且 ≥600,000 次迭代与 16 字节随机盐"
      ),
    dekWrappedUser: z.string().min(20).max(512),
  }),
]);

async function enforceReauthRateLimit(userId: string, sessionId: string) {
  const [sessLim, userLim] = await Promise.all([
    consumeRateLimit({
      key: `reauth-sess:${sessionId}`,
      maxRequests: 6,
      windowSeconds: 600,
    }),
    consumeRateLimit({
      key: `reauth-user:${userId}`,
      maxRequests: 10,
      windowSeconds: 600,
    }),
  ]);
  if (!sessLim.allowed || !userLim.allowed) {
    const wait = Math.max(sessLim.retryAfterSeconds, userLim.retryAfterSeconds);
    throw new ApiError(`敏感操作密码验证过于频繁，请 ${wait} 秒后再试`, 429);
  }
}

async function commitPushChannelsAtomically(params: {
  uid: string;
  sid: string;
  expectedVersion: number;
  nextVersion: number;
  newPushEnc: string;
  nextReminderChannelIds?: string[];
  syncEmail?: { value: string | null };
  consumeNonce?: { key: string; expiresAtIso: string };
}): Promise<boolean> {
  const {
    uid,
    sid,
    expectedVersion,
    nextVersion,
    newPushEnc,
    nextReminderChannelIds,
    syncEmail,
    consumeNonce,
  } = params;
  const reminderIdsJson =
    nextReminderChannelIds !== undefined
      ? JSON.stringify(nextReminderChannelIds)
      : null;
  const shouldSyncEmail = syncEmail !== undefined;
  const nextEmailVal = syncEmail?.value ?? null;
  const neonSql = getNeonSql();
  const txRes = consumeNonce
    ? await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          WITH locked_session AS (
            SELECT id FROM sessions
            WHERE id = ${sid}::uuid
              AND user_id = ${uid}::uuid
              AND revoked_at IS NULL
              AND is_locked = false
              AND credential_version = ${expectedVersion}::int
              AND expires_at > now()
            FOR UPDATE
          ),
          consumed_nonce AS (
            INSERT INTO used_nonces (nonce, expires_at)
            SELECT ${consumeNonce.key}::text, ${consumeNonce.expiresAtIso}::timestamptz
            WHERE EXISTS (SELECT 1 FROM locked_session)
            ON CONFLICT (nonce) DO NOTHING
            RETURNING nonce
          ),
          updated_user AS (
            UPDATE users
            SET pushdeer_key_enc = ${newPushEnc}::text,
                email = CASE WHEN ${shouldSyncEmail}::boolean THEN ${nextEmailVal}::text ELSE email END,
                reminder_push_channel_ids = COALESCE(${reminderIdsJson}::jsonb, reminder_push_channel_ids),
                credential_version = ${nextVersion}::int
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = ${expectedVersion}::int
              AND EXISTS (SELECT 1 FROM locked_session)
              AND EXISTS (SELECT 1 FROM consumed_nonce)
              AND (
                NOT ${shouldSyncEmail}::boolean
                OR ${nextEmailVal}::text IS NULL
                OR NOT EXISTS (
                  SELECT 1 FROM users u2
                  WHERE u2.email = ${nextEmailVal}::text AND u2.id != ${uid}::uuid
                )
              )
            RETURNING id, credential_version
          ),
          sync_curr AS (
            UPDATE sessions
            SET credential_version = (SELECT credential_version FROM updated_user),
                last_seen_at = now()
            WHERE id IN (SELECT id FROM locked_session)
              AND EXISTS (SELECT 1 FROM updated_user)
          ),
          revoke_others AS (
            UPDATE sessions
            SET revoked_at = now()
            WHERE user_id = ${uid}::uuid
              AND id != ${sid}::uuid
              AND revoked_at IS NULL
              AND EXISTS (SELECT 1 FROM updated_user)
          ),
          purge_otps AS (
            DELETE FROM otp_challenges
            WHERE user_id = ${uid}::uuid
              AND EXISTS (SELECT 1 FROM updated_user)
          )
          SELECT id FROM updated_user
        `,
      ])
    : await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          WITH locked_session AS (
            SELECT id FROM sessions
            WHERE id = ${sid}::uuid
              AND user_id = ${uid}::uuid
              AND revoked_at IS NULL
              AND is_locked = false
              AND credential_version = ${expectedVersion}::int
              AND expires_at > now()
            FOR UPDATE
          ),
          updated_user AS (
            UPDATE users
            SET pushdeer_key_enc = ${newPushEnc}::text,
                email = CASE WHEN ${shouldSyncEmail}::boolean THEN ${nextEmailVal}::text ELSE email END,
                reminder_push_channel_ids = COALESCE(${reminderIdsJson}::jsonb, reminder_push_channel_ids),
                credential_version = ${nextVersion}::int
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = ${expectedVersion}::int
              AND EXISTS (SELECT 1 FROM locked_session)
              AND (
                NOT ${shouldSyncEmail}::boolean
                OR ${nextEmailVal}::text IS NULL
                OR NOT EXISTS (
                  SELECT 1 FROM users u2
                  WHERE u2.email = ${nextEmailVal}::text AND u2.id != ${uid}::uuid
                )
              )
            RETURNING id, credential_version
          ),
          sync_curr AS (
            UPDATE sessions
            SET credential_version = (SELECT credential_version FROM updated_user),
                last_seen_at = now()
            WHERE id IN (SELECT id FROM locked_session)
              AND EXISTS (SELECT 1 FROM updated_user)
          ),
          revoke_others AS (
            UPDATE sessions
            SET revoked_at = now()
            WHERE user_id = ${uid}::uuid
              AND id != ${sid}::uuid
              AND revoked_at IS NULL
              AND EXISTS (SELECT 1 FROM updated_user)
          ),
          purge_otps AS (
            DELETE FROM otp_challenges
            WHERE user_id = ${uid}::uuid
              AND EXISTS (SELECT 1 FROM updated_user)
          )
          SELECT id FROM updated_user
        `,
      ]);

  const updatedUser = txRes[1] as Array<{ id: string }>;
  return updatedUser.length > 0;
}

export const POST = withEncryptedApi(
  { requireAuth: true },
  async ({ req, body, session, applyResponse }) => {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message || "参数错误", 400);
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, session!.uid))
      .limit(1);

    if (!user || !user.isActive || user.deletingAt) {
      throw new ApiError("用户不存在或已停用", 404);
    }

    const uid = normalizeUuid(user.id);
    const expectedVersion = user.credentialVersion;
    const nextVersion = expectedVersion + 1;
    const sid = normalizeUuid(session!.sid);
    const neonSql = getNeonSql();

    // 1. Add or edit a push channel (requires password + Vault Key re-auth)
    if (parsed.data.action === "upsert-push-channel") {
      const input = parsed.data;
      await enforceReauthRateLimit(uid, sid);
      const pwdOk = await verifyPasswordAsync(
        input.currentPassword,
        user.passwordHash
      );
      if (!pwdOk) {
        throw new ApiError("当前登录密码不正确", 400);
      }
      if (
        !user.dekProofHash ||
        !verifyStoredDekProof(input.dekProof, user.dekProofHash)
      ) {
        throw new ApiError("个人密钥校验未通过，无法修改推送渠道配置", 403);
      }

      const existingChannels = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      const nowIso = new Date().toISOString();
      let nextChannels: StoredPushChannel[];
      let targetChannel: StoredPushChannel;
      let requiresOtpProof = false;
      let isAddingNew = false;
      let consumeNonce: { key: string; expiresAtIso: string } | undefined;

      if (input.channelId) {
        const idx = existingChannels.findIndex(
          (c) => c.id === input.channelId
        );
        if (idx === -1) {
          throw new ApiError("要修改的推送渠道不存在，请刷新后重试", 404);
        }
        const current = existingChannels[idx];
        let merged;
        try {
          merged = mergeEditedChannelConfig(current.config, input.config);
        } catch (err) {
          throw new ApiError(
            err instanceof Error ? err.message : "推送渠道配置无效",
            400
          );
        }
        // 编辑渠道一旦变更投递目标/密钥/类型，必须先通过 6 位 OTP 校验所有权（防未验证绑定他人邮箱与拼错自锁）
        requiresOtpProof = merged.configChanged;
        const cleanLabel =
          (input.label || "").trim().slice(0, 32) ||
          current.label ||
          getDefaultLabelForType(merged.config.type);

        targetChannel = {
          ...current,
          label: cleanLabel,
          isDefault:
            input.isDefault !== undefined
              ? input.isDefault
              : current.isDefault,
          config: merged.config,
          updatedAt: nowIso,
        };

        nextChannels = existingChannels.map((ch, i) => {
          if (i === idx) return targetChannel;
          if (targetChannel.isDefault) return { ...ch, isDefault: false };
          return ch;
        });
      } else {
        isAddingNew = true;
        requiresOtpProof = true;
        if (existingChannels.length >= MAX_PUSH_CHANNELS_PER_USER) {
          throw new ApiError(
            `每个账号最多绑定 ${MAX_PUSH_CHANNELS_PER_USER} 个推送渠道`,
            400
          );
        }
        const fullCheck = pushChannelConfigSchema.safeParse(input.config);
        if (!fullCheck.success) {
          throw new ApiError(
            fullCheck.error.issues[0]?.message || "请完整填写新推送渠道配置",
            400
          );
        }

        const setAsDefault =
          existingChannels.length === 0 || Boolean(input.isDefault);
        targetChannel = createStoredPushChannel({
          id: crypto.randomUUID(),
          label: input.label,
          isDefault: setAsDefault,
          config: fullCheck.data,
          nowIso,
        });
        nextChannels = [
          ...existingChannels.map((ch) =>
            setAsDefault ? { ...ch, isDefault: false } : ch
          ),
          targetChannel,
        ];
      }

      if (requiresOtpProof) {
        const verifiedPayload = await verifyPushChannelVerifiedToken(
          input.verifiedToken
        );
        if (!verifiedPayload) {
          throw new ApiError(
            "请先向新目标渠道发送并校验 6 位验证码（校验凭证无效或已过期）",
            400
          );
        }
        const expectedFp = sha256Hex(
          getPushChannelFingerprint(targetChannel.config)
        );
        if (
          verifiedPayload.uid !== uid ||
          verifiedPayload.sid !== sid ||
          verifiedPayload.fp !== expectedFp
        ) {
          throw new ApiError(
            "推送渠道配置已变更或会话不匹配，请重新获取并校验验证码",
            400
          );
        }
        consumeNonce = {
          key: `push-ch-verified:${verifiedPayload.jti}`,
          expiresAtIso: new Date(
            (verifiedPayload.exp + 60) * 1000
          ).toISOString(),
        };
      }

      nextChannels = normalizeDefaultFlag(nextChannels);

      // 每个账号最多绑定 1 个邮箱推送渠道（确保邮箱登录 1:1 无歧义）
      const emailChannels = nextChannels.filter(
        (c) => c.config.type === "email"
      );
      if (emailChannels.length > 1) {
        throw new ApiError(
          "每个账号仅支持绑定 1 个邮箱推送渠道，如需更换请直接编辑现有邮箱渠道",
          400
        );
      }
      const nextBoundEmail = extractPrimaryEmailFromChannels(nextChannels);
      if (nextBoundEmail) {
        const emailConflict = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.email, nextBoundEmail), ne(users.id, uid)))
          .limit(1);
        if (emailConflict.length > 0) {
          throw new ApiError("该邮箱已被其他账号绑定", 409);
        }
      }

      const newPushEnc = encryptWithServerKey(
        serializePushChannelStore(nextChannels)
      );
      const committed = await commitPushChannelsAtomically({
        uid,
        sid,
        expectedVersion,
        nextVersion,
        newPushEnc,
        syncEmail: { value: nextBoundEmail },
        consumeNonce,
      });

      if (!committed) {
        throw new ApiError(
          requiresOtpProof
            ? "验证码凭证已被使用、邮箱已被占用或会话状态已变更，请重试"
            : "安全状态已并发变更、邮箱已被占用或当前会话已失效，请刷新后重试",
          409
        );
      }

      // Notify previously existing channels (other than the newly verified one) about the security change
      const otherOldChannels = existingChannels.filter(
        (c) => c.id !== targetChannel.id
      );
      if (otherOldChannels.length > 0) {
        const providerName = PUSH_PROVIDER_META[targetChannel.config.type].name;
        await sendPushWithFallback(otherOldChannels, {
          title: `xHome 安全告警：推送渠道配置已变更`,
          body: `你的账号 ${user.username} 刚刚${isAddingNew ? "新增" : "修改"}了二次验证推送渠道「${targetChannel.label} (${providerName})」，并已注销其他设备会话。如非本人操作，请立即修改登录密码。`,
          markdownBody: `你的账号 **${user.username}** 刚刚${isAddingNew ? "新增" : "修改"}了二次验证推送渠道 **${targetChannel.label} (${providerName})**，并已注销其他设备会话。如非本人操作，请立即修改登录密码。`,
          priority: "high",
        }).catch(() => {});
      }

      return {
        updated: true,
        email: nextBoundEmail,
        pushChannels: toPublicPushChannels(nextChannels, {
          includeServerUrl: true,
        }),
      };
    }

    // 2. Delete an existing push channel (must keep at least 1 channel)
    if (parsed.data.action === "delete-push-channel") {
      const input = parsed.data;
      await enforceReauthRateLimit(uid, sid);
      const pwdOk = await verifyPasswordAsync(
        input.currentPassword,
        user.passwordHash
      );
      if (!pwdOk) {
        throw new ApiError("当前登录密码不正确", 400);
      }
      if (
        !user.dekProofHash ||
        !verifyStoredDekProof(input.dekProof, user.dekProofHash)
      ) {
        throw new ApiError("个人密钥校验未通过，无法删除推送渠道", 403);
      }

      const existingChannels = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      const target = existingChannels.find((c) => c.id === input.channelId);
      if (!target) {
        throw new ApiError("目标推送渠道不存在", 404);
      }
      if (existingChannels.length <= 1) {
        throw new ApiError("至少需保留 1 个登录验证推送渠道，无法删除最后一个", 400);
      }

      const nextChannels = normalizeDefaultFlag(
        existingChannels.filter((c) => c.id !== target.id)
      );
      const newPushEnc = encryptWithServerKey(
        serializePushChannelStore(nextChannels)
      );

      // Prune deleted channel ID from reminder_push_channel_ids; if in "selected" mode and empty, fall back to the remaining default channel
      const remainingIds = new Set(nextChannels.map((c) => c.id));
      let nextReminderChannelIds = (
        Array.isArray(user.reminderPushChannelIds)
          ? user.reminderPushChannelIds
          : []
      ).filter((id) => id !== target.id && remainingIds.has(id));
      if (
        user.reminderPushMode === "selected" &&
        nextReminderChannelIds.length === 0 &&
        nextChannels.length > 0
      ) {
        const fallbackDefault =
          nextChannels.find((c) => c.isDefault) || nextChannels[0];
        nextReminderChannelIds = [fallbackDefault.id];
      }

      const nextBoundEmail = extractPrimaryEmailFromChannels(nextChannels);
      const committed = await commitPushChannelsAtomically({
        uid,
        sid,
        expectedVersion,
        nextVersion,
        newPushEnc,
        nextReminderChannelIds,
        syncEmail: { value: nextBoundEmail },
      });

      if (!committed) {
        throw new ApiError("安全状态已并发变更或当前会话已失效，请刷新后重试", 409);
      }

      const providerName = PUSH_PROVIDER_META[target.config.type].name;
      await sendPushWithFallback(nextChannels, {
        title: `xHome 安全通知：已移除推送渠道`,
        body: `你的账号 ${user.username} 已删除推送渠道「${target.label} (${providerName})」，并已注销其他设备会话。如非本人操作，请立即修改登录密码。`,
        markdownBody: `你的账号 **${user.username}** 已删除推送渠道 **${target.label} (${providerName})**，并已注销其他设备会话。如非本人操作，请立即修改登录密码。`,
        priority: "high",
      }).catch(() => {});

      return {
        updated: true,
        email: nextBoundEmail,
        pushChannels: toPublicPushChannels(nextChannels, {
          includeServerUrl: true,
        }),
        reminderPushChannelIds: nextReminderChannelIds,
      };
    }

    // 3. Set default push channel (used by reminders, security alerts, and pre-selected at login)
    if (parsed.data.action === "set-default-push-channel") {
      const input = parsed.data;
      await enforceReauthRateLimit(uid, sid);
      const pwdOk = await verifyPasswordAsync(
        input.currentPassword,
        user.passwordHash
      );
      if (!pwdOk) {
        throw new ApiError("当前登录密码不正确", 400);
      }
      if (
        !user.dekProofHash ||
        !verifyStoredDekProof(input.dekProof, user.dekProofHash)
      ) {
        throw new ApiError("个人密钥校验未通过，无法更改默认推送渠道", 403);
      }

      const existingChannels = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      if (!existingChannels.some((c) => c.id === input.channelId)) {
        throw new ApiError("目标推送渠道不存在", 404);
      }

      const nowIso = new Date().toISOString();
      const nextChannels = normalizeDefaultFlag(
        existingChannels.map((c) => ({
          ...c,
          isDefault: c.id === input.channelId,
          updatedAt: c.id === input.channelId ? nowIso : c.updatedAt,
        }))
      );

      const newPushEnc = encryptWithServerKey(
        serializePushChannelStore(nextChannels)
      );

      const committed = await commitPushChannelsAtomically({
        uid,
        sid,
        expectedVersion,
        nextVersion,
        newPushEnc,
      });

      if (!committed) {
        throw new ApiError("安全状态已并发变更或当前会话已失效，请刷新后重试", 409);
      }

      return {
        updated: true,
        pushChannels: toPublicPushChannels(nextChannels, {
          includeServerUrl: true,
        }),
      };
    }

    if (parsed.data.action === "update-locale") {
      const nextLocale = parsed.data.locale;
      const txRes = await neonSql.transaction((tx) => [
        tx`
          WITH active_session AS (
            SELECT id FROM sessions
            WHERE id = ${sid}::uuid
              AND user_id = ${uid}::uuid
              AND revoked_at IS NULL
              AND is_locked = false
              AND credential_version = ${expectedVersion}::int
              AND expires_at > now()
          ),
          updated_user AS (
            UPDATE users
            SET locale = ${nextLocale}::text
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND EXISTS (SELECT 1 FROM active_session)
            RETURNING id, locale
          ),
          touch_session AS (
            UPDATE sessions
            SET last_seen_at = now()
            WHERE id IN (SELECT id FROM active_session)
              AND EXISTS (SELECT 1 FROM updated_user)
          )
          SELECT id, locale FROM updated_user
        `,
      ]);
      const updatedRows = txRes[0] as Array<{ id: string; locale: string }>;
      if (updatedRows.length === 0) {
        throw new ApiError("当前会话已失效或处于锁定状态，请刷新后重试", 409);
      }
      return {
        updated: true,
        locale: nextLocale,
      };
    }

    if (parsed.data.action === "update-reminder-prefs") {
      const { reminderSoundEnabled, reminderPushEnabled } = parsed.data;
      const nextMode: "all" | "selected" =
        parsed.data.reminderPushMode ??
        (user.reminderPushMode === "selected" ? "selected" : "all");

      const existingChannels = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      const ownedIds = new Set(existingChannels.map((c) => c.id));
      const rawSelectedIds =
        parsed.data.reminderPushChannelIds !== undefined
          ? parsed.data.reminderPushChannelIds
          : Array.isArray(user.reminderPushChannelIds)
            ? user.reminderPushChannelIds
            : [];
      const validSelectedIds = Array.from(
        new Set(rawSelectedIds.filter((id) => ownedIds.has(id)))
      );

      if (
        reminderPushEnabled &&
        nextMode === "selected" &&
        existingChannels.length > 0 &&
        validSelectedIds.length === 0
      ) {
        throw new ApiError("请至少选择 1 个事件提醒推送通道", 400);
      }

      const selectedJson = JSON.stringify(validSelectedIds);
      const txRes = await neonSql.transaction((tx) => [
        tx`
          WITH active_session AS (
            SELECT id FROM sessions
            WHERE id = ${sid}::uuid
              AND user_id = ${uid}::uuid
              AND revoked_at IS NULL
              AND is_locked = false
              AND credential_version = ${expectedVersion}::int
              AND expires_at > now()
          ),
          updated_user AS (
            UPDATE users
            SET reminder_sound_enabled = ${reminderSoundEnabled}::boolean,
                reminder_push_enabled = ${reminderPushEnabled}::boolean,
                reminder_push_mode = ${nextMode}::text,
                reminder_push_channel_ids = ${selectedJson}::jsonb
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND EXISTS (SELECT 1 FROM active_session)
            RETURNING id, reminder_sound_enabled, reminder_push_enabled, reminder_push_mode, reminder_push_channel_ids
          ),
          touch_session AS (
            UPDATE sessions
            SET last_seen_at = now()
            WHERE id IN (SELECT id FROM active_session)
              AND EXISTS (SELECT 1 FROM updated_user)
          )
          SELECT id, reminder_sound_enabled, reminder_push_enabled, reminder_push_mode, reminder_push_channel_ids FROM updated_user
        `,
      ]);
      const updatedRows = txRes[0] as Array<{
        id: string;
        reminder_sound_enabled: boolean;
        reminder_push_enabled: boolean;
        reminder_push_mode: string;
        reminder_push_channel_ids: string[];
      }>;
      if (updatedRows.length === 0) {
        throw new ApiError("当前会话已失效或处于锁定状态，请刷新后重试", 409);
      }
      return {
        updated: true,
        reminderSoundEnabled: updatedRows[0].reminder_sound_enabled,
        reminderPushEnabled: updatedRows[0].reminder_push_enabled,
        reminderPushMode:
          updatedRows[0].reminder_push_mode === "selected" ? "selected" : "all",
        reminderPushChannelIds: Array.isArray(
          updatedRows[0].reminder_push_channel_ids
        )
          ? updatedRows[0].reminder_push_channel_ids
          : [],
      };
    }

    if (parsed.data.action === "update-auto-lock") {
      const { autoLockEnabled, autoLockMinutes, currentPassword } = parsed.data;
      const isWeakening =
        !autoLockEnabled ||
        (user.autoLockEnabled && autoLockMinutes > user.autoLockMinutes);

      let passwordVerified = false;
      if (isWeakening || currentPassword) {
        await enforceReauthRateLimit(uid, sid);
        if (!currentPassword) {
          throw new ApiError(
            "关闭自动锁定或延长锁定时间需要验证当前登录密码",
            403
          );
        }
        const pwdOk = await verifyPasswordAsync(
          currentPassword,
          user.passwordHash
        );
        if (!pwdOk) {
          throw new ApiError("当前登录密码不正确", 400);
        }
        passwordVerified = true;
      }

      // Evaluate weakening strictly against the LIVE locked row inside `user-sec` lock!
      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          WITH locked_session AS (
            SELECT id FROM sessions
            WHERE id = ${sid}::uuid
              AND user_id = ${uid}::uuid
              AND revoked_at IS NULL
              AND is_locked = false
              AND credential_version = ${expectedVersion}::int
              AND expires_at > now()
            FOR UPDATE
          ),
          updated_user AS (
            UPDATE users
            SET auto_lock_enabled = ${autoLockEnabled}::boolean,
                auto_lock_minutes = ${autoLockMinutes}::int
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = ${expectedVersion}::int
              AND EXISTS (SELECT 1 FROM locked_session)
              AND (
                ${passwordVerified}::boolean = true
                OR (
                  ${autoLockEnabled}::boolean = true
                  AND (
                    auto_lock_enabled = false
                    OR ${autoLockMinutes}::int <= auto_lock_minutes
                  )
                )
              )
            RETURNING id
          ),
          touch_session AS (
            UPDATE sessions
            SET last_seen_at = now()
            WHERE id IN (SELECT id FROM locked_session)
              AND EXISTS (SELECT 1 FROM updated_user)
          )
          SELECT id FROM updated_user
        `,
      ]);
      const updatedUser = txRes[1] as Array<{ id: string }>;
      if (updatedUser.length === 0) {
        throw new ApiError(
          "自动锁定配置已被并发收紧或会话状态已变更，请刷新并验证登录密码后重试",
          409
        );
      }

      return {
        updated: true,
        autoLockEnabled,
        autoLockMinutes,
      };
    }

    if (parsed.data.action === "update-vault-key") {
      await enforceReauthRateLimit(uid, sid);
      const pwdOk = await verifyPasswordAsync(
        parsed.data.currentPassword,
        user.passwordHash
      );
      if (!pwdOk) {
        throw new ApiError("当前登录密码不正确", 400);
      }
      if (
        !user.dekProofHash ||
        !verifyStoredDekProof(parsed.data.dekProof, user.dekProofHash)
      ) {
        throw new ApiError("密钥校验未通过，无法修改个人数据密钥", 403);
      }
      if (parsed.data.newDekProof === parsed.data.dekProof) {
        throw new ApiError("轮换个人密钥时必须生成新的盐值与解锁凭证", 400);
      }
      const rotatedStoredProof = hashDekProofForStorage(parsed.data.newDekProof);
      const { vaultSalt, dekWrappedUser } = parsed.data;

      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`
          WITH locked_session AS (
            SELECT id FROM sessions
            WHERE id = ${sid}::uuid
              AND user_id = ${uid}::uuid
              AND revoked_at IS NULL
              AND is_locked = false
              AND credential_version = ${expectedVersion}::int
              AND expires_at > now()
            FOR UPDATE
          ),
          updated_user AS (
            UPDATE users
            SET vault_salt = ${vaultSalt}::text,
                dek_wrapped_user = ${dekWrappedUser}::text,
                dek_proof_hash = ${rotatedStoredProof}::text,
                credential_version = ${nextVersion}::int
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = ${expectedVersion}::int
              AND EXISTS (SELECT 1 FROM locked_session)
            RETURNING id, credential_version
          ),
          sync_curr AS (
            UPDATE sessions
            SET credential_version = (SELECT credential_version FROM updated_user),
                last_seen_at = now()
            WHERE id IN (SELECT id FROM locked_session)
              AND EXISTS (SELECT 1 FROM updated_user)
          ),
          revoke_others AS (
            UPDATE sessions
            SET revoked_at = now()
            WHERE user_id = ${uid}::uuid
              AND id != ${sid}::uuid
              AND revoked_at IS NULL
              AND EXISTS (SELECT 1 FROM updated_user)
          ),
          purge_otps AS (
            DELETE FROM otp_challenges
            WHERE user_id = ${uid}::uuid
              AND EXISTS (SELECT 1 FROM updated_user)
          )
          SELECT id FROM updated_user
        `,
      ]);

      const updatedUser = txRes[1] as Array<{ id: string }>;
      if (updatedUser.length === 0) {
        throw new ApiError("安全状态已并发变更或当前会话已失效，请刷新后重试", 409);
      }

      return {
        updated: true,
        vaultSalt,
        dekWrappedUser,
      };
    }

    // 修改账号（用户名）：需校验当前登录密码，且每 30 天仅可修改一次
    if (parsed.data.action === "update-username") {
      await enforceReauthRateLimit(uid, sid);
      const pwdOk = await verifyPasswordAsync(
        parsed.data.currentPassword,
        user.passwordHash
      );
      if (!pwdOk) {
        throw new ApiError("当前登录密码不正确", 400);
      }

      const newUsername = parsed.data.newUsername.trim();
      if (newUsername === user.username) {
        throw new ApiError("新账号与当前账号相同，无需修改", 400);
      }

      if (user.usernameChangedAt) {
        const elapsedMs = Date.now() - user.usernameChangedAt.getTime();
        if (elapsedMs < USERNAME_CHANGE_COOLDOWN_MS) {
          const remainingDays = Math.max(
            1,
            Math.ceil((USERNAME_CHANGE_COOLDOWN_MS - elapsedMs) / 86_400_000)
          );
          throw new ApiError(
            `账号每 30 天仅可修改一次，请 ${remainingDays} 天后再试`,
            429
          );
        }
      }

      const dupCheck = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            sql`lower(${users.username}) = lower(${newUsername})`,
            ne(users.id, uid)
          )
        )
        .limit(1);
      if (dupCheck.length > 0) {
        throw new ApiError("该账号已被占用，请更换其他账号名", 409);
      }

      const txRes = await neonSql.transaction((tx) => [
        tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
        tx`SELECT pg_advisory_xact_lock(hashtext(${`register-user:${newUsername.toLowerCase()}`}))`,
        tx`
          WITH locked_session AS (
            SELECT id FROM sessions
            WHERE id = ${sid}::uuid
              AND user_id = ${uid}::uuid
              AND revoked_at IS NULL
              AND is_locked = false
              AND credential_version = ${expectedVersion}::int
              AND expires_at > now()
            FOR UPDATE
          ),
          updated_user AS (
            UPDATE users
            SET username = ${newUsername}::text,
                username_changed_at = now()
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = ${expectedVersion}::int
              AND EXISTS (SELECT 1 FROM locked_session)
              AND (
                username_changed_at IS NULL
                OR username_changed_at <= now() - interval '30 days'
              )
              AND NOT EXISTS (
                SELECT 1 FROM users u2
                WHERE lower(u2.username) = lower(${newUsername}::text) AND u2.id != ${uid}::uuid
              )
            RETURNING id, username, username_changed_at
          ),
          touch_session AS (
            UPDATE sessions
            SET last_seen_at = now()
            WHERE id IN (SELECT id FROM locked_session)
              AND EXISTS (SELECT 1 FROM updated_user)
          )
          SELECT id, username, username_changed_at FROM updated_user
        `,
      ]);

      const updatedRows = txRes[2] as Array<{
        id: string;
        username: string;
        username_changed_at: string | Date;
      }>;
      if (updatedRows.length === 0) {
        throw new ApiError(
          "账号已被占用、尚未满 30 天冷却期或当前会话已变更，请刷新后重试",
          409
        );
      }

      const nextToken = await signSessionToken({
        sid,
        uid,
        username: updatedRows[0].username,
        role: user.role,
      });
      applyResponse((res) => {
        res.cookies.set(
          SESSION_COOKIE_NAME,
          nextToken,
          getSessionCookieOptions(req, SESSION_MAX_AGE_SECONDS)
        );
      });

      // Notify user's linked push channel(s) of the username change
      const existingChannels = parseStoredPushChannels(
        decryptWithServerKey(user.pushdeerKeyEnc)
      );
      if (existingChannels.length > 0) {
        await sendPushWithFallback(existingChannels, {
          title: `xHome 安全通知：登录账号已修改`,
          body: `你的登录账号已由「${user.username}」修改为「${updatedRows[0].username}」（下次可修改需间隔 30 天）。如非本人操作，请立即修改登录密码。`,
          markdownBody: `你的登录账号已由 **${user.username}** 修改为 **${updatedRows[0].username}**（下次可修改需间隔 30 天）。如非本人操作，请立即修改登录密码。`,
          priority: "high",
        }).catch(() => {});
      }

      return {
        updated: true,
        username: updatedRows[0].username,
        usernameChangedAt: new Date(
          updatedRows[0].username_changed_at
        ).toISOString(),
      };
    }

    // action === "update-password": locked session + single Writable CTE driven strictly by `updated_user`
    await enforceReauthRateLimit(uid, sid);
    const pwdOk = await verifyPasswordAsync(
      parsed.data.currentPassword,
      user.passwordHash
    );
    if (!pwdOk) {
      throw new ApiError("当前登录密码不正确", 400);
    }

    const newHash = await hashPasswordAsync(parsed.data.newPassword);
    const oldPasswordHash = user.passwordHash;

    const txRes = await neonSql.transaction((tx) => [
      tx`SELECT pg_advisory_xact_lock(hashtext(${`user-sec:${uid}`}))`,
      tx`
        WITH locked_session AS (
          SELECT id FROM sessions
          WHERE id = ${sid}::uuid
            AND user_id = ${uid}::uuid
            AND revoked_at IS NULL
            AND is_locked = false
            AND credential_version = ${expectedVersion}::int
            AND expires_at > now()
          FOR UPDATE
        ),
        updated_user AS (
          UPDATE users
          SET password_hash = ${newHash}::text,
              credential_version = ${nextVersion}::int
          WHERE id = ${uid}::uuid
            AND is_active = true
            AND deleting_at IS NULL
            AND credential_version = ${expectedVersion}::int
            AND password_hash = ${oldPasswordHash}::text
            AND EXISTS (SELECT 1 FROM locked_session)
          RETURNING id, credential_version
        ),
        sync_curr AS (
          UPDATE sessions
          SET credential_version = (SELECT credential_version FROM updated_user),
              last_seen_at = now()
          WHERE id IN (SELECT id FROM locked_session)
            AND EXISTS (SELECT 1 FROM updated_user)
        ),
        revoke_others AS (
          UPDATE sessions
          SET revoked_at = now()
          WHERE user_id = ${uid}::uuid
            AND id != ${sid}::uuid
            AND revoked_at IS NULL
            AND EXISTS (SELECT 1 FROM updated_user)
        ),
        purge_otps AS (
          DELETE FROM otp_challenges
          WHERE user_id = ${uid}::uuid
            AND EXISTS (SELECT 1 FROM updated_user)
        )
        SELECT id FROM updated_user
      `,
    ]);

    const updatedUser = txRes[1] as Array<{ id: string }>;
    if (updatedUser.length === 0) {
      throw new ApiError("密码已由其他请求修改或当前会话已失效，请刷新后重试", 409);
    }

    return { updated: true };
  }
);
