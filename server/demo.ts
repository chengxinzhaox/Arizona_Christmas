import { openDatabase, type Db } from './db.ts';
import { Game, GameError, type UserRow } from './game.ts';
import { seededRandomInt, type RandomInt } from './random.ts';
import { Hub } from './hub.ts';
import { MemoryPhotoStore } from './storage.ts';
import type { AwardKey, ClientState, MemberPreview, PreviewScene } from '../shared/types.ts';

const NAMES = [
  '林知夏', '周予安', '陈星野', '苏慕白', '许清嘉', '顾南乔', '沈亦舟',
  '江晚晴', '叶书禾', '秦朗', '温以宁', '陆景行', '宋时雨', '何川',
];

/** Rehearsals can be held at the size of the real team. */
export const DEMO_MIN_PEOPLE = 3;
export const DEMO_MAX_PEOPLE = 60;
const DEMO_DEFAULT_PEOPLE = NAMES.length;

const SURNAMES = ['方', '夏', '白', '孟', '唐', '黎', '乔', '郁', '韩', '贺', '程', '罗', '云', '艾', '关', '章', '丁', '史', '汪', '庄'];
const GIVEN = [
  '可', '至', '露', '冬', '棠', '明', '安', '青', '松', '兰山', '心', '辑', '天明', '小米', '一帆',
  '北海', '仪', '强', '淼', '颜', '念', '初', '言', '禾', '舟', '晚', '星', '屿', '遥', '砚',
];

