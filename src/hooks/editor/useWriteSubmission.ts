import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { NavigateFunction } from 'react-router';
import { useCreateFragment, useCreateJournal } from '@/hooks/useJournals';
import { useRouteTaskGuard } from '@/hooks/useRouteTaskGuard';
import { useTranslation } from '@/hooks/useTranslation';
import { forgetMetadataProposal } from '@/hooks/editor/useMetadataProposal';
import { getErrorMessage } from '@/lib/error-messages';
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
  readCaptureSnapshot,
  writeCaptureSnapshot,
  type CaptureSubmissionSnapshot,
} from '@/lib/journal-draft-cache';
import { useJournalDraftStore, type JournalMetadata } from '@/stores/journal-draft';

/**
 * A5: coming back while an entry is still being saved waits for that save. The
 * draft on screen would be the entry being stored, and anything added to it
 * would be cleared when the save ends.
 */
export function useWriteReturnLock(navigate: NavigateFunction): boolean {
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

  return waiting;
}

export interface UseWriteSubmissionOptions {
  draftScope: string;
  content: string;
  metadata: JournalMetadata;
  hasStructuredCaptureInput: boolean;
  attachments: File[];
  attachmentsRef: { current: File[] };
  setAttachments: Dispatch<SetStateAction<File[]>>;
  resetDraft: () => void;
  /** Close drawers and reset editor chrome once the save lands on the entry. */
  onBeforeNavigate: () => void;
  /** Restored queued retries return straight to the write surface. */
  setHomeActivated: (activated: boolean) => void;
  navigate: NavigateFunction;
}

/**
 * Owns the write submission state machine: fragment vs. save-first journal
 * submission, source_message_id idempotency snapshot locking (including on
 * MALFORMED_RESPONSE), local ISO timestamp vs. historical date-only logic,
 * offline retry-queue fallback, partial-attachment recovery, and the save
 * error / post-save navigation outcome.
 */
