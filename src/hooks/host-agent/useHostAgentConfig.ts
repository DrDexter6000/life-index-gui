/**
 * Server state of the Host Agent guide (/maintenance/host-agent): every read,
 * every write, and which reads each write makes stale.
 */
import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import {
  getAskHealth,
  getOrbitCompanionConfig,
  getSystemConfig,
  getV1RemoteChannels,
  postV1RemotePair,
  postV1RemoteRevoke,
  putOrbitCompanionConfig,
  putSystemConfig,
  resetOrbitConversations,
  type AskHealthData,
  type OrbitCompanionConfig,
  type OrbitConfigRelayRequest,
  type RemoteChannelsData,
  type RemotePairRequest,
  type SystemConfigData,
} from '@/api';
import { isPublicLinkAuthBlocked } from '@/components/host-agent/host-agent-guide-shared';
import { hostAgentKeys } from '@/hooks/useHostAgent';
import { useTranslation } from '@/hooks/useTranslation';

/**
 * Its own root: `hostAgentKeys.health()` caches the adapted health shape, these
 * cache the raw API answers.
 */
export const hostAgentConfigKeys = {
  all: ['host-agent-config'] as const,
  health: () => [...hostAgentConfigKeys.all, 'health'] as const,
  systemConfig: () => [...hostAgentConfigKeys.all, 'system-config'] as const,
  saveHostUrl: () => [...hostAgentConfigKeys.all, 'save-host-url'] as const,
  orbitMutation: () => [...hostAgentConfigKeys.all, 'orbit-mutation'] as const,
  orbitConfig: (hostUrl?: string | null) => (
    hostUrl === undefined
      ? ([...hostAgentConfigKeys.all, 'orbit-config'] as const)
      : ([...hostAgentConfigKeys.all, 'orbit-config', hostUrl ?? ''] as const)
  ),
  remoteChannels: () => [...hostAgentConfigKeys.all, 'remote-channels'] as const,
};

/** The backend is local, so it stays reachable when the browser reports offline. */
const LIVE_MUTATION = { gcTime: 0, retry: false, networkMode: 'always' } as const;

/**
 * The page shows live machine state: read on every visit, keep nothing after
 * leaving, never retry, never refetch behind the user's back.
 */
const LIVE_QUERY = {
  ...LIVE_MUTATION,
  staleTime: 0,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

/** A request still in flight was asked before the write, so drop it and ask again. */
async function refetchAfterWrite(queryClient: QueryClient, queryKey: QueryKey): Promise<void> {
  await queryClient.cancelQueries({ queryKey, exact: true });
  await queryClient.invalidateQueries({ queryKey, exact: true });
}

/** Probe the runtime again after a write. Null means this probe failed. */
async function reprobeHealth(queryClient: QueryClient): Promise<AskHealthData | null> {
  // The AI+ capability shown elsewhere (top bar, Recall, editor) is stale too.
  void refetchAfterWrite(queryClient, hostAgentKeys.health());
  const queryKey = hostAgentConfigKeys.health();
  await refetchAfterWrite(queryClient, queryKey);
  const state = queryClient.getQueryState<AskHealthData>(queryKey);
  return state?.error ? null : (state?.data ?? null);
}

// ── Reads ──────────────────────────────────────────────────────────────────

export function useAskHealthQuery() {
  return useQuery({
    ...LIVE_QUERY,
    queryKey: hostAgentConfigKeys.health(),
    queryFn: () => getAskHealth(),
  });
}

/** `null` data: this listener may not read or change the system config. */
export function useSystemConfigQuery() {
  return useQuery<SystemConfigData | null>({
    ...LIVE_QUERY,
    queryKey: hostAgentConfigKeys.systemConfig(),
    queryFn: async () => {
      try {
        return await getSystemConfig();
      } catch (error) {
        if (isPublicLinkAuthBlocked(error)) return null;
        throw error;
      }
    },
  });
}

async function fetchOrbitCompanionConfigOrNull(
  hostUrl?: string,
): Promise<OrbitCompanionConfig | null> {
  try {
    return await getOrbitCompanionConfig(hostUrl || undefined);
  } catch {
    // External third-party harnesses do not expose /config — hide the built-in form quietly.
    return null;
  }
}

/** `null` data: the connected runtime has no model settings to show. */
export function useOrbitCompanionConfigQuery(enabled: boolean, hostUrl = '') {
  return useQuery<OrbitCompanionConfig | null>({
    ...LIVE_QUERY,
    queryKey: hostAgentConfigKeys.orbitConfig(hostUrl),
    queryFn: () => fetchOrbitCompanionConfigOrNull(hostUrl),
    enabled,
  });
}

export interface RemoteChannelsSnapshot {
  /** The last channels read; kept when a later request is blocked. */
  channels: RemoteChannelsData | null;
  /** This listener may not pair or revoke. */
  blocked: boolean;
}

export function useRemoteChannelsQuery() {
  const queryClient = useQueryClient();
  const queryKey = hostAgentConfigKeys.remoteChannels();
  return useQuery<RemoteChannelsSnapshot>({
    ...LIVE_QUERY,
    queryKey,
    queryFn: async () => {
      // Read after the request: a blocked pair or revoke may have landed meanwhile.
      const last = () => queryClient.getQueryData<RemoteChannelsSnapshot>(queryKey);
      try {
        const channels = await getV1RemoteChannels();
        return { channels, blocked: last()?.blocked ?? false };
      } catch (error) {
        if (!isPublicLinkAuthBlocked(error)) throw error;
        return { channels: last()?.channels ?? null, blocked: true };
      }
    },
  });
}

/** Stable identity: the pairing expiry timer depends on it. */
export function useRefreshRemoteChannels() {
  const queryClient = useQueryClient();
  return useCallback(
    () => refetchAfterWrite(queryClient, hostAgentConfigKeys.remoteChannels()),
    [queryClient],
  );
}

// ── Writes ─────────────────────────────────────────────────────────────────

export interface HostAgentUrlChange {
  /** `null` clears the saved address. */
  hostAgentUrl: string | null;
  builtinReconnect?: boolean;
}

function assertNotMutating(queryClient: QueryClient, mutationKey: QueryKey, message: string): void {
  if (queryClient.isMutating({ mutationKey }) > 0) {
    throw new Error(message);
  }
}

/**
 * Save or clear `host_agent_url`, then re-read what depends on it.
 * `onStored` runs as soon as the address is stored, ahead of the health probe.
 */
export function useSaveHostAgentUrlMutation(onStored: (config: SystemConfigData) => void) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const mutation = useMutation({
    ...LIVE_MUTATION,
    mutationKey: hostAgentConfigKeys.saveHostUrl(),
    mutationFn: async ({ hostAgentUrl }: HostAgentUrlChange) => {
      const previousHostUrl =
        queryClient.getQueryData<SystemConfigData | null>(hostAgentConfigKeys.systemConfig())
          ?.host_agent_url ?? '';
      const config = await putSystemConfig({ host_agent_url: hostAgentUrl });
      const nextHostUrl = config.host_agent_url ?? '';
      await queryClient.cancelQueries({ queryKey: hostAgentConfigKeys.orbitConfig() });
      if (!config.host_agent_configured) {
        queryClient.removeQueries({ queryKey: hostAgentConfigKeys.orbitConfig() });
      } else if (previousHostUrl !== nextHostUrl) {
        queryClient.removeQueries({
          queryKey: hostAgentConfigKeys.orbitConfig(previousHostUrl),
          exact: true,
        });
      }
      // The PUT answer is the new config; no second GET.
      queryClient.setQueryData(hostAgentConfigKeys.systemConfig(), config);
      onStored(config);
      // When the host URL changed (or transitioned from cleared to configured),
      // `useOrbitCompanionConfigQuery` switches to the new host-keyed query and
      // fetches once automatically. Only a same-URL save needs an explicit refetch.
      const orbitReload = config.host_agent_configured && previousHostUrl === nextHostUrl
        ? refetchAfterWrite(queryClient, hostAgentConfigKeys.orbitConfig(nextHostUrl))
        : Promise.resolve();
      const health = await reprobeHealth(queryClient);
      await orbitReload;
      return { health };
    },
    onError: (error) => {
      if (isPublicLinkAuthBlocked(error)) {
        queryClient.setQueryData(hostAgentConfigKeys.systemConfig(), null);
      }
    },
  });
  return {
    ...mutation,
    mutateAsync: async (variables: HostAgentUrlChange) => {
      // Check synchronously before calling `mutateAsync` so a rejected call never
      // registers a second pending entry in the mutation cache during the same tick.
      assertNotMutating(queryClient, hostAgentConfigKeys.orbitMutation(), t('hostAgentConfigSaving'));
      return mutation.mutateAsync(variables);
    },
  };
}

