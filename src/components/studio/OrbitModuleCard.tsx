import { RuledExhibit, Slab, SlabCompartment } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';
import type { OrbitModuleManifest } from '@/features/studio/registry';

export type OrbitModulePresentation = 'compartment' | 'exhibit' | 'leaf';

/**
 * Single source for a module icon's colour. Every planned module shares one grey:
 * the accent is a module identity, and must never read as a status difference
 * between planned cards.
 */
export function getModuleIconColor(
  module: Pick<OrbitModuleManifest, 'status' | 'accentVar'>,
): string {
  return module.status === 'ready' ? `var(${module.accentVar})` : 'var(--color-muted)';
}

export interface OrbitModuleCardProps {
  module: OrbitModuleManifest;
  /** Required display context separating Panel Workbenches, Band III Exhibits, and /studio Catalog Cards. */
  presentation: OrbitModulePresentation;
  /** Two-digit chapter index ("01", "02", "03") used when `presentation="exhibit"`. */
  indexLabel?: string;
  /** Optional link target override (e.g. carrying the studio `?filter=` through a blueprint route). */
  linkTo?: string;
}

/**
 * Shared SSOT module presenter driven by `OrbitModuleManifest`.
 * All presentations render semantic native `<Link>` elements with zero hover positional shift.
 */
export function OrbitModuleCard({
  module,
  presentation,
  indexLabel = '01',
  linkTo,
}: OrbitModuleCardProps) {
  const { t } = useTranslation();
  const isReady = module.status === 'ready';
  const runtimeLabel = module.runtime === 'orbit_ai' ? t('studioRuntimeOrbitAI') : t('studioRuntimeCli');
  // J3: honest developer-roadmap wording for planned modules (never milestone-unlock copy).
  const statusLabel = isReady ? t('studioStatusReady') : t('studioStatusPlannedRoadmap');
  const actionLabel = isReady ? t('studioOpenModule') : t('studioPreviewBlueprint');
  const linkTarget = linkTo ?? module.route;

  if (presentation === 'exhibit') {
    return (
      <RuledExhibit
        to={linkTarget}
        testId={`orbit-module-card-${module.id}`}
        moduleStatus={module.status}
        indexLabel={indexLabel}
        title={t(module.titleKey)}
        description={t(module.descKey)}
        meta={
          <>
            <span>{runtimeLabel}</span>
            <span className="mx-1.5 opacity-45" aria-hidden="true">
              ·
            </span>
            <span className={isReady ? 'text-[var(--color-cyan)]' : undefined}>
              {statusLabel}
            </span>
          </>
        }
      />
    );
  }

  const body = (
    <>
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="li-wb-tag">
            {runtimeLabel}{' '}
            <span className="opacity-45" aria-hidden="true">
              ·
            </span>{' '}
            <span className={isReady ? 'text-[var(--color-cyan)]' : undefined}>
              {statusLabel}
            </span>
          </span>
          {presentation === 'leaf' && (
            <span
              className="material-symbols-outlined text-xl opacity-80"
              style={{ color: getModuleIconColor(module) }}
              aria-hidden="true"
            >
              {module.icon}
            </span>
          )}
        </div>
        <h3 className="li-wb-title">{t(module.titleKey)}</h3>
        <p className="li-wb-copy">{t(module.descKey)}</p>
      </div>

      <span className="li-wb-foot">
        <span>{actionLabel}</span>
        <span className="li-wb-arrow" aria-hidden="true">
          →
        </span>
      </span>
    </>
  );

  if (presentation === 'compartment') {
    return (
      <SlabCompartment
        to={linkTarget}
        testId={`orbit-module-card-${module.id}`}
        moduleStatus={module.status}
      >
        {body}
      </SlabCompartment>
    );
  }

  return (
    <Slab
      intent="leaf"
      to={linkTarget}
      testId={`orbit-module-card-${module.id}`}
      className="h-full"
      moduleStatus={module.status}
    >
      {body}
    </Slab>
  );
}
