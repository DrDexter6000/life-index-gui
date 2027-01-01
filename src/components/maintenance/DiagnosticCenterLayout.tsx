import { useMemo } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { SlidingCapsuleTabs, type SlidingCapsuleOption } from '@/components/celestial/SlidingCapsuleTabs';
import { useTranslation } from '@/hooks/useTranslation';

interface NavItem {
  path: string;
  labelKey: string;
  icon: string;
}

const NAV_ITEMS: NavItem[] = [
  { path: '/maintenance/health', labelKey: 'diagnosticNavHealth', icon: 'monitor_heart' },
  { path: '/maintenance/entities', labelKey: 'diagnosticNavEntities', icon: 'hub' },
  { path: '/maintenance/index', labelKey: 'diagnosticNavIndex', icon: 'manage_search' },
  { path: '/maintenance/index-tree', labelKey: 'diagnosticNavIndexTree', icon: 'account_tree' },
];

/**
 * DiagnosticCenterLayout — shared shell for the unified maintenance/diagnostics hub.
 *
 * Provides sub-navigation (the shared sliding capsule) and global refresh/retry
 * for all diagnostic pages. Child routes render through <Outlet>.
 */
export default function DiagnosticCenterLayout() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const activePath = location.pathname;
  const isHostAgentStandalone = activePath === '/maintenance/host-agent';

  function handleRefresh() {
    queryClient.invalidateQueries({ queryKey: ['health'] });
    queryClient.invalidateQueries({ queryKey: ['index-diagnostics'] });
    queryClient.invalidateQueries({ queryKey: ['entities'] });
    queryClient.invalidateQueries({ queryKey: ['index-tree'] });
    queryClient.invalidateQueries({ queryKey: ['maintenance'] });
  }

  // The same M1 sliding capsule as every other tab bar. Icons fold away below `sm`
  // so all four labels stay on one line on a 360px phone.
  const navOptions = useMemo<SlidingCapsuleOption<string>[]>(
    () =>
      NAV_ITEMS.map((item) => ({
        id: item.path,
        label: (
          <>
            <span className="material-symbols-outlined text-base max-sm:hidden" aria-hidden="true">
              {item.icon}
            </span>
            <span>{t(item.labelKey)}</span>
          </>
        ),
        testId: `diagnostic-nav-${item.labelKey}`,
      })),
    [t],
  );

  if (isHostAgentStandalone) {
    return (
      <div className="max-w-[900px] mx-auto px-6 pb-16">
        <div className="mb-4 flex items-center justify-between">
          <Link
            to="/archives"
            data-testid="diagnostic-back-to-panel"
            className="inline-flex items-center gap-1.5 text-xs uppercase tracking-widest text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)]"
            style={{ fontFamily: 'var(--font-control)' }}
          >
            <span className="material-symbols-outlined text-base" aria-hidden="true">arrow_back</span>
            <span>{t('studioBackToPanel')}</span>
          </Link>
        </div>
        <section className="mb-8 text-center" aria-label={t('hostAgentGuideTitle')}>
          <h1
            className="mb-2 text-[var(--text-display)] font-normal tracking-[0.06em] text-[var(--color-primary)]"
            style={{ fontFamily: 'var(--font-divine)' }}
          >
            {t('hostAgentGuideTitle')}
          </h1>
        </section>
        <Outlet />
      </div>
    );
  }

  return (
    <div className="max-w-[900px] mx-auto px-6">
      <div className="mb-4 flex items-center justify-between gap-3" data-testid="diagnostic-topbar">
        <Link
          to="/archives"
          data-testid="diagnostic-back-to-panel"
          className="inline-flex items-center gap-1.5 text-xs uppercase tracking-widest text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)]"
          style={{ fontFamily: 'var(--font-control)' }}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">arrow_back</span>
          <span>{t('studioBackToPanel')}</span>
        </Link>
        <button
          type="button"
          onClick={handleRefresh}
          data-testid="diagnostic-refresh-button"
          className="li-ghost-btn inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium max-sm:min-h-10"
          style={{ fontFamily: 'var(--font-control)', letterSpacing: '0.08em' }}
          title={t('healthRetry')}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">refresh</span>
          <span>{t('healthRetry')}</span>
        </button>
      </div>

      {/* Header */}
      <section className="text-center mb-6" aria-label={t('diagnosticCenter')}>
        <h1
          className="text-[var(--text-display)] font-normal tracking-[0.08em] text-[var(--color-primary)] mb-2"
          style={{ fontFamily: 'var(--font-divine)' }}
        >
          {t('diagnosticCenter')}
        </h1>
        <p className="text-[0.9375rem] text-[var(--color-secondary)]">
          {t('diagnosticCenterSubtitle')}
        </p>
      </section>

      {/* Sub-navigation: strictly the four diagnostic routes, on the shared sliding capsule. */}
      <nav
        className="mb-8 flex justify-center"
        aria-label={t('diagnosticCenter')}
        data-testid="diagnostic-subnav"
      >
        <SlidingCapsuleTabs
          layoutId="diagnostic-nav-pill"
          options={navOptions}
          value={activePath}
          onChange={(path) => navigate(path)}
          ariaLabel={t('diagnosticCenter')}
          buttonClassName="gap-1.5 whitespace-nowrap px-4 py-1.5 text-xs font-medium uppercase tracking-wider max-sm:px-2.5 max-sm:normal-case max-sm:tracking-normal"
        />
      </nav>

      {/* Child route content */}
      <Outlet />
    </div>
  );
}
