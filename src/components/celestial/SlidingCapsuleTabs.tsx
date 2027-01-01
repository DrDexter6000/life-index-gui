import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { LiquidPill } from './LiquidPill';

export interface SlidingCapsuleOption<T extends string> {
  id: T;
  label: ReactNode;
  ariaLabel?: string;
  testId?: string;
  disabled?: boolean;
}

interface SlidingCapsuleTabsProps<T extends string> {
  layoutId?: string;
  options: readonly SlidingCapsuleOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  role?: 'tablist' | 'group';
  className?: string;
  containerStyle?: CSSProperties;
  buttonClassName?: string;
  activeTextClassName?: string;
  inactiveTextClassName?: string;
}

export interface SlidingIndicatorGeometry {
  left: number;
  width: number;
  top: number;
  height: number;
  ready: boolean;
}

/** Single-source-of-truth duration (ms) shared by sliding glide & M1 stretch. */
export const SLIDING_PILL_MS = 420;

/** Shared glide for all local sliding capsule pills: soft start, long settle, zero spring. */
export const SLIDING_PILL_CSS_TRANSITION =
  `transform ${SLIDING_PILL_MS}ms var(--ease-glide), width ${SLIDING_PILL_MS}ms var(--ease-glide), opacity 220ms ease`;

/**
 * Measures the active tab's offset strictly inside its relative track container.
 *
 * Unlike Framer Motion `layoutId` (which projects in viewport space and can fly
 * out of bounds inside `position: fixed` or scaled/animated popovers), local
 * `offsetLeft/offsetWidth` geometry is 100% locked inside the capsule frame.
 */
export function useSlidingIndicator(
  trackRef: RefObject<HTMLElement | null>,
  activeKey: string,
): SlidingIndicatorGeometry {
  const [geom, setGeom] = useState<SlidingIndicatorGeometry>({
    left: 0,
    width: 0,
    top: 0,
    height: 0,
    ready: false,
  });

  const measure = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const activeEl = track.querySelector<HTMLElement>('[data-sliding-active="true"]');
    if (!activeEl) {
      setGeom((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const nextLeft = activeEl.offsetLeft;
    const nextWidth = activeEl.offsetWidth;
    const nextTop = activeEl.offsetTop;
    const nextHeight = activeEl.offsetHeight;
    if (nextWidth <= 0 || nextHeight <= 0) return;

    setGeom((prev) => {
      if (
        prev.ready
        && prev.left === nextLeft
        && prev.width === nextWidth
        && prev.top === nextTop
        && prev.height === nextHeight
      ) {
        return prev;
      }
      return {
        left: nextLeft,
        width: nextWidth,
        top: nextTop,
        height: nextHeight,
        ready: true,
      };
    });
  }, [trackRef]);

  useLayoutEffect(() => {
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(track);
    return () => observer.disconnect();
  }, [activeKey, measure, trackRef]);

  return geom;
}

export function getSlidingPillStyle(geom: SlidingIndicatorGeometry): CSSProperties {
  return {
    top: `${geom.top}px`,
    left: 0,
    width: `${geom.width}px`,
    height: `${geom.height}px`,
    transform: `translate3d(${geom.left}px, 0, 0)`,
    opacity: geom.ready ? 1 : 0,
    transition: SLIDING_PILL_CSS_TRANSITION,
    willChange: 'transform, width',
  };
}

/**
 * SlidingCapsuleTabs — single shared segmented capsule control across Life Index.
 *
 * Uses local container-relative `transform: translate3d(...)` + `width` with
 * glide easing so every tab bar glides smoothly without ever escaping its
 * capsule bounds.
 */
export function SlidingCapsuleTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  role = 'tablist',
  className = '',
  containerStyle,
  buttonClassName = 'px-4 py-1.5 text-xs font-medium uppercase tracking-wider',
  activeTextClassName = 'text-[var(--color-gold)]',
  inactiveTextClassName = 'text-[var(--color-muted)] hover:text-[var(--color-primary)]',
}: SlidingCapsuleTabsProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const geom = useSlidingIndicator(trackRef, value);

  return (
    <div
      ref={trackRef}
      role={role}
      aria-label={ariaLabel}
      className={`relative inline-flex items-center gap-1 rounded-full border border-white/10 p-1 ${className}`.trim()}
      style={{
        background: 'var(--color-ether-surface-light)',
        ...containerStyle,
      }}
    >
      <LiquidPill geom={geom} tint="var(--color-gold-15)" />
      {options.map((option) => {
        const isActive = option.id === value;
        const isTab = role === 'tablist';
        return (
          <button
            key={option.id}
            type="button"
            role={isTab ? 'tab' : undefined}
            aria-selected={isTab ? isActive : undefined}
            aria-pressed={!isTab ? isActive : undefined}
            aria-label={option.ariaLabel}
            data-testid={option.testId}
            data-sliding-active={isActive ? 'true' : undefined}
            disabled={option.disabled}
            onClick={() => {
              if (!option.disabled && option.id !== value) {
                onChange(option.id);
              }
            }}
            className={`relative z-10 inline-flex cursor-pointer items-center justify-center rounded-full transition-colors duration-300 disabled:cursor-not-allowed disabled:opacity-40 ${buttonClassName} ${
              isActive ? activeTextClassName : inactiveTextClassName
            }`}
            style={{ fontFamily: 'var(--font-control)' }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
