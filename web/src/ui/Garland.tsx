import { useMemo, type CSSProperties } from 'react';
import type { Person } from '../../../shared/types.ts';
import { seeded } from '../lib/random.ts';
import { Bauble } from './Bauble.tsx';
import { useSize } from './feedback.tsx';

interface Hung {
  person: Person;
  x: number;
  thread: number;
  sway: number;
  period: number;
  delay: number;
}

/** Splits people into rows that alternate between `widest` and one fewer, as evenly as possible. */
function rowSizes(count: number, maxPerRow: number): number[] {
  const capacity = (widest: number, rows: number) => rows * widest - Math.floor(rows / 2);
  let rows = 1;
  while (capacity(maxPerRow, rows) < count) rows += 1;
  // Fewest rows first, then the narrowest rows that still hold everyone.
  let widest = maxPerRow;
  while (widest > 2 && capacity(widest - 1, rows) >= count) widest -= 1;
  const sizes: number[] = [];
  let left = count;
  for (let row = 0; row < rows && left > 0; row += 1) {
    const size = Math.min(left, row % 2 === 0 ? widest : widest - 1);
    sizes.push(size);
    left -= size;
  }
  return sizes;
}

/**
 * Everyone who has arrived, hung as ornaments on threads of different lengths.
 * Rows are staggered, and threads are drawn behind every ornament, as if hanging at different depths.
 */
export function Garland({
  people,
  size,
  gap = 0.42,
  drop = 0.5,
  highlightId,
}: {
  people: Person[];
  /** Ornament diameter in pixels. */
  size: number;
  /** Horizontal breathing room, as a fraction of the diameter. */
  gap?: number;
  /** Shortest thread, as a fraction of the diameter. */
  drop?: number;
  highlightId?: number;
}) {
  const [ref, { width }] = useSize<HTMLDivElement>();

  const layout = useMemo(() => {
    if (!width || people.length === 0) return { items: [] as Hung[], height: 0 };
    const pitch = size * (1 + gap);
    // Room for the ornament, its name, and the uneven thread lengths of the row below.
    const rowHeight = size * 1.9;
    const sizes = rowSizes(people.length, Math.max(2, Math.floor((width + size * gap) / pitch)));
    const items: Hung[] = [];
    let index = 0;
    sizes.forEach((rowSize, row) => {
      for (let column = 0; column < rowSize; column += 1) {
        const person = people[index]!;
        index += 1;
        const random = seeded(person.id * 7919 + 13);
        const thread = size * drop + row * rowHeight + (random() - 0.5) * size * 0.34;
        items.push({
          person,
          x: width / 2 + (column - (rowSize - 1) / 2) * pitch,
          thread,
          // The same nudge swings a long thread further, so longer threads turn less.
          sway: ((1.2 + random() * 1.4) * size * 1.4) / Math.max(thread, size),
          period: 4.6 + random() * 3.2,
          delay: -random() * 6,
        });
      }
    });
    const height = Math.max(...items.map((item) => item.thread)) + size * 1.75;
    return { items, height };
  }, [people, width, size, gap, drop]);

  const hang = (item: Hung, layer: 'threads' | 'ornaments') => (
    <div
      key={item.person.id}
      className={`hang ${item.person.id === highlightId ? 'is-me' : ''}`}
      style={
        {
          left: item.x,
          '--thread': `${item.thread}px`,
          '--sway': `${item.sway}deg`,
          animationDuration: `${item.period}s`,
          animationDelay: `${item.delay}s`,
        } as CSSProperties
      }
    >
      <div className="hang-drop">
        <span className="hang-thread" />
        {layer === 'ornaments' && (
          <>
            <Bauble person={item.person} size={`${size}px`} />
            <span className="hang-name">{item.person.name}</span>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div ref={ref} className="garland" style={{ height: layout.height || undefined, '--s': `${size}px` } as CSSProperties}>
      {/* Two passes with identical motion: every thread first, then every ornament on top. */}
      <div className="garland-layer is-threads" aria-hidden="true">
        {layout.items.map((item) => hang(item, 'threads'))}
      </div>
      <div className="garland-layer is-ornaments">{layout.items.map((item) => hang(item, 'ornaments'))}</div>
    </div>
  );
}
