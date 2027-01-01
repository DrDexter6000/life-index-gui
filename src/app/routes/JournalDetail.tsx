import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import {
  Link,
  useBeforeUnload,
  useBlocker,
  type BlockerFunction,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { motion, AnimatePresence } from 'motion/react';
import { Slab } from '@/components/surface';
import { DateField } from '@/components/surface/DateField';
import { JournalMetadataPanel } from '@/components/journal/JournalMetadataPanel';
import { filePreviewKey, useFilePreviews } from '@/hooks/useFilePreviews';
import { useTranslation } from '@/hooks/useTranslation';
import {
  useCanDeleteJournal,
  useConfirmJournal,
  useJournal,
  useLinkDigest,
  useRecentJournals,
  useRestoreJournal,
  useUpdateJournal,
} from '@/hooks/useJournals';
import { PageLoader } from '@/components/celestial/CelestialLoader';
import { formatDateParts, formatWeather, getTopicName, getWeatherIcon } from '@/lib/formatters';
import { attachmentUrl } from '@/lib/attachments';
import {
  archiveRelPathKey,
  buildEntryHref,
  toCanonicalJournalRelPath,
} from '@/lib/v1-contract';
import { getErrorMessage } from '@/lib/error-messages';
import { stripTitleHeading, TITLE_MAX_LENGTH, withTitleHeading } from '@/lib/journal-heading';
import {
  getAppScrollContainer,
  getAppScrollMetrics,
  getAppScrollTop,
  scrollAppTo,
  subscribeAppScroll,
} from '@/lib/scroll-container';
import { MarkdownRenderer } from '@/components/journal/MarkdownRenderer';
import {
  JournalPreviewModal,
  normalizeCandidateRelPath,
  type JournalPreviewTarget,
} from '@/components/journal/JournalPreviewModal';
import {
  MediaLightbox,
  type MediaLightboxAttachment,
} from '@/components/journal/MediaLightbox';
import { AttachmentPicker, type AttachmentRow } from '@/components/editor/AttachmentPicker';
import { SimpleEditor } from '@/components/editor/SimpleEditor';
import { TopicPicker } from '@/components/editor/TopicPicker';
import { DigestLinkForm } from '@/components/journal/DigestLinkForm';
import { DeleteEntryDialog } from '@/components/journal/DeleteEntryDialog';
import type { JournalDeleteData } from '@/api';
import type {
  JournalDetail as JournalDetailData,
  LinkedEntryRef,
  RelatedCandidate,
  UpdateJournalRequest,
} from '@/lib/api-client';

function isImageAttachment(contentType: string): boolean {
  return contentType.toLowerCase().startsWith('image/');
}

function isVideoAttachment(contentType: string): boolean {
  return contentType.toLowerCase().startsWith('video/');
}

/** Save failures whose cause the user can act on; the rest stay generic. */
const EXPLAINED_EDIT_ERRORS: ReadonlySet<string> = new Set([
  'E0504',
  'E0505',
  'EDIT_CONFLICT',
  'JOURNAL_NOT_FOUND',
]);

const SAVED_NOTICE_MS = 4000;

const reviewSelectionKey = (id: string) => `li-review-selection:${id}`;

/** Picks survive a refresh of the review page, like the candidates do. */
function readReviewSelection(id: string): string[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(reviewSelectionKey(id)) ?? '[]');
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function storeReviewSelection(id: string, selection: string[]): void {
  try {
    if (selection.length > 0) sessionStorage.setItem(reviewSelectionKey(id), JSON.stringify(selection));
    else sessionStorage.removeItem(reviewSelectionKey(id));
  } catch {
    // Storage is unavailable; the picks simply do not survive a refresh.
  }
}

function errorCode(err: unknown): string {
  return err instanceof Error && 'code' in err ? String((err as { code?: string }).code ?? '') : '';
}

function errorStatus(err: unknown): number {
  return err instanceof Error && 'status' in err ? Number((err as { status?: number }).status ?? 0) : 0;
}

function errorDetails(err: unknown): Record<string, unknown> | undefined {
  if (!(err instanceof Error) || !('details' in err)) return undefined;
  const raw = (err as { details?: unknown }).details;
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
}

interface RelatedEntryRow {
  path: string;
  title: string;
  date?: string;
}

/** Title and date for an outgoing link; the file name only when unresolved. */
function describeRelatedEntry(
  rawPath: string,
  refs: LinkedEntryRef[],
): RelatedEntryRow {
  const path = normalizeCandidateRelPath(rawPath) || rawPath;
  const ref = refs.find((item) => item.relPath === path || item.relPath === rawPath);
  return {
    path,
    title: ref?.title ?? path.split('/').pop()?.replace(/\.md$/i, '') ?? path,
    date: ref?.date ?? path.match(/\d{4}-\d{2}-\d{2}/)?.[0],
  };
}

type JournalEditField =
  | 'title'
  | 'date'
  | 'content'
  | 'abstract'
  | 'topics'
  | 'moods'
  | 'tags'
  | 'people'
  | 'location'
  | 'weather'
  | 'project'
  | 'links';

type JournalEditDraft = Record<JournalEditField, string>;

const journalEditFields: JournalEditField[] = [
  'title',
  'date',
  'content',
  'abstract',
  'topics',
  'moods',
  'tags',
  'people',
  'location',
  'weather',
  'project',
  'links',
];

/** A fragment is the user's own words: only its plain facts can be corrected. */
const FRAGMENT_EDIT_FIELDS: ReadonlySet<JournalEditField> = new Set(['date', 'location', 'links']);

type JournalTextRequestField = {
  [K in keyof UpdateJournalRequest]-?: UpdateJournalRequest[K] extends string | undefined ? K : never;
}[keyof UpdateJournalRequest];

const journalEditRequestFields: Record<JournalEditField, JournalTextRequestField> = {
  title: 'title',
  date: 'date',
  content: 'contentReplace',
  abstract: 'abstract',
  topics: 'topic',
  moods: 'mood',
  tags: 'tags',
  people: 'people',
  location: 'location',
  weather: 'weather',
  project: 'project',
  links: 'links',
};

/** Fields the CLI splits on ASCII commas; people also type 、 and ，. */
const LIST_EDIT_FIELDS: ReadonlySet<JournalEditField> = new Set(['topics', 'moods', 'tags', 'people']);

function splitListInput(value: string): string[] {
  return value.split(/[,，、\n]/).map((item) => item.trim()).filter(Boolean);
}

function normalizeListInput(value: string): string {
  return splitListInput(value).join(', ');
}

function toggleListItem(value: string, item: string): string {
  const items = splitListInput(value);
  return (items.includes(item) ? items.filter((entry) => entry !== item) : [...items, item]).join(', ');
}

function normalizeJournalEditDraft(journal: JournalDetailData): JournalEditDraft {
  const title = journal.title ?? '';
  const { body } = stripTitleHeading(journal.content ?? '', title);
  return {
    title,
    date: journal.date ?? '',
    content: body,
    abstract: journal.abstract ?? '',
    topics: (journal.topics ?? []).join(', '),
    moods: (journal.moods ?? []).join(', '),
    tags: (journal.tags ?? []).join(', '),
    people: (journal.people ?? []).join(', '),
    location: journal.location ?? '',
    weather: journal.weather ?? '',
    project: journal.project ?? '',
    links: (journal.links ?? []).join(', '),
  };
}

function buildJournalEditDiff(
  snapshot: JournalEditDraft,
  draft: JournalEditDraft,
  options?: { restoreLeadingHeading?: boolean; isFragment?: boolean },
): UpdateJournalRequest {
  const diff: UpdateJournalRequest = {};
  for (const field of journalEditFields) {
    if (draft[field] !== snapshot[field]) {
      const requestField = journalEditRequestFields[field];
      diff[requestField] = LIST_EDIT_FIELDS.has(field) ? normalizeListInput(draft[field]) : draft[field];
    }
  }
  if (
    options?.restoreLeadingHeading
    && (diff.contentReplace !== undefined || diff.title !== undefined)
    && draft.title.trim()
  ) {
    diff.contentReplace = withTitleHeading(draft.content, draft.title);
  }
  // CLI v2.0.0 E0504 requires paired weather whenever location changes.
  // A fragment has no weather of its own and refuses one.
  if (
    !options?.isFragment
    && diff.location !== undefined
    && diff.weather === undefined
    && draft.weather.trim().length > 0
  ) {
    diff.weather = draft.weather;
  }
  return diff;
}



/* ── Staggered entrance variants ─────────────────────────────────── */
const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1,
      delayChildren: 0.05,
    },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 16 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.5, ease: [0.23, 1, 0.32, 1] },
  },
};

const cardRevealVariants = {
  hidden: { opacity: 0, y: 24, scale: 0.98 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.6, ease: [0.23, 1, 0.32, 1] },
  },
};

/**
 * ScrollProgress — thin gold line at viewport top
 */
