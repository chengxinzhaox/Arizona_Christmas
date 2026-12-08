import { createHash, randomBytes } from 'node:crypto';
import type {
  AdminState,
  AdminUser,
  AwardKey,
  AwardsScene,
  CeremonyStep,
  ClientState,
  Person,
  Phase,
  PhotoInfo,
  StageAwards,
  StageCeremony,
  StageState,
  Winners,
} from '../shared/types.ts';
import { AWARDS_SCENES, soloPhotoCount } from '../shared/types.ts';
import { readJson, transaction, writeJson, type Db } from './db.ts';
import {
  guardianRing,
  leaders,
  randomSeed,
  secureRandomInt,
  shuffled,
  suspenseOrder,
  tally,
  type RandomInt,
} from './random.ts';

export class GameError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface UserRow {
  id: number;
  open_id: string;
  union_id: string | null;
  name: string;
  avatar_url: string | null;
  avatar_mime: string | null;
  avatar_rev: number;
  excluded: number;
  created_at: number;
}

export type PhotoKind = 'full' | 'thumb';

export interface PhotoStore {
  write(id: string, kind: PhotoKind, data: Uint8Array): void;
  read(id: string, kind: PhotoKind): Uint8Array | null;
  remove(id: string): void;
}

interface PhotoRow {
  id: string;
  uploader_id: number;
  ward_id: number;
  width: number;
  height: number;
  mime: string;
  thumb_mime: string;
  created_at: number;
}

interface EventState {
  phase: Phase;
  envelopes: { matchId: string; openedBy: number[] };
  /** Fixed, shuffled seating of the participants around the wreath. */
  ring: number[];
  ceremony: {
    /** Random order in which people are called on stage. */
    order: number[];
    index: number;
    step: CeremonyStep;
    stepAt: number;
    seed: number;
    /** Photo currently shown during the photos step. */
    photo: number;
    /** Guesses locked at reveal, keyed by the ward. */
    guesses: Record<string, number>;
    pendingGuess: number | null;
  };
  awards: {
    scene: AwardsScene;
    sceneAt: number;
    seed: number;
    /** Replay order of the ballots, frozen when a result scene first opens. */
    sequences: Partial<Record<AwardKey, number[]>>;
  };
}

const STATE_KEY = 'event';
const AWARD_KEYS: readonly AwardKey[] = ['useless', 'surprise'];

function initialState(): EventState {
  return {
    phase: 'lobby',
    envelopes: { matchId: randomBytes(16).toString('hex'), openedBy: [] },
    ring: [],
    ceremony: { order: [], index: -1, step: 'call', stepAt: 0, seed: 0, photo: 0, guesses: {}, pendingGuess: null },
    awards: { scene: 'paparazzi', sceneAt: 0, seed: 0, sequences: {} },
  };
}

function voteScene(scene: AwardsScene): AwardKey | null {
  if (scene === 'vote-useless') return 'useless';
  if (scene === 'vote-surprise') return 'surprise';
  return null;
}

function resultScene(scene: AwardsScene): AwardKey | null {
  if (scene === 'result-useless') return 'useless';
  if (scene === 'result-surprise') return 'surprise';
  return null;
}

export interface NewPhoto {
  full: Uint8Array;
  thumb: Uint8Array;
  width: number;
  height: number;
  mime: string;
  thumbMime: string;
}

export interface GameOptions {
  db: Db;
  photos: PhotoStore;
  maxPhotosPerUser: number;
  joinUrl: string;
  login: { feishu: boolean; dev: boolean };
  isAdmin: (user: UserRow) => boolean;
  /** Called after every change so connected browsers can refresh. */
  onChange: () => void;
  version: () => number;
  demo?: boolean;
  random?: RandomInt;
  now?: () => number;
}

export class Game {
  private db: Db;
  private photos: PhotoStore;
  private options: GameOptions;
  private random: RandomInt;
  private now: () => number;
  private state: EventState;

