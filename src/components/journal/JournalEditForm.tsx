import { useEffect } from 'react';
import { AttachmentPicker, type AttachmentRow } from '@/components/editor/AttachmentPicker';
import { SimpleEditor } from '@/components/editor/SimpleEditor';
import { TopicPicker } from '@/components/editor/TopicPicker';
import { DigestLinkForm } from '@/components/journal/DigestLinkForm';
import {
  describeRelatedEntry,
  type RelatedEntryRow,
} from '@/components/journal/journal-detail-helpers';
import { DateField } from '@/components/surface/DateField';
import {
  FRAGMENT_EDIT_FIELDS,
  splitListInput,
  toggleListItem,
  type JournalEditDraft,
  type JournalEditField,
} from '@/hooks/journal/journal-edit-draft';
import { useTranslation } from '@/hooks/useTranslation';
import { TITLE_MAX_LENGTH } from '@/lib/journal-heading';
import { getAppScrollContainer } from '@/lib/scroll-container';

export interface JournalEditFormProps {
  draft: JournalEditDraft;
  initialTitle: string;
  isFragment?: boolean;
  isPending: boolean;
  refreshFailed: boolean;
  canSave: boolean;
  error: string | null;
  attachments: AttachmentRow[];
  onAddAttachments: (files: File[]) => void;
  onRemoveAttachment: (index: number) => void;
  related: RelatedEntryRow[];
  /** Paths that must not be offered: already linked, or this entry itself. */
  relatedExcluded: string[];
  onAddRelated: (entry: RelatedEntryRow) => void;
  onRemoveRelated: (path: string) => void;
  onChange: (field: JournalEditField, value: string) => void;
  onCancel: () => void;
  onSave: () => void;
  onRetryRefresh: () => void;
}