function ScrollProgress() {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = getAppScrollMetrics();
      const docHeight = scrollHeight - clientHeight;
      const ratio = docHeight > 0 ? scrollTop / docHeight : 0;
      setProgress(Math.min(1, Math.max(0, ratio)));
    };
    return subscribeAppScroll(onScroll);
  }, []);

  return (
    <div
      className="pointer-events-none fixed left-0 right-0 top-0 z-[200] h-0.5"
      style={{ opacity: progress > 0 ? 1 : 0, transition: 'opacity 0.15s' }}
    >
      <div
        className="h-full origin-left"
        style={{
          background: 'linear-gradient(90deg, var(--color-gold-40), var(--color-gold))',
          transform: `scaleX(${progress})`,
          transition: 'transform 0.15s linear',
        }}
      />
    </div>
  );
}

/**
 * ScrollToTop — floating button that appears after scrolling
 */
function ScrollToTop({ aboveDock = false }: { aboveDock?: boolean }) {
  const [visible, setVisible] = useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    const onScroll = () => setVisible(getAppScrollTop() > 400);
    return subscribeAppScroll(onScroll);
  }, []);

  const scrollToTop = useCallback(() => {
    scrollAppTo(0, 'smooth');
  }, []);

  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          type="button"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 20 }}
          transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}
          onClick={scrollToTop}
          aria-label={t('backToTop')}
          className={`fixed bottom-24 right-6 z-[90] flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[var(--color-ether-surface)] text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/45 ${aboveDock ? 'max-sm:bottom-32' : ''}`}
        >
          <span className="material-symbols-outlined text-lg text-[var(--color-gold)]">arrow_upward</span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}

// The single photo keeps its own shape; the height cap leaves the text in sight.
const SHOWCASE_MEDIA_CLASS = 'li-photo-showcase-media w-auto max-w-full object-contain';
const FILMSTRIP_MEDIA_CLASS = 'h-full w-auto max-w-[82vw] object-contain';
const FILMSTRIP_STEP_PX = 360;

/** One photo or video that opens in the lightbox; it is never cropped. */
function PhotoCard({
  photo,
  showcase = false,
  onOpen,
}: {
  photo: MediaLightboxAttachment;
  showcase?: boolean;
  onOpen: (photo: MediaLightboxAttachment) => void;
}) {
  const { t } = useTranslation();
  const mediaClass = showcase ? SHOWCASE_MEDIA_CLASS : FILMSTRIP_MEDIA_CLASS;
  const label = photo.kind === 'video' ? t('attachmentVideoPreview') : t('attachmentImagePreview');
  return (
    <button
      type="button"
      onClick={() => onOpen(photo)}
      aria-label={`${label}: ${photo.filename}`}
      // The minimum width keeps unloaded photos off screen, so they load lazily.
      className={`relative cursor-pointer overflow-hidden rounded-xl border border-white/[0.08] bg-[var(--color-void)] transition-colors duration-300 hover:border-[var(--color-gold)]/45 ${
        showcase
          ? 'mx-auto block w-fit max-w-full'
          : 'flex h-52 min-w-32 shrink-0 snap-start items-center justify-center sm:h-60'
      }`}
    >
      {photo.kind === 'video' ? (
        <>
          <video aria-hidden="true" tabIndex={-1} muted playsInline preload="metadata" className={mediaClass}>
            <source src={attachmentUrl(photo.relPath)} type={photo.contentType} />
          </video>
          <span className="absolute inset-0 flex items-center justify-center text-[var(--color-primary)]">
            <span className="material-symbols-outlined rounded-full bg-black/55 p-2 text-3xl">play_arrow</span>
          </span>
        </>
      ) : (
        <img
          src={photo.previewSrc ?? attachmentUrl(photo.relPath, { variant: 'preview', maxPx: showcase ? 1400 : 800 })}
          alt={photo.filename}
          loading="lazy"
          className={mediaClass}
        />
      )}
    </button>
  );
}

/** Two or more photos: one row that scrolls sideways, however many there are. */
function PhotoFilmstrip({
  photos,
  onOpen,
}: {
  photos: MediaLightboxAttachment[];
  onOpen: (photo: MediaLightboxAttachment) => void;
}) {
  const { t } = useTranslation();
  const trackRef = useRef<HTMLDivElement>(null);
  const [canScroll, setCanScroll] = useState({ prev: false, next: false });

  const updateEdges = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    // Sub-pixel layouts never quite reach the end.
    const prev = track.scrollLeft > 2;
    const next = track.scrollLeft < track.scrollWidth - track.clientWidth - 2;
    setCanScroll((current) => (current.prev === prev && current.next === next ? current : { prev, next }));
  }, []);

  useLayoutEffect(() => {
    updateEdges();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return undefined;
    // The track itself keeps its size while photos load and widen, so watch them too.
    const observer = new ResizeObserver(updateEdges);
    observer.observe(track);
    for (const card of track.children) observer.observe(card);
    return () => observer.disconnect();
  }, [photos.length, updateEdges]);

  const scrollByStep = (direction: -1 | 1) => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    trackRef.current?.scrollBy({
      left: direction * FILMSTRIP_STEP_PX,
      behavior: reduce ? 'auto' : 'smooth',
    });
  };

  return (
    <>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-base font-normal text-[var(--color-gold)]" style={{ fontFamily: 'var(--font-divine)' }}>
          {t('journalPhotosTitle')}
        </h2>
        <span className="text-xs text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-order)' }}>
          {t('journalPhotosCount', { count: photos.length })}
        </span>
        <span className="ml-auto text-xs text-[var(--color-muted)]">{t('journalPhotoFilmstripHint')}</span>
      </div>
      <div className="li-photo-filmstrip" data-testid="photo-filmstrip">
        <div
          ref={trackRef}
          data-testid="photo-filmstrip-track"
          onScroll={updateEdges}
          className="li-photo-filmstrip-track flex snap-x snap-mandatory gap-3 overflow-x-auto"
        >
          {photos.map((photo) => (
            <PhotoCard key={photo.relPath} photo={photo} onOpen={onOpen} />
          ))}
        </div>
        <div aria-hidden="true" className={`li-photo-filmstrip-fade-l ${canScroll.prev ? '' : 'opacity-0'}`} />
        <div aria-hidden="true" className={`li-photo-filmstrip-fade-r ${canScroll.next ? '' : 'opacity-0'}`} />
        <button
          type="button"
          data-testid="photo-filmstrip-prev"
          aria-label={t('journalPhotoPrev')}
          disabled={!canScroll.prev}
          onClick={() => scrollByStep(-1)}
          className={`li-photo-filmstrip-nav left-2 ${canScroll.prev ? '' : 'pointer-events-none opacity-0'}`}
        >
          <span className="material-symbols-outlined">chevron_left</span>
        </button>
        <button
          type="button"
          data-testid="photo-filmstrip-next"
          aria-label={t('journalPhotoNext')}
          disabled={!canScroll.next}
          onClick={() => scrollByStep(1)}
          className={`li-photo-filmstrip-nav right-2 ${canScroll.next ? '' : 'pointer-events-none opacity-0'}`}
        >
          <span className="material-symbols-outlined">chevron_right</span>
        </button>
      </div>
    </>
  );
}

const ADJACENT_LOOKUP_LIMIT = 50;
const ADJACENT_CACHE_STALE_MS = 5 * 60 * 1000;

/**
 * Links to the entries written just before and after this one. The list comes
 * newest first; an entry outside it gets no links rather than wrong ones.
 */
function AdjacentEntryLinks({ relPath }: { relPath: string }) {
  const { t } = useTranslation();
  const { data: entries = [] } = useRecentJournals(ADJACENT_LOOKUP_LIMIT, {
    staleTime: ADJACENT_CACHE_STALE_MS,
  });
  const key = archiveRelPathKey(relPath);
  const index = entries.findIndex((entry) => archiveRelPathKey(entry.relPath ?? entry.id) === key);
  const older = index >= 0 ? entries[index + 1] : undefined;
  const newer = index > 0 ? entries[index - 1] : undefined;
  if (!older && !newer) return null;

  const linkClass = 'text-sm text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-gold)]';
  return (
    <nav
      // On phones the bottom padding lifts the links clear of the back-to-top button.
      data-testid="journal-adjacent-entries"
      aria-label={`${t('journalPrevEntry')} / ${t('journalNextEntry')}`}
      className="li-ruled flex items-center justify-between gap-4 pt-5 max-sm:pb-12"
    >
      {older && (
        <Link
          to={buildEntryHref(older)}
          data-testid="journal-prev-entry"
          title={older.title}
          aria-label={`${t('journalPrevEntry')}: ${older.title}`}
          className={linkClass}
        >
          ← {t('journalPrevEntry')}
        </Link>
      )}
      {newer && (
        <Link
          to={buildEntryHref(newer)}
          data-testid="journal-next-entry"
          title={newer.title}
          aria-label={`${t('journalNextEntry')}: ${newer.title}`}
          className={`ml-auto ${linkClass}`}
        >
          {t('journalNextEntry')} →
        </Link>
      )}
    </nav>
  );
}

