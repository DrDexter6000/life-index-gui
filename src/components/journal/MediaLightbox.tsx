import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import type { JournalAttachment } from '@/lib/api-client';
import { mediaAPI } from '@/lib/api-client';
import { attachmentUrl, normalizeArchiveAttachmentPath } from '@/lib/attachments';
import { diagnoseMediaLoadFailure, type MediaLoadDiagnostic } from '@/lib/media-diagnostics';
import type { NormalizedMediaInspect } from '@/lib/v1-contract';
import { useTranslation } from '@/hooks/useTranslation';

export type MediaLightboxAttachment = JournalAttachment & {
  kind: 'image' | 'video';
  previewSrc?: string;
};

export interface MediaLightboxProps {
  attachment: MediaLightboxAttachment | null;
  attachments?: MediaLightboxAttachment[];
  onSelect?: (attachment: MediaLightboxAttachment) => void;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), video[controls]';

// --ease-symmetric: the photo info only fades, the same way in and out.
const FACTS_TRANSITION = { duration: 0.42, ease: [0.45, 0, 0.25, 1] as const };

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const BUTTON_ZOOM_STEP = 0.5;
const WHEEL_ZOOM_STEP = 0.25;
// One mouse-wheel notch is 100+ px; a trackpad sends many small events instead.
const WHEEL_STEP_PX = 40;

interface PhotoView {
  zoom: number;
  panX: number;
  panY: number;
}

const RESTING_VIEW: PhotoView = { zoom: 1, panX: 0, panY: 0 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Zoom in range, and an edge of the photo never dragged inside its resting frame. */
function clampView(view: PhotoView, width: number, height: number): PhotoView {
  const zoom = clamp(view.zoom, MIN_ZOOM, MAX_ZOOM);
  const maxX = (width * (zoom - 1)) / 2;
  const maxY = (height * (zoom - 1)) / 2;
  return { zoom, panX: clamp(view.panX, -maxX, maxX), panY: clamp(view.panY, -maxY, maxY) };
}

type LightboxDiagnostic = MediaLoadDiagnostic | {
  layer: 'checking';
  status: null;
  url: string;
};

function diagnosticTextKey(layer: LightboxDiagnostic['layer']): string {
  switch (layer) {
    case 'checking':
      return 'hostAgentMediaDiagnosticChecking';
    case 'backend':
      return 'hostAgentMediaDiagnosticBackend';
    case 'busy':
      return 'hostAgentMediaDiagnosticBusy';
    case 'tunnel':
      return 'hostAgentMediaDiagnosticTunnel';
    case 'browser':
      return 'hostAgentMediaDiagnosticBrowser';
    case 'network':
      return 'hostAgentMediaDiagnosticNetwork';
    case 'http':
      return 'hostAgentMediaDiagnosticHttp';
    case 'unknown':
    default:
      return 'hostAgentMediaDiagnosticUnknown';
  }
}

function formatExifCaptureTime(iso: string, timezoneAuthority?: string | null): string {
  const cleaned = iso.trim().replace('T', ' ').replace(/:\d{2}(?=$|[+\-Z])/, '');
  const tz = (timezoneAuthority ?? '').trim();
  // Never leak internal enum tokens like exif_naive / exif_aware to users.
  if (!tz || /^[a-z0-9_]+$/i.test(tz)) {
    return cleaned;
  }
  return `${cleaned} · ${tz}`;
}

function ExifFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt>{label}</dt>
      <dd className="text-[var(--color-primary)] font-order">{children}</dd>
    </div>
  );
}

