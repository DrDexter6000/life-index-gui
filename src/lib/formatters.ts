/**
 * Date formatters for Life Index GUI
 * Uses BIS design language
 */

import weatherLabels from './weather-labels.json';

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parse a date string or Date in local calendar time.
 * Bare ``YYYY-MM-DD`` dates are parsed as local midnight rather than UTC
 * so negative UTC offsets never shift the displayed day backward.
 */
export function parseLocalDate(date: string | Date): Date {
  if (date instanceof Date) return date;
  const trimmed = date.trim();
  const match = ISO_DATE_ONLY_RE.exec(trimmed);
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  return new Date(trimmed);
}

/** Local-midnight timestamp anchor so calendar-day math survives DST boundaries. */
function startOfDayMs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Whole calendar days from `d` to `now` in local time (0 = same calendar day). */
function calendarDaysAgo(d: Date, now: Date): number {
  return Math.round((startOfDayMs(now) - startOfDayMs(d)) / 86400000);
}

export function formatDate(date: string | Date, lang: 'zh' | 'en' = 'zh'): string {
  const d = parseLocalDate(date);
  if (Number.isNaN(d.getTime())) return typeof date === 'string' ? date : '';
  const now = new Date();

  // Bare `YYYY-MM-DD` strings carry no time-of-day: relative minutes/hours are
  // meaningless for them (a journal saved 3 seconds ago would show "11小时前"
  // because parseLocalDate anchors bare dates at local midnight). Compare
  // calendar days instead, then fall through to the absolute formats.
  if (typeof date === 'string' && ISO_DATE_ONLY_RE.test(date.trim())) {
    const diffDays = calendarDaysAgo(d, now);
    if (diffDays === 0) return lang === 'en' ? 'Today' : '今天';
    if (diffDays === 1) return lang === 'en' ? 'Yesterday' : '昨天';
    if (diffDays > 1 && diffDays < 7) {
      return lang === 'en' ? `${diffDays}d ago` : `${diffDays}天前`;
    }
    if (d.getFullYear() === now.getFullYear()) {
      return lang === 'en'
        ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : `${d.getMonth() + 1}月${d.getDate()}日`;
    }
    return lang === 'en'
      ? d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
      : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  }

  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (lang === 'en') {
    if (diffMs >= 0 && diffMins < 1) return 'Just now';
    if (diffMs >= 0 && diffHours < 1) return `${diffMins}m ago`;
    if (diffMs >= 0 && diffDays < 1) return `${diffHours}h ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays > 1 && diffDays < 7) return `${diffDays}d ago`;
    return d.toLocaleDateString('en-US', {
      year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }

  // Within last minute
  if (diffMs >= 0 && diffMins < 1) {
    return '刚刚';
  }

  // Within last hour
  if (diffMs >= 0 && diffHours < 1) {
    return `${diffMins}分钟前`;
  }

  // Within last 24 hours
  if (diffMs >= 0 && diffDays < 1) {
    return `${diffHours}小时前`;
  }

  // Yesterday
  if (diffDays === 1) {
    return '昨天';
  }

  // Within last 7 days
  if (diffDays > 1 && diffDays < 7) {
    return `${diffDays}天前`;
  }

  // Same year
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }

  // Different year
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatDateTime(date: string | Date, lang: 'zh' | 'en' = 'zh'): string {
  const d = parseLocalDate(date);
  const hours = d.getHours().toString().padStart(2, '0');
  const minutes = d.getMinutes().toString().padStart(2, '0');
  return `${formatDate(date, lang)} ${hours}:${minutes}`;
}

const MONTH_ABBR = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function formatDateShort(date: string | Date): string {
  const d = parseLocalDate(date);
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const day = d.getDate().toString().padStart(2, '0');
  return `${month}月${day}日`;
}

export function formatDateParts(date: string | Date): { monthAbbr: string; dayNum: string; year: number } {
  const d = parseLocalDate(date);
  return {
    monthAbbr: MONTH_ABBR[d.getMonth()] ?? '',
    dayNum: d.getDate().toString().padStart(2, '0'),
    year: d.getFullYear(),
  };
}

export function formatDateISO(date: string | Date): string {
  const d = parseLocalDate(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Number formatters
 */
export function formatNumber(num: number): string {
  if (num >= 1000000) {
    return `${(num / 1000000).toFixed(1)}M`;
  }
  if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}k`;
  }
  return num.toString();
}

export function formatWordCount(count: number, lang: 'zh' | 'en' = 'zh'): string {
  if (lang === 'en') {
    if (count === 0) return '0 words';
    if (count < 1000) return `${count} words`;
    return `${(count / 1000).toFixed(1)}k words`;
  }
  if (count === 0) return '0字';
  if (count < 1000) return `${count}字`;
  return `${(count / 1000).toFixed(1)}k字`;
}

/**
 * Mood formatters - BIS naming
 */
