import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractFallbackHighlightTerms,
  formatDate,
  formatWeather,
  getTopicName,
  getWeatherIcon,
  normalizeDiagnosticIssues,
  parseLocalDate,
  splitHighlightSegments,
} from './formatters';

describe('formatDate bare calendar dates (YYYY-MM-DD)', () => {
  beforeEach(() => {
    // 2026-12-23 11:30 local time
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 23, 11, 30, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns 今天/Today for a bare date saved the same calendar day (no relative hours)', () => {
    // Regression: a journal saved at 11:30 with date "2026-12-23" (local midnight
    // anchor) used to display "11小时前" instead of "今天".
    expect(formatDate('2026-12-23', 'zh')).toBe('今天');
    expect(formatDate('2026-12-23', 'en')).toBe('Today');
  });

  it('returns 昨天/Yesterday for a bare date one calendar day ago', () => {
    expect(formatDate('2026-12-22', 'zh')).toBe('昨天');
    expect(formatDate('2026-12-22', 'en')).toBe('Yesterday');
  });

  it('returns calendar-day counts for bare dates 2-6 days ago', () => {
    expect(formatDate('2026-12-21', 'zh')).toBe('2天前');
    expect(formatDate('2026-12-21', 'en')).toBe('2d ago');
    expect(formatDate('2026-12-17', 'zh')).toBe('6天前');
    expect(formatDate('2026-12-17', 'en')).toBe('6d ago');
  });

  it('falls back to absolute month/day format for bare dates a week or more ago', () => {
    expect(formatDate('2026-12-13', 'zh')).toBe('12月13日');
    expect(formatDate('2026-12-13', 'en')).toBe('Dec 13');
    expect(formatDate('2025-01-05', 'zh')).toBe('2025年1月5日');
    expect(formatDate('2025-01-05', 'en')).toMatch(/Jan 5, 2025|Jan 5 2025/);
  });

  it('never reports negative or fractional-day relative text for bare future dates', () => {
    expect(formatDate('2026-12-24', 'zh')).toBe('12月24日');
    expect(formatDate('2026-12-24', 'en')).toBe('Dec 24');
  });
});

describe('formatDate full timestamps keep relative minutes/hours', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 23, 11, 30, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns relative minutes for a timestamp a few minutes old', () => {
    expect(formatDate('2026-12-23T11:25:00', 'zh')).toBe('5分钟前');
    expect(formatDate('2026-12-23T11:25:00', 'en')).toBe('5m ago');
  });

  it('returns relative hours for a timestamp hours old (still the same day)', () => {
    expect(formatDate('2026-12-23T09:30:00', 'zh')).toBe('2小时前');
    expect(formatDate('2026-12-23T09:30:00', 'en')).toBe('2h ago');
  });

  it('returns 刚刚/Just now for a timestamp less than a minute old', () => {
    expect(formatDate('2026-12-23T11:29:30', 'zh')).toBe('刚刚');
    expect(formatDate('2026-12-23T11:29:30', 'en')).toBe('Just now');
  });

  it('keeps calendar-day wording for timestamps beyond 24h', () => {
    expect(formatDate('2026-12-22T09:00:00', 'zh')).toBe('昨天');
    expect(formatDate('2026-12-19T09:00:00', 'en')).toBe('4d ago');
  });
});

describe('parseLocalDate', () => {
  it('anchors bare YYYY-MM-DD dates at local midnight, not UTC', () => {
    const d = parseLocalDate('2026-12-23');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(23);
    expect(d.getHours()).toBe(0);
  });

  it('passes Date instances through unchanged', () => {
    const now = new Date(2026, 5, 1, 8, 0, 0);
    expect(parseLocalDate(now)).toBe(now);
  });
});


