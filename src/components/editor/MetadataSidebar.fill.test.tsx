import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useJournalDraftStore } from '@/stores/journal-draft';
import { forgetMetadataProposal, MetadataSidebar } from './MetadataSidebar';

const api = vi.hoisted(() => ({
  getHealth: vi.fn(),
  proposeMetadata: vi.fn(),
  getWeather: vi.fn(),
  getGeocode: vi.fn(),
  getIpGeocode: vi.fn(),
}));
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  hostAgentAPI: { getHealth: api.getHealth, proposeMetadata: api.proposeMetadata },
  dashboardAPI: { getWeather: api.getWeather, getGeocode: api.getGeocode, getIpGeocode: api.getIpGeocode },
}));

const draft = () => useJournalDraftStore.getState();
const field = (id: string) => document.querySelector<HTMLInputElement>(`#metadata-${id}`)!;
const capsule = () => screen.getByTestId('metadata-agent-status-capsule');

/** Answers the latest request the way the host does: empty fields are simply absent. */
let answer: (fields: Record<string, unknown>) => Promise<void>;

function Panel({ open = true, refillSignal = 0, autoFill = true }: { open?: boolean; refillSignal?: number; autoFill?: boolean }) {
  const state = useJournalDraftStore();
  return (
    <MetadataSidebar
      metadata={state.metadata}
      draftContent={state.content}
      filled={state.filled}
      onUpdate={state.updateMetadata}
      onFill={state.fillMetadata}
      open={open}
      refillSignal={refillSignal}
      autoFill={autoFill}
    />
  );
}

function renderPanel(props: Parameters<typeof Panel>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (next: typeof props) => <QueryClientProvider client={client}><Panel {...next} /></QueryClientProvider>;
  const view = render(tree(props));
  return { ...view, client, show: (next: typeof props) => view.rerender(tree(next)) };
}

const hostOffline = { running: true, ready: false, degraded: false };
const hostReady = { running: true, ready: true, degraded: false };
const queryWeather = () => document.querySelector<HTMLButtonElement>('[data-action="query-weather"]')!;

