import { describe, it, expect } from 'vitest';
import { countEntryWords } from './word-count';

describe('countEntryWords', () => {
  it('excludes punctuation and whitespace so editor count matches CLI wordCount', () => {
    expect(countEntryWords('盲测草稿：关掉通知以后，终于听见窗外扫地车经过的声音。')).toBe(24);
    // Expected values are what `life-index journal get` reports for these bodies.
    expect(countEntryWords('12345')).toBe(1);
    expect(countEntryWords('用 TypeScript 写了 2 个工具')).toBe(8);
    expect(countEntryWords('あいう 日文 한국어 混')).toBe(9);
    expect(countEntryWords('Hello, world - it is 2026.')).toBe(6);
    expect(countEntryWords('')).toBe(0);
  });
});