/** `onStored` runs as soon as the settings are stored, ahead of the health probe. */
export function useSaveOrbitConfigMutation(hostUrl: string, onStored: () => void) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const mutation = useMutation({
    ...LIVE_MUTATION,
    mutationKey: hostAgentConfigKeys.orbitMutation(),
    mutationFn: async (payload: OrbitConfigRelayRequest) => {
      const config = await putOrbitCompanionConfig(payload, hostUrl || undefined);
      const queryKey = hostAgentConfigKeys.orbitConfig(hostUrl);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, config);
      onStored();
      await reprobeHealth(queryClient);
    },
  });
  return {
    ...mutation,
    mutateAsync: async (payload: OrbitConfigRelayRequest) => {
      assertNotMutating(queryClient, hostAgentConfigKeys.saveHostUrl(), t('hostAgentConfigSaving'));
      return mutation.mutateAsync(payload);
    },
  };
}

export function useResetOrbitConversationsMutation(hostUrl = '') {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const mutation = useMutation({
    ...LIVE_MUTATION,
    mutationKey: hostAgentConfigKeys.orbitMutation(),
    mutationFn: async () => resetOrbitConversations(hostUrl || undefined),
  });
  return {
    ...mutation,
    mutateAsync: async () => {
      assertNotMutating(queryClient, hostAgentConfigKeys.saveHostUrl(), t('hostAgentConfigSaving'));
      return mutation.mutateAsync();
    },
  };
}

function markRemoteBlocked(queryClient: QueryClient, error: unknown): void {
  if (!isPublicLinkAuthBlocked(error)) return;
  queryClient.setQueryData<RemoteChannelsSnapshot>(
    hostAgentConfigKeys.remoteChannels(),
    (last) => ({ channels: last?.channels ?? null, blocked: true }),
  );
}

export function useCreateRemotePairMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    ...LIVE_MUTATION,
    mutationFn: (request: RemotePairRequest) => postV1RemotePair(request),
    onError: (error) => markRemoteBlocked(queryClient, error),
  });
}

export function useRevokeRemoteSessionsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    ...LIVE_MUTATION,
    mutationFn: () => postV1RemoteRevoke(),
    onError: (error) => markRemoteBlocked(queryClient, error),
  });
}
