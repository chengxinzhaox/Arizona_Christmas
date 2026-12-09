import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from './app.ts';
import { Auth } from './auth.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { Demo } from './demo.ts';
import { Game } from './game.ts';
import { Hub } from './hub.ts';
import { FilePhotoStore } from './storage.ts';

const ORIGIN = 'https://xmas.example.test:1225';
const TENANT = 'tenant-arizona';

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

/** Stands in for Feishu: records what the server sends and answers like the real endpoints. */
function fakeFeishu(overrides: { token?: () => Response; profile?: Record<string, unknown> } = {}) {
  const calls: Recorded[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', headers, body });
    if (url.endsWith('/authen/v2/oauth/token')) {
      return overrides.token?.() ?? Response.json({ code: 0, access_token: 'u-access-token', token_type: 'Bearer', expires_in: 7200 });
    }
    if (url.endsWith('/authen/v1/user_info')) {
      return Response.json({
        code: 0,
        data: { open_id: 'ou_member', union_id: 'on_member', tenant_key: TENANT, name: '林知夏', ...overrides.profile },
      });
    }
    return new Response('not found', { status: 404 });
  };
  return { calls, request };
}

/** What the built front end is to the server: one page that every address without a file falls back to. */
const SHELL = '<!doctype html><title>Arizona Christmas</title><div id="root"></div>';

function setup(options: { env?: Record<string, string>; feishu?: ReturnType<typeof fakeFeishu> } = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'xmas-app-test-'));
  const webDir = path.join(dataDir, 'web');
  mkdirSync(webDir);
  writeFileSync(path.join(webDir, 'index.html'), SHELL);
  const config = loadConfig({
    NODE_ENV: 'production',
    DATA_DIR: dataDir,
    WEB_DIR: webDir,
    PUBLIC_BASE_URL: ORIGIN,
    FEISHU_APP_ID: 'cli_test',
    FEISHU_APP_SECRET: 'app-secret-value',
    FEISHU_DEPLOYMENT: 'bytedance',
    FEISHU_ALLOWED_TENANT: TENANT,
    ADMIN_IDS: 'on_host',
    ...options.env,
  });
  const db = openDatabase(':memory:');
  const hub = new Hub();
  const feishu = options.feishu ?? fakeFeishu();
  const auth = new Auth(db, config, hub.bump, feishu.request);
  const game = new Game({
    db,
    photos: new FilePhotoStore(config.uploadsDir),
    maxPhotosPerUser: config.maxPhotosPerUser,
    joinUrl: config.publicBaseUrl,
    login: { feishu: config.feishu !== null, dev: config.devLogin },
    isAdmin: auth.isAdmin,
    onChange: hub.bump,
    version: () => hub.current,
  });
  const demo = new Demo({ joinUrl: config.publicBaseUrl, maxPhotosPerUser: config.maxPhotosPerUser });
  const { app } = createApp({ config, hub, auth, game, demo, health: () => ({ db: true, uploads: true }) });
  const close = () => {
    demo.close();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  };
  return { app, feishu, db, close };
}

const json = async (response: Response): Promise<any> => response.json();

const cookieOf = (response: Response, name: string): string | null => {
  for (const header of response.headers.getSetCookie()) {
    if (header.startsWith(`${name}=`)) return header.split(';')[0]!;
  }
  return null;
};

/** Starts a sign-in and returns the pieces a browser would carry to the callback. */
async function begin(app: ReturnType<typeof setup>['app'], query = '') {
  const response = await app.request(`${ORIGIN}/api/auth/login${query}`);
  assert.equal(response.status, 302);
  const authorize = new URL(response.headers.get('location')!);
  return { authorize, cookie: cookieOf(response, 'xmas_oauth')!, setCookie: response.headers.getSetCookie().join('\n') };
}