  constructor(options: GameOptions) {
    this.options = options;
    this.db = options.db;
    this.photos = options.photos;
    this.random = options.random ?? secureRandomInt;
    this.now = options.now ?? Date.now;
    // Merge over the defaults so state saved by an earlier release gains any newer fields.
    const saved = readJson<Partial<EventState>>(this.db, STATE_KEY);
    const base = initialState();
    this.state = {
      ...base,
      ...saved,
      ceremony: { ...base.ceremony, ...saved?.ceremony },
      awards: { ...base.awards, ...saved?.awards },
    };
    if (saved && !saved.envelopes && this.state.phase !== 'lobby') {
      // Previous releases only recorded uploads, which required opening the envelope.
      const uploaders = this.db.prepare('SELECT DISTINCT uploader_id FROM photos').all() as { uploader_id: number }[];
      this.state.envelopes.openedBy = uploaders.map((row) => row.uploader_id);
      writeJson(this.db, STATE_KEY, this.state);
    }
  }

  get phase(): Phase {
    return this.state.phase;
  }

  // ---- people -------------------------------------------------------------

  user(id: number): UserRow | null {
    return (this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined) ?? null;
  }

  private person(row: UserRow): Person {
    const avatar = row.avatar_mime ? `/api/avatars/${row.id}?v=${row.avatar_rev}` : row.avatar_url;
    return { id: row.id, name: row.name, avatar: avatar ?? null };
  }

  private personById(id: number): Person {
    const row = this.user(id);
    if (!row) throw new GameError('USER_NOT_FOUND', '找不到这位成员', 404);
    return this.person(row);
  }

  private wardOf(angelId: number): number | null {
    const row = this.db.prepare('SELECT ward_id FROM assignments WHERE angel_id = ?').get(angelId) as
      | { ward_id: number }
      | undefined;
    return row?.ward_id ?? null;
  }

  private angelOf(wardId: number): number | null {
    const row = this.db.prepare('SELECT angel_id FROM assignments WHERE ward_id = ?').get(wardId) as
      | { angel_id: number }
      | undefined;
    return row?.angel_id ?? null;
  }

  private isParticipant(userId: number): boolean {
    return this.wardOf(userId) !== null;
  }