describe('MetadataSidebar filling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetMetadataProposal();
    draft().reset();
    api.getHealth.mockResolvedValue({ running: true, ready: true, degraded: false });
    api.getWeather.mockResolvedValue('小雨');
    api.proposeMetadata.mockImplementation((request: { request_id: string }) => new Promise((resolve) => {
      answer = async (fields) => {
        await act(async () => {
          resolve({
            request_id: request.request_id,
            mode: 'PROPOSED',
            fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { value }])),
          });
        });
      };
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ['the device position', true, 'Doha, Qatar', 'Lagos, Nigeria'],
    ['the network address when the device gives none', false, 'Doha, Qatar', 'Doha, Qatar'],
    ['nothing when neither is known', false, null, ''],
  ])('takes the city from %s', async (_source, hasGps, ipCity, expected) => {
    vi.stubGlobal('navigator', Object.create(navigator, {
      geolocation: {
        value: {
          getCurrentPosition: (found: PositionCallback, failed: PositionErrorCallback) => (
            hasGps
              ? found({ coords: { latitude: 6.5, longitude: 3.4 } } as GeolocationPosition)
              : failed({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 } as GeolocationPositionError)
          ),
        },
      },
    }));
    api.getGeocode.mockResolvedValue('Lagos, Nigeria');
    api.getIpGeocode.mockImplementation(async () => {
      if (ipCity === null) throw new Error('offline');
      return ipCity;
    });
    renderPanel();
    const detect = document.querySelector<HTMLButtonElement>('[data-action="detect-location"]')!;
    fireEvent.click(detect);
    await waitFor(() => expect(hasGps ? api.getGeocode : api.getIpGeocode).toHaveBeenCalled());
    await waitFor(() => expect(detect).toBeEnabled());
    expect(field('location')).toHaveValue(expected);
    if (hasGps) expect(api.getIpGeocode).not.toHaveBeenCalled();
  });

  it('fills by itself when opened over written text, once', async () => {
    draft().setContent('和苏晴去看展');
    renderPanel();
    await waitFor(() => expect(api.proposeMetadata).toHaveBeenCalledTimes(1));
    expect(capsule()).toHaveAttribute('data-state', 'extracting');

    await answer({ title: '看展', people: ['苏晴'] });
    await waitFor(() => expect(field('title')).toHaveValue('看展'));
    expect(draft().metadata.people).toEqual(['苏晴']);
    expect(draft().filled?.body).toBe('和苏晴去看展');
    expect(capsule()).toHaveAttribute('data-state', 'filled');
    expect(api.proposeMetadata).toHaveBeenCalledTimes(1);
  });

  it('leaves an empty page alone and reads it once writing has settled', async () => {
    renderPanel();
    await waitFor(() => expect(capsule()).toHaveAttribute('data-state', 'ready'));
    vi.useFakeTimers();
    act(() => draft().setContent('刚写'));
    act(() => { vi.advanceTimersByTime(1500); });
    act(() => draft().setContent('刚写完一段'));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(api.proposeMetadata).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(api.proposeMetadata).toHaveBeenCalledTimes(1);
    expect(api.proposeMetadata.mock.calls[0][0].draft.content).toBe('刚写完一段');
  });

  it('keeps a running fill when the panel is collapsed', async () => {
    draft().setContent('和苏晴去看展');
    const { show } = renderPanel();
    await waitFor(() => expect(api.proposeMetadata).toHaveBeenCalledTimes(1));
    show({ open: false });
    await answer({ title: '看展' });
    await waitFor(() => expect(draft().metadata.title).toBe('看展'));
    show({ open: true });
    expect(api.proposeMetadata).toHaveBeenCalledTimes(1);
  });

  it('suggests filling again after an edit, and then replaces only what it filled', async () => {
    draft().setContent('和苏晴去看展');
    renderPanel();
    await waitFor(() => expect(api.proposeMetadata).toHaveBeenCalledTimes(1));
    await answer({ title: '看展', project: '周末', people: ['苏晴'], tags: ['展览'] });
    await waitFor(() => expect(field('title')).toHaveValue('看展'));

    fireEvent.change(field('project'), { target: { value: '我的计划' } });
    act(() => draft().setContent('和苏晴去看展 \n'));
    expect(capsule()).toHaveAttribute('data-state', 'filled');

    act(() => draft().setContent('一个人去爬山'));
    expect(capsule()).toHaveAttribute('data-state', 'stale');
    expect(api.proposeMetadata).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('metadata-agent-propose-button'));
    await waitFor(() => expect(api.proposeMetadata).toHaveBeenCalledTimes(2));
    const sent = api.proposeMetadata.mock.calls[1][0].draft;
    expect(sent.title).toBe('');
    expect(sent.existing_metadata).toMatchObject({ project: '我的计划', people: [], tags: [] });
    expect(field('title')).toHaveValue('看展');

    await answer({ title: '爬山', tags: ['爬山'] });
    await waitFor(() => expect(field('title')).toHaveValue('爬山'));
    expect(draft().metadata).toMatchObject({ project: '我的计划', people: [], tags: ['爬山'] });
    expect(capsule()).toHaveAttribute('data-state', 'filled');
  });

  it('keeps a value the person changed while the refill was running', async () => {
    draft().setContent('甲');
    draft().fillMetadata({ title: '旧标题' }, '原来的正文');
    renderPanel({ refillSignal: 1 });
    await waitFor(() => expect(api.proposeMetadata).toHaveBeenCalledTimes(1));
    fireEvent.change(field('title'), { target: { value: '我改的' } });
    await answer({ title: '新标题' });
    await waitFor(() => expect(capsule()).not.toHaveAttribute('data-state', 'extracting'));
    expect(draft().metadata.title).toBe('我改的');
  });

  it('fills again on a refill click while the host is ready', async () => {
    draft().setContent('和苏晴去看展');
    renderPanel({ autoFill: false, refillSignal: 1 });
    await waitFor(() => expect(api.proposeMetadata).toHaveBeenCalledTimes(1));
    expect(api.proposeMetadata.mock.calls[0][0].draft.content).toBe('和苏晴去看展');
  });

  it('keeps a refill click made before the host has answered until it has', async () => {
    let answerHealth!: (value: unknown) => void;
    api.getHealth.mockImplementation(() => new Promise((resolve) => { answerHealth = resolve; }));
    draft().setContent('和苏晴去看展');
    renderPanel({ autoFill: false, refillSignal: 1 });
    expect(api.proposeMetadata).not.toHaveBeenCalled();

    await act(async () => { answerHealth(hostReady); });
    await waitFor(() => expect(api.proposeMetadata).toHaveBeenCalledTimes(1));
    expect(api.proposeMetadata.mock.calls[0][0].draft.content).toBe('和苏晴去看展');
  });

  it('lets a refill click expire once the host has answered that it is offline', async () => {
    draft().setContent('和苏晴去看展');
    api.getHealth.mockResolvedValue(hostOffline);
    const { show, client } = renderPanel({ autoFill: false });
    await waitFor(() => expect(capsule()).toHaveAttribute('data-state', 'offline'));

    show({ autoFill: false, refillSignal: 1 });
    act(() => draft().setContent('离线时后写的正文'));
    expect(api.proposeMetadata).not.toHaveBeenCalled();

    api.getHealth.mockResolvedValue(hostReady);
    await act(async () => { await client.refetchQueries({ queryKey: ['host-agent'] }); });
    await waitFor(() => expect(capsule()).toHaveAttribute('data-state', 'ready'));
    expect(api.proposeMetadata).toHaveBeenCalledTimes(0);
  });

  it('drops looked-up weather when the place changes and asks again only when asked', async () => {
    draft().fillMetadata({ location: '拉各斯', weather: '晴' });
    renderPanel();
    vi.useFakeTimers();
    fireEvent.change(field('location'), { target: { value: '上海' } });
    expect(field('weather')).toHaveValue('');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(api.getWeather).not.toHaveBeenCalled();

    fireEvent.click(queryWeather());
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(api.getWeather).toHaveBeenCalledTimes(1);
    expect(api.getWeather).toHaveBeenCalledWith('上海', draft().metadata.date, expect.any(String));
    expect(field('weather')).toHaveValue('小雨');
  });

  it('drops looked-up weather when only the date changes, without asking again', async () => {
    draft().fillMetadata({ location: '拉各斯', weather: '晴' });
    renderPanel();
    vi.useFakeTimers();
    fireEvent.change(field('date'), { target: { value: '2026-05-05' } });
    expect(field('weather')).toHaveValue('');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(api.getWeather).not.toHaveBeenCalled();
  });

  it('never looks up weather for a city typed by hand', async () => {
    draft().updateMetadata({ location: '拉各斯', weather: '热得睡不着' });
    renderPanel();
    vi.useFakeTimers();
    fireEvent.change(field('location'), { target: { value: '上海' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(field('weather')).toHaveValue('热得睡不着');
    expect(api.getWeather).not.toHaveBeenCalled();
  });

  it('lets separators and spaces be typed in tags', () => {
    renderPanel();
    let typed = '';
    for (const character of 'New York、早餐, ') {
      typed += character;
      fireEvent.change(field('tags'), { target: { value: typed } });
      expect(field('tags')).toHaveValue(typed);
    }
    expect(draft().metadata.tags).toEqual(['New York', '早餐']);
  });

  it('keeps a person or mood that was typed but never confirmed', () => {
    renderPanel();
    fireEvent.change(field('person'), { target: { value: '苏晴、周南' } });
    fireEvent.blur(field('person'));
    fireEvent.change(field('mood'), { target: { value: '平静' } });
    fireEvent.blur(field('mood'));
    expect(draft().metadata).toMatchObject({ people: ['苏晴', '周南'], moods: ['平静'] });
    expect(field('person')).toHaveValue('');
  });
});
