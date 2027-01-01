import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, useState, type ReactNode } from 'react';
import {
  useMaintenanceAudit,
  useMaintenancePlan,
  useMaintenanceDryRun,
  useMaintenanceRepairApply,
  maintenanceKeys,
} from '@/hooks/useMaintenanceRepair';

// ── Helpers ───────────────────────────────────────────────────────────────

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      children,
    );
  };
}

function mockFetchSuccess(data: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () => Promise.resolve({ ok: true, data, error: null }),
  } as Response;
}

function mockFetchEnvelope(envelope: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () => Promise.resolve(envelope),
  } as Response;
}

// ── Query key stability tests ─────────────────────────────────────────────

describe('maintenanceKeys stability', () => {
  it('maintenanceKeys.audit returns stable key', () => {
    const key1 = maintenanceKeys.audit();
    const key2 = maintenanceKeys.audit();
    expect(key1).toEqual(key2);
    expect(key1).toEqual(['maintenance', 'audit']);
  });

  it('maintenanceKeys.audit with domain returns parametrized key', () => {
    const key = maintenanceKeys.audit('index');
    expect(key).toEqual(['maintenance', 'audit', 'index']);
  });

  it('maintenanceKeys.audit with undefined domain returns base key', () => {
    const key = maintenanceKeys.audit(undefined);
    expect(key).toEqual(['maintenance', 'audit']);
  });

  it('maintenanceKeys.plan returns id-parametrized key', () => {
    const key = maintenanceKeys.plan('issue-1');
    expect(key).toEqual(['maintenance', 'plan', 'issue-1']);
  });

  it('maintenanceKeys.plan with different ids produces different keys', () => {
    const key1 = maintenanceKeys.plan('issue-1');
    const key2 = maintenanceKeys.plan('issue-2');
    expect(key1).not.toEqual(key2);
  });

  it('maintenanceKeys.dryRun returns id-parametrized key', () => {
    const key = maintenanceKeys.dryRun('issue-1');
    expect(key).toEqual(['maintenance', 'dry-run', 'issue-1']);
  });

  it('maintenanceKeys.apply returns stable key', () => {
    const key = maintenanceKeys.apply();
    expect(key).toEqual(['maintenance', 'apply']);
  });
});

// ── useMaintenanceAudit hook tests ────────────────────────────────────────

describe('useMaintenanceAudit', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches audit data on mount', async () => {
    const auditResponse = {
      schema_version: 'm33.maintenance_audit.v0',
      issues: [
        { id: 'issue-1', severity: 'warning', domain: 'index', description: 'Stale index' },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess(auditResponse) as Response;
    });

    const { result } = renderHook(() => useMaintenanceAudit(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.issues).toHaveLength(1);
  });

  it('fetches audit with domain filter', async () => {
    let capturedUrl = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      capturedUrl = url as string;
      return mockFetchSuccess({
        schema_version: 'm33.maintenance_audit.v0',
        issues: [],
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenanceAudit('index'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(capturedUrl).toContain('domain=index');
  });
});

// ── useMaintenancePlan hook tests ─────────────────────────────────────────

describe('useMaintenancePlan', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('is disabled when issueId is undefined', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess({
        schema_version: 'm33.maintenance_plan.v0',
        issue_id: 'x',
        repairable: false,
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenancePlan(undefined), {
      wrapper: createWrapper(),
    });

    expect(result.current.fetchStatus).toBe('idle');
  });

  it('fetches plan when issueId is provided', async () => {
    const planResponse = {
      schema_version: 'm33.maintenance_plan.v0',
      issue_id: 'plan-hook-1',
      repairable: true,
      path: 'Journals/2026/test.md',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess(planResponse) as Response;
    });

    const { result } = renderHook(() => useMaintenancePlan('plan-hook-1'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.repairable).toBe(true);
  });
});

// ── useMaintenanceDryRun hook tests ───────────────────────────────────────

