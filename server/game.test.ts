import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, ConfigError } from './config.ts';
import { openDatabase } from './db.ts';
import { Game, GameError, type UserRow } from './game.ts';
import { inspectImage } from './image.ts';
import { guardianRing, leaders, seededRandomInt, suspenseOrder, tally } from './random.ts';
import { MemoryPhotoStore } from './storage.ts';

const ADMIN = 'admin-open-id';

function setup(names: string[], seed = 7, maxPhotosPerUser = 3) {
  const db = openDatabase(':memory:');
  let clock = 1_700_000_000_000;
  let version = 0;
  const insert = db.prepare('INSERT INTO users(open_id, name, created_at, last_seen_at) VALUES(?, ?, ?, ?)');
  names.forEach((name, index) => insert.run(index === 0 ? ADMIN : `open-${index}`, name, clock + index, clock));
  const game = new Game({
    db,
    photos: new MemoryPhotoStore(),
    maxPhotosPerUser,
    joinUrl: 'https://example.test',
    login: { feishu: true, dev: false },
    isAdmin: (user) => user.open_id === ADMIN,
    onChange: () => {
      version += 1;
    },
    version: () => version,
    random: seededRandomInt(seed),
    now: () => (clock += 1000),
  });
  const users = () => db.prepare('SELECT * FROM users ORDER BY id').all() as unknown as UserRow[];
  const wardOf = (id: number) =>
    (db.prepare('SELECT ward_id FROM assignments WHERE angel_id = ?').get(id) as { ward_id: number }).ward_id;
  const angelOf = (id: number) =>
    (db.prepare('SELECT angel_id FROM assignments WHERE ward_id = ?').get(id) as { angel_id: number }).angel_id;
  return { db, game, users, wardOf, angelOf, versionNow: () => version };
}

const PEOPLE = ['程鑫', '知夏', '予安', '星野', '慕白', '清嘉'];

function photo(tag: string) {
  const bytes = new TextEncoder().encode(tag);
  return { full: bytes, thumb: bytes, width: 800, height: 600, mime: 'image/jpeg', thumbMime: 'image/jpeg' };
}

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof GameError) return error.code;
    throw error;
  }
  return 'OK';
}

// Drive an ordinary turn with a pick unless the test selected someone.
function advance(game: Game) {
  const stage = game.stageState();
  const turn = stage.ceremony;
  if (turn?.person && turn.step === 'call' && turn.guessId === null) {
    const candidate = stage.people.find((person) => person.id !== turn.person!.id)!;
    game.setGuess(turn.person.id, candidate.id);
  }
  game.next();
}

test('guardian ring is one closed loop without self or mutual pairs', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const ids = Array.from({ length: 3 + (seed % 12) }, (_, index) => index + 10);
    const pairs = guardianRing(ids, seededRandomInt(seed));
    assert.equal(pairs.size, ids.length);
    assert.deepEqual([...pairs.values()].sort(), [...ids].sort(), 'everyone is guarded exactly once');
    for (const [angel, ward] of pairs) {
      assert.notEqual(angel, ward);
      assert.notEqual(pairs.get(ward), angel, 'no two people guard each other');
    }
    let steps = 0;
    for (let at = pairs.get(ids[0]!)!; at !== ids[0]; at = pairs.get(at)!) steps += 1;
    assert.equal(steps + 1, ids.length, 'a single loop passes through everyone');
  }
});

test('guardian ring differs between draws', () => {
  const ids = [1, 2, 3, 4, 5, 6, 7, 8];
  const draws = new Set(
    Array.from({ length: 40 }, (_, seed) => JSON.stringify([...guardianRing(ids, seededRandomInt(seed + 1))].sort())),
  );
  assert.ok(draws.size > 30);
});

