import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyboardShift, useKeyboardClearance } from './useKeyboardClearance';

describe('keyboardShift', () => {
  const visible = { top: 64, bottom: 437 };

  it('lifts the whole card above the keyboard', () => {
    expect(keyboardShift({ top: 193, bottom: 511 }, { top: 230, bottom: 400 }, visible)).toBe(86);
  });

  it('leaves a card alone that is already clear', () => {
    expect(keyboardShift({ top: 80, bottom: 398 }, { top: 120, bottom: 300 }, visible)).toBe(0);
  });

  it('never pushes the card under the bar above, even when it only just fits', () => {
    expect(keyboardShift({ top: 149, bottom: 444 }, { top: 190, bottom: 350 }, { top: 64, bottom: 360 })).toBe(85);
  });

  it('settles for the field when the card is taller than the room', () => {
    expect(keyboardShift({ top: 100, bottom: 700 }, { top: 500, bottom: 540 }, visible)).toBe(115);
  });
});

describe('useKeyboardClearance', () => {
  const viewport = Object.assign(new EventTarget(), { height: 762, offsetTop: 0, scale: 1 });
  const scrollBy = vi.fn();
  const inset = () => document.documentElement.style.getPropertyValue('--keyboard-inset');

  function Page() {
    useKeyboardClearance();
    return (
      <main id="main-content">
        <div data-keyboard-frame data-testid="card"><textarea aria-label="entry" /></div>
      </main>
    );
  }

  const resize = (height: number, scale = 1) => act(() => {
    Object.assign(viewport, { height, scale });
    viewport.dispatchEvent(new Event('resize'));
  });

  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(viewport, { height: 762, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 762);
    render(<Page />);
    screen.getByRole('main').scrollBy = scrollBy as never;
    const box = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
    screen.getByTestId('card').getBoundingClientRect = box(193, 511);
    screen.getByLabelText('entry').getBoundingClientRect = box(230, 400);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    scrollBy.mockReset();
  });

  it('makes room and lifts the card when the keyboard opens', () => {
    screen.getByLabelText('entry').focus();
    resize(437);
    expect(inset()).toBe('325px');
    expect(scrollBy).toHaveBeenCalledWith({ top: 86, behavior: 'smooth' });
  });

  it('takes the room away again only after the card has glided home', () => {
    screen.getByLabelText('entry').focus();
    resize(437);
    screen.getByRole('main').scrollTop = 86;
    resize(762);
    expect(inset()).toBe('325px');
    expect(scrollBy).toHaveBeenLastCalledWith({ top: -86, behavior: 'smooth' });
    act(() => vi.advanceTimersByTime(700));
    expect(inset()).toBe('0px');
  });

  it('ignores browser bars and pinch zoom', () => {
    screen.getByLabelText('entry').focus();
    resize(700);
    resize(381, 2);
    expect(inset()).toBe('');
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
