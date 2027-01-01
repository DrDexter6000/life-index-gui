import { useRef } from 'react';
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFlipGroup } from './useFlipGroup';

function Harness({ ids, trigger, mounted = true }: { ids: string[]; trigger: string; mounted?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useFlipGroup(ref, trigger);
  if (!mounted) return null;
  return (
    <div ref={ref}>
      {ids.map((id) => (
        <div key={id} data-flip-id={id} data-testid={`item-${id}`}>
          {id}
        </div>
      ))}
    </div>
  );
}

function makeRect(left: number, top: number): DOMRect {
  return { left, top, width: 100, height: 40, right: left + 100, bottom: top + 40, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

describe('useFlipGroup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('animates surviving items whose position shifted using pure transform WAAPI', () => {
    let topB = 100;
    const animateMock = vi.fn(() => ({ cancel: vi.fn(), onfinish: null, oncancel: null } as unknown as Animation));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.getAttribute('data-flip-id');
      return makeRect(0, id === 'b' ? topB : 0);
    });
    HTMLElement.prototype.animate = animateMock;

    const { rerender } = render(<Harness ids={['a', 'b']} trigger="all" />);
    expect(animateMock).not.toHaveBeenCalled();

    topB = 0;
    rerender(<Harness ids={['b']} trigger="filtered" />);

    expect(animateMock).toHaveBeenCalledTimes(1);
    expect(animateMock).toHaveBeenCalledWith(
      [
        { transform: 'translate3d(0px, 100px, 0)' },
        { transform: 'translate3d(0, 0, 0)' },
      ],
      expect.objectContaining({ duration: 340 }),
    );
  });

  it('cancels in-flight animations on rapid back-to-back switches and starts cleanly from the live visual offset', () => {
    let restingLeftB = 300;
    let activeTransformOffsetX = 0;
    const cancelSpies: Array<ReturnType<typeof vi.fn>> = [];

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.getAttribute('data-flip-id');
      if (id === 'b') {
        return makeRect(restingLeftB + activeTransformOffsetX, 0);
      }
      return makeRect(0, 0);
    });

    const animateMock = vi.fn(() => {
      const cancel = vi.fn(() => {
        activeTransformOffsetX = 0;
      });
      cancelSpies.push(cancel);
      return { cancel, onfinish: null, oncancel: null } as unknown as Animation;
    });
    HTMLElement.prototype.animate = animateMock;

    const { rerender } = render(<Harness ids={['a', 'b']} trigger="all" />);

    // First switch: B moves from 300 -> 0 (starts WAAPI from +300px toward 0)
    restingLeftB = 0;
    rerender(<Harness ids={['b']} trigger="experience" />);
    expect(animateMock).toHaveBeenCalledTimes(1);

    // Mid-flight at +140px visual offset, user switches right back to 'all' (restingLeftB = 300)
    activeTransformOffsetX = 140;
    restingLeftB = 300;
    rerender(<Harness ids={['a', 'b']} trigger="all" />);

    // Must cancel the previous animation and animate from visual x=140 to resting x=300 (-160px), NEVER stacking!
    expect(cancelSpies[0]).toHaveBeenCalledTimes(1);
    expect(animateMock).toHaveBeenCalledTimes(2);
    expect(animateMock).toHaveBeenLastCalledWith(
      [
        { transform: 'translate3d(-160px, 0px, 0)' },
        { transform: 'translate3d(0, 0, 0)' },
      ],
      expect.objectContaining({ duration: 340 }),
    );
  });

  it('clears stale coordinates when the container unmounts and remounts', () => {
    let topB = 100;
    const animateMock = vi.fn(() => ({ cancel: vi.fn(), onfinish: null, oncancel: null } as unknown as Animation));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.getAttribute('data-flip-id');
      return makeRect(0, id === 'b' ? topB : 0);
    });
    HTMLElement.prototype.animate = animateMock;

    const { rerender } = render(<Harness ids={['a', 'b']} trigger="k1" mounted />);
    // Unmount container (e.g. switching to loading state or another tab)
    rerender(<Harness ids={['a', 'b']} trigger="k2" mounted={false} />);
    // Remount with shifted coordinates — must NOT fly in from stale coords
    topB = 0;
    rerender(<Harness ids={['b']} trigger="k3" mounted />);

    expect(animateMock).not.toHaveBeenCalled();
  });

  it('skips FLIP animation when prefers-reduced-motion is enabled', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const animateMock = vi.fn();
    let topB = 100;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.getAttribute('data-flip-id');
      return makeRect(0, id === 'b' ? topB : 0);
    });
    HTMLElement.prototype.animate = animateMock;

    const { rerender } = render(<Harness ids={['a', 'b']} trigger="all" />);
    topB = 0;
    rerender(<Harness ids={['b']} trigger="filtered" />);

    expect(animateMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
