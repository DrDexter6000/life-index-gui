import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DateField } from './DateField';

describe('DateField', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (value = '2026-11-05') => {
    const onCommit = vi.fn();
    const view = render(<DateField value={value} onCommit={onCommit} />);
    const input = view.container.querySelector('input') as HTMLInputElement;
    const type = (next: string) => fireEvent.change(input, { target: { value: next } });
    return { onCommit, input, type, rerender: (next: string) => view.rerender(<DateField value={next} onCommit={onCommit} />) };
  };

  it('applies the finished date once, not the days passed through while typing', () => {
    const { onCommit, type, input } = setup();
    type('2026-11-02');
    act(() => { vi.advanceTimersByTime(300); });
    type('2026-11-25');
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveValue('2026-11-25');
    act(() => { vi.advanceTimersByTime(700); });
    expect(onCommit.mock.calls).toEqual([['2026-11-25']]);
  });

  it('never applies a year that is still being typed', () => {
    const { onCommit, type, input } = setup();
    type('0020-11-05');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveValue('2026-11-05');
  });

  it('applies at once on Enter, on leaving the field and when cleared', () => {
    const { onCommit, type, input } = setup();
    type('2026-11-06');
    fireEvent.keyDown(input, { key: 'Enter' });
    type('2026-11-07');
    fireEvent.blur(input);
    type('');
    act(() => { vi.runAllTimers(); });
    expect(onCommit.mock.calls).toEqual([['2026-11-06'], ['2026-11-07'], ['']]);
  });

  it('keeps what is being typed when its own earlier date comes back, and follows outside changes', () => {
    const { type, input, rerender } = setup();
    type('2026-11-06');
    act(() => { vi.advanceTimersByTime(700); });
    type('2026-11-08');
    rerender('2026-11-06');
    expect(input).toHaveValue('2026-11-08');
    rerender('');
    expect(input).toHaveValue('');
  });

  describe('calendar button', () => {
    const pickerButton = () => screen.getByTestId('date-field-picker-button');

    it('is a named button that never submits a form and leaves room beside the date', () => {
      const { input } = setup();
      expect(screen.getByRole('button', { name: '打开日历选择日期' })).toBe(pickerButton());
      expect(pickerButton()).toHaveAttribute('type', 'button');
      expect(pickerButton()).toHaveAttribute('title', '打开日历选择日期');
      expect(input).toHaveClass('search-date-input', 'li-ether-input', 'pr-10!');
    });

    it('opens the browser picker and focuses the field without applying anything', () => {
      const { input, onCommit } = setup();
      const showPicker = vi.fn();
      input.showPicker = showPicker;
      fireEvent.click(pickerButton());
      expect(showPicker).toHaveBeenCalledTimes(1);
      expect(input).toHaveFocus();
      expect(onCommit).not.toHaveBeenCalled();
    });

    it.each([
      ['has no picker', undefined],
      ['refuses to open it', () => { throw new DOMException('blocked', 'NotAllowedError'); }],
    ])('leaves the field ready for typing when the browser %s', (_case, showPicker) => {
      const { input } = setup();
      Object.defineProperty(input, 'showPicker', { value: showPicker, configurable: true });
      // React reports a handler's exception to the window instead of throwing from click().
      const onError = vi.fn((event: ErrorEvent) => event.preventDefault());
      window.addEventListener('error', onError);
      fireEvent.click(pickerButton());
      window.removeEventListener('error', onError);
      expect(onError).not.toHaveBeenCalled();
      expect(input).toHaveFocus();
    });
  });
});