test('suspense order replays every ballot and keeps the winner from leading early', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = seededRandomInt(seed);
    const ballots = Array.from({ length: 5 + random(20) }, () => 1 + random(1 + random(6)));
    const sequence = suspenseOrder(ballots, seededRandomInt(seed * 31));
    assert.deepEqual([...sequence].sort(), [...ballots].sort());

    const final = tally(ballots);
    const winners = new Set(leaders(final));
    const othersTotal = ballots.filter((candidate) => !winners.has(candidate)).length;
    const shown = new Map<number, number>();
    let othersShown = 0;
    for (const candidate of sequence) {
      shown.set(candidate, (shown.get(candidate) ?? 0) + 1);
      if (!winners.has(candidate)) othersShown += 1;
      if (othersShown < othersTotal) {
        const bestOther = Math.max(0, ...[...shown].filter(([id]) => !winners.has(id)).map(([, n]) => n));
        for (const winner of winners) {
          assert.ok((shown.get(winner) ?? 0) <= bestOther, 'a winner is ahead before the others are done');
        }
      }
    }
  }
  assert.deepEqual(suspenseOrder([]), []);
  assert.deepEqual(suspenseOrder([4, 4, 4]), [4, 4, 4]);
});

test('matching needs three people and leaves out excluded members', () => {
  const { game, users, db } = setup(['甲', '乙', '丙', '丁']);
  game.setExcluded(users()[3]!.id, true);
  game.setExcluded(users()[2]!.id, true);
  assert.equal(code(() => game.match()), 'TOO_FEW_PEOPLE');
  game.setExcluded(users()[2]!.id, false);
  game.match();
  assert.equal(game.phase, 'mission');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM assignments').get() as { n: number }).n, 3);
  const outsider = game.clientState(users()[3]!);
  assert.equal(outsider.me?.participant, false);
  assert.equal(outsider.mission, undefined);
  assert.equal(code(() => game.match()), 'ALREADY_MATCHED');
  assert.equal(code(() => game.setExcluded(users()[1]!.id, true)), 'ALREADY_MATCHED');
});

test('a member only ever learns who they guard', () => {
  const { game, users, wardOf, angelOf } = setup(PEOPLE);
  assert.equal(game.clientState(null).me, null);
  assert.deepEqual(game.clientState(null).people, []);
  assert.equal(game.clientState(users()[1]!).people.length, PEOPLE.length);

  game.match();
  for (const user of users()) {
    const state = game.clientState(user);
    assert.equal(state.mission?.ward.id, wardOf(user.id));
    assert.equal(state.reveal, undefined);
    // Nothing in the payload may name this member's own angel.
    const angel = users().find((row) => row.id === angelOf(user.id))!;
    const others = JSON.stringify({ ...state, people: undefined, mission: undefined });
    assert.ok(!others.includes(angel.name) || angel.id === user.id || angel.id === state.mission?.ward.id);
  }
});

test('opening an envelope is specific to its member and match, and succeeds only once', () => {
  const { game, users, versionNow } = setup(PEOPLE);
  const [member, other] = users() as [UserRow, UserRow];
  game.match();
  const envelope = game.clientState(member).mission!;
  assert.equal(envelope.envelopeOpened, false);
  assert.equal(code(() => game.openEnvelope(other, envelope.envelopeId)), 'ENVELOPE_CHANGED');
  assert.equal(game.openEnvelope(member, envelope.envelopeId), true);
  const version = versionNow();
  assert.equal(game.openEnvelope(member, envelope.envelopeId), false);
  assert.equal(versionNow(), version);
  assert.equal(game.clientState(member).mission!.envelopeOpened, true);
  assert.equal(game.clientState(other).mission!.envelopeOpened, false);

  game.unmatch();
  game.match();
  assert.equal(code(() => game.openEnvelope(member, envelope.envelopeId)), 'ENVELOPE_CHANGED');
  assert.equal(game.clientState(member).mission!.envelopeOpened, false);
});

test('control room looks the same whatever the pairing and the ballots are', () => {
  // If the view does not change when the secrets change, it cannot leak them.
  const views = new Set<string>();
  const pairings = new Set<string>();
  for (let seed = 1; seed <= 12; seed += 1) {
    const { game, users, wardOf } = setup(PEOPLE, seed);
    game.match();
    pairings.add(users().map((user) => wardOf(user.id)).join(','));
    for (const user of users()) game.addPhoto(user, photo(`p-${user.id}`));
    // Extra photos from a seed-dependent member: counts must not show either.
    for (let n = 0; n < seed % 3; n += 1) game.addPhoto(users()[seed % PEOPLE.length]!, photo(`extra-${n}`));
    game.gotoAwards('vote-useless');
    const all = users();
    all.forEach((voter, index) => {
      const candidate = all[(index + 1 + (seed % (PEOPLE.length - 1))) % PEOPLE.length]!;
      game.vote(voter, 'useless', candidate.id === voter.id ? all[(index + 1) % PEOPLE.length]!.id : candidate.id);
    });
    const { v: _version, photos: _photos, ...view } = game.adminState();
    views.add(JSON.stringify(view));
  }
  assert.ok(pairings.size > 8, 'the seeds really produce different pairings');
  assert.equal(views.size, 1);
});

