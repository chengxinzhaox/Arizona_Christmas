import { useMemo, type CSSProperties } from 'react';
import { seeded } from '../lib/random.ts';

const STAR = 'M12 1C12.6 7.6 16.4 11.4 23 12 16.4 12.6 12.6 16.4 12 23 11.4 16.4 7.6 12.6 1 12 7.6 11.4 11.4 7.6 12 1Z';

/** The four-pointed star that serves as the site's one recurring mark. */
export function Star({ size = 14, className, style }: { size?: number | string; className?: string; style?: CSSProperties }) {
  return (
    <svg className={className} style={style} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={STAR} fill="currentColor" />
    </svg>
  );
}

/** A hairline that fades out on both sides of a small star. */
export function Rule({ className = '' }: { className?: string }) {
  return (
    <div className={`rule ${className}`} aria-hidden="true">
      <span />
      <Star size={9} />
      <span />
    </div>
  );
}

/** A pair of line-drawn wings; place it behind a bauble. */
export function Wings({ className = '' }: { className?: string }) {
  const wing = (
    <g fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 44C10 22 30 6 62 4" />
      <path d="M62 4C56 16 44 24 28 27" />
      <path d="M52 15C46 26 36 32 21 34" />
      <path d="M41 25C36 34 27 39 14 39" />
      <path d="M30 33C25 40 17 44 4 44" />
    </g>
  );
  return (
    <svg className={`wings ${className}`} viewBox="-70 0 140 48" aria-hidden="true">
      <g transform="translate(6 0)">{wing}</g>
      <g transform="translate(-6 0) scale(-1 1)">{wing}</g>
    </svg>
  );
}

/** A wax seal pressed with the star. */
export function Seal({ size = 76 }: { size?: number }) {
  const edge = useMemo(() => {
    // An uneven rim, as wax spreads under a stamp.
    const random = seeded(25);
    const points: string[] = [];
    const steps = 40;
    for (let i = 0; i < steps; i += 1) {
      const angle = (i / steps) * Math.PI * 2;
      const radius = 46 + Math.sin(angle * 3 + 1) * 1.6 + Math.sin(angle * 7) * 1.1 + (random() - 0.5) * 2.2;
      points.push(`${(50 + Math.cos(angle) * radius).toFixed(2)},${(50 + Math.sin(angle) * radius).toFixed(2)}`);
    }
    return `M${points.join('L')}Z`;
  }, []);
  return (
    <svg className="seal" width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <radialGradient id="seal-wax" cx="38%" cy="30%" r="80%">
          <stop offset="0" stopColor="#d4635c" />
          <stop offset="0.55" stopColor="#ab3733" />
          <stop offset="1" stopColor="#74201f" />
        </radialGradient>
      </defs>
      <path d={edge} fill="url(#seal-wax)" />
      <circle cx="50" cy="50" r="33" fill="none" stroke="#6d1c1b" strokeOpacity="0.55" strokeWidth="1.4" />
      <circle cx="49.4" cy="49.2" r="33" fill="none" stroke="#e98e86" strokeOpacity="0.35" strokeWidth="0.8" />
      <g transform="translate(50 50) scale(1.75) translate(-12 -12)">
        <path d={STAR} fill="#7a2221" transform="translate(0.5 0.6)" />
        <path d={STAR} fill="#c95650" />
      </g>
    </svg>
  );
}

interface Leaf {
  x: number;
  y: number;
  angle: number;
  length: number;
  width: number;
  tone: number;
  opacity: number;
}

/**
 * A fir wreath drawn leaf by leaf around a circle of the given radius (viewBox is 1000 wide).
 * The same seed always grows the same wreath.
 */
