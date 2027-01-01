import { useEffect, useState } from 'react';

interface StarLoomBackgroundProps {
  /** Zen mode adds the only runtime dimming layer. */
  dimmed?: boolean;
}

export type MotionState = 'on' | 'off';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/**
 * Shared motion freeze hook for decorative background layers.
 * Freezes compositor animations when the tab is hidden, prefers-reduced-motion: reduce
 * is enabled, or an explicit freeze flag is passed.
 */
export function useBackgroundMotionState(dimmed = false): MotionState {
  const [documentHidden, setDocumentHidden] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );
  const [reducedMotion, setReducedMotion] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  });

  useEffect(() => {
    const handleVisibilityChange = () => {
      setDocumentHidden(document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const motionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia(REDUCED_MOTION_QUERY)
        : null;
    const handleMotionPreferenceChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    motionQuery?.addEventListener('change', handleMotionPreferenceChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      motionQuery?.removeEventListener('change', handleMotionPreferenceChange);
    };
  }, []);

  return dimmed || documentHidden || reducedMotion ? 'off' : 'on';
}

/**
 * StarLoomBackground - 低 GPU 三层星织视觉舞台
 *
 * 三层 WebP 资产共享一个 16:9 cover 坐标舞台（.starloom-stage），
 * 金色核心与双环错峰涟漪共用 (48.39%, 48.11%) 圆心；
 * 所有动效严格仅使用 transform + opacity（稳态 0 Paint/s）。
 * 空气感星尘层已拆为独立兄弟组件 StarDustLayer（z-index: 2），
 * 位于 GlobalOverlay 黑幕（z-index: 1）之上、主内容输入框（z-index: 10）之下。
 */
export function StarLoomBackground({ dimmed = false }: StarLoomBackgroundProps) {
  // Keep ripple motion continuous across Zen enter/exit so expanding rings never
  // stop or restart; Zen pauses the smiley core in place via data-zen="true"
  // and stacks an additional 50% black dim scrim over the full stage.
  const motionState = useBackgroundMotionState(false);

  return (
    <div
      data-testid="starloom-bg"
      data-motion={motionState}
      data-zen={dimmed ? 'true' : 'false'}
      className="li-fixed-viewport-stage pointer-events-none"
      style={{
        zIndex: 0,
        background: 'var(--color-void)',
      }}
      aria-hidden="true"
    >
      {/* Shared 16:9 cover coordinate stage — locks backdrop, breathing core, and dual ripples */}
      <div className="starloom-stage">
        {/* Layer 1: static deep-teal star orbits + glowing contour center + translucent petals */}
        <img
          src="/bg/starloom-backdrop.webp"
          alt=""
          decoding="async"
          className="starloom-backdrop"
        />
        {/* Layer 2: 2x DPR golden smiling core with synced gentle breathing scale */}
        <img
          src="/bg/starloom-core.webp"
          alt=""
          decoding="async"
          className="starloom-core"
        />
        {/* Layer 3: staggered warm amber-gold luminous ripple pair (compositor-only, uninterrupted in Zen) */}
        <img
          src="/bg/starloom-ripple.webp"
          alt=""
          decoding="async"
          className="starloom-ripple starloom-ripple--primary"
        />
        <img
          src="/bg/starloom-ripple.webp"
          alt=""
          decoding="async"
          className="starloom-ripple starloom-ripple--secondary"
        />
      </div>

      {/* Gentle edge vignette — keeps outer silver star-orbits & teal wave contours luminous */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background: `
            radial-gradient(
              ellipse 72% 72% at 50% 50%,
              transparent 0%,
              transparent 68%,
              var(--color-video-vignette-start) 86%,
              var(--color-video-vignette-end) 100%
            )
          `,
        }}
      />

      {/* Zen mode dim scrim — stacks an extra 50% black veil over the full background stage */}
      <div
        className="absolute inset-0 pointer-events-none transition-opacity duration-[1200ms] ease-out"
        style={{
          background: 'var(--color-zen-dim)',
          opacity: dimmed ? 1 : 0,
        }}
      />
    </div>
  );
}
