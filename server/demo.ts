import { openDatabase, type Db } from './db.ts';
import { Game, type UserRow } from './game.ts';
import { seededRandomInt, type RandomInt } from './random.ts';
import { MemoryPhotoStore } from './storage.ts';
import type { AwardKey } from '../shared/types.ts';

const NAMES = [
  '林知夏', '周予安', '陈星野', '苏慕白', '许清嘉', '顾南乔', '沈亦舟',
  '江晚晴', '叶书禾', '秦朗', '温以宁', '陆景行', '宋时雨', '何川',
];

const PALETTES: [string, string, string][] = [
  ['#2b1d1a', '#8a4b2c', '#f2c178'],
  ['#14232b', '#2f5d62', '#e9d8a6'],
  ['#231a2b', '#6b3f69', '#f1b5a1'],
  ['#1b2a1f', '#44624a', '#f0e0b2'],
  ['#2a1616', '#93302f', '#f6d6a8'],
  ['#1a2233', '#3f5c8c', '#f3e3c3'],
];

const SHAPES: [number, number][] = [
  [1200, 1600],
  [1600, 1200],
  [1400, 1400],
  [1080, 1920],
  [1800, 1200],
];

/** A soft out-of-focus scene standing in for a real photo during rehearsals. */
function placeholderPhoto(random: RandomInt, label: string): { svg: string; width: number; height: number } {
  const [width, height] = SHAPES[random(SHAPES.length)]!;
  const [dark, mid, light] = PALETTES[random(PALETTES.length)]!;
  const lights: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    const r = 40 + random(170);
    const opacity = (12 + random(34)) / 100;
    lights.push(
      `<circle cx="${random(width)}" cy="${random(height)}" r="${r}" fill="${random(4) === 0 ? mid : light}" opacity="${opacity}"/>`,
    );
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
<radialGradient id="v" cx="50%" cy="45%" r="75%"><stop offset="55%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity=".55"/></radialGradient>
<filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="22"/></filter>
</defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<g filter="url(#b)">${lights.join('')}</g>
<rect width="100%" height="100%" fill="url(#v)"/>
<text x="${width / 2}" y="${height - 70}" text-anchor="middle" font-family="Georgia, 'Songti SC', serif" font-size="44" letter-spacing="10" fill="${light}" opacity=".7">${label}</text>
</svg>`;
  return { svg, width, height };
}

/**
 * A self-contained rehearsal event held in memory: made-up people, placeholder photos and
 * simulated ballots, so the show can be previewed without touching or revealing the real one.
 */
export class Demo {
  game!: Game;
  private db!: Db;
  private users: UserRow[] = [];
  private timer: NodeJS.Timeout | null = null;
  private random: RandomInt = seededRandomInt(1225);
  private options: { joinUrl: string; onChange: () => void; version: () => number };

  constructor(options: { joinUrl: string; onChange: () => void; version: () => number }) {
    this.options = options;
    this.reset();
  }

  reset(): void {
    this.stopVoting();
    this.db?.close();
    this.db = openDatabase(':memory:');
    this.random = seededRandomInt(1225 + Math.floor(Math.random() * 1e6));
    const now = Date.now();
    const insert = this.db.prepare('INSERT INTO users(open_id, name, created_at, last_seen_at) VALUES(?, ?, ?, ?)');
    NAMES.forEach((name, index) => insert.run(`demo:${index}`, name, now + index, now));
    this.users = this.db.prepare('SELECT * FROM users ORDER BY id').all() as unknown as UserRow[];

    this.game = new Game({
      db: this.db,
      photos: new MemoryPhotoStore(),
      maxPhotosPerUser: 99,
      joinUrl: this.options.joinUrl,
      login: { feishu: false, dev: false },
      isAdmin: () => true,
      onChange: this.options.onChange,
      version: this.options.version,
      demo: true,
    });
    this.game.match();

    // Uneven on purpose: one busy photographer, a few quiet ones, one with nothing at all.
    const counts = [9, 5, 0, 3, 6, 2, 4, 1, 7, 3, 2, 5, 4, 3];
    this.users.forEach((user, index) => {
      for (let n = 0; n < counts[index % counts.length]!; n += 1) {
        const { svg, width, height } = placeholderPhoto(this.random, `彩排 · ${String(n + 1).padStart(2, '0')}`);
        const data = new TextEncoder().encode(svg);
        // Vary the bytes so identical scenes are not rejected as duplicates.
        const unique = new TextEncoder().encode(`${svg}<!--${user.id}-${n}-->`);
        this.game.addPhoto(user, {
          full: unique,
          thumb: data,
          width,
          height,
          mime: 'image/svg+xml',
          thumbMime: 'image/svg+xml',
        });
      }
    });
    this.game.setPhase('ceremony');
  }

  /** Call after every stage action: ballots trickle in while a demo vote is open. */
  sync(): void {
    const scene = this.game.stageState().awards?.scene;
    const award: AwardKey | null = scene === 'vote-useless' ? 'useless' : scene === 'vote-surprise' ? 'surprise' : null;
    this.stopVoting();
    if (!award) return;
    // A few favourites make for a closer count.
    const favourites = [this.users[1]!, this.users[4]!, this.users[4]!, this.users[8]!, this.users[8]!, this.users[11]!];
    const cast = () => {
      const voted = new Set(this.game.stageState().awards?.vote?.votedIds ?? []);
      const voter = this.users.find((user) => !voted.has(user.id));
      if (!voter) return this.stopVoting();
      const pool = (this.random(4) === 0 ? this.users : favourites).filter((user) => user.id !== voter.id);
      try {
        this.game.vote(voter, award, pool[this.random(pool.length)]!.id);
      } catch {
        this.stopVoting();
      }
    };
    this.timer = setInterval(cast, 650);
    this.timer.unref();
  }

  private stopVoting(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  close(): void {
    this.stopVoting();
    this.db.close();
  }
}