test('stage gives away no pairs before the reveal', () => {
  const { game, users, wardOf } = setup(PEOPLE);
  game.match();
  game.setPhase('ceremony');
  advance(game);
  const stage = game.stageState().ceremony!;
  assert.equal(stage.step, 'call');
  assert.equal(stage.angelId, null);
  assert.deepEqual(stage.photos, []);
  assert.deepEqual(stage.haloIds, []);
  assert.equal(stage.chain, null);
  advance(game);
  const revealed = game.stageState().ceremony!;
  assert.equal(revealed.step, 'reveal');
  assert.equal(wardOf(revealed.angelId!), revealed.person!.id);
  assert.ok(users().some((user) => user.id === revealed.angelId));
});

test('photos stay private until the person is revealed on stage', () => {
  const { game, users, wardOf, angelOf } = setup(PEOPLE);
  const admin = users()[0]!;
  assert.equal(code(() => game.addPhoto(users()[1]!, photo('early'))), 'UPLOAD_CLOSED');
  game.match();

  const ids = new Map<number, string>();
  for (const user of users()) ids.set(user.id, game.addPhoto(user, photo(`by-${user.id}`)).id);
  const uploader = users()[1]!;
  const photoId = ids.get(uploader.id)!;
  const ward = users().find((user) => user.id === wardOf(uploader.id))!;
  const bystander = users().find((user) => ![uploader.id, ward.id, admin.id].includes(user.id))!;

  assert.equal(code(() => game.addPhoto(uploader, photo(`by-${uploader.id}`))), 'PHOTO_DUPLICATE');
  game.addPhoto(uploader, photo('second'));
  game.addPhoto(uploader, photo('third'));
  assert.equal(code(() => game.addPhoto(uploader, photo('fourth'))), 'PHOTO_LIMIT');
  assert.equal(game.clientState(uploader).mission?.photos.length, 3);

  assert.ok(game.readPhoto(uploader, photoId, 'full'), 'uploader sees their own photo');
  assert.equal(game.readPhoto(bystander, photoId, 'full'), null);
  assert.equal(game.readPhoto(ward, photoId, 'thumb'), null, 'the person in the photo cannot see it yet');
  if (admin.id !== uploader.id) assert.equal(game.readPhoto(admin, photoId, 'full'), null, 'not even the admin');
  assert.equal(game.readPhoto(uploader, 'no-such-photo', 'full'), null);

  game.setPhase('ceremony');
  assert.equal(code(() => game.addPhoto(uploader, photo('late'))), 'UPLOAD_CLOSED');
  assert.equal(code(() => game.deletePhoto(uploader, photoId)), 'UPLOAD_CLOSED');

  // Walk the show until it is the ward's turn.
  advance(game);
  while (game.stageState().ceremony!.person!.id !== ward.id) advance(game);
  assert.equal(game.stageState().ceremony!.step, 'call');
  if (admin.id !== uploader.id) assert.equal(game.readPhoto(admin, photoId, 'full'), null, 'still hidden while guessing');
  assert.equal(game.clientState(ward).reveal, undefined);

  advance(game);
  assert.equal(game.stageState().ceremony!.step, 'reveal');
  assert.ok(game.readPhoto(admin, photoId, 'full'), 'the big screen may load it once the wreath spins');
  assert.equal(game.readPhoto(ward, photoId, 'full'), null, 'their phone must not spoil the wreath');
  assert.equal(game.clientState(ward).reveal, undefined);
  assert.equal(game.stageState().ceremony!.photos.length, 3);

  advance(game);
  assert.equal(game.stageState().ceremony!.step, 'photos');
  assert.ok(game.readPhoto(ward, photoId, 'full'));
  assert.equal(game.clientState(ward).reveal?.angel.id, angelOf(ward.id));
  assert.equal(game.clientState(ward).reveal?.photos.length, 3);
  assert.equal(game.readPhoto(bystander, photoId, 'full'), null, 'other members never get the files');
});

