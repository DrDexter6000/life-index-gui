import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { getSlidingPillStyle, SLIDING_PILL_MS, type SlidingIndicatorGeometry } from './SlidingCapsuleTabs';

/**
 * Motion Prompt element 060 · MIT License (c) 2026 Shohei Ohtaki · https://showheyohtaki.github.io/motion-prompt/
 * M1 Star-Loom Beam Track: stretches horizontally during glide travel, then
 * settles crisply into place with zero spring overshoot.
 */
const BEAM_STRETCH_KEYFRAMES: Keyframe[] = [
  { transform: 'scaleX(1)', easing: 'cubic-bezier(0.4, 0, 0, 1)' },
  { transform: 'scaleX(1.18)', easing: 'cubic-bezier(0.4, 0, 0, 1)', offset: 0.42 },
  { transform: 'scaleX(1)' },
];

/**
 * Sliding marker for every capsule switch (M1 Star-Loom Beam Track).
 * Pure flat amber-gold surface with velocity stretch and a 2px focused golden
 * bottom rail — crisp flat game-UI precision without glass refraction.
 */
export function LiquidPill({ geom, tint }: { geom: SlidingIndicatorGeometry; tint: string }) {
  const surfaceRef = useRef<HTMLSpanElement>(null);
  const restingAt = useRef<number | null>(null);
  const { left, ready } = geom;

  useLayoutEffect(() => {
    if (!ready) {
      restingAt.current = null;
      return;
    }
    const moved = restingAt.current !== null && Math.abs(restingAt.current - left) > 8;
    restingAt.current = left;
    if (!moved || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    surfaceRef.current?.animate?.(BEAM_STRETCH_KEYFRAMES, { duration: SLIDING_PILL_MS });
  }, [ready, left]);

  return (
    <span
      aria-hidden="true"
      data-testid="sliding-capsule-indicator"
      className="star-beam-pill"
      style={getSlidingPillStyle(geom)}
    >
      <span
        ref={surfaceRef}
        className="star-beam-surface"
        style={{ '--pill-tint': tint } as CSSProperties}
      />
      <span className="star-beam-rail" />
    </span>
  );
}
