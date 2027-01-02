import React, { Suspense, useCallback, useState, useRef, useEffect } from 'react';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { motion, AnimatePresence } from 'motion/react';
import { GlassCard } from '@/components/celestial/GlassCard';
import { Slab } from '@/components/surface';
import { AttachmentPicker } from '@/components/editor/AttachmentPicker';
import { SimpleEditor } from '@/components/editor/SimpleEditor';
import { MetadataSidebar } from '@/components/editor/MetadataSidebar';
import { HeroScreen, SavingScreen } from '@/components/editor/HeroWelcomeCopy';
import { WriteActionBar } from '@/components/editor/WriteActionBar';
import { WriteEditorHeader } from '@/components/editor/WriteEditorHeader';
import { WriteStatusNotices } from '@/components/editor/WriteStatusNotices';
import { ChronologicalGreetings } from '@/components/celestial/ChronologicalGreetings';
import { useHealthCheck } from '@/hooks/useJournals';
import { filePreviewKey, useFilePreviews } from '@/hooks/useFilePreviews';
import { useSettled } from '@/hooks/useSettled';
import { forgetMetadataProposal } from '@/hooks/editor/useMetadataProposal';
import { useWriteDraftCache } from '@/hooks/editor/useWriteDraftCache';
import { useWriteReturnLock, useWriteSubmission } from '@/hooks/editor/useWriteSubmission';
import {
  isFilledTextEdited,
  isStillFilled,
  useJournalDraftStore,
  type JournalMetadata,
} from '@/stores/journal-draft';
import { useUIStore } from '@/stores/ui';
import { useTranslation } from '@/hooks/useTranslation';
import { getAppScrollTop, scrollAppTo } from '@/lib/scroll-container';
import { isSmartCapabilityUnavailable } from '@/lib/health-status';
import {
  clearJournalDraft,
  createJournalDraftScope,
  hasRecoverableJournalDraft,
  writeJournalDraft,
} from '@/lib/journal-draft-cache';

const LazyEmptyState = React.lazy(() => import('@/app/routes/EmptyState'));

/** Idle time before the focus-mode exit hint fades in; with its 1100ms fade it is fully visible at 5s. */
const ZEN_EXIT_HINT_IDLE_MS = 3900;

/** Typing pause before the collapsed row says the text moved past its metadata. */
const REFILL_PROMPT_SETTLE_MS = 1500;

const draftScope = createJournalDraftScope({});

/**
 * TheCore - 写入 (Write)
 * Coming back while an entry is still being saved waits for that save: the
 * draft on screen would be the entry being stored, and anything added to it
 * would be cleared when the save ends.
 */
export default function TheCore() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const editId = searchParams.get('edit');
  const waiting = useWriteReturnLock(navigate);

  // Old links. Entries are edited on their own page, which notices when the
  // stored text changed in the meantime.
  if (editId) return <Navigate to={`/journal/${editId}?mode=edit`} replace />;
  if (waiting) return <SavingScreen />;
  return <WriteSurface />;
}

/**
 * Minimalist shell: the editor is live immediately on `/` (no hero gate, no
 * fake save ceremony) — write, save, land on the entry.
 */
