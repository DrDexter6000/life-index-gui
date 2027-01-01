import { describe, expect, it } from 'vitest';
import {
  buildEntryHref,
  formatLocalIsoTimestamp,
  normalizeBriefView,
  normalizeDigestListItem,
  normalizeMediaInspect,
  normalizeReaderDigest,
  normalizeReaderJournal,
  normalizeSearchEntry,
  parseJournalRouteLocator,
  resolveBacklinksState,
  toJournalRouteId,
  toJournalStoreSubpath,
} from './v1-contract';

describe('v1-contract SSOT helpers', () => {
  it('formats local ISO timestamps with explicit timezone offset', () => {
    const iso = formatLocalIsoTimestamp(new Date(2026, 11, 22, 15, 30, 45));
    expect(iso).toMatch(/^2026-12-22T15:30:45[+-]\d{2}:\d{2}$/);
  });

  it('normalizes rel_path and 32-hex id locators cleanly without losing entry kind routing', () => {
    expect(toJournalStoreSubpath('Journals/2026/12/life-index_2026-12-21_001.md')).toBe(
      '2026/12/life-index_2026-12-21_001',
    );
    expect(toJournalRouteId({ rel_path: 'Journals/2026/12/life-index_2026-12-21_001.md' })).toBe(
      '2026/12/life-index_2026-12-21_001',
    );
    expect(parseJournalRouteLocator('2026/12/life-index_2026-12-21_001')).toEqual({
      kind: 'entry',
      rel_path: 'Journals/2026/12/life-index_2026-12-21_001.md',
    });
    expect(parseJournalRouteLocator('8f14e45fceea167a5a36dedd4bea2543')).toEqual({
      kind: 'entry',
      entry_id: '8f14e45fceea167a5a36dedd4bea2543',
    });
    expect(parseJournalRouteLocator('digest/2026-12-21')).toEqual({
      kind: 'digest',
      date: '2026-12-21',
    });
    expect(buildEntryHref({ rel_path: 'Journals/2026/12/digest_2026-12-21.md' })).toBe(
      '/journal/digest/2026-12-21?kind=digest&date=2026-12-21',
    );
  });

  it('enforces strict 3-state backlinks without coercing null/index_missing to empty', () => {
    expect(resolveBacklinksState(null, 'index_missing', 'missing')).toEqual({
      status: 'unindexed',
      items: [],
    });
    expect(resolveBacklinksState([], 'empty', 'ok')).toEqual({
      status: 'empty',
      items: [],
    });
    const linked = resolveBacklinksState(
      ['Journals/2026/12/digest_2026-12-21.md', 'Journals/2026/12/life-index_2026-12-22_001.md'],
      'linked',
      'ok',
    );
    expect(linked.status).toBe('resolved');
    expect(linked.items).toHaveLength(2);
    expect(linked.items[0].entryKind).toBe('digest');
    expect(linked.items[1].entryKind).toBe('journal');

    // Prefer native 4-field CLI backlinked_by_items (including digest source with display_label: null)
    const nativeItems = resolveBacklinksState(
      ['Journals/2026/12/digest_2026-12-21.md', 'Journals/2026/12/life-index_2026-12-22_001.md'],
      'linked',
      'ok',
      [
        {
          rel_path: 'Journals/2026/12/digest_2026-12-21.md',
          display_label: null,
          date: '2026-12-21',
          entry_kind: 'digest',
        },
        {
          rel_path: 'Journals/2026/12/life-index_2026-12-22_001.md',
          display_label: '次日回顾',
          date: '2026-12-22',
          entry_kind: 'journal',
        },
      ],
    );
    expect(nativeItems.status).toBe('resolved');
    expect(nativeItems.items[0]).toMatchObject({
      id: 'digest/2026-12-21',
      title: 'Digest · 2026-12-21',
      entryKind: 'digest',
    });
    expect(nativeItems.items[1]).toMatchObject({
      id: '2026/12/life-index_2026-12-22_001',
      title: '次日回顾',
      entryKind: 'journal',
    });

    const listedDigest = normalizeDigestListItem({
      digest_id: 'c1c596a6a95144de8fce6677f7bfc5f0',
      rel_path: 'Journals/2026/04/digest_2026-04-01.md',
      date: '2026-04-01',
      display_label: '四月一日摘要',
      excerpt: '西湖晨跑与光影集讨论。',
      abstract: '西湖晨跑与光影集讨论。',
    });
    expect(listedDigest).toMatchObject({
      id: 'digest/2026-04-01',
      relPath: 'Journals/2026/04/digest_2026-04-01.md',
      title: '四月一日摘要',
      date: '2026-04-01',
      excerpt: '西湖晨跑与光影集讨论。',
      entryKind: 'digest',
    });
  });

  it('normalizes m16.journal.v1 and m16.digest.v1 payloads additively', () => {
    const journal = normalizeReaderJournal({
      id: 'abc123',
      rel_path: 'Journals/2026/12/life-index_2026-12-21_001.md',
      entry_kind: 'fragment',
      content: '今天在西湖边散步',
      metadata: {
        date: '2026-12-21',
        location: 'Hangzhou',
        weather: '晴',
        topic: ['life'],
      },
      backlinked_by: null,
      backlink_state: 'index_missing',
      relation_index_status: 'missing',
    });
    expect(journal.entryKind).toBe('fragment');
    expect(journal.relPath).toBe('Journals/2026/12/life-index_2026-12-21_001.md');
    expect(journal.backlinksStatus).toBe('unindexed');

    // Real CLI m16.digest.v1 payload (as returned by GET /api/v1/reader/digest after path scrubbing)
    const digest = normalizeReaderDigest({
      schema_version: 'm16.digest.v1',
      displayed_revision: 3,
      digest: {
        id: '3ae1e82833544486bc48ca64fe93a333',
        date: '2026-12-21',
        level: 'day',
        revision: 3,
        revisions_available: [1, 2, 3],
        rel_path: 'Journals/2026/12/digest_2026-12-21.md',
        file_sha256: 'deadbeef',
        day_boundary: '00:00',
        inputs: [
          {
            id: 'e74fe73ffc9842ea938e9c1126b5ca81',
            path: 'Journals/2026/12/life-index_2026-12-21_001.md',
            sha256: '9f41585e13cb011e388d51a8cfe08c87',
          },
        ],
        related_entries: ['Journals/2026/12/life-index_2026-12-20_001.md'],
        descriptive: {
          title: '西湖冬日摘要',
          abstract: '冬日散步总结',
          location: 'Hangzhou, China',
          weather: '晴 12°C',
          project: 'LifeIndex',
          topic: ['life'],
          mood: ['平静'],
          tags: ['散步'],
          people: ['Alice'],
        },
        body: '# 西湖冬日摘要\n\n整日汇总正文',
        parsed: true,
        problems: [],
        quotes: [],
        unchecked_markers: [],
      },
      backlinked_by: [
        {
          rel_path: 'Journals/2026/12/life-index_2026-12-22_001.md',
          title: '次日回顾',
          date: '2026-12-22',
          entry_kind: 'journal',
        },
      ],
      backlink_state: 'linked',
      relation_index_status: 'ok',
    });
    expect(digest.entryKind).toBe('digest');
    expect(digest.id).toBe('digest/2026-12-21');
    expect(digest.entryId).toBe('3ae1e82833544486bc48ca64fe93a333');
    expect(digest.relPath).toBe('Journals/2026/12/digest_2026-12-21.md');
    expect(digest.date).toBe('2026-12-21');
    expect(digest.title).toBe('西湖冬日摘要');
    expect(digest.abstract).toBe('冬日散步总结');
    expect(digest.content).toBe('# 西湖冬日摘要\n\n整日汇总正文');
    expect(digest.location).toBe('Hangzhou, China');
    expect(digest.weather).toBe('晴 12°C');
    expect(digest.project).toBe('LifeIndex');
    expect(digest.topics).toEqual(['life']);
    expect(digest.moods).toEqual(['平静']);
    expect(digest.tags).toEqual(['散步']);
    expect(digest.people).toEqual(['Alice']);
    expect(digest.digestRevision).toBe(3);
    expect(digest.digestFileSha256).toBe('deadbeef');
    expect(digest.sourceFragments).toEqual([
      {
        id: '2026/12/life-index_2026-12-21_001',
        relPath: 'Journals/2026/12/life-index_2026-12-21_001.md',
        title: 'life-index_2026-12-21_001',
        date: '2026-12-21',
        entryKind: undefined,
      },
    ]);
    expect(digest.relatedEntries).toEqual(['Journals/2026/12/life-index_2026-12-20_001.md']);
    expect(digest.backlinksStatus).toBe('resolved');
    expect(digest.backlinkedBy).toHaveLength(1);
    expect(digest.backlinkedBy[0].title).toBe('次日回顾');

    const minimalUnindexedDigest = normalizeReaderDigest({
      schema_version: 'm16.digest.v1',
      displayed_revision: 1,
      digest: {
        id: '11111111111111111111111111111111',
        date: '2026-12-22',
        revision: 1,
        rel_path: 'Journals/2026/12/digest_2026-12-22.md',
        file_sha256: 'cafebabe',
        inputs: [],
        related_entries: [],
        descriptive: {},
        body: 'Minimal body',
      },
      backlinked_by: null,
      backlink_state: 'index_missing',
      relation_index_status: 'missing',
    });
    expect(minimalUnindexedDigest.title).toBe('Digest · 2026-12-22');
    expect(minimalUnindexedDigest.content).toBe('Minimal body');
    expect(minimalUnindexedDigest.backlinksStatus).toBe('unindexed');
    expect(minimalUnindexedDigest.backlinkedBy).toEqual([]);
  });

  it('counts an entry the way the editor does: the body, without its title line', () => {
    const entry = normalizeReaderJournal({
      entry_kind: 'journal',
      rel_path: 'Journals/2026/12/life-index_2026-12-21_004.md',
      title: '光影集到货',
      content: '# 光影集到货\n\n拆开纸箱，用 TypeScript 记了 2 笔。',
      word_count: 15,
    } as unknown as Parameters<typeof normalizeReaderJournal>[0]);
    expect(entry.wordCount).toBe(10);
  });

  it('normalizes compact search entries, m18 inspect facts, and brief.v1 with incomplete sections', () => {
    const searchItem = normalizeSearchEntry({
      entry_kind: 'fragment',
      rel_path: 'Journals/2026/12/life-index_2026-12-21_001.md',
      title: '西湖碎片',
      date: '2026-12-21',
      snippet: '冬日<mark>西湖</mark>边散步，阳光很好',
    });
    expect(searchItem.id).toBe('2026/12/life-index_2026-12-21_001');
    expect(searchItem.entryKind).toBe('fragment');
    expect(searchItem.excerpt).toBe('冬日西湖边散步，阳光很好');

    // CLI v2.1.0 snippets are lossless (TOKENIZER_VERSION=3): the GUI no longer
    // strips spaces between CJK words or around CJK punctuation, because any space
    // left is the author's own. Only <mark>, the title heading and Markdown go.
    expect(normalizeSearchEntry({
      rel_path: 'Journals/2026/12/life-index_2026-12-21_001.md', date: '2026-12-21', title: 'T',
      snippet: '你好 <mark>世界</mark>，今天 很好',
    }).excerpt).toBe('你好 世界，今天 很好');
    expect(normalizeSearchEntry({
      rel_path: 'Journals/2026/12/life-index_2026-12-21_001.md', date: '2026-12-21', title: 'T',
      snippet: '清单 ：甲、乙 （丙）',
    }).excerpt).toBe('清单 ：甲、乙 （丙）');

    expect(normalizeSearchEntry({
      rel_path: 'Journals/2026/12/life-index_2026-12-21_002.md',
      title: 'T',
      date: '2026-12-21',
      snippet: '# 早晨 **重点** 见 `代码` 与 #标签',
    }).excerpt).toBe('早晨 重点 见 代码 与 #标签');

    // Current CLI snippets keep the author's lines and open with `# <title>`.
    const excerptOf = (title: string, snippet: string, abstract?: string) => normalizeSearchEntry({
      rel_path: 'Journals/2026/12/life-index_2026-12-21_003.md', date: '2026-12-21', title, snippet, abstract,
    }).excerpt;
    expect(excerptOf('光影集到货', '# <mark>光影集</mark>到货\n\n拆开纸箱，闻到油墨。\n## 下一步\n寄给朋友...'))
      .toBe('拆开纸箱，闻到油墨。 下一步 寄给朋友...');
    expect(excerptOf('别的标题', '# 自己的章节\n\n第一段')).toBe('自己的章节 第一段');
    // Tables read as plain words, also when the snippet stops inside the ruler row.
    expect(excerptOf('采购', '清单如下\n\n| 物品 | 数量 |\n| --- | :---: |\n| 牛奶 | 2 |')).toBe('清单如下 物品 数量 牛奶 2');
    expect(excerptOf('采购', '| 物品 | 数量 |\n| --- | ---...')).not.toMatch(/--|\|/);
    expect(excerptOf('采购', '| 物品 | 数量 |\n| -...')).toBe('物品 数量 ...');
    expect(excerptOf('采购', '上午\n\n---\n\n下午 2026-12-21')).toBe('上午 下午 2026-12-21');
    // Nothing but the title matched: fall back to the abstract.
    expect(excerptOf('光影集到货', '# <mark>光影集</mark>到货', '一句摘要')).toBe('一句摘要');

    const fragWithoutTitle = normalizeSearchEntry({
      entry_kind: 'fragment',
      rel_path: 'Journals/2026/12/life-index_2026-12-22_002.md',
      date: '2026-12-22',
      abstract: '在湖边散步后顺路买了一束桂花',
    });
    expect(fragWithoutTitle.title).toBe('在湖边散步后顺路买了一束桂花');
    expect(fragWithoutTitle.excerpt).toBe('');

    const inspect = normalizeMediaInspect({
      file: { filename: 'photo.heic', size: 2048, content_type: 'image/heic' },
      image: { width: 4032, height: 3024, format: 'HEIC' },
      exif: {
        has_exif: true,
        capture_time_iso: '2026-12-21T15:30:00+08:00',
        timezone_authority: 'exif_offset',
        camera_make: 'Apple',
        camera_model: 'iPhone 17 Pro',
        gps: { latitude: 30.25, longitude: 120.15, altitude: 12 },
      },
    });
    expect(inspect.hasExif).toBe(true);
    expect(inspect.cameraModel).toBe('iPhone 17 Pro');
    expect(inspect.gps?.latitude).toBe(30.25);

    const brief = normalizeBriefView({
      schema_version: 'brief.v1',
      incomplete_sections: ['recent_7_days'],
      calendar: { date: '2026-12-22' },
      digest_status: {
        ingested_today_count: 3,
        recently_touched: ['2026-12-21'],
        backlog_pending_dates: ['2026-12-20', '2026-12-21'],
        stale_dates: ['2026-12-19'],
        scan_complete: true,
        unreadable_paths: [],
      },
      recent_7_days: {
        items: [{ date: '2026-12-21', count: 2 }],
        scan_complete: false,
        unreadable_paths: ['Journals/2026/12/corrupt.md'],
      },
      on_this_day: {
        items: [
          {
            rel_path: 'Journals/2025/12/life-index_2025-12-22_001.md',
            title: '去年今日',
            date: '2025-12-22',
            entry_kind: 'journal',
          },
        ],
      },
    });
    expect(brief.onThisDay).toHaveLength(1);
    expect(brief.onThisDay[0].href).toBe('/journal/2025/12/life-index_2025-12-22_001');
    expect(brief.ingestedTodayCount).toBe(3);
    expect(brief.recentlyTouchedDigests).toEqual(['2026-12-21', '2026-12-20', '2026-12-19']);
    expect(brief.incompleteSections).toEqual(['recent_7_days']);
    expect(brief.unreadableCount).toBe(1);
    expect(brief.recent7DayDates.has('2026-12-21')).toBe(true);
  });

  it('normalizes CLI on_this_day.matches with path, display_label, abstract, and mood', () => {
    const brief = normalizeBriefView({
      schema_version: 'brief.v1',
      incomplete_sections: [],
      calendar: { date: '2026-12-23' },
      on_this_day: {
        total: 1,
        matches: [
          {
            date: '2025-12-23',
            year: 2025,
            years_ago: 1,
            title: '冬日散步',
            display_label: '2025-12-23 · 冬日散步',
            abstract: '在杭州西湖边散步看落叶',
            mood: ['平静', '愉快'],
            path: 'Journals/2025/12/life-index_2025-12-23_001.md',
            entry_kind: 'journal',
          },
        ],
      },
    });

    expect(brief.onThisDay).toHaveLength(1);
    expect(brief.onThisDay[0]).toMatchObject({
      id: '2025/12/life-index_2025-12-23_001',
      href: '/journal/2025/12/life-index_2025-12-23_001',
      title: '冬日散步',
      excerpt: '在杭州西湖边散步看落叶',
      date: '2025-12-23',
      year: '2025',
      monthAbbr: 'DEC',
      day: '23',
      entryKind: 'journal',
      moods: ['平静', '愉快'],
    });
  });

  it('normalizes non-negative integer attachment_count on search entries and ignores invalid values', () => {
    const valid = normalizeSearchEntry({
      rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
      title: '附图',
      date: '2026-12-24',
      entry_kind: 'journal',
      attachment_count: 3,
    });
    expect(valid.attachmentCount).toBe(3);

    const invalid = normalizeSearchEntry({
      rel_path: 'Journals/2026/12/life-index_2026-12-24_002.md',
      title: '非法计数',
      date: '2026-12-24',
      entry_kind: 'fragment',
      attachment_count: -2,
    });
    expect(invalid.attachmentCount).toBeUndefined();
  });
});
