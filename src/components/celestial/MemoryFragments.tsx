import { useEffect, useRef, useCallback, useState } from 'react';
import { journalAPI } from '@/lib/api-client';

interface RealMemoryQuote {
  text: string;
  date: string;
}

function formatMemoryMonth(rawDate: string | undefined): string {
  const match = (rawDate ?? '').trim().match(/^(\d{4})-(\d{2})/);
  return match ? `${match[1]}.${match[2]}` : '';
}

function cleanQuoteText(raw: string): string {
  const singleLine = raw
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`~|>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (singleLine.length <= 42) return singleLine;
  return `${singleLine.slice(0, 40).trim()}…`;
}

/**
 * MemoryFragments — Floating real historical journal quotes on hero screen.
 * Only renders genuine excerpts from the user's own archive (never fabricated
 * sample quotes). Automatically paused on narrow mobile viewports (<640px)
 * and prefers-reduced-motion.
 */
export function MemoryFragments({ enabled = true }: { enabled?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activeAnimationsRef = useRef<Animation[]>([]);
  const [realQuotes, setRealQuotes] = useState<RealMemoryQuote[]>([]);

  useEffect(() => {
    if (!enabled || typeof journalAPI?.getAll !== 'function') return;
    let cancelled = false;
    void Promise.resolve(journalAPI.getAll(16))
      .then((entries) => {
        if (cancelled || !Array.isArray(entries)) return;
        const quotes: RealMemoryQuote[] = [];
        for (const entry of entries) {
          const rawText = (entry.abstract || entry.title || '').trim();
          const text = cleanQuoteText(rawText);
          const date = formatMemoryMonth(entry.date);
          if (text.length >= 4 && date) {
            quotes.push({ text, date });
          }
        }
        setRealQuotes(quotes);
      })
      .catch(() => {
        if (!cancelled) setRealQuotes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // 使用 ref 存储 spawnFragment，避免 useCallback 循环依赖
  const spawnFragmentRef = useRef<() => void>(() => {});

  const scheduleNext = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => spawnFragmentRef.current(), 6000 + Math.random() * 3000);
  }, []);

  const spawnFragment = useCallback(() => {
    if (!containerRef.current || !enabled || realQuotes.length === 0) return;

    if (
      (typeof window !== 'undefined' && window.innerWidth < 640)
      || (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    ) {
      return;
    }

    // Limit to 4 concurrent fragments
    const existing = containerRef.current.querySelectorAll('.memory-fragment');
    if (existing.length >= 4) {
      scheduleNext();
      return;
    }

    const fragment = realQuotes[Math.floor(Math.random() * realQuotes.length)];

    // Random position: flank zones left or right, avoiding center smiley core & top/bottom copy
    const onLeftFlank = Math.random() < 0.5;
    const x = onLeftFlank
      ? 6 + Math.random() * 14 // 6% - 20%
      : 68 + Math.random() * 12; // 68% - 80%
    const y = 24 + Math.random() * 46; // 24% - 70%

    const el = document.createElement('p');
    el.className = 'memory-fragment';
    el.appendChild(document.createTextNode(`\u201C${fragment.text}\u201D `));
    const dateSpan = document.createElement('span');
    dateSpan.className = 'memory-date';
    dateSpan.textContent = fragment.date;
    el.appendChild(dateSpan);
    el.style.cssText = `
      position: absolute;
      left: ${x}%;
      top: ${y}%;
      font-family: var(--font-narrative);
      font-size: 0.9375rem;
      line-height: 1.6;
      color: rgba(232,234,240,0.52);
      text-shadow: 0 1px 10px rgba(0,0,0,0.85);
      padding: 0.75rem 1rem;
      max-width: 280px;
      pointer-events: none;
      opacity: 0;
      transform: translateY(12px);
      will-change: opacity, transform;
      contain: layout paint style;
      z-index: 5;
    `;

    containerRef.current.appendChild(el);

    // Animate: 4s emerge / 8s linger / 4s dissolve = 16s total
    const anim = el.animate([
      { opacity: 0, transform: 'translateY(12px)' },
      { opacity: 0, transform: 'translateY(8px)', offset: 0.125 },
      { opacity: 0.45, transform: 'translateY(0)', offset: 0.3125 },
      { opacity: 0.5, transform: 'translateY(-3px)', offset: 0.75 },
      { opacity: 0.3, transform: 'translateY(-6px)', offset: 0.875 },
      { opacity: 0, transform: 'translateY(-10px)' },
    ], {
      duration: 16000,
      easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
      fill: 'forwards',
    });

    activeAnimationsRef.current.push(anim);

    anim.onfinish = () => {
      el.remove();
      activeAnimationsRef.current = activeAnimationsRef.current.filter(a => a !== anim);
    };

    scheduleNext();
  }, [enabled, realQuotes, scheduleNext]);

  // 保持 ref 与最新 spawnFragment 同步
  useEffect(() => {
    spawnFragmentRef.current = spawnFragment;
  }, [spawnFragment]);

  useEffect(() => {
    if (!enabled || realQuotes.length === 0) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) return;

    // 后台时暂停定时器，恢复时重启
    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = undefined;
        }
        activeAnimationsRef.current.forEach(a => a.pause());
      } else {
        activeAnimationsRef.current.forEach(a => a.play());
        scheduleNext();
      }
    };

    // Initial delay before first fragment
    timerRef.current = setTimeout(spawnFragment, 3000);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      activeAnimationsRef.current.forEach(a => a.cancel());
      activeAnimationsRef.current = [];
    };
  }, [enabled, realQuotes.length, spawnFragment, scheduleNext]);

  if (!enabled) return null;

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 pointer-events-none max-sm:hidden"
      style={{ zIndex: 5 }}
      aria-hidden="true"
    />
  );
}
