// Local development helper: fills a dev server (DEV_LOGIN=1) with made-up people and activity
// through the same HTTP API the site uses. Never run against a real deployment.
//
//   node scripts/seed-dev.mjs users [count]     sign people in, give them avatars
//   node scripts/seed-dev.mjs match             admin: match guardian angels
//   node scripts/seed-dev.mjs photos            everyone uploads a few sample photos
//   node scripts/seed-dev.mjs phase <name>      admin: mission | ceremony | awards
//   node scripts/seed-dev.mjs show <action>     admin: next | prev | restart | scene:<name>
//   node scripts/seed-dev.mjs votes <award>     everyone votes: useless | surprise
//   node scripts/seed-dev.mjs scatter <award>   everyone votes for a different person (worst case for the count)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ORIGIN = process.env.SEED_ORIGIN ?? 'http://127.0.0.1:4025';
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? '.data');
const ADMIN = '赵程鑫';
const NAMES = [
  ADMIN, '林知夏', '周予安', '陈星野', '苏慕白', '许清嘉', '顾南乔', '沈亦舟', '江晚晴', '叶书禾',
  '秦朗', '温以宁', '陆景行', '宋时雨', '何川', '方可', '夏至', '白露', 'Olivia Chen', '孟冬',
  '唐棠', '黎明', '乔安', '郁青',
  // Enough for a large team, with a few long names to stress the layouts.
  '欧阳明月', '韩松', '贺兰山', 'Alexander Wu', '司马相如', '程心', '罗辑', '云天明', '艾小米', '关一帆',
  '章北海', '丁仪', '史强', '汪淼', '叶文洁', '庄颜', '常伟思', '吴岳', '东方延绪', '蓝西',
  '褚岩', '北宫伯伦', '艾AA', '维德',
];

if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(ORIGIN)) {
  console.error('seed-dev only talks to a local development server');
  process.exit(1);
}

async function call(cookie, method, route, body, form) {
  const headers = { 'X-Xmas': '1' };
  if (cookie) headers.Cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(ORIGIN + route, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { ok: response.ok, status: response.status, json, cookie: response.headers.getSetCookie?.()[0]?.split(';')[0] };
}

async function signIn(name) {
  const result = await call(null, 'POST', '/api/dev/login', { name });
  if (!result.ok) throw new Error(`dev login failed for ${name}: ${result.status}`);
  return { name, id: result.json.id, cookie: result.cookie };
}

async function everyone(count = NAMES.length) {
  const people = [];
  for (const name of NAMES.slice(0, count)) people.push(await signIn(name));
  return people;
}

function currentCount() {
  const db = new DatabaseSync(path.join(DATA_DIR, 'christmas.sqlite'));
  const n = db.prepare("SELECT COUNT(*) AS n FROM users WHERE open_id LIKE 'dev:%'").get().n;
  db.close();
  return n;
}

/** Sample images come from pictures that ship with macOS; they stay on this machine. */
function sampleDir() {
  const dir = path.join(DATA_DIR, 'samples');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function avatars() {
  const dir = path.join(sampleDir(), 'avatars');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    const root = '/Library/User Pictures';
    let index = 0;
    for (const group of readdirSync(root)) {
      for (const file of readdirSync(path.join(root, group))) {
        if (!/\.(heic|tif|png|jpg)$/i.test(file)) continue;
        const out = path.join(dir, `${String(index).padStart(2, '0')}.jpg`);
        try {
          execFileSync('sips', ['-s', 'format', 'jpeg', '-Z', '480', path.join(root, group, file), '--out', out], { stdio: 'ignore' });
          index += 1;
        } catch {
          // skip unreadable pictures
        }
      }
    }
  }
  return readdirSync(dir).filter((file) => file.endsWith('.jpg')).sort().map((file) => path.join(dir, file));
}

function photos() {
  const dir = path.join(sampleDir(), 'photos');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    const root = '/System/Library/Desktop Pictures';
    const sources = readdirSync(root).filter((file) => file.endsWith('.heic')).slice(0, 12);
    // Height x width crops, to exercise portrait, landscape and square layouts.
    const crops = [[2000, 1500], [1500, 2000], [1800, 1800], [2160, 1215], [1215, 2160], [1400, 2100]];
    sources.forEach((file, index) => {
      const [height, width] = crops[index % crops.length];
      const out = path.join(dir, `${String(index).padStart(2, '0')}.jpg`);
      try {
        execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', '3000', path.join(root, file), '--out', out], { stdio: 'ignore' });
        execFileSync('sips', ['-c', String(height), String(width), out], { stdio: 'ignore' });
      } catch {
        // skip unreadable pictures
      }
    });
  }
  return readdirSync(dir).filter((file) => file.endsWith('.jpg')).sort().map((file) => path.join(dir, file));
}

