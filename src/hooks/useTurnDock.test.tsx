import { useRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnDockEnd, TurnDockRow } from '@/components/host-agent/TurnDock';
import { countDocked, useTurnDock } from './useTurnDock';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, values?: { query?: string }) => values?.query ?? key }),
}));

const TOPS = [8, 1000, 2000, 3000];
const turns = TOPS.map((_, index) => ({ id: `t${index + 1}`, query: `Q${index + 1}` }));

describe('countDocked', () => {
  it('docks every question above the reading position, in order', () => {
    expect(countDocked(TOPS, 0, 0)).toBe(0);
    expect(countDocked(TOPS, 500, 0)).toBe(1);
    expect(countDocked(TOPS, 2500, 1)).toBe(3);
    expect(countDocked(TOPS, 992, 3)).toBe(1);
  });

  it('does not flip back and forth at the edge', () => {
    expect(countDocked(TOPS, 1003, 1)).toBe(1);
    expect(countDocked(TOPS, 1005, 1)).toBe(2);
    expect(countDocked(TOPS, 1003, 2)).toBe(2);
    expect(countDocked(TOPS, 1000, 2)).toBe(1);
  });

  it('returns a question to its place even if that was measured a fraction too high', () => {
    // Phones stop between pixels, so a place measured there can be off by part of one.
    expect(countDocked([-0.39, 1000], 0, 1)).toBe(0);
  });
});

