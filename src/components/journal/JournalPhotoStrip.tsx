import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { MediaLightboxAttachment } from '@/components/journal/MediaLightbox';
import { useTranslation } from '@/hooks/useTranslation';
import { attachmentUrl } from '@/lib/attachments';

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
        <h2 className="text-base font-normal text-[var(--color-gold)] font-divine">
          {t('journalPhotosTitle')}
        </h2>
        <span className="text-xs text-[var(--color-secondary)] font-order">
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

/** Photos sit above the text, and never take more than one row of it. */
export function JournalPhotoGallery({
  photos,
  onOpen,
}: {
  photos: MediaLightboxAttachment[];
  onOpen: (photo: MediaLightboxAttachment) => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      data-testid="journal-photo-gallery"
      aria-label={t('journalPhotosTitle')}
      className="mb-8"
    >
      {photos.length === 1 ? (
        <PhotoCard photo={photos[0]} showcase onOpen={onOpen} />
      ) : (
        <PhotoFilmstrip photos={photos} onOpen={onOpen} />
      )}
    </section>
  );
}