test('Feishu sign-in: authorization request, code exchange and session', async () => {
  const { app, feishu, close } = setup();
  try {
    const { authorize, cookie, setCookie } = await begin(app, '?next=/stage%3Fdemo%3D1');
    assert.equal(authorize.origin + authorize.pathname, 'https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    assert.equal(authorize.searchParams.get('client_id'), 'cli_test');
    assert.equal(authorize.searchParams.get('response_type'), 'code');
    assert.equal(authorize.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback`);
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const state = authorize.searchParams.get('state')!;
    assert.match(state, /^[A-Za-z0-9_-]{40,}$/);
    assert.ok(!authorize.href.includes('app-secret-value'), 'the secret never reaches the browser');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=Lax/i);

    const callback = await app.request(`${ORIGIN}/api/auth/callback?code=the-code&state=${state}`, { headers: { Cookie: cookie } });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/stage?demo=1', 'returns to where the member was going');

    const [token, profile] = feishu.calls;
    assert.equal(token!.url, 'https://fsopen.bytedance.net/open-apis/authen/v2/oauth/token');
    assert.equal(token!.method, 'POST');
    assert.deepEqual(Object.keys(token!.body).sort(), ['client_id', 'client_secret', 'code', 'code_verifier', 'grant_type', 'redirect_uri']);
    assert.equal(token!.body.grant_type, 'authorization_code');
    assert.equal(token!.body.client_id, 'cli_test');
    assert.equal(token!.body.client_secret, 'app-secret-value');
    assert.equal(token!.body.code, 'the-code');
    assert.equal(token!.body.redirect_uri, `${ORIGIN}/api/auth/callback`);
    // PKCE: the challenge sent to the browser is the hash of the verifier sent server-to-server.
    assert.equal(
      createHash('sha256').update(token!.body.code_verifier).digest('base64url'),
      authorize.searchParams.get('code_challenge'),
    );
    assert.equal(profile!.url, 'https://fsopen.bytedance.net/open-apis/authen/v1/user_info');
    assert.equal(profile!.headers.authorization, 'Bearer u-access-token');

    const session = cookieOf(callback, 'xmas_sid')!;
    const sessionHeader = callback.headers.getSetCookie().find((header) => header.startsWith('xmas_sid='))!;
    assert.match(sessionHeader, /HttpOnly/i);
    assert.match(sessionHeader, /Secure/i);
    assert.ok(!session.includes('u-access-token'), 'the Feishu token is not kept in the browser');
    const state2 = await json(await app.request(`${ORIGIN}/api/state`, { headers: { Cookie: session } }));
    assert.equal(state2.me.name, '林知夏');
    assert.equal(state2.me.admin, false);
    assert.deepEqual(state2.login, { feishu: true, dev: false });

    // The same code cannot be replayed: the pending sign-in was consumed with the cookie.
    const replay = await app.request(`${ORIGIN}/api/auth/callback?code=the-code&state=${state}`);
    assert.equal(replay.headers.get('location'), '/?login_error=LOGIN_EXPIRED');
  } finally {
    close();
  }
});

test('Feishu sign-in grants admin by union_id and keeps one account per person', async () => {
  const feishu = fakeFeishu({ profile: { open_id: 'ou_host', union_id: 'on_host', name: '赵程鑫' } });
  const { app, db, close } = setup({ feishu });
  try {
    db.prepare(`INSERT INTO users (id, open_id, union_id, tenant_key, name, created_at, last_seen_at)
      VALUES (42, 'ou_previous_app', 'on_host', ?, '赵程鑫', 1, 1)`).run(TENANT);
    for (let round = 0; round < 2; round += 1) {
      const { authorize, cookie } = await begin(app);
      const callback = await app.request(`${ORIGIN}/api/auth/callback?code=c${round}&state=${authorize.searchParams.get('state')}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(callback.headers.get('location'), '/');
      const me = (await json(await app.request(`${ORIGIN}/api/state`, { headers: { Cookie: cookieOf(callback, 'xmas_sid')! } }))).me;
      assert.equal(me.admin, true);
      const admin = await app.request(`${ORIGIN}/api/admin/state`, { headers: { Cookie: cookieOf(callback, 'xmas_sid')! } });
      assert.equal(admin.status, 200);
    }
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 1);
    assert.equal(db.prepare('SELECT open_id FROM users WHERE id = 42').get()?.open_id, 'ou_host');
  } finally {
    close();
  }
});

