import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  briefAPI,
  dashboardAPI,
  type DashboardResponse,
} from '@/lib/api-client';
import { getLocalCurrentMonth, shiftLocalMonth } from '@/app/routes/archives-contract';
import type { BriefData, BriefHeatmapData } from '@/api';
import type { NormalizedBriefView } from '@/lib/v1-contract';

const CURRENT_MONTH_STALE_MS = 30 * 1000;
const HISTORICAL_MONTH_STALE_MS = 5 * 60 * 1000;

function monthStaleTime(month: string): number {
  return month < getLocalCurrentMonth() ? HISTORICAL_MONTH_STALE_MS : CURRENT_MONTH_STALE_MS;
}

export const archivesDashboardKeys = {
  all: ['archives-dashboard'] as const,
  dashboard: (month: string, top: number) => ['archives-dashboard', month, top] as const,
  brief: (view: 'session' | 'day', date?: string) => ['archives-brief', view, date ?? 'today'] as const,
  heatmap: (month: string) => ['archives-brief', 'heatmap', month] as const,
};

/** Fetch one transient GUI dashboard projection for the selected local month. */
export function useArchivesDashboard(month: string, top = 5) {
  return useQuery<DashboardResponse>({
    queryKey: archivesDashboardKeys.dashboard(month, top),
    queryFn: () => dashboardAPI.getDashboard({ month, top }),
    staleTime: monthStaleTime(month),
    retry: false,
  });
}

/** Fetch single-call CLI v2.0.0 brief.v1 facts (On This Day, digest_status, recent_7_days). */
export function useArchivesBrief(view: 'session' | 'day' = 'day', date?: string) {
  return useQuery<{ raw: BriefData; view: NormalizedBriefView }>({
    queryKey: archivesDashboardKeys.brief(view, date),
    queryFn: () => briefAPI.get({ view, date }),
    staleTime: CURRENT_MONTH_STALE_MS,
    retry: 1,
    retryDelay: 800,
  });
}

/**
 * Fetch one month's heatmap via single CLI aggregate --unit day call (no fabricated zeros),
 * and quietly prefetch the previous month in the background once loaded so stepping
 * backward through calendar history renders instantaneously from memory cache.
 */
export function useArchivesHeatmap(month: string) {
  const queryClient = useQueryClient();
  const query = useQuery<BriefHeatmapData>({
    queryKey: archivesDashboardKeys.heatmap(month),
    queryFn: () => briefAPI.getHeatmap(month),
    staleTime: monthStaleTime(month),
    retry: false,
  });

  useEffect(() => {
    if (!query.isSuccess) return;
    const prevMonth = shiftLocalMonth(month, -1);
    void queryClient.prefetchQuery({
      queryKey: archivesDashboardKeys.heatmap(prevMonth),
      queryFn: () => briefAPI.getHeatmap(prevMonth),
      staleTime: HISTORICAL_MONTH_STALE_MS,
    });
  }, [month, query.isSuccess, queryClient]);

  return query;
}
