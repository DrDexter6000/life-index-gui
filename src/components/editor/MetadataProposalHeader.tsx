import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  PROPOSAL_FIELD_LABEL_KEYS,
  formatDraftValue,
  formatProposalValue,
  metadataFieldValue,
  proposalTargetField,
  proposalValueIsEmpty,
  type MetadataAgentStatus,
  type MetadataProposalReview,
  type MetadataUnavailableEnvelope,
  type ProposalFieldStatus,
  type ProposalTargetField,
} from '@/hooks/editor/useMetadataProposal';
import type { JournalMetadata } from '@/stores/journal-draft';

interface MetadataProposalHeaderProps {
  isImportReviewScope: boolean;
  metadata: JournalMetadata;
  proposalReview: MetadataProposalReview | null;
  proposalContextStale: boolean;
  unfilledProposalTargets: ProposalTargetField[];
  metadataAgentStatus: MetadataAgentStatus;
  metadataIssueEnvelope: MetadataUnavailableEnvelope | null;
  metadataAgentCanRequest: boolean;
  metadataAgentHasDetails: boolean;
  metadataAgentDetailReason: string | null;
  metadataAgentTiming: string | null;
  isProposalPending: boolean;
  onRequestProposal: () => void;
}

const metadataStatusCopyKey = {
  ready: 'metadataAgentStatusReady',
  extracting: 'metadataAgentStatusExtracting',
  filled: 'metadataAgentStatusFilled',
  partial: 'metadataAgentStatusPartial',
  reviewed: 'metadataAgentStatusReviewed',
  stale: 'metadataAgentStatusStale',
  failed: 'metadataAgentStatusFailed',
  timeout: 'metadataAgentStatusTimeout',
  offline: 'metadataAgentStatusOffline',
} satisfies Record<MetadataAgentStatus, string>;

const metadataStatusIcon = {
  ready: '✦',
  extracting: 'progress_activity',
  filled: 'check',
  partial: 'pending_actions',
  reviewed: 'done_all',
  stale: 'refresh',
  failed: 'warning',
  timeout: 'timer_off',
  offline: 'power_off',
} satisfies Record<MetadataAgentStatus, string>;

const metadataStatusClass = 'border-[var(--color-cyan)]/30 bg-[var(--color-ether-surface-ghost)] text-[var(--color-cyan)] hover:border-[var(--color-cyan)]/45';

