import React, { Suspense, useCallback, useState, useRef, useEffect, useLayoutEffect } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { motion, AnimatePresence } from 'motion/react';
import { GlassCard } from '@/components/celestial/GlassCard';
import { Slab } from '@/components/surface';
import { AttachmentPicker } from '@/components/editor/AttachmentPicker';
import { SimpleEditor } from '@/components/editor/SimpleEditor';
import { forgetMetadataProposal, MetadataSidebar } from '@/components/editor/MetadataSidebar';
import { CelestialLoader } from '@/components/celestial/CelestialLoader';
import { ChronologicalGreetings } from '@/components/celestial/ChronologicalGreetings';
import { MemoryFragments } from '@/components/celestial/MemoryFragments';
import {
  useCreateFragment,
  useCreateJournal,
  useHealthCheck,
} from '@/hooks/useJournals';
import { filePreviewKey, useFilePreviews } from '@/hooks/useFilePreviews';
import { useSettled } from '@/hooks/useSettled';
import {
  isFilledTextEdited,
  isStillFilled,
  useJournalDraftStore,
  type JournalMetadata,
} from '@/stores/journal-draft';
import { useUIStore } from '@/stores/ui';
import { useTranslation } from '@/hooks/useTranslation';
import { getErrorMessage } from '@/lib/error-messages';
import { getAppScrollTop, scrollAppTo } from '@/lib/scroll-container';
import { isSmartCapabilityUnavailable } from '@/lib/health-status';
import {
  createCaptureMessageId,
  formatLocalArchiveDate,
  formatLocalIsoTimestamp,
  toJournalRouteId,
} from '@/lib/v1-contract';
import {
  clearCaptureSnapshot,
  clearJournalDraft,
  clearJournalDraftAttachments,
  createJournalDraftScope,
  hasRecoverableJournalDraft,
  readCaptureSnapshot,
  readJournalDraft,
  readJournalDraftAttachments,
  saveJournalDraftAttachments,
  writeCaptureSnapshot,
  writeJournalDraft,
  type CaptureSubmissionSnapshot,
} from '@/lib/journal-draft-cache';

const LazyEmptyState = React.lazy(() => import('@/app/routes/EmptyState'));

/** Idle time before the focus-mode exit hint fades in; with its 1100ms fade it is fully visible at 5s. */
const ZEN_EXIT_HINT_IDLE_MS = 3900;

/** Typing pause before the collapsed row says the text moved past its metadata. */
const REFILL_PROMPT_SETTLE_MS = 1500;

const draftScope = createJournalDraftScope({});

/** The cover greets by the hour on the person's own clock. */
function getHeroGreetingKey(hour: number) {
  if (hour >= 5 && hour < 12) return 'heroGreetingMorning';
  if (hour >= 12 && hour < 18) return 'heroGreetingAfternoon';
  if (hour >= 18 && hour < 22) return 'heroGreetingEvening';
  return 'heroGreetingLateNight';
}

/** Words on the cover: today's date, a short greeting and what can be written. */
function HeroWelcomeCopy() {
  const { t, lang } = useTranslation();
  const now = new Date();
  const today = new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    weekday: 'short',
  }).format(now);

  return (
    <div className="hero-welcome-copy text-center">
      <p
        data-testid="hero-welcome-eyebrow"
        className="text-xs max-sm:text-sm text-[var(--color-gold)] tracking-[0.28em] uppercase mb-3"
        style={{
          fontFamily: 'var(--font-divine)',
          textShadow: '0 0 40px rgba(0,0,0,0.9), 0 0 80px rgba(0,0,0,0.6)',
        }}
      >
        {today}
      </p>
      <h1
        data-testid="hero-product-title"
        className="mx-auto max-w-lg px-4 text-balance text-[clamp(1.35rem,2.6vw,1.95rem)] max-sm:text-[clamp(1.25rem,5.8vw,1.65rem)] font-normal leading-snug tracking-[0.06em] text-[var(--color-primary)]"
        style={{
          fontFamily: 'var(--font-divine)',
          textShadow: '0 0 40px rgba(0,0,0,0.9), 0 0 80px rgba(0,0,0,0.6), 0 0 120px rgba(0,0,0,0.3), 0 0 20px rgba(0,0,0,0.9)',
        }}
      >
        {t(getHeroGreetingKey(now.getHours()))}
      </h1>
      <p
        data-testid="hero-tagline"
        className="mx-auto mt-3 max-w-md px-6 text-balance text-sm leading-relaxed text-[var(--color-secondary)]"
        style={{
          fontFamily: 'var(--font-narrative)',
          textShadow: '0 0 30px rgba(0,0,0,0.9), 0 0 60px rgba(0,0,0,0.6)',
        }}
      >
        {t('heroGreetingSubtitle')}
      </p>
    </div>
  );
}