describe('useMaintenanceDryRun', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('is disabled when issueId is undefined', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess({
        schema_version: 'm33.maintenance_repair.v0',
        issue_id: 'x',
        dry_run: true,
        applied: false,
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenanceDryRun(undefined), {
      wrapper: createWrapper(),
    });

    expect(result.current.fetchStatus).toBe('idle');
  });

  it('fetches dry-run when issueId is provided', async () => {
    const dryRunResponse = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'dry-hook-1',
      dry_run: true,
      planned_paths: ['Journals/2026/test.md'],
      changed_paths: [],
      applied: false,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess(dryRunResponse) as Response;
    });

    const { result } = renderHook(() => useMaintenanceDryRun('dry-hook-1'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.dry_run).toBe(true);
    expect(result.current.data?.planned_paths).toEqual(['Journals/2026/test.md']);
  });

  it('surfaces the backend dry-run proof and the explicit success flag', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess({
        schema_version: 'm33.maintenance_repair.v0',
        issue_id: 'dry-hook-proof',
        success: true,
        dry_run: true,
        planned_paths: ['Journals/2026/test.md'],
        changed_paths: [],
        applied: false,
        error: null,
        dry_run_proof: 'opaque-proof-token',
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenanceDryRun('dry-hook-proof'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.success).toBe(true);
    expect(result.current.data?.dry_run_proof).toBe('opaque-proof-token');
  });

  it('returns a structured CLI dry-run failure as data with success=false, never as an error', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess({
        schema_version: 'm33.maintenance_repair.v0',
        issue_id: 'dry-hook-fail',
        success: false,
        dry_run: true,
        applied: false,
        error: { code: 'E0701', message: 'issue not found' },
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenanceDryRun('dry-hook-fail'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.success).toBe(false);
    expect(result.current.data?.dry_run_proof).toBeUndefined();
    expect(result.current.data?.error).toEqual({ code: 'E0701', message: 'issue not found' });
  });

  it('rejects with the CLI code when the dry-run is an adapter fallback without structural fields', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchSuccess({
        success: false,
        error: 'maintenance-repair-dry-run-unavailable',
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenanceDryRun('dry-hook-unavailable'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ code: 'maintenance-repair-dry-run-unavailable' });
  });
});

// ── useMaintenanceRepairApply hook tests ──────────────────────────────────

describe('useMaintenanceRepairApply', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('is a mutation that calls maintenanceAPI.repairApply with confirmed=true and the dry-run proof', async () => {
    const applyResponse = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'apply-hook-1',
      success: true,
      dry_run: false,
      planned_paths: ['Journals/2026/test.md'],
      changed_paths: ['Journals/2026/test.md'],
      applied: true,
      error: null,
    };

    let capturedBody: unknown = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, opts) => {
      capturedBody = opts?.body ? JSON.parse(opts?.body as string) : null;
      return mockFetchSuccess(applyResponse) as Response;
    });

    const { result } = renderHook(() => useMaintenanceRepairApply(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      result.current.mutate({ issueId: 'apply-hook-1', confirmed: true, dryRunProof: 'proof-hook-1' });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const body = capturedBody as Record<string, unknown>;
    expect(body).toEqual({ issueId: 'apply-hook-1', confirmed: true, dryRunProof: 'proof-hook-1' });
    expect(result.current.data?.applied).toBe(true);
  });

  it('must not accept confirmed: false — type system enforces true', async () => {
    // This test verifies the hook's mutation function signature.
    // The type system enforces confirmed must be true.
    // At runtime, we verify the body always contains confirmed: true.
    const applyResponse = {
      schema_version: 'm33.maintenance_repair.v0',
      issue_id: 'apply-hook-2',
      dry_run: false,
      planned_paths: [],
      changed_paths: [],
      applied: true,
    };

    let capturedBody: unknown = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, opts) => {
      capturedBody = opts?.body ? JSON.parse(opts?.body as string) : null;
      return mockFetchSuccess(applyResponse) as Response;
    });

    const { result } = renderHook(() => useMaintenanceRepairApply(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      result.current.mutate({ issueId: 'apply-hook-2', confirmed: true, dryRunProof: 'proof-hook-2' });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const body = capturedBody as Record<string, unknown>;
    expect(body.confirmed).toBe(true);
  });

  it('rejects with APIClientError DRY_RUN_PROOF_REQUIRED when the backend rejects the proof', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchEnvelope({
        ok: false,
        data: null,
        error: {
          code: 'DRY_RUN_PROOF_REQUIRED',
          message: 'A verified successful dry-run proof for this issue is required before applying repair.',
        },
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenanceRepairApply(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      result.current.mutate({ issueId: 'apply-hook-3', confirmed: true, dryRunProof: 'spent-proof' });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({
      code: 'DRY_RUN_PROOF_REQUIRED',
      name: 'APIClientError',
    });
    expect(result.current.data).toBeUndefined();
  });

  it('rejects with the CLI error code when apply returns a structured CLI failure envelope', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return mockFetchEnvelope({
        ok: false,
        data: null,
        error: {
          code: 'E0702',
          message: 'target busy',
          details: { applied: false },
        },
      }) as Response;
    });

    const { result } = renderHook(() => useMaintenanceRepairApply(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      result.current.mutate({ issueId: 'apply-hook-4', confirmed: true, dryRunProof: 'proof-hook-4' });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ code: 'E0702', message: 'target busy' });
  });
});

