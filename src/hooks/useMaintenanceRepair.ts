import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { maintenanceAPI, type MaintenanceRepairApplyRequest } from '@/lib/api-client';

// ── Maintenance query keys ─────────────────────────────────────────────────

export const maintenanceKeys = {
  all: ['maintenance'] as const,
  audit: (domain?: string) =>
    domain
      ? [...maintenanceKeys.all, 'audit', domain] as const
      : [...maintenanceKeys.all, 'audit'] as const,
  plan: (issueId: string) => [...maintenanceKeys.all, 'plan', issueId] as const,
  dryRun: (issueId: string) => [...maintenanceKeys.all, 'dry-run', issueId] as const,
  apply: () => [...maintenanceKeys.all, 'apply'] as const,
};

// ── Maintenance hooks ──────────────────────────────────────────────────────

/**
 * Hook for fetching maintenance audit diagnostics.
 * Optionally filter by domain (e.g. 'index', 'entities').
 */
export function useMaintenanceAudit(domain?: string) {
  return useQuery({
    queryKey: maintenanceKeys.audit(domain),
    queryFn: () => maintenanceAPI.getAudit(domain),
  });
}

/**
 * Hook for fetching a repair plan for a specific issue.
 * Disabled when no issueId is selected.
 */
export function useMaintenancePlan(issueId: string | undefined) {
  return useQuery({
    queryKey: maintenanceKeys.plan(issueId ?? ''),
    queryFn: () => maintenanceAPI.getPlan(issueId!),
    enabled: !!issueId,
  });
}

/**
 * Hook for fetching a dry-run repair preview for a specific issue.
 * Disabled when no issueId is selected.
 *
 * A dry-run result carries a single-use backend proof, so it must never be
 * served from the default cache: `staleTime: 0` forces a fresh request on
 * every mount (switching issues and back never reuses an older preview) and
 * `gcTime: 0` drops the entry as soon as the observer unmounts.
 */
export function useMaintenanceDryRun(issueId: string | undefined) {
  return useQuery({
    queryKey: maintenanceKeys.dryRun(issueId ?? ''),
    queryFn: () => maintenanceAPI.repairDryRun(issueId!),
    enabled: !!issueId,
    staleTime: 0,
    gcTime: 0,
  });
}

/**
 * Hook for applying a confirmed maintenance repair.
 * Mutation — must be called with { issueId, confirmed: true, dryRunProof }.
 * The type signature enforces confirmed must be true (not boolean) and that a
 * dry-run proof is always presented; the backend consumes it single-use.
 * A backend/CLI rejection rejects with an APIClientError (code + message).
 *
 * When the apply settles (success OR error) the dry-run entry for that issue
 * is removed from the cache: the proof it carried is spent, so a stale or
 * failed preview is never left behind to be reused or re-rendered as valid.
 * The post-apply invalidation deliberately skips dry-run entries: a proof is
 * minted only by an explicit dry-run, never refreshed on its own.
 */
export function useMaintenanceRepairApply() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (req: MaintenanceRepairApplyRequest) =>
      maintenanceAPI.repairApply(req),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: maintenanceKeys.all,
        predicate: (query) => query.queryKey[1] !== 'dry-run',
      });
    },
    onSettled: (_data, _error, variables) => {
      queryClient.removeQueries({ queryKey: maintenanceKeys.dryRun(variables.issueId) });
    },
  });
}
