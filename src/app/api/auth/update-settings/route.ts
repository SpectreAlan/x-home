import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, getNeonSql } from "@/db";
import { users } from "@/db/schema";
import { ApiError, withEncryptedApi } from "@/lib/api-wrapper";
import {
  decryptWithServerKey,
  encryptWithServerKey,
  hashDekProofForStorage,
  hashPasswordAsync,
  verifyPasswordAsync,
  verifyStoredDekProof,
} from "@/lib/crypto/server-crypto";
import { isValidStrictVaultSalt } from "@/lib/crypto/vault";
import { sendPushDeerMessage } from "@/lib/pushdeer";
import { consumeRateLimit } from "@/lib/rate-limit";
import { normalizeUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update-pushdeer"),
    currentPassword: z.string().min(1, "请输入当前登录密码以验证身份"),
    dekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
    pushdeerKey: z.string().trim().min(6, "PushDeer Key 长度无效").max(200),
  }),
  z.object({
    action: z.literal("update-password"),
    currentPassword: z.string().min(1, "请输入当前密码"),
    newPassword: z.string().min(8, "新密码至少 8 位").max(128),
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
    adminPrivateKeyEnc: z.string().min(20).max(4096).nullable().optional(),
  }),
  z.object({
    action: z.literal("update-lock-password"),
    currentPassword: z.string().min(1, "请输入当前登录密码"),
    dekProof: z.string().min(40).max(128).regex(BASE64_REGEX),
    lockPassword: z
      .string()
      .min(4, "锁屏密码至少 4 位")
      .max(64, "锁屏密码最多 64 位"),
    lockSalt: z
      .string()
      .min(20)
      .max(96)
      .refine(
        (v) => isValidStrictVaultSalt(v),
        "锁屏密钥派生参数无效"
      ),
    dekWrappedLock: z.string().min(20).max(512),
    adminPrivateKeyLockEnc: z.string().min(20).max(4096).nullable().optional(),
  }),
  z.object({
    action: z.literal("clear-lock-password"),
    currentPassword: z.string().min(1, "请输入当前登录密码"),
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

export const POST = withEncryptedApi(
  { requireAuth: true },
  async ({ body, session }) => {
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

    if (parsed.data.action === "update-pushdeer") {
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
        throw new ApiError("个人密钥校验未通过，无法更换 PushDeer 绑定", 403);
      }

      const verifyNew = await sendPushDeerMessage(
        parsed.data.pushdeerKey,
        "xHome 安全通知：PushDeer 绑定已更新",
        `账号 **${user.username}** 已将登录二次验证通道切换至此设备。`
      );
      if (!verifyNew.ok) {
        throw new ApiError(
          `新 PushDeer Key 推送验证失败：${verifyNew.error || "请检查 Key 是否有效"}`,
          400
        );
      }

      const oldPushKey = decryptWithServerKey(user.pushdeerKeyEnc);
      const newPushKeyEnc = encryptWithServerKey(parsed.data.pushdeerKey);

      // Strict lock order: `user-sec` advisory lock -> `sessions FOR UPDATE` -> conditional `users` update.
      // Any concurrent logout or session lock serializes cleanly and aborts ALL side effects!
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
            SET pushdeer_key_enc = ${newPushKeyEnc}::text,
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

      if (oldPushKey && oldPushKey !== parsed.data.pushdeerKey) {
        await sendPushDeerMessage(
          oldPushKey,
          "xHome 安全警告：二次验证 PushDeer 已被更换",
          `你的账号 **${user.username}** 刚刚更换了 PushDeer 推送绑定并注销了其他设备会话。如非本人操作，请立即联系管理员处理。`
        ).catch(() => {});
      }

      return { updated: true };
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
      // Prevents concurrent tightening (e.g. 10m->1m vs 10m->5m) or concurrent enabling from disabled
      // from bypassing password verification.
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
      if (user.role === "admin" && !parsed.data.adminPrivateKeyEnc) {
        throw new ApiError("管理员修改个人密钥时必须同步重封装管理员私钥", 400);
      }

      const { vaultSalt, dekWrappedUser } = parsed.data;
      const nextAdminPriv =
        user.role === "admin"
          ? parsed.data.adminPrivateKeyEnc ?? null
          : user.adminPrivateKeyEnc;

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
                admin_private_key_enc = ${nextAdminPriv}::text,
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
        adminPrivateKeyEnc: nextAdminPriv,
      };
    }

    if (parsed.data.action === "update-lock-password") {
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
        throw new ApiError("个人密钥校验未通过，无法设置锁屏密码", 403);
      }
      if (user.role === "admin" && !parsed.data.adminPrivateKeyLockEnc) {
        throw new ApiError("管理员设置锁屏密码时必须同步封装管理员私钥", 400);
      }

      const { lockSalt } = parsed.data;
      const lockPasswordHash = await hashPasswordAsync(parsed.data.lockPassword);
      const serverEncDekLock = encryptWithServerKey(parsed.data.dekWrappedLock);
      const serverEncAdminLock =
        user.role === "admin" && parsed.data.adminPrivateKeyLockEnc
          ? encryptWithServerKey(parsed.data.adminPrivateKeyLockEnc)
          : null;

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
            SET lock_password_hash = ${lockPasswordHash}::text,
                lock_salt = ${lockSalt}::text,
                dek_wrapped_lock_enc = ${serverEncDekLock}::text,
                admin_private_key_lock_enc = ${serverEncAdminLock}::text
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = ${expectedVersion}::int
              AND EXISTS (SELECT 1 FROM locked_session)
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
        throw new ApiError("安全状态已并发变更或当前会话已失效，请刷新后重试", 409);
      }

      return { updated: true, hasLockPassword: true };
    }

    if (parsed.data.action === "clear-lock-password") {
      await enforceReauthRateLimit(uid, sid);
      const pwdOk = await verifyPasswordAsync(
        parsed.data.currentPassword,
        user.passwordHash
      );
      if (!pwdOk) {
        throw new ApiError("当前登录密码不正确", 400);
      }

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
            SET lock_password_hash = NULL,
                lock_salt = NULL,
                dek_wrapped_lock_enc = NULL,
                admin_private_key_lock_enc = NULL
            WHERE id = ${uid}::uuid
              AND is_active = true
              AND deleting_at IS NULL
              AND credential_version = ${expectedVersion}::int
              AND EXISTS (SELECT 1 FROM locked_session)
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
        throw new ApiError("安全状态已并发变更或当前会话已失效，请刷新后重试", 409);
      }

      return { updated: true, hasLockPassword: false };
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
