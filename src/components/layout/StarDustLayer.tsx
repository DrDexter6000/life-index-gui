import { useMemo, type CSSProperties } from 'react';
import { useBackgroundMotionState } from './StarLoomBackground';

interface StarDustDot {
  id: number;
  kind: 'plume' | 'ambient';
  left: string;
  top: string;
  size: string;
  color: string;
  peakOpacity: number;
  x1: string;
  y1: string;
  x2: string;
  y2: string;
  x3: string;
  y3: string;
  x4: string;
  y4: string;
  duration: string;
  delay: string;
}

/** Owner-calibrated star-dust density & ratio: cyan 60%, gold 20%, coral 20% (via CSS tokens). */
const MIN_DUST_COUNT = 46;
const MAX_DUST_COUNT = 58;
const DUST_DENSITY_AREA = 25_000;
/** ~62% rise from the bottom-center third in an open upward fan; ~38% drift across the wider sky. */
const PLUME_RATIO = 0.62;

const DUST_COLORS = [
  'var(--color-cyan)',
  'var(--color-cyan)',
  'var(--color-cyan)',
  'var(--color-cyan)',
  'var(--color-cyan)',
  'var(--color-cyan)',
  'var(--color-gold)',
  'var(--color-gold)',
  'var(--color-coral)',
  'var(--color-coral)',
] as const;

function computeDustCount(width: number, height: number): number {
  const densityCount = Math.round((width * height) / DUST_DENSITY_AREA);
  return Math.min(MAX_DUST_COUNT, Math.max(MIN_DUST_COUNT, densityCount));
}

/** Deterministic PRNG (Mulberry32) so particles are organic yet hydration/test-stable. */
function createStarDust(count: number, viewportHeight: number): StarDustDot[] {
  let seed = 0x57a4100d;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const plumeCount = Math.round(count * PLUME_RATIO);
  const effectiveHeight = Math.max(640, viewportHeight);

  return Array.from({ length: count }, (_, id) => {
    const isPlume = id < plumeCount;
    const color = DUST_COLORS[Math.floor(nextRand() * DUST_COLORS.length)] ?? DUST_COLORS[0];
    // Skew toward delicate pinpoints (1.0px-1.8px) with occasional crisp 2.0px-2.4px stars
    const size = 1.0 + Math.pow(nextRand(), 1.75) * 1.45;
    const peakOpacity = Number((0.62 + nextRand() * 0.34).toFixed(2));

    // Tight, serene speed band: 85% calm (16-21 px/s, ~10% slower),
    // only 15% gently brisker capped at 21-24 px/s (~30% lower fast cap).
    const isBrisk = nextRand() < 0.15;
    const speedPxPerSec = isBrisk
      ? 21 + nextRand() * 3
      : 16 + nextRand() * 5;

    if (isPlume) {
      // Soft bell-like origin inside the bottom-center third (32%..68% width, 90%..104% height)
      const bell = (nextRand() + nextRand() - 1) * 18; // -18..+18
      const startX = 50 + bell;
      const startY = 90 + nextRand() * 14;

      // Full graceful upward journey across the open-fan funnel (-62vh .. -94vh)
      const riseVh = -(62 + nextRand() * 32);
      const risePx = (Math.abs(riseVh) / 100) * effectiveHeight;
      const duration = risePx / speedPxPerSec;

      // Evenly stratified negative phase so sparks are already distributed from low to high on load
      const phase = (id + nextRand() * 0.85) / plumeCount;
      const delay = -(phase * duration);

      // Fan outward proportionally to distance from center + gentle shared S-breeze
      // (first softly curving up-left, then smoothly turning up-right over the long rise)
      const fanVw = (startX - 50) * (1.45 + nextRand() * 0.55);
      const breezeLeftVw = -(3.4 + nextRand() * 2.4);
      const breezeRightVw = 4.2 + nextRand() * 3.2;

      return {
        id,
        kind: 'plume',
        left: `${startX.toFixed(2)}%`,
        top: `${startY.toFixed(2)}%`,
        size: `${size.toFixed(2)}px`,
        color,
        peakOpacity,
        x1: `${(fanVw * 0.24 + breezeLeftVw * 0.72).toFixed(2)}vw`,
        y1: `${(riseVh * 0.25).toFixed(2)}vh`,
        x2: `${(fanVw * 0.52 + breezeLeftVw).toFixed(2)}vw`,
        y2: `${(riseVh * 0.52).toFixed(2)}vh`,
        x3: `${(fanVw * 0.78 + breezeRightVw * 0.62).toFixed(2)}vw`,
        y3: `${(riseVh * 0.78).toFixed(2)}vh`,
        x4: `${(fanVw + breezeRightVw).toFixed(2)}vw`,
        y4: `${riseVh.toFixed(2)}vh`,
        duration: `${duration.toFixed(1)}s`,
        delay: `${delay.toFixed(1)}s`,
      };
    }

    // 38% ambient stars scattered across the wider sky, sharing the same gentle S-breeze upward
    const ambientIndex = id - plumeCount;
    const ambientCount = Math.max(1, count - plumeCount);
    const startX = 4 + nextRand() * 92;
    const startY = 28 + nextRand() * 72;
    const riseVh = -(28 + nextRand() * 24);
    const risePx = (Math.abs(riseVh) / 100) * effectiveHeight;
    const duration = risePx / speedPxPerSec;
    const phase = (ambientIndex + nextRand() * 0.85) / ambientCount;
    const delay = -(phase * duration);

    const breezeLeftVw = -(2.4 + nextRand() * 2.2);
    const breezeRightVw = 3.0 + nextRand() * 2.8;

    return {
      id,
      kind: 'ambient',
      left: `${startX.toFixed(2)}%`,
      top: `${startY.toFixed(2)}%`,
      size: `${size.toFixed(2)}px`,
      color,
      peakOpacity,
      x1: `${(breezeLeftVw * 0.72).toFixed(2)}vw`,
      y1: `${(riseVh * 0.25).toFixed(2)}vh`,
      x2: `${breezeLeftVw.toFixed(2)}vw`,
      y2: `${(riseVh * 0.52).toFixed(2)}vh`,
      x3: `${(breezeRightVw * 0.62).toFixed(2)}vw`,
      y3: `${(riseVh * 0.78).toFixed(2)}vh`,
      x4: `${breezeRightVw.toFixed(2)}vw`,
      y4: `${riseVh.toFixed(2)}vh`,
      duration: `${duration.toFixed(1)}s`,
      delay: `${delay.toFixed(1)}s`,
    };
  });
}