export type MoodType = 'gold' | 'cyan' | 'coral';

export interface MoodConfig {
  label: string;
  color: MoodType;
  emoji: string;
}

export const MOOD_MAP: Record<string, MoodConfig> = {
  'happy': { label: '愉悦', color: 'gold', emoji: '😊' },
  'excited': { label: '兴奋', color: 'gold', emoji: '🎉' },
  'content': { label: '惬意', color: 'gold', emoji: '☕' },
  'calm': { label: '平静', color: 'cyan', emoji: '🌊' },
  'focused': { label: '专注', color: 'cyan', emoji: '🎯' },
  'curious': { label: '好奇', color: 'cyan', emoji: '🔍' },
  'anxious': { label: '焦虑', color: 'coral', emoji: '😰' },
  'sad': { label: '低落', color: 'coral', emoji: '😢' },
  'tired': { label: '疲惫', color: 'coral', emoji: '😴' },
  'grateful': { label: '感恩', color: 'gold', emoji: '🙏' },
  'inspired': { label: '灵感', color: 'cyan', emoji: '💡' },
  'nostalgic': { label: '回望', color: 'coral', emoji: '🌙' },
};

export function getMoodConfig(mood: string): MoodConfig {
  return MOOD_MAP[mood] || { label: mood, color: 'cyan', emoji: '✨' };
}

export function formatMood(mood: string): string {
  const config = getMoodConfig(mood);
  return `${config.emoji} ${config.label}`;
}

/**
 * Topic formatters
 */
/** Topic display names — canonical English key → Chinese name (SSOT) */
export const TOPIC_NAMES: Record<string, string> = {
  'work': '工事',
  'learn': '求知',
  'health': '养生',
  'relation': '人间',
  'think': '沉思',
  'create': '造物',
  'life': '日常',
  'travel': '行旅',
  'read': '阅读',
  'inspiration': '灵感',
};

export const TOPIC_NAMES_EN: Record<string, string> = {
  'work': 'Work',
  '工事': 'Work',
  '工作': 'Work',
  'learn': 'Learning',
  '求知': 'Learning',
  '学习': 'Learning',
  'health': 'Health',
  '养生': 'Health',
  '健康': 'Health',
  'relation': 'Relationships',
  '人间': 'Relationships',
  '关系': 'Relationships',
  'think': 'Reflection',
  '沉思': 'Reflection',
  '思考': 'Reflection',
  'create': 'Creation',
  '造物': 'Creation',
  '创造': 'Creation',
  'life': 'Daily Life',
  '日常': 'Daily Life',
  '生活': 'Daily Life',
  'travel': 'Travel',
  '行旅': 'Travel',
  '旅行': 'Travel',
  'read': 'Reading',
  '阅读': 'Reading',
  'inspiration': 'Inspiration',
  '灵感': 'Inspiration',
};

/** Topic color mapping — supports both English and Chinese keys */
export const TOPIC_COLORS: Record<string, string> = {
  'work': 'gold', '工事': 'gold', '工作': 'gold',
  'learn': 'cyan', '求知': 'cyan', '学习': 'cyan',
  'health': 'coral', '养生': 'coral', '健康': 'coral',
  'relation': 'coral', '人间': 'coral', '关系': 'coral',
  'think': 'cyan', '沉思': 'cyan', '思考': 'cyan',
  'create': 'gold', '造物': 'gold', '创造': 'gold',
  'life': 'gold', '日常': 'gold', '生活': 'gold',
  'travel': 'cyan', '行旅': 'cyan', '旅行': 'cyan',
  'read': 'cyan', '阅读': 'cyan',
  'inspiration': 'gold', '灵感': 'gold',
};

export function getTopicColor(topic: string): string {
  const normalized = topic.trim().toLowerCase();
  return TOPIC_COLORS[normalized] || TOPIC_COLORS[topic] || 'cyan';
}

export function getTopicName(topic: string, lang: 'zh' | 'en' = 'zh'): string {
  const normalized = topic.trim().toLowerCase();
  const names = lang === 'en' ? TOPIC_NAMES_EN : TOPIC_NAMES;
  return names[normalized] || names[topic] || topic;
}

const WEATHER_EN_TO_ZH: ReadonlyArray<readonly [string, string]> = Object.entries(
  weatherLabels.enToZh,
).sort((a, b) => b[0].length - a[0].length);

const WEATHER_ZH_TO_EN: ReadonlyArray<readonly [string, string]> = Object.entries(
  weatherLabels.zhToEn,
).sort((a, b) => b[0].length - a[0].length);

