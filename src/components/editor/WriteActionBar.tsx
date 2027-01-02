import { useTranslation } from '@/hooks/useTranslation';
import { SteadyLabel } from '@/components/editor/HeroWelcomeCopy';

/** Metadata and attachment toggles in the write tray. */
const TRAY_TOGGLE_CLASS =
  'li-ghost-btn flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-xs uppercase tracking-[0.08em] sm:min-w-21 disabled:cursor-not-allowed disabled:opacity-60 max-sm:h-12 max-sm:gap-1 max-sm:py-0 max-sm:normal-case max-sm:tracking-normal';

interface WriteActionBarProps {
  isEtherDissolve: boolean;
  actionBarCollapsed: boolean;
  showMetadata: boolean;
  showAttachments: boolean;
  metadataFilling: boolean;
  isWriteBusy: boolean;
  canSubmitCapture: boolean;
  submitLabel: string;
  attachmentCountLabel: string;
  trayPaddingClass: string;
  trayIconClass: string;
  onToggleMetadata: () => void;
  onToggleAttachments: () => void;
  onSave: () => void;
  onWakeZenChrome: () => void;
  onSettleZenChrome: () => void;
}

export function WriteActionBar({
  isEtherDissolve,
  actionBarCollapsed,
  showMetadata,
  showAttachments,
  metadataFilling,
  isWriteBusy,
  canSubmitCapture,
  submitLabel,
  attachmentCountLabel,
  trayPaddingClass,
  trayIconClass,
  onToggleMetadata,
  onToggleAttachments,
  onSave,
  onWakeZenChrome,
  onSettleZenChrome,
}: WriteActionBarProps) {
  const { t } = useTranslation();

  return (
    // Docked bottom tray — slides action buttons gently up/down inside the fixed card silhouette
    <div
      className="ether-action-tray"
      onPointerLeave={(event) => {
        if (event.pointerType !== 'touch') onSettleZenChrome();
      }}
    >
      {isEtherDissolve && actionBarCollapsed && (
        <div
          aria-hidden="true"
          className="zen-wake-zone"
          data-testid="zen-drawer-wake-zone"
          onClick={onWakeZenChrome}
          onPointerDown={onWakeZenChrome}
          onPointerEnter={onWakeZenChrome}
          onPointerMove={onWakeZenChrome}
        />
      )}

      <div
        className={`ether-action-bar ${
          actionBarCollapsed
            ? 'ether-action-bar--collapsed opacity-0 pointer-events-none'
            : 'ether-action-bar--open opacity-100'
        }`}
      >
        <div className="flex items-center justify-between gap-4 border-t border-[var(--color-white-6)] pt-5 max-sm:gap-1.5">
          <div className="flex items-center gap-4 max-sm:gap-1.5">
            {/* Metadata toggle */}
            <button
              type="button"
              onClick={onToggleMetadata}
              disabled={isWriteBusy}
              aria-label={showMetadata ? t('collapse') : t('metadataToggle')}
              aria-expanded={showMetadata}
              data-active={showMetadata ? 'true' : 'false'}
              className={`${TRAY_TOGGLE_CLASS} ${trayPaddingClass} font-control`}
            >
              <span aria-hidden="true" className={`material-symbols-outlined text-base ${metadataFilling && !showMetadata ? 'animate-spin' : trayIconClass}`}>
                {metadataFilling && !showMetadata ? 'progress_activity' : 'tune'}
              </span>
              <SteadyLabel other={showMetadata ? t('metadataToggle') : t('collapse')}>
                {showMetadata ? t('collapse') : t('metadataToggle')}
              </SteadyLabel>
            </button>

            {/* Attachment toggle */}
            <button
              type="button"
              onClick={onToggleAttachments}
              disabled={isWriteBusy}
              aria-label={`${showAttachments ? t('collapse') : t('attachments')}${attachmentCountLabel}`}
              aria-expanded={showAttachments}
              data-active={showAttachments ? 'true' : 'false'}
              data-testid="attachments-toggle"
              className={`${TRAY_TOGGLE_CLASS} ${trayPaddingClass} font-control`}
            >
              <span aria-hidden="true" className={`material-symbols-outlined text-base ${trayIconClass}`}>attach_file</span>
              <SteadyLabel other={`${showAttachments ? t('attachments') : t('collapse')}${attachmentCountLabel}`}>
                {`${showAttachments ? t('collapse') : t('attachments')}${attachmentCountLabel}`}
              </SteadyLabel>
            </button>
          </div>

          {/* Save Button — dynamically switches between Save Fragment / Save Journal */}
          <button
            type="button"
            data-testid="write-submit-button"
            data-action-state={isWriteBusy ? 'pending' : 'idle'}
            onClick={onSave}
            aria-label={isWriteBusy ? t('writeSavingAction') : submitLabel}
            disabled={!canSubmitCapture || isWriteBusy}
            className={`li-action-btn flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border border-[var(--color-gold)]/30 px-8 py-3 text-sm font-medium uppercase tracking-[0.08em] text-[var(--color-gold)] enabled:hover:border-[var(--color-gold)]/50 enabled:hover:bg-[var(--color-gold)]/8 disabled:cursor-not-allowed disabled:opacity-50 max-sm:h-12 max-sm:gap-1 max-sm:py-0 max-sm:text-xs max-sm:normal-case max-sm:tracking-normal ${trayPaddingClass} font-control`}
          >
            <span>{isWriteBusy ? t('writeSavingAction') : submitLabel}</span>
            <span aria-hidden="true" className={`material-symbols-outlined text-lg max-sm:text-base ${isWriteBusy ? 'max-sm:hidden' : trayIconClass}`}>send</span>
          </button>
        </div>
      </div>
    </div>
  );
}
