import { useTranslation } from '@/hooks/useTranslation';

interface WriteEditorHeaderProps {
  isEtherDissolve: boolean;
  hasStructuredCaptureInput: boolean;
  showMetadata: boolean;
  suggestRefill: boolean;
  structuredMetadataCount: number;
  isWriteBusy: boolean;
  onRefillMetadata: () => void;
  onClearStructuredMetadata: () => void;
}

export function WriteEditorHeader({
  isEtherDissolve,
  hasStructuredCaptureInput,
  showMetadata,
  suggestRefill,
  structuredMetadataCount,
  isWriteBusy,
  onRefillMetadata,
  onClearStructuredMetadata,
}: WriteEditorHeaderProps) {
  const { t } = useTranslation();

  return (
    <div
      className={`editor-card-label mb-5 flex items-center justify-between gap-2 transition-opacity duration-[1200ms] ease-[cubic-bezier(0.23,1,0.32,1)] ${
        isEtherDissolve ? 'opacity-75' : 'opacity-100'
      }`}
    >
      <span data-testid="new-thread-label" className="shrink-0 whitespace-nowrap">{t('newThreadLabel')}</span>
      <div className="flex min-w-0 items-center gap-2.5 max-sm:gap-2">
        {hasStructuredCaptureInput && !showMetadata && (
          <span
            data-testid="collapsed-metadata-summary"
            className="inline-flex min-w-0 items-center gap-1.5 text-[var(--color-cyan)] font-order"
          >
            {suggestRefill ? (
              <button
                type="button"
                onClick={onRefillMetadata}
                disabled={isWriteBusy}
                data-testid="refill-metadata"
                title={t('metadataRefillHint')}
                className="animate-fade-in min-w-0 cursor-pointer truncate transition-colors duration-300 hover:text-[var(--color-gold)]"
              >
                {t('metadataRefillPrompt')}
              </button>
            ) : (
              <span className="truncate">{t('metadataSummaryBadge', { count: structuredMetadataCount })}</span>
            )}
            <span className="opacity-45" aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onClearStructuredMetadata}
              disabled={isWriteBusy}
              data-testid="clear-structured-metadata"
              className="shrink-0 cursor-pointer text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-gold)]"
            >
              {t('clearMetadata')}
            </button>
          </span>
        )}
        <span
          data-testid="capture-mode-badge"
          className={`shrink-0 ${hasStructuredCaptureInput ? 'text-[var(--color-gold)]' : 'text-[var(--color-muted)]'}`}
        >
          {hasStructuredCaptureInput ? t('captureModeJournalBadge') : t('captureModeFragmentBadge')}
        </span>
      </div>
    </div>
  );
}