export function MetadataProposalHeader({
  isImportReviewScope,
  metadata,
  proposalReview,
  proposalContextStale,
  unfilledProposalTargets,
  metadataAgentStatus,
  metadataIssueEnvelope,
  metadataAgentCanRequest,
  metadataAgentHasDetails,
  metadataAgentDetailReason,
  metadataAgentTiming,
  isProposalPending,
  onRequestProposal,
}: MetadataProposalHeaderProps) {
  const { t, lang } = useTranslation();
  const [statusDetailOpen, setStatusDetailOpen] = useState(false);

  useEffect(() => {
    if (!statusDetailOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setStatusDetailOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [statusDetailOpen]);

  const metadataDetailCopyKey = metadataAgentStatus === 'timeout'
    ? 'metadataAgentDetailTimeout'
    : metadataAgentStatus === 'offline'
      ? 'metadataAgentDetailOffline'
      : 'metadataAgentDetailFailure';

  const handleStatusCapsuleClick = useCallback(() => {
    if (isProposalPending) return;
    if (metadataAgentStatus === 'stale') {
      onRequestProposal();
      return;
    }
    if (metadataAgentHasDetails) {
      setStatusDetailOpen((isOpen) => !isOpen);
      return;
    }
    if (metadataAgentCanRequest) {
      onRequestProposal();
    }
  }, [metadataAgentCanRequest, metadataAgentHasDetails, metadataAgentStatus, isProposalPending, onRequestProposal]);

  const handleCopyMetadataDetails = useCallback(() => {
    if (!metadataAgentDetailReason) return;
    void navigator.clipboard?.writeText(metadataAgentDetailReason);
  }, [metadataAgentDetailReason]);

  const unfilledProposalFields = unfilledProposalTargets
    .map((target) => t(PROPOSAL_FIELD_LABEL_KEYS[target]))
    .join(lang === 'zh' ? '、' : ', ');

  return (
    <>
      <div className={`${isImportReviewScope ? 'mb-5' : 'mb-2'} flex flex-wrap items-center justify-between gap-3`}>
        <h3 className="text-base font-semibold text-[var(--color-primary)]">
          {t('metadata')}
        </h3>
        {!isImportReviewScope && (
          <div className="relative ml-auto" data-testid="metadata-agent-action-cluster">
          <button
            type="button"
            data-testid="metadata-agent-propose-button"
            onClick={handleStatusCapsuleClick}
            disabled={isProposalPending || (!metadataAgentCanRequest && !metadataAgentHasDetails)}
            aria-expanded={metadataAgentHasDetails ? statusDetailOpen : undefined}
            aria-controls={metadataAgentHasDetails ? 'metadata-agent-status-detail' : undefined}
            title={metadataAgentCanRequest ? t('metadataAgentHint') : t('metadataAgentHintUnavailable')}
            className={`metadata-agent-status-capsule inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm transition-colors ${metadataStatusClass} font-control`}
          >
            <span
              data-testid="metadata-agent-status-capsule"
              data-state={metadataAgentStatus}
              className="inline-flex items-center gap-2"
            >
              {metadataAgentStatus === 'ready' ? (
                <span
                  data-testid="metadata-agent-status-icon"
                  className="text-[1rem] leading-none"
                  aria-hidden="true"
                >
                  {metadataStatusIcon[metadataAgentStatus]}
                </span>
              ) : (
                <span
                  data-testid="metadata-agent-status-icon"
                  className={`material-symbols-outlined text-[1rem] leading-none ${metadataAgentStatus === 'extracting' ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                >
                  {metadataStatusIcon[metadataAgentStatus]}
                </span>
              )}
              <span className="font-semibold tracking-[0.02em]">
                {t('metadataAgentFill')}
              </span>
              <span className="h-4 w-px bg-current opacity-30" aria-hidden="true" />
              <span data-testid="metadata-agent-status-label" className="font-medium tracking-[0.02em]">
                {t(metadataStatusCopyKey[metadataAgentStatus])}
              </span>
            </span>
          </button>

          {statusDetailOpen && metadataIssueEnvelope && metadataAgentDetailReason && (
            <div
              id="metadata-agent-status-detail"
              data-testid="metadata-agent-status-detail"
              role="dialog"
              aria-label={t(metadataDetailCopyKey)}
              className="absolute right-0 top-[calc(100%+0.75rem)] z-30 max-h-[min(28rem,calc(100vh-8rem))] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-white/[0.08] bg-[var(--color-ether-panel)] p-4 text-left shadow-2xl backdrop-blur-md font-order"
            >
              <p className="text-sm font-semibold text-[var(--color-primary)] font-control">
                {t(metadataDetailCopyKey)}
              </p>
              {metadataAgentTiming && (
                <p className="mt-2 text-xs text-[var(--color-muted)]">
                  {metadataAgentTiming}
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="metadata-agent-status-retry"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRequestProposal();
                  }}
                  className="rounded-full border border-[var(--color-cyan)]/30 px-3 py-1.5 text-xs text-[var(--color-cyan)] transition-colors hover:border-[var(--color-cyan)]/50 hover:bg-[var(--color-cyan-15)]"
                >
                  {t('metadataAgentStatusRetry')}
                </button>
                <button
                  type="button"
                  data-testid="metadata-agent-status-copy"
                  onClick={(event) => {
                    event.stopPropagation();
                    handleCopyMetadataDetails();
                  }}
                  className="rounded-full border border-white/[0.08] px-3 py-1.5 text-xs text-[var(--color-muted)] transition-colors hover:border-white/[0.16] hover:text-[var(--color-primary)]"
                >
                  {t('metadataAgentStatusCopyDetails')}
                </button>
              </div>
            </div>
          )}

          {statusDetailOpen && !metadataIssueEnvelope && proposalReview && (
            <section
              id="metadata-agent-status-detail"
              data-testid="metadata-proposal-panel"
              role="dialog"
              aria-label={t('metadataProposalReviewTitle')}
              className="absolute right-0 top-[calc(100%+0.75rem)] z-30 max-h-[min(28rem,calc(100vh-8rem))] w-[min(26rem,calc(100vw-2rem))] space-y-3 overflow-y-auto rounded-2xl border border-white/[0.08] bg-[var(--color-ether-panel)] p-4 text-left shadow-2xl backdrop-blur-md font-order"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-[var(--color-cyan)]">
                  {t('metadataProposalReviewTitle')}
                </h4>
                <span
                  data-testid="metadata-proposal-context-status"
                  className={`text-xs ${proposalContextStale ? 'text-[var(--color-coral)]' : 'text-[var(--color-muted)]'}`}
                >
                  {proposalContextStale ? t('metadataProposalStale') : t('metadataProposalCached')}
                </span>
              </div>

              {Object.entries(proposalReview.record.fields).map(([fieldName, field]) => {
                const target = proposalTargetField(fieldName);
                if (!target) return null;
                const recordedStatus = proposalReview.record.outcomes[target];
                const currentValue = metadataFieldValue(metadata, target);
                const status: ProposalFieldStatus = proposalContextStale
                  ? 'stale'
                  : proposalValueIsEmpty(currentValue)
                    ? 'not-filled'
                    : recordedStatus === 'not-filled'
                      ? 'preserved'
                      : recordedStatus;
                const formattedCurrentValue = formatDraftValue(currentValue);
                const proposedValue = formatProposalValue(field.value);
                const statusCopy = status === 'stale'
                  ? t('metadataProposalStale')
                  : status === 'filled'
                    ? t('metadataProposalFilled')
                    : status === 'preserved'
                      ? t('metadataProposalPreserved')
                      : t('metadataProposalNotFilled');

                return (
                  <div
                    key={fieldName}
                    data-testid={`metadata-proposal-field-${fieldName}`}
                    className="rounded-xl border border-white/[0.08] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--color-primary)]">
                        {t(PROPOSAL_FIELD_LABEL_KEYS[target])}
                      </span>
                      <span
                        data-testid={`metadata-proposal-status-${fieldName}`}
                        className={`text-xs ${status === 'stale' ? 'text-[var(--color-coral)]' : status === 'filled' ? 'text-[var(--color-green)]' : 'text-[var(--color-muted)]'}`}
                      >
                        {statusCopy}
                      </span>
                    </div>
                    <div
                      data-testid={`metadata-proposal-diff-${fieldName}`}
                      className="mt-2 grid gap-2 text-xs text-[var(--color-secondary)] sm:grid-cols-2"
                    >
                      <div>
                        <span className="block text-[var(--color-muted)]">{t('metadataProposalCurrent')}</span>
                        <span className="break-words text-[var(--color-primary)]">{formattedCurrentValue || '—'}</span>
                      </div>
                      <div>
                        <span className="block text-[var(--color-muted)]">{t('metadataProposalProposed')}</span>
                        <span className="break-words text-[var(--color-cyan)]">{proposedValue || '—'}</span>
                      </div>
                    </div>
                    {(field.field_source || typeof field.confidence === 'number' || field.rationale) && (
                      <div className="mt-2 space-y-1 text-xs text-[var(--color-secondary)]">
                        {field.field_source && <p><span className="text-[var(--color-muted)]">{t('metadataProposalSource')}: </span>{field.field_source}</p>}
                        {typeof field.confidence === 'number' && Number.isFinite(field.confidence) && (
                          <p><span className="text-[var(--color-muted)]">{t('metadataProposalConfidence')}: </span>{Math.round(field.confidence * 100)}%</p>
                        )}
                        {field.rationale && <p><span className="text-[var(--color-muted)]">{t('metadataProposalRationale')}: </span>{field.rationale}</p>}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          )}
          </div>
        )}
      </div>

      {/* One line, always there, so the fields below never jump. */}
      {!isImportReviewScope && (
        <p data-testid="metadata-agent-note" role="status" className="mb-3 min-h-4 text-right text-xs text-[var(--color-cyan)]/85">
          {metadataAgentStatus === 'extracting' ? (
            <span key="extracting" className="animate-fade-in">{t('metadataAgentExtractingHint')}</span>
          ) : metadataAgentStatus === 'stale' ? (
            <span key="stale" className="animate-fade-in">{t('metadataAgentStaleHint')}</span>
          ) : unfilledProposalFields ? (
            <span key="unfilled" data-testid="metadata-agent-unfilled-summary" className="animate-fade-in">
              {t('metadataAgentUnfilledSummary', { fields: unfilledProposalFields })}
            </span>
          ) : null}
        </p>
      )}
    </>
  );
}