test('deleting a photo is limited to its uploader during the mission', () => {
  const { game, users } = setup(PEOPLE);
  game.match();
  const [, first, second] = users();
  const id = game.addPhoto(first!, photo('one')).id;
  assert.equal(code(() => game.deletePhoto(second!, id)), 'PHOTO_NOT_FOUND');
  game.deletePhoto(first!, id);
  assert.equal(game.readPhoto(first!, id, 'full'), null);
  assert.equal(game.clientState(first!).mission?.photos.length, 0);
});

test('unmatching is only possible before any photo exists', () => {
  const { game, users, db } = setup(PEOPLE);
  game.match();
  assert.equal(game.adminState().canUnmatch, true);
  game.unmatch();
  assert.equal(game.phase, 'lobby');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM assignments').get() as { n: number }).n, 0);
  game.match();
  game.addPhoto(users()[2]!, photo('kept'));
  assert.equal(game.adminState().canUnmatch, false);
  assert.equal(code(() => game.unmatch()), 'CANNOT_UNMATCH');
});

test('the show runs forwards to the end and back again', () => {
  const { game, users, wardOf } = setup(PEOPLE);
  game.match();
  // Only one angel has photos, so every other turn skips the photo step.
  const withPhotos = users()[3]!;
  game.addPhoto(withPhotos, photo('only'));
  game.setPhase('ceremony');

  const seen: string[] = [];
  const snapshot = () => {
    const stage = game.stageState();
    const photoPage = stage.ceremony?.step === 'photos' ? ':' + stage.ceremony.photoIndex : '';
    return stage.phase === 'ceremony'
      ? `c:${stage.ceremony!.index}:${stage.ceremony!.index >= 0 && stage.ceremony!.index < PEOPLE.length ? stage.ceremony!.step : '-'}${photoPage}`
      : `a:${stage.awards!.scene}`;
  };
  seen.push(snapshot());
  for (let i = 0; i < 60; i += 1) {
    advance(game);
    const now = snapshot();
    if (now === seen.at(-1)) break;
    seen.push(now);
  }
  assert.equal(seen[0], 'c:-1:-');
  assert.equal(seen.at(-1), 'a:end');
  assert.equal(seen.filter((entry) => entry.endsWith(':call')).length, PEOPLE.length);
  assert.equal(seen.filter((entry) => entry.endsWith(':reveal')).length, PEOPLE.length);
  assert.equal(seen.filter((entry) => entry.includes(':photos:')).length, 2);
  assert.ok(seen.includes(`c:${PEOPLE.length}:-`), 'finale');

  // Finale shows the whole ring, each guarding the next.
  game.gotoAwards('paparazzi');
  game.prev();
  const finale = game.stageState().ceremony!;
  assert.equal(finale.index, PEOPLE.length);
  assert.equal(finale.chain!.length, PEOPLE.length);
  finale.chain!.forEach((id, index) => assert.equal(wardOf(id), finale.chain![(index + 1) % PEOPLE.length]));
  assert.equal(finale.haloIds.length, PEOPLE.length);

  game.gotoAwards('end');
  const back: string[] = [snapshot()];
  for (let i = 0; i < 60; i += 1) {
    game.prev();
    const now = snapshot();
    if (now === back.at(-1)) break;
    back.push(now);
  }
  assert.deepEqual(back, [...seen].reverse());
});

