import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type FeishuDeployment = 'feishu' | 'bytedance';

export interface FeishuConfig {
  appId: string;
  appSecret: string;
  deployment: FeishuDeployment;
  /** When set, only accounts of this tenant may sign in. */
  allowedTenant: string | null;
}

export interface Config {
  production: boolean;
  host: string;
  port: number;
  dataDir: string;
  uploadsDir: string;
  /** Built front-end directory. Null while developing against the Vite dev server. */
  webDir: string | null;
  /** Origin the browser uses to reach this site, without a trailing slash. */
  publicBaseUrl: string;
  secureCookies: boolean;
  feishu: FeishuConfig | null;
  /** Feishu open_id / union_id values that are granted the admin role. */
  adminIds: Set<string>;
  tls: { certFile: string; keyFile: string } | null;
  devLogin: boolean;
  maxPhotosPerUser: number;
  release: string;
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function text(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function integer(env: Env, key: string, fallback: number, min: number, max: number): number {
  const raw = text(env, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** Secrets may be supplied inline or, preferably, through a private file. */
function secret(env: Env, key: string): string | undefined {
  const file = text(env, `${key}_FILE`);
  if (file) {
    try {
      const value = readFileSync(file, 'utf8').trim();
      if (!value) throw new ConfigError(`${key}_FILE is empty`);
      return value;
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      throw new ConfigError(`${key}_FILE cannot be read`);
    }
  }
  return text(env, key);
}

function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError('PUBLIC_BASE_URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('PUBLIC_BASE_URL must be http or https');
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new ConfigError('PUBLIC_BASE_URL must be a bare origin');
  }
  return url.origin;
}

function defaultWebDir(): string | null {
  // In a release the bundled server sits next to the built front end.
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.join(here, 'web'), path.join(here, '..', 'dist', 'web')]) {
    if (existsSync(path.join(candidate, 'index.html'))) return candidate;
  }
  return null;
}

export function loadConfig(env: Env = process.env): Config {
  const production = text(env, 'NODE_ENV') === 'production';
  const host = text(env, 'HOST') ?? '127.0.0.1';
  const port = integer(env, 'PORT', 4025, 1, 65535);
  const dataDir = path.resolve(text(env, 'DATA_DIR') ?? '.data');
  const uploadsDir = path.resolve(text(env, 'UPLOADS_DIR') ?? path.join(dataDir, 'uploads'));
  const webDirRaw = text(env, 'WEB_DIR');
  const webDir = webDirRaw ? path.resolve(webDirRaw) : defaultWebDir();

  const publicBaseUrl = normalizeBaseUrl(text(env, 'PUBLIC_BASE_URL') ?? `http://127.0.0.1:${port}`);

  const appId = text(env, 'FEISHU_APP_ID');
  const appSecret = secret(env, 'FEISHU_APP_SECRET');
  let feishu: FeishuConfig | null = null;
  if (appId || appSecret) {
    if (!appId || !appSecret) {
      throw new ConfigError('FEISHU_APP_ID and FEISHU_APP_SECRET must be configured together');
    }
    const deployment = text(env, 'FEISHU_DEPLOYMENT') ?? 'feishu';
    if (deployment !== 'feishu' && deployment !== 'bytedance') {
      throw new ConfigError('FEISHU_DEPLOYMENT must be "feishu" or "bytedance"');
    }
    feishu = { appId, appSecret, deployment, allowedTenant: text(env, 'FEISHU_ALLOWED_TENANT') ?? null };
  }

  const certFile = text(env, 'TLS_CERT_FILE');
  const keyFile = text(env, 'TLS_KEY_FILE');
  if (Boolean(certFile) !== Boolean(keyFile)) {
    throw new ConfigError('TLS_CERT_FILE and TLS_KEY_FILE must be configured together');
  }
  const tls = certFile && keyFile ? { certFile, keyFile } : null;
  if (tls && !publicBaseUrl.startsWith('https://')) {
    throw new ConfigError('PUBLIC_BASE_URL must be https when TLS is configured');
  }

  const devLogin = text(env, 'DEV_LOGIN') === '1';
  if (devLogin && production) {
    // Development sign-in lets anyone pick an identity; never allow it on a real deployment.
    throw new ConfigError('DEV_LOGIN cannot be enabled when NODE_ENV=production');
  }

  const adminIds = new Set(
    (text(env, 'ADMIN_IDS') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

  return {
    production,
    host,
    port,
    dataDir,
    uploadsDir,
    webDir,
    publicBaseUrl,
    secureCookies: publicBaseUrl.startsWith('https://'),
    feishu,
    adminIds,
    tls,
    devLogin,
    maxPhotosPerUser: integer(env, 'MAX_PHOTOS_PER_USER', 99, 1, 999),
    release: text(env, 'RELEASE') ?? 'dev',
  };
}
