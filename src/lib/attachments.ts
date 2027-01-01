/**
 * attachmentUrl — normalize a CLI attachment relPath into a CLI v2.0.0 media URL
 * (`/api/v1/media/file/{archiveRelPath}`).
 *
 * Rules:
 * - Full URLs (http/https) pass through unchanged.
 * - Strip leading `../`, `./`, `/` segments.
 * - Ensure archive-relative `attachments/` prefix when bare `YYYY/MM/file.jpg` is passed,
 *   while preserving `Journals/...` paths if explicitly supplied.
 * - Delegate final segment encoding and query params (`variant`, `max_px`) to `buildMediaFileUrl`.
 */
import { buildMediaFileUrl, isMediaFileUrl } from '@/api/transport';

// Surface the media-URL detector alongside attachmentUrl so journal-content
// renderers can classify resolved links without importing transport directly.
export { isMediaFileUrl };

export interface AttachmentUrlOptions {
  variant?: 'thumbnail' | 'preview' | 'original';
  maxPx?: number;
}

export function normalizeArchiveAttachmentPath(relPath: string): string {
  const cleaned = relPath.replace(/\\/g, '/').trim();
  if (cleaned.includes('/attachments/')) {
    const idx = cleaned.indexOf('/attachments/');
    return cleaned.slice(idx + 1); // keeps leading "attachments/..."
  }

  const segments = cleaned.split('/').filter((segment) => segment.length > 0);
  while (segments.length > 0 && (segments[0] === '.' || segments[0] === '..')) {
    segments.shift();
  }
  if (segments.length === 0) return '';
  const joined = segments.join('/');
  if (joined.startsWith('attachments/') || joined.startsWith('Journals/')) {
    return joined;
  }
  return `attachments/${joined}`;
}

export function attachmentUrl(relPath: string, options: AttachmentUrlOptions = {}): string {
  if (relPath.startsWith('http://') || relPath.startsWith('https://')) {
    return relPath;
  }

  const archivePath = normalizeArchiveAttachmentPath(relPath);
  if (!archivePath) return '';

  return buildMediaFileUrl(archivePath, {
    variant: options.variant,
    maxPx: options.maxPx,
  });
}
