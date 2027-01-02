import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useLocationWeatherAutofill } from '@/hooks/editor/useLocationWeatherAutofill';
import type { JournalMetadata } from '@/stores/journal-draft';

const api = vi.hoisted(() => ({
  getWeather: vi.fn(),
  getGeocode: vi.fn(),
  getIpGeocode: vi.fn(),
}));

vi.mock('@/lib/api-client', () => ({ dashboardAPI: api }));
vi.mock('@/hooks/useGeolocation', () => ({
  useGeolocation: () => ({ detect: vi.fn().mockResolvedValue(null) }),
}));

const metadata: JournalMetadata = {
  title: '',
  date: '2026-05-05',
  topics: [],
  moods: [],
  people: [],
  location: 'Hangzhou',
  weather: '',
  project: '',
};

const t = (key: string) => key;

function renderAutofill(value: JournalMetadata, fill = vi.fn(), onUpdate = vi.fn()) {
  return renderHook(
    ({ current }) => useLocationWeatherAutofill({
      metadata: current,
      filled: null,
      fieldScope: 'full',
      fill,
      onUpdate,
      t,
      lang: 'zh',
    }),
    { initialProps: { current: value } },
  );
}

describe('useLocationWeatherAutofill race guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('drops a weather response when the date changed while it was in flight', async () => {
    let resolveWeather!: (value: string) => void;
    api.getWeather.mockImplementation(() => new Promise<string>((resolve) => {
      resolveWeather = resolve;
    }));
    const fill = vi.fn();
    const { result, rerender } = renderAutofill(metadata, fill);

    act(() => {
      void result.current.queryWeatherForLocation('Hangzhou');
    });
    expect(api.getWeather).toHaveBeenCalledWith('Hangzhou', '2026-05-05', 'zh');

    rerender({ current: { ...metadata, date: '2026-05-06' } });
    await act(async () => {
      resolveWeather('小雨');
      await Promise.resolve();
    });

    expect(fill).not.toHaveBeenCalled();
    expect(result.current.weatherStatus).toBeNull();
    expect(result.current.isResolvingWeather).toBe(false);
  });

  it('keeps manually edited weather when a pending lookup resolves afterwards', async () => {
    let resolveWeather!: (value: string) => void;
    api.getWeather.mockImplementation(() => new Promise<string>((resolve) => {
      resolveWeather = resolve;
    }));
    const fill = vi.fn();
    const onUpdate = vi.fn();
    const { result } = renderAutofill(metadata, fill, onUpdate);

    act(() => {
      void result.current.queryWeatherForLocation('Hangzhou');
    });
    act(() => {
      result.current.handleWeatherEdit('阴，20℃');
    });
    expect(onUpdate).toHaveBeenCalledWith({ weather: '阴，20℃' });

    await act(async () => {
      resolveWeather('小雨');
      await Promise.resolve();
    });

    expect(fill).not.toHaveBeenCalled();
    expect(result.current.weatherStatus).toBeNull();
  });

  it('fills weather for the same place and day when untouched', async () => {
    api.getWeather.mockResolvedValue('小雨');
    const fill = vi.fn();
    const { result } = renderAutofill(metadata, fill);

    await act(async () => {
      await result.current.queryWeatherForLocation('Hangzhou');
    });

    expect(fill).toHaveBeenCalledWith({ weather: '小雨' });
    expect(result.current.weatherStatus).toBe('weatherReady');
    expect(result.current.isResolvingWeather).toBe(false);
  });
});
