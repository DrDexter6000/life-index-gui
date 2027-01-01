import { useMemo, useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { Slab } from '@/components/surface';
import { SlidingCapsuleTabs, type SlidingCapsuleOption } from '@/components/celestial/SlidingCapsuleTabs';
import { getModuleIconColor, OrbitModuleCard } from '@/components/studio/OrbitModuleCard';
import { useFlipGroup } from '@/hooks/useFlipGroup';
import { useTranslation } from '@/hooks/useTranslation';
import {
  getOrbitModuleById,
  getOrbitModulesByCategory,
  type OrbitModuleCategory,
} from '@/features/studio/registry';

type StudioFilter = 'all' | OrbitModuleCategory;

const isStudioFilter = (value: string | null): value is Exclude<StudioFilter, 'all'> =>
  value === 'experience' || value === 'workbench';

export default function OrbitStudio() {
  const { moduleId } = useParams<{ moduleId?: string }>();
  const { t, lang } = useTranslation();
  // F19: the category filter lives in the URL (`?filter=...`) so navigating into a
  // blueprint and back (or plain browser Back) restores the chosen filter.
  const [searchParams, setSearchParams] = useSearchParams();
  const gridRef = useRef<HTMLElement>(null);
  const filterParam = searchParams.get('filter');
  const filter: StudioFilter = isStudioFilter(filterParam) ? filterParam : 'all';

  const applyFilter = (next: StudioFilter) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'all') nextParams.delete('filter');
    else nextParams.set('filter', next);
    setSearchParams(nextParams);
  };

  const filterOptions = useMemo<SlidingCapsuleOption<StudioFilter>[]>(
    () => [
      { id: 'all', label: t('studioFilterAllCompact'), testId: 'studio-filter-all' },
      { id: 'experience', label: t('studioFilterExperiences'), testId: 'studio-filter-experience' },
      { id: 'workbench', label: t('studioFilterWorkbenches'), testId: 'studio-filter-workbench' },
    ],
    [t],
  );

  // Motion Prompt element 256 · pure-compositor FLIP reflow: the grid stays mounted
  // across filter changes and surviving cards slide to their new grid coordinates.
  useFlipGroup(gridRef, filter);

  if (moduleId) {
    return <OrbitModuleBlueprintView moduleId={moduleId} />;
  }

  const title = lang === 'en' ? t('studioTitleEn') : t('studioTitleCn');
  const modules = getOrbitModulesByCategory(filter);
  // Carry the active filter into studio blueprint routes so "Back to Studio" restores it.
  const moduleLink = (route: string) =>
    filter !== 'all' && route.startsWith('/studio') ? `${route}?filter=${filter}` : route;

  return (
    <div className="li-page-shell li-page-composition li-page-composition--dashboard" data-testid="orbit-studio-page">
      <div className="mb-4 flex items-center justify-between">
        <Link
          to="/archives"
          className="inline-flex items-center gap-1.5 text-xs uppercase tracking-widest text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)]"
          style={{ fontFamily: 'var(--font-control)' }}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">
            arrow_back
          </span>
          <span>{t('studioBackToPanel')}</span>
        </Link>
      </div>

      <section className="li-page-header" aria-label={title}>
        <h1 className="li-page-title" style={{ fontFamily: 'var(--font-divine)' }}>
          {title}
        </h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-[var(--color-secondary)]">
          {t('studioSubtitle')}
        </p>
      </section>

      <div className="mb-8 flex justify-center">
        <SlidingCapsuleTabs<StudioFilter>
          layoutId="studio-filter-pill"
          options={filterOptions}
          value={filter}
          onChange={applyFilter}
          ariaLabel={t('studioFilterLabel')}
          buttonClassName="whitespace-nowrap px-4 py-1.5 text-xs font-medium uppercase tracking-wider"
        />
      </div>

      <section
        ref={gridRef}
        aria-label={t('studioCatalogAria')}
        className={modules.length === 4 ? 'mb-10 grid grid-cols-1 gap-4 sm:grid-cols-2' : 'mb-10 li-auto-grid'}
        data-testid="orbit-studio-grid"
      >
        {modules.map((mod) => (
          <div key={mod.id} data-flip-id={mod.id}>
            <OrbitModuleCard module={mod} presentation="leaf" linkTo={moduleLink(mod.route)} />
          </div>
        ))}
      </section>
    </div>
  );
}

