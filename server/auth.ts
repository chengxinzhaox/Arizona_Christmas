import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Config, FeishuConfig } from './config.ts';
import type { Db } from './db.ts';
import type { UserRow } from './game.ts';

const SESSION_DAYS = 60;

export interface Identity {
  openId: string;
  unionId: string | null;
  tenantKey: string | null;
  name: string;
  avatarUrl: string | null;
}

export class AuthError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const randomToken = (): string => randomBytes(32).toString('base64url');
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Only https URLs without credentials are kept as a member's avatar. */
function cleanAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// Fixed provider endpoints; never built from request input.
const ENDPOINTS: Record<FeishuConfig['deployment'], { authorize: string; token: string; userInfo: string }> = {
  feishu: {
    authorize: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize',
    token: 'https://open.feishu.cn/open-apis/authen/v2/oauth/token',
    userInfo: 'https://open.feishu.cn/open-apis/authen/v1/user_info',
  },
  bytedance: {
    authorize: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize',
    token: 'https://fsopen.bytedance.net/open-apis/authen/v2/oauth/token',
    userInfo: 'https://fsopen.bytedance.net/open-apis/authen/v1/user_info',
  },
};

export class Auth {
  private db: Db;
  private config: Config;
  private avatarDir: string;
  private onChange: () => void;
  private fetch: typeof fetch;

  /** `request` exists so tests can stand in for Feishu; the endpoints themselves stay fixed. */
  constructor(db: Db, config: Config, onChange: () => void, request: typeof fetch = fetch) {
    this.db = db;
    this.config = config;
    this.onChange = onChange;
    // Called as a plain function, never as a method of this object.
    this.fetch = (input, init) => request(input, init);
    this.avatarDir = path.join(config.dataDir, 'avatars');
    mkdirSync(this.avatarDir, { recursive: true, mode: 0o700 });
  }

  get callbackUrl(): string {
    return `${this.config.publicBaseUrl}/api/auth/callback`;
  }

  isAdmin = (user: UserRow): boolean => {
    return this.config.adminIds.has(user.open_id) || (user.union_id !== null && this.config.adminIds.has(user.union_id));
  };

  // ---- sessions -------------------------------------------------------------

