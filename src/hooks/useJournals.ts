import { useQuery, useMutation, useMutationState, useQueryClient, type MutationState } from '@tanstack/react-query';
import {
  captureAPI,
  digestAPI,
  journalAPI,
  dashboardAPI,
  healthAPI,
  indexDiagnosticsAPI,
  mediaAPI,
  systemAPI,
  type CreateFragmentRequest,
  type CreateJournalRequest,
  type DigestListParams,
  type DigestListResponse,
  type UpdateJournalRequest,
  type SearchParams,
  type SearchResponse,
} from '@/lib/api-client';
import type { DigestLinkRequest, JournalConfirmPayload } from '@/api';

// Query keys for cache management
export const journalKeys = {
  all: ['journals'] as const,
  lists: () => [...journalKeys.all, 'list'] as const,
  list: (filters: SearchParams) => [...journalKeys.lists(), filters] as const,
  deleted: () => [...journalKeys.all, 'deleted'] as const,
  deletedList: (params: { limit?: number; offset?: number }) =>
    [...journalKeys.deleted(), params] as const,
  details: () => [...journalKeys.all, 'detail'] as const,
  detail: (id: string, queryKeySuffix = '') =>
    queryKeySuffix
      ? ([...journalKeys.details(), id, queryKeySuffix] as const)
      : ([...journalKeys.details(), id] as const),
};

export const mediaKeys = {
  inspect: (relPath: string) => ['media', 'inspect', relPath] as const,
};

export const systemKeys = {
  handshake: () => ['system', 'handshake'] as const,
};

export const dashboardKeys = {
  all: ['dashboard'] as const,
  recent: (limit?: number) => [...dashboardKeys.all, 'recent', limit] as const,
};

/**
 * Hook for fetching recent journals
 */
export function useRecentJournals(limit?: number, options?: { staleTime?: number }) {
  return useQuery({
    queryKey: dashboardKeys.recent(limit),
    queryFn: () => dashboardAPI.getRecent(limit),
    staleTime: options?.staleTime ?? 30 * 1000,
    retry: 1,
  });
}

/**
 * Hook for fetching a single journal, fragment, or digest by route ID
 */
export function useJournal(id: string, searchParams?: URLSearchParams | null) {
  const kindSuffix = searchParams?.get('kind') === 'digest'
    ? `digest:${searchParams.get('date') ?? ''}`
    : '';
  return useQuery({
    queryKey: journalKeys.detail(id, kindSuffix),
    queryFn: () => journalAPI.getById(id, searchParams),
    enabled: !!id,
    staleTime: 60 * 1000, // 1 minute
    retry: (failureCount, error) => {
      const status =
        error instanceof Error && 'status' in error
          ? Number((error as { status?: number }).status ?? 0)
          : 0;
      if (status === 404) return false;
      return failureCount < 1;
    },
  });
}

/**
 * Hook for fetching all journals
 */
export function useJournals() {
  return useQuery({
    queryKey: journalKeys.lists(),
    queryFn: () => journalAPI.getAll(),
    staleTime: 30 * 1000,
    retry: 1,
  });
}

/**
 * "Load more" only raises `limit`: keep showing the rows already on screen
 * while the longer page loads. Any other change starts from a clean slate.
 */
function keepRowsWhenOnlyLimitChanged<TData>(params: { limit?: number }) {
  const signature = (value: unknown) => JSON.stringify({ ...(value as object), limit: undefined });
  return (previous: TData | undefined, previousQuery?: { queryKey: readonly unknown[] }) =>
    previousQuery && signature(previousQuery.queryKey.at(-1)) === signature(params)
      ? previous
      : undefined;
}

export const digestKeys = {
  all: ['digests'] as const,
  list: (params: DigestListParams) => [...digestKeys.all, 'list', params] as const,
};

export function useDigestList(params: DigestListParams = {}, enabled = true) {
  return useQuery({
    queryKey: digestKeys.list(params),
    queryFn: () => digestAPI.list(params),
    enabled,
    placeholderData: keepRowsWhenOnlyLimitChanged<DigestListResponse>(params),
    staleTime: 30 * 1000,
    retry: 1,
  });
}

/**
 * Hook for searching journals
 */
export function useJournalSearch(params: SearchParams, enabled = true) {
  const hasCriteria = Boolean(
    params.query?.length
    || params.dateStart
    || params.dateEnd
    || params.topics?.length
    || params.moods?.length
    || params.people?.length
    || params.entryKinds?.length
    || params.hasAttachments === true,
  );

  return useQuery({
    queryKey: journalKeys.list(params),
    queryFn: () => journalAPI.search(params),
    enabled: enabled && hasCriteria,
    placeholderData: keepRowsWhenOnlyLimitChanged<SearchResponse>(params),
    staleTime: 30 * 1000,
    retry: 1,
  });
}

/**
 * Hook for capturing a quick fragment (POST /api/v1/fragments)
 */
export function useCreateFragment() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateFragmentRequest) => captureAPI.createFragment(data),
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: journalKeys.lists() });
      queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
      queryClient.invalidateQueries({ queryKey: ['archives-brief'] });
      queryClient.invalidateQueries({ queryKey: healthKeys.check() });
    },
  });
}

