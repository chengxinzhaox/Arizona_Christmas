import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PhotoInfo } from '../../../shared/types.ts';
import { photoUrl } from '../lib/api.ts';

/** Full-screen viewer: swipe or arrow keys to move, tap the dark to close. */
export function Lightbox({
  photos,
  start,
  demo = false,
  onClose,
  onDelete,
}: {
  photos: PhotoInfo[];
  start: number;
  demo?: boolean;
  onClose: () => void;
  /** When given, a delete control is shown for the current photo. */
  onDelete?: (photo: PhotoInfo) => void;
}) {
  const [index, setIndex] = useState(start);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const photo = photos[Math.min(index, photos.length - 1)];

  const move = useCallback(
    (step: number) => setIndex((current) => Math.max(0, Math.min(photos.length - 1, current + step))),
    [photos.length],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight') move(1);
      if (event.key === 'ArrowLeft') move(-1);
    };
    window.addEventListener('keydown', onKey);
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [move, onClose]);

  // The list can shrink underneath us when a photo is deleted.
  useEffect(() => {
    if (photos.length === 0) onClose();
    else if (index > photos.length - 1) setIndex(photos.length - 1);
  }, [photos.length, index, onClose]);

  if (!photo) return null;

  return createPortal(
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="照片"
      onClick={onClose}
      onPointerDown={(event) => {
        touch.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerUp={(event) => {
        const from = touch.current;
        touch.current = null;
        if (!from) return;
        const dx = event.clientX - from.x;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(event.clientY - from.y)) {
          event.stopPropagation();
          move(dx < 0 ? 1 : -1);
        }
      }}
    >
      <img
        key={photo.id}
        className="lightbox-image"
        src={photoUrl(photo.id, 'full', demo)}
        alt=""
        draggable={false}
        style={{ aspectRatio: `${photo.width} / ${photo.height}` }}
        onClick={(event) => event.stopPropagation()}
      />
      <div className="lightbox-bar" onClick={(event) => event.stopPropagation()}>
        <span className="numeral lightbox-count">
          {index + 1} <i>/</i> {photos.length}
        </span>
        {onDelete && (
          <button className="lightbox-delete" onClick={() => onDelete(photo)}>
            删除
          </button>
        )}
        <button className="lightbox-close" onClick={onClose} aria-label="关闭">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>,
    document.body,
  );
}