  private participantCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM assignments').get() as { n: number }).n;
  }

  /** Lobby: arrivals in order. After matching: participants in wreath order. */
  private people(): Person[] {
    if (this.state.phase === 'lobby') {
      const rows = this.db.prepare('SELECT * FROM users WHERE excluded = 0 ORDER BY created_at, id').all() as unknown as UserRow[];
      return rows.map((row) => this.person(row));
    }
    return this.state.ring.map((id) => this.personById(id));
  }

  // ---- state --------------------------------------------------------------

  private commit(state = this.state): void {
    writeJson(this.db, STATE_KEY, state);
    this.state = state;
    this.options.onChange();
  }

  private requireMatched(): void {
    if (this.state.phase === 'lobby') throw new GameError('NOT_MATCHED', '还没有完成匹配');
  }

  // ---- lobby & matching -----------------------------------------------------

  setExcluded(userId: number, excluded: boolean): void {
    if (this.state.phase !== 'lobby') throw new GameError('ALREADY_MATCHED', '匹配完成后不能再调整名单');
    if (!this.user(userId)) throw new GameError('USER_NOT_FOUND', '找不到这位成员', 404);
    this.db.prepare('UPDATE users SET excluded = ? WHERE id = ?').run(excluded ? 1 : 0, userId);
    this.options.onChange();
  }

  match(): void {
    if (this.state.phase !== 'lobby') throw new GameError('ALREADY_MATCHED', '已经匹配过了');
    const ids = (this.db.prepare('SELECT id FROM users WHERE excluded = 0 ORDER BY id').all() as { id: number }[]).map(
      (row) => row.id,
    );
    if (ids.length < 3) throw new GameError('TOO_FEW_PEOPLE', '至少需要 3 位成员才能匹配');
    const pairs = guardianRing(ids, this.random);
    transaction(this.db, () => {
      this.db.exec('DELETE FROM assignments');
      const insert = this.db.prepare('INSERT INTO assignments(angel_id, ward_id) VALUES(?, ?)');
      for (const [angel, ward] of pairs) insert.run(angel, ward);
      this.state = {
        ...initialState(),
        phase: 'mission',
        // Seating and stage order are shuffled independently of the pairing so neither hints at it.
        ring: shuffled(ids, this.random),
        ceremony: { ...initialState().ceremony, order: shuffled(ids, this.random) },
      };
      writeJson(this.db, STATE_KEY, this.state);
    });
    this.options.onChange();
  }

  canUnmatch(): boolean {
    if (this.state.phase !== 'mission') return false;
    return (this.db.prepare('SELECT COUNT(*) AS n FROM photos').get() as { n: number }).n === 0;
  }

  /** Back to the lobby. Only while nobody has uploaded yet, so no photo loses its meaning. */
  unmatch(): void {
    if (!this.canUnmatch()) throw new GameError('CANNOT_UNMATCH', '已经有人上传照片，不能再撤销匹配');
    transaction(this.db, () => {
      this.db.exec('DELETE FROM assignments');
      this.db.exec('DELETE FROM votes');
      this.state = initialState();
      writeJson(this.db, STATE_KEY, this.state);
    });
    this.options.onChange();
  }

  setPhase(phase: Phase): void {
    this.requireMatched();
    if (phase === 'lobby') throw new GameError('INVALID_PHASE', '请使用撤销匹配回到集结阶段');
    if (phase === this.state.phase) return;
    this.state.phase = phase;
    if (phase === 'awards') this.enterAwardsScene(this.state.awards.scene);
    this.commit();
  }

  private envelopeId(userId: number): string {
    return `${this.state.envelopes.matchId}:${userId}`;
  }

  openEnvelope(user: UserRow, envelopeId: string): boolean {
    if (this.phase !== 'mission' || envelopeId !== this.envelopeId(user.id)) {
      throw new GameError('ENVELOPE_CHANGED', '密信已经更新，请重新查看', 409);
    }
    if (!this.isParticipant(user.id)) throw new GameError('NOT_PARTICIPANT', '你没有参与本次匹配', 403);
    const envelopes = this.state.envelopes;
    if (envelopes.openedBy.includes(user.id)) return false;
    this.commit({
      ...this.state,
      envelopes: { ...envelopes, openedBy: [...envelopes.openedBy, user.id] },
    });
    return true;
  }

  // ---- ceremony -------------------------------------------------------------

  private currentPersonId(): number | null {
    const { order, index } = this.state.ceremony;
    return index >= 0 && index < order.length ? order[index]! : null;
  }

  private photoRows(wardId: number): PhotoRow[] {
    const angel = this.angelOf(wardId);
    if (angel === null) return [];
    return this.db
      .prepare('SELECT * FROM photos WHERE ward_id = ? AND uploader_id = ? ORDER BY created_at, id')
      .all(wardId, angel) as unknown as PhotoRow[];
  }

  private setStep(index: number, step: CeremonyStep, settled = false): void {
    const ceremony = this.state.ceremony;
    ceremony.pendingGuess = null;
    ceremony.index = index;
    ceremony.step = step;
    // A settled step is shown in its final pose instead of replaying its animation.
    ceremony.stepAt = settled ? 0 : this.now();
    ceremony.seed = randomSeed(this.random);
    ceremony.photo = 0;
  }

  private enterAwardsScene(scene: AwardsScene): void {
    const awards = this.state.awards;
    awards.scene = scene;
    awards.sceneAt = this.now();
    awards.seed = randomSeed(this.random);
    const voting = voteScene(scene);
    // Reopening a vote invalidates any count that was prepared earlier.
    if (voting) delete awards.sequences[voting];
    const result = resultScene(scene);
    if (result && !awards.sequences[result]) {
      awards.sequences[result] = suspenseOrder(this.ballots(result), this.random);
    }
  }

  /** One key drives the whole show from the opening to the closing scene. */
  next(): void {
    this.requireMatched();
    const { ceremony, awards } = this.state;
    const total = ceremony.order.length;
    if (this.state.phase === 'ceremony') {
      if (ceremony.index < 0) {
        this.setStep(0, 'call');
      } else if (ceremony.index >= total) {
        this.state.phase = 'awards';
        this.enterAwardsScene('paparazzi');
      } else if (ceremony.step === 'call') {
        const ward = this.currentPersonId()!;
        const guess = ceremony.guesses[ward] ?? ceremony.pendingGuess;
        if (guess == null) throw new GameError('GUESS_REQUIRED', '请先在大屏点选一位守护天使');
        ceremony.guesses[ward] = guess;
        this.setStep(ceremony.index, 'reveal');
      } else {
        const photos = this.photoRows(this.currentPersonId()!).length;
        if (ceremony.step === 'reveal' && photos > 0) {
          this.setStep(ceremony.index, 'photos');
        } else if (ceremony.step === 'photos' && ceremony.photo < soloPhotoCount(photos)) {
          // After the last solo print, the next press opens the complete wall.
          ceremony.photo += 1;
        } else {
          // The wall ends this turn. An empty album skips the photo step.
          this.setStep(ceremony.index + 1, 'call');
        }
      }
    } else if (this.state.phase === 'awards') {
      const position = AWARDS_SCENES.indexOf(awards.scene);
      const following = AWARDS_SCENES[position + 1];
      if (!following) return;
      this.enterAwardsScene(following);
    } else {
      return;
    }
    this.commit();
  }

  prev(): void {
    this.requireMatched();
    const { ceremony, awards } = this.state;
    const total = ceremony.order.length;
    if (this.state.phase === 'awards') {
      const position = AWARDS_SCENES.indexOf(awards.scene);
      if (position <= 0) {
        this.state.phase = 'ceremony';
        this.setStep(total, 'call', true);
      } else {
        this.enterAwardsScene(AWARDS_SCENES[position - 1]!);
      }
    } else if (this.state.phase === 'ceremony') {
      if (ceremony.index < 0) return;
      if (ceremony.index < total && ceremony.step === 'photos' && ceremony.photo > 0) {
        // Older releases may have saved the index of a fourth or later individual photo.
        const wall = soloPhotoCount(this.photoRows(this.currentPersonId()!).length);
        ceremony.photo = Math.max(0, Math.min(ceremony.photo, wall) - 1);
      } else if (ceremony.index < total && ceremony.step === 'photos') {
        this.setStep(ceremony.index, 'reveal', true);
      } else if (ceremony.index < total && ceremony.step === 'reveal') {
        this.setStep(ceremony.index, 'call', true);
      } else if (ceremony.index === 0) {
        this.setStep(-1, 'call', true);
      } else {
        const previous = ceremony.index - 1;
        const photos = this.photoRows(ceremony.order[previous]!).length;
        this.setStep(previous, photos > 0 ? 'photos' : 'reveal', true);
        // The wall was the last page before calling the next person.
        ceremony.photo = soloPhotoCount(photos);
      }
    } else {
      return;
    }
    this.commit();
  }

  gotoAwards(scene: AwardsScene): void {
    this.requireMatched();
    if (!AWARDS_SCENES.includes(scene)) throw new GameError('INVALID_SCENE', '未知的环节');
    this.state.phase = 'awards';
    this.enterAwardsScene(scene);
    this.commit();
  }

  /** Starts the reveal over with a fresh stage order. */
  restartCeremony(): void {
    this.requireMatched();
    const ids = this.state.ceremony.order;
    this.state.ceremony = { ...initialState().ceremony, order: shuffled(ids, this.random) };
    this.state.phase = 'ceremony';
    this.commit();
  }

  /** Records who the person on stage believes their angel is. */
  setGuess(wardId: number, guessId: number | null): void {
    const ceremony = this.state.ceremony;
    if (this.phase !== 'ceremony' || this.currentPersonId() !== wardId || ceremony.step !== 'call') {
      throw new GameError('NOT_GUESSING', '这一轮猜测已结束');
    }
    if (ceremony.guesses[wardId] !== undefined) throw new GameError('GUESS_LOCKED', '这次猜测已经揭晓');
    if (guessId !== null && (guessId === wardId || !this.isParticipant(guessId))) {
      throw new GameError('INVALID_GUESS', '不能选这位成员');
    }
    ceremony.pendingGuess = guessId;
    this.commit();
  }

  /** Jump the rehearsal screen to the test member without playing through every other turn. */
  previewTurn(wardId: number, revealed: boolean): void {
    if (!this.options.demo || !this.isParticipant(wardId)) throw new GameError('INVALID_PREVIEW', '无法预览');
    this.state.phase = 'ceremony';
    this.setStep(this.position(wardId), revealed ? 'photos' : 'call', true);
    this.commit();
  }

  private position(personId: number): number {
    return this.state.ceremony.order.indexOf(personId);
  }

  /** The big screen may show this person's angel and photos. */
  private revealedOnStage(wardId: number): boolean {
    if (this.state.phase === 'awards') return true;
    if (this.state.phase !== 'ceremony') return false;
    const position = this.position(wardId);
    if (position < 0) return false;
    const { index, step } = this.state.ceremony;
    return position < index || (position === index && step !== 'call');
  }

  /** The person's own device may show it: only after the wreath has finished on the big screen. */
  private revealedToWard(wardId: number): boolean {
    if (this.state.phase === 'awards') return true;
    if (this.state.phase !== 'ceremony') return false;
    const position = this.position(wardId);
    if (position < 0) return false;
    const { index, step } = this.state.ceremony;
    return position < index || (position === index && step === 'photos');
  }

  // ---- photos ---------------------------------------------------------------

  private photoInfo(row: PhotoRow): PhotoInfo {
    return { id: row.id, width: row.width, height: row.height, createdAt: row.created_at };
  }

  private uploadsBy(userId: number): PhotoRow[] {
    return this.db
      .prepare('SELECT * FROM photos WHERE uploader_id = ? ORDER BY created_at DESC, id')
      .all(userId) as unknown as PhotoRow[];
  }

  addPhoto(user: UserRow, photo: NewPhoto): PhotoInfo {
    if (this.state.phase !== 'mission') throw new GameError('UPLOAD_CLOSED', '现在不能上传照片');
    const wardId = this.wardOf(user.id);
    if (wardId === null) throw new GameError('NOT_PARTICIPANT', '你没有参与本次匹配', 403);
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM photos WHERE uploader_id = ?').get(user.id) as { n: number })
      .n;
    if (count >= this.options.maxPhotosPerUser) {
      throw new GameError('PHOTO_LIMIT', `最多上传 ${this.options.maxPhotosPerUser} 张`);
    }
    const sha256 = createHash('sha256').update(photo.full).digest('hex');
    const duplicate = this.db.prepare('SELECT id FROM photos WHERE uploader_id = ? AND sha256 = ?').get(user.id, sha256);
    if (duplicate) throw new GameError('PHOTO_DUPLICATE', '这张照片已经上传过了', 409);

    const id = randomBytes(16).toString('base64url');
    const createdAt = this.now();
    // Files first: a row must never point at a photo that is not on disk.
    this.photos.write(id, 'full', photo.full);
    this.photos.write(id, 'thumb', photo.thumb);
    try {
      this.db
        .prepare(
          `INSERT INTO photos(id, uploader_id, ward_id, width, height, bytes, sha256, mime, thumb_mime, created_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, user.id, wardId, photo.width, photo.height, photo.full.byteLength, sha256, photo.mime, photo.thumbMime, createdAt);
    } catch (error) {
      this.photos.remove(id);
      throw error;
    }
    this.options.onChange();
    return { id, width: photo.width, height: photo.height, createdAt };
  }

  deletePhoto(user: UserRow, id: string): void {
    if (this.state.phase !== 'mission') throw new GameError('UPLOAD_CLOSED', '现在不能删除照片');
    const row = this.db.prepare('SELECT * FROM photos WHERE id = ?').get(id) as PhotoRow | undefined;
    if (!row || row.uploader_id !== user.id) throw new GameError('PHOTO_NOT_FOUND', '找不到这张照片', 404);
    this.db.prepare('DELETE FROM photos WHERE id = ?').run(id);
    this.photos.remove(id);
    this.options.onChange();
  }

  /**
   * Photos stay private to their uploader until the reveal:
   * then the big screen (admin) and the person in the photo may see them.
   */
  readPhoto(user: UserRow, id: string, kind: PhotoKind): { data: Uint8Array; mime: string } | null {
    const row = this.db.prepare('SELECT * FROM photos WHERE id = ?').get(id) as PhotoRow | undefined;
    if (!row) return null;
    const allowed =
      row.uploader_id === user.id ||
      (row.ward_id === user.id && this.revealedToWard(row.ward_id)) ||
      (this.options.isAdmin(user) && this.revealedOnStage(row.ward_id));
    if (!allowed) return null;
    const data = this.photos.read(id, kind);
    if (!data) return null;
    return { data, mime: kind === 'full' ? row.mime : row.thumb_mime };
  }

  // ---- votes ----------------------------------------------------------------

  private ballots(award: AwardKey): number[] {
    return (
      this.db.prepare('SELECT candidate_id FROM votes WHERE award = ? ORDER BY created_at, voter_id').all(award) as {
        candidate_id: number;
      }[]
    ).map((row) => row.candidate_id);
  }

  private myVote(award: AwardKey, voterId: number): number | null {
    const row = this.db.prepare('SELECT candidate_id FROM votes WHERE award = ? AND voter_id = ?').get(award, voterId) as
      | { candidate_id: number }
      | undefined;
    return row?.candidate_id ?? null;
  }

  vote(user: UserRow, award: AwardKey, candidateId: number): void {
    if (this.state.phase !== 'awards' || voteScene(this.state.awards.scene) !== award) {
      throw new GameError('VOTE_CLOSED', '这一轮投票没有开放');
    }
    if (!this.isParticipant(user.id)) throw new GameError('NOT_PARTICIPANT', '你没有参与本次活动', 403);
    if (candidateId === user.id) throw new GameError('SELF_VOTE', '不能投给自己');
    if (!this.isParticipant(candidateId)) throw new GameError('INVALID_CANDIDATE', '不能投给这位成员');
    if (this.myVote(award, user.id) !== null) throw new GameError('ALREADY_VOTED', '你已经投过票了', 409);
    this.db
      .prepare('INSERT INTO votes(award, voter_id, candidate_id, created_at) VALUES(?, ?, ?, ?)')
      .run(award, user.id, candidateId, this.now());
    this.options.onChange();
  }

  resetVotes(award: AwardKey): void {
    if (!AWARD_KEYS.includes(award)) throw new GameError('INVALID_AWARD', '未知的奖项');
    this.db.prepare('DELETE FROM votes WHERE award = ?').run(award);
    delete this.state.awards.sequences[award];
    const result = resultScene(this.state.awards.scene);
    if (this.state.phase === 'awards' && result === award) this.enterAwardsScene(this.state.awards.scene);
    this.commit();
  }

  private photoRanking(): { id: number; count: number }[] {
    return this.db
      .prepare(
        `SELECT uploader_id AS id, COUNT(*) AS count FROM photos
         JOIN assignments ON assignments.angel_id = photos.uploader_id
         WHERE NOT EXISTS (
           SELECT 1 FROM json_each(?) AS guess
           WHERE CAST(guess.key AS INTEGER) = assignments.ward_id AND guess.value = assignments.angel_id
         )
         GROUP BY uploader_id ORDER BY count DESC, MIN(created_at)`,
      )
      .all(JSON.stringify(this.state.ceremony.guesses)) as unknown as { id: number; count: number }[];
  }

  private winners(): Winners {
    const ranking = this.photoRanking();
    const top = ranking[0]?.count ?? 0;
    const award = (key: AwardKey) => leaders(tally(this.ballots(key))).map((id) => this.personById(id));
    return {
      paparazzi:
        top > 0
          ? { people: ranking.filter((row) => row.count === top).map((row) => this.personById(row.id)), count: top }
          : null,
      useless: award('useless'),
      surprise: award('surprise'),
    };
  }

  // ---- views ----------------------------------------------------------------

  clientState(user: UserRow | null): ClientState {
    const base: ClientState = {
      v: this.options.version(),
      now: this.now(),
      login: this.options.login,
      me: null,
      phase: this.state.phase,
      people: [],
    };
    if (!user) return base;

    const wardId = this.wardOf(user.id);
    const participant = wardId !== null;
    base.me = {
      ...this.person(user),
      admin: this.options.isAdmin(user),
      participant,
      excluded: user.excluded === 1,
    };
    base.people = this.people();

    if (participant && this.state.phase !== 'lobby') {
      base.mission = {
        envelopeId: this.envelopeId(user.id),
        envelopeOpened: this.state.envelopes.openedBy.includes(user.id),
        ward: this.personById(wardId),
        photos: this.uploadsBy(user.id).map((row) => this.photoInfo(row)),
        max: this.options.maxPhotosPerUser,
        open: this.state.phase === 'mission',
      };
      if (this.revealedToWard(user.id)) {
        base.reveal = {
          angel: this.personById(this.angelOf(user.id)!),
          photos: this.photoRows(user.id).map((row) => this.photoInfo(row)),
        };
      }
    }

    if (this.state.phase === 'awards') {
      const scene = this.state.awards.scene;
      base.awards = { scene };
      const voting = voteScene(scene);
      if (voting && participant) {
        base.awards.vote = {
          award: voting,
          candidates: base.people.filter((person) => person.id !== user.id),
          myVote: this.myVote(voting, user.id),
        };
      }
      if (scene === 'end') base.awards.winners = this.winners();
    }
    return base;
  }

  stageState(): StageState {
    const stage: StageState = {
      v: this.options.version(),
      now: this.now(),
      demo: this.options.demo === true,
      phase: this.state.phase,
      joinUrl: this.options.joinUrl,
      people: this.people(),
    };

    if (this.state.phase === 'mission') {
      const row = this.db.prepare('SELECT COUNT(*) AS photos, COUNT(DISTINCT uploader_id) AS uploaders FROM photos').get() as {
        photos: number;
        uploaders: number;
      };
      stage.mission = { photos: row.photos, uploaders: row.uploaders, total: this.participantCount() };
    }
    if (this.state.phase === 'ceremony') stage.ceremony = this.stageCeremony();
    if (this.state.phase === 'awards') stage.awards = this.stageAwards();
    return stage;
  }

  private stageCeremony(): StageCeremony {
    const { order, index, step, stepAt, seed, guesses } = this.state.ceremony;
    const total = order.length;
    const personId = this.currentPersonId();
    const done = order.slice(0, Math.max(0, Math.min(index, total)));
    const revealing = personId !== null && step !== 'call';

    let chain: number[] | null = null;
    if (index >= total && total > 0) {
      chain = [order[0]!];
      for (let next = this.wardOf(chain[0]!); next !== null && next !== chain[0]; next = this.wardOf(next)) {
        chain.push(next);
        if (chain.length > total) break;
      }
    }

    const photos = revealing ? this.photoRows(personId).map((row) => this.photoInfo(row)) : [];
    return {
      index,
      total,
      step,
      stepAt,
      seed,
      person: personId === null ? null : this.personById(personId),
      guessId: personId === null ? null : (guesses[personId] ?? this.state.ceremony.pendingGuess),
      guessLocked: personId !== null && guesses[personId] !== undefined,
      angelId: revealing ? this.angelOf(personId) : null,
      photos,
      photoIndex: Math.min(this.state.ceremony.photo, soloPhotoCount(photos.length)),
      doneIds: done,
      haloIds: done.map((id) => this.angelOf(id)!),
      chain,
      correctGuesses: done.filter((id) => guesses[String(id)] === this.angelOf(id)).length,
    };
  }

  private stageAwards(): StageAwards {
    const { scene, sceneAt, seed, sequences } = this.state.awards;
    const awards: StageAwards = { scene, sceneAt, seed };
    if (scene === 'paparazzi') {
      const ranking = this.photoRanking();
      // Top three places; people sharing a count share the place.
      const places = [...new Set(ranking.map((row) => row.count))].slice(0, 3);
      awards.paparazzi = {
        ranking: ranking
          .filter((row) => places.includes(row.count))
          .slice(0, Math.max(6, ranking.filter((row) => row.count === ranking[0]?.count).length))
          .map((row) => ({ person: this.personById(row.id), count: row.count })),
        total: ranking.reduce((sum, row) => sum + row.count, 0),
      };
    }
    const voting = voteScene(scene);
    if (voting) {
      const voted = this.db.prepare('SELECT voter_id FROM votes WHERE award = ?').all(voting) as { voter_id: number }[];
      awards.vote = { award: voting, votedIds: voted.map((row) => row.voter_id), total: this.participantCount() };
    }
    const result = resultScene(scene);
    if (result) awards.result = { award: result, sequence: sequences[result] ?? [] };
    if (scene === 'end') awards.winners = this.winners();
    return awards;
  }

  adminState(): AdminState {
    const rows = this.db.prepare('SELECT * FROM users ORDER BY created_at, id').all() as unknown as UserRow[];
    const uploaders = new Set(
      (this.db.prepare('SELECT DISTINCT uploader_id AS id FROM photos').all() as { id: number }[]).map((row) => row.id),
    );
    const participants = new Set(
      (this.db.prepare('SELECT angel_id AS id FROM assignments').all() as { id: number }[]).map((row) => row.id),
    );
    const users: AdminUser[] = rows.map((row) => ({
      ...this.person(row),
      admin: this.options.isAdmin(row),
      excluded: row.excluded === 1,
      participant: participants.has(row.id),
      uploaded: uploaders.has(row.id),
    }));
    const votes = (award: AwardKey) => ({
      voted: (this.db.prepare('SELECT COUNT(*) AS n FROM votes WHERE award = ?').get(award) as { n: number }).n,
      total: participants.size,
    });
    const personId = this.currentPersonId();
    return {
      v: this.options.version(),
      phase: this.state.phase,
      feishu: this.options.login.feishu,
      users,
      photos: (this.db.prepare('SELECT COUNT(*) AS n FROM photos').get() as { n: number }).n,
      canUnmatch: this.canUnmatch(),
      ceremony: {
        index: this.state.ceremony.index,
        total: this.state.ceremony.order.length,
        step: this.state.ceremony.step,
        person: personId === null ? null : this.personById(personId),
      },
      awards: {
        scene: this.state.awards.scene,
        votes: { useless: votes('useless'), surprise: votes('surprise') },
      },
    };
  }
}