function OrbitModuleBlueprintView({ moduleId }: { moduleId: string }) {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const mod = getOrbitModuleById(moduleId);

  // F19: restore the filter the user arrived with when linking back to the catalog.
  const filterParam = searchParams.get('filter');
  const studioBackLink = isStudioFilter(filterParam) ? `/studio?filter=${filterParam}` : '/studio';

  if (!mod) {
    return (
      <section className="li-page-shell li-page-shell--viewport-fit" data-testid="orbit-module-not-found">
        <Slab intent="stage" className="li-workbench p-8 text-center">
          <h1 className="li-panel-title mb-3 text-xl">{t('studioModuleNotFoundTitle')}</h1>
          <p className="mx-auto mb-6 max-w-md text-sm text-[var(--color-secondary)]">
            {t('studioModuleNotFoundDesc')}
          </p>
          <Link
            to={studioBackLink}
            className="inline-flex w-56 items-center justify-center gap-2 rounded-full border border-white/10 px-4 py-2.5 text-xs uppercase tracking-wider text-[var(--color-cyan)] transition-colors duration-300 hover:text-[var(--color-primary)]"
            style={{ fontFamily: 'var(--font-control)' }}
          >
            <span className="material-symbols-outlined text-base" aria-hidden="true">
              arrow_back
            </span>
            <span>{t('studioBackToStudio')}</span>
          </Link>
        </Slab>
      </section>
    );
  }

  const runtimeLabel = mod.runtime === 'orbit_ai' ? t('studioRuntimeOrbitAI') : t('studioRuntimeCli');
  // J3: honest developer-roadmap wording — planned modules never imply an unlock milestone.
  const statusLabel = mod.status === 'ready' ? t('studioStatusReady') : t('studioStatusPlannedRoadmap');
  const hasOrbitGuideAction = mod.runtime === 'orbit_ai';

  return (
    <section
      className="li-page-shell li-page-shell--viewport-fit"
      aria-label={t(mod.titleKey)}
      data-testid={`orbit-module-blueprint-${mod.id}`}
    >
      <div className="li-workbench mb-4 flex items-center justify-between">
        <Link
          to={studioBackLink}
          className="inline-flex items-center gap-1.5 text-xs uppercase tracking-widest text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)]"
          style={{ fontFamily: 'var(--font-control)' }}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">
            arrow_back
          </span>
          <span>{t('studioBackToStudio')}</span>
        </Link>
        <Link
          to="/archives"
          className="inline-flex items-center gap-1 text-xs uppercase tracking-widest text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)]"
          style={{ fontFamily: 'var(--font-control)' }}
        >
          <span>{t('archives')}</span>
        </Link>
      </div>

      <Slab intent="stage" moduleStatus={mod.status} className="li-workbench p-8 text-center">
        <span
          className="material-symbols-outlined mb-4 inline-block text-3xl"
          style={{ color: getModuleIconColor(mod) }}
          aria-hidden="true"
        >
          {mod.icon}
        </span>

        <p
          className="mb-2 text-xs uppercase tracking-widest text-[var(--color-muted)]"
          style={{ fontFamily: 'var(--font-order)' }}
        >
          {runtimeLabel} · {statusLabel}
        </p>

        <h1 className="li-panel-title mb-3 text-xl" style={{ fontFamily: 'var(--font-divine)' }}>
          {t(mod.titleKey)}
        </h1>
        <p className="mx-auto mb-7 max-w-lg text-sm leading-relaxed text-[var(--color-secondary)]">
          {t(mod.endgameBriefKey)}
        </p>

        {mod.status === 'planned' && (
          <p
            data-testid="blueprint-planned-note"
            className="mx-auto -mt-4 mb-7 max-w-lg text-xs leading-relaxed text-[var(--color-muted)]"
          >
            {t('studioPlannedBlueprintNote')}
          </p>
        )}

        <div
          className={`mx-auto grid gap-3 ${
            hasOrbitGuideAction ? 'max-w-md grid-cols-1 sm:grid-cols-2' : 'max-w-xs grid-cols-1'
          }`}
          data-testid="blueprint-action-group"
        >
          <Link
            to={studioBackLink}
            className="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-full border border-white/10 px-4 py-2.5 text-xs uppercase tracking-wider text-[var(--color-primary)] transition-colors duration-300 hover:border-[var(--color-gold)]/40 hover:text-[var(--color-gold)]"
            style={{ fontFamily: 'var(--font-control)' }}
          >
            <span className="material-symbols-outlined text-base" aria-hidden="true">
              grid_view
            </span>
            <span>{t('studioBackToStudio')}</span>
          </Link>
          {hasOrbitGuideAction && (
            <Link
              to="/maintenance/host-agent"
              className="inline-flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--color-cyan)]/25 px-4 py-2.5 text-xs uppercase tracking-wider text-[var(--color-cyan)] transition-colors duration-300 hover:border-[var(--color-cyan)]/50 hover:text-[var(--color-primary)]"
              style={{ fontFamily: 'var(--font-control)' }}
            >
              <span>{t('orbitConnectGuideLink')}</span>
              <span className="material-symbols-outlined text-base" aria-hidden="true">
                chevron_right
              </span>
            </Link>
          )}
        </div>
      </Slab>
    </section>
  );
}
