import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { AwardKey, Person, StageAwards, StageState, Winners } from '../../../shared/types.ts';
import { AWARDS, PAPARAZZI } from '../lib/awards.ts';
import { Bauble } from '../ui/Bauble.tsx';
import { Star, WreathArt } from '../ui/ornaments.tsx';
import { JoinTag } from './JoinTag.tsx';
import type { StageApi } from './Stage.tsx';

export function AwardsStage({ stage, api }: { stage: StageState; api: StageApi }) {
  const awards = stage.awards!;
  if (awards.paparazzi) return <Paparazzi data={awards.paparazzi} sceneAt={awards.sceneAt} api={api} />;
  if (awards.vote) return <VoteScene vote={awards.vote} people={stage.people} joinUrl={stage.joinUrl} />;
  if (awards.result) {
    return <Race key={awards.sceneAt} result={awards.result} people={stage.people} sceneAt={awards.sceneAt} api={api} />;
  }
  if (awards.winners) return <Ending winners={awards.winners} />;
  return null;
}

/** Milliseconds since the scene started, re-rendering at most once per frame while `active`. */
function useElapsed(sceneAt: number, api: StageApi, active: boolean): number {
  const [elapsed, setElapsed] = useState(() => api.clock() - sceneAt);
  useEffect(() => {
    if (!active) return;
    let frame = requestAnimationFrame(function tick() {
      setElapsed(api.clock() - sceneAt);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [sceneAt, api, active]);
  return elapsed;
}

// ---- most photos -------------------------------------------------------------------------

const RISE_LEAD = 1700;
const CROWN_HOLD = 700;

function Paparazzi({ data, sceneAt, api }: { data: NonNullable<StageAwards['paparazzi']>; sceneAt: number; api: StageApi }) {
  const top = data.ranking[0]?.count ?? 0;
  const rise = Math.max(2800, Math.min(7000, top * 420));
  const finished = RISE_LEAD + rise + CROWN_HOLD;
  const [done, setDone] = useState(() => api.clock() - sceneAt >= finished);
  const elapsed = useElapsed(sceneAt, api, !done);

  useEffect(() => {
    if (elapsed >= finished) setDone(true);
  }, [elapsed, finished]);

  // Winner in the middle, the others alternating outwards.
  const columns = useMemo(() => {
    const order: typeof data.ranking = [];
    data.ranking.forEach((entry, position) => (position % 2 === 0 ? order.push(entry) : order.unshift(entry)));
    // Even positions were pushed right, odd ones left; rotate so the leader sits centred.
    return order;
  }, [data.ranking]);

  if (top === 0) {
    return (
      <div className="award">
        <header className="award-head">
          <span className="caps">{PAPARAZZI.latin}</span>
          <h1>{PAPARAZZI.title}</h1>
        </header>
        <p className="award-empty">本轮无人获奖</p>
      </div>
    );
  }

  // Everyone's count climbs at the same pace, so the leader is simply the last one still rising.
  const progress = done ? 1 : Math.max(0, Math.min(1, (elapsed - RISE_LEAD) / rise));
  const level = top * progress;

  return (
    <div className="award" data-done={done || undefined}>
      <header className="award-head">
        <span className="caps">{PAPARAZZI.latin}</span>
        <h1>{PAPARAZZI.title}</h1>
      </header>
      {columns.length > 6 ? (
        <div className="podium-tie">
          <p className="label">{top} 张 · 并列第一</p>
          <div>{columns.map(({ person }) => <span key={person.id}>{person.name}</span>)}</div>
        </div>
      ) : <div className="podium">
        {columns.map(({ person, count }) => {
          const shown = Math.min(count, level);
          const winner = done && count === top;
          return (
            <div key={person.id} className="podium-column" data-winner={winner || undefined} data-rest={(done && !winner) || undefined}>
              <Star className="podium-crown" size="calc(var(--u) * 3)" />
              <span className="numeral podium-count">{Math.floor(shown)}</span>
              <span className="podium-figure">
                <Bauble person={person} size="calc(var(--u) * 11)" cap={false} />
              </span>
              <span className="podium-name">{person.name}</span>
              <span className="podium-stem" style={{ height: `calc(var(--u) * ${(4 + (shown / top) * 30).toFixed(2)})` }} />
            </div>
          );
        })}
      </div>}
      <p className="award-foot">未被猜中的天使 · 共 {data.total} 张合影</p>
    </div>
  );
}

// ---- voting open -------------------------------------------------------------------------

/** The band of the screen the voters may fill, in stage units. */
const VOTERS_WIDTH = 104;
const VOTERS_HEIGHT = 47;

/** The largest ornament size at which everyone still fits in the band, however many they are. */
function fitVoters(count: number) {
  let fit = { size: 3.2, cell: 6.2, gapX: 1.2, gapY: 1.4 };
  for (let size = 7.4; size >= 3.2; size -= 0.2) {
    // A cell is at least wide enough for a three-character name.
    fit = { size, cell: Math.max(size + 2, 6.2), gapX: Math.max(1.2, size * 0.42), gapY: Math.max(1.4, size * 0.44) };
    const columns = Math.max(1, Math.floor((VOTERS_WIDTH + fit.gapX) / (fit.cell + fit.gapX)));
    const rows = Math.ceil(count / columns);
    // Ornament, a small gap, one line of name.
    if (rows * (size + 3.2) + (rows - 1) * fit.gapY <= VOTERS_HEIGHT) break;
  }
  return fit;
}

function VoteScene({ vote, people, joinUrl }: { vote: NonNullable<StageAwards['vote']>; people: Person[]; joinUrl: string }) {
  const award = AWARDS[vote.award];
  const voted = useMemo(() => new Set(vote.votedIds), [vote.votedIds]);
  const complete = vote.total > 0 && voted.size >= vote.total;
  const fit = useMemo(() => fitVoters(people.length), [people.length]);
  return (
    <div className="award votescene" data-complete={complete || undefined}>
      <header className="award-head">
        <span className="label">投票 · {award.round}</span>
        <h1>{award.title}</h1>
      </header>
      <div className="voters" style={{ '--cell': fit.cell, '--gap-x': fit.gapX, '--gap-y': fit.gapY } as CSSProperties}>
        {people.map((person) => (
          <span key={person.id} className="voter" data-voted={voted.has(person.id) || undefined}>
            <Bauble person={person} size={`calc(var(--u) * ${fit.size.toFixed(2)})`} cap={false} />
            <i>{person.name}</i>
          </span>
        ))}
      </div>
      <p className="vote-tally numeral">
        <b key={voted.size}>{voted.size}</b>
        <i>/</i>
        {vote.total}
      </p>
      <JoinTag url={joinUrl} caption="打开网站投票" className="votescene-tag" />
    </div>
  );
}

// ---- the count ---------------------------------------------------------------------------

const COUNT_LEAD = 2200;
const WINNER_HOLD = 2000;
/** Rows on screen at once. With a large field only the front of it is shown; the rest wait just below. */
const MAX_LANES = 10;

/**
 * Paces the count by what is at stake rather than by position: brisk while it is anyone's
 * race, slower as the deciding ballot nears, one long breath before it, and then the rest
 * rushes in once the result can no longer change hands.
 */
function ballotTimes(sequence: number[]): { times: number[]; decisive: number } {
  const counts = new Map<number, number>();
  const leadersAfter = sequence.map((id) => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
    const top = Math.max(...counts.values());
    return [...counts]
      .filter(([, votes]) => votes === top)
      .map(([candidate]) => candidate)
      .sort((a, b) => a - b)
      .join(',');
  });
  // The deciding ballot is the first one after which the lead never changes again.
  let decisive = sequence.length - 1;
  while (decisive > 0 && leadersAfter[decisive - 1] === leadersAfter.at(-1)) decisive -= 1;

  const times: number[] = [];
  let at = COUNT_LEAD;
  sequence.forEach((_, position) => {
    if (position > 0) {
      const away = decisive - position;
      at += away < 0 ? 340 : away === 0 ? 2700 : away === 1 ? 1750 : away === 2 ? 1250 : away <= 4 ? 900 : 620;
    }
    times.push(at);
  });
  return { times, decisive };
}

interface Row {
  person: Person;
  votes: number;
  first: number;
}

function Race({
  result,
  people,
  sceneAt,
  api,
}: {
  result: { award: AwardKey; sequence: number[] };
  people: Person[];
  sceneAt: number;
  api: StageApi;
}) {
  const award = AWARDS[result.award];
  const { sequence } = result;
  const total = sequence.length;
  const { times, decisive } = useMemo(() => ballotTimes(sequence), [sequence]);
  const end = (times.at(-1) ?? COUNT_LEAD) + WINNER_HOLD;

  const [shown, setShown] = useState(0);
  const [crowned, setCrowned] = useState(false);

  useEffect(() => {
    const elapsed = api.clock() - sceneAt;
    const timers: number[] = [];
    setShown(times.filter((time) => time <= elapsed).length);
    setCrowned(elapsed >= end);
    times.forEach((time, position) => {
      if (time > elapsed) timers.push(window.setTimeout(() => setShown(position + 1), time - elapsed));
    });
    if (end > elapsed) timers.push(window.setTimeout(() => setCrowned(true), end - elapsed));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [api, sceneAt, times, end]);

  const byId = useMemo(() => new Map(people.map((person) => [person.id, person])), [people]);

  const finalTop = useMemo(() => {
    const counts = new Map<number, number>();
    for (const id of sequence) counts.set(id, (counts.get(id) ?? 0) + 1);
    return Math.max(1, ...counts.values());
  }, [sequence]);
  const lanes = useMemo(() => new Set(sequence).size, [sequence]);

  const rows = useMemo(() => {
    const map = new Map<number, Row>();
    sequence.slice(0, shown).forEach((id, position) => {
      const person = byId.get(id);
      if (!person) return;
      const row = map.get(id) ?? { person, votes: 0, first: position };
      row.votes += 1;
      map.set(id, row);
    });
    // Most votes first; on a tie whoever got there first stays ahead, so rows only swap on a real overtake.
    const ranked = [...map.values()].sort((a, b) => b.votes - a.votes || a.first - b.first);
    const place = new Map(ranked.map((row, position) => [row.person.id, position]));
    // The elements themselves keep their order of first appearance: moving a node in the
    // document would cut its slide short, so only its position variable changes.
    const inOrder = [...map.values()].sort((a, b) => a.first - b.first);
    return { ranked, inOrder, place };
  }, [sequence, shown, byId]);

  const latest = shown > 0 ? sequence[shown - 1] : null;
  const leading = rows.ranked[0]?.votes ?? 0;
  const winners = crowned ? rows.ranked.filter((row) => row.votes === leading) : [];
  // The breath before the deciding ballot, and the rush after it.
  const tense = !crowned && shown > 0 && shown <= decisive && decisive - shown <= 1;
  const surge = !crowned && shown > decisive;
  const visible = Math.min(lanes, MAX_LANES);
  const lane = Math.min(9.6, 60 / Math.max(visible, 1));
  // When the field is larger than the screen, the last row belongs to whoever was just voted for
  // (if they are outside the leaders), so every ballot is seen to land somewhere.
  const front = lanes > MAX_LANES ? MAX_LANES - 1 : visible;
  const latestPlace = latest === null || latest === undefined ? -1 : (rows.place.get(latest) ?? -1);
  const guest = lanes > MAX_LANES ? (latestPlace >= front ? latest : (rows.ranked[front]?.person.id ?? null)) : null;

  if (total === 0) {
    return (
      <div className="award">
        <header className="award-head">
          <span className="caps">{award.latin}</span>
          <h1>{award.title}</h1>
        </header>
        <p className="award-empty">这一轮没有人投票</p>
      </div>
    );
  }

  return (
    <div className="award race" data-crowned={crowned || undefined} data-tense={tense || undefined} data-surge={surge || undefined}>
      <header className="award-head">
        <span className="caps">{award.latin}</span>
        <h1>{award.title}</h1>
      </header>

      <div className="lanes" style={{ '--lane': `calc(var(--u) * ${lane.toFixed(2)})`, height: `calc(var(--u) * ${(lane * visible).toFixed(2)})` } as CSSProperties}>
        <span className="lanes-finish" aria-hidden="true" />
        {rows.inOrder.map((row) => {
          const place = rows.place.get(row.person.id) ?? 0;
          const isGuest = row.person.id === guest;
          // Beyond the rows on screen a candidate waits out of sight, and slides in if they climb.
          const off = place >= front && !isGuest;
          return (
            <div
              key={row.person.id}
              className="lane"
              data-lead={(row.votes === leading && !crowned) || undefined}
              data-hit={row.person.id === latest || undefined}
              data-off={off || undefined}
              style={{ '--row': off ? visible : isGuest ? front : place, '--fill': row.votes / finalTop } as CSSProperties}
            >
              <Bauble person={row.person} size="calc(var(--lane) * 0.72)" cap={false} />
              <span className="lane-name">{row.person.name}</span>
              <span className="lane-track">
                <span className="lane-bar">
                  <Star key={row.votes} className="lane-spark" size="calc(var(--lane) * 0.3)" />
                </span>
              </span>
              <span className="numeral lane-votes" key={row.votes}>
                {row.votes}
              </span>
            </div>
          );
        })}
      </div>

      <p className="race-count numeral" aria-hidden="true">
        {shown}
        <i>/</i>
        {total}
      </p>

      {crowned && (
        <div className="crown" data-many={winners.length > 1 || undefined} data-crowd={winners.length > 3 || undefined}>
          <div className="crown-faces">
            {winners.map((row) => (
              <div key={row.person.id} className="crown-face">
                {winners.length <= 3 && (
                  <WreathArt className="crown-wreath" radius={400} seed={31} leaves={150} berries={8} weight={2.6} />
                )}
                <Bauble
                  person={row.person}
                  size={winners.length <= 3 ? 'calc(var(--u) * 21)' : `calc(var(--u) * ${Math.max(5, Math.min(13, 96 / winners.length - 2)).toFixed(1)})`}
                  cap={false}
                />
              </div>
            ))}
          </div>
          <h2 className="crown-name gilt">{winners.map((row) => row.person.name).join(' · ')}</h2>
          <p className="crown-votes">
            <b className="numeral">{leading}</b>票
          </p>
        </div>
      )}
    </div>
  );
}

// ---- closing -----------------------------------------------------------------------------

function Ending({ winners }: { winners: Winners }) {
  const rows: { title: string; people: Person[] }[] = [
    { title: PAPARAZZI.title, people: winners.paparazzi?.people ?? [] },
    { title: AWARDS.useless.title, people: winners.useless },
    { title: AWARDS.surprise.title, people: winners.surprise },
  ].filter((row) => row.people.length > 0);
  return (
    <div className="ending">
      <span className="caps">Arizona Team · {new Date().getFullYear()}</span>
      <h1 className="display gilt ending-title">Merry Christmas</h1>
      {rows.length > 0 && (
        <div className="ending-winners">
          {rows.map((row) => (
            <div key={row.title} className="ending-winner">
              <span className="ending-faces">
                {row.people.map((person) => (
                  <Bauble key={person.id} person={person} size="calc(var(--u) * 8)" cap={false} />
                ))}
              </span>
              <span className="label">{row.title}</span>
              <strong>{row.people.map((person) => person.name).join(' · ')}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