// ── Ephemeral single-use dry-run proof (real QueryClient cache) ────────────

/** A verified dry-run entry as the backend returns it, carrying its single-use proof. */
function verifiedDryRunEntry(issueId: string, proof: string) {
  return {
    schema_version: 'm33.maintenance_repair.v0',
    issue_id: issueId,
    success: true,
    dry_run: true,
    planned_paths: ['INDEX.md'],
    changed_paths: [],
    applied: false,
    error: null,
    dry_run_proof: proof,
  };
}

describe('useMaintenanceDryRun cache ephemerality', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('is configured so a dry-run result is never served from cache (staleTime 0, gcTime 0)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    let proofCounter = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      proofCounter += 1;
      return mockFetchSuccess(verifiedDryRunEntry('ephemeral-1', `proof-${proofCounter}`)) as Response;
    });

    const { result, rerender, unmount } = renderHook(
      ({ issueId }: { issueId: string | undefined }) => useMaintenanceDryRun(issueId),
      { wrapper: Wrapper, initialProps: { issueId: 'ephemeral-1' } },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.dry_run_proof).toBe('proof-1');
    expect(fetch).toHaveBeenCalledTimes(1);

    // Leaving the issue and coming back must fetch a fresh proof rather than
    // reuse the earlier one (the default 30s staleTime would have served it).
    rerender({ issueId: undefined });
    rerender({ issueId: 'ephemeral-1' });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.data?.dry_run_proof).toBe('proof-2'));

    // As soon as the observer unmounts, the entry is gone from the cache.
    unmount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(queryClient.getQueryState(maintenanceKeys.dryRun('ephemeral-1'))).toBeUndefined();
  });

  it('never carries issue A\'s proof over to issue B or back', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const served: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const issueId = decodeURIComponent((url as string).split('issueId=')[1] ?? '');
      served.push(issueId);
      return mockFetchSuccess(verifiedDryRunEntry(issueId, `proof-for-${issueId}-${served.length}`)) as Response;
    });

    const { result, rerender } = renderHook(
      ({ issueId }: { issueId: string | undefined }) => useMaintenanceDryRun(issueId),
      { wrapper: Wrapper, initialProps: { issueId: 'issue-A' } },
    );

    await waitFor(() => expect(result.current.data?.issue_id).toBe('issue-A'));
    rerender({ issueId: 'issue-B' });
    await waitFor(() => expect(result.current.data?.issue_id).toBe('issue-B'));
    expect(result.current.data?.dry_run_proof).toBe('proof-for-issue-B-2');

    rerender({ issueId: 'issue-A' });
    await waitFor(() => expect(result.current.data?.issue_id).toBe('issue-A'));
    // A fresh request for A — not the cached proof from before the switch.
    expect(result.current.data?.dry_run_proof).toBe('proof-for-issue-A-3');
    expect(served).toEqual(['issue-A', 'issue-B', 'issue-A']);
    expect(queryClient.getQueryState(maintenanceKeys.dryRun('issue-B'))).toBeUndefined();
  });
});

