import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { Link } from 'react-router';

/**
 * Zero-rerender pointer-tracking helper for smooth internal radial spotlight
 * hover glow. Updates `--spot-x` and `--spot-y` inline on fine pointers only
 * (touch pointers are ignored for 0ms mobile scroll overhead).
 */
export function handleSpotlightPointerMove(event: ReactPointerEvent<HTMLElement>): void {
  if (event.pointerType === 'touch') return;
  const el = event.currentTarget;
  const rect = el.getBoundingClientRect();
  el.style.setProperty('--spot-x', `${Math.round(event.clientX - rect.left)}px`);
  el.style.setProperty('--spot-y', `${Math.round(event.clientY - rect.top)}px`);
}

export type BandNumeral = 'I' | 'II' | 'III' | 'IV';

/**
 * Suppresses bilingual kickers when they repeat the primary heading text
 * (e.g. English mode "ORBIT STUDIO" above "Orbit Studio", or "MEMORY ATLAS"
 * above "Memory Atlas & Workbenches"), while keeping cross-script pairs
 * ("ORBIT STUDIO" above "星轨工坊") intact.
 */
export function isRedundantKicker(kicker: string, title: string): boolean {
  const normalizedKicker = kicker.trim().toLowerCase().replace(/\s+/g, ' ');
  const normalizedTitle = title.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalizedKicker) return true;
  return (
    normalizedKicker === normalizedTitle
    || normalizedTitle.startsWith(`${normalizedKicker} `)
    || normalizedTitle.startsWith(`${normalizedKicker}·`)
    || normalizedTitle.startsWith(`${normalizedKicker} &`)
  );
}

export interface BandProps {
  numeral: BandNumeral;
  kicker: string;
  title: string;
  headingId: string;
  action?: ReactNode;
  ariaLabel?: string;
  testId?: string;
  children: ReactNode;
}

/**
 * Editorial chapter section (L0 · Open).
 * Renders a Roman-numeral header + fading horizontal hairline rule directly on the Star-Loom stage.
 */
export function Band({
  numeral,
  kicker,
  title,
  headingId,
  action,
  ariaLabel,
  testId,
  children,
}: BandProps) {
  const showKicker = !isRedundantKicker(kicker, title);

  return (
    <section
      className="li-band"
      data-band={numeral}
      data-testid={testId}
      aria-labelledby={ariaLabel ? undefined : headingId}
      aria-label={ariaLabel}
    >
      <header className="li-band-head" data-surface-tier="open">
        <span className="li-band-no" aria-hidden="true">
          {numeral}
        </span>
        <div>
          {showKicker && <p className="li-panel-kicker">{kicker}</p>}
          <h2 id={headingId} className="li-band-title">
            {title}
          </h2>
        </div>
        <span className="li-band-rule" aria-hidden="true" />
        {action}
      </header>
      {children}
    </section>
  );
}

export type RuledLayout = 'metrics' | 'facets' | 'exhibits' | 'colophon';

export interface RuledGridProps {
  layout: RuledLayout;
  className?: string;
  ariaLabel?: string;
  testId?: string;
  children: ReactNode;
}

/**
 * Hairline-structured editorial region (L1 · Ruled).
 * Zero fill, zero border radius, zero outer card box — organizes readouts or open exhibits via 1px hairlines.
 */
export function RuledGrid({
  layout,
  className = '',
  ariaLabel,
  testId,
  children,
}: RuledGridProps) {
  const baseClass =
    layout === 'metrics'
      ? 'li-ruled li-metrics'
      : layout === 'facets'
        ? 'li-ruled li-facets'
        : layout === 'exhibits'
          ? 'li-exhibits'
          : 'li-colophon';
  const layoutClass = `${baseClass} ${className}`.trim();

  if (layout === 'metrics') {
    return (
      <dl
        className={layoutClass}
        data-surface-tier="ruled"
        data-ruled-layout={layout}
        data-testid={testId}
        aria-label={ariaLabel}
      >
        {children}
      </dl>
    );
  }

  if (layout === 'colophon') {
    return (
      <footer
        className={layoutClass}
        data-surface-tier="ruled"
        data-ruled-layout={layout}
        data-testid={testId}
        aria-label={ariaLabel}
      >
        {children}
      </footer>
    );
  }

  return (
    <div
      className={layoutClass}
      data-surface-tier="ruled"
      data-ruled-layout={layout}
      data-testid={testId}
      aria-label={ariaLabel}
    >
      {children}
    </div>
  );
}

type SlabBaseProps = {
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  testId?: string;
};

type SlabStageProps = SlabBaseProps & {
  intent: 'stage';
  to?: never;
  onClick?: never;
  moduleStatus?: string;
};

