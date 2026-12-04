import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { Person, PhotoInfo } from '../../../shared/types.ts';
import { photoUrl } from '../lib/api.ts';
import { seeded } from '../lib/random.ts';
import { Bauble } from '../ui/Bauble.tsx';

/** Largest print, in stage units. */
const MAX_WIDTH = 112;
const MAX_HEIGHT = 68;

/**
 * The angel's photos, dealt one by one onto a table: each new print lands on the pile,
 * a little askew, while the ones beneath stay half in view.
 */
export function PhotoShow({
  photos,
  at,
  person,
  angel,
  demo,
}: {
  photos: PhotoInfo[];
  at: number;
  person: Person;
  angel: Person;
  demo: boolean;
}) {
  // The first print starts above the table and is put down a moment after the scene opens.
  const [dealt, setDealt] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDealt(true), 450);
    return () => window.clearTimeout(timer);
  }, []);
  const index = dealt ? Math.max(0, Math.min(at, photos.length - 1)) : -1;

  const prints = useMemo(() => {
    const random = seeded(photos.length * 131 + (photos[0]?.createdAt ?? 0));
    return photos.map((photo) => {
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
  }, [photos]);

  return (
    <div className="photoshow">
      <div className="photoshow-wash" aria-hidden="true">
        {prints.map(({ photo }, position) =>
          Math.abs(position - index) <= 1 ? (
            <img key={photo.id} src={photoUrl(photo.id, 'thumb', demo)} alt="" data-on={position === index || undefined} />
          ) : null,
        )}
      </div>

      <header className="photoshow-head">
        <span className="photoshow-pair">
          <Bauble person={angel} size="calc(var(--u) * 5.4)" halo cap={false} />
          <Bauble person={person} size="calc(var(--u) * 5.4)" cap={false} />
        </span>
        <p>
          <strong>{angel.name}</strong>
          <em>镜头里的</em>
          <strong>{person.name}</strong>
        </p>
      </header>

      <div className="photoshow-table">
        {prints.map(({ photo, width, height, tilt, dx, dy }, position) => {
          const depth = index - position;
          // Keep only the current print, the next one waiting above, and a few beneath.
          if (depth < -1 || depth > 4) return null;
          return (
            <figure
              key={photo.id}
              className="print"
              data-depth={depth < 0 ? 'next' : depth === 0 ? 'top' : 'under'}
              style={
                {
                  width: `calc(var(--u) * ${width.toFixed(2)})`,
                  height: `calc(var(--u) * ${height.toFixed(2)})`,
                  '--tilt': `${(depth === 0 ? tilt * 0.45 : tilt * 1.5).toFixed(2)}deg`,
                  '--dx': depth === 0 ? 0 : dx,
                  '--dy': depth === 0 ? 0 : dy,
                  '--dim': depth <= 0 ? 1 : Math.max(0.2, 0.56 - depth * 0.1),
                  zIndex: 10 - depth,
                } as CSSProperties
              }
            >
              <img src={photoUrl(photo.id, 'full', demo)} alt="" draggable={false} />
            </figure>
          );
        })}
      </div>

      {photos.length > 1 && (
        <footer className="photoshow-foot">
          <span className="numeral">
            {Math.max(1, index + 1)}
            <i>/</i>
            {photos.length}
          </span>
          {photos.length <= 24 && (
            <span className="photoshow-dots" aria-hidden="true">
              {photos.map((photo, position) => (
                <i key={photo.id} data-on={position === index || undefined} data-seen={position < index || undefined} />
              ))}
            </span>
          )}
        </footer>
      )}
    </div>
  );
}