export function WreathArt({
  radius = 400,
  seed = 12,
  leaves = 230,
  berries = 9,
  weight = 1.25,
  className = '',
}: {
  radius?: number;
  seed?: number;
  leaves?: number;
  berries?: number;
  /** Line weight in viewBox units; raise it when the wreath is drawn small. */
  weight?: number;
  className?: string;
}) {
  const art = useMemo(() => {
    const random = seeded(seed);
    const items: Leaf[] = [];
    for (let i = 0; i < leaves; i += 1) {
      const around = (i / leaves) * Math.PI * 2 + (random() - 0.5) * 0.03;
      // Leaves lean along the direction of travel and splay to either side of the ring.
      const side = i % 2 === 0 ? 1 : -1;
      const splay = (0.32 + random() * 0.62) * side;
      const offset = (random() - 0.5) * 26;
      const r = radius + offset;
      items.push({
        x: 500 + Math.cos(around) * r,
        y: 500 + Math.sin(around) * r,
        angle: ((around + Math.PI / 2 + splay) * 180) / Math.PI,
        length: 44 + random() * 44,
        width: 5 + random() * 5,
        tone: random(),
        opacity: 0.38 + random() * 0.5,
      });
    }
    const clusters: { x: number; y: number; r: number }[] = [];
    for (let i = 0; i < berries; i += 1) {
      const around = ((i + random() * 0.6) / berries) * Math.PI * 2;
      const count = 2 + Math.floor(random() * 2);
      for (let b = 0; b < count; b += 1) {
        const r = radius + (random() - 0.5) * 30;
        const a = around + (b - 1) * 0.022 + (random() - 0.5) * 0.012;
        clusters.push({ x: 500 + Math.cos(a) * r, y: 500 + Math.sin(a) * r, r: 5.5 + random() * 3 });
      }
    }
    return { items, clusters };
  }, [radius, seed, leaves, berries]);

  return (
    <svg className={`wreath-art ${className}`} viewBox="0 0 1000 1000" aria-hidden="true">
      <g fill="none" strokeLinecap="round">
        {art.items.map((leaf, index) => {
          const { length: l, width: w } = leaf;
          const color = leaf.tone > 0.84 ? '#dcbc78' : leaf.tone > 0.42 ? '#6f9a84' : '#4a7762';
          return (
            <path
              key={index}
              transform={`translate(${leaf.x.toFixed(1)} ${leaf.y.toFixed(1)}) rotate(${leaf.angle.toFixed(1)})`}
              d={`M0 0Q${(l * 0.45).toFixed(1)} ${(-w).toFixed(1)} ${l.toFixed(1)} 0Q${(l * 0.45).toFixed(1)} ${w.toFixed(1)} 0 0M0 0L${(l * 0.92).toFixed(1)} 0`}
              stroke={color}
              strokeOpacity={leaf.opacity}
              strokeWidth={weight}
            />
          );
        })}
      </g>
      {art.clusters.map((berry, index) => (
        <g key={index}>
          <circle cx={berry.x} cy={berry.y} r={berry.r} fill="#b5403c" />
          <circle cx={berry.x - berry.r * 0.3} cy={berry.y - berry.r * 0.32} r={berry.r * 0.28} fill="#f0a39b" opacity="0.7" />
        </g>
      ))}
    </svg>
  );
}

/** A short fir sprig with a few berries, for quiet corners. */
export function Sprig({ className = '', seed = 3 }: { className?: string; seed?: number }) {
  const needles = useMemo(() => {
    const random = seeded(seed);
    const list: { x: number; y: number; angle: number; length: number }[] = [];
    for (let i = 0; i < 15; i += 1) {
      const t = i / 14;
      // Stem: a gentle arc from (6, 74) up to (112, 14).
      const x = 6 + t * 106;
      const y = 74 - t * 60 - Math.sin(t * Math.PI) * 10;
      const tangent = (Math.atan2(-60 - Math.cos(t * Math.PI) * 10 * Math.PI, 106) * 180) / Math.PI;
      for (const side of [-1, 1]) {
        list.push({ x, y, angle: tangent + side * (38 + random() * 20), length: 15 + (1 - t) * 13 + random() * 5 });
      }
    }
    return list;
  }, [seed]);
  return (
    <svg className={`sprig ${className}`} viewBox="0 0 120 84" aria-hidden="true">
      <path d="M6 74Q52 46 112 14" fill="none" stroke="#6f9a84" strokeWidth="1.2" strokeLinecap="round" />
      <g stroke="#6f9a84" strokeWidth="1.1" strokeLinecap="round" opacity="0.85">
        {needles.map((needle, index) => (
          <line
            key={index}
            x1={needle.x}
            y1={needle.y}
            x2={needle.x + Math.cos((needle.angle * Math.PI) / 180) * needle.length}
            y2={needle.y + Math.sin((needle.angle * Math.PI) / 180) * needle.length}
          />
        ))}
      </g>
      <circle cx="16" cy="66" r="4.2" fill="#b5403c" />
      <circle cx="25" cy="72" r="3.4" fill="#b5403c" />
      <circle cx="14.8" cy="64.6" r="1.2" fill="#f0a39b" opacity="0.7" />
    </svg>
  );
}
