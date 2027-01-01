import { useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';

export interface AttachmentRow {
  key: string;
  name: string;
  previewUrl?: string;
  sizeBytes?: number | null;
}

interface AttachmentPickerProps {
  rows: AttachmentRow[];
  onAdd: (files: File[]) => void;
  onRemove: (index: number) => void;
}

/**
 * Unboxed L1 file picker plus hairline-separated attachment rows.
 * Eliminates nested bordered rectangles inside parent Slabs while keeping a
 * native file input accessible by label for keyboard, screen-reader, and test use.
 */
export function AttachmentPicker({ rows, onAdd, onRemove }: AttachmentPickerProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={inputRef}
          type="file"
          multiple
          aria-label={t('uploadAttachment')}
          onClick={(event) => {
            // Otherwise picking a file again after removing it changes nothing.
            event.currentTarget.value = '';
          }}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length > 0) onAdd(files);
          }}
          className="sr-only"
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="li-ghost-btn inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium max-sm:min-h-10"
          style={{ fontFamily: 'var(--font-control)', letterSpacing: '0.06em' }}
        >
          <span className="material-symbols-outlined text-base" aria-hidden="true">attach_file</span>
          <span>{t('uploadAttachment')}</span>
        </button>
        <p className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
          {t('uploadHint')}
        </p>
      </div>

      {rows.length > 0 && (
        <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          {rows.map((row, index) => (
            <li key={row.key} className="flex items-center justify-between gap-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                {row.previewUrl ? (
                  <img
                    src={row.previewUrl}
                    alt={row.name}
                    className="h-10 w-10 shrink-0 rounded-md border border-white/10 object-cover"
                  />
                ) : (
                  <span className="material-symbols-outlined text-base text-[var(--color-muted)]" aria-hidden="true">
                    insert_drive_file
                  </span>
                )}
                <span className="truncate text-sm text-[var(--color-primary)]">{row.name}</span>
                {row.sizeBytes != null && (
                  <span className="shrink-0 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                    {(row.sizeBytes / 1024).toFixed(1)} KB
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => onRemove(index)}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-muted)] transition-colors hover:text-[var(--color-coral)]"
                title={t('delete')}
                aria-label={t('deleteAttachment')}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">close</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
