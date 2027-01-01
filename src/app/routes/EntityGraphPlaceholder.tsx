import { Link } from 'react-router';
import { GlassCard } from '@/components/celestial/GlassCard';
import { useTranslation } from '@/hooks/useTranslation';

/**
 * Lightweight placeholder for the Entity Graph surface.
 *
 * Interactive entity-graph visualization and editing are intentionally deferred
 * to a dedicated post-1.0 module so GUI 1.0 stays focused on capture, reading,
 * search, and AI+ handoff.
 */
export default function EntityGraphPlaceholder() {
  const { t } = useTranslation();

  return (
    <section
      className="py-4"
      aria-label={t('entityGraph')}
      data-testid="entity-graph-placeholder"
    >
      <GlassCard className="li-panel-card p-8 text-center" hoverable={false}>
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-white/10">
          <span
            className="material-symbols-outlined text-2xl"
            style={{ color: 'var(--color-lavender)' }}
            aria-hidden="true"
          >
            hub
          </span>
        </div>
        <p className="li-panel-kicker mb-2">{t('comingSoonLabel')}</p>
        <h2 className="li-panel-title mb-3 text-xl">{t('entityGraph')}</h2>
        <p className="mx-auto mb-6 max-w-md text-sm leading-relaxed text-[var(--color-secondary)]">
          {t('entityGraphSubtitle')}
        </p>
        <Link
          to="/archives"
          className="inline-flex items-center gap-2 rounded-full border border-white/10 px-4 py-2 text-xs uppercase tracking-wider text-[var(--color-cyan)] transition-colors hover:text-[var(--color-primary)]"
          style={{ fontFamily: 'var(--font-control)' }}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">arrow_back</span>
          <span>{t('archives')}</span>
        </Link>
      </GlassCard>
    </section>
  );
}
