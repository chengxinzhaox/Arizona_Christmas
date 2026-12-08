// Contract shared by the server and the browser: types plus a few plain constants.

/** lobby 集结 → mission 守护与合影 → ceremony 会议模式揭晓 → awards 颁奖 */
export type Phase = 'lobby' | 'mission' | 'ceremony' | 'awards';

/** One person's turn on stage: called up, angel revealed by the wreath, then the photos. */
export type CeremonyStep = 'call' | 'reveal' | 'photos';

export type AwardKey = 'useless' | 'surprise';

export type AwardsScene =
  | 'paparazzi'
  | 'vote-useless'
  | 'vote-surprise'
  | 'result-useless'
  | 'result-surprise'
  | 'end';

export const AWARDS_SCENES: readonly AwardsScene[] = [
  'paparazzi',
  'vote-useless',
  'vote-surprise',
  'result-useless',
  'result-surprise',
  'end',
];

export interface Person {
  id: number;
  name: string;
  avatar: string | null;
}

export interface PhotoInfo {
  id: string;
  width: number;
  height: number;
  createdAt: number;
}

export interface Me extends Person {
  admin: boolean;
  /** Has a guardian angel and a ward, i.e. was part of the matching. */
  participant: boolean;
  excluded: boolean;
}

export interface Winners {
  paparazzi: { people: Person[]; count: number } | null;
  useless: Person[];
  surprise: Person[];
}

/** What a signed-in member's own device is allowed to know. */
export interface ClientState {
  v: number;
  now: number;
  login: { feishu: boolean; dev: boolean };
  me: Me | null;
  phase: Phase;
  /** Lobby: everyone who has arrived. Afterwards: the matched participants. */
  people: Person[];
  mission?: {
    envelopeId: string;
    envelopeOpened: boolean;
    ward: Person;
    photos: PhotoInfo[];
    max: number;
    /** Uploading and deleting are only possible during the mission phase. */
    open: boolean;
  };
  /** Present once this member's angel has been revealed on stage. */
  reveal?: { angel: Person; photos: PhotoInfo[] };
  awards?: {
    scene: AwardsScene;
    vote?: { award: AwardKey; candidates: Person[]; myVote: number | null };
    winners?: Winners;
  };
}

/** The solo pages come first; the next page holds the complete wall. */
export function soloPhotoCount(total: number): number {
  return Math.min(total, 3);
}

export interface StageCeremony {
  /** -1 opening, 0..total-1 a person's turn, total = finale. */
  index: number;
  total: number;
  step: CeremonyStep;
  stepAt: number;
  seed: number;
  person: Person | null;
  guessId: number | null;
  guessLocked: boolean;
  /** Only sent once the reveal has been triggered. */
  angelId: number | null;
  photos: PhotoInfo[];
  /** Zero-based photo page. soloPhotoCount(photos.length) is the wall. */
  photoIndex: number;
  /** People whose turn is over. */
  doneIds: number[];
  /** Angels that have already been revealed. */
  haloIds: number[];
  /** Finale only: everyone in guardianship order, each guarding the next. */
  chain: number[] | null;
  correctGuesses: number;
}

export interface StageAwards {
  scene: AwardsScene;
  sceneAt: number;
  seed: number;
  paparazzi?: { ranking: { person: Person; count: number }[]; total: number };
  vote?: { award: AwardKey; votedIds: number[]; total: number };
  /** Votes in the order they are replayed on screen; each entry is a candidate id. */
  result?: { award: AwardKey; sequence: number[] };
  winners?: Winners;
}

/** Everything the big screen needs for the current scene, and nothing ahead of it. */
export interface StageState {
  v: number;
  now: number;
  demo: boolean;
  phase: Phase;
  joinUrl: string;
  /** Lobby: arrivals in order. Afterwards: participants in their fixed wreath order. */
  people: Person[];
  mission?: { photos: number; uploaders: number; total: number };
  ceremony?: StageCeremony;
  awards?: StageAwards;
}

export interface AdminUser extends Person {
  admin: boolean;
  excluded: boolean;
  participant: boolean;
  /** Whether any photo has been uploaded; the count itself stays secret until the awards. */
  uploaded: boolean;
}

/** The control room deliberately never contains pairs, photos or tallies. */
export interface AdminState {
  v: number;
  phase: Phase;
  feishu: boolean;
  users: AdminUser[];
  photos: number;
  canUnmatch: boolean;
  ceremony: { index: number; total: number; step: CeremonyStep; person: Person | null };
  awards: {
    scene: AwardsScene;
    votes: Record<AwardKey, { voted: number; total: number }>;
  };
}

export interface ApiError {
  error: { code: string; message: string };
}

export const PREVIEW_SCENES = [
  'welcome', 'lobby', 'excluded', 'outsider', 'mission', 'waiting', 'revealed', ...AWARDS_SCENES,
] as const;
export type PreviewScene = (typeof PREVIEW_SCENES)[number];

export interface MemberPreview {
  v: number;
  scene: PreviewScene;
  member: ClientState;
}
