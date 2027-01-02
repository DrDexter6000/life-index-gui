import { describe, expect, it } from 'vitest';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ENTRY_STYLESHEET,
  maskCssComments,
  readAppStyles,
  readStyleDirectory,
} from './read-app-styles';

/**
 * @vitest-environment node
 *
 * Stylesheet ownership and typography contract.
 *
 *   1. No duplicate selector blocks in the same cascade context (same at-rule
 *      chain), within one file or across partials. A duplicate is either the
 *      same selector list written twice, or a selector re-declaring a property
 *      it already declares elsewhere in that context. Sharing base declarations
 *      through a selector list and adding *different* ones per selector is fine.
 *   2. Every partial in src/styles is imported by the entry stylesheet.
 *   3. Components pick a type family with a `font-*` utility, never with an
 *      inline `var(--font-*)` declaration.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');

interface StyleRule {
  location: string;
  context: string;
  selectors: string[];
  properties: string[];
}

interface ParsedStyles {
  rules: StyleRule[];
  keyframes: { name: string; location: string }[];
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

const normalizeSelector = (selector: string) =>
  collapse(selector)
    .replace(/'/g, '"')
    .replace(/\s*([>+~])\s*(?![^[(]*[\])])/g, '$1');

/** Split on a separator that is not nested in brackets or quotes. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Minimal block parser: enough structure to compare selectors by context. */
function parseStyles(files: Map<string, string>): ParsedStyles {
  const parsed: ParsedStyles = { rules: [], keyframes: [] };

  for (const [file, source] of files) {
    const css = maskCssComments(source);
    let cursor = 0;

    const readBlock = (context: string[], rule: StyleRule | null) => {
      let buffer = '';
      let start = cursor;
      let quote = '';
      let depth = 0;

      const endDeclaration = () => {
        const colon = buffer.indexOf(':');
        if (rule && colon > 0) rule.properties.push(buffer.slice(0, colon).trim());
        buffer = '';
        start = cursor;
      };

      while (cursor < css.length) {
        const char = css[cursor++];
        if (quote) {
          buffer += char;
          if (char === '\\') buffer += css[cursor++];
          else if (char === quote) quote = '';
          continue;
        }
        if (char === '"' || char === "'") quote = char;
        else if (char === '(') depth++;
        else if (char === ')') depth--;

        if (depth === 0 && char === ';') {
          endDeclaration();
        } else if (depth === 0 && char === '{') {
          const prelude = collapse(buffer);
          const lead = css.slice(start).search(/\S/);
          const location = `${file}:${css.slice(0, start + lead).split('\n').length}`;
          buffer = '';

          if (prelude.startsWith('@keyframes')) {
            parsed.keyframes.push({ name: prelude.slice('@keyframes'.length).trim(), location });
            let open = 1;
            while (cursor < css.length && open > 0) {
              if (css[cursor] === '{') open++;
              else if (css[cursor] === '}') open--;
              cursor++;
            }
          } else if (prelude.startsWith('@')) {
            readBlock([...context, prelude], null);
          } else {
            const child: StyleRule = {
              location,
              context: context.join(' '),
              selectors: splitTopLevel(prelude, ',').map(normalizeSelector),
              properties: [],
            };
            parsed.rules.push(child);
            readBlock([...context, prelude], child);
          }
          start = cursor;
        } else if (char === '}') {
          endDeclaration();
          return;
        } else {
          buffer += char;
        }
      }
    };

    readBlock([], null);
  }

  return parsed;
}

function isShorthandOf(shorthand: string, longhand: string): boolean {
  if (shorthand.startsWith('--')) return false;
  if (shorthand === 'inset') return /^(top|right|bottom|left)$/.test(longhand);
  if (shorthand === 'border' && longhand.endsWith('-radius')) return false;
  return longhand.startsWith(`${shorthand}-`);
}

const overlaps = (a: string, b: string) => a === b || isShorthandOf(a, b) || isShorthandOf(b, a);

