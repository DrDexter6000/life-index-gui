import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useTranslation } from '@/hooks/useTranslation';

interface RouteBoundaryProps {
  children: ReactNode;
}

interface RouteBoundaryState {
  hasError: boolean;
  error?: Error;
}

/**
 * RouteBoundary — route-local error boundary around the Layout outlet.
 *
 * The router-level `RouteErrorBoundary` (App.tsx errorElement) replaces the
 * whole shell on failure; this boundary keeps the top navigation mounted and
 * offers an in-place「加载遇到问题 / 重试」recovery instead of a permanent
 * blank page when a lazy route chunk fails to load or a route throws.
 *
 * Recovery always reloads the page: React.lazy caches rejected dynamic-import
 * promises, so an in-place remount would rethrow immediately for stale chunks.
 */
export class RouteBoundary extends Component<RouteBoundaryProps, RouteBoundaryState> {
  state: RouteBoundaryState = { hasError: false };

  static getDerivedStateFromError(error: Error): RouteBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    if (import.meta.env.DEV) {
      console.error('RouteBoundary caught:', error, errorInfo);
    }
  }

  render() {
    if (this.state.hasError) {
      return <RouteBoundaryFallback error={this.state.error} />;
    }
    return this.props.children;
  }
}

function RouteBoundaryFallback({ error }: { error?: Error }) {
  const { t } = useTranslation();

  return (
    <div className="py-16 text-center" data-testid="route-boundary-fallback" role="alert">
      <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-coral)]" aria-hidden="true">
        error_outline
      </span>
      <p className="mb-2 text-sm text-[var(--color-primary)]" data-testid="route-boundary-title">
        {t('routeErrorTitle')}
      </p>
      <p className="mb-4 text-xs text-[var(--color-secondary)]">{t('checkNetwork')}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        data-testid="route-boundary-retry"
        className="cursor-pointer rounded-full px-5 py-2 text-xs font-medium transition-colors duration-300 hover:border-white/25 hover:text-[var(--color-primary)]"
        style={{
          background: 'transparent',
          color: 'var(--color-muted)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          fontFamily: 'var(--font-control)',
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
        }}
      >
        <span className="material-symbols-outlined mr-1.5 inline-block align-[-3px] text-base" aria-hidden="true">
          refresh
        </span>
        {t('retry')}
      </button>
      {error && import.meta.env.MODE === 'development' && (
        <pre className="mx-auto mt-6 max-w-[640px] overflow-auto whitespace-pre-wrap rounded-lg border border-white/[0.06] bg-[var(--color-ether-surface-ghost)] p-3 text-left text-xs text-[var(--color-muted)]">
          {error.message}
        </pre>
      )}
    </div>
  );
}
