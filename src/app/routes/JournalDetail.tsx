import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { motion, AnimatePresence } from 'motion/react';
import { PageLoader } from '@/components/celestial/CelestialLoader';
import { DeleteEntryDialog } from '@/components/journal/DeleteEntryDialog';
import {
  splitAttachments,
  type JournalRouteState,
} from '@/components/journal/journal-detail-helpers';
import { JournalAdjacentLinks } from '@/components/journal/JournalAdjacentLinks';
import { JournalDigestSection } from '@/components/journal/JournalDigestSection';
import { JournalEditForm } from '@/components/journal/JournalEditForm';
import { JournalEntryHeader } from '@/components/journal/JournalEntryHeader';
import { JournalFileAttachments } from '@/components/journal/JournalFileAttachments';
import {
  JournalBacklinksSection,
  JournalRelatedEntriesSection,
} from '@/components/journal/JournalLinkSections';
import { JournalMetadataPanel } from '@/components/journal/JournalMetadataPanel';
import { JournalPhotoGallery } from '@/components/journal/JournalPhotoStrip';
import { JournalPreviewModal } from '@/components/journal/JournalPreviewModal';
import {
  JournalDeletedOutcomeView,
  JournalRestoredWarnings,
  JournalUnavailableView,
} from '@/components/journal/JournalRecoveryViews';
import {
  JournalReviewBanner,
  JournalReviewCandidates,
} from '@/components/journal/JournalReviewSection';
import { ScrollProgress, ScrollToTop } from '@/components/journal/JournalScrollAffordances';
import { MarkdownRenderer } from '@/components/journal/MarkdownRenderer';
import { MediaLightbox, type MediaLightboxAttachment } from '@/components/journal/MediaLightbox';
import { Slab } from '@/components/surface';
import { useCanonicalEntry } from '@/hooks/journal/useCanonicalEntry';
import { useJournalDeleteFlow } from '@/hooks/journal/useJournalDeleteFlow';
import { useJournalDigestLinks } from '@/hooks/journal/useJournalDigestLinks';
import { useJournalEditSession } from '@/hooks/journal/useJournalEditSession';
import { useJournalReviewSession } from '@/hooks/journal/useJournalReviewSession';
import { useTranslation } from '@/hooks/useTranslation';
import { stripTitleHeading } from '@/lib/journal-heading';
import { parseJournalRouteLocator } from '@/lib/v1-contract';

const SAVED_NOTICE_MS = 4000;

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
 * Which entry the address names. `?mode=edit` and `?review=1` are views of the
 * same entry; a digest is its date, however the address spells it.
 */
function resolveEntryKey(id: string, searchParams: URLSearchParams): string {
  const locator = parseJournalRouteLocator(id, searchParams);
  return locator.kind === 'digest' ? `digest:${locator.date ?? locator.digest_id}` : `entry:${id}`;
}

/**
 * JournalDetail - 日志详情（展卷页）
 * The route only names the entry on screen. All state about an entry lives below
 * the key, so moving to another entry starts from nothing.
 */
export default function JournalDetail() {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const id = params['*'] ?? '';
  return <JournalDetailView key={resolveEntryKey(id, searchParams)} id={id} />;
}

/**
 * Magazine-style reading layout with ceremonial entrance animation,
 * scroll progress, and scroll-to-top.
 */
