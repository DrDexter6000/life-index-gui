import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  clearJournalDraft,
  hasRecoverableJournalDraft,
  readJournalDraft,
  readJournalDraftAttachments,
  saveJournalDraftAttachments,
  writeJournalDraft,
} from '@/lib/journal-draft-cache';
import type { FilledMetadata, JournalMetadata } from '@/stores/journal-draft';

export interface UseWriteDraftCacheOptions {
  draftScope: string;
  content: string;
  metadata: JournalMetadata;
  filled: FilledMetadata | null;
  setContent: (content: string) => void;
  updateMetadata: (metadata: Partial<JournalMetadata>) => void;
  setFilled: (filled: FilledMetadata | null) => void;
  refreshDateIfPristine: () => void;
}

/**
 * Owns the local draft and attachment cache for the write surface: restores a
 * previous unsaved draft on mount, persists content/metadata/filled markers as
 * they change, and keeps the attachment list synced with IndexedDB/localStorage.
 */
export function useWriteDraftCache({
  draftScope,
  content,
  metadata,
  filled,
  setContent,
  updateMetadata,
  setFilled,
  refreshDateIfPristine,
}: UseWriteDraftCacheOptions) {
  const [attachments, setAttachments] = useState<File[]>([]);
  const attachmentsRef = useRef<File[]>(attachments);
  const [draftCacheReady, setDraftCacheReady] = useState(false);
  const [attachmentCacheReady, setAttachmentCacheReady] = useState(false);

  useLayoutEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  const changeAttachments = (change: (previous: File[]) => File[]) => {
    setAttachments((previous) => {
      const next = change(previous);
      attachmentsRef.current = next;
      void saveJournalDraftAttachments(draftScope, next);
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;
    setDraftCacheReady(false);
    setAttachmentCacheReady(false);
    setAttachments([]);

    const cachedDraft = readJournalDraft(draftScope);

    if (cachedDraft) {
      setContent(cachedDraft.content);
      updateMetadata(cachedDraft.metadata);
      setFilled(cachedDraft.filled ?? null);
    } else {
      refreshDateIfPristine();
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
  }, [draftScope, refreshDateIfPristine, setContent, setFilled, updateMetadata]);

  useEffect(() => {
    if (!draftCacheReady) return;

    if (hasRecoverableJournalDraft(content, metadata)) {
      writeJournalDraft(draftScope, { content, metadata, filled });
      return;
    }

    clearJournalDraft(draftScope);
  }, [draftCacheReady, content, metadata, filled, draftScope]);

  useEffect(() => {
    if (!attachmentCacheReady) return;
    void saveJournalDraftAttachments(draftScope, attachments);
  }, [attachmentCacheReady, attachments, draftScope]);

  return {
    attachments,
    attachmentsRef,
    setAttachments,
    changeAttachments,
  };
}