test('Feishu sign-in fails closed', async () => {
  const cases: { name: string; feishu?: ReturnType<typeof fakeFeishu>; tamper?: 'state' | 'cookie' | 'denied'; expected: string }[] = [
    { name: 'state from another browser', tamper: 'state', expected: 'LOGIN_EXPIRED' },
    { name: 'callback without the pending cookie', tamper: 'cookie', expected: 'LOGIN_EXPIRED' },
    { name: 'member declined', tamper: 'denied', expected: 'CANCELLED' },
    {
      name: 'provider rejects the code',
      feishu: fakeFeishu({ token: () => Response.json({ code: 20003, error: 'invalid_grant' }, { status: 400 }) }),
      expected: 'FEISHU_REJECTED',
    },
    {
      name: 'provider is down',
      feishu: fakeFeishu({ token: () => new Response('<html>bad gateway</html>', { status: 502 }) }),
      expected: 'FEISHU_UNAVAILABLE',
    },
    { name: 'account from another company', feishu: fakeFeishu({ profile: { tenant_key: 'someone-else' } }), expected: 'TENANT_FORBIDDEN' },
    { name: 'profile without a name', feishu: fakeFeishu({ profile: { name: '' } }), expected: 'IDENTITY_INVALID' },
  ];
  for (const scenario of cases) {
    const { app, feishu, db, close } = setup({ feishu: scenario.feishu });
    try {
      const { authorize, cookie } = await begin(app);
      const state = scenario.tamper === 'state' ? 'x'.repeat(43) : authorize.searchParams.get('state');
      const query = scenario.tamper === 'denied' ? `error=access_denied&state=${state}` : `code=abc&state=${state}`;
      const callback = await app.request(`${ORIGIN}/api/auth/callback?${query}`, {
        headers: scenario.tamper === 'cookie' ? {} : { Cookie: cookie },
      });
      assert.equal(callback.headers.get('location'), `/?login_error=${scenario.expected}`, scenario.name);
      assert.equal(cookieOf(callback, 'xmas_sid'), null, `${scenario.name}: no session`);
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 0, `${scenario.name}: no account`);
      if (scenario.tamper) assert.equal(feishu.calls.length, 0, `${scenario.name}: nothing is sent to Feishu`);
    } finally {
      close();
    }
  }
});

test('sign-in only ever returns to a path on this site', async () => {
  const { app, close } = setup();
  try {
    for (const next of ['//evil.example/x', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)']) {
      const { authorize, cookie } = await begin(app, `?next=${encodeURIComponent(next)}`);
      const callback = await app.request(`${ORIGIN}/api/auth/callback?code=abc&state=${authorize.searchParams.get('state')}`, {
        headers: { Cookie: cookie },
      });
      assert.equal(callback.headers.get('location'), '/', next);
    }
  } finally {
    close();
  }
});

