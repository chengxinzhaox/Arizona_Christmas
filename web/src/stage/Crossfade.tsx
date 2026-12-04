import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Shows one scene at a time. When `id` changes, the outgoing scene stays mounted
 * just long enough to fade out underneath the incoming one.
 */
export function Crossfade({ id, children, duration = 900 }: { id: string; children: ReactNode; duration?: number }) {
  const [shown, setShown] = useState(id);
  const [leaving, setLeaving] = useState<{ id: string; node: ReactNode } | null>(null);
  const lastNode = useRef<ReactNode>(children);

  if (shown !== id) {
    setLeaving({ id: shown, node: lastNode.current });
    setShown(id);
  }
  lastNode.current = children;

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(null), duration);
    return () => window.clearTimeout(timer);
  }, [leaving, duration]);

  return (
    <>
      {leaving && (
        <div key={leaving.id} className="scene is-leaving" aria-hidden="true">
          {leaving.node}
        </div>
      )}
      <div key={id} className="scene">
        {children}
      </div>
    </>
  );
}