describe('getTopicName', () => {
  it.each([
    ['work', 'Work'],
    ['learn', 'Learning'],
    ['health', 'Health'],
    ['relation', 'Relationships'],
    ['think', 'Reflection'],
    ['create', 'Creation'],
    ['life', 'Daily Life'],
    ['travel', 'Travel'],
    ['read', 'Reading'],
    ['inspiration', 'Inspiration'],
  ])('localizes canonical topic %s in English', (topic, expected) => {
    expect(getTopicName(topic, 'en')).toBe(expected);
  });

  it('localizes Chinese aliases in English and preserves existing Chinese labels', () => {
    expect(getTopicName('人间', 'en')).toBe('Relationships');
    expect(getTopicName('生活', 'en')).toBe('Daily Life');
    expect(getTopicName('工作', 'zh')).toBe('工作');
    expect(getTopicName('思考', 'zh')).toBe('思考');
  });

  it('preserves unknown topic labels', () => {
    expect(getTopicName('custom-topic', 'en')).toBe('custom-topic');
  });
});

describe('formatWeather', () => {
  it.each([
    ['Clear', '晴朗'],
    ['Mainly clear', '少云'],
    ['Partly cloudy', '多云'],
    ['Overcast', '阴'],
    ['Fog', '雾'],
    ['Depositing rime fog', '雾凇'],
    ['Light drizzle', '毛毛雨'],
    ['Drizzle', '毛毛雨'],
    ['Dense drizzle', '细雨'],
    ['Light freezing drizzle', '冻毛毛雨'],
    ['Freezing drizzle', '冻雨'],
    ['Light rain', '小雨'],
    ['Rain', '中雨'],
    ['Heavy rain', '大雨'],
    ['Light freezing rain', '冻雨'],
    ['Freezing rain', '冻雨'],
    ['Light snow', '小雪'],
    ['Snow', '中雪'],
    ['Heavy snow', '大雪'],
    ['Snow grains', '雪粒'],
    ['Light rain showers', '阵雨'],
    ['Rain showers', '阵雨'],
    ['Heavy rain showers', '强阵雨'],
    ['Light snow showers', '阵雪'],
    ['Snow showers', '阵雪'],
    ['Thunderstorm', '雷阵雨'],
    ['Thunderstorm with hail', '雷阵雨伴冰雹'],
    ['Sunny', '晴'],
    ['Cloudy', '多云'],
    ['Rainy', '雨'],
    ['Snowy', '雪'],
    ['Windy', '大风'],
  ])('localizes %s to Chinese', (weather, expected) => {
    expect(formatWeather(weather, 'zh')).toBe(expected);
  });

  it('localizes backend ℃ ranges and ASCII °C/°F suffixes case-insensitively', () => {
    expect(formatWeather('Overcast, 4℃-10℃', 'zh')).toBe('阴, 4℃-10℃');
    expect(formatWeather('Clear, 18℃-27℃', 'zh')).toBe('晴朗, 18℃-27℃');
    expect(formatWeather('Partly cloudy, -5℃-2℃', 'zh')).toBe('多云, -5℃-2℃');
    expect(formatWeather('Clear 18°C-27°C', 'zh')).toBe('晴朗 18°C-27°C');
    expect(formatWeather('Clear, 18-27℃', 'zh')).toBe('晴朗, 18-27℃');
    expect(formatWeather('overcast 18°C', 'zh')).toBe('阴 18°C');
    expect(formatWeather('Partly cloudy, 22°C', 'zh')).toBe('多云, 22°C');
    expect(formatWeather('Clear -3.5 °F', 'zh')).toBe('晴朗 -3.5 °F');
    expect(formatWeather('  Sunny  ', 'zh')).toBe('晴');
  });

  it('localizes stored Chinese labels and ℃ ranges to English', () => {
    expect(formatWeather('阴, 4℃-10℃', 'en')).toBe('Overcast, 4℃-10℃');
    expect(formatWeather('晴朗, 18℃-27℃', 'en')).toBe('Clear, 18℃-27℃');
    expect(formatWeather('毛毛雨, 4℃-10℃', 'en')).toBe('Drizzle, 4℃-10℃');
    expect(formatWeather('细雨', 'en')).toBe('Dense drizzle');
    expect(formatWeather('阴 18°C', 'en')).toBe('Overcast 18°C');
    expect(formatWeather('多云, 22°C', 'en')).toBe('Partly cloudy, 22°C');
    expect(formatWeather('大雨', 'en')).toBe('Heavy rain');
  });

  it('returns empty and trimmed unknown custom values untouched', () => {
    expect(formatWeather(null)).toBe('');
    expect(formatWeather(undefined, 'en')).toBe('');
    expect(formatWeather('   ', 'zh')).toBe('');
    expect(formatWeather('Overcast with a seaside breeze', 'zh')).toBe('Overcast with a seaside breeze');
    expect(formatWeather('Clear morning walk', 'zh')).toBe('Clear morning walk');
    expect(formatWeather('  Custom breeze  ', 'en')).toBe('Custom breeze');
  });
});