/** Made-up names for a rehearsal of the given size; the same size always gives the same people. */
function demoNames(count: number): string[] {
  const names = NAMES.slice(0, count);
  for (let index = 0; names.length < count; index += 1) {
    // Stepping through the two lists at different paces keeps every combination distinct.
    const name = SURNAMES[index % SURNAMES.length]! + GIVEN[(index * 7) % GIVEN.length]!;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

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
  private lobby!: ClientState;
  private excludedLobby!: ClientState;
  private outsider!: UserRow;
  private staticScene: 'welcome' | 'lobby' | 'excluded' | 'outsider' | null = 'lobby';
  private reserveBallot = false;
  private timer: NodeJS.Timeout | null = null;
  private random: RandomInt = seededRandomInt(1225);
  readonly hub = new Hub();
  private options: { joinUrl: string; maxPhotosPerUser?: number };
  private people = DEMO_DEFAULT_PEOPLE;

  constructor(options: { joinUrl: string; maxPhotosPerUser?: number }) {
    this.options = options;
    this.reset();
  }

  /** Starts the rehearsal over, optionally with a different number of made-up people. */
  reset(people: number = this.people): void {
    if (!Number.isInteger(people) || people < DEMO_MIN_PEOPLE || people > DEMO_MAX_PEOPLE) {
      throw new RangeError(`A rehearsal needs between ${DEMO_MIN_PEOPLE} and ${DEMO_MAX_PEOPLE} people`);
    }
    this.people = people;
    this.stopVoting();
    this.staticScene = 'lobby';
    this.reserveBallot = false;
    this.db?.close();
    this.db = openDatabase(':memory:');
    this.random = seededRandomInt(1225 + Math.floor(Math.random() * 1e6));
    const now = Date.now();
    const insert = this.db.prepare('INSERT INTO users(open_id, name, created_at, last_seen_at) VALUES(?, ?, ?, ?)');
    demoNames(people).forEach((name, index) => insert.run(`demo:${index}`, name, now + index, now));
    this.users = this.db.prepare('SELECT * FROM users ORDER BY id').all() as unknown as UserRow[];

    const outsiderId = Number(insert.run('demo:visitor', '余冬', now + people, now).lastInsertRowid);
    this.game = new Game({
      db: this.db,
      photos: new MemoryPhotoStore(),
      maxPhotosPerUser: this.options.maxPhotosPerUser ?? 99,
      joinUrl: new URL('/admin/preview', this.options.joinUrl).href,
      login: { feishu: false, dev: false },
      isAdmin: (user) => user.id === 0, // Reserved for the authenticated host’s stage photo requests.
      onChange: this.hub.bump,
      version: () => this.hub.current,
      demo: true,
    });
    this.game.setExcluded(outsiderId, true);
    this.outsider = this.game.user(outsiderId)!;
    this.lobby = this.game.clientState(this.member);
    this.excludedLobby = this.game.clientState(this.outsider);
    this.game.match();

    // Uneven on purpose: one busy photographer, a few quiet ones, one with nothing at all.
    const counts = [9, 5, 0, 3, 6, 2, 4, 1, 7, 3, 2, 5, 4, 3];
    this.users.forEach((user, index) => {
      const guardsTester = this.game.clientState(user).mission?.ward.id === this.member.id;
      const count = Math.min(this.options.maxPhotosPerUser ?? 99, Math.max(counts[index % counts.length]!, guardsTester ? 1 : 0));
      for (let n = 0; n < count; n += 1) {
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

  /** This fictional participant starts with an empty album. */
  get member(): UserRow {
    return this.users[2]!;
  }

  preview(): MemberPreview {
    const v = this.hub.current;
    switch (this.staticScene) {
      case 'welcome': return { v, scene: 'welcome', member: this.game.clientState(null) };
      case 'lobby': return { v, scene: 'lobby', member: this.lobby };
      case 'excluded': return { v, scene: 'excluded', member: this.excludedLobby };
      case 'outsider': return { v, scene: 'outsider', member: this.game.clientState(this.outsider) };
    }
    const member = this.game.clientState(this.member);
    const scene = member.awards?.scene ?? (member.phase === 'mission' ? 'mission' : member.reveal ? 'revealed' : 'waiting');
    return { v, scene, member };
  }

  goTo(scene: PreviewScene): void {
    this.stopVoting();
    this.reserveBallot = true;
    this.staticScene = null;
    switch (scene) {
      case 'welcome':
      case 'lobby':
      case 'excluded':
      case 'outsider':
        this.staticScene = scene;
        if (scene === 'outsider') this.game.setPhase('mission');
        break;
      case 'mission':
        this.game.setPhase('mission');
        break;
      case 'waiting':
      case 'revealed':
        this.game.previewTurn(this.member.id, scene === 'revealed');
        break;
      default:
        // A direct jump to a count has sample ballots even if its vote was never rehearsed.
        for (const award of ['useless', 'surprise'] as const) {
          if (scene === 'end' || scene === `result-${award}`) {
            this.game.gotoAwards(`vote-${award}`);
            for (const voter of this.remainingVoters()) this.cast(voter, award);
          }
        }
        this.game.gotoAwards(scene);
        this.sync();
    }
    this.hub.bump();
  }

  requireActiveMember(): UserRow {
    if (this.staticScene) throw new GameError('PREVIEW_CLOSED', '请先进入对应的体验阶段');
    return this.member;
  }

  private remainingVoters(): UserRow[] {
    const voted = new Set(this.game.stageState().awards?.vote?.votedIds);
    return this.users.filter((user) => (!this.reserveBallot || user.id !== this.member.id) && !voted.has(user.id));
  }

  private cast(voter: UserRow, award: AwardKey): void {
    const favourites = [1, 4, 4, 8, 8, 11].map((index) => this.users[index % this.users.length]!);
    const pool = (this.random(4) === 0 ? this.users : favourites).filter((user) => user.id !== voter.id);
    this.game.vote(voter, award, pool[this.random(pool.length)]!.id);
  }

  /** Ballots trickle in while a demo vote is open. */
  sync(): void {
    this.staticScene = null;
    const scene = this.game.stageState().awards?.scene;
    const award: AwardKey | null = scene === 'vote-useless' ? 'useless' : scene === 'vote-surprise' ? 'surprise' : null;
    this.stopVoting();
    if (!award) return;
    this.timer = setInterval(() => {
      const voter = this.remainingVoters()[0];
      if (!voter) return this.stopVoting();
      this.cast(voter, award);
    }, 650);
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