  sessionUser(token: string | undefined): UserRow | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      )
      .get(sha256(token), Date.now()) as UserRow | undefined;
    return row ?? null;
  }

  createSession(userId: number): { token: string; maxAge: number } {
    const token = randomToken();
    const now = Date.now();
    const maxAge = SESSION_DAYS * 24 * 60 * 60;
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.db
      .prepare('INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES(?, ?, ?, ?)')
      .run(sha256(token), userId, now, now + maxAge * 1000);
    return { token, maxAge };
  }

  destroySession(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  // ---- members --------------------------------------------------------------

  signIn(identity: Identity): UserRow {
    const now = Date.now();
    const name = identity.name.trim().slice(0, 60);
    if (!identity.openId || !name) throw new AuthError('IDENTITY_INVALID', '飞书没有返回完整的身份信息');
    // Feishu assigns a different open_id to the same person in each app.
    const matches = this.db.prepare(
      `SELECT * FROM users WHERE open_id = ?
       OR (tenant_key = NULLIF(?, '') AND union_id = NULLIF(?, '')) LIMIT 2`,
    ).all(identity.openId, identity.tenantKey, identity.unionId) as unknown as UserRow[];
    if (matches.length > 1) throw new AuthError('IDENTITY_INVALID', '飞书身份匹配到多个活动账号');
    const existing = matches[0];
    if (existing) {
      this.db
        .prepare(`UPDATE users SET open_id = ?, name = ?, union_id = COALESCE(?, union_id),
          tenant_key = COALESCE(?, tenant_key), avatar_url = ?, last_seen_at = ? WHERE id = ?`)
        .run(identity.openId, name, identity.unionId, identity.tenantKey, identity.avatarUrl, now, existing.id);
    } else {
      this.db
        .prepare(
          `INSERT INTO users(open_id, union_id, tenant_key, name, avatar_url, created_at, last_seen_at)
           VALUES(?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(identity.openId, identity.unionId, identity.tenantKey, name, identity.avatarUrl, now, now);
    }
    const user = this.db.prepare('SELECT * FROM users WHERE open_id = ?').get(identity.openId) as unknown as UserRow;
    this.onChange();
    if (identity.avatarUrl && (!existing || existing.avatar_url !== identity.avatarUrl || !existing.avatar_mime)) {
      // Keep a local copy so the big screen does not depend on an outside image host on the day.
      void this.cacheAvatar(user.id, identity.avatarUrl);
    }
    return user;
  }

  private async cacheAvatar(userId: number, url: string): Promise<void> {
    try {
      const response = await this.fetch(url, { signal: AbortSignal.timeout(10_000) });
      const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (!response.ok || !/^image\/(jpeg|png|webp|gif)$/.test(mime)) return;
      if (new URL(response.url).protocol !== 'https:') return;
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength === 0 || data.byteLength > 4 * 1024 * 1024) return;
      const target = path.join(this.avatarDir, String(userId));
      writeFileSync(`${target}.tmp`, data, { mode: 0o600 });
      renameSync(`${target}.tmp`, target);
      this.db.prepare('UPDATE users SET avatar_mime = ?, avatar_rev = avatar_rev + 1 WHERE id = ?').run(mime, userId);
      this.onChange();
    } catch {
      // The remote URL keeps working as the avatar; a later sign-in tries again.
    }
  }

  readAvatar(userId: number): { data: Uint8Array; mime: string } | null {
    const row = this.db.prepare('SELECT avatar_mime FROM users WHERE id = ?').get(userId) as
      | { avatar_mime: string | null }
      | undefined;
    if (!row?.avatar_mime) return null;
    try {
      return { data: readFileSync(path.join(this.avatarDir, String(userId))), mime: row.avatar_mime };
    } catch {
      return null;
    }
  }

  // ---- Feishu OAuth (authorization code + PKCE) -------------------------------

  authorizeUrl(state: string, verifier: string): string {
    const feishu = this.requireFeishu();
    const url = new URL(ENDPOINTS[feishu.deployment].authorize);
    url.search = new URLSearchParams({
      client_id: feishu.appId,
      response_type: 'code',
      redirect_uri: this.callbackUrl,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return url.href;
  }

  async exchange(code: string, verifier: string): Promise<Identity> {
    const feishu = this.requireFeishu();
    const endpoints = ENDPOINTS[feishu.deployment];
    let token: any;
    let profile: any;
    try {
      const tokenResponse = await this.fetch(endpoints.token, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: feishu.appId,
          client_secret: feishu.appSecret,
          code,
          redirect_uri: this.callbackUrl,
          code_verifier: verifier,
        }),
      });
      token = await tokenResponse.json();
      if (!tokenResponse.ok || token.code !== 0 || typeof token.access_token !== 'string') {
        // Diagnostic identifiers only: never log provider bodies, codes or tokens.
        console.error(
          JSON.stringify({
            event: 'feishu_token_exchange_failed',
            httpStatus: tokenResponse.status,
            providerCode: Number.isInteger(token.code) ? token.code : null,
          }),
        );
        throw new AuthError('FEISHU_REJECTED', '飞书登录未完成');
      }
      const profileResponse = await this.fetch(endpoints.userInfo, {
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      profile = await profileResponse.json();
      if (!profileResponse.ok || profile.code !== 0 || !profile.data) {
        console.error(
          JSON.stringify({
            event: 'feishu_user_info_failed',
            httpStatus: profileResponse.status,
            providerCode: Number.isInteger(profile.code) ? profile.code : null,
          }),
        );
        throw new AuthError('IDENTITY_INVALID', '飞书没有返回完整的身份信息');
      }
    } catch (error) {
      if (error instanceof AuthError) throw error;
      console.error(JSON.stringify({ event: 'feishu_unreachable', name: error instanceof Error ? error.name : 'unknown' }));
      throw new AuthError('FEISHU_UNAVAILABLE', '暂时无法连接飞书');
    }

    const data = profile.data;
    const tenantKey = typeof data.tenant_key === 'string' ? data.tenant_key : null;
    if (feishu.allowedTenant && tenantKey !== feishu.allowedTenant) {
      throw new AuthError('TENANT_FORBIDDEN', '此账号不在允许的团队内');
    }
    if (typeof data.open_id !== 'string' || typeof data.name !== 'string') {
      throw new AuthError('IDENTITY_INVALID', '飞书没有返回完整的身份信息');
    }
    return {
      openId: data.open_id,
      unionId: typeof data.union_id === 'string' ? data.union_id : null,
      tenantKey,
      name: data.name,
      avatarUrl: cleanAvatarUrl(data.avatar_big) ?? cleanAvatarUrl(data.avatar_middle) ?? cleanAvatarUrl(data.avatar_url),
    };
  }

  private requireFeishu(): FeishuConfig {
    if (!this.config.feishu) throw new AuthError('FEISHU_NOT_CONFIGURED', '飞书登录尚未配置');
    return this.config.feishu;
  }
}
