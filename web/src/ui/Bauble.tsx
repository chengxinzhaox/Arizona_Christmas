import { useState, type CSSProperties, type ReactNode } from 'react';
import type { Person } from '../../../shared/types.ts';
import { hashString } from '../lib/random.ts';

// Muted jewel tones for people without a photo.
const TONES = ['#6b2a33', '#25503d', '#27405e', '#553058', '#7c5f2c', '#1f545a', '#733f27', '#3d3f68'];

function monogram(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '·';
  // Chinese names read best by their given name; Latin names by initials.
  if (/[\u3400-\u9fff]/.test(trimmed)) return trimmed.length <= 2 ? trimmed : trimmed.slice(-2);
  const parts = trimmed.split(/\s+/).filter(Boolean);
  return (parts.length > 1 ? parts[0]![0]! + parts.at(-1)![0]! : trimmed.slice(0, 2)).toUpperCase();
}

export interface BaubleProps {
  person: Pick<Person, 'name' | 'avatar'> & { id?: number };
  /** Any CSS length; everything else is drawn relative to it. */
  size: string;
  /** The little cap and loop that make it an ornament. */
  cap?: boolean;
  halo?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** A person, as a glass ornament. */
export function Bauble({ person, size, cap = true, halo = false, className = '', style, children }: BaubleProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const showImage = person.avatar && broken !== person.avatar;
  const tone = TONES[hashString(person.name) % TONES.length];
  const text = monogram(person.name);

  return (
    <span className={`bauble ${halo ? 'has-halo' : ''} ${className}`} style={{ '--s': size, ...style } as CSSProperties}>
      {cap && (
        <svg className="bauble-cap" viewBox="0 0 24 22" aria-hidden="true">
          <circle cx="12" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M6.5 12.2c0-1.6 1.2-2.7 2.8-2.7h5.4c1.6 0 2.8 1.1 2.8 2.7V22h-11z" fill="currentColor" />
        </svg>
      )}
      <span className="bauble-halo" aria-hidden="true" />
      <span className="bauble-body">
        {showImage ? (
          <img src={person.avatar!} alt="" draggable={false} onError={() => setBroken(person.avatar)} />
        ) : (
          <span className="bauble-mono" style={{ background: tone }} data-long={text.length > 1 ? '' : undefined} aria-hidden="true">
            {text}
          </span>
        )}
      </span>
      {children}
    </span>
  );
}
