import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { countEntryWords } from '@/lib/word-count';

interface SimpleEditorProps {
  content: string;
  onChange: (content: string) => void;
  placeholder?: string;
  minHeight?: string;
  showToolbar?: boolean;
  onFocus?: () => void;
  /** Called when the user taps/clicks back inside the textarea (used to tuck Zen action tray on touch). */
  onSurfaceTap?: () => void;
  etherDissolve?: boolean;
  /** Share a fixed-height frame with the action tray: the text yields the tray's band, and takes it back while the tray is collapsed. */
  reserveTrayClearance?: boolean;
  trayCollapsed?: boolean;
  exitHintVisible?: boolean;
  /** Grow with the text so the page scrolls instead of a small box. Phones keep a cap that fits above the keyboard. */
  autoGrow?: boolean;
  /** Holds the text still, keeping focus and caret, while it is being saved. */
  readOnly?: boolean;
}

/** Height that shows the whole text. The frame holds its size meanwhile, so the page never jumps. */
function fitToText(el: HTMLTextAreaElement) {
  const frame = el.parentElement;
  if (frame) frame.style.minHeight = `${frame.offsetHeight}px`;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
  if (frame) frame.style.minHeight = '';
}

/**
 * Scrolled this close to the end, the last line is showing: a caret there leaves the
 * textarea's bottom padding (pb-8, 32px) plus a few pixels of line spacing unscrolled.
 */
const END_OF_TEXT_TOLERANCE_PX = 40;

/**
 * SimpleEditor - 简化版编辑器
 * Plain textarea with character count and basic formatting
 * Will be replaced with TipTap in future
 */
function SimpleEditorComponent({
  content,
  onChange,
  placeholder,
  minHeight = '300px',
  onFocus,
  onSurfaceTap,
  etherDissolve = false,
  reserveTrayClearance = false,
  trayCollapsed = false,
  exitHintVisible = false,
  autoGrow = false,
  readOnly = false,
}: SimpleEditorProps) {
  const { t } = useTranslation();
  const resolvedPlaceholder = placeholder ?? t('editorRecordPlaceholder');
  const charCount = countEntryWords(content);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // When the returning buttons take their space back, keep the last written lines in view.
  useEffect(() => {
    const el = textareaRef.current;
    if (!reserveTrayClearance || !el || typeof ResizeObserver === 'undefined') return;
    let lastHeight = el.clientHeight;
    const observer = new ResizeObserver(() => {
      const lost = lastHeight - el.clientHeight;
      const hiddenBelow = el.scrollHeight - el.scrollTop - lastHeight;
      if (lost > 0 && hiddenBelow <= END_OF_TEXT_TOLERANCE_PX) {
        el.scrollTop += lost + Math.min(hiddenBelow, 0);
      }
      lastHeight = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [reserveTrayClearance]);

  useLayoutEffect(() => {
    if (autoGrow && textareaRef.current) fitToText(textareaRef.current);
  }, [autoGrow, content]);

  // A different width wraps the text into a different number of lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!autoGrow || !el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === lastWidth) return;
      lastWidth = el.clientWidth;
      fitToText(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [autoGrow]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onChange(e.target.value);
  }, [onChange]);

  return (
    <div
      className={reserveTrayClearance
        ? `write-editor-frame transition-opacity duration-300 ${trayCollapsed ? 'write-editor-frame--zen' : ''} ${readOnly ? 'opacity-70' : ''}`
        : undefined}
    >
      <label htmlFor="editor-textarea" className="sr-only">Journal content</label>
      <textarea
        ref={textareaRef}
        id="editor-textarea"
        value={content}
        readOnly={readOnly}
        onChange={handleChange}
        onFocus={onFocus}
        onPointerDown={onSurfaceTap}
        placeholder={resolvedPlaceholder}
        className={`editor-textarea block w-full border-none resize-none outline-none text-[1.125rem] max-sm:text-[1.0rem] leading-[1.85] text-[var(--color-primary)] placeholder:text-[var(--color-secondary)] placeholder:italic bg-transparent ${
          reserveTrayClearance ? 'pb-8' : 'pb-4'
        } ${autoGrow ? 'max-sm:max-h-[50dvh]' : ''}`}
        style={{
          fontFamily: 'var(--font-narrative)',
          minHeight: reserveTrayClearance ? 0 : minHeight,
        }}
      />

      {/* Below the text, never over it: a scrolled textarea parks its caret line on the bottom edge. */}
      <div
        className={`pointer-events-none text-right ${
          reserveTrayClearance
            ? `write-editor-footer editor-card-label ${etherDissolve ? 'opacity-75' : 'opacity-100'}`
            : 'h-6 pt-1 text-xs max-sm:text-[0.7rem] text-[var(--color-secondary)]'
        }`}
      >
        <div
          aria-live="polite"
          className={`transition-opacity duration-500 ${charCount > 0 ? 'opacity-100' : 'opacity-0'}`}
        >
          {t('charCount', { count: charCount })}
        </div>
        {reserveTrayClearance && (
          <p
            className={`zen-exit-hint ${exitHintVisible ? 'zen-exit-hint--visible' : ''}`}
            aria-hidden={!exitHintVisible}
            data-testid="zen-exit-hint"
          >
            {t('zenExitHint')}
          </p>
        )}
      </div>
    </div>
  );
}

export const SimpleEditor = memo(SimpleEditorComponent);