export function MediaLightbox({
  attachment,
  attachments,
  onSelect,
  onClose,
}: MediaLightboxProps) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [useOriginal, setUseOriginal] = useState(false);
  const [showExif, setShowExif] = useState(false);
  const [exifData, setExifData] = useState<NormalizedMediaInspect | null>(null);
  // Kept per photo, so going back to one does not read it from disk again.
  const [inspected] = useState(() => new Map<string, NormalizedMediaInspect>());
  const [exifLoading, setExifLoading] = useState(false);
  const [exifError, setExifError] = useState(false);
  const [diagnostic, setDiagnostic] = useState<LightboxDiagnostic | null>(null);
  const [heldSize, setHeldSize] = useState<{ width: number; height: number } | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [view, setView] = useState<PhotoView>(RESTING_VIEW);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pictureAreaRef = useRef<HTMLDivElement>(null);
  const prevNavRef = useRef<HTMLButtonElement>(null);
  const nextNavRef = useRef<HTMLButtonElement>(null);
  const photoRef = useRef<HTMLDivElement>(null);
  const filmstripRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ id: number | undefined; x: number; y: number } | null>(null);
  const inspectPath = attachment ? normalizeArchiveAttachmentPath(attachment.relPath) : null;
  const gallery = attachments && attachments.length > 0 ? attachments : attachment ? [attachment] : [];
  const currentIndex = attachment
    ? Math.max(0, gallery.findIndex((item) => item.relPath === attachment.relPath))
    : -1;
  const canNavigate = gallery.length > 1 && Boolean(onSelect);
  const prevAttachment = canNavigate && currentIndex > 0 ? gallery[currentIndex - 1] : null;
  const nextAttachment = canNavigate && currentIndex >= 0 && currentIndex < gallery.length - 1
    ? gallery[currentIndex + 1]
    : null;

  // Reset while rendering, not in an effect: an effect would first commit the new
  // photo together with the previous photo's info and loaded state. Key by relPath
  // so re-renders creating fresh attachment wrapper objects do not reset zoom/EXIF.
  const attachmentKey = attachment?.relPath ?? null;
  const [resetForKey, setResetForKey] = useState(attachmentKey);
  if (attachmentKey !== resetForKey) {
    setResetForKey(attachmentKey);
    setLoaded(false);
    setError(false);
    setRetryKey(0);
    setUseOriginal(false);
    setHeldSize(null);
    setNaturalSize(null);
    setView(RESTING_VIEW);
    setDragging(false);
    setExifData(inspected.get(inspectPath ?? '') ?? null);
    setExifLoading(false);
    setExifError(false);
    setDiagnostic(null);
  }

  useEffect(() => {
    if (!attachment || attachment.kind !== 'image' || !showExif || !inspectPath || exifData) return;
    let cancelled = false;
    setExifLoading(true);
    setExifError(false);
    void mediaAPI
      .inspect(inspectPath)
      .then((result) => {
        inspected.set(inspectPath, result);
        if (!cancelled) setExifData(result);
      })
      .catch(() => {
        if (!cancelled) setExifError(true);
      })
      .finally(() => {
        if (!cancelled) setExifLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment, exifData, inspectPath, inspected, showExif]);

  useEffect(() => {
    // The dragged photo is gone, and with it the pointer-up that would end the drag.
    dragRef.current = null;
    filmstripRef.current
      ?.querySelector('[aria-current]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [attachment]);

  const updateView = useCallback((next: (current: PhotoView) => PhotoView) => {
    const width = photoRef.current?.offsetWidth ?? 0;
    const height = photoRef.current?.offsetHeight ?? 0;
    setView((current) => clampView(next(current), width, height));
  }, []);
  const changeZoom = useCallback((next: (zoom: number) => number) => {
    updateView((current) => {
      const zoom = clamp(next(current.zoom), MIN_ZOOM, MAX_ZOOM);
      if (zoom <= MIN_ZOOM) {
        dragRef.current = null;
        setDragging(false);
      }
      // What is in the middle of the screen stays in the middle.
      const ratio = zoom / current.zoom;
      return { zoom, panX: current.panX * ratio, panY: current.panY * ratio };
    });
  }, [updateView]);

  const isImage = attachment?.kind === 'image';
  // Native listener: React's own wheel listener is passive and cannot stop the
  // browser from zooming the whole page on Ctrl+wheel. Attach to the picture
  // viewport and the overlapping side nav zones so wheel zoom works across the
  // full photo width, while the EXIF overlay sibling stays naturally isolated.
  useEffect(() => {
    if (!isImage) return undefined;
    const targets = [pictureAreaRef.current, prevNavRef.current, nextNavRef.current].filter(
      (node): node is HTMLDivElement | HTMLButtonElement => node !== null,
    );
    if (targets.length === 0) return undefined;
    let travelled = 0;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      travelled += event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY : event.deltaY * WHEEL_STEP_PX;
      if (Math.abs(travelled) < WHEEL_STEP_PX) return;
      const step = travelled < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
      travelled = 0;
      changeZoom((zoom) => zoom + step);
    };
    for (const target of targets) {
      target.addEventListener('wheel', handleWheel, { passive: false });
    }
    return () => {
      for (const target of targets) {
        target.removeEventListener('wheel', handleWheel);
      }
    };
  }, [canNavigate, changeZoom, isImage]);

  const isOpen = Boolean(attachment);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const pendingBackRef = useRef<number | null>(null);
  // A history step of its own, so Back closes the photo and not the page under it.
  // Giving the step back waits one task: StrictMode replays this effect at once, and a
  // back() already on its way would close the photo that had just opened.
  useEffect(() => {
    if (!isOpen) return undefined;
    const pendingBack = pendingBackRef.current;
    pendingBackRef.current = null;
    if (pendingBack !== null) window.clearTimeout(pendingBack);
    // A cancelled return leaves our step in place, unless Back has already taken it.
    if (pendingBack === null || !window.history.state?.photoOpen) {
      window.history.pushState({ ...window.history.state, photoOpen: true }, '');
    }
    const handleBack = () => {
      if (!window.history.state?.photoOpen) onCloseRef.current();
    };
    window.addEventListener('popstate', handleBack);
    return () => {
      window.removeEventListener('popstate', handleBack);
      pendingBackRef.current = window.setTimeout(() => {
        pendingBackRef.current = null;
        if (window.history.state?.photoOpen) window.history.back();
      }, 0);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const trigger = document.activeElement;
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, [isOpen]);

  // Runs after every render: opening, reaching the last photo (disables "next") or
  // retrying a failed load (removes the button) would each leave focus outside.
  useEffect(() => {
    const dialog = dialogRef.current;
    const active = document.activeElement;
    if (dialog && (!dialog.contains(active) || active?.matches(':disabled'))) {
      dialog.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    if (!attachment) return undefined;

    const originalOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || active === dialogRef.current)) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first?.focus();
        }
      }
      if (event.key === 'ArrowLeft' && prevAttachment && onSelect) {
        event.preventDefault();
        onSelect(prevAttachment);
      }
      if (event.key === 'ArrowRight' && nextAttachment && onSelect) {
        event.preventDefault();
        onSelect(nextAttachment);
      }
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [attachment, nextAttachment, onClose, onSelect, prevAttachment]);

  if (!attachment || typeof document === 'undefined') return null;

  const isZoomed = view.zoom > MIN_ZOOM;
  const zoomPercent = `${Math.round(view.zoom * 100)}%`;
  const viewTransform = isZoomed
    ? `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`
    : undefined;
  const viewTransition = dragging
    ? ''
    : 'transition-transform duration-200 motion-reduce:transition-none';
  const downloadUrl = attachmentUrl(attachment.relPath);
  const mediaUrl = attachment.kind === 'image' && !useOriginal
    ? attachmentUrl(attachment.relPath, { variant: 'preview', maxPx: 1400 })
    : downloadUrl;
  const errorTitle = attachment.kind === 'image' && !useOriginal
    ? t('hostAgentMediaPreviewFailed')
    : t('hostAgentMediaLoadFailed');

  const handleMediaError = () => {
    setLoaded(false);
    setError(true);
    const failedUrl = mediaUrl;
    setDiagnostic({ layer: 'checking', status: null, url: failedUrl });
    void diagnoseMediaLoadFailure(failedUrl).then((nextDiagnostic) => {
      setDiagnostic((current) => (current?.url === failedUrl ? nextDiagnostic : current));
    });
  };

  const retryMedia = () => {
    setLoaded(false);
    setError(false);
    setDiagnostic(null);
    setRetryKey((key) => key + 1);
  };

  const toggleOriginalImage = () => {
    // Same photo, new file: keep its space so an open caption stays put while it loads.
    const photo = photoRef.current;
    if (loaded && photo) setHeldSize({ width: photo.offsetWidth, height: photo.offsetHeight });
    setLoaded(false);
    setError(false);
    setDiagnostic(null);
    setNaturalSize(null);
    setUseOriginal((prev) => !prev);
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isZoomed || event.button !== 0) return;
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic events or unsupported pointer IDs still pan cleanly via pointermove/pointerup.
    }
    setDragging(true);
  };

  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = dragRef.current;
    if (!from || from.pointerId !== event.pointerId) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    dragRef.current = { ...from, x: event.clientX, y: event.clientY };
    updateView((current) => ({ ...current, panX: current.panX + dx, panY: current.panY + dy }));
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  };

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
      aria-modal="true"
      aria-label={attachment.filename}
      className="fixed inset-0 z-[9999] flex min-h-dvh items-center justify-center bg-black p-3 outline-none sm:p-5"
      data-testid="host-agent-media-lightbox"
      onClick={onClose}
    >
      <div
        className="flex h-[92dvh] w-full max-w-[94vw] flex-col items-center sm:max-w-[960px]"
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="media-viewer-stage relative min-h-0 w-full flex-1"
          data-testid="host-agent-media-lightbox-frame"
          onTouchStart={(event) => {
            // Once zoomed in, or when a second finger joins, never treat the gesture as a swipe.
            if (!canNavigate || isZoomed || event.touches.length !== 1) {
              touchStartRef.current = null;
              return;
            }
            const touch = event.touches[0];
            touchStartRef.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
          }}
          onTouchEnd={(event) => {
            const start = touchStartRef.current;
            touchStartRef.current = null;
            if (!start || !canNavigate || isZoomed || event.changedTouches.length === 0) return;
            const touch = Array.from(event.changedTouches).find((item) => item.identifier === start.id);
            if (!touch) return;
            const dx = touch.clientX - start.x;
            const dy = touch.clientY - start.y;
            if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy)) return;
            if (dx > 0 && prevAttachment) {
              onSelect?.(prevAttachment);
            } else if (dx < 0 && nextAttachment) {
              onSelect?.(nextAttachment);
            }
          }}
          onTouchCancel={() => {
            touchStartRef.current = null;
          }}
        >
          {/* Only the picture area clips (placeholder, zoomed photo) and owns wheel zoom.
              The arrow zones are direct siblings on the unclipped stage so they can hang past its edge. */}
          <div
            ref={pictureAreaRef}
            className="absolute inset-0 flex items-center justify-center overflow-hidden sm:grid sm:grid-cols-[minmax(3.5rem,1fr)_minmax(0,auto)_minmax(3.5rem,1fr)]"
            data-testid="media-lightbox-picture-area"
          >
            {isImage && !error && (
              // Covers the area the photo will fill, so opening never shows an empty stage.
              <div
                key={`thumbnail-${attachment.relPath}`}
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 sm:inset-x-14 ${viewTransition}`}
                style={{ transform: viewTransform }}
              >
                <img
                  src={attachment.previewSrc || attachmentUrl(attachment.relPath, { variant: 'thumbnail', maxPx: 120 })}
                  alt=""
                  data-testid="media-lightbox-thumbnail"
                  className={`h-full w-full object-contain transition-opacity duration-200 ${loaded ? 'opacity-0 delay-200' : 'opacity-100'}`}
                />
              </div>
            )}
            <div
              className={`relative flex h-full min-h-0 w-full min-w-0 items-center justify-center sm:col-start-2 ${isZoomed ? '' : 'overflow-hidden'}`}
              data-testid="media-lightbox-main-column"
            >
              {!loaded && !error && (
                <div
                  className={`pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl text-xs text-[var(--color-primary)] ${isImage ? '' : 'bg-black/45'} font-order`}
                  data-testid="host-agent-media-loading"
                >
                  <span className="rounded-full bg-black/55 px-3 py-1">{t('hostAgentMediaLoading')}</span>
                </div>
              )}
              {error && (
                <div
                  className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-xl bg-black/60 px-5 text-center text-xs text-[var(--color-primary)] font-order"
                  data-testid="host-agent-media-error"
                >
                  <span className="text-[0.84rem] text-[var(--color-primary)]">{errorTitle}</span>
                  {diagnostic && (
                    <>
                      <span className="max-w-[min(78vw,520px)] text-[var(--color-muted)]">
                        {t(diagnosticTextKey(diagnostic.layer), {
                          status: diagnostic.status ?? '',
                        })}
                      </span>
                      <span
                        className="max-w-[min(78vw,520px)] truncate text-[0.65rem] text-[var(--color-secondary)]"
                        data-testid="host-agent-media-diagnostic-url"
                      >
                        {t('hostAgentMediaDiagnosticUrl', { url: diagnostic.url })}
                      </span>
                    </>
                  )}
                  <button
                    type="button"
                    className="rounded-full border border-[var(--color-cyan)]/35 px-3 py-1 text-[var(--color-cyan)]"
                    aria-label={t('hostAgentMediaRetryAria')}
                    onClick={retryMedia}
                  >
                    {t('hostAgentMediaRetry')}
                  </button>
                </div>
              )}
              {attachment.kind === 'image' ? (
                <div
                  key={attachment.relPath}
                  ref={photoRef}
                  data-testid="media-lightbox-photo"
                  className={`media-viewer-photo select-none ${viewTransition} ${isZoomed ? 'touch-none' : ''} ${
                    isZoomed ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : ''
                  }`}
                  style={{ ...heldSize, transform: viewTransform }}
                  onDoubleClick={() => changeZoom((zoom) => (zoom > MIN_ZOOM ? MIN_ZOOM : 2))}
                  onPointerDown={startDrag}
                  onPointerMove={drag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={endDrag}
                >
                  <img
                    key={`image-${useOriginal ? 'original' : 'preview'}-${retryKey}`}
                    src={mediaUrl}
                    alt={attachment.filename}
                    data-testid="host-agent-media-lightbox-image"
                    loading="eager"
                    draggable={false}
                    onLoad={(event) => {
                      const { naturalWidth, naturalHeight } = event.currentTarget;
                      setNaturalSize(naturalWidth && naturalHeight ? { width: naturalWidth, height: naturalHeight } : null);
                      setLoaded(true);
                      setHeldSize(null);
                    }}
                    onError={handleMediaError}
                    className={`object-contain transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
                  />
                </div>
              ) : (
                <video
                  key={`video-${attachment.relPath}-${retryKey}`}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  data-testid="host-agent-media-lightbox-video"
                  onLoadedData={() => setLoaded(true)}
                  onError={handleMediaError}
                  className={`max-h-full max-w-full bg-black object-contain transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
                >
                  <source src={downloadUrl} type={attachment.contentType} />
                </video>
              )}
            </div>
          </div>
          <div className="media-viewer-bar">
            {canNavigate && (
              <span data-testid="media-lightbox-counter" className="media-viewer-counter">
                {currentIndex + 1}
                <span> / {gallery.length}</span>
              </span>
            )}
            <button
              type="button"
              aria-label={t('hostAgentMediaClose')}
              className="media-viewer-glyph media-viewer-glyph--end ml-auto"
              onClick={onClose}
            >
              <span className="material-symbols-outlined">close</span>
            </button>
          </div>
          {canNavigate && (
            <>
              <button
                ref={prevNavRef}
                type="button"
                data-testid="media-lightbox-prev"
                aria-label={t('mediaPrev')}
                disabled={!prevAttachment}
                onClick={(event) => {
                  // A mis-aimed click on the big zone must never reach the backdrop, which closes.
                  event.stopPropagation();
                  if (prevAttachment) onSelect?.(prevAttachment);
                }}
                className={`media-viewer-glyph media-viewer-glyph--start media-viewer-glyph--nav${isImage ? '' : ' media-viewer-glyph--video'}`}
              >
                <span className="material-symbols-outlined">chevron_left</span>
              </button>
              <button
                ref={nextNavRef}
                type="button"
                data-testid="media-lightbox-next"
                aria-label={t('mediaNext')}
                disabled={!nextAttachment}
                onClick={(event) => {
                  event.stopPropagation();
                  if (nextAttachment) onSelect?.(nextAttachment);
                }}
                className={`media-viewer-glyph media-viewer-glyph--end media-viewer-glyph--nav${isImage ? '' : ' media-viewer-glyph--video'}`}
              >
                <span className="material-symbols-outlined">chevron_right</span>
              </button>
            </>
          )}
          {/* Photo info lies over the bottom of the stage on a dark gradient. It is
              absolutely positioned, so it takes no height of its own and the photo
              never moves when it opens or closes; it stops its own clicks and touch
              gestures so reading or scrolling it never closes or swipes the photo. */}
          <AnimatePresence>
            {isImage && showExif && (
              <motion.div
                data-testid="media-exif-panel"
                className="absolute inset-x-0 bottom-0 z-30 max-h-[30dvh] overflow-y-auto bg-gradient-to-t from-black/86 via-black/62 via-68% to-transparent px-4 pt-8 pb-3 text-[length:var(--text-caption)] leading-relaxed text-[var(--color-muted)]"
                onClick={(event) => event.stopPropagation()}
                onTouchStart={(event) => event.stopPropagation()}
                onTouchEnd={(event) => event.stopPropagation()}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={FACTS_TRANSITION}
              >
                {exifLoading && <p>{t('mediaExifLoading')}</p>}
                {exifError && <p className="text-[var(--color-coral)]">{t('mediaExifUnavailable')}</p>}
                {exifData && (
                  <>
                    <dl className="mb-1 flex flex-wrap gap-x-9 gap-y-1">
                      {exifData.width && exifData.height && (
                        <ExifFact label={t('mediaExifDimensions')}>
                          {exifData.width} × {exifData.height}
                          {exifData.format ? ` ${exifData.format}` : ''}
                        </ExifFact>
                      )}
                      {exifData.captureTimeIso && (
                        <ExifFact label={t('mediaExifCapturedAt')}>
                          {formatExifCaptureTime(exifData.captureTimeIso, exifData.timezoneAuthority)}
                        </ExifFact>
                      )}
                      {(exifData.cameraMake || exifData.cameraModel) && (
                        <ExifFact label={t('mediaExifCamera')}>
                          {[exifData.cameraMake, exifData.cameraModel].filter(Boolean).join(' ')}
                        </ExifFact>
                      )}
                      {exifData.gps && (
                        <ExifFact label={t('mediaExifGps')}>
                          {exifData.gps.latitude.toFixed(5)}, {exifData.gps.longitude.toFixed(5)}
                        </ExifFact>
                      )}
                    </dl>
                    <p>{exifData.hasExif ? t('mediaExifPhotoNote') : t('mediaExifEmpty')}</p>
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        {isImage && (
          <div className="mt-2 flex w-full shrink-0 items-baseline justify-between gap-4 text-[length:var(--text-caption)] text-[var(--color-muted)]">
            <span
              data-testid="media-lightbox-variant-badge"
              className={useOriginal ? 'text-[var(--color-gold)] font-order' : 'font-order'}
            >
              {useOriginal ? t('lightboxOriginalBadge') : t('lightboxPreviewBadge')}
              {naturalSize ? ` · ${naturalSize.width} × ${naturalSize.height}` : ''}
            </span>
            <span className="max-sm:hidden">{t('lightboxZoomHint')}</span>
          </div>
        )}
        <div className="mt-3 flex w-full shrink-0 items-center justify-end gap-4">
          {canNavigate && (
            <div
              ref={filmstripRef}
              data-testid="media-lightbox-filmstrip"
              className="media-viewer-filmstrip"
            >
              {gallery.map((item) => {
                const active = item.relPath === attachment.relPath;
                return (
                  <button
                    key={item.relPath}
                    type="button"
                    onClick={() => {
                      if (!active) onSelect?.(item);
                    }}
                    aria-label={item.filename}
                    aria-current={active ? 'true' : undefined}
                    className="media-viewer-thumb"
                  >
                    {item.kind === 'image' ? (
                      <img
                        src={attachmentUrl(item.relPath, { variant: 'thumbnail', maxPx: 120 })}
                        alt={item.filename}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-[var(--color-cyan)]">
                        <span className="material-symbols-outlined text-lg">play_circle</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-2">
            {isImage && (
              <>
                <div className="flex items-center gap-2 max-sm:hidden">
                  <button
                    type="button"
                    data-testid="media-lightbox-zoom-out"
                    aria-label={t('lightboxZoomOut')}
                    disabled={view.zoom <= MIN_ZOOM}
                    className="media-viewer-tool disabled:cursor-default disabled:opacity-40"
                    onClick={() => changeZoom((zoom) => zoom - BUTTON_ZOOM_STEP)}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    data-testid="media-lightbox-zoom-readout"
                    aria-label={`${t('lightboxZoomReset')} (${zoomPercent})`}
                    title={t('lightboxZoomReset')}
                    className="media-viewer-tool tabular-nums"
                    onClick={() => {
                      dragRef.current = null;
                      setDragging(false);
                      setView(RESTING_VIEW);
                    }}
                  >
                    {zoomPercent}
                  </button>
                  <button
                    type="button"
                    data-testid="media-lightbox-zoom-in"
                    aria-label={t('lightboxZoomIn')}
                    disabled={view.zoom >= MAX_ZOOM}
                    className="media-viewer-tool disabled:cursor-default disabled:opacity-40"
                    onClick={() => changeZoom((zoom) => zoom + BUTTON_ZOOM_STEP)}
                  >
                    +
                  </button>
                </div>
                <button
                  type="button"
                  data-testid="media-exif-toggle-button"
                  aria-expanded={showExif}
                  className="media-viewer-tool"
                  onClick={() => setShowExif((prev) => !prev)}
                >
                  {t('mediaExifToggle')}
                </button>
                <button
                  type="button"
                  aria-label={t('hostAgentMediaViewOriginalAria', { filename: attachment.filename })}
                  aria-pressed={useOriginal}
                  className="media-viewer-tool"
                  onClick={toggleOriginalImage}
                >
                  {t('hostAgentMediaViewOriginal')}
                </button>
              </>
            )}
            <a
              href={downloadUrl}
              download={attachment.filename}
              aria-label={t('hostAgentMediaDownloadAria', { filename: attachment.filename })}
              className="media-viewer-tool"
            >
              {t('hostAgentMediaDownload')}
            </a>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
