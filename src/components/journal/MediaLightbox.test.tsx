import { StrictMode, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mediaAPI } from '@/lib/api-client';
import type { NormalizedMediaInspect } from '@/lib/v1-contract';
import { MediaLightbox, type MediaLightboxAttachment } from './MediaLightbox';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const translations: Record<string, string> = {
        hostAgentMediaLoading: 'Loading...',
        hostAgentMediaLoadFailed: 'Media failed to load',
        hostAgentMediaPreviewFailed: 'Preview failed',
        hostAgentMediaRetry: 'Retry',
        hostAgentMediaRetryAria: 'Retry media load',
        hostAgentMediaViewOriginal: 'View Original',
        hostAgentMediaViewOriginalAria: 'View original {{filename}}',
        hostAgentMediaDownload: 'Download',
        hostAgentMediaDownloadAria: 'Download attachment {{filename}}',
        hostAgentMediaClose: 'Close',
        hostAgentMediaDiagnosticChecking: 'Checking the media path...',
        hostAgentMediaDiagnosticBackend: 'Backend returned {{status}}.',
        hostAgentMediaDiagnosticTunnel: 'Tunnel returned {{status}}.',
        hostAgentMediaDiagnosticBrowser: 'Browser could not render media.',
        hostAgentMediaDiagnosticNetwork: 'Network request failed.',
        hostAgentMediaDiagnosticHttp: 'Media request returned {{status}}.',
        hostAgentMediaDiagnosticUnknown: 'Unknown media failure.',
        hostAgentMediaDiagnosticUrl: 'Request {{url}}',
      };
      const value = translations[key] ?? key;
      return Object.entries(opts ?? {}).reduce(
        (text, [name, replacement]) => text.replace(`{{${name}}}`, String(replacement)),
        value,
      );
    },
  }),
}));

const imageAttachment: MediaLightboxAttachment = {
  relPath: 'attachments/2026/04/photo.jpg',
  filename: 'photo.jpg',
  contentType: 'image/jpeg',
  sizeBytes: 12345,
  kind: 'image',
};

afterEach(() => {
  document.body.style.overflow = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Back', () => {
  it('closes the photo on Back, and leaves no extra step behind when closed by hand', async () => {
    const before = window.history.length;
    const onClose = vi.fn();
    const first = render(<LightboxHarness onClose={onClose} />);
    expect(window.history.length).toBe(before + 1);
    act(() => window.history.back());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('host-agent-media-lightbox')).not.toBeInTheDocument();
    first.unmount();

    render(<LightboxHarness onClose={onClose} />);
    expect(window.history.state.photoOpen).toBe(true);
    fireEvent.click(screen.getByLabelText('Close'));
    await waitFor(() => expect(window.history.state?.photoOpen).toBeUndefined());
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it.each(['Back', 'the close button'])(
    'stays open under StrictMode and then closes by %s with a single history step',
    async (way) => {
      const push = vi.spyOn(window.history, 'pushState');
      const back = vi.spyOn(window.history, 'back');
      const onClose = vi.fn();
      render(
        <StrictMode>
          <LightboxHarness onClose={onClose} />
        </StrictMode>,
      );
      // Long enough for a traversal started by the replayed cleanup to land.
      await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(back).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByTestId('host-agent-media-lightbox')).toBeInTheDocument();
      expect(push).toHaveBeenCalledTimes(1);
      expect(window.history.state.photoOpen).toBe(true);

      if (way === 'Back') act(() => window.history.back());
      else fireEvent.click(screen.getByLabelText('Close'));

      await waitFor(() => expect(window.history.state?.photoOpen).toBeUndefined());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
      // The step is given back exactly once, whoever asked.
      expect(back).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('host-agent-media-lightbox')).not.toBeInTheDocument();
    },
  );
});

function LightboxHarness({ onClose }: { onClose: () => void }) {
  const [attachment, setAttachment] = useState<MediaLightboxAttachment | null>(imageAttachment);
  return (
    attachment ? (
      <MediaLightbox
        attachment={attachment}
        onClose={() => {
          onClose();
          setAttachment(null);
        }}
      />
    ) : (
      <button type="button" onClick={() => setAttachment(imageAttachment)}>
        Reopen
      </button>
    )
  );
}