/**
 * Hook for creating a new journal (POST /api/v1/journals)
 */
export function useCreateJournal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateJournalRequest) => journalAPI.create(data),
    retry: false,
    onSuccess: () => {
      // Invalidate relevant queries
      queryClient.invalidateQueries({ queryKey: journalKeys.lists() });
      queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
      queryClient.invalidateQueries({ queryKey: ['archives-brief'] });
      queryClient.invalidateQueries({ queryKey: healthKeys.check() });
    },
  });
}

/**
 * Hook for applying Save-First confirmation edits (POST /api/v1/journals/{id}/confirm)
 */
export function useConfirmJournal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: JournalConfirmPayload }) =>
      journalAPI.confirm(id, data),
    retry: false,
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: journalKeys.details() });
      queryClient.invalidateQueries({ queryKey: journalKeys.detail(variables.id) });
      queryClient.invalidateQueries({ queryKey: journalKeys.lists() });
    },
  });
}

/**
 * Hook for mutating digest related_entries with optimistic-concurrency guards (POST /api/v1/reader/digest/link)
 */
export function useLinkDigest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (body: DigestLinkRequest) => digestAPI.link(body),
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: journalKeys.details() });
    },
  });
}

/**
 * Hook for read-only EXIF inspection of one attachment (GET /api/v1/media/inspect/{path})
 */
export function useMediaInspect(relPath: string | null, enabled = false) {
  return useQuery({
    queryKey: mediaKeys.inspect(relPath ?? ''),
    queryFn: () => mediaAPI.inspect(relPath ?? ''),
    enabled: Boolean(relPath && enabled),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

/**
 * Hook for reader-first CLI v2.0.0 startup handshake (GET /api/v1/system/handshake)
 */
export function useSystemHandshake() {
  return useQuery({
    queryKey: systemKeys.handshake(),
    queryFn: () => systemAPI.getHandshake(),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

/** True only when the running CLI advertises ``journal delete`` in ``journal --help``. */
export function useCanDeleteJournal(): boolean {
  const { data } = useSystemHandshake();
  return data?.capabilities?.journal_delete === true;
}

/** Tri-state capability probe for routes that should wait for handshake before fetching `/deleted`. */
export function useDeleteCapability(): {
  supported: boolean;
  isLoading: boolean;
  isSettled: boolean;
} {
  const { data, isLoading, isFetched } = useSystemHandshake();
  return {
    supported: data?.capabilities?.journal_delete === true,
    isLoading,
    isSettled: !isLoading && (isFetched || data !== undefined),
  };
}

/** Paginated list of recoverable deleted journals and fragments. */
export function useDeletedJournals(
  params: { limit?: number; offset?: number } = {},
  enabled = true,
) {
  return useQuery({
    queryKey: journalKeys.deletedList(params),
    queryFn: () => journalAPI.listDeleted(params),
    enabled,
    staleTime: 15 * 1000,
    retry: 1,
  });
}

/**
 * Hook for updating a journal
 */
export function useUpdateJournal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateJournalRequest }) =>
      journalAPI.update(id, data),
    retry: false,
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: journalKeys.details() });
      queryClient.invalidateQueries({ queryKey: journalKeys.detail(variables.id) });
      queryClient.invalidateQueries({ queryKey: journalKeys.lists() });
      queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
      queryClient.invalidateQueries({ queryKey: ['archives-brief'] });
      queryClient.invalidateQueries({ queryKey: ['archives-dashboard'] });
    },
  });
}

/**
 * Read-only preview of what moving a journal or fragment to Deleted Entries affects.
 */
export function usePreviewDeleteJournal() {
  return useMutation({
    mutationFn: (id: string) => journalAPI.previewDelete(id),
    retry: false,
  });
}

/**
 * Move one journal or fragment into recoverable deleted storage (requires preview file_sha256).
 */
export function useDeleteJournal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, expectedSha256 }: { id: string; expectedSha256: string }) =>
      journalAPI.delete(id, expectedSha256),
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: journalKeys.lists() });
      queryClient.invalidateQueries({ queryKey: journalKeys.deleted() });
      // Mark other cached entries stale (e.g. referencing journals) without
      // immediately refetching the just-deleted active detail page into a 404.
      queryClient.invalidateQueries({ queryKey: journalKeys.details(), refetchType: 'inactive' });
      queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
      queryClient.invalidateQueries({ queryKey: ['archives-brief'] });
      queryClient.invalidateQueries({ queryKey: ['archives-dashboard'] });
      queryClient.invalidateQueries({ queryKey: healthKeys.check() });
      queryClient.invalidateQueries({ queryKey: ['index-tree'] });
    },
  });
}

/**
 * Restore one deleted journal or fragment byte-for-byte.
 */
