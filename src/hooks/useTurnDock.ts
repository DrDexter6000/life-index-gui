import { useLayoutEffect, useState, type RefObject } from 'react';
import { animate } from 'motion';
import { fly, type Flight, type Pose, type Rect } from '@/lib/turn-flight';

/**
 * Keeps the questions above the reading position in a navigation row.
 *
 * One rule decides everything: a question is docked when its place in the thread
 * lies above the reading position. Scrolling and jumping differ only in which
 * position is asked about: the current one, or the one being travelled to.
 *
 * Docking state lives outside React and only the row listens to it, so a bubble
 * taking off never renders the conversation again.
 */

const GLIDE = [0.4, 0, 0, 1] as const; // --ease-glide
/** Shorter than a flight, so a bubble never lands before its place has arrived. */
const SCROLL_SECONDS = 0.6;
const STAGGER = 50;
const MAX_STAGGER = 200;
/** Gap left above a question when it is scrolled to the top. */
const TURN_TOP_GAP = 8;
/** How far a question must pass the edge before it docks; stops jitter at the edge. */
const DOCK_SLACK = 4;
/** Close enough to its place to return: phones scroll by fractions, measured places round. */
const HOME_SLACK = 1;
/** Closer to the end than this counts as being there. */
const END_SLACK = 24;

