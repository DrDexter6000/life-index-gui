/**
 * Draws a question bubble turning into its docked form, or back.
 *
 * The whole path is worked out at take-off and handed to the browser as transforms
 * and opacity, so it keeps moving smoothly while the page scrolls or renders. Nothing
 * is measured or scripted on the way.
 *
 * The outline is one box squeezed from the bubble's size to the chip's; its corners and
 * border are thickened by as much as they are squeezed, so they always look the same.
 * Text is never stretched; what no longer fits slides out of a window that moves along.
 */

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A place on the way, and how far the bubble has turned into its docked form (0 to 1). */
export interface Pose {
  rect: Rect;
  docked: number;
}

export interface Flight {
  /** Where the bubble is right now, in the viewport. */
  pose: () => Pose;
  cancel: () => void;
}

interface FlightPlan {
  /** Positions the drawing. Inside the thread it scrolls along; in the layer it stays put. */
  host: HTMLElement;
  id: string;
  number: number;
  bubble: HTMLElement;
  slotSize: { width: number; height: number };
  /** Both in the viewport, as things stand at take-off. */
  from: Pose;
  to: Pose;
  delay: number;
  onLand: () => void;
}

const DURATION = 660;
const EASING = 'cubic-bezier(0.4, 0, 0, 1)'; // --ease-glide
const STEPS = 8;

const lerp = (from: number, to: number, amount: number) => from + (to - from) * amount;
const unit = (value: number) => Math.min(1, Math.max(0, value));

export function lerpRect(from: Rect, to: Rect, amount: number): Rect {
  return {
    left: lerp(from.left, to.left, amount),
    top: lerp(from.top, to.top, amount),
    width: lerp(from.width, to.width, amount),
    height: lerp(from.height, to.height, amount),
  };
}

function shift({ left, top, width, height }: Rect, by: { left: number; top: number }, sign: 1 | -1): Rect {
  // Spelled out: a DOMRect loses its size when spread.
  return { left: left + sign * by.left, top: top + sign * by.top, width, height };
}

function layer(root: HTMLElement, className: string, width: number, height: number, text = '') {
  const element = document.createElement('div');
  element.className = `turn-flight-layer ${className}`;
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  element.textContent = text;
  root.append(element);
  return element;
}

export function fly(plan: FlightPlan): Flight {
  const { host, bubble, slotSize } = plan;
  const query = bubble.textContent ?? '';
  const home = bubble.getBoundingClientRect();
  const style = getComputedStyle(bubble);
  const inset = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.borderLeftWidth) || 0);
  const insetTop = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.borderTopWidth) || 0);
  const line = parseFloat(style.lineHeight) || 20;
  const textWidth = home.width - 2 * inset;
  const textHeight = home.height - 2 * insetTop;
  const node = slotSize.width <= slotSize.height;
  const label = parseFloat(getComputedStyle(document.documentElement).fontSize || '16') * 0.75; // --text-label
  const labelScale = label / (parseFloat(style.fontSize) || 14);
  const labelInset = node ? 4 : 11;
  const homeRadius = parseFloat(style.borderTopLeftRadius) || 16;
  const slotRadius = node ? slotSize.height / 2 : 10;

  const root = document.createElement('div');
  root.className = 'turn-flight';
  root.dataset.turnFlyer = plan.id;
  root.setAttribute('aria-hidden', 'true');
  const veil = layer(root, 'turn-flight-veil', home.width, home.height);
  const outline = layer(root, 'turn-dock-surface', home.width, home.height);
  const view = layer(root, 'turn-flight-window', textWidth, textHeight);
  const full = layer(view, 'turn-flight-full', textWidth, textHeight, query);
  if (textHeight < line * 1.5) full.style.whiteSpace = 'nowrap';
  const short = layer(
    root,
    node ? 'turn-dock-number' : 'turn-flight-short',
    slotSize.width,
    slotSize.height,
    node ? String(plan.number) : query,
  );
  if (!node) short.style.lineHeight = `${slotSize.height}px`;
  host.append(root);

  const origin = root.getBoundingClientRect();
  const from = shift(plan.from.rect, origin, -1);
  const to = shift(plan.to.rect, origin, -1);

  const frames = Array.from({ length: STEPS + 1 }, (_, step) => {
    const rect = lerpRect(from, to, step / STEPS);
    const docked = lerp(plan.from.docked, plan.to.docked, step / STEPS);
    const scaleX = rect.width / home.width;
    const scaleY = rect.height / home.height;
    const squeeze = `translate(${rect.left}px, ${rect.top}px) scale(${scaleX}, ${scaleY})`;
    const radius = lerp(homeRadius, slotRadius, docked);
    const scale = lerp(1, labelScale, docked);
    const left = rect.left + lerp(inset, labelInset, docked);
    const middle = rect.top + lerp(insetTop + line / 2, slotSize.height / 2, docked);
    const top = middle - (line / 2) * scale;
    const windowLeft = Math.min(left, rect.left + rect.width - 4 - textWidth);
    const windowTop = Math.min(top, rect.top + rect.height - 2 - textHeight);
    const shortScale = node ? 1 : scale / labelScale;
    return {
      veil: { transform: squeeze, opacity: unit(8 * docked * (1 - docked)) },
      outline: { transform: squeeze },
      edge: {
        borderRadius: `${radius / scaleX}px / ${radius / scaleY}px`,
        borderWidth: `${1 / scaleY}px ${1 / scaleX}px`,
      },
      full: {
        transform: `translate(${left - windowLeft}px, ${top - windowTop}px) scale(${scale})`,
        opacity: unit(node ? 2.2 - 3 * docked : 2 - 2 * docked),
      },
      window: { transform: `translate(${windowLeft}px, ${windowTop}px)` },
      short: {
        transform: node
          ? `translate(${rect.left + (rect.width - slotSize.width) / 2}px, ${rect.top + (rect.height - slotSize.height) / 2}px)`
          : `translate(${left - labelInset * shortScale}px, ${middle - (slotSize.height / 2) * shortScale}px) scale(${shortScale})`,
        opacity: unit(node ? 4 * docked - 2.6 : 4 * docked - 1),
      },
    };
  });
  const timing: KeyframeAnimationOptions = { duration: DURATION, delay: plan.delay, easing: EASING, fill: 'both' };
  const clock = veil.animate(frames.map((frame) => frame.veil), timing);
  outline.animate(frames.map((frame) => frame.outline), timing);
  // Kept apart: these cannot be handed over, and must not hold the movement back.
  veil.animate(frames.map((frame) => frame.edge), timing);
  outline.animate(frames.map((frame) => frame.edge), timing);
  full.animate(frames.map((frame) => frame.full), timing);
  view.animate(frames.map((frame) => frame.window), timing);
  short.animate(frames.map((frame) => frame.short), timing);
  clock.onfinish = () => {
    root.remove();
    plan.onLand();
  };

  return {
    pose: () => {
      const progress = clock.effect?.getComputedTiming().progress ?? 0;
      return {
        rect: shift(lerpRect(from, to, progress), root.getBoundingClientRect(), 1),
        docked: lerp(plan.from.docked, plan.to.docked, progress),
      };
    },
    cancel: () => {
      clock.onfinish = null;
      root.remove();
    },
  };
}
