import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { AttachmentRow } from '@/components/editor/AttachmentPicker';
import {
  describeRelatedEntry,
  errorCode,
  isImageAttachment,
  type RelatedEntryRow,
} from '@/components/journal/journal-detail-helpers';
import type { JournalEditFormProps } from '@/components/journal/JournalEditForm';
import {
  buildJournalEditDiff,
  normalizeJournalEditDraft,
  type JournalEditDraft,
  type JournalEditField,
} from '@/hooks/journal/journal-edit-draft';
import type { CanonicalEntryAccess } from '@/hooks/journal/useCanonicalEntry';
import { useEntryTaskGuard } from '@/hooks/journal/useEntryTaskGuard';
import { useUnsavedChangesGuard } from '@/hooks/journal/useUnsavedChangesGuard';
import { filePreviewKey, useFilePreviews } from '@/hooks/useFilePreviews';
import { useUpdateJournal } from '@/hooks/useJournals';
import { useTranslation } from '@/hooks/useTranslation';
import { attachmentUrl } from '@/lib/attachments';
import { getErrorMessage } from '@/lib/error-messages';
import { stripTitleHeading, TITLE_MAX_LENGTH } from '@/lib/journal-heading';
import { scrollAppTo } from '@/lib/scroll-container';

/** Save failures whose cause the user can act on; the rest stay generic. */
const EXPLAINED_EDIT_ERRORS: ReadonlySet<string> = new Set([
  'E0504',
  'E0505',
  'EDIT_CONFLICT',
  'JOURNAL_NOT_FOUND',
]);

/** Everything that exists only while editing; leaving edit mode drops it whole. */
interface EditSession {
  snapshot: JournalEditDraft;
  draft: JournalEditDraft;
  /**
   * Stored title/body as loaded when editing began, never the refetched one:
   * the backend compares it to detect a write from another tab.
   */
  base: { title: string; content: string };
  removedAttachments: string[];
  addedFiles: File[];
  removedRelated: string[];
  addedRelated: RelatedEntryRow[];
}

/** One identity, so the preview effect does not re-run while not editing. */
const NO_FILES: File[] = [];

interface JournalEditSessionOptions extends CanonicalEntryAccess {
  id: string;
  /** The address asks for edit mode (`?mode=edit`). */
  editModeRequested: boolean;
}

/**
 * Edit mode of one stored entry: the draft and staged changes, saving with its
 * concurrency guard, and protection of unsaved work.
 */