function Harness({ list = turns, paddingTop }: { list?: typeof turns; paddingTop?: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const dock = useTurnDock(rootRef, paneRef, list.map((turn) => turn.id), true);
  return (
    <div ref={rootRef}>
      <TurnDockRow turns={list} dock={dock} onSelect={dock.scrollToTurn} />
      <div ref={paneRef} data-testid="pane" style={{ paddingTop }}>
        <div>
          {list.map((turn) => (
            <div key={turn.id}>
              <p data-turn-bubble={turn.id} data-testid={`bubble-${turn.id}`}>{turn.query}</p>
            </div>
          ))}
        </div>
      </div>
      <div data-turn-layer data-testid="layer" />
      <TurnDockEnd dock={dock} onSelect={dock.scrollToEnd} />
    </div>
  );
}

const chips = () => screen.queryAllByTestId('turn-dock-chip')
  .filter((chip) => !chip.closest('[data-turn-slot][data-away]'))
  .map((chip) => chip.title);
const flyers = () => [...document.querySelectorAll<HTMLElement>('[data-turn-flyer]')]
  .map((flyer) => flyer.dataset.turnFlyer).sort();
/** Lets bubbles that just docked take off. */
const takeOff = () => act(async () => {});
const scrollTo = (top: number) => {
  const pane = screen.getByTestId('pane');
  pane.scrollTop = top;
  fireEvent.scroll(pane);
};

describe('TurnDockRow', () => {
  afterEach(() => vi.restoreAllMocks());

  const renderRow = (roomFor: number) => {
    // Slots are 100 wide with no gap; the row gives up 20 to the arrow when it shows.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      const index = turns.findIndex((turn) => turn.id === this.dataset.turnSlot);
      return index < 0 ? new DOMRect(0, 0, roomFor, 40) : new DOMRect(index * 100, 0, 100, 30);
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(roomFor - 20);
    const dock = { subscribe: () => () => {}, getDocked: () => 4, launch: () => {} };
    render(<TurnDockRow turns={turns} dock={dock} onSelect={() => {}} />);
  };

  it('numbers questions by their place in the conversation', () => {
    renderRow(400);
    expect(screen.getAllByTestId('turn-dock-chip').map((chip) => chip.lastElementChild?.textContent)).toEqual(['1', '2', '3', '4']);
  });

  it('offers no arrow while every question fits, even if the arrow itself would not', () => {
    renderRow(400);
    expect(screen.queryByTestId('turn-dock-more')).not.toBeInTheDocument();
  });

  it('points onward while there is more to the right, then back to the start', () => {
    renderRow(300);
    const row = screen.getByTestId('turn-dock-row');
    row.scrollLeft = 0;
    fireEvent.scroll(row);
    const more = screen.getByTestId('turn-dock-more');
    expect(more).toHaveAccessibleName('recallTurnNavMore');

    fireEvent.click(more);
    expect(row.scrollLeft).toBeGreaterThan(0);
    row.scrollLeft = 120;
    fireEvent.scroll(row);
    expect(more).toHaveAccessibleName('recallTurnNavStart');
    fireEvent.click(more);
    expect(row.scrollLeft).toBe(0);
  });
});

describe('useTurnDock', () => {
  let covered = 0;
  let animated: Keyframe[][] = [];
  let flightMs = 40;
  beforeEach(() => {
    covered = 0;
    animated = [];
    flightMs = 40;
    // Always seen half way.
    Element.prototype.animate = function animate(frames) {
      animated.push(frames as Keyframe[]);
      const flight = {
        onfinish: null as (() => void) | null,
        effect: { getComputedTiming: () => ({ progress: 0.5 }) },
      };
      setTimeout(() => flight.onfinish?.(), flightMs);
      return flight as unknown as Animation;
    };
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(5000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      const id = this.dataset.turnBubble;
      const pane = document.querySelector<HTMLElement>('[data-testid="pane"]');
      const top = id ? 100 + covered + TOPS[Number(id.slice(1)) - 1] - (pane?.scrollTop ?? 0) : 100;
      return new DOMRect(0, top, 200, 40);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (Element.prototype as Partial<Element>).animate;
  });

  it('collects questions as they scroll away and returns them as they come back', async () => {
    render(<Harness />);
    expect(chips()).toEqual([]);

    scrollTo(1500);
    await takeOff();
    expect(flyers()).toEqual(['t1', 't2']);
    expect(chips()).toEqual([]);
    expect(screen.getByTestId('bubble-t2')).toHaveAttribute('data-away');
    await waitFor(() => expect(chips()).toEqual(['Q1', 'Q2']));
    expect(flyers()).toEqual([]);

    scrollTo(900);
    expect(chips()).toEqual(['Q1']);
    expect(flyers()).toEqual(['t2']);
    await waitFor(() => expect(flyers()).toEqual([]));
    expect(screen.getByTestId('bubble-t2')).not.toHaveAttribute('data-away');
    expect(screen.getByTestId('bubble-t1')).toHaveAttribute('data-away');
  });

  it('plans each flight up front, moving by transform alone', async () => {
    render(<Harness />);
    scrollTo(500);
    await takeOff();
    const properties = new Set(animated.flat().flatMap((frame) => Object.keys(frame)));
    expect([...properties].sort()).toEqual(['borderRadius', 'borderWidth', 'opacity', 'transform']);
    expect(JSON.stringify(animated)).not.toContain('NaN');
  });

  it('flies home inside the thread while the reader scrolls, and over it during a jump', async () => {
    // Long enough to still be in the air when looked at, even on a busy machine.
    flightMs = 400;
    render(<Harness />);
    const holds = (testId: string, id: string) => (
      screen.getByTestId(testId).querySelector(`[data-turn-flyer="${id}"]`) !== null
    );
    scrollTo(3500);
    await takeOff();
    expect(holds('layer', 't4')).toBe(true);
    await waitFor(() => expect(flyers()).toEqual([]));

    scrollTo(2900);
    expect(holds('pane', 't4')).toBe(true);
    await waitFor(() => expect(flyers()).toEqual([]));

    fireEvent.click(screen.getByRole('button', { name: 'Q2' }));
    expect(holds('layer', 't2')).toBe(true);
    // Taking over ends the jump, so what is still in the air joins the thread or turns back.
    fireEvent.wheel(screen.getByTestId('pane'));
    await takeOff();
    expect(holds('pane', 't2')).toBe(false);
    await waitFor(() => expect(chips()).toEqual(['Q1', 'Q2', 'Q3']));
    expect(JSON.stringify(animated)).not.toContain('NaN');
  });

  it('holds the drifting stars still while a question is in the air', async () => {
    const star = {
      playState: 'running',
      pause: vi.fn(() => { star.playState = 'paused'; }),
      play: vi.fn(() => { star.playState = 'running'; }),
    };
    const stars = document.createElement('div');
    stars.className = 'starloom-dust-layer';
    stars.getAnimations = () => [star as unknown as Animation];
    document.body.append(stars);
    render(<Harness />);
    scrollTo(500);
    await takeOff();
    expect(star.playState).toBe('paused');
    await waitFor(() => expect(flyers()).toEqual([]));
    expect(star.playState).toBe('running');
    expect(star.pause).toHaveBeenCalledTimes(1);

    // The page was hidden mid-flight, which cancels the drift: it is not ours to restart.
    scrollTo(0);
    star.playState = 'idle';
    await waitFor(() => expect(flyers()).toEqual([]));
    expect(star.play).toHaveBeenCalledTimes(1);
    stars.remove();
  });

  it('turns back in mid-air without showing a question twice', async () => {
    render(<Harness />);
    scrollTo(500);
    await takeOff();
    expect(flyers()).toEqual(['t1']);
    scrollTo(0);
    expect(flyers()).toEqual(['t1']);
    expect(chips()).toEqual([]);
    expect(screen.getByTestId('bubble-t1')).toHaveAttribute('data-away');
    await waitFor(() => expect(flyers()).toEqual([]));
    expect(chips()).toEqual([]);
    expect(screen.getByTestId('bubble-t1')).not.toHaveAttribute('data-away');
  });

  it('sends a selected question and every later one home at once, keeping earlier ones', async () => {
    render(<Harness />);
    scrollTo(3500);
    await takeOff();
    await waitFor(() => expect(chips()).toEqual(['Q1', 'Q2', 'Q3', 'Q4']));

    fireEvent.click(screen.getByRole('button', { name: 'Q2' }));
    expect(chips()).toEqual(['Q1']);
    expect(flyers()).toEqual(['t2', 't3', 't4']);
    await waitFor(() => expect(screen.getByTestId('pane').scrollTop).toBe(992));
    expect(flyers()).toEqual([]);
    expect(chips()).toEqual(['Q1']);
  });

  it('goes from anywhere to the end, collecting the questions on the way', async () => {
    render(<Harness />);
    const end = screen.getByTestId('turn-dock-end');
    scrollTo(0);
    expect(end).toBeEnabled();

    fireEvent.click(end);
    expect(end).toBeDisabled();
    await takeOff();
    expect(flyers()).toEqual(['t1', 't2', 't3', 't4']);
    await waitFor(() => expect(chips()).toHaveLength(4));
    await waitFor(() => expect(screen.getByTestId('pane').scrollTop).toBe(4400));

    scrollTo(3500);
    expect(end).toBeEnabled();
  });

  it('reads from below a header that floats over the pane', async () => {
    // The pane reaches 50 further up, under the header, and pads its content down to match.
    covered = 50;
    render(<Harness paddingTop="50px" />);
    scrollTo(990);
    await waitFor(() => expect(chips()).toEqual(['Q1']));
    scrollTo(1010);
    await waitFor(() => expect(chips()).toEqual(['Q1', 'Q2']));

    fireEvent.click(screen.getByRole('button', { name: 'Q2' }));
    await waitFor(() => expect(screen.getByTestId('pane').scrollTop).toBe(992));
    expect(flyers()).toEqual([]);
  });

  it('lets the reader take over in the middle of a jump', async () => {
    render(<Harness />);
    scrollTo(3500);
    await takeOff();
    await waitFor(() => expect(chips()).toHaveLength(4));

    fireEvent.click(screen.getByRole('button', { name: 'Q1' }));
    const pane = screen.getByTestId('pane');
    fireEvent.wheel(pane);
    const stoppedAt = pane.scrollTop;
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(pane.scrollTop).toBe(stoppedAt);
    await waitFor(() => expect(chips()).toHaveLength(4));
  });

  it('clears with the conversation and shows a restored one without animation', () => {
    const { rerender } = render(<Harness list={[]} />);
    screen.getByTestId('pane').scrollTop = 1500;
    rerender(<Harness />);
    expect(chips()).toEqual(['Q1', 'Q2']);
    expect(flyers()).toEqual([]);
    rerender(<Harness list={[]} />);
    expect(chips()).toEqual([]);
  });
});