/** Questions are chronological, so the docked ones are always the first `n`. */
export function countDocked(tops: readonly number[], scrollTop: number, current: number): number {
  let count = 0;
  tops.forEach((top, index) => {
    const edge = scrollTop - (index < current ? HOME_SLACK : DOCK_SLACK);
    if (top < edge) count = index + 1;
  });
  return count;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

function movesInstantly(): boolean {
  return typeof Element.prototype.animate !== 'function'
    || (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false);
}

/**
 * Elements are found by `data-turn-bubble` and `data-turn-slot` (= turn id),
 * `data-turn-row` and `data-turn-layer`. While a bubble is in the air, or docked,
 * `data-away` hides whichever of its two resting forms is not the real one.
 */
export class TurnDock {
  private root: HTMLElement | null = null;
  private pane: HTMLElement | null = null;
  private ids: string[] = [];
  /** Places in the thread as scroll offsets, so scrolling itself needs no measuring. */
  private tops: number[] = [];
  private end = 0;
  private docked = 0;
  private atEnd = true;
  private flights = new Map<string, Flight & { homeward: boolean; inThread: boolean; slot: Rect }>();
  private heldStars: Animation[] = [];
  /** Docked, but waiting for the row to make room. */
  private waiting: string[] = [];
  private travel: { to: number; stop: () => void } | null = null;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getDocked = () => this.docked;

  /** True when nothing is left below, or a jump there has begun. */
  getAtEnd = () => this.atEnd;

  attach(root: HTMLElement | null, pane: HTMLElement | null) {
    this.root = root;
    this.pane = pane;
    if (!pane) return undefined;
    const onScroll = () => this.settle(movesInstantly());
    const onResize = () => {
      this.measure();
      onScroll();
    };
    pane.addEventListener('scroll', onScroll, { passive: true });
    // The reader's own scrolling always wins over a jump in progress.
    const takeOver = ['wheel', 'touchstart', 'keydown'] as const;
    takeOver.forEach((name) => pane.addEventListener(name, this.interrupt, { passive: true }));
    // Folding a section or a growing answer moves places without a scroll event.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
    [pane, ...pane.children].forEach((element) => observer?.observe(element));
    return () => {
      pane.removeEventListener('scroll', onScroll);
      takeOver.forEach((name) => pane.removeEventListener(name, this.interrupt));
      observer?.disconnect();
      this.setTurns([]);
    };
  }

  /** New, retried or cleared questions. A conversation seen for the first time is simply there. */
  setTurns(ids: string[]) {
    const firstSight = this.ids.length === 0;
    this.ids = ids;
    this.waiting = this.waiting.filter((id) => ids.includes(id));
    this.flights.forEach((flight, id) => {
      if (!ids.includes(id)) this.drop(id, flight);
    });
    if (ids.length === 0) {
      this.stopTravel();
      this.docked = 0;
      this.atEnd = true;
      this.mark();
      this.emit();
      return;
    }
    this.measure();
    this.settle(firstSight || movesInstantly());
  }

  /** Called once the row has made room, before anything is painted. */
  launch = () => {
    const ids = this.waiting;
    this.waiting = [];
    ids.forEach((id, order) => this.dock(id, this.stagger(order, ids.length)));
    this.mark();
  };

  scrollToTurn = (id: string, options?: { instant?: boolean }) => {
    this.measure();
    const top = this.tops[this.ids.indexOf(id)];
    if (top !== undefined) this.travelTo(top - TURN_TOP_GAP, options?.instant);
  };

  scrollToEnd = () => {
    this.measure();
    this.travelTo(this.end);
  };

  private find(kind: 'bubble' | 'slot', id: string) {
    return this.root?.querySelector<HTMLElement>(`[data-turn-${kind}="${CSS.escape(id)}"]`) ?? null;
  }

  private emit() {
    this.listeners.forEach((listener) => listener());
  }

  private stagger(order: number, count: number) {
    return order * Math.min(STAGGER, MAX_STAGGER / Math.max(1, count - 1));
  }

  private measure() {
    const pane = this.pane;
    if (!pane) return;
    // Reading starts below the pane's top padding, which may lie under the dock row.
    const start = pane.getBoundingClientRect().top + (parseFloat(getComputedStyle(pane).paddingTop) || 0) - pane.scrollTop;
    this.tops = this.ids.map((id) => (this.find('bubble', id)?.getBoundingClientRect().top ?? Infinity) - start);
    this.end = pane.scrollHeight - pane.clientHeight;
  }

  private settle(instant = false) {
    const pane = this.pane;
    if (!pane || this.ids.length === 0) return;
    const position = this.travel?.to ?? pane.scrollTop;
    const previous = this.docked;
    const next = countDocked(this.tops, position, previous);
    const atEnd = position >= this.end - END_SLACK;
    if (instant) {
      this.waiting = [];
      this.flights.forEach((flight, id) => this.drop(id, flight));
    }
    const moved = next !== previous;
    if (moved || atEnd !== this.atEnd) {
      this.docked = next;
      this.atEnd = atEnd;
      if (moved && !instant) {
        const moving = this.ids.slice(Math.min(previous, next), Math.max(previous, next));
        if (next > previous) this.waiting.push(...moving);
        else moving.forEach((id, order) => this.sendHome(id, this.stagger(order, moving.length)));
      }
      this.emit();
    }
    if (moved || instant) this.mark();
  }

  /** Shows each question exactly once: in the thread, in the row, or in the air. */
  private mark() {
    this.holdStars(this.flights.size > 0);
    this.ids.forEach((id, index) => {
      const waiting = this.waiting.includes(id);
      const flying = this.flights.has(id);
      this.find('bubble', id)?.toggleAttribute('data-away', flying || (index < this.docked && !waiting));
      this.find('slot', id)?.toggleAttribute('data-away', flying || waiting);
    });
  }

  /**
   * Every scripted frame restyles each drifting star too, more than a phone can do in time.
   * Paused directly, because a style rule for it would restyle them all at take-off.
   */
  private holdStars(hold: boolean) {
    if (hold === this.heldStars.length > 0) return;
    if (hold) {
      const stars = document.querySelector('.starloom-dust-layer')?.getAnimations?.({ subtree: true }) ?? [];
      this.heldStars = stars.filter((star) => star.playState === 'running');
      this.heldStars.forEach((star) => star.pause());
    } else {
      // Ones cancelled in the meantime (reduced motion, hidden page) must stay that way.
      this.heldStars.forEach((star) => star.playState === 'paused' && star.play());
      this.heldStars = [];
    }
  }

  private drop(id: string, flight: Flight) {
    flight.cancel();
    this.flights.delete(id);
  }

  private start(id: string, host: HTMLElement | null, from: Pose, to: Pose, slot: Rect, delay: number) {
    const bubble = this.find('bubble', id);
    if (!bubble || !host) return;
    const current = this.flights.get(id);
    if (current) this.drop(id, current);
    const flight = fly({
      host,
      id,
      number: this.ids.indexOf(id) + 1,
      bubble,
      slotSize: slot,
      from,
      to,
      delay: current ? 0 : delay,
      onLand: () => {
        this.flights.delete(id);
        this.mark();
      },
    });
    this.flights.set(id, { ...flight, homeward: to.docked === 0, inThread: host.contains(bubble), slot });
  }

  /** The slot, kept inside the visible part of the row. */
  private slotRect(id: string, settled: boolean): Rect | null {
    const slot = this.find('slot', id)?.getBoundingClientRect();
    const row = this.root?.querySelector<HTMLElement>('[data-turn-row]');
    const bounds = row?.getBoundingClientRect();
    if (!slot || !row || !bounds) return null;
    // The row glides to its newest slot as bubbles arrive; aim for where that ends.
    const glide = settled ? row.scrollWidth - row.clientWidth - row.scrollLeft : 0;
    const left = clamp(slot.left - glide, bounds.left, bounds.right - slot.width);
    return { left, top: slot.top, width: slot.width, height: slot.height };
  }

  /** A place far outside the pane would launch the bubble across the whole page. */
  private homeRect(id: string, scrolledBy = 0): Rect | null {
    const home = this.find('bubble', id)?.getBoundingClientRect();
    const pane = this.pane?.getBoundingClientRect();
    if (!home || !pane) return null;
    const top = clamp(home.top - scrolledBy, pane.top - home.height, pane.bottom);
    return { left: home.left, top, width: home.width, height: home.height };
  }

  private get layer() {
    return this.root?.querySelector<HTMLElement>('[data-turn-layer]') ?? null;
  }

  private dock(id: string, delay: number) {
    const slot = this.slotRect(id, true);
    const home = this.homeRect(id);
    if (!slot || !home) return;
    const from = this.flights.get(id)?.pose() ?? { rect: home, docked: 0 };
    this.start(id, this.layer, from, { rect: slot, docked: 1 }, slot, delay);
  }

  private sendHome(id: string, delay: number) {
    const wasWaiting = this.waiting.includes(id);
    this.waiting = this.waiting.filter((other) => other !== id);
    const slot = this.slotRect(id, false);
    const pane = this.pane;
    if (wasWaiting || !slot || !pane) return;
    const from = this.flights.get(id)?.pose() ?? { rect: slot, docked: 1 };
    if (this.travel) {
      // The page is on its way somewhere known: meet the question there.
      const home = this.homeRect(id, this.travel.to - pane.scrollTop);
      if (home) this.start(id, this.layer, from, { rect: home, docked: 0 }, slot, delay);
    } else {
      this.joinThread(id, from, slot, delay);
    }
  }

  /** Under the reader's finger the page may go anywhere, so fly inside it and scroll along. */
  private joinThread(id: string, from: Pose, slot: Rect, delay: number) {
    const bubble = this.find('bubble', id);
    if (!bubble) return;
    this.start(id, bubble.parentElement, from, { rect: bubble.getBoundingClientRect(), docked: 0 }, slot, delay);
  }

  private stopTravel() {
    if (!this.travel) return;
    this.travel.stop();
    this.travel = null;
    if (this.pane) this.pane.style.scrollBehavior = '';
  }

  private interrupt = () => {
    if (!this.travel) return;
    this.stopTravel();
    // Whatever was to meet the page at its destination has to join it here instead.
    this.flights.forEach((flight, id) => {
      if (flight.homeward && !flight.inThread) this.joinThread(id, flight.pose(), flight.slot, 0);
    });
    this.settle();
  };

  private travelTo(top: number, instant = false) {
    const pane = this.pane;
    if (!pane) return;
    this.stopTravel();
    const to = clamp(top, 0, this.end);
    // The pane scrolls smoothly by default, which would fight a frame-by-frame scroll.
    pane.style.scrollBehavior = 'auto';
    if (instant || movesInstantly()) {
      pane.scrollTop = to;
      pane.style.scrollBehavior = '';
      this.settle(true);
      return;
    }
    const controls = animate(pane.scrollTop, to, {
      duration: SCROLL_SECONDS,
      ease: GLIDE,
      onUpdate: (value) => {
        pane.scrollTop = value;
      },
      onComplete: () => {
        this.stopTravel();
        this.settle();
      },
    });
    this.travel = { to, stop: () => controls.stop() };
    this.settle();
  }
}

export function useTurnDock(
  rootRef: RefObject<HTMLElement | null>,
  paneRef: RefObject<HTMLElement | null>,
  turnIds: readonly string[],
  enabled: boolean,
): TurnDock {
  const [dock] = useState(() => new TurnDock());
  const idsKey = turnIds.join('\n');

  useLayoutEffect(
    () => (enabled ? dock.attach(rootRef.current, paneRef.current) : undefined),
    [dock, enabled, paneRef, rootRef],
  );

  useLayoutEffect(() => {
    dock.setTurns(enabled && idsKey ? idsKey.split('\n') : []);
  }, [dock, enabled, idsKey]);

  return dock;
}