describe('useMaintenanceRepairApply clears the spent dry-run proof', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function setupWithPrimedCache() {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    // Prime the dry-run cache directly (no observer mounted, so nothing refetches).
    queryClient.setQueryData(maintenanceKeys.dryRun('spent-1'), verifiedDryRunEntry('spent-1', 'spent-proof'));
    queryClient.setQueryData(maintenanceKeys.dryRun('other-2'), verifiedDryRunEntry('other-2', 'other-proof'));
    const Wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    return { queryClient, Wrapper };
  }

  it('removes the issue\'s dry-run entry from the cache after a successful apply', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      mockFetchSuccess({
        schema_version: 'm33.maintenance_repair.v0',
        issue_id: 'spent-1',
        success: true,
        dry_run: false,
        planned_paths: [],
        changed_paths: ['INDEX.md'],
        applied: true,
        error: null,
      }) as Response,
    );
    const { queryClient, Wrapper } = setupWithPrimedCache();
    expect(queryClient.getQueryData(maintenanceKeys.dryRun('spent-1'))).toMatchObject({ dry_run_proof: 'spent-proof' });

    const { result } = renderHook(() => useMaintenanceRepairApply(), { wrapper: Wrapper });
    await act(async () => {
      result.current.mutate({ issueId: 'spent-1', confirmed: true, dryRunProof: 'spent-proof' });
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    // The spent proof is gone; another issue's entry is untouched.
    expect(queryClient.getQueryState(maintenanceKeys.dryRun('spent-1'))).toBeUndefined();
    expect(queryClient.getQueryData(maintenanceKeys.dryRun('other-2'))).toMatchObject({
      dry_run_proof: 'other-proof',
    });
  });

  it('removes the issue\'s dry-run entry from the cache after a failed apply', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      mockFetchEnvelope({
        ok: false,
        data: null,
        error: {
          code: 'DRY_RUN_PROOF_REQUIRED',
          message: 'A verified successful dry-run proof for this issue is required before applying repair.',
        },
      }) as Response,
    );
    const { queryClient, Wrapper } = setupWithPrimedCache();

    const { result } = renderHook(() => useMaintenanceRepairApply(), { wrapper: Wrapper });
    await act(async () => {
      result.current.mutate({ issueId: 'spent-1', confirmed: true, dryRunProof: 'spent-proof' });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(queryClient.getQueryState(maintenanceKeys.dryRun('spent-1'))).toBeUndefined();
    expect(queryClient.getQueryData(maintenanceKeys.dryRun('other-2'))).toMatchObject({
      dry_run_proof: 'other-proof',
    });
  });

  it('leaves no proof behind after an apply once the consumer releases the dry-run observer on settle', async () => {
    // Mirrors IndexDiagnostics exactly: the observer for the spent proof is
    // released in the mutate-level onSettled (the same React batch as the
    // hook's cache removal), so React Query never refetches a fresh proof.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    let dryRunCalls = 0;
    let resolveApply: (value: Response) => void = () => undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if ((url as string).includes('/repair/dry-run')) {
        dryRunCalls += 1;
        return mockFetchSuccess(verifiedDryRunEntry('mounted-1', `proof-${dryRunCalls}`)) as Response;
      }
      return new Promise<Response>((resolve) => {
        resolveApply = resolve;
      });
    });

    interface HarnessApi {
      dryRunProof: string | undefined;
      applyPending: boolean;
      applySucceeded: boolean;
      run: () => void;
    }
    let api: HarnessApi | undefined;
    function Harness() {
      const [dryRunIssueId, setDryRunIssueId] = useState<string | undefined>('mounted-1');
      const dryRun = useMaintenanceDryRun(dryRunIssueId);
      const apply = useMaintenanceRepairApply();
      api = {
        dryRunProof: dryRun.data?.dry_run_proof,
        applyPending: apply.isPending,
        applySucceeded: apply.isSuccess,
        run: () =>
          apply.mutate(
            { issueId: 'mounted-1', confirmed: true, dryRunProof: 'proof-1' },
            { onSettled: () => setDryRunIssueId(undefined) },
          ),
      };
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(api?.dryRunProof).toBe('proof-1'));
    expect(dryRunCalls).toBe(1);

    act(() => api?.run());
    await waitFor(() => expect(api?.applyPending).toBe(true));

    await act(async () => {
      resolveApply(
        mockFetchSuccess({
          schema_version: 'm33.maintenance_repair.v0',
          issue_id: 'mounted-1',
          success: true,
          dry_run: false,
          planned_paths: [],
          changed_paths: ['INDEX.md'],
          applied: true,
          error: null,
        }) as Response,
      );
    });
    await waitFor(() => expect(api?.applySucceeded).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // No automatic dry-run refetch, no proof on screen, no entry in the cache.
    expect(dryRunCalls).toBe(1);
    expect(api?.dryRunProof).toBeUndefined();
    expect(queryClient.getQueryState(maintenanceKeys.dryRun('mounted-1'))).toBeUndefined();
  });
});