export function useJournalEditSession({
  id,
  journal,
  refetch,
  adoptCanonical,
  editModeRequested,
}: JournalEditSessionOptions) {
  const { t, lang } = useTranslation();
  const navigate = useNavigate();
  const updateJournal = useUpdateJournal();
  const beginEntryTask = useEntryTaskGuard();
  const [session, setSession] = useState<EditSession | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const saveInFlightRef = useRef(false);
  const bypassBlockRef = useRef(false);
  const addedPreviews = useFilePreviews(session?.addedFiles ?? NO_FILES);

  const isEditing = session !== null;
  // The CLI only revises digests through `digest write`; there is nothing to edit here.
  const isEditable = journal?.entryKind !== 'digest';
  const isMutationPending = isSaving || updateJournal.isPending;
  const isDirty = Boolean(
    session
    && (
      session.removedAttachments.length > 0
      || session.addedFiles.length > 0
      || session.removedRelated.length > 0
      || session.addedRelated.length > 0
      || Object.keys(
        buildJournalEditDiff(session.snapshot, session.draft, {
          isFragment: journal?.entryKind === 'fragment',
        }),
      ).length > 0
    ),
  );

  useUnsavedChangesGuard(isDirty, bypassBlockRef);

  const dismissSavedNotice = useCallback(() => setSavedNotice(false), []);

  const resetEditState = useCallback(() => {
    setSession(null);
    setEditError(null);
    setRefreshFailed(false);
  }, []);

  const beginEditing = useCallback(() => {
    if (!journal || !isEditable || isMutationPending || saveInFlightRef.current) return;
    const snapshot = normalizeJournalEditDraft(journal);
    setSession({
      snapshot,
      draft: { ...snapshot },
      base: { title: journal.title ?? '', content: journal.content ?? '' },
      removedAttachments: [],
      addedFiles: [],
      removedRelated: [],
      addedRelated: [],
    });
    setEditError(null);
    setRefreshFailed(false);
    setSavedNotice(false);
  }, [journal, isEditable, isMutationPending]);

  useEffect(() => {
    if (editModeRequested) {
      // Leaving edit mode: the address still says ?mode=edit for a moment.
      if (bypassBlockRef.current) return;
      if (!isEditing && journal && !isMutationPending) beginEditing();
      return;
    }
    if (isEditing) resetEditState();
  }, [beginEditing, journal, editModeRequested, isEditing, isMutationPending, resetEditState]);

  useEffect(() => {
    if (!editModeRequested && bypassBlockRef.current) {
      bypassBlockRef.current = false;
    }
  }, [editModeRequested]);

  const requestEdit = useCallback(() => {
    navigate(`/journal/${id}?mode=edit`, { replace: true });
  }, [id, navigate]);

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

  const updateSession = (change: (current: EditSession) => Partial<EditSession>) => {
    setSession((current) => (current ? { ...current, ...change(current) } : current));
  };

  /** A changed draft retires the last save error, unless the save itself went through. */
  const clearStaleError = () => {
    if (!refreshFailed) setEditError(null);
  };

  const updateDraftField = (field: JournalEditField, value: string) => {
    updateSession((current) => ({ draft: { ...current.draft, [field]: value } }));
    clearStaleError();
  };

  const refreshCanonicalDetail = useCallback(async (stillHere: () => boolean) => {
    const result = await refetch();
    if (!result || result.error || !result.data) {
      throw new Error('refresh failed');
    }
    if (!stillHere()) return;
    adoptCanonical(result.data);
    exitEditMode();
    // The Save button sits at the end of a long form; show what was saved.
    scrollAppTo(0);
    setSavedNotice(true);
  }, [adoptCanonical, exitEditMode, refetch]);

  const retryRefresh = async () => {
    if (isMutationPending || saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setIsSaving(true);
    setEditError(null);
    try {
      await refreshCanonicalDetail(beginEntryTask());
    } catch {
      setRefreshFailed(true);
      setEditError(t('editRefreshFailed'));
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  };

  const save = async () => {
    if (!session || isMutationPending || refreshFailed || saveInFlightRef.current) return;
    const { snapshot, draft, base, removedAttachments, addedFiles, removedRelated, addedRelated } = session;

    const diff = buildJournalEditDiff(snapshot, draft, {
      restoreLeadingHeading: stripTitleHeading(base.content, base.title).stripped,
      isFragment: journal?.entryKind === 'fragment',
    });
    if (removedAttachments.length > 0) diff.removeAttachments = removedAttachments;
    if (addedFiles.length > 0) diff.attachments = addedFiles;
    if (removedRelated.length > 0) diff.removeRelatedEntries = removedRelated;
    if (addedRelated.length > 0) diff.addRelatedEntries = addedRelated.map((entry) => entry.path);
    if (Object.keys(diff).length === 0) return;
    if (journal?.entryKind !== 'fragment' && !draft.title.trim()) {
      setEditError(t('editTitleRequired'));
      return;
    }
    if (diff.title !== undefined && draft.title.length > TITLE_MAX_LENGTH) {
      setEditError(t('saveTitleTooLong', { max: TITLE_MAX_LENGTH }));
      return;
    }
    if (!draft.date) {
      setEditError(t('saveDateMissing'));
      return;
    }
    if (diff.contentReplace !== undefined) {
      diff.expectedContent = base.content;
    }

    saveInFlightRef.current = true;
    setIsSaving(true);
    setEditError(null);
    const stillHere = beginEntryTask();
    let mutationCommitted = false;
    const mutationTargetId = journal?.relPath ?? id;
    try {
      await updateJournal.mutateAsync({ id: mutationTargetId, data: diff });
      mutationCommitted = true;
      await refreshCanonicalDetail(stillHere);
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
          if (latest?.data) adoptCanonical(latest.data);
        }
      }
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  };

  /** Props of the edit form, or null while reading. */
  let formProps: JournalEditFormProps | null = null;
  if (session && journal) {
    const keptAttachments = journal.attachments.filter(
      (attachment) => !session.removedAttachments.includes(attachment.relPath),
    );
    const attachments: AttachmentRow[] = [
      ...keptAttachments.map((attachment) => ({
        key: attachment.relPath,
        name: attachment.filename,
        previewUrl: isImageAttachment(attachment.contentType)
          ? attachmentUrl(attachment.relPath, { variant: 'thumbnail', maxPx: 160 })
          : undefined,
        sizeBytes: attachment.sizeBytes,
      })),
      ...session.addedFiles.map((file) => ({
        key: filePreviewKey(file),
        name: file.name,
        previewUrl: addedPreviews[filePreviewKey(file)],
        sizeBytes: file.size,
      })),
    ];
    const relatedEntries = journal.relatedEntries ?? [];
    const related: RelatedEntryRow[] = [
      ...relatedEntries
        .filter((rawPath) => !session.removedRelated.includes(rawPath))
        .map((rawPath) => ({
          ...describeRelatedEntry(rawPath, journal.relatedEntryRefs ?? []),
          path: rawPath,
        })),
      ...session.addedRelated,
    ];

    formProps = {
      draft: session.draft,
      initialTitle: session.snapshot.title,
      isFragment: journal.entryKind === 'fragment',
      isPending: isMutationPending,
      refreshFailed,
      canSave: isDirty,
      error: editError,
      attachments,
      onAddAttachments: (files) => {
        updateSession((current) => ({ addedFiles: [...current.addedFiles, ...files] }));
        clearStaleError();
      },
      onRemoveAttachment: (index) => {
        if (index < keptAttachments.length) {
          updateSession((current) => ({
            removedAttachments: [...current.removedAttachments, keptAttachments[index].relPath],
          }));
        } else {
          updateSession((current) => ({
            addedFiles: current.addedFiles.filter((_, i) => i !== index - keptAttachments.length),
          }));
        }
        clearStaleError();
      },
      related,
      relatedExcluded: [
        ...related.map((entry) => entry.path),
        ...(journal.relPath ? [journal.relPath] : []),
      ],
      onAddRelated: (entry) => {
        if (relatedEntries.includes(entry.path)) {
          // Taken out and put back in the same edit: nothing to change.
          updateSession((current) => ({
            removedRelated: current.removedRelated.filter((path) => path !== entry.path),
          }));
        } else {
          updateSession((current) => ({
            addedRelated: current.addedRelated.some((item) => item.path === entry.path)
              ? current.addedRelated
              : [...current.addedRelated, entry],
          }));
        }
        clearStaleError();
      },
      onRemoveRelated: (path) => {
        updateSession((current) => (relatedEntries.includes(path)
          ? { removedRelated: [...current.removedRelated, path] }
          : { addedRelated: current.addedRelated.filter((item) => item.path !== path) }));
        clearStaleError();
      },
      onChange: updateDraftField,
      onCancel: cancelEditing,
      onSave: save,
      onRetryRefresh: retryRefresh,
    };
  }

  return {
    isEditing,
    isEditable,
    formProps,
    requestEdit,
    savedNotice,
    dismissSavedNotice,
  };
}
