/**
 * Shared reader for the app stylesheet set.
 *
 * `src/styles/tailwind.css` is a thin entry that `@import`s domain partials, so
 * a CSS contract that reads the entry alone would silently stop guarding
 * whatever moved out of it. Every CSS contract reads through this helper.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const STYLES_DIR = resolve(import.meta.dirname, '..', 'styles');
export const ENTRY_STYLESHEET = 'tailwind.css';

const LOCAL_IMPORT_RE = /^@import\s+["']\.\/([^"']+\.css)["']\s*;/gm;

export interface AppStyles {
  /** Every imported stylesheet, inlined at its `@import` position (cascade order). */
  css: string;
  /** File name to source text for the entry and every partial it imports. */
  files: Map<string, string>;
}

/** Blank out comments while keeping offsets and line numbers intact. */
export function maskCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

/** Every `.css` file on disk in `src/styles`, whether or not the entry imports it. */
export function readStyleDirectory(): Map<string, string> {
  return new Map(
    readdirSync(STYLES_DIR)
      .filter((name) => name.endsWith('.css'))
      .sort()
      .map((name) => [name, readFileSync(resolve(STYLES_DIR, name), 'utf8')]),
  );
}

/** Resolve the entry stylesheet and its local imports the way the build does. */
export function readAppStyles(): AppStyles {
  const files = new Map<string, string>();

  const inline = (name: string): string => {
    if (files.has(name)) {
      throw new Error(`Stylesheet imported twice: ${name}`);
    }
    const source = readFileSync(resolve(STYLES_DIR, name), 'utf8');
    files.set(name, source);

    let css = '';
    let cursor = 0;
    for (const match of maskCssComments(source).matchAll(LOCAL_IMPORT_RE)) {
      css += source.slice(cursor, match.index) + inline(match[1]);
      cursor = match.index + match[0].length;
    }
    return css + source.slice(cursor);
  };

  return { css: inline(ENTRY_STYLESHEET), files };
}