export function useRestoreJournal() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, dryRun = false }: { id: string; dryRun?: boolean }) =>
      journalAPI.restore(id, dryRun),
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: journalKeys.lists() });
      queryClient.invalidateQueries({ queryKey: journalKeys.deleted() });
      // Mark cached detail pages stale without firing a duplicate refetch alongside
      // JournalDetail's own explicit refetch() right after restore.
      queryClient.invalidateQueries({ queryKey: journalKeys.details(), refetchType: 'inactive' });
      queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
      queryClient.invalidateQueries({ queryKey: ['archives-brief'] });
      queryClient.invalidateQueries({ queryKey: ['archives-dashboard'] });
      queryClient.invalidateQueries({ queryKey: healthKeys.check() });
      queryClient.invalidateQueries({ queryKey: ['index-tree'] });
    },
  });
}

// ── Health query keys and hooks (S2 — Health Center) ───────────────────────

export const healthKeys = {
  check: () => ['health', 'check'] as const,
  version: () => ['health', 'version'] as const,
  dataAudit: () => ['health', 'data-audit'] as const,
};

export const indexDiagnosticsKeys = {
  all: ['index-diagnostics'] as const,
  check: () => [...indexDiagnosticsKeys.all, 'check'] as const,
  verify: () => [...indexDiagnosticsKeys.all, 'verify'] as const,
  cacheDryRun: () => [...indexDiagnosticsKeys.all, 'cache-dry-run'] as const,
};

/**
 * Hook for fetching CLI health status.
 * Independent of journal/search queries — degradation does not block M1 flows.
 */
export function useHealthCheck() {
  return useQuery({
    queryKey: healthKeys.check(),
    queryFn: async ({ signal }) => {
      const controller = new AbortController();
      // Slow machines can take up to the backend's 30s CLI_HEALTH_TIMEOUT;
      // keep a 5s buffer so the backend returns its structured error/timeout
      // instead of the client cutting it off prematurely as unreachable.
      const timeout = globalThis.setTimeout(() => controller.abort(), 35000);
      signal.addEventListener('abort', () => controller.abort(), { once: true });

      try {
        return await healthAPI.getHealth({ signal: controller.signal });
      } finally {
        globalThis.clearTimeout(timeout);
      }
    },
    staleTime: 30 * 1000,
    retry: 1,
  });
}

/**
 * Hook for fetching GUI/CLI version compatibility metadata.
 */
export function useVersionCheck() {
  return useQuery({
    queryKey: healthKeys.version(),
    queryFn: () => healthAPI.getVersion(),
    staleTime: 60 * 1000,
    retry: 1,
  });
}

/**
 * Hook for fetching CLI data-audit diagnostics.
 * Read-only surface; anomalies are informational, not blocking.
 */
export function useDataAudit() {
  return useQuery({
    queryKey: healthKeys.dataAudit(),
    queryFn: () => healthAPI.getDataAudit(),
    staleTime: 60 * 1000,
    retry: 1,
  });
}

/**
 * Hook for fetching read-only CLI index health diagnostics.
 */
export function useIndexCheck() {
  return useQuery({
    queryKey: indexDiagnosticsKeys.check(),
    queryFn: () => indexDiagnosticsAPI.getIndexCheck(),
    staleTime: 60 * 1000,
    retry: 1,
  });
}

/**
 * Hook for fetching read-only CLI verify diagnostics.
 */
export function useIndexVerify() {
  return useQuery({
    queryKey: indexDiagnosticsKeys.verify(),
    queryFn: () => indexDiagnosticsAPI.getVerify(),
    staleTime: 60 * 1000,
    retry: 1,
  });
}

/**
 * Hook for fetching read-only cache dry-run metadata diagnostics.
 */
export function useIndexCacheDryRun() {
  return useQuery({
    queryKey: indexDiagnosticsKeys.cacheDryRun(),
    queryFn: () => indexDiagnosticsAPI.getCacheDryRun(),
    staleTime: 60 * 1000,
    retry: 1,
  });
}

const INDEX_REBUILD_KEY = ['index-rebuild'] as const;

/**
 * Desktop-only mutation to rebuild derived FTS + Index B projections.
 * Runs over the backend serialized write channel and refreshes all diagnostic caches.
 */
export function useIndexRebuild() {
  const queryClient = useQueryClient();

  const { mutate } = useMutation({
    mutationKey: INDEX_REBUILD_KEY,
    mutationFn: (rebuild: boolean = true) => indexDiagnosticsAPI.rebuild(rebuild),
    retry: false,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: healthKeys.check() });
      queryClient.invalidateQueries({ queryKey: healthKeys.dataAudit() });
      queryClient.invalidateQueries({ queryKey: indexDiagnosticsKeys.all });
      queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      queryClient.invalidateQueries({ queryKey: ['index-tree'] });
    },
  });
  // The newest run, including one started before leaving this page and coming back.
  const latest = useMutationState({
    filters: { mutationKey: INDEX_REBUILD_KEY },
    select: (mutation) => mutation.state as MutationState<
      Awaited<ReturnType<typeof indexDiagnosticsAPI.rebuild>>
    >,
  }).at(-1);

  return {
    mutate,
    isPending: latest?.status === 'pending',
    isError: latest?.status === 'error',
    data: latest?.data,
    error: latest?.error ?? null,
  };
}