function findDuplicates({ rules, keyframes }: ParsedStyles): string[] {
  const findings: string[] = [];
  const lists = new Map<string, StyleRule>();
  const selectors = new Map<string, StyleRule[]>();

  for (const rule of rules) {
    const list = [...rule.selectors].sort().join(', ');
    const listKey = `${rule.context}|${list}`;
    const twin = lists.get(listKey);
    if (twin) {
      findings.push(`${list} [${rule.context || 'top level'}]: ${twin.location} and ${rule.location}`);
    } else {
      lists.set(listKey, rule);
    }

    for (const selector of rule.selectors) {
      const key = `${rule.context}|${selector}`;
      const earlier = selectors.get(key) ?? [];
      for (const other of earlier) {
        if (other === twin) continue;
        const shadowed = rule.properties.filter((property) =>
          other.properties.some((previous) => overlaps(previous, property)),
        );
        if (shadowed.length > 0) {
          findings.push(
            `${selector} [${rule.context || 'top level'}] re-declares ${shadowed.join(', ')}: ` +
              `${other.location} and ${rule.location}`,
          );
        }
      }
      selectors.set(key, [...earlier, rule]);
    }
  }

  const names = new Map<string, string>();
  for (const { name, location } of keyframes) {
    const previous = names.get(name);
    if (previous) findings.push(`@keyframes ${name}: ${previous} and ${location}`);
    names.set(name, location);
  }

  return findings;
}

/** `fontFamily: …` / `.style.fontFamily = …` and `style="…font-family: …"` markup. */
const INLINE_FONT_PATTERNS = [
  /\bfontFamily\s*[:=][^,;}]*var\(\s*--font-(?:order|control|narrative|divine)\b/g,
  /\bstyle=(["'])[^"']*font-family:\s*var\(\s*--font-(?:order|control|narrative|divine)\b/g,
];

describe('CSS architecture contract', () => {
  it('detects duplicates across files and contexts, and allows shared base declarations', () => {
    const parsed = parseStyles(new Map([
      ['a.css', `/* .x { } */ .x, .y { color: red; } .x::before { content: "}"; top: 0; }
        @media (hover: hover) { .x { color: blue; } } @keyframes k { from { opacity: 0; } }`],
      ['b.css', `.x { margin: 0; } .y { color: blue; } .x::before { left: 0; }
        @media (hover: hover) { .x { color: red; } } @keyframes k { to { opacity: 1; } }`],
    ]));

    expect(findDuplicates(parsed)).toEqual([
      '.y [top level] re-declares color: a.css:1 and b.css:1',
      '.x::before [top level]: a.css:1 and b.css:1',
      '.x [@media (hover: hover)]: a.css:2 and b.css:2',
      '@keyframes k: a.css:2 and b.css:2',
    ]);
  });

  it('has no duplicate selector blocks in the same cascade context', () => {
    const parsed = parseStyles(readStyleDirectory());

    expect(parsed.rules.length).toBeGreaterThan(0);
    expect(findDuplicates(parsed)).toEqual([]);
  });

  it('imports every stylesheet partial from the entry', () => {
    const entry = maskCssComments(readAppStyles().files.get(ENTRY_STYLESHEET)!);
    const imported = [...entry.matchAll(/^@import\s+["']\.\/([^"']+\.css)["']\s*;/gm)].map((match) => match[1]);
    const partials = [...readStyleDirectory().keys()].filter((name) => name !== ENTRY_STYLESHEET);

    expect(partials.length).toBeGreaterThan(0);
    expect([...imported].sort()).toEqual(partials);
  });

  it('never sets a themed font family inline in production source', () => {
    const files = globSync('src/**/*.{ts,tsx}', { cwd: ROOT })
      .map((file) => file.replace(/\\/g, '/'))
      .filter((file) => !file.startsWith('src/test/') && !/\.(test|spec)\.tsx?$/.test(file));
    expect(files.length).toBeGreaterThan(0);

    const violations = files.flatMap((file) => {
      const source = readFileSync(resolve(ROOT, file), 'utf8');
      return INLINE_FONT_PATTERNS.flatMap((pattern) =>
        [...source.matchAll(pattern)].map(
          (match) => `${file}:${source.slice(0, match.index).split('\n').length}: ${collapse(match[0])}`,
        ),
      );
    });

    expect(violations, 'Use the font-order / font-control / font-narrative / font-divine utilities.').toEqual([]);
  });
});
