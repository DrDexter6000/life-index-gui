import { Slab } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';
import type { JournalDetail } from '@/lib/api-client';
import { attachmentUrl } from '@/lib/attachments';

/** Files that are not photos. */
export function JournalFileAttachments({ files }: { files: JournalDetail['attachments'] }) {
  const { t } = useTranslation();
  return (
    <div data-testid="journal-detail-attachments">
      <Slab intent="stage" className="p-6 max-sm:p-5">
        <h2 className="mb-4 text-base font-semibold text-[var(--color-primary)]">
          {t('attachments')}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {files.map((attachment) => (
            <a
              key={attachment.relPath}
              href={attachmentUrl(attachment.relPath)}
              target="_blank"
              rel="noreferrer"
              aria-label={`${t('attachmentOpen')}: ${attachment.filename}`}
              className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-[var(--color-ether-surface-ghost)] px-4 py-3 text-sm text-[var(--color-primary)] hover:border-[var(--color-gold)]/30"
            >
              <span className="material-symbols-outlined text-[var(--color-gold)]">attach_file</span>
              <span className="min-w-0 truncate">{attachment.filename}</span>
            </a>
          ))}
        </div>
      </Slab>
    </div>
  );
}