const WEATHER_TEMP_NUM = String.raw`[-+]?\d+(?:\.\d+)?`;
const WEATHER_TEMP_UNIT = String.raw`(?:°\s*[CF]|[℃℉])`;
const WEATHER_TEMP_SUFFIX = String.raw`\s*[,，:：]?\s*(?:${WEATHER_TEMP_NUM}\s*${WEATHER_TEMP_UNIT}(?:\s*[-–—~/]\s*${WEATHER_TEMP_NUM}\s*${WEATHER_TEMP_UNIT}?)?|${WEATHER_TEMP_NUM}\s*[-–—~/]\s*${WEATHER_TEMP_NUM}\s*${WEATHER_TEMP_UNIT})`;

export function formatWeather(weather: string | null | undefined, lang: 'zh' | 'en' = 'zh'): string {
  if (!weather) return '';
  const trimmed = weather.trim();
  if (!trimmed) return '';
  const pairs = lang === 'en' ? WEATHER_ZH_TO_EN : WEATHER_EN_TO_ZH;
  for (const [source, localized] of pairs) {
    const match = new RegExp(`^${escapeRegex(source)}(${WEATHER_TEMP_SUFFIX})?$`, 'i').exec(trimmed);
    if (match) return `${localized}${match[1] ?? ''}`;
  }
  return trimmed;
}

/** First match wins: 雷阵雨 is a thunderstorm, 晴间多云 is partly cloudy, 晴，微风 is sunny. */
const WEATHER_ICONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/thunder|雷/i, 'thunderstorm'],
  [/snow|雪/i, 'weather_snowy'],
  [/rain|drizzle|shower|雨/i, 'rainy'],
  [/fog|雾/i, 'foggy'],
  [/partly|mainly clear|多云|少云/i, 'partly_cloudy_day'],
  [/overcast|阴/i, 'cloud'],
  [/clear|sunny|晴/i, 'sunny'],
  [/wind|风/i, 'air'],
];

/** Material Symbols name for a stored weather text, in either language. */
export function getWeatherIcon(weather?: string | null): string {
  const text = weather?.trim() ?? '';
  return WEATHER_ICONS.find(([pattern]) => pattern.test(text))?.[1] ?? 'cloud';
}

/**
 * BIS text helpers
 */
export function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 9) return '早安';
  if (hour < 12) return '上午好';
  if (hour < 14) return '午安';
  if (hour < 18) return '下午好';
  return '晚上好';
}

export function getWelcomeMessage(): string {
  return 'Welcome back, Deep Diver';
}

/**
 * Search result highlighting
 */
export interface HighlightSegment {
  text: string;
  matched: boolean;
}

const BOOLEAN_QUERY_OPERATORS = new Set(['AND', 'OR', 'NOT']);
const FALLBACK_QUERY_TOKEN_RE = /"([^"]+)"|“([^”]+)”|(\S+)/g;

/**
 * Extract positive highlight terms from a raw search box string ONLY as a
 * fallback when the CLI did not provide authoritative ``matched_wordings``
 * (for example CLI 2.0.0). Strips quotes, skips uppercase boolean operators
 * (AND/OR/NOT), and skips the term negated by NOT.
 */
export function extractFallbackHighlightTerms(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const terms: string[] = [];
  let negateNext = false;
  for (const match of trimmed.matchAll(FALLBACK_QUERY_TOKEN_RE)) {
    const quoted = match[1] ?? match[2];
    const token = (quoted ?? match[3] ?? '').trim();
    if (!token) continue;
    if (quoted === undefined && BOOLEAN_QUERY_OPERATORS.has(token)) {
      if (token === 'NOT') negateNext = true;
      continue;
    }
    if (negateNext) {
      negateNext = false;
      continue;
    }
    terms.push(token);
  }
  return terms;
}

export function splitHighlightSegments(text: string, terms: string[]): HighlightSegment[] {
  if (!text) return [];
  const seen = new Set<string>();
  const normalizedTerms = terms
    .map((term) => term.trim())
    .filter((term) => term.length >= 2 || /[\u3400-\u9fff\uf900-\ufaff]/.test(term))
    .filter((term) => {
      const key = term.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.length - a.length);
  if (normalizedTerms.length === 0) return [{ text, matched: false }];

  const regex = new RegExp(normalizedTerms.map(escapeRegex).join('|'), 'giu');
  const segments: HighlightSegment[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    const index = match.index ?? 0;
    if (index > lastIndex) segments.push({ text: text.slice(lastIndex, index), matched: false });
    segments.push({ text: match[0], matched: true });
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) segments.push({ text: text.slice(lastIndex), matched: false });
  return segments.length > 0 ? segments : [{ text, matched: false }];
}

/**
 * Normalize raw CLI/maintenance diagnostic issue payloads into readable strings.
 */
export function normalizeDiagnosticIssues(
  issues: Array<string | Record<string, unknown>> | undefined,
): string[] {
  if (!issues) return [];
  return issues.map((issue) => {
    if (typeof issue === 'string') return issue;
    const message = issue.message ?? issue.type ?? issue.name ?? JSON.stringify(issue);
    return String(message);
  });
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