const gallery: MediaLightboxAttachment[] = [1, 2].map((index) => ({
  relPath: `attachments/2026/05/photo-${index}.jpg`,
  filename: `photo-${index}.jpg`,
  contentType: 'image/jpeg',
  sizeBytes: 1024 * index,
  kind: 'image',
}));

function GalleryHarness() {
  const [active, setActive] = useState<MediaLightboxAttachment | null>(null);
  return (
    <>
      <button type="button" onClick={() => setActive(gallery[0])}>Open photo 1</button>
      {active && (
        <MediaLightbox
          attachment={active}
          attachments={gallery}
          onSelect={setActive}
          onClose={() => setActive(null)}
        />
      )}
    </>
  );
}

function inspected(width: number, height: number): NormalizedMediaInspect {
  return {
    filename: null,
    sizeBytes: null,
    contentType: null,
    width,
    height,
    format: 'JPEG',
    hasExif: false,
    captureTimeIso: null,
    timezoneAuthority: null,
    cameraMake: null,
    cameraModel: null,
    gps: null,
    warnings: [],
  };
}

describe('MediaLightbox', () => {
  it('uses a preview image, keeps download explicit, and ignores interaction inside the dialog', () => {
    const onClose = vi.fn();
    render(<LightboxHarness onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: 'photo.jpg' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('host-agent-media-lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/photo.jpg?variant=preview&max_px=1400',
    );
    expect(screen.getByRole('link', { name: 'Download attachment photo.jpg' })).toHaveAttribute(
      'href',
      '/api/v1/media/file/attachments/2026/04/photo.jpg',
    );
    expect(screen.getByRole('link', { name: 'Download attachment photo.jpg' })).toHaveAttribute(
      'download',
      'photo.jpg',
    );

    fireEvent.click(screen.getByTestId('host-agent-media-lightbox-frame'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes from the backdrop and restores the previous body scroll style', () => {
    const onClose = vi.fn();
    document.body.style.overflow = 'scroll';
    render(<LightboxHarness onClose={onClose} />);

    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(screen.getByTestId('host-agent-media-lightbox'));

    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('scroll');
  });

  it('closes from the explicit close action', () => {
    const onClose = vi.fn();
    render(<LightboxHarness onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Escape and cleans up its scoped key handler', () => {
    const onClose = vi.fn();
    document.body.style.overflow = 'auto';
    render(<LightboxHarness onClose={onClose} />);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('auto');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('starts a reopened session on preview without stale error diagnostics', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(<LightboxHarness onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'View original photo.jpg' }));
    expect(screen.getByTestId('host-agent-media-lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/photo.jpg',
    );
    fireEvent.error(screen.getByTestId('host-agent-media-lightbox-image'));
    expect(screen.getByTestId('host-agent-media-error')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));

    expect(screen.getByTestId('host-agent-media-lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/photo.jpg?variant=preview&max_px=1400',
    );
    expect(screen.queryByTestId('host-agent-media-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('host-agent-media-diagnostic-url')).not.toBeInTheDocument();
  });

  it('supports prev/next buttons, keyboard arrows, and dimmed thumbnail filmstrip for multi-photo galleries', () => {
    const onSelect = vi.fn();
    const first = {
      relPath: 'attachments/2026/05/photo-1.jpg',
      filename: 'photo-1.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 1024,
      kind: 'image' as const,
    };
    const second = {
      relPath: 'attachments/2026/05/photo-2.jpg',
      filename: 'photo-2.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 2048,
      kind: 'image' as const,
    };

    render(
      <MediaLightbox
        attachment={first}
        attachments={[first, second]}
        onSelect={onSelect}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('media-lightbox-counter')).toHaveTextContent('1 / 2');
    expect(screen.getByTestId('media-lightbox-filmstrip')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('media-lightbox-next'));
    expect(onSelect).toHaveBeenCalledWith(second);

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it.each([0, 1, 2])('keeps media centered and arrows outside its frame at gallery index %i', (activeIndex) => {
    const gallery = [1, 2, 3].map((index) => ({
      relPath: `attachments/2026/05/photo-${index}.jpg`,
      filename: `photo-${index}.jpg`,
      contentType: 'image/jpeg',
      sizeBytes: 1024 * index,
      kind: 'image' as const,
    }));

    render(
      <MediaLightbox
        attachment={gallery[activeIndex]}
        attachments={gallery}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const frame = screen.getByTestId('host-agent-media-lightbox-frame');
    const pictureArea = screen.getByTestId('media-lightbox-picture-area');
    const main = screen.getByTestId('media-lightbox-main-column');
    const prev = screen.getByTestId('media-lightbox-prev');
    const next = screen.getByTestId('media-lightbox-next');
    // The stage itself no longer clips: the arrow zones hang past its edge.
    expect(frame).toHaveClass('relative', 'min-h-0', 'flex-1');
    expect(frame).not.toHaveClass('overflow-hidden');
    // Only the picture area clips, exactly where the stage used to.
    expect(pictureArea.parentElement).toBe(frame);
    expect(pictureArea).toHaveClass(
      'absolute',
      'inset-0',
      'overflow-hidden',
      'sm:grid',
      'sm:grid-cols-[minmax(3.5rem,1fr)_minmax(0,auto)_minmax(3.5rem,1fr)]',
    );
    expect(main.parentElement).toBe(pictureArea);
    // The photo keeps the middle track now that the old arrow columns are gone.
    expect(main).toHaveClass('sm:col-start-2');
    expect(main).toContainElement(screen.getByTestId('host-agent-media-lightbox-image'));
    // Arrows are the stage's own children, outside the picture area.
    expect(prev.parentElement).toBe(frame);
    expect(next.parentElement).toBe(frame);
    expect(pictureArea).not.toContainElement(prev);
    expect(pictureArea).not.toContainElement(next);
    for (const zone of [prev, next]) {
      expect(zone).toHaveClass('media-viewer-glyph', 'media-viewer-glyph--nav');
    }
    // The marks keep their edge alignment; only the hit zone grew.
    expect(prev).toHaveClass('media-viewer-glyph--start');
    expect(next).toHaveClass('media-viewer-glyph--end');
    expect(prev).toHaveProperty('disabled', activeIndex === 0);
    expect(next).toHaveProperty('disabled', activeIndex === gallery.length - 1);
  });

  it('turns the page from the arrow zones without closing, and a disabled zone only swallows the click', () => {
    const three = [1, 2, 3].map((index) => ({
      relPath: `attachments/2026/05/photo-${index}.jpg`,
      filename: `photo-${index}.jpg`,
      contentType: 'image/jpeg',
      sizeBytes: 1024 * index,
      kind: 'image' as const,
    }));
    const onClose = vi.fn();
    const onSelect = vi.fn();
    const props = { attachments: three, onSelect, onClose };

    const middle = render(<MediaLightbox attachment={three[1]} {...props} />);
    fireEvent.click(screen.getByTestId('media-lightbox-prev'));
    expect(onSelect).toHaveBeenLastCalledWith(three[0]);
    fireEvent.click(screen.getByTestId('media-lightbox-next'));
    expect(onSelect).toHaveBeenLastCalledWith(three[2]);
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    middle.unmount();

    const first = render(<MediaLightbox attachment={three[0]} {...props} />);
    expect(screen.getByTestId('media-lightbox-prev')).toBeDisabled();
    fireEvent.click(screen.getByTestId('media-lightbox-prev'));
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    first.unmount();

    render(<MediaLightbox attachment={three[2]} {...props} />);
    expect(screen.getByTestId('media-lightbox-next')).toBeDisabled();
    fireEvent.click(screen.getByTestId('media-lightbox-next'));
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('supports horizontal touch swipe navigation on mobile viewports', () => {
    const gallery = [1, 2].map((index) => ({
      relPath: `attachments/2026/05/photo-${index}.jpg`,
      filename: `photo-${index}.jpg`,
      contentType: 'image/jpeg',
      sizeBytes: 1024 * index,
      kind: 'image' as const,
    }));
    const onSelect = vi.fn();

    render(
      <MediaLightbox
        attachment={gallery[0]}
        attachments={gallery}
        onSelect={onSelect}
        onClose={vi.fn()}
      />,
    );

    const viewport = screen.getByTestId('media-lightbox-picture-area');
    const photo = screen.getByTestId('media-lightbox-photo');
    // A real gesture lands on the photo and bubbles to the viewport handler.
    fireEvent.touchStart(photo, { touches: [{ clientX: 280, clientY: 200 }] });
    fireEvent.touchEnd(photo, { changedTouches: [{ clientX: 180, clientY: 205 }] });
    expect(onSelect).toHaveBeenCalledWith(gallery[1]);

    onSelect.mockClear();
    fireEvent.touchStart(viewport, { touches: [{ clientX: 280, clientY: 200 }] });
    fireEvent.touchEnd(viewport, { changedTouches: [{ clientX: 180, clientY: 205 }] });
    expect(onSelect).toHaveBeenCalledWith(gallery[1]);

    // Swiping from the transparent right-edge nav hit zone overlapping the photo edge also turns the page.
    onSelect.mockClear();
    const nextZone = screen.getByTestId('media-lightbox-next');
    fireEvent.touchStart(nextZone, { touches: [{ clientX: 380, clientY: 200 }] });
    fireEvent.touchEnd(nextZone, { changedTouches: [{ clientX: 260, clientY: 205 }] });
    expect(onSelect).toHaveBeenCalledWith(gallery[1]);
  });

  it('keeps the photo info panel open across photos and never shows the previous photo\'s info', async () => {
    let resolveSecond!: (value: NormalizedMediaInspect) => void;
    vi.spyOn(mediaAPI, 'inspect')
      .mockResolvedValueOnce(inspected(4000, 3000))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    render(<GalleryHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));
    const photoLoads = () => fireEvent.load(screen.getByTestId('host-agent-media-lightbox-image'));
    photoLoads();
    fireEvent.click(screen.getByTestId('media-exif-toggle-button'));
    // The info lies over the bottom of the stage as an overlay, not in a row of its own.
    const frame = screen.getByTestId('host-agent-media-lightbox-frame');
    const panel = screen.getByTestId('media-exif-panel');
    expect(frame).toContainElement(panel);
    expect(panel).toHaveClass('absolute', 'inset-x-0', 'bottom-0');
    expect(await screen.findByText(/4000 × 3000/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('media-lightbox-next'));
    expect(screen.queryByText(/4000 × 3000/)).not.toBeInTheDocument();
    photoLoads();
    expect(screen.getByTestId('media-exif-panel')).toBeInTheDocument();
    expect(screen.queryByText(/4000 × 3000/)).not.toBeInTheDocument();

    await act(async () => resolveSecond(inspected(800, 600)));
    expect(screen.getByText(/800 × 600/)).toBeInTheDocument();
    expect(mediaAPI.inspect).toHaveBeenCalledTimes(2);

    // Going back shows what was already read.
    fireEvent.click(screen.getByTestId('media-lightbox-prev'));
    photoLoads();
    expect(screen.getByText(/4000 × 3000/)).toBeInTheDocument();
    expect(mediaAPI.inspect).toHaveBeenCalledTimes(2);
  });

  it('lays the photo info over the stage bottom: no height of its own, off the filmstrip and actions, and it never closes the photo', async () => {
    const onClose = vi.fn();
    const onSelect = vi.fn();
    vi.spyOn(mediaAPI, 'inspect').mockResolvedValue(inspected(4000, 3000));
    render(
      <MediaLightbox attachment={gallery[0]} attachments={gallery} onSelect={onSelect} onClose={onClose} />,
    );

    const frame = screen.getByTestId('host-agent-media-lightbox-frame');
    const pictureArea = screen.getByTestId('media-lightbox-picture-area');
    const column = frame.parentElement as HTMLElement;
    const rowsBefore = Array.from(column.children);
    const frameClassBefore = frame.className;
    expect(screen.queryByTestId('media-exif-panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('media-exif-toggle-button'));
    const panel = screen.getByTestId('media-exif-panel');

    // Inside the stage, pinned to its bottom edge, on a dark gradient that fades upward.
    expect(panel.parentElement).toBe(frame);
    // The EXIF overlay is a sibling of the picture viewport (so wheel zoom never
    // reaches it) and stops its own touch propagation (so scrolling it never swipes).
    expect(panel.parentElement).toBe(pictureArea.parentElement);
    expect(pictureArea).not.toContainElement(panel);
    expect(panel).not.toContainElement(pictureArea);
    expect(panel).toHaveClass('absolute', 'inset-x-0', 'bottom-0', 'z-30');
    expect(panel).toHaveClass('bg-gradient-to-t', 'from-black/86', 'via-black/62', 'via-68%', 'to-transparent');

    // Opening it adds no row to the column and leaves the stage alone, so neither the
    // photo nor the filmstrip and action rows below can move.
    const rowsAfter = Array.from(column.children);
    expect(rowsAfter).toHaveLength(rowsBefore.length);
    rowsAfter.forEach((row, index) => expect(row).toBe(rowsBefore[index]));
    expect(frame.className).toBe(frameClassBefore);
    expect(frame).not.toContainElement(screen.getByTestId('media-lightbox-filmstrip'));
    expect(frame).not.toContainElement(screen.getByTestId('media-exif-toggle-button'));
    expect(frame).not.toContainElement(screen.getByRole('link', { name: 'Download attachment photo-1.jpg' }));

    // Reading the info — on its gradient as much as its text — never closes the photo.
    expect(await screen.findByText(/4000 × 3000/)).toBeInTheDocument();
    fireEvent.click(panel);
    fireEvent.click(screen.getByText(/4000 × 3000/));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('media-exif-panel')).toBeInTheDocument();

    // Scrolling the wheel inside the EXIF overlay must not hijack into photo zoom.
    const readout = screen.getByTestId('media-lightbox-zoom-readout');
    expect(readout).toHaveTextContent('100%');
    const wheelEvent = new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true });
    panel.dispatchEvent(wheelEvent);
    expect(wheelEvent.defaultPrevented).toBe(false);
    expect(readout).toHaveTextContent('100%');
    expect(screen.getByTestId('media-lightbox-photo').style.transform).toBe('');

    // Swiping across the EXIF overlay is scrolling, never photo navigation.
    fireEvent.touchStart(panel, { touches: [{ clientX: 280, clientY: 200 }] });
    fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 180, clientY: 205 }] });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shrinks nav hit zones for videos so native controls stay unobstructed', () => {
    const media = [
      {
        relPath: 'attachments/2026/05/clip-1.mp4',
        filename: 'clip-1.mp4',
        contentType: 'video/mp4',
        sizeBytes: 2048,
        kind: 'video' as const,
      },
      {
        relPath: 'attachments/2026/05/clip-2.mp4',
        filename: 'clip-2.mp4',
        contentType: 'video/mp4',
        sizeBytes: 4096,
        kind: 'video' as const,
      },
    ];
    render(<MediaLightbox attachment={media[0]} attachments={media} onSelect={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByTestId('media-lightbox-prev')).toHaveClass('media-viewer-glyph--video');
    expect(screen.getByTestId('media-lightbox-next')).toHaveClass('media-viewer-glyph--video');
  });

  it('leaves wheel events to the video controls on video attachments', () => {
    const clip: MediaLightboxAttachment = {
      ...imageAttachment,
      relPath: 'attachments/2026/05/clip.mp4',
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      kind: 'video',
    };
    render(<MediaLightbox attachment={clip} onClose={vi.fn()} />);

    const wheelEvent = new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true });
    screen.getByTestId('host-agent-media-lightbox-video').dispatchEvent(wheelEvent);
    expect(wheelEvent.defaultPrevented).toBe(false);
  });

  it('moves focus into the lightbox, loops Tab inside it, and returns focus on close', () => {
    render(<GalleryHarness />);
    const trigger = screen.getByRole('button', { name: 'Open photo 1' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveFocus();

    const first = screen.getByRole('button', { name: 'Close' });
    const last = screen.getByRole('link', { name: 'Download attachment photo-1.jpg' });
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();

    fireEvent.keyDown(last, { key: 'Escape' });
    expect(trigger).toHaveFocus();
  });

  it('keeps focus in the lightbox when the focused control is disabled', () => {
    render(<GalleryHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));
    const dialog = screen.getByRole('dialog');

    const next = screen.getByTestId('media-lightbox-next');
    next.focus();
    fireEvent.click(next);
    expect(next).toBeDisabled();
    expect(dialog).toHaveFocus();
  });

  it('toggles between the original and the preview without moving the controls', () => {
    render(<LightboxHarness onClose={vi.fn()} />);
    const original = screen.getByRole('button', { name: 'View original photo.jpg' });
    const src = () => screen.getByTestId('host-agent-media-lightbox-image').getAttribute('src');

    fireEvent.click(original);
    expect(original).toHaveAttribute('aria-pressed', 'true');
    expect(src()).toBe('/api/v1/media/file/attachments/2026/04/photo.jpg');

    fireEvent.click(original);
    expect(original).toHaveAttribute('aria-pressed', 'false');
    expect(src()).toContain('variant=preview');
  });

  describe('opening without a black stage', () => {
    it('shows the small cached picture until the large one has loaded, then fades across', () => {
      render(<GalleryHarness />);
      fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));
      const thumbnail = () => screen.getByTestId('media-lightbox-thumbnail');
      const image = () => screen.getByTestId('host-agent-media-lightbox-image');
      expect(thumbnail()).toHaveAttribute(
        'src',
        '/api/v1/media/file/attachments/2026/05/photo-1.jpg?variant=thumbnail&max_px=120',
      );
      expect(thumbnail()).toHaveClass('opacity-100');
      expect(image()).toHaveClass('opacity-0');
      // Behind the large image, not over it.
      expect(thumbnail().compareDocumentPosition(image()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.load(image());
      expect(image()).toHaveClass('opacity-100');
      expect(thumbnail()).toHaveClass('opacity-0');

      fireEvent.click(screen.getByTestId('media-lightbox-next'));
      expect(thumbnail().getAttribute('src')).toContain('photo-2.jpg');
      expect(thumbnail()).toHaveClass('opacity-100');
    });

    it('reuses a provided previewSrc for the placeholder and falls back to the 120px thumbnail without it', () => {
      const previewSrc = '/api/v1/media/file/attachments/2026/04/photo.jpg?variant=preview&max_px=1400';
      const first = render(
        <MediaLightbox
          attachment={{ ...imageAttachment, previewSrc }}
          onClose={vi.fn()}
        />,
      );
      const thumbnail = () => screen.getByTestId('media-lightbox-thumbnail');
      expect(thumbnail()).toHaveAttribute('src', previewSrc);
      expect(thumbnail()).toHaveClass('opacity-100');
      fireEvent.load(screen.getByTestId('host-agent-media-lightbox-image'));
      expect(thumbnail()).toHaveClass('opacity-0');
      first.unmount();

      render(<MediaLightbox attachment={imageAttachment} onClose={vi.fn()} />);
      expect(thumbnail()).toHaveAttribute(
        'src',
        '/api/v1/media/file/attachments/2026/04/photo.jpg?variant=thumbnail&max_px=120',
      );
    });

    it('steps aside for the error message, and videos have none', () => {
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
      const { unmount } = render(<LightboxHarness onClose={vi.fn()} />);
      fireEvent.error(screen.getByTestId('host-agent-media-lightbox-image'));
      expect(screen.queryByTestId('media-lightbox-thumbnail')).not.toBeInTheDocument();
      unmount();

      render(
        <MediaLightbox
          attachment={{ ...imageAttachment, relPath: 'attachments/a.mp4', contentType: 'video/mp4', kind: 'video' }}
          onClose={vi.fn()}
        />,
      );
      for (const id of ['media-lightbox-thumbnail', 'media-lightbox-zoom-in', 'media-lightbox-variant-badge']) {
        expect(screen.queryByTestId(id)).not.toBeInTheDocument();
      }
    });
  });

  it('says which file is on screen and how large it is', () => {
    render(<LightboxHarness onClose={vi.fn()} />);
    const badge = screen.getByTestId('media-lightbox-variant-badge');
    const loadAt = (width: number, height: number) => {
      const image = screen.getByTestId('host-agent-media-lightbox-image');
      Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
      fireEvent.load(image);
    };
    expect(badge.textContent).toBe('lightboxPreviewBadge');
    loadAt(1400, 1050);
    expect(badge.textContent).toBe('lightboxPreviewBadge · 1400 × 1050');

    fireEvent.click(screen.getByRole('button', { name: 'View original photo.jpg' }));
    expect(badge.textContent).toBe('lightboxOriginalBadge');
    loadAt(4000, 3000);
    expect(badge.textContent).toBe('lightboxOriginalBadge · 4000 × 3000');
  });

  describe('zoom and pan', () => {
    const photo = () => screen.getByTestId('media-lightbox-photo');
    const readout = () => screen.getByTestId('media-lightbox-zoom-readout');
    const zoomIn = () => fireEvent.click(screen.getByTestId('media-lightbox-zoom-in'));
    const wheel = (deltaY: number) => fireEvent.wheel(screen.getByTestId('media-lightbox-picture-area'), { deltaY });
    const drag = (dx: number, dy: number) => {
      fireEvent.pointerDown(photo(), { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(photo(), { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
      fireEvent.pointerUp(photo(), { pointerId: 1 });
    };

    beforeEach(() => {
      // jsdom has no PointerEvent, and without one the events carry no coordinates.
      vi.stubGlobal('PointerEvent', class extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 0;
        }
      });
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
    });

    it('steps by 0.5 with the buttons between 100% and 300%, and resets', () => {
      render(<LightboxHarness onClose={vi.fn()} />);
      expect(readout()).toHaveTextContent('100%');
      expect(screen.getByTestId('media-lightbox-zoom-out')).toBeDisabled();
      zoomIn();
      expect(readout()).toHaveTextContent('150%');
      expect(photo().style.transform).toContain('scale(1.5)');
      for (let i = 0; i < 5; i += 1) zoomIn();
      expect(readout()).toHaveTextContent('300%');
      expect(screen.getByTestId('media-lightbox-zoom-in')).toBeDisabled();
      fireEvent.click(screen.getByTestId('media-lightbox-zoom-out'));
      expect(readout()).toHaveTextContent('250%');
      fireEvent.click(readout());
      expect(readout()).toHaveTextContent('100%');
      expect(photo().style.transform).toBe('');
    });

    it('steps by 0.25 per wheel notch, adds up small trackpad moves, and keeps the page still', () => {
      render(<LightboxHarness onClose={vi.fn()} />);
      expect(wheel(-100)).toBe(false); // default prevented
      expect(readout()).toHaveTextContent('125%');
      wheel(-15);
      wheel(-15);
      expect(readout()).toHaveTextContent('125%');
      wheel(-15);
      expect(readout()).toHaveTextContent('150%');
      for (let i = 0; i < 5; i += 1) wheel(100);
      expect(readout()).toHaveTextContent('100%');
    });

    it('zooms when the wheel lands on the photo inside the picture viewport', () => {
      render(<LightboxHarness onClose={vi.fn()} />);
      expect(fireEvent.wheel(photo(), { deltaY: -100 })).toBe(false); // bubbles to viewport, default prevented
      expect(readout()).toHaveTextContent('125%');
    });

    it('toggles between 100% and 200% on double click', () => {
      render(<LightboxHarness onClose={vi.fn()} />);
      const image = screen.getByTestId('host-agent-media-lightbox-image');
      fireEvent.doubleClick(image);
      expect(readout()).toHaveTextContent('200%');
      fireEvent.doubleClick(image);
      expect(readout()).toHaveTextContent('100%');
    });

    it('drags the zoomed photo up to its own edge, and not at 100%', () => {
      render(<LightboxHarness onClose={vi.fn()} />);
      drag(30, 20);
      expect(photo().style.transform).toBe('');

      zoomIn();
      zoomIn();
      drag(30, -20);
      expect(photo().style.transform).toBe('translate(30px, -20px) scale(2)');
      drag(5000, -5000);
      expect(photo().style.transform).toBe('translate(200px, -100px) scale(2)');
      // Zooming out pulls the photo back with it.
      fireEvent.click(screen.getByTestId('media-lightbox-zoom-out'));
      expect(photo().style.transform).toBe('translate(100px, -50px) scale(1.5)');
      // No button held: the pointer just passes over.
      fireEvent.pointerMove(photo(), { pointerId: 1, clientX: 0, clientY: 0 });
      expect(photo().style.transform).toBe('translate(100px, -50px) scale(1.5)');
    });

    it('keeps the zoom when switching to the original, and starts over on the next photo', () => {
      render(<GalleryHarness />);
      fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));
      zoomIn();
      zoomIn();
      drag(30, 20);
      fireEvent.click(screen.getByRole('button', { name: 'View original photo-1.jpg' }));
      expect(readout()).toHaveTextContent('200%');
      fireEvent.click(screen.getByTestId('media-lightbox-next'));
      expect(readout()).toHaveTextContent('100%');
      expect(photo().style.transform).toBe('');
    });

    it('does not change photo when a finger moves the zoomed one', () => {
      render(<GalleryHarness />);
      fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));
      zoomIn();
      const viewport = screen.getByTestId('media-lightbox-picture-area');
      fireEvent.touchStart(viewport, { touches: [{ clientX: 280, clientY: 200 }] });
      fireEvent.touchEnd(viewport, { changedTouches: [{ clientX: 100, clientY: 200 }] });
      expect(screen.getByRole('dialog', { name: 'photo-1.jpg' })).toBeInTheDocument();
    });

    it('keeps zoom when clicking the already-active filmstrip thumbnail and releases drag on lost capture', () => {
      render(<GalleryHarness />);
      fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));
      zoomIn();
      zoomIn();
      expect(readout()).toHaveTextContent('200%');
      fireEvent.click(screen.getByRole('button', { name: 'photo-1.jpg' }));
      expect(readout()).toHaveTextContent('200%');

      fireEvent.pointerDown(photo(), { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
      expect(photo()).toHaveClass('cursor-grabbing');
      fireEvent.lostPointerCapture(photo(), { pointerId: 1 });
      expect(photo()).toHaveClass('cursor-grab');
    });

    it('zooms and stops Ctrl+wheel over the side arrow zones without affecting EXIF', () => {
      render(<GalleryHarness />);
      fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));

      const nextZone = screen.getByTestId('media-lightbox-next');
      const prevZone = screen.getByTestId('media-lightbox-prev');
      const wheelNext = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true });
      fireEvent(nextZone, wheelNext);
      expect(wheelNext.defaultPrevented).toBe(true);
      expect(readout()).toHaveTextContent('125%');

      // Disabled prev arrow strip still zooms and blocks browser page zoom.
      const wheelPrev = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true });
      fireEvent(prevZone, wheelPrev);
      expect(wheelPrev.defaultPrevented).toBe(true);
      expect(readout()).toHaveTextContent('150%');
    });

    it('ignores mismatched touch identifiers and clears state on touchCancel', () => {
      render(<GalleryHarness />);
      fireEvent.click(screen.getByRole('button', { name: 'Open photo 1' }));

      const viewport = screen.getByTestId('media-lightbox-picture-area');
      fireEvent.touchStart(viewport, { touches: [{ identifier: 1, clientX: 280, clientY: 200 }] });
      // A different finger ending must not use finger 1's stale start coordinate.
      fireEvent.touchEnd(viewport, { changedTouches: [{ identifier: 2, clientX: 80, clientY: 200 }] });
      expect(screen.getByRole('dialog', { name: 'photo-1.jpg' })).toBeInTheDocument();

      fireEvent.touchStart(viewport, { touches: [{ identifier: 3, clientX: 280, clientY: 200 }] });
      fireEvent.touchCancel(viewport);
      fireEvent.touchEnd(viewport, { changedTouches: [{ identifier: 3, clientX: 80, clientY: 200 }] });
      expect(screen.getByRole('dialog', { name: 'photo-1.jpg' })).toBeInTheDocument();
    });
  });
});
