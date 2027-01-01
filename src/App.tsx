import { Suspense } from 'react';
import {
  createBrowserRouter,
  Navigate,
  RouterProvider,
  type RouteObject,
} from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Layout } from './Layout';
import { ErrorBoundary, RouteErrorBoundary } from '@/components/celestial/ErrorBoundary';
import i18n from '@/i18n';
import { HostAgentStreamProvider } from '@/hooks/useHostAgent';
import { lazyRoute } from '@/lib/lazy-route';
import TheCore from '@/app/routes/TheCore';
import DiagnosticCenterLayout from '@/components/maintenance/DiagnosticCenterLayout';

// Lazy-loaded route pages for code splitting (with single-shot stale-chunk recovery)
const Recall = lazyRoute(() => import('@/app/routes/Recall'));
const Archives = lazyRoute(() => import('@/app/routes/Archives'));
const OrbitStudio = lazyRoute(() => import('@/app/routes/OrbitStudio'));
const JournalDetail = lazyRoute(() => import('@/app/routes/JournalDetail'));
const EmptyState = lazyRoute(() => import('@/app/routes/EmptyState'));
const HealthCenter = lazyRoute(() => import('@/app/routes/HealthCenter'));
const HostAgentGuide = lazyRoute(() => import('@/app/routes/HostAgentGuide'));
const EntityGraphPlaceholder = lazyRoute(() => import('@/app/routes/EntityGraphPlaceholder'));
const IndexDiagnostics = lazyRoute(() => import('@/app/routes/IndexDiagnostics'));
const IndexTreeDiagnostics = lazyRoute(() => import('@/app/routes/IndexTreeDiagnostics'));
const PublicLinkExchange = lazyRoute(() => import('@/app/routes/PublicLinkExchange'));
const DeletedEntries = lazyRoute(() => import('@/app/routes/DeletedEntries'));
const NotFound = lazyRoute(() => import('@/app/routes/NotFound'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30 * 1000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const appRoutes: RouteObject[] = [
  {
    element: <Layout />,
    errorElement: <RouteErrorBoundary />,
    children: [
      { path: '/', element: <TheCore /> },
      { path: '/home', element: <TheCore /> },
      { path: '/recall', element: <Recall /> },
      { path: '/archives', element: <Archives /> },
      { path: '/studio', element: <OrbitStudio /> },
      { path: '/studio/:moduleId', element: <OrbitStudio /> },
      { path: '/index-tree', element: <Navigate to="/recall" replace /> },

      // Unified Diagnostic Center
      {
        path: '/maintenance',
        element: <DiagnosticCenterLayout />,
        children: [
          { index: true, element: <Navigate to="/maintenance/health" replace /> },
          { path: 'health', element: <HealthCenter /> },
          { path: 'host-agent', element: <HostAgentGuide /> },
          { path: 'entities', element: <EntityGraphPlaceholder /> },
          { path: 'index', element: <IndexDiagnostics /> },
          { path: 'index-tree', element: <IndexTreeDiagnostics /> },
        ],
      },

      // Legacy redirect
      { path: '/entities', element: <Navigate to="/maintenance/entities" replace /> },

      {
        path: '/journal/*',
        element: (
          <ErrorBoundary>
            <JournalDetail />
          </ErrorBoundary>
        ),
      },
      { path: '/onboarding', element: <EmptyState /> },
      { path: '/deleted', element: <DeletedEntries /> },
      { path: '/link', element: <PublicLinkExchange /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(appRoutes);
}

const browserRouter = createAppRouter();
type AppRouter = ReturnType<typeof createAppRouter>;

export default function App({ router = browserRouter }: { router?: AppRouter } = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<div className="li-opening" data-testid="suspense-fallback">{i18n.t('openingApp')}</div>}>
        <HostAgentStreamProvider>
          <RouterProvider router={router} />
        </HostAgentStreamProvider>
      </Suspense>
    </QueryClientProvider>
  );
}
