/** Small pure helpers shared by the journal detail page's hooks and sections. */
import type { MediaLightboxAttachment } from '@/components/journal/MediaLightbox';
import { normalizeCandidateRelPath } from '@/components/journal/JournalPreviewModal';
import { attachmentUrl } from '@/lib/attachments';
import { archiveRelPathKey } from '@/lib/v1-contract';
import type {
  JournalDetail,
  LinkedEntryRef,
  RelatedCandidate,
} from '@/lib/api-client';

/** What the capture page hands over through `location.state`. */
export interface JournalRouteState {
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

export function isImageAttachment(contentType: string): boolean {
  return contentType.toLowerCase().startsWith('image/');
}

function isVideoAttachment(contentType: string): boolean {
  return contentType.toLowerCase().startsWith('video/');
}

/** Photos and videos open in the lightbox; everything else is a plain file. */
export function splitAttachments(attachments: JournalDetail['attachments']) {
  const media: MediaLightboxAttachment[] = attachments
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
  const previewMaxPx = media.length === 1 ? 1400 : 800;
  const photos: MediaLightboxAttachment[] = media.map((item) => (
    item.kind === 'image'
      ? {
          ...item,
          previewSrc: attachmentUrl(item.relPath, { variant: 'preview', maxPx: previewMaxPx }),
        }
      : item
  ));
  const files = attachments.filter(
    ({ contentType }) => !isImageAttachment(contentType) && !isVideoAttachment(contentType),
  );
  return { photos, files };
}

export function errorCode(err: unknown): string {
  return err instanceof Error && 'code' in err ? String((err as { code?: string }).code ?? '') : '';
}

export function errorStatus(err: unknown): number {
  return err instanceof Error && 'status' in err ? Number((err as { status?: number }).status ?? 0) : 0;
}

export function errorDetails(err: unknown): Record<string, unknown> | undefined {
  if (!(err instanceof Error) || !('details' in err)) return undefined;
  const raw = (err as { details?: unknown }).details;
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
}

export interface RelatedEntryRow {
  path: string;
  title: string;
  date?: string;
}

/** Title and date for an outgoing link; the file name only when unresolved. */
export function describeRelatedEntry(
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

/** The entry's outgoing links as shown on the page, deleted targets marked. */
export function listOutgoingLinks(journal: JournalDetail) {
  const deleted = new Set(
    (journal.deletedRelatedEntries ?? [])
      .map((rawPath) => archiveRelPathKey(rawPath))
      .filter(Boolean),
  );
  return (journal.relatedEntries ?? []).map((rawPath) => {
    const row = describeRelatedEntry(rawPath, journal.relatedEntryRefs ?? []);
    return { ...row, rawPath, isDeleted: deleted.has(archiveRelPathKey(row.path)) };
  });
}
