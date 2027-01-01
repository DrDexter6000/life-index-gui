import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Motion Prompt element 256 · MIT License (c) 2026 Shohei Ohtaki · showheyohtaki.github.io/motion-prompt/
 *
 * Pure-compositor FLIP reflow hook for filterable grids and lists (OrbitStudio
 * category grid, Recall filterable result list). Measures `[data-flip-id]`
 * children before and after a filter/order change and animates ONLY `transform`
 * via WAAPI with `--ease-glide` (zero layout animation, zero spring).
 *
 * Rapid consecutive switches cancel any in-flight WAAPI animation on each node
 * after sampling its live visual offset, then animate seamlessly from that visual
 * coordinate to the new un-transformed resting layout. Container unmounts or
 * identity changes clear stale coordinates so returning views never fly in from
 * outdated viewport positions. Respects `prefers-reduced-motion: reduce`.
 */
const FLIP_DURATION_MS = 340;
const FLIP_EASING = 'cubic-bezier(0.4, 0, 0, 1)';

function cancelAnimations(map: Map<string, Animation>): void {
  for (const animation of map.values()) {
    try {
      animation.cancel();
    } catch {
      // Ignore already-detached animations.
    }
  }
  map.clear();
}

export function useFlipGroup(
  containerRef: RefObject<HTMLElement | null>,
  triggerKey: string | number,
): void {
  const prevContainerRef = useRef<HTMLElement | null>(null);
  const previousRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const activeAnimationsRef = useRef<Map<string, Animation>>(new Map());

  useEffect(() => {
    const active = activeAnimationsRef.current;
    const prevRects = previousRectsRef.current;
    return () => {
      cancelAnimations(active);
      prevRects.clear();
      prevContainerRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const activeAnimations = activeAnimationsRef.current;

    // Clear stale rects whenever the container unmounts or swaps DOM identity.
    if (!container || prevContainerRef.current !== container) {
      cancelAnimations(activeAnimations);
      previousRectsRef.current = new Map();
      prevContainerRef.current = container;
      if (!container) return;
    }

    const nodes = [...container.querySelectorAll<HTMLElement>('[data-flip-id]')];
    const currentIds = new Set<string>();
    const visualOffsets = new Map<string, { dx: number; dy: number }>();
    const nextRects = new Map<string, DOMRect>();

    // Pass 1: sample live visual rect while any in-flight animation is still active,
    // cancel that animation, then sample the clean un-transformed resting layout rect.
    for (const node of nodes) {
      const id = node.getAttribute('data-flip-id');
      if (!id) continue;
      currentIds.add(id);

      const running = activeAnimations.get(id);
      if (running) {
        const transformedRect = node.getBoundingClientRect();
        try {
          running.cancel();
        } catch {
          // Ignore already-finished/detached animations.
        }
        activeAnimations.delete(id);
        const restingRect = node.getBoundingClientRect();
        visualOffsets.set(id, {
          dx: transformedRect.left - restingRect.left,
          dy: transformedRect.top - restingRect.top,
        });
        nextRects.set(id, restingRect);
      } else {
        nextRects.set(id, node.getBoundingClientRect());
      }
    }

    // Cancel any animations belonging to removed nodes.
    for (const [id, animation] of activeAnimations) {
      if (!currentIds.has(id)) {
        try {
          animation.cancel();
        } catch {
          // Ignore already-detached animations.
        }
        activeAnimations.delete(id);
      }
    }

    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const prevRects = previousRectsRef.current;

    if (!reduce && prevRects.size > 0) {
      for (const node of nodes) {
        const id = node.getAttribute('data-flip-id');
        if (!id) continue;
        const prev = prevRects.get(id);
        const next = nextRects.get(id);
        if (!prev || !next) continue;

        const residual = visualOffsets.get(id);
        const visualPrevLeft = prev.left + (residual?.dx ?? 0);
        const visualPrevTop = prev.top + (residual?.dy ?? 0);
        const dx = visualPrevLeft - next.left;
        const dy = visualPrevTop - next.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;

        const animation = node.animate?.(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: FLIP_DURATION_MS, easing: FLIP_EASING },
        );
        if (animation) {
          activeAnimations.set(id, animation);
          const clearIfCurrent = () => {
            if (activeAnimations.get(id) === animation) {
              activeAnimations.delete(id);
            }
          };
          animation.onfinish = clearIfCurrent;
          animation.oncancel = clearIfCurrent;
        }
      }
    }

    previousRectsRef.current = nextRects;
  }, [containerRef, triggerKey]);
}
