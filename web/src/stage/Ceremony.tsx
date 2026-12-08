import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { placeNames, ringLayout } from '../../../shared/ring-layout.ts';
import { soloPhotoCount, type Person, type StageState } from '../../../shared/types.ts';
import { photoUrl } from '../lib/api.ts';
import { seeded } from '../lib/random.ts';
import { Bauble } from '../ui/Bauble.tsx';
import { Star, Wings, WreathArt } from '../ui/ornaments.tsx';
import { PhotoShow } from './PhotoShow.tsx';
import type { StageApi } from './Stage.tsx';

const SPIN_LEAD_MS = 900;
const SPIN_MS = 10500;
const FOUND_HOLD_MS = 1500;

type Reveal = 'waiting' | 'spinning' | 'found' | 'together';
type Mode = 'opening' | 'asking' | Reveal | 'finale';

const pad = (value: number) => String(value).padStart(2, '0');

/** A long, soft deceleration: most of the distance early, the last few steps slowly. */
const settle = (x: number) => 1 - (1 - x) ** 3.4;

export function CeremonyStage({ stage, api }: { stage: StageState; api: StageApi }) {
  const ceremony = stage.ceremony!;
  const people = stage.people;
  const count = people.length;
  const { index, step, stepAt, seed, person, angelId, guessId } = ceremony;

  const slotOf = useMemo(() => new Map(people.map((member, slot) => [member.id, slot])), [people]);
  const { radius, size } = ringLayout(count);
  const position = (slot: number) => {
    const angle = ((-90 + (360 / count) * slot) * Math.PI) / 180;
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  };
  const names = useMemo(() => placeNames(people.map((member) => member.name), radius, size), [people, radius, size]);

  const [reveal, setReveal] = useState<Reveal>('waiting');
  const comet = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);

  const turn = `${index}:${step}:${stepAt}`;
  const done = useMemo(() => new Set(ceremony.doneIds), [ceremony.doneIds]);

  // Only the guardian reveal sends the light around the wreath.
  useEffect(() => {
    const slots = () => Array.from(ring.current?.querySelectorAll<HTMLElement>('[data-slot]') ?? []);
    const light = (slot: number | null) => {
      // Someone standing at the centre has left their seat: the light passes an empty place.
      for (const element of slots()) {
        element.classList.toggle('is-lit', Number(element.dataset.slot) === slot && !element.classList.contains('is-up'));
      }
    };
    const elapsed = stepAt ? api.clock() - stepAt : Number.POSITIVE_INFINITY;
    let frame = 0;
    const cleanup = () => {
      cancelAnimationFrame(frame);
      light(null);
    };

    if (!person || step === 'call') {
      setReveal('waiting');
      return cleanup;
    }

    const total = SPIN_LEAD_MS + SPIN_MS + FOUND_HOLD_MS;
    if (step === 'photos' || angelId === null || elapsed >= total) {
      setReveal('together');
      return cleanup;
    }

    // The light circles the wreath several times and comes to rest on the angel.
    const pitch = 360 / count;
    const random = seeded(seed);
    const from = Math.floor(random() * count) * pitch;
    const laps = 4 + Math.floor(random() * 2);
    const to = slotOf.get(angelId)! * pitch;
    const travel = laps * 360 + ((to - from + 360) % 360);
    const started = performance.now() - elapsed;
    let lastAngle = from;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const t = now - started;
      if (t < SPIN_LEAD_MS) {
        setReveal('waiting');
      } else if (t < SPIN_LEAD_MS + SPIN_MS) {
        setReveal('spinning');
        const angle = from + travel * settle((t - SPIN_LEAD_MS) / SPIN_MS);
        const speed = ((angle - lastAngle) / Math.max(1, now - lastTime)) * 1000;
        lastAngle = angle;
        lastTime = now;
        if (comet.current) {
          comet.current.style.transform = `rotate(${angle}deg)`;
          // A faster light leaves a longer trail.
          comet.current.style.setProperty('--tail', `${Math.max(5, Math.min(80, speed * 0.16))}deg`);
        }
        light(Math.round(angle / pitch) % count);
      } else if (t < total) {
        if (comet.current) comet.current.style.transform = `rotate(${to}deg)`;
        light(slotOf.get(angelId)!);
        setReveal('found');
      } else {
        light(null);
        setReveal('together');
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return cleanup;
    // The turn key captures everything that should restart the animation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn]);

  // Have the photos in memory before they are asked for.
  useEffect(() => {
    for (const photo of ceremony.photos.slice(0, soloPhotoCount(ceremony.photos.length))) new Image().src = photoUrl(photo.id, 'full', stage.demo);
  }, [ceremony.photos, stage.demo]);

  const mode: Mode =
    index < 0 ? 'opening' : index >= count ? 'finale' : step === 'call' ? 'asking' : reveal;
  const together = mode === 'together';
  const angel = angelId === null ? null : (people.find((member) => member.id === angelId) ?? null);
  const guess = guessId === null ? null : (people.find((member) => member.id === guessId) ?? null);
  const showingPhotos = step === 'photos' && person !== null && angel !== null;

  const halos = useMemo(() => {
    const set = new Set(ceremony.haloIds);
    if (angelId !== null && (mode === 'found' || together)) set.add(angelId);
    return set;
  }, [ceremony.haloIds, angelId, mode, together]);

  const pose = (member: Person): 'ring' | 'center' | 'left' | 'right' => {
    if (!person || mode === 'opening' || mode === 'finale') return 'ring';
    if (member.id === person.id) return together ? 'left' : 'center';
    if (together && member.id === angelId) return 'right';
    return 'ring';
  };

  const canGuess = mode === 'asking' && !ceremony.guessLocked;

  return (
    <div className="ceremony" data-mode={mode} data-photos={showingPhotos || undefined}>
      {/* --seat feeds each ornament its size; an ornament defines its own --s, so it cannot inherit that name. */}
      <div
        className="ring"
        ref={ring}
        style={{ '--s': `calc(var(--u) * ${size})`, '--seat': `calc(var(--u) * ${size})`, '--ring': radius } as CSSProperties}
      >
        <WreathArt className="ring-art" radius={400} seed={7} leaves={Math.max(190, count * 14)} berries={11} />

        {index >= count && ceremony.chain && <Constellation chain={ceremony.chain} slotOf={slotOf} position={position} />}

        {/* The light travels just inside the ring, leaving the names outside it undisturbed. */}
        <div className="comet" ref={comet} style={{ '--orbit': `calc(var(--u) * ${radius - size / 2 - 1.6})` } as CSSProperties}>
          <span className="comet-tail" />
          <span className="comet-head" />
        </div>

        {people.map((member, slot) => {
          const home = position(slot);
          const name = names[slot]!;
          const at = pose(member);
          const big = at === 'center' ? 21 : 17;
          const place =
            at === 'ring'
              ? { x: home.x, y: home.y, k: 1 }
              : { x: at === 'left' ? -12.5 : at === 'right' ? 12.5 : 0, y: at === 'center' ? -5 : -4, k: big / size };
          return (
            <div
              key={member.id}
              className={`seat ${at === 'ring' ? '' : 'is-empty'}`}
              style={{ '--x': home.x, '--y': home.y, '--cx': name.cos, '--sy': name.sin, '--reach': name.reach } as CSSProperties}
            >
              <span className="seat-ghost" />
              <div
                className={[
                  'slot',
                  at !== 'ring' ? 'is-up' : '',
                  `at-${at}`,
                  halos.has(member.id) ? 'has-halo' : '',
                  member.id === guessId && !together ? 'is-guess' : '',
                  mode === 'found' && member.id === angelId ? 'is-found' : '',
                  done.has(member.id) ? 'is-done' : '',
                ].join(' ')}
                data-slot={slot}
                style={{ '--dx': place.x - home.x, '--dy': place.y - home.y, '--k': place.k } as CSSProperties}
              >
                {at === 'right' && <Wings className="slot-wings" />}
                <button
                  className="slot-face"
                  disabled={api.sending || !canGuess || member.id === person?.id}
                  onClick={() => api.act('guess', { personId: person!.id, guessId: guessId === member.id ? null : member.id })}
                  aria-label={member.name}
                  aria-pressed={member.id === guessId}
                >
                  <Bauble person={member} size="var(--seat)" halo={halos.has(member.id)} cap={false} />
                </button>
                <span
                  className="slot-name"
                  data-cut={name.max === null ? undefined : ''}
                  style={name.max === null ? undefined : ({ '--max': name.max } as CSSProperties)}
                >
                  {member.name}
                </span>
                {mode === 'found' && member.id === angelId && <Sparkles seed={seed} />}
              </div>
            </div>
          );
        })}

        <div className="heart">
          {mode === 'opening' && (
            <div className="heart-block heart-opening" key="opening">
              <span className="caps">Arizona Team · {new Date().getFullYear()}</span>
              <h1 className="heart-title">守护天使</h1>
              <p className="display gilt heart-latin">Guardian Angels</p>
            </div>
          )}

          {person && (mode === 'asking' || mode === 'waiting' || mode === 'spinning' || mode === 'found') && (
            <div className="heart-block heart-solo" key={`solo-${person.id}`}>
              <p className="numeral heart-order">
                {pad(index + 1)}
                <i>/</i>
                {pad(count)}
              </p>
              <h2 className="heart-name">{person.name}</h2>
              <p className="label heart-ask" data-hidden={mode !== 'asking' || undefined}>
                {mode === 'asking' && (guess ? <>
                  猜 · {guess.name}
                  <button className="heart-reveal" disabled={api.sending} onClick={() => api.act('next', { personId: person.id })}>揭晓答案</button>
                </> : '点选你的守护天使')}
              </p>
            </div>
          )}

          {person && angel && together && (
            <div className="heart-block heart-pair" key={`pair-${person.id}`}>
              <p className="label heart-pair-label">守护天使</p>
              <div className="heart-thread" aria-hidden="true">
                <span />
                <Star size="calc(var(--u) * 1.5)" />
                <span />
              </div>
              <div className="heart-names">
                <span>{person.name}</span>
                <strong className="gilt">{angel.name}</strong>
              </div>
              {guess &&
                (guess.id === angel.id ? (
                  <span className="heart-stamp">猜中了</span>
                ) : (
                  <p className="heart-missed">猜的是 {guess.name}</p>
                ))}
            </div>
          )}

          {mode === 'finale' && (
            <div className="heart-block heart-finale" key="finale">
              <h1 className="heart-line">
                每个人
                <br />
                都是某个人的天使
              </h1>
              {ceremony.correctGuesses > 0 && <p className="label">{ceremony.correctGuesses} 位猜中了自己的天使</p>}
            </div>
          )}
        </div>
      </div>

      {showingPhotos && (
        <PhotoShow key={person.id} photos={ceremony.photos} at={ceremony.photoIndex} person={person} angel={angel} demo={stage.demo} />
      )}
    </div>
  );
}

/** A handful of sparks thrown off when the light lands. */
function Sparkles({ seed }: { seed: number }) {
  const sparks = useMemo(() => {
    const random = seeded(seed + 99);
    return Array.from({ length: 16 }, (_, index) => {
      const angle = (index / 16) * Math.PI * 2 + random() * 0.4;
      const distance = 1.1 + random() * 1.5;
      return {
        dx: Math.cos(angle) * distance,
        dy: Math.sin(angle) * distance,
        scale: 0.5 + random() * 0.9,
        delay: random() * 0.25,
      };
    });
  }, [seed]);
  return (
    <span className="sparkles" aria-hidden="true">
      {sparks.map((spark, index) => (
        <Star
          key={index}
          size="calc(var(--s) * 0.2)"
          style={{ '--dx': spark.dx, '--dy': spark.dy, '--k': spark.scale, animationDelay: `${spark.delay}s` } as CSSProperties}
        />
      ))}
    </span>
  );
}

/** The closing figure: one unbroken line running from each angel to the person they guarded. */
function Constellation({
  chain,
  slotOf,
  position,
}: {
  chain: number[];
  slotOf: Map<number, number>;
  position: (slot: number) => { x: number; y: number };
}) {
  const path = useMemo(() => {
    const points = chain
      .map((id) => slotOf.get(id))
      .filter((slot): slot is number => slot !== undefined)
      .map((slot) => position(slot));
    if (points.length < 2) return '';
    return `M${points.map((point) => `${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join('L')}Z`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, slotOf]);
  return (
    <svg className="constellation" viewBox="-50 -50 100 100" aria-hidden="true">
      <path d={path} pathLength={1} />
    </svg>
  );
}
