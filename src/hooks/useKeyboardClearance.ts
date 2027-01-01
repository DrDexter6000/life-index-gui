import { useEffect } from 'react';
import { getAppScrollContainer } from '@/lib/scroll-container';

/** Browser bars take less than this; a soft keyboard always takes more. */
const KEYBOARD_MIN = 120;
const GAP = 12;
/** Longest a smooth scroll home may take before the spare room below is taken away. */
const SETTLE_MS = 600;

interface Span {
  top: number;
  bottom: number;
}

/**
 * How far to scroll so that `field` clears the keyboard: the whole frame around it when
 * that fits between the bar above and the keyboard below, otherwise the field alone.
 */
export function keyboardShift(frame: Span, field: Span, visible: Span): number {
  const room = visible.bottom - visible.top;
  const target = frame.bottom - frame.top <= room ? frame : field;
  const shift = Math.min(target.bottom + GAP - visible.bottom, target.top - visible.top);
  return Math.max(0, shift);
}

function focusedField(): HTMLElement | null {
  const el = document.activeElement;
  return el instanceof HTMLElement && el.matches('input, textarea, select, [contenteditable="true"]') ? el : null;
}

/**
 * The page itself is locked to the screen so the sky never jumps with the address bar,
 * which also stops the browser from pushing a field above the soft keyboard. This does
 * it instead: room to scroll while the keyboard is up, and the field moved into view.
 */
export function useKeyboardClearance(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let open = false;
    let timer = 0;

    const setRoom = (px: number) =>
      document.documentElement.style.setProperty('--keyboard-inset', `${px}px`);

    const scroll = (container: HTMLElement, by: number) => {
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      container.scrollBy({ top: by, behavior: calm ? 'auto' : 'smooth' });
    };

    const reveal = () => {
      const container = getAppScrollContainer();
      const field = focusedField();
      if (!container || !field || !container.contains(field)) return;
      const frame = field.closest('[data-keyboard-frame]') ?? field;
      const shift = keyboardShift(frame.getBoundingClientRect(), field.getBoundingClientRect(), {
        top: viewport.offsetTop + parseFloat(getComputedStyle(container).paddingTop || '0'),
        bottom: viewport.offsetTop + viewport.height,
      });
      if (shift > 0) scroll(container, shift);
    };

    const update = () => {
      // Pinch zoom also shrinks the visible part; that is not a keyboard.
      const covered = viewport.scale > 1.01 ? 0 : Math.round(window.innerHeight - viewport.height);
      window.clearTimeout(timer);
      if (covered >= KEYBOARD_MIN) {
        open = true;
        setRoom(covered);
        reveal();
        return;
      }
      if (!open) return;
      open = false;
      const container = getAppScrollContainer();
      const room = parseFloat(document.documentElement.style.getPropertyValue('--keyboard-inset')) || 0;
      const past = container
        ? container.scrollTop - Math.max(0, container.scrollHeight - room - container.clientHeight)
        : 0;
      if (container && past > 0) scroll(container, -past);
      timer = window.setTimeout(() => setRoom(0), past > 0 ? SETTLE_MS : 0);
    };

    const handleFocus = () => {
      if (open) reveal();
    };

    viewport.addEventListener('resize', update);
    document.addEventListener('focusin', handleFocus);
    return () => {
      window.clearTimeout(timer);
      viewport.removeEventListener('resize', update);
      document.removeEventListener('focusin', handleFocus);
      document.documentElement.style.removeProperty('--keyboard-inset');
    };
  }, []);
}