function JournalDetailView({ id }: { id: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const fragmentNotice = (location.state as JournalRouteState | null)?.fragmentNotice ?? null;
  const reviewModeRequested = searchParams.get('review') === '1';

  const { journal, hasOverride, isLoading, error, refetch, adoptCanonical } = useCanonicalEntry(id, searchParams);
  const access = { id, journal, refetch, adoptCanonical };
  const edit = useJournalEditSession({ ...access, editModeRequested: searchParams.get('mode') === 'edit' });
  const review = useJournalReviewSession(access);
  const removal = useJournalDeleteFlow(access);
  const digestLinks = useJournalDigestLinks(access);
  const [previewAttachment, setPreviewAttachment] = useState<MediaLightboxAttachment | null>(null);
  const closePreview = useCallback(() => setPreviewAttachment(null), []);
  const candidatesSectionRef = useRef<HTMLDivElement | null>(null);

  const { savedNotice, dismissSavedNotice } = edit;
  const { restoredNotice, restoredHasWarnings, dismissRestoredNotice } = removal;
  // One timer for both header notices; restore warnings stay until dismissed.
  useEffect(() => {
    if (!savedNotice && (!restoredNotice || restoredHasWarnings)) return undefined;
    const timer = window.setTimeout(() => {
      dismissSavedNotice();
      if (!restoredHasWarnings) dismissRestoredNotice();
    }, SAVED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [dismissRestoredNotice, dismissSavedNotice, restoredHasWarnings, restoredNotice, savedNotice]);

  if (isLoading) {
    return (
      <div className="li-workbench mx-auto px-6 py-20">
        <PageLoader />
      </div>
    );
  }

  const restoreControls = {
    restoreError: removal.restoreError,
    restoreRefreshFailed: removal.restoreRefreshFailed,
    isRestoring: removal.isRestoring,
    onBack: () => navigate(-1),
    onRestore: (relPath: string) => void removal.restore(relPath),
    onRetryRefresh: () => void removal.retryRestoreReload(),
  };

  if (removal.deletedOutcome) {
    return <JournalDeletedOutcomeView outcome={removal.deletedOutcome} {...restoreControls} />;
  }

  // A copy read back by this page outranks a stale load error.
  if (!journal || (!hasOverride && error)) {
    return <JournalUnavailableView id={id} error={error} onRetry={() => refetch()} {...restoreControls} />;
  }

  const entryKind = journal.entryKind ?? 'journal';
  const { isEditing } = edit;
  // A fragment's form only lists its files, so they stay on the page while editing.
  const coveredByForm = isEditing && entryKind !== 'fragment';
  const { photos, files } = splitAttachments(journal.attachments);

  return (
    <>
      <ScrollProgress />
      <ScrollToTop aboveDock={isEditing} />
      {previewAttachment && (
        <MediaLightbox
          attachment={previewAttachment}
          attachments={photos}
          onSelect={setPreviewAttachment}
          onClose={closePreview}
        />
      )}
      {review.previewTarget && (
        <JournalPreviewModal
          target={review.previewTarget}
          selected={review.selected.includes(review.previewTarget.relPath)}
          onToggleSelect={review.toggleCandidate}
          onClose={review.closePreview}
        />
      )}
      {edit.isEditable && removal.canDelete && (
        <DeleteEntryDialog
          open={removal.isDialogOpen}
          entryId={journal.relPath ?? id}
          entryTitle={journal.title}
          entryDate={journal.date}
          entryKind={entryKind}
          onClose={removal.closeDialog}
          onDeleted={removal.completeDelete}
          onAlreadyDeleted={removal.markAlreadyDeleted}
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

          {restoredHasWarnings && restoredNotice && (
            <motion.div variants={itemVariants}>
              <JournalRestoredWarnings notice={restoredNotice} onDismiss={dismissRestoredNotice} />
            </motion.div>
          )}

          {/* Incomplete Dedupe Scan Warning (CLI v2.0.0 §3.3) */}
          {fragmentNotice?.dedupeIncomplete && (
            <motion.div variants={itemVariants}>
              <div
                data-testid="fragment-dedupe-incomplete-banner"
                role="status"
                className="rounded-xl border border-[var(--color-amber)]/35 bg-[var(--color-amber)]/10 px-4 py-3 text-xs text-[var(--color-gold)] font-order"
              >
                {t('captureDedupeIncompleteBanner')}
              </div>
            </motion.div>
          )}

          {reviewModeRequested && !isEditing && (
            <motion.div variants={itemVariants}>
              <JournalReviewBanner
                saveFirst={review.saveFirst}
                candidateCount={review.candidates.length}
                selectedCount={review.selected.length}
                confirmError={review.confirmError}
                isConfirming={review.isConfirming}
                onJumpToCandidates={() => candidatesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                onEdit={edit.requestEdit}
                onConfirm={() => void review.confirm()}
              />
            </motion.div>
          )}

          {/* Journal Content — Scheme C Luminous Slab Magazine Reader */}
          <motion.div variants={cardRevealVariants}>
            {/* Clipped rather than hidden while editing: a hidden overflow would hold the save dock in place. */}
            <Slab intent="stage" className={`p-6 max-sm:p-5 ${isEditing ? 'overflow-clip!' : ''}`}>
              <div className={isEditing ? 'hidden' : undefined}>
                <JournalEntryHeader
                  journal={journal}
                  isEditable={edit.isEditable}
                  canDelete={removal.canDelete}
                  onEdit={edit.requestEdit}
                  onDelete={removal.openDialog}
                />

                {!isEditing && photos.length > 0 && (
                  <JournalPhotoGallery
                    key={journal.relPath ?? journal.id}
                    photos={photos}
                    onOpen={setPreviewAttachment}
                  />
                )}

                {/* Content */}
                <div className="border-t border-white/[0.06] pt-6">
                  <div>
                    {entryKind === 'fragment' ? (
                      <p
                        className="whitespace-pre-wrap text-lg leading-relaxed text-[var(--color-primary)] font-narrative"
                      >
                        {journal.content}
                      </p>
                    ) : (
                      <MarkdownRenderer
                        content={stripTitleHeading(journal.content, journal.title).body}
                        editorialDropCap={entryKind === 'journal'}
                      />
                    )}
                  </div>
                </div>

                {entryKind === 'digest' && <JournalDigestSection journal={journal} links={digestLinks} />}
              </div>
              {edit.formProps && <JournalEditForm {...edit.formProps} />}
            </Slab>
          </motion.div>

          {files.length > 0 && !coveredByForm && (
            <motion.div variants={itemVariants}>
              <JournalFileAttachments files={files} />
            </motion.div>
          )}

          {/* Metadata Panel */}
          <motion.div variants={itemVariants}>
            <JournalMetadataPanel hideHeaderFields metadata={{
              date: journal.date,
              topics: journal.topics,
              moods: journal.moods,
              people: journal.people,
              tags: journal.tags ?? [],
              abstract: journal.abstract ?? '',
              location: journal.location ?? '',
              weather: journal.weather ?? '',
              project: journal.project ?? '',
              links: journal.links ?? [],
              wordCount: journal.wordCount,
            }} />
          </motion.div>

          {entryKind !== 'digest' && (journal.relatedEntries ?? []).length > 0 && !coveredByForm && (
            <motion.div variants={itemVariants}>
              <JournalRelatedEntriesSection journal={journal} />
            </motion.div>
          )}

          {reviewModeRequested && !isEditing && review.candidates.length > 0 && (
            <motion.div variants={itemVariants} ref={candidatesSectionRef}>
              <JournalReviewCandidates
                candidates={review.candidates}
                selected={review.selected}
                confirmError={review.confirmError}
                isConfirming={review.isConfirming}
                onToggle={review.toggleCandidate}
                onPreview={review.openPreview}
                onConfirm={() => void review.confirm()}
              />
            </motion.div>
          )}

          <motion.div variants={itemVariants}>
            <JournalBacklinksSection journal={journal} />
          </motion.div>

          {!isEditing && entryKind !== 'digest' && (
            <motion.div variants={itemVariants}>
              <JournalAdjacentLinks relPath={journal.relPath ?? journal.id} />
            </motion.div>
          )}
        </div>
      </motion.div>
    </>
  );
}