type SlabCompartmentsProps = SlabBaseProps & {
  intent: 'compartments';
  to?: never;
  onClick?: never;
};

type SlabLeafProps = SlabBaseProps & {
  intent: 'leaf';
  to: string;
  onClick?: never;
  moduleStatus?: string;
};

export type SlabProps = SlabStageProps | SlabCompartmentsProps | SlabLeafProps;

/**
 * Luminous Slab (L2 · 28px rounded translucent ether slab with 135deg top-left warm-gold fading rim).
 *
 * Discriminated union guarantees legal interaction states at compile time:
 * - `intent="stage"`: static multi-module or control stage; outer slab never glows, forbids onClick/to.
 * - `intent="compartments"`: unified multi-link slab divided by internal 1px hairlines (use `<SlabCompartment>`).
 * - `intent="leaf"`: standalone clickable catalog slab rendered as a native `<Link>`.
 */
export function Slab(props: SlabProps) {
  const { intent, children, className = '', ariaLabel, ariaLabelledBy, testId } = props;

  if (intent === 'leaf') {
    return (
      <Link
        to={props.to}
        className={`li-slab li-slab--leaf ${className}`.trim()}
        data-surface-tier="slab-leaf"
        data-interaction-intent="link"
        data-module-status={props.moduleStatus}
        data-testid={testId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onPointerMove={handleSpotlightPointerMove}
      >
        {children}
      </Link>
    );
  }

  if (intent === 'compartments') {
    return (
      <nav
        className={`li-slab li-slab--compartments ${className}`.trim()}
        data-surface-tier="slab-compartments"
        data-interaction-intent="compartments"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onPointerMove={handleSpotlightPointerMove}
      >
        {children}
      </nav>
    );
  }

  return (
    <div
      className={`li-slab li-slab--stage ${className}`.trim()}
      data-surface-tier="slab-stage"
      data-interaction-intent="stage"
      data-module-status={props.moduleStatus}
      data-testid={testId}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onPointerMove={handleSpotlightPointerMove}
    >
      {children}
    </div>
  );
}

export interface SlabCompartmentProps {
  to: string;
  testId?: string;
  moduleStatus?: string;
  children: ReactNode;
}

/**
 * Single interactive compartment inside a multi-module `<Slab intent="compartments">`.
 * Renders a native `<Link>` with 420ms symmetric top-left warm-gold wash & top hairline on hover/focus.
 */
export function SlabCompartment({
  to,
  testId,
  moduleStatus,
  children,
}: SlabCompartmentProps) {
  return (
    <Link
      to={to}
      className="li-wb-cell"
      data-testid={testId}
      data-module-status={moduleStatus}
      data-interaction-intent="link"
    >
      {children}
    </Link>
  );
}

export interface RuledExhibitProps {
  indexLabel: string;
  title: string;
  description: string;
  meta: ReactNode;
  to: string;
  testId?: string;
  moduleStatus?: string;
}

/**
 * Open editorial exhibit item (L1 · Ruled) for Band III Orbit Studio.
 * No rounded box; illuminates a warm-gold top gradient hairline + soft top aura over 420ms.
 */
export function RuledExhibit({
  indexLabel,
  title,
  description,
  meta,
  to,
  testId,
  moduleStatus,
}: RuledExhibitProps) {
  return (
    <Link
      to={to}
      className="li-exhibit"
      data-testid={testId}
      data-module-status={moduleStatus}
      data-interaction-intent="link"
      onPointerMove={handleSpotlightPointerMove}
    >
      <span className="li-exhibit-no" aria-hidden="true">
        {indexLabel}
      </span>
      <h3 className="li-exhibit-title">{title}</h3>
      <p className="li-exhibit-copy">{description}</p>
      <p className="li-exhibit-meta">{meta}</p>
    </Link>
  );
}

export interface ColophonLinkProps {
  kicker: string;
  title: string;
  description: string;
  to: string;
  testId?: string;
}

/**
 * Quiet bottom-of-page colophon link (L1 · Ruled) for Band IV Vault & System.
 */
export function ColophonLink({
  kicker,
  title,
  description,
  to,
  testId,
}: ColophonLinkProps) {
  const showKicker = !isRedundantKicker(kicker, title);

  return (
    <Link
      to={to}
      className="li-colo-link"
      data-testid={testId}
      data-interaction-intent="link"
      onPointerMove={handleSpotlightPointerMove}
    >
      {showKicker && <span className="li-panel-kicker">{kicker}</span>}
      <span className="li-colo-title">{title}</span>
      <span className="li-colo-copy">{description}</span>
    </Link>
  );
}
