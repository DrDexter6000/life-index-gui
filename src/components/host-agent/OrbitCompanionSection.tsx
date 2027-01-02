/** Model settings of the built-in Orbit companion; renders nothing for other runtimes. */
import { useState, type FormEvent } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import type { OrbitCompanionConfig, OrbitReasoningEffort } from '@/api';
import {
  hostAgentConfigKeys,
  useOrbitCompanionConfigQuery,
  useResetOrbitConversationsMutation,
  useSaveOrbitConfigMutation,
  useSystemConfigQuery,
} from '@/hooks/host-agent/useHostAgentConfig';
import { useTranslation } from '@/hooks/useTranslation';
import {
  ErrorBanner,
  errorMessage,
  FIELD_CLASS,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
} from './host-agent-guide-shared';

interface OrbitProviderPreset {
  id: string;
  label: string;
  provider: 'openai' | 'anthropic';
  model: string;
  baseUrl: string;
}

const ORBIT_PROVIDER_PRESETS: OrbitProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', provider: 'openai', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com' },
  { id: 'openai', label: 'OpenAI', provider: 'openai', model: 'gpt-4o-mini', baseUrl: '' },
  { id: 'anthropic', label: 'Anthropic', provider: 'anthropic', model: 'claude-3-5-sonnet-latest', baseUrl: '' },
  { id: 'ollama', label: 'Ollama (Local)', provider: 'openai', model: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434/v1' },
];

interface OrbitFields {
  provider: 'openai' | 'anthropic';
  model: string;
  baseUrl: string;
  reasoningEffort: OrbitReasoningEffort;
}

function toFields(config: OrbitCompanionConfig): OrbitFields {
  const effort = (config.reasoning_effort || 'default').toLowerCase();
  return {
    provider: config.provider === 'anthropic' ? 'anthropic' : 'openai',
    model: config.model || 'deepseek-chat',
    baseUrl: config.base_url || '',
    reasoningEffort:
      effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'max'
        ? effort
        : 'default',
  };
}

/**
 * Must be mounted from the page's first render: a later mount would ask for the
 * system config a second time. The inner form is keyed by `hostUrl` so switching
 * hosts always discards pending edits and typed credentials immediately.
 */
export function OrbitCompanionSection() {
  const { data: systemConfig } = useSystemConfigQuery();
  const configured = Boolean(systemConfig?.host_agent_configured);
  const hostUrl = systemConfig?.host_agent_url ?? '';
  const orbitQuery = useOrbitCompanionConfigQuery(configured, hostUrl);
  const isSwitchingHost = useIsMutating({ mutationKey: hostAgentConfigKeys.saveHostUrl() }) > 0;
  const orbitConfig = configured ? orbitQuery.data : null;

  if (!orbitConfig) return null;

  return (
    <OrbitCompanionForm
      key={hostUrl}
      hostUrl={hostUrl}
      orbitConfig={orbitConfig}
      loadedAt={orbitQuery.dataUpdatedAt}
      isRefreshing={orbitQuery.isFetching || isSwitchingHost}
    />
  );
}

interface OrbitCompanionFormProps {
  hostUrl: string;
  orbitConfig: OrbitCompanionConfig;
  loadedAt: number;
  isRefreshing: boolean;
}

