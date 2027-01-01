/**
 * The CLI's documented `word_count` rule, so the editor, the entry page and the
 * host agent agree: each CJK character counts once, and in mixed text every
 * other run of letters or digits is one word. Text without CJK is counted by
 * whitespace.
 */
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;
const WORD_RUN_RE = /[\p{L}\p{N}]+/gu;

export function countEntryWords(text: string): number {
  if (!text) return 0;
  const cjk = text.match(CJK_RE)?.length ?? 0;
  if (cjk === 0) return text.split(/\s+/).filter(Boolean).length;
  return cjk + (text.replace(CJK_RE, ' ').match(WORD_RUN_RE)?.length ?? 0);
}
