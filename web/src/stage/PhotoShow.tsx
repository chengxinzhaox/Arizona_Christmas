import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { soloPhotoCount, type Person, type PhotoInfo } from '../../../shared/types.ts';
import { photoUrl } from '../lib/api.ts';
import { seeded } from '../lib/random.ts';
import { Bauble } from '../ui/Bauble.tsx';
import { Lightbox } from '../ui/Lightbox.tsx';

const MAX_WIDTH = 112;
const MAX_HEIGHT = 68;

export function PhotoShow({ photos, at, person, angel, demo }: {
  photos: PhotoInfo[];
  at: number;
  person: Person;
  angel: Person;
  demo: boolean;
}) {
  const soloCount = soloPhotoCount(photos.length);
  const wall = at >= soloCount;
  const table = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const previouslySolo = useRef(!wall);
  const [viewing, setViewing] = useState<number | null>(null);
  const [dealt, setDealt] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDealt(true), 450);
    return () => window.clearTimeout(timer);
  }, []);
  const index = dealt || wall ? Math.min(at, soloCount - 1) : -1;

  const prints = useMemo(() => {
    const random = seeded(photos.length * 131 + (photos[0]?.createdAt ?? 0));
    return photos.slice(0, soloCount).map((photo) => {
      const ratio = photo.width / Math.max(1, photo.height);
      const height = Math.min(MAX_HEIGHT, MAX_WIDTH / ratio);
      return {
        photo,
        width: height * ratio,
        height,
        tilt: (random() - 0.5) * 5.2,
        dx: (random() - 0.5) * 3.2,
        dy: (random() - 0.5) * 2.2,
      };
    });
  }, [photos, soloCount]);

  useLayoutEffect(() => {
    const unfold = wall && previouslySolo.current;
    previouslySolo.current = !wall;
    if (!unfold || !grid.current || !table.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    // Move the dealt prints from their actual screen positions into their places on the wall.
    // Only animate the visible rows. The rest are ready as soon as the host scrolls.
    const stack = table.current.querySelectorAll<HTMLButtonElement>('.print');
    const viewportBottom = grid.current.parentElement!.getBoundingClientRect().bottom;
    const animations: Animation[] = [];
    for (const [position, tile] of Array.from(grid.current.children).entries()) {
      const end = tile.getBoundingClientRect();
      if (end.top >= viewportBottom) break;
      const start = stack[position]?.getBoundingClientRect();
      const from = start
        ? { transform: `translate(${start.left - end.left}px, ${start.top - end.top}px) scale(${start.width / end.width}, ${start.height / end.height})` }
        : { opacity: 0, transform: 'translateY(24px) scale(.92)' };
      animations.push(tile.animate([from, { opacity: 1, transform: 'none' }], {
        duration: start ? 750 : 520,
        delay: start ? position * 45 : Math.min(position * 34, 260),
        easing: 'cubic-bezier(.22,.8,.24,1)',
        fill: 'backwards',
      }));
    }
    return () => animations.forEach((animation) => animation.cancel());
  }, [wall]);

  // A second host control can change the projected page while a photo is enlarged.
  useEffect(() => setViewing(null), [at]);
  useEffect(() => {
    if (viewing === null) return;
    const stage = table.current?.closest<HTMLElement>('.stage');
    if (!stage) return;
    const trigger = document.activeElement;
    stage.inert = true;
    document.querySelector<HTMLButtonElement>('.lightbox-close')?.focus({ preventScroll: true });
    return () => {
      stage.inert = false;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [viewing]);

  return (
    <div className="photoshow" data-wall={wall || undefined}>
      <div className="photoshow-wash" aria-hidden="true">
        {prints.map(({ photo }, position) => Math.abs(position - index) <= 1 && (
          <img key={photo.id} src={photoUrl(photo.id, 'thumb', demo)} alt="" data-on={position === index || undefined} />
        ))}
      </div>
      <header className="photoshow-head">
        <span className="photoshow-pair">
          <Bauble person={angel} size="calc(var(--u) * 5.4)" halo cap={false} />
          <Bauble person={person} size="calc(var(--u) * 5.4)" cap={false} />
        </span>
        <p><strong>{angel.name}</strong><em>镜头里的</em><strong>{person.name}</strong></p>
      </header>

      <div className="photoshow-table" ref={table} inert={wall}>
        {prints.map(({ photo, width, height, tilt, dx, dy }, position) => {
          const depth = index - position;
          if (depth < -1) return null;
          return (
            <button
              key={photo.id}
              className="print"
              data-depth={depth < 0 ? 'next' : depth === 0 ? 'top' : 'under'}
              disabled={depth < 0}
              aria-label={`放大第 ${position + 1} 张照片`}
              onClick={() => setViewing(position)}
              style={{
                width: `calc(var(--u) * ${width.toFixed(2)})`,
                height: `calc(var(--u) * ${height.toFixed(2)})`,
                '--tilt': `${(depth === 0 ? tilt * 0.45 : tilt * 1.5).toFixed(2)}deg`,
                '--dx': depth === 0 ? 0 : dx,
                '--dy': depth === 0 ? 0 : dy,
                '--dim': depth <= 0 ? 1 : Math.max(0.2, 0.56 - depth * 0.1),
                zIndex: position + 1,
              } as CSSProperties}
            >
              <img src={photoUrl(photo.id, 'full', demo)} alt="" draggable={false} />
            </button>
          );
        })}
      </div>

      {wall && (
        <section className="photo-wall" aria-label="全部合影" tabIndex={0}>
          <div className="photo-wall-grid" ref={grid} style={{
            '--columns': Math.min(photos.length, photos.length <= 6 ? 3 : 4),
            '--compact-columns': Math.min(photos.length, 2),
          } as CSSProperties}>
            {photos.map((photo, position) => (
              <button key={photo.id} className="photo-wall-tile" aria-label={`放大第 ${position + 1} 张照片`} onClick={() => setViewing(position)}>
                <img src={photoUrl(photo.id, position < soloCount ? 'full' : 'thumb', demo)} loading={position < soloCount ? 'eager' : 'lazy'} alt="" />
              </button>
            ))}
          </div>
        </section>
      )}

      <footer className="photoshow-foot">
        {wall ? <span>全部合影 · {photos.length} 张</span> : (
          <span className="numeral">{Math.max(1, index + 1)}<i>/</i>{soloCount}</span>
        )}
      </footer>
      {viewing !== null && <Lightbox photos={wall ? photos : photos.slice(0, index + 1)} start={viewing} demo={demo} onClose={() => setViewing(null)} />}
    </div>
  );
}