test('without Feishu credentials sign-in is refused, not half-working', async () => {
  const { app, close } = setup({ env: { FEISHU_APP_ID: '', FEISHU_APP_SECRET: '' } });
  try {
    const response = await app.request(`${ORIGIN}/api/auth/login`);
    assert.equal(response.headers.get('location'), '/?login_error=FEISHU_NOT_CONFIGURED');
    assert.equal((await json(await app.request(`${ORIGIN}/api/state`))).login.feishu, false);
    // Production never exposes the development sign-in.
    const dev = await app.request(`${ORIGIN}/api/dev/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Xmas': '1', Origin: ORIGIN },
      body: JSON.stringify({ name: 'x' }),
    });
    assert.equal(dev.status, 404);
  } finally {
    close();
  }
});

test('requests from other origins cannot act for a signed-in member', async () => {
  const { app, close } = setup();
  try {
    const { authorize, cookie } = await begin(app);
    const callback = await app.request(`${ORIGIN}/api/auth/callback?code=abc&state=${authorize.searchParams.get('state')}`, {
      headers: { Cookie: cookie },
    });
    const session = cookieOf(callback, 'xmas_sid')!;
    const post = (headers: Record<string, string>) =>
      app.request(`${ORIGIN}/api/auth/logout`, { method: 'POST', headers: { Cookie: session, 'Content-Type': 'application/json', ...headers }, body: '{}' });
    assert.equal((await post({ Origin: 'https://evil.example', 'X-Xmas': '1' })).status, 403);
    assert.equal((await post({ Origin: ORIGIN })).status, 403, 'the custom header is required');
    // In production not even localhost is a trusted origin.
    assert.equal((await post({ Origin: 'http://localhost:5225', 'X-Xmas': '1' })).status, 403);
    assert.equal((await json(await app.request(`${ORIGIN}/api/state`, { headers: { Cookie: session } }))).me.name, '林知夏');
    assert.equal((await post({ Origin: ORIGIN, 'X-Xmas': '1' })).status, 200);
    assert.equal((await json(await app.request(`${ORIGIN}/api/state`, { headers: { Cookie: session } }))).me, null);
  } finally {
    close();
  }
});

test('the host can rehearse at the size of the real team; nobody else can', async () => {
  const host = fakeFeishu({ profile: { open_id: 'ou_host', union_id: 'on_host', name: '赵程鑫' } });
  const { app, close } = setup({ feishu: host });
  try {
    const { authorize, cookie } = await begin(app);
    const callback = await app.request(`${ORIGIN}/api/auth/callback?code=abc&state=${authorize.searchParams.get('state')}`, {
      headers: { Cookie: cookie },
    });
    const session = cookieOf(callback, 'xmas_sid')!;
    const reset = (body: unknown, headers: Record<string, string> = { Cookie: session }) =>
      app.request(`${ORIGIN}/api/admin/demo/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Xmas': '1', Origin: ORIGIN, ...headers },
        body: JSON.stringify(body),
      });
    const rehearsal = async () => json(await app.request(`${ORIGIN}/api/stage?demo=1`, { headers: { Cookie: session } }));

    assert.equal((await rehearsal()).people.length, 14);
    assert.equal((await reset({ people: 36 })).status, 200);
    const large = await rehearsal();
    assert.equal(large.people.length, 36);
    assert.equal(large.demo, true);
    assert.equal(large.phase, 'ceremony');
    // Starting over keeps the chosen size.
    assert.equal((await reset({})).status, 200);
    assert.equal((await rehearsal()).people.length, 36);
    for (const people of [2, 61, 36.5, '36', null]) {
      assert.equal((await reset({ people })).status, 400, `people=${JSON.stringify(people)}`);
    }
    assert.equal((await rehearsal()).people.length, 36, 'a refused request changes nothing');
    assert.equal((await reset({ people: 20 }, {})).status, 401, 'signed out');
    // The real event is a separate world: nobody has been matched there.
    const real = await json(await app.request(`${ORIGIN}/api/stage`, { headers: { Cookie: session } }));
    assert.equal(real.phase, 'lobby');
    assert.equal(real.demo, false);
    assert.equal(real.people.length, 1);
  } finally {
    close();
  }
});