export function JournalEditForm({
  draft,
  initialTitle,
  isFragment = false,
  isPending,
  refreshFailed,
  canSave,
  error,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  related,
  relatedExcluded,
  onAddRelated,
  onRemoveRelated,
  onChange,
  onCancel,
  onSave,
  onRetryRefresh,
}: JournalEditFormProps) {
  const { t } = useTranslation();
  const allFields: Array<{ field: Exclude<JournalEditField, 'title' | 'content'>; label: string }> = [
    { field: 'date', label: t('date') },
    { field: 'abstract', label: t('editAbstract') },
    { field: 'topics', label: t('editTopics') },
    { field: 'moods', label: t('editMoods') },
    { field: 'tags', label: t('tagsLabel') },
    { field: 'people', label: t('editPeople') },
    { field: 'location', label: t('editLocation') },
    { field: 'weather', label: t('editWeather') },
    { field: 'project', label: t('editProject') },
    { field: 'links', label: t('editLinks') },
  ];
  const fields = isFragment
    ? allFields.filter(({ field }) => FRAGMENT_EDIT_FIELDS.has(field))
    : allFields;
  const isLegacyLongTitle = initialTitle.length > TITLE_MAX_LENGTH;
  const showTitleLimit = !isLegacyLongTitle || draft.title !== initialTitle;
  const isTitleTooLong = showTitleLimit && draft.title.length > TITLE_MAX_LENGTH;

  // The line being typed stays between the top bar and the save dock instead of going behind them.
  useEffect(() => {
    const container = getAppScrollContainer();
    if (!container) return;
    container.style.scrollPaddingTop = '6rem';
    container.style.scrollPaddingBottom = '8rem';
    return () => {
      container.style.scrollPaddingTop = '';
      container.style.scrollPaddingBottom = '';
    };
  }, []);

  return (
    <div data-testid="journal-detail-edit">
      <h2 className="text-xl font-semibold text-[var(--color-primary)] mb-6">
        {t('editJournal')}
      </h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
        className="space-y-5"
      >
        {!isFragment && (
          <div className="space-y-2">
            <label htmlFor="journal-detail-edit-title" className="text-xs uppercase tracking-[0.08em] text-[var(--color-muted)]">
              {t('editTitle')}
            </label>
            <div>
              <input
                id="journal-detail-edit-title"
                aria-label={t('editTitle')}
                value={draft.title}
                maxLength={isLegacyLongTitle ? undefined : TITLE_MAX_LENGTH}
                aria-describedby={showTitleLimit ? 'journal-detail-edit-title-limit' : undefined}
                onChange={(event) => onChange('title', event.target.value)}
                className="li-ether-input w-full rounded-xl px-4 py-3 text-[var(--color-primary)] outline-none"
              />
              <p
                id="journal-detail-edit-title-limit"
                aria-hidden={!showTitleLimit || undefined}
                className={`mt-1.5 text-right text-[var(--text-caption)] ${
                  isTitleTooLong
                    ? 'text-[var(--color-coral)]'
                    : 'text-[var(--color-muted)] opacity-70'
                }`}
              >
                {showTitleLimit
                  ? t('titleCharacterLimit', {
                    current: draft.title.length,
                    max: TITLE_MAX_LENGTH,
                  })
                  : '\u00A0'}
              </p>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <label htmlFor="editor-textarea" className="text-xs uppercase tracking-wider text-[var(--color-muted)]">
            {t('editContent')}
          </label>
          {isFragment ? (
            <div
              data-testid="fragment-body-locked-notice"
              className="border-l-2 border-l-[var(--color-cyan)]/60 py-1 pl-3.5 text-sm text-[var(--color-secondary)]"
            >
              <p className="mb-2 text-xs text-[var(--color-cyan)] font-order">
                {t('fragmentBodyImmutableHint')}
              </p>
              <p className="whitespace-pre-wrap text-[var(--color-primary)] opacity-80">{draft.content}</p>
            </div>
          ) : (
            <div className="li-ether-input rounded-xl px-4 py-3">
              <SimpleEditor
                content={draft.content}
                onChange={(content) => onChange('content', content)}
                minHeight="20rem"
                autoGrow
                placeholder={t('editorRecordPlaceholder')}
              />
            </div>
          )}
        </div>

        <div className="space-y-2" data-testid="journal-detail-edit-attachments">
          <p className="text-xs uppercase tracking-wider text-[var(--color-muted)]">{t('attachments')}</p>
          {isFragment && (
            <p
              data-testid="fragment-attachments-edit-hint"
              className="border-l-2 border-l-[var(--color-cyan)]/55 pl-3 text-xs leading-relaxed text-[var(--color-cyan)]/85 font-order"
            >
              {t('fragmentAttachmentsEditHint')}
            </p>
          )}
          <AttachmentPicker rows={attachments} onAdd={onAddAttachments} onRemove={onRemoveAttachment} />
        </div>

        {fields.map(({ field, label }) => (
          <div key={field} className="space-y-2">
            <label htmlFor={field === 'topics' ? undefined : `journal-detail-edit-${field}`} className="text-xs uppercase tracking-wider text-[var(--color-muted)]">
              {label}
            </label>
            {field === 'topics' ? (
              <TopicPicker
                label={label}
                selected={splitListInput(draft.topics)}
                onToggle={(topic) => onChange('topics', toggleListItem(draft.topics, topic))}
              />
            ) : field === 'date' ? (
              <DateField
                id="journal-detail-edit-date"
                value={draft.date}
                onCommit={(value) => onChange('date', value)}
                className="li-ether-input w-full rounded-xl px-4 py-3 text-sm text-[var(--color-primary)] outline-none"
              />
            ) : field === 'abstract' ? (
              <textarea
                id={`journal-detail-edit-${field}`}
                aria-label={label}
                value={draft[field]}
                onChange={(event) => onChange(field, event.target.value)}
                rows={3}
                className="li-ether-input w-full resize-y rounded-xl px-4 py-3 text-sm text-[var(--color-primary)] outline-none"
              />
            ) : (
              <input
                id={`journal-detail-edit-${field}`}
                aria-label={label}
                value={draft[field]}
                onChange={(event) => onChange(field, event.target.value)}
                className="li-ether-input w-full rounded-xl px-4 py-3 text-sm text-[var(--color-primary)] outline-none"
              />
            )}
          </div>
        ))}

        {!isFragment && (
          <div className="space-y-2" data-testid="journal-detail-edit-related">
            <p className="text-xs uppercase tracking-wider text-[var(--color-muted)]">{t('digestRelatedTitle')}</p>
            {related.length > 0 && (
              <ul className="space-y-2">
                {related.map((entry) => (
                  <li key={entry.path} className="flex items-center justify-between gap-3 text-xs">
                    <span className="flex min-w-0 items-baseline gap-2 text-sm text-[var(--color-primary)]">
                      {entry.date && (
                        <span className="shrink-0 text-xs text-[var(--color-muted)] font-order">
                          {entry.date}
                        </span>
                      )}
                      <span className="truncate">{entry.title}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveRelated(entry.path)}
                      aria-label={`${t('digestRelatedRemove')}: ${entry.title}`}
                      className="shrink-0 cursor-pointer text-[var(--color-muted)] transition-colors hover:text-[var(--color-coral)]"
                    >
                      {t('digestRelatedRemove')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <DigestLinkForm
              linkedPaths={relatedExcluded}
              pending={isPending}
              onAdd={async (relPath, entry) => {
                onAddRelated(entry
                  ? { path: relPath, title: entry.title, date: entry.date }
                  : describeRelatedEntry(relPath, []));
                return true;
              }}
            />
          </div>
        )}

        {/* Always in reach on a long entry, with any error next to the button that caused it.
            Translucent frosted glass blends seamlessly with the parent Slab on short cards
            while softening scrolled form fields underneath on long entries. */}
        <div
          data-testid="journal-edit-dock"
          className="sticky bottom-0 z-10 -mx-6 -mb-6 flex flex-wrap items-center justify-end gap-3 border-t border-white/[0.06] bg-black/20 px-6 py-3.5 backdrop-blur-md max-sm:-mx-5 max-sm:-mb-5 max-sm:px-5"
        >
          {error && (
            <div role="alert" aria-live="polite" className="w-full text-sm text-[var(--color-coral)]">
              {error}
            </div>
          )}
          <span role="status" className="mr-auto text-sm text-[var(--color-secondary)]">
            {isPending ? t('saving') : ''}
          </span>
          <button
            type="button"
            onClick={onCancel}
            disabled={isPending}
            className="rounded-full border border-white/[0.08] px-5 py-2.5 text-sm text-[var(--color-muted)] transition-colors hover:border-[var(--color-gold)]/30 hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('cancelEdit')}
          </button>
          <button
            type="submit"
            aria-label={t('saveChanges')}
            disabled={!canSave || isPending || refreshFailed}
            data-action-state={isPending ? 'pending' : 'idle'}
            className="li-action-btn rounded-full border border-[var(--color-gold)]/30 px-5 py-2.5 text-sm text-[var(--color-gold)] hover:border-[var(--color-gold)]/60 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('saveChanges')}
          </button>
          {refreshFailed && (
            <button
              type="button"
              onClick={onRetryRefresh}
              disabled={isPending}
              className="rounded-full border border-[var(--color-gold)]/30 px-5 py-2.5 text-sm text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/60 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('retryRefresh')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