/** Metadata and attachment toggles in the write tray. */
const TRAY_TOGGLE_CLASS =
  'li-ghost-btn flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-xs uppercase tracking-[0.08em] sm:min-w-21 disabled:cursor-not-allowed disabled:opacity-60 max-sm:h-12 max-sm:gap-1 max-sm:py-0 max-sm:normal-case max-sm:tracking-normal';

/** A label as wide as the longer of its two wordings, so switching never moves the next button. */
function SteadyLabel({ children, other }: { children: string; other: string }) {
  return (
    <span
      data-other-label={other}
      className="inline-grid after:invisible after:h-0 after:overflow-hidden after:content-[attr(data-other-label)]"
    >
      {children}
    </span>
  );
}

function SavingScreen() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-center min-h-[60vh]">
      <CelestialLoader text={t('saving')} />
    </div>
  );
}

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
  const saving = useJournalDraftStore((state) => state.saving);
  const [waiting, setWaiting] = useState(saving);

  useEffect(() => {
    if (!waiting || saving) return;
    const outcome = useJournalDraftStore.getState().leftSaveOutcome;
    if (outcome && 'to' in outcome) {
      useJournalDraftStore.setState({ leftSaveOutcome: null });
      navigate(outcome.to, { state: outcome.state });
      return;
    }
    setWaiting(false);
  }, [navigate, saving, waiting]);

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
  const refreshDraftDateIfPristine = draft.refreshDateIfPristine;
  const createFragment = useCreateFragment();
  const createJournal = useCreateJournal();
  const { enterEtherDissolve, exitEtherDissolve, isEtherDissolve, homeActivated, setHomeActivated } = useUIStore();
  const [showMetadata, setShowMetadata] = useState(false);
  // Stays mounted once opened, so a fill keeps running while it is collapsed.
  const [metadataMounted, setMetadataMounted] = useState(false);
  const [metadataFilling, setMetadataFilling] = useState(false);
  const [refillSignal, setRefillSignal] = useState(0);
  const [showAttachments, setShowAttachments] = useState(false);
  const [zenChromeAwake, setZenChromeAwake] = useState(false);
  const [zenExitHintVisible, setZenExitHintVisible] = useState(false);
  const [attachments, setAttachments] = useState<File[]>([]);
  const attachmentsRef = useRef<File[]>(attachments);
  useLayoutEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  const attachmentPreviews = useFilePreviews(attachments);
  const changeAttachments = (change: (previous: File[]) => File[]) => {
    setAttachments((previous) => {
      const next = change(previous);
      attachmentsRef.current = next;
      void saveJournalDraftAttachments(draftScope, next);
      return next;
    });
  };
  const [saveError, setSaveError] = useState<string | null>(() => {
    const outcome = useJournalDraftStore.getState().leftSaveOutcome;
    return outcome && 'error' in outcome ? outcome.error : null;
  });
  const [captureNotice, setCaptureNotice] = useState<{
    message: string;
    linkTo?: string;
  } | null>(() => {
    const outcome = useJournalDraftStore.getState().leftSaveOutcome;
    return outcome && 'notice' in outcome
      ? { message: outcome.notice, linkTo: outcome.noticeLink }
      : null;
  });
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    useJournalDraftStore.setState({ leftSaveOutcome: null });
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [captureSnapshot, setCaptureSnapshot] = useState<CaptureSubmissionSnapshot | null>(null);
  const [dedupeConflictExisting, setDedupeConflictExisting] = useState<string | null>(null);
  const editorCardRef = useRef<HTMLDivElement>(null);
  const saveStatusRef = useRef<HTMLDivElement>(null);
  const focusEditorAfterFirstUseActivationRef = useRef(false);
  // The start screen puts the caret in the editor; Zen waits for the first word or click.
  const quietFocusRef = useRef(false);
  const wasEtherDissolveRef = useRef(false);
  const [draftCacheReady, setDraftCacheReady] = useState(false);
  const [attachmentCacheReady, setAttachmentCacheReady] = useState(false);

  // Data fetching
  const { data: healthData, isLoading: healthLoading, isError: healthUnavailable } = useHealthCheck();
  const smartCapabilityAvailable = !healthUnavailable && !isSmartCapabilityUnavailable(healthData);

  // Direct `/home` navigation activates the write surface immediately; `/`
  // opens on the full-bright game-cover Hero Screen until clicked or dismissed.
  const isDirectWriteRoute = location.pathname.startsWith('/home');
  // A running save keeps its own page on screen, even if the cover is asked for meanwhile.
  const isWriteBusy = saving || createFragment.isPending || createJournal.isPending;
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
  // Three English labels fill a 360px phone on their own; the Chinese ones leave room for icons.
  const trayIconClass = lang === 'en' ? 'max-sm:hidden' : '';
  const trayPaddingClass = lang === 'en' ? 'max-sm:px-1.5' : 'max-sm:px-2.5';
  const attachmentCountLabel = attachments.length > 0 ? ` (${attachments.length})` : '';
  const submitLabel = hasStructuredCaptureInput ? t('saveJournal') : t('saveFragment');
  const settledContent = useSettled(draft.content, REFILL_PROMPT_SETTLE_MS);
  const suggestRefill = isFilledTextEdited(filled, settledContent);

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

  useEffect(() => {
    let cancelled = false;
    setDraftCacheReady(false);
    setAttachmentCacheReady(false);
    setAttachments([]);

    const cachedDraft = readJournalDraft(draftScope);
    const cachedSnapshot = readCaptureSnapshot(draftScope);
    if (cachedSnapshot && (cachedSnapshot.state === 'unknown' || cachedSnapshot.state === 'partial_attachments' || cachedSnapshot.state === 'pending')) {
      const restoredSnapshot: CaptureSubmissionSnapshot =
        cachedSnapshot.state === 'pending'
          ? writeCaptureSnapshot(draftScope, { ...cachedSnapshot, state: 'unknown' })
          : cachedSnapshot;
      setCaptureSnapshot(restoredSnapshot);
      setHomeActivated(true);
    } else {
      setCaptureSnapshot(null);
    }
    setDedupeConflictExisting(null);

    if (cachedDraft) {
      setDraftContent(cachedDraft.content);
      updateDraftMetadata(cachedDraft.metadata);
      setDraftFilled(cachedDraft.filled ?? null);
    } else {
      refreshDraftDateIfPristine();
    }
    setDraftCacheReady(true);

    readJournalDraftAttachments(draftScope)
      .then((cachedAttachments) => {
        if (!cancelled && cachedAttachments.length > 0) {
          setAttachments(cachedAttachments);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAttachmentCacheReady(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    refreshDraftDateIfPristine,
    setDraftContent,
    setDraftFilled,
    setHomeActivated,
    updateDraftMetadata,
  ]);

  useEffect(() => {
    if (!draftCacheReady) return;

    if (hasRecoverableJournalDraft(draft.content, draft.metadata)) {
      writeJournalDraft(draftScope, {
        content: draft.content,
        metadata: draft.metadata,
        filled,
      });
      return;
    }

    clearJournalDraft(draftScope);
  }, [draftCacheReady, draft.content, draft.metadata, filled]);

  useEffect(() => {
    if (!attachmentCacheReady) return;
    void saveJournalDraftAttachments(draftScope, attachments);
  }, [attachmentCacheReady, attachments]);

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

  const finishSaveAndNavigate = async (
    id: string,
    options: { openReviewMode?: boolean; state?: Record<string, unknown> } = {},
  ) => {
    clearJournalDraft(draftScope);
    clearCaptureSnapshot(draftScope);
    await clearJournalDraftAttachments(draftScope);
    forgetMetadataProposal();
    draft.reset();

    // Fragments land directly on the entry with zero friction;
    // structured Journals open in Magazine Review & Confirm mode (?review=1).
    const targetUrl = options.openReviewMode ? `/journal/${id}?review=1` : `/journal/${id}`;
    if (!mountedRef.current) {
      // The person went elsewhere meanwhile: do not pull them away from there.
      useJournalDraftStore.setState({ leftSaveOutcome: { to: targetUrl, state: options.state } });
      return;
    }
    setShowMetadata(false);
    setMetadataMounted(false);
    setShowAttachments(false);
    setCaptureSnapshot(null);
    setDedupeConflictExisting(null);
    setAttachments([]);
    navigate(targetUrl, options.state ? { state: options.state } : undefined);
  };

  const reportSaveError = (message: string) => {
    if (mountedRef.current) setSaveError(message);
    else useJournalDraftStore.setState({ leftSaveOutcome: { error: message } });
  };

  const reportCaptureNotice = (message: string, linkTo?: string) => {
    if (mountedRef.current) setCaptureNotice({ message, linkTo });
    else useJournalDraftStore.setState({ leftSaveOutcome: { notice: message, noticeLink: linkTo } });
  };

  /** Checked synchronously: a second click before the next render must not save twice. */
  const runSave = async (save: () => Promise<void>) => {
    if (useJournalDraftStore.getState().saving) return;
    useJournalDraftStore.setState({ saving: true });
    try {
      await save();
    } finally {
      useJournalDraftStore.setState({ saving: false });
    }
  };

  const canSubmitCapture = hasStructuredCaptureInput
    ? Boolean(draft.content.trim())
    : Boolean(draft.content.trim() || attachments.length > 0);

  const submitFragment = async (override?: {
    forceFreshKey?: boolean;
    replyToId?: string;
    textOverride?: string;
    attachmentsOverride?: File[];
  }) => {
    const activeFiles = override?.attachmentsOverride ?? attachments;
    const textToSend = override?.textOverride ?? draft.content;
    const reuseLocked =
      !override?.forceFreshKey
      && captureSnapshot
      && captureSnapshot.mode === 'fragment'
      && (captureSnapshot.state === 'unknown' || captureSnapshot.state === 'pending');

    const frozenDate = reuseLocked
      ? captureSnapshot.date
      : (draft.metadata.date.trim() || formatLocalArchiveDate());
    const frozenExpressedAt = reuseLocked
      ? captureSnapshot.expressedAt
      : formatLocalIsoTimestamp();
    const frozenMessageId = reuseLocked
      ? captureSnapshot.sourceMessageId
      : createCaptureMessageId();

    const pendingSnapshot = writeCaptureSnapshot(draftScope, {
      mode: 'fragment',
      sourceChannel: 'gui',
      sourceMessageId: frozenMessageId,
      expressedAt: frozenExpressedAt,
      date: frozenDate,
      state: 'pending',
    });
    setCaptureSnapshot(pendingSnapshot);
    setDedupeConflictExisting(null);

    try {
      const result = await createFragment.mutateAsync({
        text: textToSend,
        expressedAt: frozenExpressedAt,
        date: frozenDate,
        sourceChannel: 'gui',
        sourceMessageId: frozenMessageId,
        replyTo: override?.replyToId ? [{ id: override.replyToId }] : undefined,
        attachments: activeFiles.length > 0 ? activeFiles : undefined,
      });

      // Late retry for an already-deleted fragment (CLI §3.1 / 006 §2.1 #5):
      // stop retrying without recreating or navigating into a deleted entry, and
      // never discard newer edits or attachments added while the retry was pending.
      if (result.deleted) {
        clearCaptureSnapshot(draftScope);
        const currentContent = useJournalDraftStore.getState().content;
        const currentFiles = attachmentsRef.current;
        const filesUnchanged =
          currentFiles.length === activeFiles.length
          && currentFiles.every((file, index) => file === activeFiles[index]);
        const draftUnchanged = currentContent === textToSend && filesUnchanged;

        if (draftUnchanged) {
          clearJournalDraft(draftScope);
          await clearJournalDraftAttachments(draftScope);
          forgetMetadataProposal();
          draft.reset();
        }
        if (mountedRef.current) {
          setCaptureSnapshot(null);
          setDedupeConflictExisting(null);
          if (draftUnchanged) {
            attachmentsRef.current = [];
            setAttachments([]);
          }
        }
        reportCaptureNotice(
          draftUnchanged
            ? t('fragmentRetryAlreadyDeleted')
            : t('fragmentRetryAlreadyDeletedKeptDraft'),
          '/deleted',
        );
        return;
      }

      const routeId = toJournalRouteId({
        rel_path: result.rel_path,
        id: result.id,
        date: result.date ?? frozenDate,
        entryKind: 'fragment',
      });

      // Zero-dropped-photos contract (§3.2): never silently discard unapplied photos!
      if (result.unapplied_attachments_count > 0) {
        const partialSnapshot = writeCaptureSnapshot(draftScope, {
          mode: 'fragment',
          sourceChannel: 'gui',
          sourceMessageId: frozenMessageId,
          expressedAt: frozenExpressedAt,
          date: frozenDate,
          state: 'partial_attachments',
          storedEntryId: result.id,
          storedRelPath: routeId,
          unappliedAttachmentsCount: result.unapplied_attachments_count,
          unappliedWarning: result.dedupe_warning ?? undefined,
        });
        setCaptureSnapshot(partialSnapshot);
        return;
      }

      const navState =
        result.dedupe_check === 'incomplete'
          ? {
              fragmentNotice: {
                dedupeIncomplete: true,
                unreadableCount: result.dedupe_unreadable_count,
              },
            }
          : undefined;
      await finishSaveAndNavigate(routeId, { openReviewMode: false, state: navState });
    } catch (error) {
      const errCode =
        error instanceof Error && 'code' in error
          ? String((error as { code?: string }).code ?? '')
          : '';
      const errStatus =
        error instanceof Error && 'status' in error
          ? Number((error as { status?: number }).status ?? 0)
          : 0;
      const errDetails =
        error instanceof Error && 'details' in error
          ? ((error as { details?: Record<string, unknown> }).details ?? undefined)
          : undefined;

      if (errCode === 'E0206') {
        // Hard conflict (same key, different text): never retry the same payload.
        clearCaptureSnapshot(draftScope);
        setCaptureSnapshot(null);
        const existingObj =
          errDetails && typeof errDetails.existing === 'object' && errDetails.existing !== null
            ? (errDetails.existing as Record<string, unknown>)
            : null;
        const existingRoute = existingObj
          ? toJournalRouteId({
              rel_path: typeof existingObj.rel_path === 'string' ? existingObj.rel_path : undefined,
              id: typeof existingObj.id === 'string' ? existingObj.id : undefined,
            })
          : null;
        setDedupeConflictExisting(existingRoute || '__conflict__');
        reportSaveError(getErrorMessage({ code: 'E0206' }, lang));
        return;
      }

      // Ambiguous transport/timeout/5xx outcome: lock snapshot so retry reuses
      // the exact same source_message_id + expressed_at + date + files.
      if (errStatus === 0 || errStatus >= 500 || errCode === 'CLI_TIMEOUT') {
        const lockedSnapshot = writeCaptureSnapshot(draftScope, {
          mode: 'fragment',
          sourceChannel: 'gui',
          sourceMessageId: frozenMessageId,
          expressedAt: frozenExpressedAt,
          date: frozenDate,
          state: 'unknown',
        });
        setCaptureSnapshot(lockedSnapshot);
      } else {
        clearCaptureSnapshot(draftScope);
        setCaptureSnapshot(null);
      }

      if (import.meta.env.DEV) {
        console.error('Failed to capture fragment:', error);
      }
      reportSaveError(
        getErrorMessage(
          error instanceof Error && 'code' in error
            ? (error as { code?: string; message?: string })
            : { code: 'WRITE_ERROR' },
          lang,
        ),
      );
    }
  };

  const handleSave = () => runSave(async () => {
    if (!canSubmitCapture) return;
    setSaveError(null);
    setCaptureNotice(null);

    try {
      // If a fragment submission outcome is locked/unknown, never switch tracks mid-retry.
      const useFragmentTrack =
        captureSnapshot?.state === 'unknown'
          ? captureSnapshot.mode === 'fragment'
          : !hasStructuredCaptureInput;

      if (useFragmentTrack) {
        await submitFragment();
        return;
      }

      if (!draft.metadata.date.trim()) {
        setSaveError(t('saveDateMissing'));
        return;
      }

      const trimmedDate = draft.metadata.date.trim();
      const submissionDate =
        trimmedDate === formatLocalArchiveDate()
          ? formatLocalIsoTimestamp()
          : trimmedDate;

      const result = await createJournal.mutateAsync({
        title: draft.metadata.title || t('untitled'),
        content: draft.content,
        date: submissionDate,
        topic: draft.metadata.topics?.join(','),
        mood: draft.metadata.moods?.join(','),
        people: draft.metadata.people?.join(','),
        location: draft.metadata.location,
        weather: draft.metadata.weather,
        project: draft.metadata.project,
        abstract: draft.metadata.abstract,
        tags: draft.metadata.tags?.join(','),
        links: draft.metadata.links?.join(','),
        attachments: attachments.length > 0 ? attachments : undefined,
      });

      const routeId = toJournalRouteId({
        rel_path: result.relPath,
        id: result.id,
        date: draft.metadata.date,
        entryKind: 'journal',
      });
      await finishSaveAndNavigate(routeId, {
        openReviewMode: true,
        state: {
          saveFirst: {
            needsConfirmation: Boolean(result.needsConfirmation),
            confirmationMessage: result.confirmationMessage ?? result.confirmation?.message ?? null,
            relatedCandidates: result.relatedCandidates ?? [],
            attachmentsFailedCount: result.attachmentsFailedCount ?? 0,
            locationAutoFilled: Boolean(result.locationAutoFilled),
            weatherAutoFilled: Boolean(result.weatherAutoFilled),
            writeOutcome: result.writeOutcome ?? null,
            indexStatus: result.indexStatus ?? null,
          },
        },
      });
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Failed to save journal:', error);
      }
      const message = getErrorMessage(
        error instanceof Error && 'code' in error
          ? (error as { code?: string; message?: string })
          : { code: 'WRITE_ERROR' },
        lang,
      );
      reportSaveError(message);
    }
  });

  const handleUnlockRetrySnapshot = () => {
    clearCaptureSnapshot(draftScope);
    setCaptureSnapshot(null);
    setDedupeConflictExisting(null);
    setSaveError(null);
  };

  const handleResendUnappliedPhotos = () => runSave(async () => {
    if (!captureSnapshot) return;
    setSaveError(null);
    await submitFragment({
      forceFreshKey: true,
      replyToId: captureSnapshot.storedEntryId,
      textOverride: '',
      attachmentsOverride: attachments,
    });
  });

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
      {showHeroScreen && (
        <div
          className="hero-screen-layer"
          onClick={leaveHeroScreen}
        >
          <MemoryFragments enabled={true} />
          <HeroWelcomeCopy />
          <p
            data-testid="hero-weave-prompt"
            className="hero-weave-prompt text-xs text-[var(--color-gold)] tracking-[0.12em]"
            style={{
              fontFamily: 'var(--font-order)',
              textShadow: '0 0 30px rgba(0,0,0,0.9), 0 0 60px rgba(0,0,0,0.6), 0 0 90px rgba(0,0,0,0.3)',
            }}
          >
            {t('heroWeavePrompt')}
          </p>
        </div>
      )}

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
                    className="inline-flex min-w-0 items-center gap-1.5 text-[var(--color-cyan)]"
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    {suggestRefill ? (
                      <button
                        type="button"
                        onClick={handleRefillMetadata}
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
                      onClick={handleClearStructuredMetadata}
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

            {/* Docked bottom tray — slides action buttons gently up/down inside the fixed card silhouette */}
            <div
              className="ether-action-tray"
              onPointerLeave={(event) => {
                if (event.pointerType !== 'touch') settleZenChrome();
              }}
            >
              {isEtherDissolve && actionBarCollapsed && (
                <div
                  aria-hidden="true"
                  className="zen-wake-zone"
                  data-testid="zen-drawer-wake-zone"
                  onClick={wakeZenChrome}
                  onPointerDown={wakeZenChrome}
                  onPointerEnter={wakeZenChrome}
                  onPointerMove={wakeZenChrome}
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
                      onClick={toggleMetadata}
                      disabled={isWriteBusy}
                      aria-label={showMetadata ? t('collapse') : t('metadataToggle')}
                      aria-expanded={showMetadata}
                      data-active={showMetadata ? 'true' : 'false'}
                      className={`${TRAY_TOGGLE_CLASS} ${trayPaddingClass}`}
                      style={{ fontFamily: 'var(--font-control)' }}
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
                      onClick={toggleAttachments}
                      disabled={isWriteBusy}
                      aria-label={`${showAttachments ? t('collapse') : t('attachments')}${attachmentCountLabel}`}
                      aria-expanded={showAttachments}
                      data-active={showAttachments ? 'true' : 'false'}
                      data-testid="attachments-toggle"
                      className={`${TRAY_TOGGLE_CLASS} ${trayPaddingClass}`}
                      style={{ fontFamily: 'var(--font-control)' }}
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
                    onClick={handleSave}
                    aria-label={isWriteBusy ? t('writeSavingAction') : submitLabel}
                    disabled={!canSubmitCapture || isWriteBusy}
                    className={`li-action-btn flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border border-[var(--color-gold)]/30 px-8 py-3 text-sm font-medium uppercase tracking-[0.08em] text-[var(--color-gold)] enabled:hover:border-[var(--color-gold)]/50 enabled:hover:bg-[var(--color-gold)]/8 disabled:cursor-not-allowed disabled:opacity-50 max-sm:h-12 max-sm:gap-1 max-sm:py-0 max-sm:text-xs max-sm:normal-case max-sm:tracking-normal ${trayPaddingClass}`}
                    style={{ fontFamily: 'var(--font-control)' }}
                  >
                    <span>{isWriteBusy ? t('writeSavingAction') : submitLabel}</span>
                    <span aria-hidden="true" className={`material-symbols-outlined text-lg max-sm:text-base ${isWriteBusy ? 'max-sm:hidden' : trayIconClass}`}>send</span>
                  </button>
                </div>
              </div>
            </div>
            </GlassCard>
            </div>

            {/* Save errors and CLI v2.0.0 idempotency / zero-photo-loss recovery. Below the card in
                normal flow: inside the docked tray they grew upward over the word count. */}
            <span role="status" className="sr-only">{isWriteBusy ? t('saving') : ''}</span>
            <div ref={saveStatusRef} data-testid="write-save-status" className="scroll-mt-24 px-2">
              {saveError && (
                <div className="mt-3 text-sm text-[var(--color-coral)]" aria-live="polite">
                  {saveError}
                </div>
              )}

              {captureNotice && (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="capture-deleted-notice"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-gold)]/20 pt-3 text-xs text-[var(--color-secondary)]"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  <span>{captureNotice.message}</span>
                  <div className="flex items-center gap-3">
                    {captureNotice.linkTo && (
                      <Link
                        to={captureNotice.linkTo}
                        className="text-[var(--color-gold)] underline-offset-4 hover:underline"
                      >
                        {t('deleteViewDeletedList')}
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => setCaptureNotice(null)}
                      className="cursor-pointer text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
                    >
                      {t('dismiss')}
                    </button>
                  </div>
                </div>
              )}

              {captureSnapshot?.state === 'unknown' && (
                <div
                  data-testid="capture-retry-locked-banner"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-xs text-[var(--color-gold)]"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  <span>{t('captureRetryLockedNotice')}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="capture-safe-retry-button"
                      disabled={isWriteBusy}
                      onClick={handleSave}
                      className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/75"
                    >
                      {t('captureRetryButton')}
                    </button>
                    <button
                      type="button"
                      data-testid="capture-unlock-retry-button"
                      disabled={isWriteBusy}
                      onClick={handleUnlockRetrySnapshot}
                      className="cursor-pointer text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)]"
                    >
                      {t('captureResetRetryButton')}
                    </button>
                  </div>
                </div>
              )}

              {captureSnapshot?.state === 'partial_attachments' && (
                <div
                  data-testid="capture-partial-attachments-banner"
                  className="mt-3 space-y-2 border-t border-[var(--color-amber)]/30 pt-3 text-xs text-[var(--color-primary)]"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  <p className="font-medium text-[var(--color-gold)]">
                    {t('capturePartialAttachmentsTitle', {
                      count: captureSnapshot.unappliedAttachmentsCount ?? attachments.length,
                    })}
                  </p>
                  <p className="text-[var(--color-secondary)]">
                    {captureSnapshot.unappliedWarning || t('capturePartialAttachmentsFallback')}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="capture-resend-photos-button"
                      disabled={isWriteBusy}
                      onClick={handleResendUnappliedPhotos}
                      className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-3.5 py-1.5 text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/75"
                    >
                      {t('captureResendPhotosAsNew')}
                    </button>
                    {captureSnapshot.storedRelPath && (
                      <button
                        type="button"
                        data-testid="capture-open-stored-entry-button"
                        onClick={() => navigate(`/journal/${captureSnapshot.storedRelPath}`)}
                        className="cursor-pointer rounded-full border border-white/15 px-3.5 py-1.5 text-[var(--color-secondary)] transition-colors duration-300 hover:text-[var(--color-primary)]"
                      >
                        {t('captureOpenStoredEntry')}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {dedupeConflictExisting && (
                <div
                  data-testid="capture-dedupe-conflict-banner"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-coral)]/30 pt-3 text-xs text-[var(--color-secondary)]"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  <span className="text-[var(--color-coral)]">{t('captureDedupeConflictTitle')}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="capture-fresh-key-submit-button"
                      disabled={isWriteBusy}
                      data-action-state={isWriteBusy ? 'pending' : 'idle'}
                      onClick={() => void runSave(() => submitFragment({ forceFreshKey: true }))}
                      className="li-action-btn cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)] hover:border-[var(--color-gold)]/75"
                    >
                      {t('captureSubmitAsFreshFragment')}
                    </button>
                    {dedupeConflictExisting !== '__conflict__' && (
                      <button
                        type="button"
                        data-testid="capture-conflict-open-existing-button"
                        onClick={() => navigate(`/journal/${dedupeConflictExisting}`)}
                        className="cursor-pointer rounded-full border border-white/15 px-3 py-1 text-[var(--color-primary)] transition-colors duration-300 hover:border-[var(--color-gold)]/45"
                      >
                        {t('captureOpenStoredEntry')}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Quiet pre-save clarity for fragment immutability (B10) lives in normal flow
                below the fixed-height editor card so it never expands .ether-action-tray
                into the word-count footer on desktop or narrow mobile viewports. */}
            {!hasStructuredCaptureInput
              && draft.content.trim().length > 0
              && !showMetadata
              && !showAttachments
              && !saveError
              && !captureNotice
              && !isSnapshotLocked
              && !dedupeConflictExisting && (
                <p
                  data-testid="capture-fragment-mode-hint"
                  className={`mt-2.5 border-l-2 border-l-[var(--color-cyan)]/55 pl-2.5 text-xs text-[var(--color-cyan)]/85 transition-opacity duration-500 ${
                    isEtherDissolve ? 'pointer-events-none opacity-0' : 'opacity-100'
                  }`}
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  {t('captureFragmentModeHint')}
                </p>
              )}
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