function thumbnail(file) {
  const out = `${file}.thumb.jpg`;
  if (!existsSync(out)) execFileSync('sips', ['-Z', '640', file, '--out', out], { stdio: 'ignore' });
  return out;
}

const [command, argument] = process.argv.slice(2);

if (command === 'users') {
  const people = await everyone(Number(argument) || NAMES.length);
  const pictures = avatars();
  const db = new DatabaseSync(path.join(DATA_DIR, 'christmas.sqlite'));
  mkdirSync(path.join(DATA_DIR, 'avatars'), { recursive: true });
  people.forEach((person, index) => {
    // Leave a few without a picture to see the monogram fallback.
    if (index % 6 === 4 || pictures.length === 0) return;
    writeFileSync(path.join(DATA_DIR, 'avatars', String(person.id)), readFileSync(pictures[index % pictures.length]));
    db.prepare("UPDATE users SET avatar_mime = 'image/jpeg', avatar_rev = avatar_rev + 1 WHERE id = ?").run(person.id);
  });
  db.close();
  console.log(`signed in ${people.length} people`);
} else if (command === 'match') {
  const admin = await signIn(ADMIN);
  console.log((await call(admin.cookie, 'POST', '/api/admin/match', {})).json);
} else if (command === 'phase') {
  const admin = await signIn(ADMIN);
  console.log((await call(admin.cookie, 'POST', '/api/admin/phase', { phase: argument })).json);
} else if (command === 'show') {
  const admin = await signIn(ADMIN);
  const body = argument?.startsWith('scene:') ? { action: 'scene', scene: argument.slice(6) } : { action: argument };
  console.log((await call(admin.cookie, 'POST', '/api/admin/show', body)).json);
} else if (command === 'photos') {
  const people = await everyone(currentCount());
  const samples = photos();
  let uploaded = 0;
  for (const [index, person] of people.entries()) {
    const count = [7, 3, 0, 5, 2, 9, 1, 4][index % 8];
    for (let n = 0; n < count; n += 1) {
      const file = samples[(index * 3 + n) % samples.length];
      const form = new FormData();
      // A few trailing bytes make each upload unique, as real photos would be.
      const bytes = Buffer.concat([readFileSync(file), Buffer.from(`${person.id}-${n}`)]);
      form.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'photo.jpg');
      form.append('thumb', new Blob([readFileSync(thumbnail(file))], { type: 'image/jpeg' }), 'thumb.jpg');
      const result = await call(person.cookie, 'POST', '/api/photos', null, form);
      if (result.ok) uploaded += 1;
      else if (result.json?.error?.code !== 'PHOTO_DUPLICATE') console.log(person.name, result.status, result.json?.error?.code);
    }
  }
  console.log(`uploaded ${uploaded} photos`);
} else if (command === 'votes') {
  const people = await everyone(currentCount());
  const favourites = [people[2], people[5], people[5], people[7], people[7], people[7], people[9]];
  let cast = 0;
  for (const [index, person] of people.entries()) {
    const pool = (index % 4 === 0 ? people : favourites).filter((candidate) => candidate.id !== person.id);
    const candidate = pool[(index * 7 + 3) % pool.length];
    const result = await call(person.cookie, 'POST', '/api/votes', { award: argument, candidateId: candidate.id });
    if (result.ok) cast += 1;
    else console.log(person.name, result.status, result.json?.error?.code);
  }
  console.log(`cast ${cast} votes`);
} else if (command === 'scatter') {
  // Votes spread over many candidates, with a narrow leading group.
  const people = await everyone(currentCount());
  let cast = 0;
  for (const [index, person] of people.entries()) {
    const target = index % 5 === 0 ? people[3] : index % 7 === 0 ? people[8] : people[(index + 1) % people.length];
    const candidate = target.id === person.id ? people[(index + 2) % people.length] : target;
    const result = await call(person.cookie, 'POST', '/api/votes', { award: argument, candidateId: candidate.id });
    if (result.ok) cast += 1;
    else console.log(person.name, result.status, result.json?.error?.code);
  }
  console.log(`cast ${cast} votes`);
} else {
  console.error('usage: node scripts/seed-dev.mjs users|match|photos|phase|show|votes|scatter [argument]');
  process.exit(1);
}
