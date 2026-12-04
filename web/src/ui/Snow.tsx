import { useEffect, useRef } from 'react';

interface Flake {
  x: number;
  y: number;
  /** 0 far away, 1 close to the lens. */
  depth: number;
  radius: number;
  fall: number;
  sway: number;
  phase: number;
  alpha: number;
}

function softDot(): HTMLCanvasElement {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 64;
  const context = sprite.getContext('2d')!;
  const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255, 252, 244, 1)');
  gradient.addColorStop(0.35, 'rgba(255, 252, 244, 0.75)');
  gradient.addColorStop(1, 'rgba(255, 252, 244, 0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  return sprite;
}

/** Slow snowfall with depth: distant flakes are small and unhurried, near ones large and soft. */
export function Snow({ density = 1 }: { density?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const sprite = softDot();
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let width = 0;
    let height = 0;
    let scale = 1;
    let flakes: Flake[] = [];
    let frame = 0;
    let last = 0;

    const spawn = (anywhere: boolean): Flake => {
      const depth = Math.random() ** 1.6;
      // A few flakes drift right past the lens, large and out of focus.
      const near = Math.random() < 0.05;
      return {
        x: Math.random() * width,
        y: anywhere ? Math.random() * height : -12 * scale,
        depth,
        radius: (near ? 5.5 + Math.random() * 4 : 0.9 + depth * 2.4) * scale,
        fall: (near ? 34 : 13 + depth * 30) * scale,
        sway: (6 + depth * 16) * scale,
        phase: Math.random() * Math.PI * 2,
        alpha: near ? 0.1 + Math.random() * 0.1 : 0.22 + depth * 0.62,
      };
    };

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      scale = Math.max(1, Math.min(width, height) / 620);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const count = Math.round(Math.min(200, (width * height) / (9000 * scale * scale)) * density);
      flakes = Array.from({ length: count }, () => spawn(true));
      if (still) draw(0);
    };

    const draw = (elapsed: number) => {
      context.clearRect(0, 0, width, height);
      for (const flake of flakes) {
        if (elapsed) {
          flake.y += flake.fall * elapsed;
          flake.phase += elapsed * (0.35 + flake.depth * 0.5);
          if (flake.y > height + 12 * scale) Object.assign(flake, spawn(false));
        }
        const x = flake.x + Math.sin(flake.phase) * flake.sway;
        context.globalAlpha = flake.alpha;
        context.drawImage(sprite, x - flake.radius, flake.y - flake.radius, flake.radius * 2, flake.radius * 2);
      }
    };

    const tick = (time: number) => {
      // Clamp the step so a backgrounded tab does not dump its snow all at once.
      const elapsed = last ? Math.min(0.05, (time - last) / 1000) : 0;
      last = time;
      draw(elapsed);
      frame = requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (!still && document.visibilityState === 'visible') frame = requestAnimationFrame(tick);
    };

    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    if (!still) frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [density]);

  return <canvas ref={ref} className="snow" aria-hidden="true" />;
}