function OrbitCompanionForm({
  hostUrl,
  orbitConfig,
  loadedAt,
  isRefreshing,
}: OrbitCompanionFormProps) {
  const { t, lang } = useTranslation();

  // Edits, credentials and errors belong to one load of one host's settings.
  const [edit, setEdit] = useState<{ loadedAt: number; fields: OrbitFields } | null>(null);
  const [failure, setFailure] = useState<{ loadedAt: number; message: string } | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState<{ loadedAt: number; value: string } | null>(null);
  const [orbitSaved, setOrbitSaved] = useState(false);
  const [orbitResetNotice, setOrbitResetNotice] = useState(false);
  const save = useSaveOrbitConfigMutation(hostUrl, () => {
    setApiKeyDraft(null);
    setOrbitSaved(true);
    setOrbitResetNotice(false);
  });
  const resetConversations = useResetOrbitConversationsMutation(hostUrl);

  const fields = edit?.loadedAt === loadedAt ? edit.fields : toFields(orbitConfig);
  const orbitError = failure?.loadedAt === loadedAt ? failure.message : '';
  const orbitApiKey = apiKeyDraft?.loadedAt === loadedAt ? apiKeyDraft.value : '';
  const orbitSaving = save.isPending;
  const orbitResetting = resetConversations.isPending;
  const controlsLocked = orbitSaving || orbitResetting || isRefreshing;

  function editFields(patch: Partial<OrbitFields>) {
    setEdit({ loadedAt, fields: { ...fields, ...patch } });
    setOrbitSaved(false);
  }

  async function handleOrbitConfigSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controlsLocked) return;
    const trimmedModel = fields.model.trim();
    if (!trimmedModel) {
      setFailure({ loadedAt, message: t('hostAgentOrbitModelRequired') });
      setOrbitSaved(false);
      return;
    }
    setFailure(null);
    setOrbitSaved(false);
    try {
      await save.mutateAsync({
        provider: fields.provider,
        model: trimmedModel,
        base_url: fields.baseUrl.trim(),
        reasoning_effort: fields.reasoningEffort,
        ...(orbitApiKey.trim() ? { api_key: orbitApiKey.trim() } : {}),
      });
    } catch (error) {
      setFailure({ loadedAt, message: errorMessage(error, lang) });
    }
  }

  async function handleOrbitResetConversations() {
    if (controlsLocked) return;
    setFailure(null);
    setOrbitResetNotice(false);
    try {
      await resetConversations.mutateAsync();
      setOrbitResetNotice(true);
    } catch (error) {
      setFailure({ loadedAt, message: errorMessage(error, lang) });
    }
  }

  return (
    <form
      onSubmit={(event) => void handleOrbitConfigSubmit(event)}
      data-testid="builtin-orbit-model-form"
      className="mt-8 border-t border-[var(--color-hairline)] pt-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="li-panel-kicker text-[var(--color-gold)]">
          {t('hostAgentOrbitQuickSetupKicker')}
        </p>
        <span
          className={`text-xs ${orbitConfig.api_key_set ? 'text-[var(--color-cyan)]' : 'text-[var(--color-muted)]'} font-order`}
          data-testid="orbit-api-key-status"
        >
          {orbitConfig.api_key_set
            ? t('hostAgentOrbitKeySavedBadge')
            : t('hostAgentOrbitKeyMissingBadge')}
        </span>
      </div>
      <p
        className="mt-2 text-xs leading-relaxed text-[var(--color-secondary)] font-narrative"
      >
        {t('hostAgentOrbitQuickSetupDesc')}
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        {ORBIT_PROVIDER_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-testid={`orbit-preset-${preset.id}`}
            onClick={() => {
              editFields({ provider: preset.provider, model: preset.model, baseUrl: preset.baseUrl });
              setFailure(null);
            }}
            className={`${SECONDARY_BUTTON} font-control`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="orbit-model-name"
            className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)] font-order"
          >
            {t('hostAgentOrbitModelLabel')}
          </label>
          <input
            id="orbit-model-name"
            type="text"
            value={fields.model}
            onChange={(event) => editFields({ model: event.target.value })}
            placeholder="deepseek-chat"
            className={`${FIELD_CLASS} font-order`}
          />
        </div>
        <div>
          <label
            htmlFor="orbit-base-url"
            className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)] font-order"
          >
            {t('hostAgentOrbitBaseUrlLabel')}
          </label>
          <input
            id="orbit-base-url"
            type="url"
            inputMode="url"
            value={fields.baseUrl}
            onChange={(event) => editFields({ baseUrl: event.target.value })}
            placeholder="https://api.deepseek.com"
            className={`${FIELD_CLASS} font-order`}
          />
        </div>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="orbit-api-key"
            className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)] font-order"
          >
            {t('hostAgentOrbitApiKeyLabel')}
          </label>
          <input
            id="orbit-api-key"
            type="password"
            autoComplete="off"
            value={orbitApiKey}
            onChange={(event) => {
              setApiKeyDraft({ loadedAt, value: event.target.value });
              setOrbitSaved(false);
            }}
            placeholder={
              orbitConfig.api_key_set
                ? t('hostAgentOrbitApiKeyKeepPlaceholder')
                : t('hostAgentOrbitApiKeyPlaceholder')
            }
            className={`${FIELD_CLASS} font-order`}
          />
        </div>
        <div>
          <label
            htmlFor="orbit-reasoning-effort"
            className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)] font-order"
          >
            {t('hostAgentOrbitReasoningLabel')}
          </label>
          <select
            id="orbit-reasoning-effort"
            data-testid="orbit-reasoning-effort-select"
            value={fields.reasoningEffort}
            onChange={(event) => editFields({ reasoningEffort: event.target.value as OrbitReasoningEffort })}
            className={`${FIELD_CLASS} font-control`}
          >
            <option value="default" className="bg-[var(--color-void)] text-[var(--color-primary)]">
              {t('hostAgentOrbitReasoningDefault')}
            </option>
            <option value="low" className="bg-[var(--color-void)] text-[var(--color-primary)]">
              {t('hostAgentOrbitReasoningLow')}
            </option>
            <option value="medium" className="bg-[var(--color-void)] text-[var(--color-primary)]">
              {t('hostAgentOrbitReasoningMedium')}
            </option>
            <option value="high" className="bg-[var(--color-void)] text-[var(--color-primary)]">
              {t('hostAgentOrbitReasoningHigh')}
            </option>
            <option value="max" className="bg-[var(--color-void)] text-[var(--color-primary)]">
              {t('hostAgentOrbitReasoningMax')}
            </option>
          </select>
          <p className="mt-1.5 text-xs text-[var(--color-muted)] font-order">
            {t('hostAgentOrbitReasoningHint')}
          </p>
        </div>
      </div>

      {orbitError && <ErrorBanner message={orbitError} />}
      {orbitSaved && (
        <p
          className="mt-4 text-sm text-[var(--color-gold)] font-order"
          role="status"
          data-testid="orbit-config-saved"
        >
          {t('hostAgentOrbitSavedNotice')}
        </p>
      )}
      {orbitResetNotice && (
        <p
          className="mt-4 text-sm text-[var(--color-cyan)] font-order"
          role="status"
          data-testid="orbit-conversations-reset"
        >
          {t('hostAgentOrbitResetDone')}
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="submit"
          disabled={controlsLocked}
          data-action-state={orbitSaving ? 'pending' : orbitSaved ? 'success' : 'idle'}
          className={`${PRIMARY_BUTTON} font-control`}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">
            auto_awesome
          </span>
          {orbitSaving ? t('hostAgentConfigSaving') : t('hostAgentSaveModelAction')}
        </button>
        <button
          type="button"
          data-testid="orbit-reset-conversations-button"
          disabled={controlsLocked}
          onClick={() => void handleOrbitResetConversations()}
          className={`${SECONDARY_BUTTON} font-control`}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">
            restart_alt
          </span>
          {orbitResetting ? t('hostAgentOrbitResetting') : t('hostAgentOrbitResetButton')}
        </button>
      </div>
    </form>
  );
}