export function useWriteSubmission({
  draftScope,
  content,
  metadata,
  hasStructuredCaptureInput,
  attachments,
  attachmentsRef,
  setAttachments,
  resetDraft,
  onBeforeNavigate,
  setHomeActivated,
  navigate,
}: UseWriteSubmissionOptions) {
  const { t, lang } = useTranslation();
  const createFragment = useCreateFragment();
  const createJournal = useCreateJournal();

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
  const beginRouteTask = useRouteTaskGuard();
  const activeSaveStillHereRef = useRef<() => boolean>(() => false);
  useEffect(() => {
    useJournalDraftStore.setState({ leftSaveOutcome: null });
  }, []);
  const [captureSnapshot, setCaptureSnapshot] = useState<CaptureSubmissionSnapshot | null>(null);
  const [dedupeConflictExisting, setDedupeConflictExisting] = useState<string | null>(null);

  useEffect(() => {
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
  }, [draftScope, setHomeActivated]);

  const finishSaveAndNavigate = async (
    id: string,
    options: { openReviewMode?: boolean; state?: Record<string, unknown> } = {},
  ) => {
    clearJournalDraft(draftScope);
    clearCaptureSnapshot(draftScope);
    await clearJournalDraftAttachments(draftScope);
    forgetMetadataProposal();
    resetDraft();
    // Always clear React-side submission state on completion (even if the user
    // moved between `/` and `/home`, which share the same mounted component),
    // so the route guard only decides whether to auto-navigate.
    setCaptureSnapshot(null);
    setDedupeConflictExisting(null);
    setAttachments([]);

    // Fragments land directly on the entry with zero friction;
    // structured Journals open in Magazine Review & Confirm mode (?review=1).
    const targetUrl = options.openReviewMode ? `/journal/${id}?review=1` : `/journal/${id}`;
    if (!activeSaveStillHereRef.current()) {
      // The person went elsewhere meanwhile (even if Layout is still running the
      // 620ms exit fade): do not pull them away from there.
      useJournalDraftStore.setState({ leftSaveOutcome: { to: targetUrl, state: options.state } });
      return;
    }
    onBeforeNavigate();
    navigate(targetUrl, options.state ? { state: options.state } : undefined);
  };

  const reportSaveError = (message: string) => {
    if (activeSaveStillHereRef.current()) setSaveError(message);
    else useJournalDraftStore.setState({ leftSaveOutcome: { error: message } });
  };

  const reportCaptureNotice = (message: string, linkTo?: string) => {
    if (activeSaveStillHereRef.current()) setCaptureNotice({ message, linkTo });
    else useJournalDraftStore.setState({ leftSaveOutcome: { notice: message, noticeLink: linkTo } });
  };

  /** Checked synchronously: a second click before the next render must not save twice. */
  const runSave = async (save: () => Promise<void>) => {
    if (useJournalDraftStore.getState().saving) return;
    activeSaveStillHereRef.current = beginRouteTask();
    useJournalDraftStore.setState({ saving: true });
    try {
      await save();
    } finally {
      useJournalDraftStore.setState({ saving: false });
    }
  };

  const canSubmitCapture = hasStructuredCaptureInput
    ? Boolean(content.trim())
    : Boolean(content.trim() || attachments.length > 0);

  const submitFragment = async (override?: {
    forceFreshKey?: boolean;
    replyToId?: string;
    textOverride?: string;
    attachmentsOverride?: File[];
  }) => {
    const activeFiles = override?.attachmentsOverride ?? attachments;
    const textToSend = override?.textOverride ?? content;
    const reuseLocked =
      !override?.forceFreshKey
      && captureSnapshot
      && captureSnapshot.mode === 'fragment'
      && (captureSnapshot.state === 'unknown' || captureSnapshot.state === 'pending');

    const frozenDate = reuseLocked
      ? captureSnapshot.date
      : (metadata.date.trim() || formatLocalArchiveDate());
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
          resetDraft();
        }
        setCaptureSnapshot(null);
        setDedupeConflictExisting(null);
        if (draftUnchanged) {
          attachmentsRef.current = [];
          setAttachments([]);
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

      // Ambiguous transport/timeout/5xx/truncated-2xx outcome: lock snapshot so retry
      // reuses the exact same source_message_id + expressed_at + date + files.
      if (
        errStatus === 0
        || errStatus >= 500
        || errCode === 'CLI_TIMEOUT'
        || errCode === 'MALFORMED_RESPONSE'
      ) {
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

      if (!metadata.date.trim()) {
        setSaveError(t('saveDateMissing'));
        return;
      }

      const trimmedDate = metadata.date.trim();
      const submissionDate =
        trimmedDate === formatLocalArchiveDate()
          ? formatLocalIsoTimestamp()
          : trimmedDate;

      const result = await createJournal.mutateAsync({
        title: metadata.title || t('untitled'),
        content,
        date: submissionDate,
        topic: metadata.topics?.join(','),
        mood: metadata.moods?.join(','),
        people: metadata.people?.join(','),
        location: metadata.location,
        weather: metadata.weather,
        project: metadata.project,
        abstract: metadata.abstract,
        tags: metadata.tags?.join(','),
        links: metadata.links?.join(','),
        attachments: attachments.length > 0 ? attachments : undefined,
      });

      const routeId = toJournalRouteId({
        rel_path: result.relPath,
        id: result.id,
        date: metadata.date,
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

  const handleFreshKeySubmit = () => {
    void runSave(() => submitFragment({ forceFreshKey: true }));
  };

  return {
    saveError,
    captureNotice,
    captureSnapshot,
    dedupeConflictExisting,
    canSubmitCapture,
    isMutationPending: createFragment.isPending || createJournal.isPending,
    handleSave,
    handleFreshKeySubmit,
    handleUnlockRetrySnapshot,
    handleResendUnappliedPhotos,
    dismissCaptureNotice: () => setCaptureNotice(null),
  };
}
