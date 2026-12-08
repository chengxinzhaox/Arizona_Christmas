// End-to-end check of a running server over plain HTTP, the way browsers use it.
// Needs a throwaway instance of the built server (it serves the pages too), started with DEV_LOGIN=1
// and ADMIN_IDS=dev:主持人 on a fresh data directory:
//
//   node scripts/smoke.mjs http://127.0.0.1:4199
//
// It walks the whole event (sign-in, matching, secret photos, the show, both votes) and asserts
// at every step that nobody can see what they should not. Exits non-zero on the first failure.
import assert from 'node:assert/strict';

const origin = process.argv[2];
if (!origin || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
  console.error('usage: node scripts/smoke.mjs http://127.0.0.1:<port>   (local throwaway instances only)');
  process.exit(2);
}

const HOST = '主持人';
const NAMES = [HOST, '甲', '乙', '丙', '丁', '戊', '己'];
let checks = 0;
const ok = (condition, message) => {
  assert.ok(condition, message);
  checks += 1;
};
const same = (actual, expected, message) => {
  assert.deepEqual(actual, expected, message);
  checks += 1;
};

async function call(cookie, method, route, { json, form, headers = {} } = {}) {
  const response = await fetch(origin + route, {
    method,
    redirect: 'manual',
    headers: {
      ...(method === 'GET' ? {} : { 'X-Xmas': '1' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: form ?? (json ? JSON.stringify(json) : undefined),
  });
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('json') ? await response.json() : new Uint8Array(await response.arrayBuffer());
  return { status: response.status, body, headers: response.headers };
}

/** A structurally valid JPEG header of the given size, padded so every photo differs. */
function jpeg(width, height, tag) {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const frame = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  return new Uint8Array([...head, ...frame, 0xff, 0xd9, ...new TextEncoder().encode(tag)]);
}

function photoForm(tag, width = 1600, height = 1200) {
  const form = new FormData();
  form.append('image', new Blob([jpeg(width, height, tag)], { type: 'image/jpeg' }), 'photo.jpg');
  form.append('thumb', new Blob([jpeg(320, 240, `${tag}-thumb`)], { type: 'image/jpeg' }), 'thumb.jpg');
  return form;
}

const step = (title) => console.log(`· ${title}`);

// ---- before anyone signs in -------------------------------------------------------------
step('health and anonymous access');
const health = await call(null, 'GET', '/health');
same(health.status, 200, 'health responds');
ok(health.body.ok && health.body.db && health.body.uploads, 'health reports its dependencies');
same((await call(null, 'GET', '/api/state')).body.me, null, 'anonymous state has no member');
for (const route of ['/api/stage', '/api/admin/state', '/api/events', '/api/photos/x/full', '/api/avatars/1']) {
  same((await call(null, 'GET', route)).status, 401, `${route} requires a session`);
}
same((await call(null, 'POST', '/api/admin/match', { json: {} })).status, 401, 'admin actions require a session');
const noHeader = await fetch(`${origin}/api/auth/logout`, { method: 'POST' });
same(noHeader.status, 403, 'state-changing requests need the custom header');

// ---- sign-in ----------------------------------------------------------------------------
step('sign-in and sessions');
const people = [];
for (const name of NAMES) {
  const result = await call(null, 'POST', '/api/dev/login', { json: { name } });
  same(result.status, 200, `${name} signs in`);
  const setCookie = result.headers.getSetCookie()[0];
  ok(/HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie), 'session cookie is HttpOnly and SameSite');
  people.push({ name, id: result.body.id, cookie: setCookie.split(';')[0] });
}
const host = people[0];
const members = people.slice(1);
const lobby = (await call(members[0].cookie, 'GET', '/api/state')).body;
same(lobby.phase, 'lobby');
same(lobby.people.length, NAMES.length, 'everyone who arrived is listed');
same(lobby.me.admin, false);
same((await call(host.cookie, 'GET', '/api/state')).body.me.admin, true, 'the configured host is admin');
same((await call(members[0].cookie, 'GET', '/api/admin/state')).status, 403, 'members cannot open the control room');
same((await call(members[0].cookie, 'GET', '/api/stage')).status, 403, 'members cannot open the big screen');
same((await call(members[0].cookie, 'POST', '/api/admin/match', { json: {} })).status, 403, 'members cannot match');
same((await call(null, 'GET', '/api/state', { headers: { Cookie: 'xmas_sid=forged' } })).body.me, null, 'a forged session is anonymous');

// ---- the host's pages -------------------------------------------------------------------
step('the control room and the big screen are the host\'s alone');
for (const route of ['/admin/preview', '/admin', '/admin/', '/stage', '/stage?demo=1']) {
  for (const member of members) {
    const refused = await call(member.cookie, 'GET', route);
    same([refused.status, refused.headers.get('location'), refused.body.length], [302, '/', 0], `${member.name} asking for ${route} is sent home with nothing`);
  }
  const served = await call(host.cookie, 'GET', route);
  same(served.status, 200, `the host is served ${route}`);
  ok((served.headers.get('content-type') ?? '').startsWith('text/html'), `${route} is the page itself`);
  same(served.headers.get('cache-control'), 'no-store', 'an answer that depends on who asks is never stored');
  // Not signed in: the page offers sign-in and nothing else; its data was shown above to need a session.
  same((await call(null, 'GET', route)).status, 200, `${route} without a session offers sign-in`);
}
same((await call(members[0].cookie, 'GET', '/')).status, 200, 'the rest of the site stays open to members');

// ---- host rehearsing as a member ---------------------------------------------------------
step('member preview: real interactions on isolated data');
const preview = async () => (await call(host.cookie, 'GET', '/api/admin/preview')).body;
const chooseScene = async (scene) => same((await call(host.cookie, 'POST', '/api/admin/preview', { json: { scene } })).status, 200);
const liveBefore = (await call(host.cookie, 'GET', '/api/admin/state')).body;
for (const [cookie, expected] of [[null, 401], [members[0].cookie, 403]]) {
  same((await call(cookie, 'GET', '/api/admin/preview')).status, expected);
  same((await call(cookie, 'POST', '/api/admin/preview', { json: { scene: 'mission' } })).status, expected);
  same((await call(cookie, 'POST', '/api/photos?demo=member', { form: photoForm('forbidden') })).status, expected);
  same((await call(cookie, 'POST', '/api/votes?demo=member', { json: { award: 'useless', candidateId: 1 } })).status, expected);
}
await chooseScene('mission');
const testMember = (await preview()).member;
same(testMember.me.admin, false);
same(testMember.mission.photos.length, 0);
const openDemoEnvelope = () => call(host.cookie, 'POST', '/api/mission/open?demo=member', {
  json: { envelopeId: testMember.mission.envelopeId },
});
same((await openDemoEnvelope()).body.firstOpen, true);
same((await openDemoEnvelope()).body.firstOpen, false);
same((await preview()).member.mission.envelopeOpened, true);
const testPhoto = await call(host.cookie, 'POST', '/api/photos?demo=member', { form: photoForm('rehearsal') });
same(testPhoto.status, 200);
const previewPhotoRoute = '/api/photos/' + testPhoto.body.photo.id;
same((await call(host.cookie, 'GET', previewPhotoRoute + '/full?demo=member')).status, 200);
same((await call(host.cookie, 'GET', previewPhotoRoute + '/full')).status, 404, 'rehearsal file absent from live storage');
same((await call(members[0].cookie, 'GET', previewPhotoRoute + '/thumb?demo=member')).status, 403);
same((await call(host.cookie, 'DELETE', previewPhotoRoute + '?demo=member')).status, 200);
same((await preview()).member.mission.photos.length, 0);
await chooseScene('waiting');
same((await preview()).member.reveal, undefined);
await chooseScene('revealed');
ok((await preview()).member.reveal.photos.length > 0, 'member can open their angel’s rehearsal album');
for (const award of ['useless', 'surprise']) {
  await chooseScene('vote-' + award);
  const vote = (await preview()).member.awards.vote;
  same(vote.myVote, null);
  const candidateId = vote.candidates[0].id;
  same((await call(host.cookie, 'POST', '/api/votes?demo=member', { json: { award, candidateId } })).status, 200);
  same((await preview()).member.awards.vote.myVote, candidateId);
  same((await call(host.cookie, 'POST', '/api/votes?demo=member', { json: { award, candidateId } })).status, 409);
}
await chooseScene('end');
ok((await preview()).member.awards.winners.useless.length > 0);
same((await call(host.cookie, 'GET', '/api/admin/state')).body, liveBefore, 'live state, totals and event stream version are untouched');

// ---- live updates -----------------------------------------------------------------------
step('live update stream');
const stream = await fetch(`${origin}/api/events`, { headers: { Cookie: members[0].cookie } });
same(stream.status, 200);
ok((stream.headers.get('content-type') ?? '').includes('text/event-stream'), 'events are a server-sent stream');
const reader = stream.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
const nextVersion = async () => {
  for (;;) {
    const match = buffer.match(/event: v\ndata: (\d+)\n\n/);
    if (match) {
      buffer = buffer.slice(match.index + match[0].length);
      return Number(match[1]);
    }
    const { value, done } = await reader.read();
    if (done) throw new Error('event stream ended');
    buffer += decoder.decode(value, { stream: true });
  }
};
const firstVersion = await nextVersion();

// ---- matching ---------------------------------------------------------------------------
step('exclusion and matching');
const outsider = members.pop();
same((await call(host.cookie, 'POST', `/api/admin/users/${outsider.id}/exclude`, { json: { excluded: true } })).status, 200);
ok((await nextVersion()) > firstVersion, 'a change is announced on the stream');
same((await call(members[0].cookie, 'POST', '/api/photos', { form: photoForm('too-early') })).status, 400, 'no uploads before matching');
same((await call(host.cookie, 'POST', '/api/admin/match', { json: {} })).status, 200, 'host matches');
const matched = [host, ...members];
const wardOf = new Map();
for (const person of matched) {
  const state = (await call(person.cookie, 'GET', '/api/state')).body;
  same(state.phase, 'mission');
  ok(state.mission && state.mission.ward.id !== person.id, `${person.name} guards someone else`);
  same(state.reveal, undefined, 'nobody knows their angel yet');
  same(state.mission.envelopeOpened, false);
  const opened = await call(person.cookie, 'POST', '/api/mission/open', { json: { envelopeId: state.mission.envelopeId } });
  same(opened.body.firstOpen, true);
  wardOf.set(person.id, state.mission.ward.id);
}
same(new Set(wardOf.values()).size, matched.length, 'everyone is guarded by exactly one angel');
for (const [angel, ward] of wardOf) ok(wardOf.get(ward) !== angel, 'no two people guard each other');
const outsiderState = (await call(outsider.cookie, 'GET', '/api/state')).body;
same(outsiderState.mission, undefined, 'an excluded member has no mission');
const control = (await call(host.cookie, 'GET', '/api/admin/state')).body;
ok(!JSON.stringify(control).match(/"ward|angel/i), 'the control room carries no pairs');
same((await call(host.cookie, 'GET', '/api/stage')).body.ceremony, undefined, 'the stage carries no ceremony data yet');

// ---- photos -----------------------------------------------------------------------------
step('secret photos');
// Follow a pair that does not involve the host: the host's account also runs the big screen,
// so it is allowed to load photos during the reveal, which is not what these checks are about.
const angel = members.find((person) => wardOf.get(person.id) !== host.id);
const ward = matched.find((person) => person.id === wardOf.get(angel.id));
const bystander = matched.find((person) => ![angel.id, ward.id, host.id].includes(person.id));
const uploaded = await call(angel.cookie, 'POST', '/api/photos', { form: photoForm('one') });
same(uploaded.status, 200, 'an angel uploads a photo');
same([uploaded.body.photo.width, uploaded.body.photo.height], [1600, 1200], 'size is read from the file itself');
const photoId = uploaded.body.photo.id;
same((await call(angel.cookie, 'POST', '/api/photos', { form: photoForm('one') })).status, 409, 'the same photo twice is refused');
same((await call(angel.cookie, 'POST', '/api/photos', { form: photoForm('two', 1200, 1600) })).status, 200);
const notImage = new FormData();
notImage.append('image', new Blob(['<svg onload=alert(1)>'], { type: 'image/jpeg' }), 'x.jpg');
notImage.append('thumb', new Blob([jpeg(10, 10, 't')], { type: 'image/jpeg' }), 't.jpg');
same((await call(angel.cookie, 'POST', '/api/photos', { form: notImage })).status, 415, 'non-images are refused whatever they claim to be');
same((await call(outsider.cookie, 'POST', '/api/photos', { form: photoForm('outsider') })).status, 403, 'only matched members upload');

const mine = await call(angel.cookie, 'GET', `/api/photos/${photoId}/full`);
same(mine.status, 200, 'the uploader sees their photo');
same(mine.headers.get('content-type'), 'image/jpeg');
ok((mine.headers.get('cache-control') ?? '').startsWith('private'), 'photos are never cached publicly');
for (const [who, person] of [['the person in the photo', ward], ['a bystander', bystander], ['an outsider', outsider]]) {
  same((await call(person.cookie, 'GET', `/api/photos/${photoId}/full`)).status, 404, `${who} cannot fetch it`);
}
if (host.id !== angel.id) same((await call(host.cookie, 'GET', `/api/photos/${photoId}/thumb`)).status, 404, 'not even the host can fetch it');
same((await call(bystander.cookie, 'DELETE', `/api/photos/${photoId}`)).status, 404, 'others cannot delete it');
same((await call(angel.cookie, 'GET', '/api/state')).body.mission.photos.length, 2, 'the uploader sees their own count');

// ---- the show ---------------------------------------------------------------------------
step('the show');
const show = (action, extra) => call(host.cookie, 'POST', '/api/admin/show', { json: { action, ...extra } });
const stage = async () => (await call(host.cookie, 'GET', '/api/stage')).body;
same((await call(members[1].cookie, 'POST', '/api/admin/show', { json: { action: 'next' } })).status, 403, 'members cannot drive the show');
same((await call(host.cookie, 'POST', '/api/admin/phase', { json: { phase: 'ceremony' } })).status, 200);
same((await call(angel.cookie, 'POST', '/api/photos', { form: photoForm('late') })).status, 400, 'uploads close when the show starts');
same((await stage()).ceremony.index, -1, 'the show opens before anyone is called');

let turns = 0;
let sawWardPhotos = false;
for (let guard = 0; guard < 200; guard += 1) {
  const now = await stage();
  if (now.phase !== 'ceremony' || now.ceremony.index >= now.ceremony.total) break;
  const { ceremony } = now;
  if (ceremony.index >= 0 && ceremony.step === 'call') {
    turns += 1;
    same(ceremony.angelId, null, 'the angel is not sent while the person is guessing');
    same(ceremony.photos.length, 0);
    const person = matched.find((candidate) => candidate.id === ceremony.person.id);
    same((await call(person.cookie, 'GET', '/api/state')).body.reveal, undefined, 'their own phone does not know yet');
    same((await show('next')).status, 400, 'cannot reveal without a selection');
    same((await show('guess', { personId: person.id, guessId: wardOf.get(person.id) })).status, 200, 'tap a different member');
    if (person.id === ward.id && host.id !== angel.id) {
      same((await call(host.cookie, 'GET', `/api/photos/${photoId}/full`)).status, 404, 'photos stay hidden until the reveal');
    }
  }
  if (ceremony.index >= 0 && ceremony.step === 'reveal') {
    const person = matched.find((candidate) => candidate.id === ceremony.person.id);
    same(wardOf.get(ceremony.angelId), person.id, 'the stage reveals the true angel');
    if (person.id === ward.id) {
      same((await call(host.cookie, 'GET', `/api/photos/${photoId}/full`)).status, 200, 'the big screen can now load the photos');
      same((await call(ward.cookie, 'GET', `/api/photos/${photoId}/full`)).status, 404, 'but the phone waits for the wreath');
    }
  }
  if (ceremony.index >= 0 && ceremony.step === 'photos' && ceremony.person.id === ward.id) {
    sawWardPhotos = true;
    same(ceremony.photos.length, 2);
    const state = (await call(ward.cookie, 'GET', '/api/state')).body;
    same(state.reveal.angel.id, angel.id, 'now their phone shows the angel');
    same((await call(ward.cookie, 'GET', `/api/photos/${photoId}/full`)).status, 200, 'and the photos of them');
    same((await call(bystander.cookie, 'GET', `/api/photos/${photoId}/full`)).status, 404, 'still not anyone else');
  }
  same((await show('next')).status, 200);
}
same(turns, matched.length, 'everyone is called exactly once');
ok(sawWardPhotos, 'the photo step was shown');
const finale = await stage();
same(finale.ceremony.chain.length, matched.length, 'the finale shows the whole ring');

// ---- awards -----------------------------------------------------------------------------
step('awards and votes');
await show('next');
const paparazzi = await stage();
same(paparazzi.awards.scene, 'paparazzi');
same(paparazzi.awards.paparazzi.ranking[0].person.id, angel.id, 'most photos wins');
same((await call(members[1].cookie, 'POST', '/api/votes', { json: { award: 'useless', candidateId: members[2].id } })).status, 400, 'no voting before it opens');
await show('next');
const ballot = (await call(members[1].cookie, 'GET', '/api/state')).body.awards.vote;
same(ballot.award, 'useless');
ok(!ballot.candidates.some((candidate) => candidate.id === members[1].id), 'you are not on your own ballot');
same((await call(members[1].cookie, 'POST', '/api/votes', { json: { award: 'useless', candidateId: members[1].id } })).status, 400, 'no voting for yourself');
same((await call(outsider.cookie, 'POST', '/api/votes', { json: { award: 'useless', candidateId: members[1].id } })).status, 403, 'outsiders do not vote');
const favourite = members[2];
for (const voter of matched) {
  const candidate = voter.id === favourite.id ? members[3] : favourite;
  same((await call(voter.cookie, 'POST', '/api/votes', { json: { award: 'useless', candidateId: candidate.id } })).status, 200);
}
same((await call(members[1].cookie, 'POST', '/api/votes', { json: { award: 'useless', candidateId: members[3].id } })).status, 409, 'one ballot each');
const voting = await stage();
same(voting.awards.vote.votedIds.length, matched.length, 'the stage shows who has voted');
same(voting.awards.result, undefined, 'but no tallies');
ok(!JSON.stringify((await call(host.cookie, 'GET', '/api/admin/state')).body).includes('sequence'), 'nor does the control room');
same((await call(members[1].cookie, 'GET', '/api/state')).body.awards.winners, undefined, 'members see no result yet');

await show('next');
same((await call(members[1].cookie, 'POST', '/api/votes', { json: { award: 'surprise', candidateId: members[4].id } })).status, 200, 'second vote opens');
await show('next');
const result = (await stage()).awards.result;
same(result.award, 'useless');
same(result.sequence.length, matched.length, 'every ballot is counted on screen');
same(result.sequence.at(-1), favourite.id, 'the deciding ballot comes last');
await show('next');
await show('next');
const closing = (await call(members[1].cookie, 'GET', '/api/state')).body.awards.winners;
same(closing.useless.map((person) => person.id), [favourite.id]);
same(closing.surprise.map((person) => person.id), [members[4].id]);
same(closing.paparazzi.count, 2);

// ---- sign-out ---------------------------------------------------------------------------
step('sign-out');
same((await call(members[1].cookie, 'POST', '/api/auth/logout', { json: {} })).status, 200);
same((await call(members[1].cookie, 'GET', '/api/state')).body.me, null, 'the session is gone after signing out');
await reader.cancel();

console.log(`smoke test passed: ${checks} checks`);