describe('extractFallbackHighlightTerms', () => {
  it('strips quotes and omits boolean operators and negated terms', () => {
    expect(extractFallbackHighlightTerms('散步 NOT 下雨')).toEqual(['散步']);
    expect(extractFallbackHighlightTerms('"morning walk" AND river NOT "heavy rain" OR park')).toEqual([
      'morning walk',
      'river',
      'park',
    ]);
    expect(extractFallbackHighlightTerms('Do not forget')).toEqual(['Do', 'not', 'forget']);
  });
});

describe('normalizeDiagnosticIssues', () => {
  it('formats both string and structured diagnostic issue records', () => {
    expect(
      normalizeDiagnosticIssues([
        'plain issue',
        { message: 'Structured issue' },
        { type: 'stale_cache' },
      ]),
    ).toEqual(['plain issue', 'Structured issue', 'stale_cache']);
  });
});

describe('splitHighlightSegments', () => {
  it('matches case-insensitively, deduplicates terms, and ignores one-letter Latin noise', () => {
    expect(splitHighlightSegments('SkyVision met SKYVISION Africa', ['skyvision', 'a', 'SkyVision'])).toEqual([
      { text: 'SkyVision', matched: true },
      { text: ' met ', matched: false },
      { text: 'SKYVISION', matched: true },
      { text: ' Africa', matched: false },
    ]);
  });

  it('allows single-character CJK terms', () => {
    expect(splitHighlightSegments('河边散步', ['河'])).toEqual([
      { text: '河', matched: true },
      { text: '边散步', matched: false },
    ]);
  });

  it('prefers longer terms and escapes regular-expression metacharacters', () => {
    expect(splitHighlightSegments('a+b [draft]', ['a', 'a+b', '[draft]'])).toEqual([
      { text: 'a+b', matched: true },
      { text: ' ', matched: false },
      { text: '[draft]', matched: true },
    ]);
  });

  it('returns the original text when no usable term matches', () => {
    expect(splitHighlightSegments('plain text', [])).toEqual([{ text: 'plain text', matched: false }]);
    expect(splitHighlightSegments('plain text', ['missing'])).toEqual([{ text: 'plain text', matched: false }]);
    expect(splitHighlightSegments('', ['text'])).toEqual([]);
  });
});

describe('getWeatherIcon', () => {
  it.each([
    ['Clear', 'sunny'],
    ['Sunny 18°C', 'sunny'],
    ['晴朗', 'sunny'],
    ['晴，微风', 'sunny'],
    ['Partly cloudy', 'partly_cloudy_day'],
    ['Mainly clear', 'partly_cloudy_day'],
    ['晴间多云', 'partly_cloudy_day'],
    ['少云', 'partly_cloudy_day'],
    ['Overcast', 'cloud'],
    ['阴', 'cloud'],
    ['Light drizzle', 'rainy'],
    ['Rain showers', 'rainy'],
    ['小雨', 'rainy'],
    ['Snow showers', 'weather_snowy'],
    ['雨夹雪', 'weather_snowy'],
    ['Depositing rime fog', 'foggy'],
    ['雾凇', 'foggy'],
    ['Thunderstorm with hail', 'thunderstorm'],
    ['雷阵雨', 'thunderstorm'],
    ['Windy', 'air'],
    ['大风', 'air'],
    ['Cloudy', 'cloud'],
    ['???', 'cloud'],
    ['', 'cloud'],
    [null, 'cloud'],
    [undefined, 'cloud'],
  ])('maps %s to %s', (weather, icon) => {
    expect(getWeatherIcon(weather)).toBe(icon);
  });
});
