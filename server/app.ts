import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { getConnInfo } from '@hono/node-server/conninfo';
import { isHostPage } from '../shared/routes.ts';
import { PREVIEW_SCENES, type PreviewScene, type AwardKey, type AwardsScene, type Phase } from '../shared/types.ts';
import { Auth, AuthError, randomToken, safeEqual } from './auth.ts';
import type { Config } from './config.ts';
import { DEMO_MAX_PEOPLE, DEMO_MIN_PEOPLE, type Demo } from './demo.ts';
import { Game, GameError, type PhotoKind, type UserRow } from './game.ts';
import type { Hub } from './hub.ts';
import { inspectImage } from './image.ts';
import { createStaticHandler } from './static.ts';

const SESSION_COOKIE = 'xmas_sid';
const OAUTH_COOKIE = 'xmas_oauth';
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const MAX_THUMB_BYTES = 1024 * 1024;

type Env = { Variables: { user: UserRow | null } };
type Ctx = Context<Env>;

export interface AppDeps {
  config: Config;
  hub: Hub;
  auth: Auth;
  game: Game;
  demo: Demo;
  health: () => { db: boolean; uploads: boolean };
}

/** Fixed-window counter; plenty for a site used by one team. */
function createLimiter(limit: number, windowMs: number): (key: string) => boolean {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key) => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      if (hits.size > 5000) hits.clear();
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

function fail(code: string, message: string, status = 400): never {
  throw new GameError(code, message, status);
}

/** Only same-site paths are accepted as a post-login destination. */
function safeNext(value: string | undefined): string {
  return value && /^\/(?!\/)[\w\-./?=&%]*$/.test(value) && value.length < 200 ? value : '/';
}

function bytes(data: Uint8Array, mime: string, cacheControl: string): Response {
  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': mime,
      'Content-Length': String(data.byteLength),
      'Cache-Control': cacheControl,
      // Uploaded and fetched images are only ever shown inside <img>.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'Content-Disposition': 'inline',
    },
  });
}