test('the host selects a guess before the stage reveals and locks it', async () => {
  const host = fakeFeishu({ profile: { open_id: 'ou_host', union_id: 'on_host', name: '赵程鑫' } });
  const { app, close } = setup({ feishu: host });
  try {
    const { authorize, cookie } = await begin(app);
    const callback = await app.request(`${ORIGIN}/api/auth/callback?code=abc&state=${authorize.searchParams.get('state')}`, {
      headers: { Cookie: cookie },
    });
    const session = cookieOf(callback, 'xmas_sid')!;
    const show = (body: unknown) =>
      app.request(`${ORIGIN}/api/admin/show?demo=1`, {
        method: 'POST',
        headers: { Cookie: session, 'Content-Type': 'application/json', 'X-Xmas': '1', Origin: ORIGIN },
        body: JSON.stringify(body),
      });
    const ceremony = async () => (await json(await app.request(`${ORIGIN}/api/stage?demo=1`, { headers: { Cookie: session } }))).ceremony;

    assert.equal((await show({ action: 'next' })).status, 200);
    const called = await ceremony();
    assert.deepEqual([called.index, called.step, called.angelId], [0, 'call', null], 'someone is called; their angel is not sent yet');

    const candidate = called.person.id === 1 ? 2 : 1;
    assert.equal((await show({ action: 'next' })).status, 400, 'a guess is required');
    assert.equal((await show({ action: 'guess', personId: called.person.id, guessId: called.person.id })).status, 400);
    assert.equal((await show({ action: 'guess', personId: candidate, guessId: called.person.id })).status, 400);
    assert.equal((await show({ action: 'guess', personId: called.person.id, guessId: candidate })).status, 200);
    assert.equal((await ceremony()).angelId, null, 'choosing does not expose the answer');

    assert.equal((await show({ action: 'next' })).status, 200);
    const revealed = await ceremony();
    assert.deepEqual([revealed.index, revealed.step], [0, 'reveal']);
    assert.ok(Number.isInteger(revealed.angelId) && revealed.angelId !== called.person.id, 'the next step is the answer');
    assert.equal((await show({ action: 'prev' })).status, 200);
    assert.deepEqual([(await ceremony()).step, (await ceremony()).angelId], ['call', null]);
  } finally {
    close();
  }
});

test('the control room and the big screen are served to the host alone', async () => {
  // One site, three accounts: the host, an ordinary member, and a namesake of the host.
  const who: { profile?: Record<string, unknown> } = {};
  const { app, close } = setup({ feishu: fakeFeishu(who) });
  const signIn = async (profile: Record<string, unknown> | undefined, query = '') => {
    who.profile = profile;
    const { authorize, cookie } = await begin(app, query);
    const callback = await app.request(`${ORIGIN}/api/auth/callback?code=abc&state=${authorize.searchParams.get('state')}`, {
      headers: { Cookie: cookie },
    });
    return { session: cookieOf(callback, 'xmas_sid')!, landing: callback.headers.get('location') };
  };
  const page = (route: string, session?: string, method = 'GET') =>
    app.request(`${ORIGIN}${route}`, { method, headers: session ? { Cookie: session } : {} });
  const status = async (route: string, session?: string) => (await app.request(`${ORIGIN}${route}`, { headers: session ? { Cookie: session } : {} })).status;
  const hostPages = ['/admin/preview', '/admin', '/admin/', '/admin//', '/admin?x=1', '/stage', '/stage/', '/stage?demo=1'];
  try {
    const host = await signIn({ open_id: 'ou_host', union_id: 'on_host', name: '赵程鑫' });
    // Asking for the control room while signing in changes nothing: the page is still refused afterwards.
    const member = await signIn(undefined, '?next=/admin');
    assert.equal(member.landing, '/admin');
    // The role follows the Feishu account, never the display name.
    const namesake = await signIn({ open_id: 'ou_other', union_id: 'on_other', name: '赵程鑫' });

    for (const route of hostPages) {
      for (const [label, session] of [['a member', member.session], ['a namesake of the host', namesake.session]] as const) {
        const refused = await page(route, session);
        assert.equal(refused.status, 302, `${label} asking for ${route} is turned away`);
        assert.equal(refused.headers.get('location'), '/', `${label} asking for ${route} is sent home`);
        assert.equal(refused.headers.get('cache-control'), 'no-store');
        assert.equal(await refused.text(), '', 'and receives nothing of the page');
      }
      assert.equal((await page(route, member.session, 'HEAD')).status, 302, `HEAD ${route}`);

      const served = await page(route, host.session);
      assert.equal(served.status, 200, `the host is served ${route}`);
      assert.equal(served.headers.get('cache-control'), 'no-store', 'the answer depends on who asks, so it is never stored');
      assert.equal(await served.text(), SHELL);

      // Not signed in: the page only offers sign-in, and there is nothing behind it to read.
      for (const cookie of [undefined, 'xmas_sid=forged']) {
        const anonymous = await page(route, cookie);
        assert.equal(anonymous.status, 200, `${route} without a session offers sign-in`);
        assert.equal(anonymous.headers.get('cache-control'), 'no-store');
      }
    }

    // Every other address is the members' site and stays open to them.
    for (const route of ['/', '/administrator', '/admin/users', '/Admin', '/stagehand', '/x/admin']) {
      assert.equal(await status(route, member.session), 200, `${route} is not a host page`);
    }

    // The entrance is drawn from this flag, and the data behind the pages is checked on every request.
    for (const [session, admin, code] of [[host.session, true, 200], [member.session, false, 403], [namesake.session, false, 403]] as const) {
      assert.equal((await json(await page('/api/state', session))).me.admin, admin);
      assert.equal(await status('/api/admin/state', session), code);
      assert.equal(await status('/api/admin/preview', session), code);
      assert.equal(await status('/api/stage', session), code);
      assert.equal(await status('/api/stage?demo=1', session), code);
    }
    for (const route of ['/api/admin/preview', '/api/admin/state', '/api/stage', '/api/stage?demo=1']) {
      assert.equal(await status(route), 401, `${route} requires a session`);
      assert.equal(await status(route, 'xmas_sid=forged'), 401, `${route} is not fooled by a made-up session`);
    }
  } finally {
    close();
  }
});