test('up to three solo photos lead to one complete wall, with symmetric backward navigation', () => {
  for (const count of [0, 1, 2, 3, 4, 11]) {
    const { game, users, wardOf } = setup(PEOPLE, 7, 12);
    game.match();
    const angel = users()[2]!;
    const ward = wardOf(angel.id);
    for (let i = 0; i < count; i++) game.addPhoto(angel, photo(String(i)));
    game.setPhase('ceremony');
    while (game.stageState().ceremony!.person?.id !== ward) advance(game);
    advance(game);
    const turn = () => game.stageState().ceremony!;
    const wall = Math.min(count, 3);
    if (count > 0) {
      for (let page = 0; page <= wall; page++) {
        advance(game);
        assert.deepEqual([turn().step, turn().photoIndex, turn().photos.length], ['photos', page, count]);
      }
    }
    advance(game);
    assert.notEqual(turn().person?.id, ward);
    game.prev();
    assert.equal(turn().person!.id, ward);
    if (count > 0) {
      for (let page = wall; page >= 0; page--) {
        assert.deepEqual([turn().step, turn().photoIndex], ['photos', page]);
        game.prev();
      }
    }
    assert.equal(turn().step, 'reveal');
  }
});

test('state written by an earlier release still loads', () => {
  const { game, db, users, angelOf } = setup(PEOPLE);
  game.match();
  game.addPhoto(users()[1]!, photo('before-receipts'));
  game.setPhase('ceremony');
  advance(game);
  const stored = () => JSON.parse((db.prepare("SELECT value FROM kv WHERE key = 'event'").get() as { value: string }).value);
  const saved = stored();
  const onStage: number = saved.ceremony.order[0];
  // As an older release would have saved it: without the fields that came later ...
  delete saved.ceremony.photo;
  delete saved.awards;
  delete saved.envelopes;
  delete saved.ceremony.guesses;
  delete saved.ceremony.pendingGuess;
  db.prepare("UPDATE kv SET value = ? WHERE key = 'event'").run(JSON.stringify(saved));
  const reopened = new Game({
    db,
    photos: new MemoryPhotoStore(),
    maxPhotosPerUser: 3,
    joinUrl: 'https://example.test',
    login: { feishu: true, dev: false },
    isAdmin: () => true,
    onChange: () => {},
    version: () => 0,
  });
  assert.equal(reopened.clientState(users()[1]!).mission!.envelopeOpened, true);
  assert.equal(reopened.clientState(users()[2]!).mission!.envelopeOpened, false);
  const resumed = reopened.stageState().ceremony!;
  assert.equal(resumed.photoIndex, 0);
  assert.equal(resumed.person!.id, onStage, 'the show resumes where it was');
  assert.deepEqual([resumed.index, resumed.step, resumed.angelId], [0, 'call', null]);
  assert.equal(resumed.guessId, null);
  assert.equal(code(() => reopened.next()), 'GUESS_REQUIRED');
  reopened.setGuess(onStage, angelOf(onStage));
  reopened.next();
  const revealed = reopened.stageState().ceremony!;
  assert.equal(revealed.angelId, angelOf(onStage));
  assert.equal(revealed.guessId, revealed.angelId);
  assert.equal(stored().ceremony.guesses[onStage], revealed.angelId);
  reopened.gotoAwards('paparazzi');
  assert.equal(reopened.stageState().awards!.scene, 'paparazzi');
});

