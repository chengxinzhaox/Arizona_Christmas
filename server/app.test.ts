import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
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

function setup(options: { env?: Record<string, string>; feishu?: ReturnType<typeof fakeFeishu> } = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'xmas-app-test-'));
  const config = loadConfig({
    NODE_ENV: 'production',
    DATA_DIR: dataDir,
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
  const demo = new Demo({ joinUrl: config.publicBaseUrl, onChange: hub.bump, version: () => hub.current });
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