function WriteSurface() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t, lang } = useTranslation();
  const draft = useJournalDraftStore();
  const { filled, saving } = draft;
  const setDraftContent = draft.setContent;
  const updateDraftMetadata = draft.updateMetadata;
  const setDraftFilled = draft.setFilled;
  const { enterEtherDissolve, exitEtherDissolve, isEtherDissolve, homeActivated, setHomeActivated } = useUIStore();
  const [showMetadata, setShowMetadata] = useState(false);
  // Stays mounted once opened, so a fill keeps running while it is collapsed.
  const [metadataMounted, setMetadataMounted] = useState(false);
  const [metadataFilling, setMetadataFilling] = useState(false);
  const [refillSignal, setRefillSignal] = useState(0);
  const [showAttachments, setShowAttachments] = useState(false);
  const [zenChromeAwake, setZenChromeAwake] = useState(false);
  const [zenExitHintVisible, setZenExitHintVisible] = useState(false);
  const { attachments, attachmentsRef, setAttachments, changeAttachments } = useWriteDraftCache({
    draftScope,
    content: draft.content,
    metadata: draft.metadata,
    filled,
    setContent: draft.setContent,
    updateMetadata: draft.updateMetadata,
    setFilled: draft.setFilled,
    refreshDateIfPristine: draft.refreshDateIfPristine,
  });
  const attachmentPreviews = useFilePreviews(attachments);
  const editorCardRef = useRef<HTMLDivElement>(null);
  const saveStatusRef = useRef<HTMLDivElement>(null);
  const focusEditorAfterFirstUseActivationRef = useRef(false);
  // The start screen puts the caret in the editor; Zen waits for the first word or click.
  const quietFocusRef = useRef(false);
  const wasEtherDissolveRef = useRef(false);

  const structuredMetadataCount = [
    Boolean(draft.metadata.title?.trim()),
    draft.metadata.topics.some((topic) => topic.trim().length > 0),
    draft.metadata.moods.some((mood) => mood.trim().length > 0),
    draft.metadata.people.some((person) => person.trim().length > 0),
    Boolean(draft.metadata.location.trim()),
    Boolean(draft.metadata.weather.trim()),
    Boolean(draft.metadata.project.trim()),
    Boolean(draft.metadata.abstract?.trim()),
    draft.metadata.tags?.some((tag) => tag.trim().length > 0) ?? false,
    draft.metadata.links?.some((link) => link.trim().length > 0) ?? false,
  ].filter(Boolean).length;
  const hasStructuredCaptureInput = structuredMetadataCount > 0;

  const {
    saveError,
    captureNotice,
    captureSnapshot,
    dedupeConflictExisting,
    canSubmitCapture,
    isMutationPending,
    handleSave,
    handleFreshKeySubmit,
    handleUnlockRetrySnapshot,
    handleResendUnappliedPhotos,
    dismissCaptureNotice,
  } = useWriteSubmission({
    draftScope,
    content: draft.content,
    metadata: draft.metadata,
    hasStructuredCaptureInput,
    attachments,
    attachmentsRef,
    setAttachments,
    resetDraft: draft.reset,
    onBeforeNavigate: () => {
      setShowMetadata(false);
      setMetadataMounted(false);
      setShowAttachments(false);
    },
    setHomeActivated,
    navigate,
  });

  // Data fetching
  const { data: healthData, isLoading: healthLoading, isError: healthUnavailable } = useHealthCheck();
  const smartCapabilityAvailable = !healthUnavailable && !isSmartCapabilityUnavailable(healthData);

  // Direct `/home` navigation activates the write surface immediately; `/`
  // opens on the full-bright game-cover Hero Screen until clicked or dismissed.
  const isDirectWriteRoute = location.pathname.startsWith('/home');
  // A running save keeps its own page on screen, even if the cover is asked for meanwhile.
  const isWriteBusy = saving || isMutationPending;
  const writeSurfaceActive = homeActivated || isDirectWriteRoute || isWriteBusy;

  const showEmptyState =
    !writeSurfaceActive &&
    !healthLoading &&
    healthData?.health?.journal_count === 0;
  const showHeroScreen = !writeSurfaceActive && !showEmptyState;
  const isSnapshotLocked =
    captureSnapshot?.state === 'unknown' || captureSnapshot?.state === 'partial_attachments';
  const isWriteCompact =
    !showHeroScreen
    && !showMetadata
    && !showAttachments
    && !isSnapshotLocked
    && !dedupeConflictExisting
    && !saveError
    && !captureNotice;
  const actionBarCollapsed =
    isEtherDissolve
    && !showMetadata
    && !showAttachments
    && !zenChromeAwake
    && !isWriteBusy
    && !saveError
    && !captureNotice
    && !isSnapshotLocked
    && !dedupeConflictExisting;

  // With the action bar tucked away nothing on screen says how to leave focus mode,
  // so a quiet hint appears once typing pauses. Every keystroke restarts the wait.
  useEffect(() => {
    if (!actionBarCollapsed) return;
    const timer = window.setTimeout(() => setZenExitHintVisible(true), ZEN_EXIT_HINT_IDLE_MS);
    return () => {
      window.clearTimeout(timer);
      setZenExitHintVisible(false);
    };
  }, [actionBarCollapsed, draft.content]);

  // Three English labels fill a 360px phone on their own; the Chinese ones leave room for icons.
  const trayIconClass = lang === 'en' ? 'max-sm:hidden' : '';
  const trayPaddingClass = lang === 'en' ? 'max-sm:px-1.5' : 'max-sm:px-2.5';
  const attachmentCountLabel = attachments.length > 0 ? ` (${attachments.length})` : '';
  const submitLabel = hasStructuredCaptureInput ? t('saveJournal') : t('saveFragment');
  const settledContent = useSettled(draft.content, REFILL_PROMPT_SETTLE_MS);
  const suggestRefill = isFilledTextEdited(filled, settledContent);
  const showFragmentModeHint =
    !hasStructuredCaptureInput
    && draft.content.trim().length > 0
    && !showMetadata
    && !showAttachments
    && !saveError
    && !captureNotice
    && !isSnapshotLocked
    && !dedupeConflictExisting;

  // A save started from the foot of the metadata panel can fail far above the button.
  useEffect(() => {
    if (saveError || captureNotice || isSnapshotLocked) {
      saveStatusRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [saveError, captureNotice, isSnapshotLocked]);

  useEffect(() => {
    if (wasEtherDissolveRef.current && !isEtherDissolve && import.meta.env.MODE !== 'test') {
      if (getAppScrollTop() > 0) {
        scrollAppTo(0, 'smooth');
      }
    }
    wasEtherDissolveRef.current = isEtherDissolve;
  }, [isEtherDissolve]);

  useEffect(() => {
    if (!isEtherDissolve && zenChromeAwake) {
      setZenChromeAwake(false);
    }
  }, [isEtherDissolve, zenChromeAwake]);

  // Click-outside to exit zen mode — must be before any conditional returns
  useEffect(() => {
    if (!isEtherDissolve) return;

    const handleClickOutside = (e: Event) => {
      const target = e.target as Node;
      const isInsideEditor = editorCardRef.current?.contains(target);
      const isInsideDrawer = target instanceof Element && target.closest('.write-drawer-slot');

      if (!isInsideEditor && !isInsideDrawer) {
        exitEtherDissolve();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('pointerdown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('pointerdown', handleClickOutside);
    };
  }, [isEtherDissolve, exitEtherDissolve]);

  useEffect(() => {
    if (!writeSurfaceActive && isEtherDissolve) {
      exitEtherDissolve();
    }
  }, [writeSurfaceActive, isEtherDissolve, exitEtherDissolve]);

  useEffect(() => {
    if (!writeSurfaceActive || !focusEditorAfterFirstUseActivationRef.current) return;

    const editor = document.getElementById('editor-textarea');
    if (!editor) return;

    editor.focus();
    focusEditorAfterFirstUseActivationRef.current = false;
  }, [writeSurfaceActive]);

  useEffect(() => {
    const root = document.documentElement;

    if (!showHeroScreen) {
      root.classList.remove('li-hero-scroll-lock');
      return;
    }

    if (import.meta.env.MODE !== 'test') {
      scrollAppTo(0, 'auto');
    }
    root.classList.add('li-hero-scroll-lock');
    return () => root.classList.remove('li-hero-scroll-lock');
  }, [showHeroScreen]);

  const leaveHeroScreen = useCallback(() => {
    // Not on touch screens, where this would raise the keyboard uninvited.
    const canType = Boolean(window.matchMedia?.('(hover: hover) and (pointer: fine)').matches);
    focusEditorAfterFirstUseActivationRef.current = canType;
    quietFocusRef.current = canType;
    setHomeActivated(true);
  }, [setHomeActivated]);

  useEffect(() => {
    if (!showHeroScreen) return;
    const handleHeroKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        leaveHeroScreen();
      }
    };
    window.addEventListener('keydown', handleHeroKey);
    return () => window.removeEventListener('keydown', handleHeroKey);
  }, [showHeroScreen, leaveHeroScreen]);

  const handleFirstUseWriteClick = () => {
    focusEditorAfterFirstUseActivationRef.current = true;
    setHomeActivated(true);
  };

  // Show EmptyState when user has zero journals
  if (showEmptyState) {
    return (
      <Suspense fallback={null}>
        <LazyEmptyState onWriteClick={handleFirstUseWriteClick} />
      </Suspense>
    );
  }

  const handleEditorFocus = () => {
    if (!isEtherDissolve && !quietFocusRef.current) {
      enterEtherDissolve();
    }
  };

  const endQuietFocus = () => {
    if (!quietFocusRef.current) return;
    quietFocusRef.current = false;
    enterEtherDissolve();
  };

  const wakeZenChrome = () => {
    if (isEtherDissolve && !showMetadata && !showAttachments) {
      setZenChromeAwake(true);
    }
  };

  const settleZenChrome = () => {
    if (!showMetadata && !showAttachments) {
      setZenChromeAwake(false);
    }
  };

  // Reliable pointer-move wake/settle: anywhere below the text (including card padding) wakes
  // the tray, and it settles 136px up, clear of the tray's own band, so it never flickers or
  // misses pointers that were already resting in the lower region when Zen engaged.
  const handleEditorCardPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isEtherDissolve || showMetadata || showAttachments || event.pointerType === 'touch') {
      return;
    }
    const cardEl = editorCardRef.current;
    if (!cardEl) return;
    const rect = cardEl.getBoundingClientRect();
    const distanceFromBottom = rect.bottom - event.clientY;
    const textBottom = cardEl.querySelector('#editor-textarea')?.getBoundingClientRect().bottom ?? rect.bottom;
    if (event.clientY >= textBottom && distanceFromBottom >= 0) {
      if (!zenChromeAwake) setZenChromeAwake(true);
    } else if (distanceFromBottom > 136) {
      if (zenChromeAwake) setZenChromeAwake(false);
    }
  };

  const persistDraftNow = () => {
    const { content, metadata, filled: currentFilled } = useJournalDraftStore.getState();
    if (hasRecoverableJournalDraft(content, metadata)) {
      writeJournalDraft(draftScope, { content, metadata, filled: currentFilled });
      return;
    }

    clearJournalDraft(draftScope);
  };

  const handleDraftContentChange = (content: string) => {
    endQuietFocus();
    setDraftContent(content);
    if (!content.trim() && filled) {
      // What was filled in described the text that is gone.
      const stale = (Object.keys(filled.values) as (keyof JournalMetadata)[])
        .filter((field) => isStillFilled(draft.metadata, filled, field))
        .map((field) => [field, Array.isArray(draft.metadata[field]) ? [] : '']);
      setDraftFilled(null);
      updateDraftMetadata(Object.fromEntries(stale));
      forgetMetadataProposal();
    }
    persistDraftNow();
  };

  const handleMetadataUpdate = (metadata: Partial<JournalMetadata>) => {
    updateDraftMetadata(metadata);
    persistDraftNow();
  };

  const openMetadata = () => {
    setShowAttachments(false);
    setMetadataMounted(true);
    setShowMetadata(true);
    setZenChromeAwake(false);
  };

  const handleRefillMetadata = () => {
    openMetadata();
    setRefillSignal((signal) => signal + 1);
  };

  const handleClearStructuredMetadata = () => {
    setDraftFilled(null);
    forgetMetadataProposal();
    setMetadataMounted(false);
    setMetadataFilling(false);
    setRefillSignal(0);
    const cleared = {
      title: '',
      topics: [],
      moods: [],
      people: [],
      location: '',
      weather: '',
      project: '',
      abstract: '',
      tags: [],
      links: [],
    };
    updateDraftMetadata(cleared);
    persistDraftNow();
  };

  // Toggle metadata panel (mutually exclusive with attachments)
  const toggleMetadata = () => {
    if (!showMetadata) {
      openMetadata();
      return;
    }
    setShowMetadata(false);
    setZenChromeAwake(false);
  };

  // Toggle attachments panel (mutually exclusive with metadata)
  const toggleAttachments = () => {
    setShowAttachments(prev => {
      const next = !prev;
      if (next) setShowMetadata(false);
      setZenChromeAwake(false);
      return next;
    });
  };

  return (
    <div
      className={`li-page-shell ${
        showHeroScreen
          ? 'li-page-shell--hero'
          : isWriteCompact
            ? 'li-page-shell--write-compact'
            : ''
      }`}
    >
      {/* Game-cover Hero Screen — full-bright Star-Loom ritual before entering write surface */}
      {showHeroScreen && <HeroScreen onEnter={leaveHeroScreen} />}

      <section
        className={`li-page-composition the-core-composition ${
          !writeSurfaceActive ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
        aria-label={t('remember')}
      >
        {/* Greeting Section — pure opacity dissolve in zen mode (zero layout reflow) */}
        <div className={`li-page-header home-greeting-slot max-sm:[--li-page-header-gap:0.5rem] ${
          isEtherDissolve ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}>
          <ChronologicalGreetings />
        </div>

        {/* Editor Section — hidden before the write surface is activated */}
        <div className={`li-workbench home-editor-stage transition-[opacity,transform] duration-[1200ms] ease-[cubic-bezier(0.23,1,0.32,1)] ${
          isEtherDissolve ? 'home-editor-stage--zen' : ''
        }`}>
          <div
            ref={editorCardRef}
            data-keyboard-frame
            onPointerMove={handleEditorCardPointerMove}
            onPointerLeave={(event) => {
              if (event.pointerType !== 'touch') settleZenChrome();
            }}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && canSubmitCapture && !isWriteBusy) {
                event.preventDefault();
                void handleSave();
              }
            }}
          >
            {/* Scope both relative positioning (for .zen-glow-layer) and aria-busy strictly
                to the editor card so hints/banners below </GlassCard> never stretch the Zen
                border halo and live status announcements are never suppressed while saving. */}
            <div aria-busy={isWriteBusy} className="relative">
            {/* Zen glow lives OUTSIDE the card so GlassCard's overflow-hidden
                never clips the outer golden halo. */}
            <div
              className={`zen-glow-layer ${isEtherDissolve ? 'zen-glow-layer--active' : ''}`}
              aria-hidden="true"
              data-testid="zen-glow-layer"
            />
            <GlassCard
              className={`ether-editor-card p-8 max-sm:px-5 max-sm:py-6 ${
                isEtherDissolve ? 'ether-dissolve-bottle' : ''
              }`}
              glowEffect={false}
            >
            <WriteEditorHeader
              isEtherDissolve={isEtherDissolve}
              hasStructuredCaptureInput={hasStructuredCaptureInput}
              showMetadata={showMetadata}
              suggestRefill={suggestRefill}
              structuredMetadataCount={structuredMetadataCount}
              isWriteBusy={isWriteBusy}
              onRefillMetadata={handleRefillMetadata}
              onClearStructuredMetadata={handleClearStructuredMetadata}
            />
            {/* Editor — yields the tray band to the action buttons, and fills it while they are tucked away */}
            <SimpleEditor
              content={draft.content}
              onChange={handleDraftContentChange}
              placeholder={t('quickWritePlaceholder')}
              showToolbar={false}
              onFocus={handleEditorFocus}
              onSurfaceTap={() => {
                endQuietFocus();
                settleZenChrome();
              }}
              etherDissolve={isEtherDissolve}
              reserveTrayClearance={true}
              trayCollapsed={actionBarCollapsed}
              exitHintVisible={zenExitHintVisible}
              readOnly={isWriteBusy}
            />

            <WriteActionBar
              isEtherDissolve={isEtherDissolve}
              actionBarCollapsed={actionBarCollapsed}
              showMetadata={showMetadata}
              showAttachments={showAttachments}
              metadataFilling={metadataFilling}
              isWriteBusy={isWriteBusy}
              canSubmitCapture={canSubmitCapture}
              submitLabel={submitLabel}
              attachmentCountLabel={attachmentCountLabel}
              trayPaddingClass={trayPaddingClass}
              trayIconClass={trayIconClass}
              onToggleMetadata={toggleMetadata}
              onToggleAttachments={toggleAttachments}
              onSave={handleSave}
              onWakeZenChrome={wakeZenChrome}
              onSettleZenChrome={settleZenChrome}
            />
            </GlassCard>
            </div>

            <WriteStatusNotices
              statusRef={saveStatusRef}
              isWriteBusy={isWriteBusy}
              saveError={saveError}
              captureNotice={captureNotice}
              onDismissCaptureNotice={dismissCaptureNotice}
              captureSnapshot={captureSnapshot}
              attachmentsCount={attachments.length}
              dedupeConflictExisting={dedupeConflictExisting}
              onRetrySave={handleSave}
              onUnlockRetrySnapshot={handleUnlockRetrySnapshot}
              onResendUnappliedPhotos={handleResendUnappliedPhotos}
              onSubmitAsFreshFragment={handleFreshKeySubmit}
              showFragmentModeHint={showFragmentModeHint}
              isEtherDissolve={isEtherDissolve}
            />
          </div>
        </div>

        {/* Metadata Sidebar — drawer animation */}
        {metadataMounted && (
          <motion.div
            className="write-drawer-slot"
            inert={!showMetadata || isWriteBusy}
            initial={{ height: 0, opacity: 0 }}
            animate={showMetadata ? { height: 'auto', opacity: 1 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.8, ease: [0.23, 1, 0.32, 1] }}
          >
            <MetadataSidebar
              metadata={draft.metadata}
              draftContent={draft.content}
              draftScope={draftScope}
              onUpdate={handleMetadataUpdate}
              filled={filled}
              onFill={draft.fillMetadata}
              onFillingChange={setMetadataFilling}
              open={showMetadata}
              refillSignal={refillSignal}
              smartCapabilityAvailable={smartCapabilityAvailable}
              onSave={() => void handleSave()}
              saveDisabled={!canSubmitCapture}
              isSaving={isWriteBusy}
              saveLabel={hasStructuredCaptureInput ? undefined : submitLabel}
            />
          </motion.div>
        )}

        {/* Attachment Panel — drawer animation */}
        <AnimatePresence>
          {showAttachments && (
            <motion.div
              className="write-drawer-slot"
              inert={isWriteBusy}
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.8, ease: [0.23, 1, 0.32, 1] }}
            >
              <Slab intent="stage" className="p-6">
                <h3 className="text-base font-semibold text-[var(--color-primary)] mb-5">{t('attachments')}</h3>
                <AttachmentPicker
                  rows={attachments.map((file) => ({
                    key: filePreviewKey(file),
                    name: file.name,
                    previewUrl: attachmentPreviews[filePreviewKey(file)],
                    sizeBytes: file.size,
                  }))}
                  onAdd={(files) => changeAttachments((prev) => [...prev, ...files])}
                  onRemove={(index) => changeAttachments((prev) => prev.filter((_, i) => i !== index))}
                />
              </Slab>
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </div>
  );
}