interface JournalEditFormProps {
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

function JournalEditForm({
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
              <p className="mb-2 text-xs text-[var(--color-cyan)]" style={{ fontFamily: 'var(--font-order)' }}>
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
              className="border-l-2 border-l-[var(--color-cyan)]/55 pl-3 text-xs leading-relaxed text-[var(--color-cyan)]/85"
              style={{ fontFamily: 'var(--font-order)' }}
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
                        <span className="shrink-0 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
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

/**
 * JournalDetail - 日志详情（展卷页）
 * Magazine-style reading layout with ceremonial entrance animation,
 * scroll progress, reading time estimate, and scroll-to-top.
 */
interface JournalRouteState {
  saveFirst?: {
    needsConfirmation?: boolean;
    confirmationMessage?: string | null;
    relatedCandidates?: RelatedCandidate[];
    attachmentsFailedCount?: number;
    locationAutoFilled?: boolean;
    weatherAutoFilled?: boolean;
    writeOutcome?: string | null;
    indexStatus?: string | null;
  };
  fragmentNotice?: {
    dedupeIncomplete?: boolean;
    unreadableCount?: number;
  };
}

export default function JournalDetail() {
  const { t, lang } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const [searchParams] = useSearchParams();
  const id = params['*'] ?? '';
  const routeState = (location.state as JournalRouteState | null) ?? null;
  const saveFirstState = routeState?.saveFirst ?? null;
  const fragmentNotice = routeState?.fragmentNotice ?? null;
  const editModeRequested = searchParams.get('mode') === 'edit';
  const reviewModeRequested = searchParams.get('review') === '1';
  const { data: journal, isLoading, error, refetch } = useJournal(id, searchParams);
  const updateJournal = useUpdateJournal();
  const confirmJournal = useConfirmJournal();
  const linkDigest = useLinkDigest();
  const restoreJournal = useRestoreJournal();
  const canDeleteJournal = useCanDeleteJournal();
  const contentRef = useRef<HTMLDivElement>(null);
  const activeEntryIdRef = useRef(id);
  useLayoutEffect(() => {
    activeEntryIdRef.current = id;
  }, [id]);
  const saveInFlightRef = useRef(false);
  const [isEditing, setIsEditing] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [deletedOutcome, setDeletedOutcome] = useState<{
    title: string;
    date?: string;
    relPath: string;
    indexDegraded: boolean;
    alreadyDeleted?: boolean;
  } | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreRefreshFailed, setRestoreRefreshFailed] = useState(false);
  const [restoredNotice, setRestoredNotice] = useState<{
    missingAttachments: string[];
    indexDegraded: boolean;
  } | null>(null);
  const [editDraft, setEditDraft] = useState<JournalEditDraft | null>(null);
  const [editSnapshot, setEditSnapshot] = useState<JournalEditDraft | null>(null);
  // Stored title/body as loaded when editing began, never the refetched one:
  // the backend compares it to detect a write from another tab.
  const [editBase, setEditBase] = useState<{ title: string; content: string } | null>(null);
  const [removedAttachments, setRemovedAttachments] = useState<string[]>([]);
  const [addedFiles, setAddedFiles] = useState<File[]>([]);
  const addedPreviews = useFilePreviews(addedFiles);
  const [removedRelated, setRemovedRelated] = useState<string[]>([]);
  const [addedRelated, setAddedRelated] = useState<RelatedEntryRow[]>([]);
  const [savedNotice, setSavedNotice] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [canonicalOverride, setCanonicalOverride] = useState<JournalDetailData | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<MediaLightboxAttachment | null>(null);
  const [previewCandidate, setPreviewCandidate] = useState<JournalPreviewTarget | null>(null);
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([]);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const candidatesSectionRef = useRef<HTMLDivElement | null>(null);
  const [digestLinkError, setDigestLinkError] = useState<string | null>(null);
  const [digestLinkConflict, setDigestLinkConflict] = useState(false);

  const displayedJournal = canonicalOverride ?? journal;
  // The CLI only revises digests through `digest write`; there is nothing to edit here.
  const isEditable = displayedJournal?.entryKind !== 'digest';
  const isMutationPending = isSaving || updateJournal.isPending;
  const isDirty = Boolean(
    editDraft
    && editSnapshot
    && (
      removedAttachments.length > 0
      || addedFiles.length > 0
      || removedRelated.length > 0
      || addedRelated.length > 0
      || Object.keys(
        buildJournalEditDiff(editSnapshot, editDraft, {
          isFragment: displayedJournal?.entryKind === 'fragment',
        }),
      ).length > 0
    ),
  );
  const bypassBlockRef = useRef(false);
  const promptedBlockRef = useRef<string | null>(null);

  const shouldBlockNavigation = useCallback<BlockerFunction>(
    // Closing a photo steps back within this same entry.
    ({ currentLocation, nextLocation }) => (
      isDirty && !bypassBlockRef.current && nextLocation.key !== currentLocation.key
    ),
    [isDirty],
  );
  const blocker = useBlocker(shouldBlockNavigation);

  useBeforeUnload(useCallback((event) => {
    if (!isDirty) return;
    event.preventDefault();
    event.returnValue = t('unsavedChangesPrompt');
  }, [isDirty, t]));

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      promptedBlockRef.current = null;
      return;
    }

    const transitionKey = `${blocker.location.key}:${blocker.location.pathname}${blocker.location.search}`;
    if (promptedBlockRef.current === transitionKey) return;
    promptedBlockRef.current = transitionKey;

    if (window.confirm(t('unsavedChangesPrompt'))) {
      blocker.proceed();
    } else {
      blocker.reset();
    }
  }, [blocker, t]);

  const resetEditState = useCallback(() => {
    setIsEditing(false);
    setEditDraft(null);
    setEditSnapshot(null);
    setEditBase(null);
    setRemovedAttachments([]);
    setAddedFiles([]);
    setRemovedRelated([]);
    setAddedRelated([]);
    setEditError(null);
    setRefreshFailed(false);
  }, []);

  useEffect(() => {
    setCanonicalOverride(null);
    resetEditState();
    setSavedNotice(false);
    setRestoredNotice(null);
    setIsDeleteOpen(false);
    setDeletedOutcome(null);
    setRestoreError(null);
    setRestoreRefreshFailed(false);
    setSelectedCandidates(readReviewSelection(id));
    saveInFlightRef.current = false;
  }, [id, resetEditState]);

  const beginEditing = useCallback(() => {
    if (!displayedJournal || !isEditable || isMutationPending || saveInFlightRef.current) return;
    const snapshot = normalizeJournalEditDraft(displayedJournal);
    setEditSnapshot(snapshot);
    setEditDraft({ ...snapshot });
    setEditBase({ title: displayedJournal.title ?? '', content: displayedJournal.content ?? '' });
    setEditError(null);
    setRefreshFailed(false);
    setSavedNotice(false);
    setIsEditing(true);
  }, [displayedJournal, isEditable, isMutationPending]);

  useEffect(() => {
    if (editModeRequested) {
      // Leaving edit mode: the address still says ?mode=edit for a moment.
      if (bypassBlockRef.current) return;
      if (!isEditing && displayedJournal && !isMutationPending) beginEditing();
      return;
    }
    if (isEditing) resetEditState();
  }, [beginEditing, displayedJournal, editModeRequested, isEditing, isMutationPending, resetEditState]);

  useEffect(() => {
    if (!editModeRequested && bypassBlockRef.current) {
      bypassBlockRef.current = false;
    }
  }, [editModeRequested]);

  const exitEditMode = useCallback(() => {
    bypassBlockRef.current = true;
    resetEditState();
    navigate(`/journal/${id}`, { replace: true });
  }, [id, navigate, resetEditState]);

  const cancelEditing = useCallback(() => {
    if (isMutationPending || saveInFlightRef.current) return;
    if (isDirty && !window.confirm(t('discardEditPrompt'))) return;
    exitEditMode();
  }, [exitEditMode, isDirty, isMutationPending, t]);

  const closePreview = useCallback(() => {
    setPreviewAttachment(null);
  }, []);

  const updateDraftField = useCallback((field: JournalEditField, value: string) => {
    setEditDraft((current) => (current ? { ...current, [field]: value } : current));
    if (!refreshFailed) setEditError(null);
  }, [refreshFailed]);

  const refreshCanonicalDetail = useCallback(async () => {
    const result = await refetch();
    if (!result || result.error || !result.data) {
      throw new Error('refresh failed');
    }
    setCanonicalOverride(result.data);
    exitEditMode();
    // The Save button sits at the end of a long form; show what was saved.
    scrollAppTo(0);
    setSavedNotice(true);
  }, [exitEditMode, refetch]);

  const restoredHasWarnings = Boolean(
    restoredNotice
    && (restoredNotice.missingAttachments.length > 0 || restoredNotice.indexDegraded),
  );

  useEffect(() => {
    if (!savedNotice && (!restoredNotice || restoredHasWarnings)) return undefined;
    const timer = window.setTimeout(() => {
      setSavedNotice(false);
      if (!restoredHasWarnings) setRestoredNotice(null);
    }, SAVED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [restoredHasWarnings, restoredNotice, savedNotice]);

  const handleDeleteCompleted = useCallback(
    (result: JournalDeleteData) => {
      if (activeEntryIdRef.current !== id) return;
      const targetRel =
        result.rel_path
        || displayedJournal?.relPath
        || toCanonicalJournalRelPath(id);
      setIsDeleteOpen(false);
      setRestoreError(null);
      setRestoreRefreshFailed(false);
      setDeletedOutcome({
        title: result.display_label || result.title || displayedJournal?.title || id,
        date: result.date || displayedJournal?.date,
        relPath: targetRel,
        indexDegraded: result.index_status === 'degraded',
      });
      scrollAppTo(0);
    },
    [displayedJournal?.date, displayedJournal?.relPath, displayedJournal?.title, id],
  );

  const handleAlreadyDeleted = useCallback(() => {
    if (activeEntryIdRef.current !== id) return;
    const targetRel = displayedJournal?.relPath || toCanonicalJournalRelPath(id);
    setIsDeleteOpen(false);
    setRestoreError(null);
    setRestoreRefreshFailed(false);
    setDeletedOutcome({
      title: displayedJournal?.title || id,
      date: displayedJournal?.date,
      relPath: targetRel,
      indexDegraded: false,
      alreadyDeleted: true,
    });
    scrollAppTo(0);
  }, [displayedJournal?.date, displayedJournal?.relPath, displayedJournal?.title, id]);

  const finishRestoreReload = useCallback(
    async (
      startedEntryId: string,
      noticePayload: { missingAttachments: string[]; indexDegraded: boolean },
    ) => {
      try {
        const refreshed = await refetch();
        if (activeEntryIdRef.current !== startedEntryId) return;
        if (!refreshed || refreshed.error || !refreshed.data) {
          throw new Error('restore refresh failed');
        }
        setCanonicalOverride(refreshed.data);
        setDeletedOutcome(null);
        setRestoreRefreshFailed(false);
        setRestoreError(null);
        setRestoredNotice(noticePayload);
        scrollAppTo(0);
      } catch {
        if (activeEntryIdRef.current !== startedEntryId) return;
        setRestoreRefreshFailed(true);
        setRestoreError(t('restoreRefreshFailed'));
      }
    },
    [refetch, t],
  );

  const handleRestoreFromHere = useCallback(
    async (targetRelPath: string) => {
      const startedEntryId = id;
      setRestoreError(null);
      setRestoreRefreshFailed(false);
      let restoreResult: Awaited<ReturnType<typeof restoreJournal.mutateAsync>>;
      try {
        restoreResult = await restoreJournal.mutateAsync({ id: targetRelPath });
      } catch (err) {
        if (activeEntryIdRef.current !== startedEntryId) return;
        const code = errorCode(err);
        const details = errorDetails(err);
        const base = code ? getErrorMessage({ code }, lang) : t('restoreEntryFailed');
        const conflictAttachment = typeof details?.attachment === 'string' ? details.attachment : '';
        setRestoreError(conflictAttachment ? `${base} (${conflictAttachment})` : base);
        return;
      }
      if (activeEntryIdRef.current !== startedEntryId) return;
      const noticePayload = {
        missingAttachments: Array.isArray(restoreResult?.missing_attachments)
          ? restoreResult.missing_attachments
          : [],
        indexDegraded: restoreResult?.index_status === 'degraded',
      };
      await finishRestoreReload(startedEntryId, noticePayload);
    },
    [finishRestoreReload, id, lang, restoreJournal, t],
  );

  const handleRefreshRetry = useCallback(async () => {
    if (isMutationPending || saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setIsSaving(true);
    setEditError(null);
    try {
      await refreshCanonicalDetail();
    } catch {
      setRefreshFailed(true);
      setEditError(t('editRefreshFailed'));
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }, [isMutationPending, refreshCanonicalDetail, t]);

  const handleSave = useCallback(async () => {
    if (
      !editDraft
      || !editSnapshot
      || isMutationPending
      || refreshFailed
      || saveInFlightRef.current
    ) {
      return;
    }

    const restoreLeadingHeading = Boolean(
      editBase && stripTitleHeading(editBase.content, editBase.title).stripped,
    );
    const diff = buildJournalEditDiff(editSnapshot, editDraft, {
      restoreLeadingHeading,
      isFragment: displayedJournal?.entryKind === 'fragment',
    });
    if (removedAttachments.length > 0) diff.removeAttachments = removedAttachments;
    if (addedFiles.length > 0) diff.attachments = addedFiles;
    if (removedRelated.length > 0) diff.removeRelatedEntries = removedRelated;
    if (addedRelated.length > 0) diff.addRelatedEntries = addedRelated.map((entry) => entry.path);
    if (Object.keys(diff).length === 0) return;
    if (displayedJournal?.entryKind !== 'fragment' && !editDraft.title.trim()) {
      setEditError(t('editTitleRequired'));
      return;
    }
    if (diff.title !== undefined && editDraft.title.length > TITLE_MAX_LENGTH) {
      setEditError(t('saveTitleTooLong', { max: TITLE_MAX_LENGTH }));
      return;
    }
    if (!editDraft.date) {
      setEditError(t('saveDateMissing'));
      return;
    }
    if (diff.contentReplace !== undefined && editBase) {
      diff.expectedContent = editBase.content;
    }

    saveInFlightRef.current = true;
    setIsSaving(true);
    setEditError(null);
    let mutationCommitted = false;
    const mutationTargetId = displayedJournal?.relPath ?? id;
    try {
      await updateJournal.mutateAsync({ id: mutationTargetId, data: diff });
      mutationCommitted = true;
      await refreshCanonicalDetail();
    } catch (err) {
      setRefreshFailed(mutationCommitted);
      if (mutationCommitted) {
        setEditError(t('editRefreshFailed'));
      } else {
        const code = errorCode(err);
        setEditError(EXPLAINED_EDIT_ERRORS.has(code) ? getErrorMessage({ code }, lang) : t('editSaveFailed'));
        if (code === 'EDIT_CONFLICT') {
          // Load the newer version behind the draft, so Cancel shows it.
          const latest = await refetch();
          if (latest?.data) setCanonicalOverride(latest.data);
        }
      }
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }, [addedFiles, addedRelated, displayedJournal, editBase, editDraft, editSnapshot, id, isMutationPending, lang, refetch, refreshCanonicalDetail, refreshFailed, removedAttachments, removedRelated, t, updateJournal]);

  const handleConfirmReview = useCallback(async () => {
    setConfirmError(null);
    const targetId = displayedJournal?.relPath ?? id;
    const normalizedLinks = selectedCandidates
      .map((item) => normalizeCandidateRelPath(item))
      .filter(Boolean);
    if (normalizedLinks.length > 0) {
      try {
        await confirmJournal.mutateAsync({
          id: targetId,
          data: { related_entries: normalizedLinks },
        });
        const refreshed = await refetch();
        if (refreshed.data) setCanonicalOverride(refreshed.data);
      } catch (err) {
        const code = errorCode(err);
        setConfirmError(code ? getErrorMessage({ code }, lang) : t('editSaveFailed'));
        return;
      }
    }
    storeReviewSelection(id, []);
    navigate(`/journal/${id}`, { replace: true });
  }, [confirmJournal, displayedJournal?.relPath, id, lang, navigate, refetch, selectedCandidates, t]);

  const handleDigestLinkMutation = useCallback(
    async (action: { add?: string[]; remove?: string[] }) => {
      if (!displayedJournal?.date) return false;
      setDigestLinkError(null);
      setDigestLinkConflict(false);
      try {
        await linkDigest.mutateAsync({
          date: displayedJournal.date,
          add: action.add ?? [],
          remove: action.remove ?? [],
          expected_revision: displayedJournal.digestRevision,
          expected_file_sha256: displayedJournal.digestFileSha256,
        });
        const next = await refetch();
        if (next.data) setCanonicalOverride(next.data);
        return true;
      } catch (err) {
        const code = errorCode(err);
        if (code === 'E0903' || errorStatus(err) === 409) {
          setDigestLinkConflict(true);
          setDigestLinkError(t('digestLinkConflict'));
        } else {
          setDigestLinkError(getErrorMessage({ code: code || 'EDIT_ERROR' }, lang));
        }
        return false;
      }
    },
    [displayedJournal, lang, linkDigest, refetch, t],
  );

  if (isLoading) {
    return (
      <div className="li-workbench mx-auto px-6 py-20">
        <PageLoader />
      </div>
    );
  }

  if (deletedOutcome) {
    return (
      <div className="li-page-shell" data-testid="journal-deleted-outcome">
        <div className="li-workbench mx-auto space-y-6 pb-20">
          <div className="pt-4">
            <button
              type="button"
              aria-label={t('back')}
              onClick={() => navigate(-1)}
              className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
            >
              <span className="material-symbols-outlined text-base">arrow_back</span>
              <span>{t('back')}</span>
            </button>
          </div>
          <Slab intent="stage" className="space-y-4 p-6 sm:p-8">
            <p className="li-panel-kicker text-[var(--color-gold)]">{t('deleteDoneKicker')}</p>
            <h1
              className="text-2xl font-normal text-[var(--color-primary)]"
              style={{ fontFamily: 'var(--font-divine)' }}
            >
              {deletedOutcome.alreadyDeleted ? t('deleteDoneAlreadyTitle') : t('deleteDoneTitle')}
            </h1>
            <p className="text-sm text-[var(--color-primary)]">
              {deletedOutcome.title}
              {deletedOutcome.date ? ` · ${deletedOutcome.date}` : ''}
            </p>
            <p className="text-sm leading-relaxed text-[var(--color-secondary)]">
              {t('deleteDoneDesc')}
            </p>
            {deletedOutcome.indexDegraded && (
              <p
                role="status"
                data-testid="delete-done-index-degraded"
                className="rounded-xl border border-[var(--color-amber)]/35 bg-[var(--color-amber)]/10 px-4 py-3 text-xs text-[var(--color-amber)]"
              >
                {t('deleteDoneIndexDegraded')}
              </p>
            )}
            {restoreError && (
              <div role="alert" className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-coral)]">
                <span>{restoreError}</span>
                {restoreRefreshFailed && (
                  <button
                    type="button"
                    data-testid="journal-restore-retry-refresh"
                    onClick={() =>
                      void finishRestoreReload(id, {
                        missingAttachments: [],
                        indexDegraded: false,
                      })
                    }
                    className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/70"
                  >
                    {t('retryRefresh')}
                  </button>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3 pt-2">
              {!restoreRefreshFailed && (
                <button
                  type="button"
                  data-testid="journal-undo-restore-button"
                  disabled={restoreJournal.isPending}
                  onClick={() => void handleRestoreFromHere(deletedOutcome.relPath)}
                  className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2 text-xs text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/70 hover:bg-[var(--color-gold-20)] disabled:opacity-50"
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  {restoreJournal.isPending ? t('restoringEntry') : t('deleteUndoRestore')}
                </button>
              )}
              <Link
                to="/deleted"
                className="rounded-full border border-white/[0.12] px-5 py-2 text-xs text-[var(--color-primary)] transition-colors hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)]"
                style={{ fontFamily: 'var(--font-control)' }}
              >
                {t('deleteViewDeletedList')}
              </Link>
            </div>
          </Slab>
        </div>
      </div>
    );
  }

  const isMissing = !error || errorStatus(error) === 404;
  const missingDetails = error ? errorDetails(error) : undefined;
  const isDeletedMissing = Boolean(
    error
    && errorCode(error) === 'JOURNAL_NOT_FOUND'
    && missingDetails?.deleted === true,
  );
  if (!canonicalOverride && (error || !journal)) {
    const deletedTargetRel =
      (typeof missingDetails?.rel_path === 'string' && missingDetails.rel_path)
      || toCanonicalJournalRelPath(id);
    return (
      <div className="li-workbench mx-auto px-6 py-20 text-center">
        <motion.button
          type="button"
          aria-label={t('back')}
          onClick={() => navigate(-1)}
          className="mb-10 inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
        >
          <span className="material-symbols-outlined text-base">arrow_back</span>
          <span>{t('back')}</span>
        </motion.button>

        <motion.div
          className="py-16"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: [0.23, 1, 0.32, 1] }}
        >
          <span className="material-symbols-outlined mb-4 block text-5xl text-[var(--color-secondary)]">
            {isDeletedMissing ? 'restore_from_trash' : isMissing ? 'explore_off' : 'cloud_off'}
          </span>
          <h2 className="mb-2 text-xl font-semibold text-[var(--color-primary)]">
            {isDeletedMissing
              ? t('deletedEntryPageTitle')
              : isMissing
                ? t('journalNotFound')
                : t('loadFailed')}
          </h2>
          <p className="mb-8 text-sm text-[var(--color-secondary)]">
            {isDeletedMissing
              ? t('deletedEntryPageDesc')
              : isMissing
                ? t('journalMoved')
                : t('checkNetwork')}
          </p>
          {restoreError && (
            <div role="alert" className="mb-4 flex flex-wrap items-center justify-center gap-3 text-xs text-[var(--color-coral)]">
              <span>{restoreError}</span>
              {restoreRefreshFailed && (
                <button
                  type="button"
                  data-testid="journal-restore-retry-refresh"
                  onClick={() =>
                    void finishRestoreReload(id, {
                      missingAttachments: [],
                      indexDegraded: false,
                    })
                  }
                  className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/70"
                >
                  {t('retryRefresh')}
                </button>
              )}
            </div>
          )}
          {isDeletedMissing ? (
            <div className="flex flex-wrap items-center justify-center gap-3">
              {!restoreRefreshFailed && (
                <button
                  type="button"
                  data-testid="journal-deleted-404-restore"
                  disabled={restoreJournal.isPending}
                  onClick={() => void handleRestoreFromHere(deletedTargetRel)}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2.5 text-sm font-medium text-[var(--color-gold)] transition-colors duration-300 hover:bg-[var(--color-gold-20)] disabled:opacity-50"
                >
                  {restoreJournal.isPending ? t('restoringEntry') : t('deleteUndoRestore')}
                </button>
              )}
              <Link
                to="/deleted"
                className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] px-5 py-2.5 text-sm text-[var(--color-primary)] transition-colors duration-300 hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)]"
              >
                {t('deleteViewDeletedList')}
              </Link>
            </div>
          ) : !isMissing && (
            <button
              type="button"
              onClick={() => refetch()}
              className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--color-gold)]/30 bg-[var(--color-gold-10)] px-5 py-2.5 text-sm font-medium text-[var(--color-gold)] transition-colors duration-300 hover:bg-[var(--color-gold-20)]"
            >
              <span className="material-symbols-outlined text-base">refresh</span>
              {t('retry')}
            </button>
          )}
        </motion.div>
      </div>
    );
  }

  const viewJournal = displayedJournal ?? journal;
  const entryKind = viewJournal.entryKind ?? 'journal';
  const keptAttachments = viewJournal.attachments.filter(
    (attachment) => !removedAttachments.includes(attachment.relPath),
  );
  const editAttachments: AttachmentRow[] = [
    ...keptAttachments.map((attachment) => ({
      key: attachment.relPath,
      name: attachment.filename,
      previewUrl: isImageAttachment(attachment.contentType)
        ? attachmentUrl(attachment.relPath, { variant: 'thumbnail', maxPx: 160 })
        : undefined,
      sizeBytes: attachment.sizeBytes,
    })),
    ...addedFiles.map((file) => ({
      key: filePreviewKey(file),
      name: file.name,
      previewUrl: addedPreviews[filePreviewKey(file)],
      sizeBytes: file.size,
    })),
  ];
  const removeEditAttachment = (index: number) => {
    if (index < keptAttachments.length) {
      setRemovedAttachments((current) => [...current, keptAttachments[index].relPath]);
    } else {
      setAddedFiles((current) => current.filter((_, i) => i !== index - keptAttachments.length));
    }
    if (!refreshFailed) setEditError(null);
  };
  const entryKindLabel =
    entryKind === 'fragment'
      ? t('entryKindBadgeFragment')
      : entryKind === 'digest'
        ? t('entryKindBadgeDigest')
        : t('entryKindBadgeJournal');
  const backlinkedBy = viewJournal.backlinkedBy ?? [];
  const backlinksStatus =
    viewJournal.backlinksStatus ?? (backlinkedBy.length > 0 ? 'resolved' : 'empty');
  const sourceFragments = viewJournal.sourceFragments ?? [];
  const relatedEntries = viewJournal.relatedEntries ?? [];
  const relatedEntryRefs = viewJournal.relatedEntryRefs ?? [];
  const deletedRelatedSet = new Set(
    (viewJournal.deletedRelatedEntries ?? [])
      .map((rawPath) => archiveRelPathKey(rawPath))
      .filter(Boolean),
  );
  const editRelated: RelatedEntryRow[] = [
    ...relatedEntries
      .filter((rawPath) => !removedRelated.includes(rawPath))
      .map((rawPath) => ({ ...describeRelatedEntry(rawPath, relatedEntryRefs), path: rawPath })),
    ...addedRelated,
  ];
  const addEditRelated = (entry: RelatedEntryRow) => {
    if (relatedEntries.includes(entry.path)) {
      // Taken out and put back in the same edit: nothing to change.
      setRemovedRelated((current) => current.filter((path) => path !== entry.path));
    } else {
      setAddedRelated((current) => (
        current.some((item) => item.path === entry.path) ? current : [...current, entry]
      ));
    }
    if (!refreshFailed) setEditError(null);
  };
  const removeEditRelated = (path: string) => {
    if (relatedEntries.includes(path)) setRemovedRelated((current) => [...current, path]);
    else setAddedRelated((current) => current.filter((item) => item.path !== path));
    if (!refreshFailed) setEditError(null);
  };
  const readableContent = stripTitleHeading(viewJournal.content, viewJournal.title).body;
  const relatedCandidates = saveFirstState?.relatedCandidates ?? [];
  const galleryMediaItems: MediaLightboxAttachment[] = viewJournal.attachments
    .map((attachment) => {
      if (isImageAttachment(attachment.contentType)) {
        return { ...attachment, kind: 'image' as const };
      }
      if (isVideoAttachment(attachment.contentType)) {
        return { ...attachment, kind: 'video' as const };
      }
      return null;
    })
    .filter((item): item is MediaLightboxAttachment => item !== null);
  const galleryPreviewMaxPx = galleryMediaItems.length === 1 ? 1400 : 800;
  const photoAttachments: MediaLightboxAttachment[] = galleryMediaItems.map((item) => (
    item.kind === 'image'
      ? {
          ...item,
          previewSrc: attachmentUrl(item.relPath, { variant: 'preview', maxPx: galleryPreviewMaxPx }),
        }
      : item
  ));
  const fileAttachments = viewJournal.attachments.filter(
    ({ contentType }) => !isImageAttachment(contentType) && !isVideoAttachment(contentType),
  );

  const isFragmentDuplicateTitle = Boolean(
    entryKind === 'fragment'
    && viewJournal.title?.trim()
    && viewJournal.content?.trim()
    && viewJournal.content.trim().startsWith(viewJournal.title.trim().replace(/[….]+$/, '').trim()),
  );
  // Both finish buttons do the same thing, so they say the same thing.
  const finishReviewLabel = relatedCandidates.length === 0
    ? t('reviewConfirmAndLock')
    : selectedCandidates.length > 0
      ? t('reviewApplyLinksAndFinish', { count: selectedCandidates.length })
      : t('reviewSkipLinksAndFinish');
  const toggleCandidateSelection = (relPath: string) => {
    const next = selectedCandidates.includes(relPath)
      ? selectedCandidates.filter((item) => item !== relPath)
      : [...selectedCandidates, relPath];
    setSelectedCandidates(next);
    storeReviewSelection(id, next);
  };

  return (
    <>
      <ScrollProgress />
      <ScrollToTop aboveDock={isEditing} />
      {previewAttachment && (
        <MediaLightbox
          attachment={previewAttachment}
          attachments={photoAttachments}
          onSelect={setPreviewAttachment}
          onClose={closePreview}
        />
      )}
      {previewCandidate && (
        <JournalPreviewModal
          target={previewCandidate}
          selected={selectedCandidates.includes(previewCandidate.relPath)}
          onToggleSelect={toggleCandidateSelection}
          onClose={() => setPreviewCandidate(null)}
        />
      )}
      {isEditable && canDeleteJournal && (
        <DeleteEntryDialog
          open={isDeleteOpen}
          entryId={viewJournal.relPath ?? id}
          entryTitle={viewJournal.title}
          entryDate={viewJournal.date}
          entryKind={entryKind}
          onClose={() => setIsDeleteOpen(false)}
          onDeleted={handleDeleteCompleted}
          onAlreadyDeleted={handleAlreadyDeleted}
        />
      )}

      <motion.div
        className="li-page-shell"
        variants={containerVariants}
        initial="hidden"
        animate="visible"
      >
        <div className="li-workbench mx-auto space-y-8 pb-20">
          {/* Back link */}
          <motion.div variants={itemVariants} className="flex items-center justify-between pt-4">
            <button
              type="button"
              aria-label={t('back')}
              onClick={() => navigate(-1)}
              className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
            >
              <span className="material-symbols-outlined text-base">arrow_back</span>
              <span>{t('back')}</span>
            </button>
            <span role="status" className="text-xs text-[var(--color-gold)]">
              <AnimatePresence>
                {(savedNotice || restoredNotice) && (
                  <motion.span
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.6 }}
                  >
                    {restoredNotice ? t('journalRestoredNotice') : t('journalSaved')}
                  </motion.span>
                )}
              </AnimatePresence>
            </span>
          </motion.div>

          {/* Restored entry non-blocking advisories (missing attachments / degraded index) */}
          {restoredHasWarnings && restoredNotice && (
            <motion.div variants={itemVariants}>
              <div
                data-testid="journal-restored-warnings-banner"
                role="status"
                className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--color-amber)]/35 bg-[var(--color-amber)]/10 px-4 py-3 text-xs text-[var(--color-amber)]"
              >
                <div className="space-y-1">
                  <p className="font-medium text-[var(--color-primary)]">
                    {t('journalRestoredNotice')}
                  </p>
                  {restoredNotice.missingAttachments.length > 0 && (
                    <p>
                      {t('restoreMissingAttachments', {
                        count: restoredNotice.missingAttachments.length,
                      })}
                    </p>
                  )}
                  {restoredNotice.indexDegraded && <p>{t('restoreIndexDegraded')}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => setRestoredNotice(null)}
                  className="shrink-0 cursor-pointer text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
                >
                  {t('dismiss')}
                </button>
              </div>
            </motion.div>
          )}

          {/* Incomplete Dedupe Scan Warning (CLI v2.0.0 §3.3) */}
          {fragmentNotice?.dedupeIncomplete && (
            <motion.div variants={itemVariants}>
              <div
                data-testid="fragment-dedupe-incomplete-banner"
                role="status"
                className="rounded-xl border border-[var(--color-amber)]/35 bg-[var(--color-amber)]/10 px-4 py-3 text-xs text-[var(--color-gold)]"
                style={{ fontFamily: 'var(--font-order)' }}
              >
                {t('captureDedupeIncompleteBanner')}
              </div>
            </motion.div>
          )}

          {/* Magazine Review & Confirm Stage (?review=1 for Save-First Journals) */}
          {reviewModeRequested && !isEditing && (
            <motion.div variants={itemVariants}>
              <Slab intent="stage" className="p-5 sm:p-6" testId="magazine-review-banner">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-2">
                    <p className="li-panel-kicker text-[var(--color-gold)]">
                      {t('reviewModeBannerKicker')}
                    </p>
                    <h2 className="text-base font-medium text-[var(--color-primary)]">
                      {t('reviewModeBannerTitle')}
                    </h2>
                    <p className="text-xs leading-relaxed text-[var(--color-secondary)]">
                      {t('reviewModeBannerDesc')}
                    </p>
                    {(saveFirstState?.attachmentsFailedCount ?? 0) > 0 && (
                      <p className="text-xs text-[var(--color-coral)]">
                        {t('reviewAttachmentsFailedNotice', { count: saveFirstState?.attachmentsFailedCount })}
                      </p>
                    )}
                    {saveFirstState?.indexStatus === 'degraded' && (
                      <p className="text-xs text-[var(--color-amber)]">
                        {t('reviewIndexDegradedNotice')}
                      </p>
                    )}
                    {relatedCandidates.length > 0 && (
                      <button
                        type="button"
                        onClick={() => candidatesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                        className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--color-gold)] transition-opacity hover:opacity-80"
                        style={{ fontFamily: 'var(--font-order)' }}
                      >
                        <span>
                          {t('reviewJumpToCandidates', {
                            count: relatedCandidates.length,
                            selected: selectedCandidates.length,
                          })}
                        </span>
                        <span aria-hidden="true">↓</span>
                      </button>
                    )}
                    {confirmError && (
                      <p role="alert" className="text-xs text-[var(--color-coral)]">
                        {confirmError}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    <button
                      type="button"
                      data-testid="review-edit-button"
                      onClick={() => navigate(`/journal/${id}?mode=edit`, { replace: true })}
                      className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs uppercase tracking-wider text-[var(--color-primary)] transition-colors duration-300 hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)]"
                      style={{ fontFamily: 'var(--font-control)' }}
                    >
                      {t('reviewClickToEdit')}
                    </button>
                    <button
                      type="button"
                      data-testid="review-confirm-button"
                      disabled={confirmJournal.isPending}
                      onClick={() => void handleConfirmReview()}
                      className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2 text-xs uppercase tracking-wider text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/70 hover:bg-[var(--color-gold-20)] disabled:opacity-50"
                      style={{ fontFamily: 'var(--font-control)' }}
                    >
                      {finishReviewLabel}
                    </button>
                  </div>
                </div>
              </Slab>
            </motion.div>
          )}

          {/* Journal Content — Scheme C Luminous Slab Magazine Reader */}
          <motion.div variants={cardRevealVariants}>
            {/* Clipped rather than hidden while editing: a hidden overflow would hold the save dock in place. */}
            <Slab intent="stage" className={`p-6 max-sm:p-5 ${isEditing ? 'overflow-clip!' : ''}`}>
              <div className={isEditing ? 'hidden' : undefined}>
              {/* Title header */}
              <div className="mb-8">
                <p
                  data-testid="journal-entry-kind-badge"
                  data-entry-kind={entryKind}
                  className="li-panel-kicker mb-2 text-[var(--color-gold)] opacity-85"
                >
                  {entryKindLabel}
                </p>
                <div className="flex items-start justify-between gap-4">
                  {!isFragmentDuplicateTitle ? (
                    <h1 className="mb-5 flex-1 text-3xl font-normal leading-snug tracking-wide text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-divine)' }}>
                      {viewJournal.title}
                    </h1>
                  ) : (
                    <div className="mb-3 flex-1" />
                  )}
                  {isEditable && (
                    <div className="flex flex-shrink-0 items-center gap-2">
                      <button
                        type="button"
                        aria-label={t('editJournal')}
                        onClick={() => navigate(`/journal/${id}?mode=edit`, { replace: true })}
                        className="cursor-pointer rounded-xl bg-[var(--color-ether-surface-ghost)] p-3 text-[var(--color-muted)] transition-colors duration-300 hover:bg-[var(--color-ether-control)] hover:text-[var(--color-gold)]"
                        title={t('edit')}
                      >
                        <span className="material-symbols-outlined text-lg">edit</span>
                      </button>
                      {canDeleteJournal && (
                        <button
                          type="button"
                          data-testid="journal-delete-button"
                          aria-label={t('deleteJournal')}
                          onClick={() => setIsDeleteOpen(true)}
                          className="cursor-pointer rounded-xl bg-[var(--color-ether-surface-ghost)] p-3 text-[var(--color-muted)] transition-colors duration-300 hover:bg-[var(--color-ether-control)] hover:text-[var(--color-coral)]"
                          title={t('deleteJournal')}
                        >
                          <span className="material-symbols-outlined text-lg">delete_outline</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Date + meta — magazine-style */}
                <div className="flex items-center gap-5">
                  {/* Date pillar */}
                  {viewJournal.date && (() => {
                    const { monthAbbr, dayNum, year } = formatDateParts(viewJournal.date);
                    return (
                      <div className="flex flex-col items-center gap-0.5 border-r border-white/[0.08] pr-5">
                        <span className="text-xs uppercase tracking-widest" style={{ color: 'var(--color-gold)', fontFamily: 'var(--font-order)' }}>
                          {monthAbbr}
                        </span>
                        <span className="text-3xl font-light leading-none" style={{ fontFamily: 'var(--font-divine)', color: 'var(--color-primary)' }}>
                          {dayNum}
                        </span>
                        <span className="text-xs tracking-wider" style={{ color: 'var(--color-muted)', fontFamily: 'var(--font-order)' }}>
                          {year}
                        </span>
                      </div>
                    );
                  })()}

                  {/* Meta row — location · weather */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2.5 text-sm" style={{ color: 'var(--color-secondary)' }}>
                      {viewJournal.location && (
                        <span className="flex items-center gap-1">
                          <span className="material-symbols-outlined text-sm">location_on</span>
                          <span>{viewJournal.location}</span>
                        </span>
                      )}
                      {viewJournal.weather && (
                        <>
                          {viewJournal.location && <span className="text-xs text-[var(--color-muted)]">·</span>}
                          <span className="flex items-center gap-1">
                            <span className="material-symbols-outlined text-sm">{getWeatherIcon(viewJournal.weather)}</span>
                            <span>{formatWeather(viewJournal.weather, lang)}</span>
                          </span>
                        </>
                      )}
                    </div>

                    {/* Moods | Tags */}
                    {(viewJournal.moods.length > 0 || viewJournal.topics.length > 0) && (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        {viewJournal.moods.length > 0 && (
                          <span className="flex items-center gap-1" style={{ color: 'var(--color-secondary)' }}>
                            <span className="material-symbols-outlined text-sm">mood</span>
                            <span>{viewJournal.moods.join(' · ')}</span>
                          </span>
                        )}
                        {viewJournal.moods.length > 0 && viewJournal.topics.length > 0 && (
                          <span className="text-[var(--color-muted)]">|</span>
                        )}
                        {viewJournal.topics.length > 0 && (
                          <div className="flex flex-wrap items-center gap-3">
                            {viewJournal.topics.map((topic) => (
                              <Link
                                key={topic}
                                to={`/recall?topic=${encodeURIComponent(topic)}`}
                                className="text-xs opacity-75 transition-opacity duration-300 hover:opacity-100"
                                style={{
                                  color: 'var(--color-cyan)',
                                  fontFamily: 'var(--font-order)',
                                  letterSpacing: '0.04em',
                                }}
                              >
                                #{getTopicName(topic, lang)}
                              </Link>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {entryKind === 'fragment' && (
                  <p className="mt-4 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                    {t('fragmentBodyImmutableHint')}
                  </p>
                )}
              </div>

              {/* Photos sit above the text, and never take more than one row of it */}
              {!isEditing && photoAttachments.length > 0 && (
                <section
                  key={viewJournal.relPath ?? viewJournal.id}
                  data-testid="journal-photo-gallery"
                  aria-label={t('journalPhotosTitle')}
                  className="mb-8"
                >
                  {photoAttachments.length === 1 ? (
                    <PhotoCard photo={photoAttachments[0]} showcase onOpen={setPreviewAttachment} />
                  ) : (
                    <PhotoFilmstrip photos={photoAttachments} onOpen={setPreviewAttachment} />
                  )}
                </section>
              )}

              {/* Content */}
              <div className="border-t border-white/[0.06] pt-6">
                <div ref={contentRef}>
                  {entryKind === 'fragment' ? (
                    <p
                      className="whitespace-pre-wrap text-lg leading-relaxed text-[var(--color-primary)]"
                      style={{ fontFamily: 'var(--font-narrative)' }}
                    >
                      {viewJournal.content}
                    </p>
                  ) : (
                    <MarkdownRenderer content={readableContent} editorialDropCap={entryKind === 'journal'} />
                  )}
                </div>
              </div>

              {/* Digest Source Fragments Attribution Fold */}
              {entryKind === 'digest' && (
                <details
                  data-testid="digest-sources-panel"
                  className="mt-6 border-t border-white/[0.06] pt-5"
                >
                  <summary
                    className="cursor-pointer text-xs uppercase tracking-widest text-[var(--color-gold)]"
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    {t('digestSourcesTitle')} ({sourceFragments.length})
                  </summary>
                  {sourceFragments.length === 0 ? (
                    <p className="mt-3 text-xs leading-relaxed text-[var(--color-secondary)]">
                      {t('digestSourcesEmpty')}
                    </p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {sourceFragments.map((src) => (
                        <li key={src.id}>
                          <Link
                            to={buildEntryHref(src)}
                            className="inline-flex items-baseline gap-2 text-sm text-[var(--color-cyan)] transition-colors duration-300 hover:text-[var(--color-gold)]"
                          >
                            {src.date && (
                              <span className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                                {src.date}
                              </span>
                            )}
                            <span>{src.title}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              )}

              {/* Digest Related Entries Optimistic-Concurrency Editor (POST /api/v1/reader/digest/link) */}
              {entryKind === 'digest' && viewJournal.date && (
                <div
                  data-testid="digest-related-entries-panel"
                  className="mt-6 border-t border-white/[0.06] pt-5"
                >
                  <p className="li-panel-kicker mb-3 text-[var(--color-gold)]">
                    {t('digestRelatedTitle')}
                  </p>
                  {relatedEntries.length === 0 ? (
                    <p className="mb-3 text-xs text-[var(--color-secondary)]">
                      {t('digestRelatedEmpty')}
                    </p>
                  ) : (
                    <ul className="mb-3 space-y-2">
                      {relatedEntries.map((relPath) => {
                        const related = describeRelatedEntry(relPath, relatedEntryRefs);
                        const isDeletedLink = deletedRelatedSet.has(archiveRelPathKey(related.path));
                        return (
                        <li key={relPath} className="flex items-center justify-between gap-3 text-xs">
                          <Link
                            to={buildEntryHref({ rel_path: relPath })}
                            className={`flex min-w-0 items-baseline gap-2 text-sm transition-colors duration-300 hover:text-[var(--color-gold)] ${
                              isDeletedLink ? 'text-[var(--color-muted)]' : 'text-[var(--color-cyan)]'
                            }`}
                          >
                            {related.date && (
                              <span className="shrink-0 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                                {related.date}
                              </span>
                            )}
                            <span className="truncate">{related.title}</span>
                            {isDeletedLink && (
                              <span
                                data-testid="related-entry-deleted-badge"
                                className="shrink-0 rounded-full border border-white/[0.12] px-2 py-0.5 text-[var(--text-caption)] text-[var(--color-muted)]"
                                style={{ fontFamily: 'var(--font-order)' }}
                              >
                                {t('relatedEntryDeletedBadge')}
                              </span>
                            )}
                          </Link>
                          <button
                            type="button"
                            disabled={linkDigest.isPending}
                            onClick={() => void handleDigestLinkMutation({ remove: [relPath] })}
                            className="shrink-0 cursor-pointer text-[var(--color-muted)] transition-colors hover:text-[var(--color-coral)] disabled:opacity-50"
                          >
                            {t('digestRelatedRemove')}
                          </button>
                        </li>
                        );
                      })}
                    </ul>
                  )}
                  <DigestLinkForm
                    linkedPaths={relatedEntries}
                    pending={linkDigest.isPending}
                    onAdd={(relPath) => handleDigestLinkMutation({ add: [relPath] })}
                  />
                  {digestLinkError && (
                    <div role="alert" className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[var(--color-coral)]">
                      <span>{digestLinkError}</span>
                      {digestLinkConflict && (
                        <button
                          type="button"
                          data-testid="digest-link-reload-button"
                          onClick={async () => {
                            setDigestLinkConflict(false);
                            setDigestLinkError(null);
                            const next = await refetch();
                            if (next.data) setCanonicalOverride(next.data);
                          }}
                          className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)]"
                        >
                          {t('digestLinkReload')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              </div>
              {isEditing && editDraft && editSnapshot && (
                <JournalEditForm
                  draft={editDraft}
                  initialTitle={editSnapshot.title}
                  isFragment={entryKind === 'fragment'}
                  isPending={isMutationPending}
                  refreshFailed={refreshFailed}
                  canSave={isDirty}
                  error={editError}
                  attachments={editAttachments}
                  onAddAttachments={(files) => {
                    setAddedFiles((current) => [...current, ...files]);
                    if (!refreshFailed) setEditError(null);
                  }}
                  onRemoveAttachment={removeEditAttachment}
                  related={editRelated}
                  relatedExcluded={[
                    ...editRelated.map((entry) => entry.path),
                    ...(viewJournal.relPath ? [viewJournal.relPath] : []),
                  ]}
                  onAddRelated={addEditRelated}
                  onRemoveRelated={removeEditRelated}
                  onChange={updateDraftField}
                  onCancel={cancelEditing}
                  onSave={handleSave}
                  onRetryRefresh={handleRefreshRetry}
                />
              )}
            </Slab>
          </motion.div>

          {/* Files that are not photos */}
          {fileAttachments.length > 0 && !(isEditing && entryKind !== 'fragment') && (
            <motion.div variants={itemVariants}>
              <div data-testid="journal-detail-attachments">
                <Slab intent="stage" className="p-6 max-sm:p-5">
                  <h2 className="mb-4 text-base font-semibold text-[var(--color-primary)]">
                    {t('attachments')}
                  </h2>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {fileAttachments.map((attachment) => (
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
            </motion.div>
          )}

          {/* Metadata Panel */}
          <motion.div variants={itemVariants}>
            <JournalMetadataPanel hideHeaderFields metadata={{
              date: viewJournal.date,
              topics: viewJournal.topics,
              moods: viewJournal.moods,
              people: viewJournal.people,
              tags: viewJournal.tags ?? [],
              abstract: viewJournal.abstract ?? '',
              location: viewJournal.location ?? '',
              weather: viewJournal.weather ?? '',
              project: viewJournal.project ?? '',
              links: viewJournal.links ?? [],
              wordCount: viewJournal.wordCount,
            }} />
          </motion.div>

          {/* Confirmed Outgoing Related Entries (for non-digest journals) */}
          {entryKind !== 'digest' && relatedEntries.length > 0 && !(isEditing && entryKind !== 'fragment') && (
            <motion.div variants={itemVariants}>
              <section
                data-testid="journal-related-entries-section"
                data-surface-tier="ruled"
                className="li-ruled pt-5"
                aria-label={t('digestRelatedTitle')}
              >
                <header className="mb-3 flex items-baseline justify-between gap-3">
                  <h2 className="text-base font-normal text-[var(--color-gold)]" style={{ fontFamily: 'var(--font-divine)' }}>
                    {t('digestRelatedTitle')}
                  </h2>
                  <span className="li-panel-kicker">{relatedEntries.length}</span>
                </header>
                <ul className="divide-y divide-white/[0.06]">
                  {relatedEntries.map((rawPath) => {
                    const related = describeRelatedEntry(rawPath, relatedEntryRefs);
                    const isDeletedLink = deletedRelatedSet.has(archiveRelPathKey(related.path));
                    return (
                      <li key={rawPath} className="py-2.5">
                        <Link
                          to={buildEntryHref({ rel_path: related.path })}
                          className={`flex items-baseline justify-between gap-4 text-sm transition-colors duration-300 hover:text-[var(--color-gold)] ${
                            isDeletedLink ? 'text-[var(--color-muted)]' : 'text-[var(--color-cyan)]'
                          }`}
                        >
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className="truncate">{related.title}</span>
                            {isDeletedLink && (
                              <span
                                data-testid="related-entry-deleted-badge"
                                className="shrink-0 rounded-full border border-white/[0.12] px-2 py-0.5 text-[var(--text-caption)] text-[var(--color-muted)]"
                                style={{ fontFamily: 'var(--font-order)' }}
                              >
                                {t('relatedEntryDeletedBadge')}
                              </span>
                            )}
                          </span>
                          <span className="shrink-0 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                            {related.date}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </motion.div>
          )}

          {/* Pending Candidate Related Entries (separate from resolved incoming backlinks) */}
          {reviewModeRequested && !isEditing && relatedCandidates.length > 0 && (
            <motion.div variants={itemVariants} ref={candidatesSectionRef}>
              <Slab intent="stage" className="p-5 sm:p-6" testId="review-related-candidates">
                <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <p className="li-panel-kicker text-[var(--color-gold)]">
                      {t('reviewRelatedCandidatesKicker')}
                    </p>
                    <h2 className="mt-1 text-base font-normal text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-divine)' }}>
                      {t('reviewRelatedCandidatesTitle')}
                    </h2>
                  </div>
                  <span className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                    {t('reviewSelectedCount', {
                      selected: selectedCandidates.length,
                      total: relatedCandidates.length,
                    })}
                  </span>
                </header>
                <ul className="divide-y divide-white/[0.06]">
                  {relatedCandidates.map((cand) => {
                    const checked = selectedCandidates.includes(cand.rel_path);
                    const hint = cand.reason || cand.abstract || cand.snippet || '';
                    return (
                      <li key={cand.rel_path} className="flex items-start justify-between gap-3 py-2.5 first:pt-1">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <input
                            type="checkbox"
                            aria-label={cand.title || cand.rel_path}
                            checked={checked}
                            onChange={() => toggleCandidateSelection(cand.rel_path)}
                            className="li-gold-checkbox mt-1 shrink-0 cursor-pointer"
                          />
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewCandidate({
                                  relPath: cand.rel_path,
                                  title: cand.title,
                                  date: cand.date,
                                  reason: hint || undefined,
                                })
                              }
                              className="block max-w-full cursor-pointer truncate text-left text-sm text-[var(--color-primary)] transition-colors hover:text-[var(--color-gold)]"
                            >
                              {cand.title || cand.rel_path}
                            </button>
                            {hint && (
                              <p className="mt-0.5 line-clamp-2 text-xs text-[var(--color-secondary)]">
                                {hint}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2.5">
                          {cand.date && (
                            <span className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                              {cand.date}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewCandidate({
                                relPath: cand.rel_path,
                                title: cand.title,
                                date: cand.date,
                                reason: hint || undefined,
                              })
                            }
                            className="cursor-pointer rounded-full border border-white/[0.12] px-2.5 py-0.5 text-xs text-[var(--color-cyan)] transition-colors hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)]"
                            style={{ fontFamily: 'var(--font-order)' }}
                          >
                            {t('reviewPreviewButton')}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-4 flex flex-wrap items-center justify-end gap-3 border-t border-white/[0.08] pt-4">
                  {confirmError && (
                    <p role="alert" className="mr-auto text-xs text-[var(--color-coral)]">
                      {confirmError}
                    </p>
                  )}
                  <button
                    type="button"
                    data-testid="review-candidates-apply-button"
                    disabled={confirmJournal.isPending}
                    onClick={() => void handleConfirmReview()}
                    className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2 text-xs uppercase tracking-wider text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/70 hover:bg-[var(--color-gold-20)] disabled:opacity-50"
                    style={{ fontFamily: 'var(--font-control)' }}
                  >
                    {finishReviewLabel}
                  </button>
                </div>
              </Slab>
            </motion.div>
          )}

          {/* 3-State Backlinks Panel Shell (resolved / empty / unindexed) */}
          <motion.div variants={itemVariants}>
            <section
              data-testid="journal-backlinks-section"
              data-backlinks-status={backlinksStatus}
              data-surface-tier="ruled"
              className="li-ruled pt-5"
              aria-label={t('backlinksTitle')}
            >
              <header className="mb-3 flex items-baseline justify-between gap-3">
                <h2 className="text-base font-normal text-[var(--color-gold)]" style={{ fontFamily: 'var(--font-divine)' }}>
                  {t('backlinksTitle')}
                </h2>
                <span className="li-panel-kicker">{t('backlinksKicker')}</span>
              </header>

              {backlinksStatus === 'resolved' && backlinkedBy.length > 0 ? (
                <ul className="divide-y divide-white/[0.06]">
                  {backlinkedBy.map((ref) => {
                    const locator = (ref.relPath ?? ref.id).split('/').pop()?.replace(/\.md$/i, '') ?? '';
                    return (
                      <li key={ref.relPath ?? ref.id} className="py-2.5">
                        <Link
                          to={buildEntryHref(ref)}
                          className="flex items-baseline justify-between gap-4 text-sm text-[var(--color-primary)] transition-colors duration-300 hover:text-[var(--color-gold)]"
                        >
                          <span className="min-w-0 truncate">{ref.title.trim() || locator}</span>
                          {ref.date && (
                            <span className="shrink-0 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                              {ref.date}
                            </span>
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : backlinksStatus === 'unindexed' ? (
                <div className="space-y-1.5 text-sm text-[var(--color-secondary)]">
                  <p>{t('backlinksUnindexed')}</p>
                  <p className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                    {t('backlinksUnindexedCommand')}
                  </p>
                </div>
              ) : (
                <p className="text-sm text-[var(--color-secondary)]">
                  {t('backlinksEmpty')}
                </p>
              )}
            </section>
          </motion.div>

          {!isEditing && entryKind !== 'digest' && (
            <motion.div variants={itemVariants}>
              <AdjacentEntryLinks relPath={viewJournal.relPath ?? viewJournal.id} />
            </motion.div>
          )}
        </div>
      </motion.div>
    </>
  );
}