test('voting: one ballot each, never for yourself, tallies hidden until the count', () => {
  const { game, users } = setup(PEOPLE);
  const [a, b, c, d, e, f] = users() as [UserRow, UserRow, UserRow, UserRow, UserRow, UserRow];
  game.match();
  assert.equal(code(() => game.vote(a, 'useless', b.id)), 'VOTE_CLOSED');
  game.gotoAwards('vote-useless');
  assert.equal(code(() => game.vote(a, 'surprise', b.id)), 'VOTE_CLOSED');
  assert.equal(code(() => game.vote(a, 'useless', a.id)), 'SELF_VOTE');
  assert.equal(code(() => game.vote(a, 'useless', 9999)), 'INVALID_CANDIDATE');

  game.vote(a, 'useless', b.id);
  assert.equal(code(() => game.vote(a, 'useless', c.id)), 'ALREADY_VOTED');
  game.vote(b, 'useless', c.id);
  game.vote(c, 'useless', b.id);
  game.vote(d, 'useless', b.id);
  game.vote(e, 'useless', c.id);

  const voting = game.stageState().awards!;
  assert.deepEqual([...voting.vote!.votedIds].sort(), [a.id, b.id, c.id, d.id, e.id].sort());
  assert.equal(voting.result, undefined);
  assert.equal(voting.winners, undefined);
  const mine = game.clientState(a).awards!;
  assert.equal(mine.vote?.myVote, b.id);
  assert.ok(!mine.vote!.candidates.some((person) => person.id === a.id));
  assert.equal(mine.winners, undefined);
  assert.ok(!/"voted":\s*\[|candidate_id|sequence/.test(JSON.stringify(game.adminState())));
  assert.deepEqual(game.adminState().awards.votes.useless, { voted: 5, total: 6 });

  advance(game);
  assert.equal(game.stageState().awards!.scene, 'vote-surprise');
  assert.equal(code(() => game.vote(f, 'useless', b.id)), 'VOTE_CLOSED');
  game.vote(f, 'surprise', a.id);

  advance(game);
  const result = game.stageState().awards!;
  assert.equal(result.scene, 'result-useless');
  assert.deepEqual([...result.result!.sequence].sort(), [b.id, b.id, b.id, c.id, c.id].sort());
  assert.equal(result.result!.sequence.at(-1), b.id, 'the deciding ballot comes last');
  // Leaving and returning replays the very same count.
  advance(game);
  game.prev();
  assert.deepEqual(game.stageState().awards!.result!.sequence, result.result!.sequence);
  assert.equal(game.clientState(a).awards?.winners, undefined);

  game.gotoAwards('end');
  const winners = game.clientState(d).awards!.winners!;
  assert.deepEqual(winners.useless.map((person) => person.id), [b.id]);
  assert.deepEqual(winners.surprise.map((person) => person.id), [a.id]);
  assert.equal(winners.paparazzi, null);

  game.resetVotes('useless');
  assert.deepEqual(game.adminState().awards.votes.useless, { voted: 0, total: 6 });
  assert.deepEqual(game.clientState(d).awards!.winners!.useless, []);
});

test('paparazzi ranking counts photos and shares places on a tie', () => {
  const { game, users } = setup(PEOPLE);
  game.match();
  const [a, b, c, d] = users() as [UserRow, UserRow, UserRow, UserRow];
  for (const tag of ['1', '2', '3']) game.addPhoto(a, photo(`a${tag}`));
  for (const tag of ['1', '2', '3']) game.addPhoto(b, photo(`b${tag}`));
  for (const tag of ['1', '2']) game.addPhoto(c, photo(`c${tag}`));
  game.addPhoto(d, photo('d1'));
  game.gotoAwards('paparazzi');
  const ranking = game.stageState().awards!.paparazzi!;
  assert.deepEqual(
    ranking.ranking.map((entry) => entry.count),
    [3, 3, 2, 1],
  );
  assert.equal(ranking.total, 9);
  game.gotoAwards('end');
  const winners = game.stageState().awards!.winners!;
  assert.deepEqual(winners.paparazzi!.people.map((person) => person.id).sort(), [a.id, b.id].sort());
  assert.equal(winners.paparazzi!.count, 3);
});

test('photo prize excludes the correctly identified angel, keeps ties and skips an empty field', () => {
  const { game, users, angelOf } = setup(PEOPLE);
  game.match();
  const members = users();
  const [most, second, third] = members as [UserRow, UserRow, UserRow];
  for (const [uploader, count] of [[most, 3], [second, 2], [third, 2]] as const) {
    for (let i = 0; i < count; ++i) game.addPhoto(uploader, photo(String(i)));
  }
  game.setPhase('ceremony');
  game.next();
  while (game.stageState().ceremony!.person) {
    const turn = game.stageState().ceremony!;
    if (turn.step === 'call') {
      const ward = turn.person!.id;
      const angel = angelOf(ward);
      const wrong = members.find((p) => p.id !== angel && p.id !== ward)!;
      assert.equal(code(() => game.next()), 'GUESS_REQUIRED');
      assert.equal(code(() => game.setGuess(ward, ward)), 'INVALID_GUESS');
      game.setGuess(ward, angel);
      if (angel !== most.id) game.setGuess(ward, wrong.id);
      game.next();
      game.prev();
      assert.equal(code(() => game.setGuess(ward, wrong.id)), 'GUESS_LOCKED');
    }
    game.next();
  }
  game.gotoAwards('paparazzi');
  const ranking = game.stageState().awards!.paparazzi!;
  assert.deepEqual(ranking.ranking.map((p) => p.person.id).sort(), [second.id, third.id].sort());
  assert.equal(ranking.total, 4);
  game.gotoAwards('end');
  const award = game.clientState(most).awards!.winners!.paparazzi!;
  assert.deepEqual(award.people.map((p) => p.id).sort(), [second.id, third.id].sort());
  assert.equal(award.count, 2);
  game.restartCeremony();
  game.next();
  while (game.stageState().ceremony!.person) {
    const turn = game.stageState().ceremony!;
    if (turn.step === 'call') game.setGuess(turn.person!.id, angelOf(turn.person!.id));
    game.next();
  }
  game.gotoAwards('end');
  assert.equal(game.stageState().awards!.winners!.paparazzi, null);
});

test('state survives a restart', () => {
  const { game, db, users } = setup(PEOPLE);
  game.match();
  const member = users()[0]!;
  game.openEnvelope(member, game.clientState(member).mission!.envelopeId);
  game.setPhase('ceremony');
  advance(game);
  advance(game);
  const before = game.stageState().ceremony!;
  const reopened = new Game({
    db,
    photos: new MemoryPhotoStore(),
    maxPhotosPerUser: 3,
    joinUrl: 'https://example.test',
    login: { feishu: true, dev: false },
    isAdmin: () => true,
    onChange: () => {},
    version: () => 0,
  });
  const after = reopened.stageState().ceremony!;
  assert.equal(reopened.clientState(member).mission!.envelopeOpened, true);
  assert.equal(after.index, before.index);
  assert.equal(after.step, 'reveal');
  assert.equal(after.angelId, before.angelId);
  assert.equal(reopened.clientState(users()[0]!).phase, 'ceremony');
});

test('every change notifies listeners', () => {
  const { game, users, versionNow } = setup(PEOPLE);
  let last = versionNow();
  const changed = () => {
    const now = versionNow();
    const moved = now > last;
    last = now;
    return moved;
  };
  game.setExcluded(users()[5]!.id, true);
  assert.ok(changed());
  game.match();
  assert.ok(changed());
  game.addPhoto(users()[1]!, photo('x'));
  assert.ok(changed());
  game.setPhase('ceremony');
  assert.ok(changed());
  advance(game);
  assert.ok(changed());
});

test('image inspection trusts bytes, not declared types', () => {
  const jpeg = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0),
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ]);
  assert.deepEqual(inspectImage(jpeg), { mime: 'image/jpeg', width: 800, height: 600 });
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x04, 0x00, 0, 0, 0x03, 0x00, 8, 2, 0, 0, 0,
  ]);
  assert.deepEqual(inspectImage(png), { mime: 'image/png', width: 1024, height: 768 });
  assert.equal(inspectImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')), null);
  assert.equal(inspectImage(new Uint8Array([0xff, 0xd8, 0xff])), null);
  assert.equal(inspectImage(new Uint8Array(0)), null);
});

