import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import type { TurnDock } from '@/hooks/useTurnDock';

export interface DockTurn {
  id: string;
  query: string;
}

interface TurnDockRowProps {
  turns: readonly DockTurn[];
  dock: Pick<TurnDock, 'subscribe' | 'getDocked' | 'launch'>;
  onSelect: (id: string) => void;
}

/** The row's two pointers sit side by side, so they share one arrowhead, stroke and size. */
function DockGlyph({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="turn-dock-glyph" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** Where the questions that do not fit are. */
type Overflow = 'none' | 'after' | 'before';

/** Questions above the reading position, oldest first. Selecting one returns to it. */
export function TurnDockRow({ turns, dock, onSelect }: TurnDockRowProps) {
  const { t } = useTranslation();
  const docked = useSyncExternalStore(dock.subscribe, dock.getDocked);
  const navRef = useRef<HTMLElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState<Overflow>('none');
  const slots = turns.slice(0, docked);

  const measure = useCallback(() => {
    const nav = navRef.current;
    const row = rowRef.current;
    if (!nav || !row) return;
    const first = row.firstElementChild?.getBoundingClientRect();
    const last = row.lastElementChild?.getBoundingClientRect();
    // Compared with the space including the arrow, so showing the arrow cannot cause itself.
    const fits = !first || !last || last.right - first.left <= nav.getBoundingClientRect().width + 1;
    const moreAfter = !fits && row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    row.toggleAttribute('data-more-before', !fits && row.scrollLeft > 1);
    row.toggleAttribute('data-more-after', moreAfter);
    setOverflow(fits ? 'none' : moreAfter ? 'after' : 'before');
  }, []);

  // Keep the newest arrival in view, also once the arrow has taken its space.
  const overflowing = overflow !== 'none';
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (row) row.scrollLeft = row.scrollWidth;
    measure();
  }, [measure, overflowing, slots.length]);

  // Slots are in place now; the arrow may still be about to take its share of the row.
  useLayoutEffect(() => queueMicrotask(dock.launch), [dock, docked]);

  useEffect(() => {
    if (!navRef.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(navRef.current);
    return () => observer.disconnect();
  }, [measure]);

  const scrollOn = () => {
    const row = rowRef.current;
    if (!row) return;
    row.scrollLeft = overflow === 'after' ? row.scrollLeft + row.clientWidth * 0.8 : 0;
  };

  return (
    <nav ref={navRef} aria-label={t('recallTurnNavLabel')} className="turn-dock-nav">
      <div
        ref={rowRef}
        data-turn-row
        data-testid="turn-dock-row"
        className="turn-dock-row"
        onScroll={measure}
        onWheel={(event) => {
          // A plain mouse wheel has no sideways axis.
          if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
        }}
      >
        {slots.map((turn, index) => (
          <div key={turn.id} data-turn-slot={turn.id} className="turn-dock-slot">
            <button
              type="button"
              data-testid="turn-dock-chip"
              title={turn.query}
              aria-label={t('recallTurnNavJump', { query: turn.query })}
              className="turn-dock-surface turn-dock-shape turn-dock-chip"
              onClick={() => onSelect(turn.id)}
            >
              <span className="turn-dock-words">{turn.query}</span>
              <span className="turn-dock-number">{index + 1}</span>
            </button>
          </div>
        ))}
      </div>
      {overflowing && (
        <button
          type="button"
          data-testid="turn-dock-more"
          data-toward={overflow}
          aria-label={t(overflow === 'after' ? 'recallTurnNavMore' : 'recallTurnNavStart')}
          className="turn-dock-more"
          onClick={scrollOn}
        >
          <DockGlyph d="M9 6l6 6-6 6" />
        </button>
      )}
    </nav>
  );
}

/** One full turn, always finished once begun, the way the icon's arrow points. */
function spinOnce(icon: Element | null) {
  if (!icon?.animate || icon.getAnimations().length > 0) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
  icon.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(-360deg)' }], {
    duration: 900,
    easing: 'cubic-bezier(0.4, 0, 0, 1)', // --ease-glide
  });
}

/** Starts a new conversation. Hidden while an answer is written, keeping its place in the row. */
export function TurnDockReset({ hidden, onReset }: { hidden: boolean; onReset: () => void }) {
  const { t } = useTranslation();
  const content = (
    <>
      <span className="material-symbols-outlined" aria-hidden="true">restart_alt</span>
      {t('recallResetConversation')}
    </>
  );
  if (hidden) return <span className="turn-dock-reset invisible" aria-hidden="true">{content}</span>;
  return (
    <button
      type="button"
      data-testid="agent-reset-button"
      className="turn-dock-reset"
      onClick={onReset}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') spinOnce(event.currentTarget.firstElementChild);
      }}
    >
      {content}
    </button>
  );
}

/** Goes to the end of the conversation from anywhere. Keeps its place while there is nowhere to go. */
export function TurnDockEnd({ dock, onSelect }: {
  dock: Pick<TurnDock, 'subscribe' | 'getAtEnd'>;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const hidden = useSyncExternalStore(dock.subscribe, dock.getAtEnd);
  return (
    <button
      type="button"
      data-testid="turn-dock-end"
      disabled={hidden}
      aria-label={t('recallTurnNavEnd')}
      title={t('recallTurnNavEnd')}
      className="turn-dock-end"
      onClick={onSelect}
    >
      <DockGlyph d="M12 3v12M6 9l6 6 6-6M6 20h12" />
    </button>
  );
}
