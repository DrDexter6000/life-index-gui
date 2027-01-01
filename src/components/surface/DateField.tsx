import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';

/** A year still being typed reads as "0002"; only four real digits count. */
const COMPLETE_DATE = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const TYPING_PAUSE_MS = 700;

interface DateFieldProps {
  /** ISO date in effect, or an empty string for none. */
  value: string;
  onCommit: (value: string) => void;
  id?: string;
  className?: string;
  /** Commit immediately once a valid YYYY-MM-DD is completed (used by Metadata form). */
  commitOnComplete?: boolean;
  /** Hover accent color for the calendar button. */
  accent?: 'gold' | 'cyan';
}

/**
 * Date input that applies a date once it is finished. Typing "25" passes
 * through "2", so applying every keystroke would jump to the wrong day and
 * reset the field under the person's fingers. A calendar button beside the
 * typed date opens the browser's picker.
 */
export function DateField({
  value,
  onCommit,
  id,
  className = 'search-date-input li-ether-input',
  commitOnComplete = false,
  accent = 'gold',
}: DateFieldProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  const appliedRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    onCommitRef.current = onCommit;
  });

  useEffect(() => {
    if (value === appliedRef.current) return;
    // Changed from outside, such as "clear filters" or the Back button.
    appliedRef.current = value;
    clearTimeout(timerRef.current);
    setDraft(value);
  }, [value]);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const commit = (next: string) => {
    clearTimeout(timerRef.current);
    if (next === appliedRef.current) return;
    appliedRef.current = next;
    onCommitRef.current(next);
  };

  const openPicker = () => {
    inputRef.current?.focus();
    try {
      inputRef.current?.showPicker?.();
    } catch {
      // The browser declined. The field has focus and can still be typed into.
    }
  };

  return (
    <div className="relative flex items-center">
      <input
        ref={inputRef}
        id={id}
        // The padding is forced because `.search-date-input` outranks utilities.
        // The built-in indicator is hidden so only one calendar icon shows.
        className={`${className} w-full pr-10! [&::-webkit-calendar-picker-indicator]:hidden`}
        type="date"
        max="9999-12-31"
        value={draft}
        onChange={(event) => {
          const next = event.target.value;
          clearTimeout(timerRef.current);
          setDraft(next);
          if (COMPLETE_DATE.test(next)) {
            if (commitOnComplete) {
              commit(next);
            } else {
              timerRef.current = setTimeout(() => commit(next), TYPING_PAUSE_MS);
            }
          } else if (!next && !event.target.validity?.badInput) {
            commit('');
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && COMPLETE_DATE.test(draft)) commit(draft);
        }}
        onBlur={(event) => {
          if (COMPLETE_DATE.test(draft)) {
            commit(draft);
          } else if (draft || event.target.validity?.badInput) {
            // Left half-typed: show the date that is really in effect.
            event.target.value = appliedRef.current;
            setDraft(appliedRef.current);
          }
        }}
      />
      <button
        type="button"
        data-testid="date-field-picker-button"
        aria-label={t('searchDateOpenPicker')}
        title={t('searchDateOpenPicker')}
        onClick={openPicker}
        className={`absolute right-1.5 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--color-muted)] transition-colors duration-300 ${
          accent === 'cyan'
            ? 'hover:text-[var(--color-cyan)] focus-visible:text-[var(--color-cyan)]'
            : 'hover:text-[var(--color-gold)] focus-visible:text-[var(--color-gold)]'
        }`}
      >
        <span className="material-symbols-outlined text-base" aria-hidden="true">calendar_today</span>
      </button>
    </div>
  );
}