test('configuration refuses unsafe combinations', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', DEV_LOGIN: '1' }), ConfigError);
  assert.throws(() => loadConfig({ FEISHU_APP_ID: 'cli_x' }), ConfigError);
  assert.throws(() => loadConfig({ PUBLIC_BASE_URL: 'https://a.test/path' }), ConfigError);
  assert.throws(() => loadConfig({ TLS_CERT_FILE: '/x.crt' }), ConfigError);
  assert.throws(() => loadConfig({ FEISHU_APP_ID: 'a', FEISHU_APP_SECRET: 'b', FEISHU_DEPLOYMENT: 'other' }), ConfigError);
  const config = loadConfig({
    NODE_ENV: 'production',
    PUBLIC_BASE_URL: 'https://xmas.example.test:1225/',
    FEISHU_APP_ID: 'a',
    FEISHU_APP_SECRET: 'b',
    FEISHU_DEPLOYMENT: 'bytedance',
    ADMIN_IDS: ' one, two ,,',
  });
  assert.equal(config.publicBaseUrl, 'https://xmas.example.test:1225');
  assert.equal(config.secureCookies, true);
  assert.equal(config.devLogin, false);
  assert.deepEqual([...config.adminIds], ['one', 'two']);
  assert.equal(config.feishu?.deployment, 'bytedance');
});