export function createApp(deps: AppDeps): { app: Hono<Env>; closeStreams: () => void } {
  const { config, hub, auth, game, demo } = deps;
  const app = new Hono<Env>();
  const serveWeb = config.webDir ? createStaticHandler(config.webDir) : null;
  const canonicalHost = new URL(config.publicBaseUrl).host;
  const streams = new Set<() => void>();

  const loginLimit = createLimiter(30, 60_000);
  const uploadLimit = createLimiter(60, 60_000);
  const actionLimit = createLimiter(240, 60_000);

  // Only used to key the sign-in rate limit; it must never be the reason a request fails.
  const clientIp = (c: Ctx): string => {
    try {
      return getConnInfo(c).remote.address ?? 'unknown';
    } catch {
      return 'unknown';
    }
  };

  const requireUser = (c: Ctx): UserRow => c.get('user') ?? fail('UNAUTHENTICATED', '请先登录', 401);
  const requireAdmin = (c: Ctx): UserRow => {
    const user = requireUser(c);
    if (!auth.isAdmin(user)) fail('FORBIDDEN', '需要管理员权限', 403);
    return user;
  };
  /** Stage requests carry ?demo=1 while rehearsing with the made-up event. */
  const stageGame = (c: Ctx): Game => (c.req.query('demo') === '1' ? demo.game : game);

  // Member simulation always authenticates the real host before using the fictional member.
  const memberContext = (c: Ctx) => {
    if (c.req.query('demo') !== 'member') return { target: game, user: requireUser(c) };
    requireAdmin(c);
    return { target: demo.game, user: demo.requireActiveMember() };
  };

  async function json(c: Ctx): Promise<Record<string, unknown>> {
    try {
      const body: unknown = await c.req.json();
      if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
    } catch {
      // handled below
    }
    return fail('INVALID_REQUEST', '请求格式不正确');
  }

  function startSession(c: Ctx, userId: number): void {
    const { token, maxAge } = auth.createSession(userId);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'Lax',
      path: '/',
      maxAge,
    });
  }

  // ---- cross-cutting -----------------------------------------------------------

  app.onError((error, c) => {
    if (error instanceof GameError) {
      return c.json({ error: { code: error.code, message: error.message } }, error.status as 400);
    }
    if (error instanceof AuthError) {
      return c.json({ error: { code: error.code, message: error.message } }, 401);
    }
    console.error(JSON.stringify({ event: 'request_error', method: c.req.method, path: c.req.path, name: error.name, message: error.message }));
    return c.json({ error: { code: 'INTERNAL', message: '服务器开小差了，请稍后再试' } }, 500);
  });

  app.use('*', async (c, next) => {
    await next();
    const headers = c.res.headers;
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'same-origin');
    headers.set('X-Frame-Options', 'DENY');
    if (config.secureCookies) headers.set('Strict-Transport-Security', 'max-age=2592000');
    if (!headers.has('Content-Security-Policy')) {
      headers.set(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "script-src 'self' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https:",
          "font-src 'self' data:",
          "connect-src 'self'",
          "worker-src 'self' blob:",
          "frame-ancestors 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join('; '),
      );
    }
  });

  app.get('/health', (c) => {
    const checks = deps.health();
    const ok = checks.db && checks.uploads;
    return c.json(
      { ok, app: 'arizona-christmas', release: config.release, ...checks, feishu: config.feishu !== null },
      ok ? 200 : 503,
      { 'Cache-Control': 'no-store' },
    );
  });

  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      // Browsers cannot send a custom header across origins without a preflight we never grant.
      const origin = c.req.header('origin');
      let trusted = origin === undefined || origin === config.publicBaseUrl;
      if (!trusted && !config.production && origin) {
        const hostname = URL.canParse(origin) ? new URL(origin).hostname : '';
        trusted = hostname === 'localhost' || hostname === '127.0.0.1';
      }
      if (!trusted || c.req.header('x-xmas') !== '1') fail('FORBIDDEN_ORIGIN', '请求来源不被允许', 403);
    }
    c.set('user', auth.sessionUser(getCookie(c, SESSION_COOKIE)));
    await next();
    // Personal data by default; only immutable images opt into caching.
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });

  // ---- sign-in -----------------------------------------------------------------

  app.get('/api/auth/login', (c) => {
    if (!config.feishu) return c.redirect('/?login_error=FEISHU_NOT_CONFIGURED', 302);
    if (!loginLimit(clientIp(c))) return c.redirect('/?login_error=RATE_LIMITED', 302);
    const state = randomToken();
    const verifier = randomToken();
    const payload = Buffer.from(JSON.stringify({ state, verifier, next: safeNext(c.req.query('next')) })).toString('base64url');
    setCookie(c, OAUTH_COOKIE, payload, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'Lax',
      path: '/api/auth',
      maxAge: 600,
    });
    return c.redirect(auth.authorizeUrl(state, verifier), 302);
  });

  app.get('/api/auth/callback', async (c) => {
    const failed = (code: string) => c.redirect(`/?login_error=${encodeURIComponent(code)}`, 302);
    const cookie = getCookie(c, OAUTH_COOKIE);
    deleteCookie(c, OAUTH_COOKIE, { path: '/api/auth' });
    const code = c.req.query('code');
    const state = c.req.query('state');
    if (c.req.query('error')) return failed('CANCELLED');
    if (!cookie || !code || !state || code.length > 2048) return failed('LOGIN_EXPIRED');

    let pending: { state: string; verifier: string; next: string };
    try {
      pending = JSON.parse(Buffer.from(cookie, 'base64url').toString('utf8'));
    } catch {
      return failed('LOGIN_EXPIRED');
    }
    // The state ties this callback to the browser that started the sign-in.
    if (typeof pending.state !== 'string' || typeof pending.verifier !== 'string' || !safeEqual(pending.state, state)) {
      return failed('LOGIN_EXPIRED');
    }
    try {
      const identity = await auth.exchange(code, pending.verifier);
      startSession(c, auth.signIn(identity).id);
    } catch (error) {
      if (error instanceof AuthError) return failed(error.code);
      throw error;
    }
    return c.redirect(safeNext(pending.next), 302);
  });

  app.post('/api/auth/logout', (c) => {
    auth.destroySession(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  if (config.devLogin) {
    // Local development only: pick any name. Refused at startup when NODE_ENV=production.
    app.post('/api/dev/login', async (c) => {
      const body = await json(c);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) fail('INVALID_REQUEST', '需要名字');
      const avatarUrl = typeof body.avatar === 'string' && body.avatar.startsWith('https://') ? body.avatar : null;
      const user = auth.signIn({ openId: `dev:${name}`, unionId: null, tenantKey: 'dev', name, avatarUrl });
      startSession(c, user.id);
      return c.json({ ok: true, id: user.id });
    });
  }

  // ---- member views ------------------------------------------------------------

  app.get('/api/state', (c) => c.json(game.clientState(c.get('user'))));

  app.post('/api/mission/open', async (c) => {
    const { envelopeId } = await json(c);
    const { target, user } = memberContext(c);
    if (typeof envelopeId !== 'string') return fail('INVALID_REQUEST', '缺少密信编号');
    return c.json({ firstOpen: target.openEnvelope(user, envelopeId) });
  });

  app.get('/api/events', (c) => {
    const rehearsing = c.req.query('demo') === '1';
    if (rehearsing) requireAdmin(c);
    else requireUser(c);
    const events = rehearsing ? demo.hub : hub;
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      let open = true;
      let wake: () => void = () => {};
      const send = (version: number) => {
        stream.writeSSE({ event: 'v', data: String(version) }).catch(() => {});
      };
      const stop = () => {
        open = false;
        wake();
      };
      const unsubscribe = events.subscribe(send);
      streams.add(stop);
      stream.onAbort(stop);
      send(events.current);
      while (open) {
        // Wake early on shutdown or disconnect; otherwise send a keep-alive.
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 25_000).unref();
        });
        if (open) await stream.writeSSE({ event: 'ping', data: '' }).catch(stop);
      }
      unsubscribe();
      streams.delete(stop);
    });
  });

  app.get('/api/avatars/:id', (c) => {
    requireUser(c);
    const avatar = auth.readAvatar(Number(c.req.param('id')));
    if (!avatar) return c.json({ error: { code: 'NOT_FOUND', message: '没有头像' } }, 404);
    return bytes(avatar.data, avatar.mime, 'private, max-age=31536000, immutable');
  });

  // ---- photos ------------------------------------------------------------------

  app.post(
    '/api/photos',
    bodyLimit({
      maxSize: MAX_PHOTO_BYTES + MAX_THUMB_BYTES + 64 * 1024,
      onError: (c) => c.json({ error: { code: 'PHOTO_TOO_LARGE', message: '这张照片太大了' } }, 413),
    }),
    async (c) => {
      const { target, user } = memberContext(c);
      if (!uploadLimit(`${target === game ? 'upload' : 'preview'}:${user.id}`)) fail('RATE_LIMITED', '上传得太快了，稍等一下', 429);
      let form: Record<string, string | File>;
      try {
        form = await c.req.parseBody();
      } catch {
        return fail('INVALID_REQUEST', '上传内容不完整');
      }
      const { image, thumb } = form;
      if (!(image instanceof File) || !(thumb instanceof File)) return fail('INVALID_REQUEST', '上传内容不完整');
      if (image.size > MAX_PHOTO_BYTES || thumb.size > MAX_THUMB_BYTES) fail('PHOTO_TOO_LARGE', '这张照片太大了', 413);
      const full = new Uint8Array(await image.arrayBuffer());
      const small = new Uint8Array(await thumb.arrayBuffer());
      const meta = inspectImage(full);
      const thumbMeta = inspectImage(small);
      if (!meta || !thumbMeta) return fail('UNSUPPORTED_IMAGE', '无法识别这张图片', 415);
      if (target !== game && target !== demo.game) fail('PREVIEW_RESET', '彩排已重置，请重新上传', 409);
      const photo = target.addPhoto(user, {
        full,
        thumb: small,
        width: meta.width,
        height: meta.height,
        mime: meta.mime,
        thumbMime: thumbMeta.mime,
      });
      return c.json({ photo });
    },
  );

  app.delete('/api/photos/:id', (c) => {
    const { target, user } = memberContext(c);
    target.deletePhoto(user, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/photos/:id/:kind', (c) => {
    const kind = c.req.param('kind');
    if (kind !== 'full' && kind !== 'thumb') return c.json({ error: { code: 'NOT_FOUND', message: '找不到照片' } }, 404);
    const context = c.req.query('demo') === '1'
      ? { target: demo.game, user: { ...requireAdmin(c), id: 0 } }
      : memberContext(c);
    const photo = context.target.readPhoto(context.user, c.req.param('id'), kind as PhotoKind);
    if (!photo) return c.json({ error: { code: 'NOT_FOUND', message: '找不到照片' } }, 404);
    return bytes(photo.data, photo.mime, 'private, max-age=604800, immutable');
  });

  // ---- votes -------------------------------------------------------------------

  app.post('/api/votes', async (c) => {
    const { target, user } = memberContext(c);
    if (!actionLimit(`${target === game ? 'vote' : 'preview'}:${user.id}`)) fail('RATE_LIMITED', '操作太频繁了', 429);
    const body = await json(c);
    if (body.award !== 'useless' && body.award !== 'surprise') fail('INVALID_AWARD', '未知的奖项');
    if (!Number.isInteger(body.candidateId)) fail('INVALID_CANDIDATE', '不能投给这位成员');
    if (target !== game && target !== demo.game) fail('PREVIEW_RESET', '彩排已重置，请重新投票', 409);
    target.vote(user, body.award as AwardKey, body.candidateId as number);
    return c.json({ ok: true });
  });

  // ---- big screen & control room ---------------------------------------------------

  app.get('/api/stage', (c) => {
    requireAdmin(c);
    return c.json(stageGame(c).stageState());
  });

  app.post('/api/admin/show', async (c) => {
    requireAdmin(c);
    const body = await json(c);
    const target = stageGame(c);
    switch (body.action) {
      case 'next':
        if (body.personId !== undefined) {
          const turn = target.stageState().ceremony;
          if (turn?.step !== 'call' || turn.person?.id !== body.personId) fail('NOT_GUESSING', '这一轮猜测已结束');
        }
        target.next();
        break;
      case 'prev':
        target.prev();
        break;
      case 'restart':
        target.restartCeremony();
        break;
      case 'scene':
        target.gotoAwards(body.scene as AwardsScene);
        break;
      case 'guess':
        if (body.guessId !== null && !Number.isInteger(body.guessId)) fail('INVALID_GUESS', '不能选这位成员');
        if (!Number.isInteger(body.personId)) fail('INVALID_GUESS', '缺少本轮上台成员');
        target.setGuess(body.personId as number, body.guessId as number | null);
        break;
      default:
        fail('INVALID_REQUEST', '未知的操作');
    }
    if (target === demo.game) demo.sync();
    return c.json({ ok: true });
  });

  app.post('/api/admin/demo/reset', async (c) => {
    requireAdmin(c);
    const { people } = await json(c);
    if (people === undefined) {
      demo.reset();
    } else {
      // The rehearsal can be held at the size of the real team.
      if (!Number.isInteger(people) || (people as number) < DEMO_MIN_PEOPLE || (people as number) > DEMO_MAX_PEOPLE) {
        fail('INVALID_REQUEST', `彩排人数需要在 ${DEMO_MIN_PEOPLE} 到 ${DEMO_MAX_PEOPLE} 之间`);
      }
      demo.reset(people as number);
    }
    return c.json({ ok: true });
  });

  app.get('/api/admin/preview', (c) => {
    requireAdmin(c);
    return c.json(demo.preview());
  });

  app.post('/api/admin/preview', async (c) => {
    requireAdmin(c);
    const { scene } = await json(c);
    if (!PREVIEW_SCENES.includes(scene as PreviewScene)) fail('INVALID_SCENE', '未知的体验阶段');
    demo.goTo(scene as PreviewScene);
    return c.json({ ok: true });
  });

  app.get('/api/admin/state', (c) => {
    requireAdmin(c);
    return c.json(game.adminState());
  });

  app.post('/api/admin/match', (c) => {
    requireAdmin(c);
    game.match();
    return c.json({ ok: true });
  });

  app.post('/api/admin/unmatch', (c) => {
    requireAdmin(c);
    game.unmatch();
    return c.json({ ok: true });
  });

  app.post('/api/admin/phase', async (c) => {
    requireAdmin(c);
    const { phase } = await json(c);
    if (phase !== 'mission' && phase !== 'ceremony' && phase !== 'awards') fail('INVALID_PHASE', '未知的阶段');
    game.setPhase(phase as Phase);
    return c.json({ ok: true });
  });

  app.post('/api/admin/users/:id/exclude', async (c) => {
    requireAdmin(c);
    const { excluded } = await json(c);
    game.setExcluded(Number(c.req.param('id')), excluded === true);
    return c.json({ ok: true });
  });

  app.post('/api/admin/votes/reset', async (c) => {
    requireAdmin(c);
    const { award } = await json(c);
    game.resetVotes(award as AwardKey);
    return c.json({ ok: true });
  });

  app.all('/api/*', (c) => c.json({ error: { code: 'NOT_FOUND', message: '没有这个接口' } }, 404));

  // ---- front end ---------------------------------------------------------------

  app.get('*', (c) => {
    const url = new URL(c.req.url);
    // One address for everyone: sessions and the Feishu callback are bound to it.
    const host = c.req.header('host');
    if (config.production && host && host !== canonicalHost) {
      return c.redirect(`${config.publicBaseUrl}${url.pathname}${url.search}`, 302);
    }
    // The control room and the big screen belong to the host alone. A signed-in member who is not
    // the host is sent home before either page is served; someone not yet signed in gets the page's
    // sign-in prompt, so the host can open it directly on a new device. The data behind these
    // pages is guarded separately, on every request, by requireAdmin.
    if (isHostPage(url.pathname)) {
      const user = auth.sessionUser(getCookie(c, SESSION_COOKIE));
      if (user && !auth.isAdmin(user)) {
        c.header('Cache-Control', 'no-store');
        return c.redirect('/', 302);
      }
      const page = serveWeb?.(c.req.raw);
      // What this address answers depends on who is asking: never reuse a stored copy.
      page?.headers.set('Cache-Control', 'no-store');
      return page ?? c.text('Not found', 404);
    }
    return serveWeb?.(c.req.raw) ?? c.text('Not found', 404);
  });

  return {
    app,
    closeStreams: () => {
      for (const stop of [...streams]) stop();
    },
  };
}
