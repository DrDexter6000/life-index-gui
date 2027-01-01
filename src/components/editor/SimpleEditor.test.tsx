import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SimpleEditor } from './SimpleEditor';

describe('SimpleEditor', () => {
  it('should have a label associated with the textarea', () => {
    render(<SimpleEditor content="" onChange={vi.fn()} />);
    const textarea = screen.getByLabelText('Journal content');
    expect(textarea).toBeInTheDocument();
    expect(textarea.tagName).toBe('TEXTAREA');
  });

  it('should use CSS variable tokens instead of hardcoded hex', () => {
    const { container } = render(<SimpleEditor content="" onChange={vi.fn()} />);
    const html = container.innerHTML;
    expect(html).toContain('var(--color-primary)');
    expect(html).toContain('var(--color-secondary)');
    expect(html).not.toContain('#e8eaf0');
    expect(html).not.toContain('#5a5f6c');
    expect(html).not.toContain('#7a7f8c');
  });

  it('should preserve content value passed as prop', () => {
    const content = 'My draft that survived a failed write';
    render(<SimpleEditor content={content} onChange={vi.fn()} />);
    const textarea = screen.getByLabelText('Journal content');
    expect(textarea).toHaveValue(content);
  });

  it('should call onChange when user types', () => {
    const onChange = vi.fn();
    render(<SimpleEditor content="" onChange={onChange} />);
    const textarea = screen.getByLabelText('Journal content');
    fireEvent.change(textarea, { target: { value: 'new content' } });
    expect(onChange).toHaveBeenCalledWith('new content');
  });

  it('should update displayed value when content prop changes externally', () => {
    const { rerender } = render(
      <SimpleEditor content="initial" onChange={vi.fn()} />,
    );
    const textarea = screen.getByLabelText('Journal content');
    expect(textarea).toHaveValue('initial');

    // Simulate external state change (e.g., draft preserved after error)
    rerender(<SimpleEditor content="preserved content" onChange={vi.fn()} />);
    expect(textarea).toHaveValue('preserved content');
  });

  it.each([false, true])('keeps the count in a band below the text (tray reserved: %s)', (reserve) => {
    render(<SimpleEditor content="一二三四五" onChange={vi.fn()} reserveTrayClearance={reserve} />);
    const footer = screen.getByText('5 字').parentElement!;
    expect(footer.previousElementSibling).toBe(screen.getByLabelText('Journal content'));
    expect(footer.className).not.toContain('absolute');
  });

  it('gives the tray band back to the text only while the tray is collapsed', () => {
    const props = { content: '一', onChange: vi.fn(), reserveTrayClearance: true };
    const { container, rerender } = render(<SimpleEditor {...props} trayCollapsed />);
    expect(container.firstElementChild).toHaveClass('write-editor-frame', 'write-editor-frame--zen');
    rerender(<SimpleEditor {...props} trayCollapsed={false} />);
    expect(container.firstElementChild).toHaveClass('write-editor-frame');
    expect(container.firstElementChild).not.toHaveClass('write-editor-frame--zen');
  });

  it.each([
    ['keeps the last lines in view when the text area shrinks', 565, 624],
    ['leaves the scroll alone when reading further up', 400, 400],
  ])('%s', (_name, scrollTop, expected) => {
    let resize = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    let height = 283;
    const spy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
    render(<SimpleEditor content="一" onChange={vi.fn()} reserveTrayClearance trayCollapsed />);
    const textarea = screen.getByLabelText('Journal content');
    Object.defineProperty(textarea, 'scrollHeight', { value: 883 });
    textarea.scrollTop = scrollTop;
    height = 224;
    resize();
    // 565 leaves 35px below, as a real caret on the last line does.
    expect(textarea.scrollTop).toBe(expected);
    spy.mockRestore();
    vi.unstubAllGlobals();
  });

  it('grows to the whole text on mount and on every change, without the frame collapsing meanwhile', () => {
    const lines = () => (screen.getByLabelText('Journal content') as HTMLTextAreaElement).value.split('\n').length;
    const frameHeights: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      frameHeights.push(this.parentElement!.style.minHeight);
      return lines() * 100;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(640);
    const { rerender } = render(<SimpleEditor content={'一\n二'} onChange={vi.fn()} minHeight="20rem" autoGrow />);
    const textarea = screen.getByLabelText('Journal content');
    expect(textarea.style.height).toBe('200px');
    expect(textarea.style.minHeight).toBe('20rem');
    rerender(<SimpleEditor content={'一\n二\n三'} onChange={vi.fn()} minHeight="20rem" autoGrow />);
    expect(textarea.style.height).toBe('300px');
    rerender(<SimpleEditor content="一" onChange={vi.fn()} minHeight="20rem" autoGrow />);
    expect(textarea.style.height).toBe('100px');
    expect(new Set(frameHeights)).toEqual(new Set(['640px']));
    expect(textarea.parentElement!.style.minHeight).toBe('');
    spy.mockRestore();
    vi.restoreAllMocks();
  });

  it('keeps its fixed height unless asked to grow, and can be held still', () => {
    render(<SimpleEditor content="一" onChange={vi.fn()} reserveTrayClearance readOnly />);
    const textarea = screen.getByLabelText('Journal content');
    expect(textarea.style.height).toBe('');
    expect(textarea).toHaveAttribute('readonly');
  });

  it('shows the exit hint right under the word count, and not in the plain editor', () => {
    const { rerender } = render(<SimpleEditor content="一" onChange={vi.fn()} reserveTrayClearance exitHintVisible />);
    expect(screen.getByText('1 字').nextElementSibling).toBe(screen.getByTestId('zen-exit-hint'));
    rerender(<SimpleEditor content="一" onChange={vi.fn()} />);
    expect(screen.queryByTestId('zen-exit-hint')).not.toBeInTheDocument();
  });

  it('updates character count when content prop changes externally, including reset to empty', () => {
    const { rerender } = render(
      <SimpleEditor content="一二三四五" onChange={vi.fn()} />,
    );
    expect(screen.getByText('5 字')).toBeInTheDocument();

    rerender(<SimpleEditor content="一二三四五六七八九十" onChange={vi.fn()} />);
    expect(screen.getByText('10 字')).toBeInTheDocument();

    rerender(<SimpleEditor content="" onChange={vi.fn()} />);
    expect(screen.getByText('0 字')).toBeInTheDocument();
  });
});
