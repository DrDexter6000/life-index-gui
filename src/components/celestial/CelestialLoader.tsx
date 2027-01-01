import { useState, useEffect } from 'react';
import { useTranslation } from '@/hooks/useTranslation';

interface CelestialLoaderProps {
  size?: 'sm' | 'md' | 'lg';
  text?: string;
  /**
   * Enable tiered text escalation based on loading duration.
   * When true, text will change after 2s and 5s of loading.
   */
  tieredText?: boolean;
}

/**
 * Loading tier text messages based on duration
 * 0-2s: Initial message
 * 2-5s: Patience message
 * 5s+: Extended wait message
 */
const TIER_KEYS = {
  initial: 'loading',
  patience: 'stillLoading',
  extended: 'extendedLoading',
} as const;

const TRACK_SIZE_CLASS: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'li-loom-track--sm',
  md: 'li-loom-track--md',
  lg: 'li-loom-track--lg',
};

/**
 * CelestialLoader — L2 Luminous Loom Thread global async loader.
 *
 * Sister primitive of the M1 Star-Loom Beam Track: a fine horizontal rail with
 * a warm-gold-to-cyan shuttle sliding via pure compositor `transform` (0 Paint/s,
 * reduced-motion static calm fallback). Shared across all unstructured async waits.
 */
export function CelestialLoader({ size = 'md', text, tieredText = false }: CelestialLoaderProps) {
  const { t } = useTranslation();
  const [tier, setTier] = useState<'initial' | 'patience' | 'extended'>('initial');

  useEffect(() => {
    if (!tieredText) return;

    const patienceTimer = setTimeout(() => {
      setTier('patience');
    }, 2000);

    const extendedTimer = setTimeout(() => {
      setTier('extended');
    }, 5000);

    return () => {
      clearTimeout(patienceTimer);
      clearTimeout(extendedTimer);
    };
  }, [tieredText]);

  const displayText = text ?? (tieredText ? t(TIER_KEYS[tier]) : undefined);

  return (
    <div
      className="li-loom-loader flex flex-col items-center justify-center gap-3.5"
      data-testid="celestial-loader"
      data-loader-size={size}
    >
      <div className="li-loom-rails" aria-hidden="true">
        <div className={`li-loom-track ${TRACK_SIZE_CLASS[size]}`}>
          <span className="li-loom-shuttle" />
        </div>
        <span className="li-loom-echo" />
      </div>

      {displayText && (
        <p
          className="text-xs tracking-[0.08em] text-[var(--color-secondary)]"
          style={{ fontFamily: 'var(--font-order)' }}
          role="status"
        >
          {displayText}
        </p>
      )}
    </div>
  );
}

/**
 * PageLoader — Full page loading state using L2 Luminous Loom Thread.
 * Uses tiered text escalation by default.
 */
export function PageLoader({ text, tieredText = true }: { text?: string; tieredText?: boolean }) {
  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      <CelestialLoader size="lg" text={text} tieredText={tieredText} />
    </div>
  );
}

/**
 * SuspenseFallback — React Suspense fallback component.
 */
export function SuspenseFallback() {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen flex items-center justify-center">
      <CelestialLoader size="lg" text={t('extendedLoading')} tieredText={true} />
    </div>
  );
}
