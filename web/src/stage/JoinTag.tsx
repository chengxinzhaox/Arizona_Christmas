import { useMemo } from 'react';
import { qrPath } from '../lib/qr.ts';

/** A gift tag on a thread carrying the QR code that opens the site. */
export function JoinTag({ url, caption, className = '' }: { url: string; caption: string; className?: string }) {
  const { path, size } = useMemo(() => qrPath(url), [url]);
  const address = url.replace(/^https?:\/\//, '');
  return (
    <div className={`tag ${className}`}>
      <span className="tag-thread" />
      <div className="tag-card">
        <span className="tag-hole" />
        {/* Dark on light with a quiet zone: the polarity every scanner expects. */}
        <svg viewBox={`-2 -2 ${size + 4} ${size + 4}`} shapeRendering="crispEdges" role="img" aria-label={`二维码：${url}`}>
          <path d={path} fill="#0b1e16" />
        </svg>
        <p className="tag-caption">{caption}</p>
        <p className="tag-address">{address}</p>
      </div>
    </div>
  );
}