/**
 * StarDustLayer - 独立暖炉敞口风场星尘层（纯 CSS 合成器驱动，0 Paint/s）
 *
 * 严格遵循层级顺序：
 *   StarLoomBackground (z: 0) < GlobalOverlay 黑幕 (z: 1) < StarDustLayer (z: 2) < 主内容卡片与输入框 (z: 10)
 * 约 62% 粒子以底部中央三分之一区间为暖炉源头，向上呈大敞口扇形展开并交错分布在全高；
 * 其余 38% 散布在广域星空，整体共乘一股先柔偏左上、再绵长转偏右上的缓升微风与星光闪烁。
 */
export function StarDustLayer({ readingCalm = false }: { readingCalm?: boolean } = {}) {
  const motionState = useBackgroundMotionState(false);

  const dustDots = useMemo(() => {
    const width = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const height = typeof window !== 'undefined' ? window.innerHeight : 900;
    return createStarDust(computeDustCount(width, height), height);
  }, []);

  return (
    <div
      className="starloom-dust-layer li-fixed-viewport-stage pointer-events-none"
      style={{ zIndex: 2 }}
      data-testid="starloom-dust-layer"
      data-motion={motionState}
      data-reading-calm={readingCalm ? 'true' : 'false'}
      aria-hidden="true"
    >
      {dustDots.map((dot) => (
        <span
          key={dot.id}
          className="starloom-dust-dot"
          data-dust-kind={dot.kind}
          style={
            {
              left: dot.left,
              top: dot.top,
              width: dot.size,
              height: dot.size,
              color: dot.color,
              backgroundColor: 'currentColor',
              '--dust-peak': dot.peakOpacity,
              '--dust-x1': dot.x1,
              '--dust-y1': dot.y1,
              '--dust-x2': dot.x2,
              '--dust-y2': dot.y2,
              '--dust-x3': dot.x3,
              '--dust-y3': dot.y3,
              '--dust-x4': dot.x4,
              '--dust-y4': dot.y4,
              '--dust-duration': dot.duration,
              '--dust-delay': dot.delay,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
