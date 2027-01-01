import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { StarLoomBackground } from './StarLoomBackground';
import { StarDustLayer } from './StarDustLayer';

type MotionListener = (event: MediaQueryListEvent) => void;

describe('StarLoomBackground', () => {
  const originalMatchMedia = window.matchMedia;
  let reducedMotion = false;
  let motionListeners: MotionListener[] = [];

  beforeEach(() => {
    reducedMotion = false;
    motionListeners = [];
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: reducedMotion,
      media: query,
      addEventListener: (_type: string, listener: MotionListener) => {
        motionListeners.push(listener);
      },
      removeEventListener: (_type: string, listener: MotionListener) => {
        motionListeners = motionListeners.filter((item) => item !== listener);
      },
    }));
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia as typeof window.matchMedia;
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    vi.restoreAllMocks();
  });

  it('renders the three WebP layers (with dual staggered ripples) inside the stage with no video or canvas', () => {
    const { container } = render(<StarLoomBackground />);

    const stage = container.querySelector('.starloom-stage');
    expect(stage).not.toBeNull();

    const images = stage?.querySelectorAll('img') ?? [];
    expect(images).toHaveLength(4);
    expect(images[0]).toHaveAttribute('src', '/bg/starloom-backdrop.webp');
    expect(images[1]).toHaveAttribute('src', '/bg/starloom-core.webp');
    expect(images[2]).toHaveAttribute('src', '/bg/starloom-ripple.webp');
    expect(images[3]).toHaveAttribute('src', '/bg/starloom-ripple.webp');
    for (const image of images) {
      expect(image).toHaveAttribute('alt', '');
      expect(image).toHaveAttribute('decoding', 'async');
    }

    expect(container.querySelectorAll('.starloom-dust-dot')).toHaveLength(0);
    expect(container.querySelectorAll('video')).toHaveLength(0);
    expect(container.querySelectorAll('canvas')).toHaveLength(0);
  });

  it('renders StarDustLayer as a dedicated z-index: 2 layer with ~62% bottom-center hearth plume + ambient sky sparks and pauses on hidden/reduced-motion', () => {
    const { container } = render(<StarDustLayer />);
    const root = container.firstElementChild as HTMLElement;

    expect(root).toHaveAttribute('data-testid', 'starloom-dust-layer');
    expect(root).toHaveAttribute('data-motion', 'on');
    expect(root).toHaveAttribute('data-reading-calm', 'false');
    expect(root).toHaveAttribute('aria-hidden', 'true');
    expect(root.style.zIndex).toBe('2');

    const dustDots = container.querySelectorAll<HTMLElement>('.starloom-dust-dot');
    expect(dustDots.length).toBeGreaterThanOrEqual(46);
    expect(dustDots.length).toBeLessThanOrEqual(58);

    const plumeDots = container.querySelectorAll<HTMLElement>('[data-dust-kind="plume"]');
    expect(plumeDots.length).toBe(Math.round(dustDots.length * 0.62));
    for (const dot of plumeDots) {
      const leftPct = parseFloat(dot.style.left);
      expect(leftPct).toBeGreaterThanOrEqual(32);
      expect(leftPct).toBeLessThanOrEqual(68);
    }
    expect(plumeDots[0].style.getPropertyValue('--dust-y4')).toMatch(/^-\d+(\.\d+)?vh$/);

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(root).toHaveAttribute('data-motion', 'off');
  });

  it('keeps the fixed root non-interactive, beneath app content and marked decorative', () => {
    const { container } = render(<StarLoomBackground />);

    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute('data-testid', 'starloom-bg');
    expect(root).toHaveAttribute('aria-hidden', 'true');
    expect(root).toHaveClass('li-fixed-viewport-stage');
    expect(root).not.toHaveClass('inset-0');
    expect(root).toHaveClass('pointer-events-none');
    expect(root.style.zIndex).toBe('0');
    expect(root.style.background).toBe('var(--color-void)');
  });

  it('runs motion by default (data-motion="on")', () => {
    const { container } = render(<StarLoomBackground />);
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'on');
  });

  it('keeps ripple motion continuous across Zen enter/exit while toggling data-zen for core pause', () => {
    const { container, rerender } = render(<StarLoomBackground />);
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'on');
    expect(container.firstElementChild).toHaveAttribute('data-zen', 'false');

    rerender(<StarLoomBackground dimmed={true} />);
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'on');
    expect(container.firstElementChild).toHaveAttribute('data-zen', 'true');

    rerender(<StarLoomBackground dimmed={false} />);
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'on');
    expect(container.firstElementChild).toHaveAttribute('data-zen', 'false');
  });

  it('freezes motion while the document is hidden and resumes after visibility returns', () => {
    const { container } = render(<StarLoomBackground />);
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'on');

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'off');

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'on');
  });

  it('freezes motion while prefers-reduced-motion: reduce is active and follows preference changes', () => {
    reducedMotion = true;
    const { container } = render(<StarLoomBackground />);
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'off');

    reducedMotion = false;
    act(() => {
      motionListeners.forEach((listener) => {
        listener({ matches: false } as MediaQueryListEvent);
      });
    });
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'on');

    reducedMotion = true;
    act(() => {
      motionListeners.forEach((listener) => {
        listener({ matches: true } as MediaQueryListEvent);
      });
    });
    expect(container.firstElementChild).toHaveAttribute('data-motion', 'off');
  });

  it('keeps the Zen dim layer in sync with the dimmed prop only', () => {
    const { container, rerender } = render(<StarLoomBackground dimmed={false} />);

    const dimLayers = container.querySelectorAll<HTMLElement>('.transition-opacity');
    expect(dimLayers).toHaveLength(1);
    expect(dimLayers[0].style.background).toBe('var(--color-zen-dim)');
    expect(dimLayers[0].style.opacity).toBe('0');

    const stage = container.querySelector<HTMLElement>('.starloom-stage')!;
    expect(stage.compareDocumentPosition(dimLayers[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    rerender(<StarLoomBackground dimmed={true} />);
    expect(dimLayers[0].style.opacity).toBe('1');
  });
});