test('the host is exactly the accounts named in the configuration', async () => {
  const profile = { open_id: 'ou_host', union_id: 'on_host', name: '赵程鑫' };
  const cases: { ids: string; admin: boolean }[] = [
    { ids: 'on_host', admin: true },
    { ids: 'ou_host', admin: true },
    { ids: ' ou_host , on_host ', admin: true },
    { ids: 'ou_someone_else,on_someone_else', admin: false },
    // The list holds ids. A name, a prefix or an empty entry opens nothing.
    { ids: '赵程鑫', admin: false },
    { ids: 'on_', admin: false },
    { ids: ',,', admin: false },
    { ids: '', admin: false },
  ];
  for (const scenario of cases) {
    const { app, close } = setup({ env: { ADMIN_IDS: scenario.ids }, feishu: fakeFeishu({ profile }) });
    try {
      const { authorize, cookie } = await begin(app);
      const callback = await app.request(`${ORIGIN}/api/auth/callback?code=abc&state=${authorize.searchParams.get('state')}`, {
        headers: { Cookie: cookie },
      });
      const headers = { Cookie: cookieOf(callback, 'xmas_sid')! };
      const label = `ADMIN_IDS=${JSON.stringify(scenario.ids)}`;
      assert.equal((await json(await app.request(`${ORIGIN}/api/state`, { headers }))).me.admin, scenario.admin, label);
      assert.equal((await app.request(`${ORIGIN}/api/admin/state`, { headers })).status, scenario.admin ? 200 : 403, label);
      assert.equal((await app.request(`${ORIGIN}/admin`, { headers })).status, scenario.admin ? 200 : 302, label);
    } finally {
      close();
    }
  }
});

test('other host names are sent to the one public address', async () => {
  const { app, close } = setup();
  try {
    const response = await app.request('http://10.36.8.31:1225/stage?demo=1', { headers: { Host: '10.36.8.31:1225' } });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `${ORIGIN}/stage?demo=1`);
    const health = await app.request('http://127.0.0.1:1225/health', { headers: { Host: '127.0.0.1:1225' } });
    assert.equal(health.status, 200, 'health checks are answered on any name');
  } finally {
    close();
  }
});
