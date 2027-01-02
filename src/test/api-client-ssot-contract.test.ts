/**
 * ARCH-3 guard: the frontend has one API error class, one envelope unwrapper,
 * one SSE parser, an acyclic type graph and a generated (not handwritten) client.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SRC_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SRC_DIR, '..');

const read = (relative: string) => fs.readFileSync(path.join(REPO_ROOT, relative), 'utf-8');

function collectSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(fullPath);
    return /\.tsx?$/.test(entry.name) ? [fullPath] : [];
  });
}

/** Every module specifier of a static, type-only, side-effect or dynamic import/re-export. */
function importSpecifiers(source: string): string[] {
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

const referencing = (relative: string, moduleName: string) =>
  importSpecifiers(read(relative)).filter((specifier) =>
    new RegExp(`(?:^|/)${moduleName}(?:\\.\\w+)?$`).test(specifier),
  );

describe('API client single source of truth', () => {
  it('has no trace of the retired error class anywhere under src/', () => {
    // Assembled at runtime so this file does not match itself.
    const retired = new RegExp('\\b' + 'API' + 'ClientError\\b');
    const files = collectSourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(100);

    const violations = files
      .filter((file) => retired.test(fs.readFileSync(file, 'utf-8')))
      .map((file) => path.relative(REPO_ROOT, file));
    expect(violations).toEqual([]);
  });

  it('keeps no second envelope unwrapper or SSE parser in api-client', () => {
    expect(read('src/lib/api-client.ts')).not.toMatch(
      /\b(?:unwrap|parseSseFrame|parseSseStream)\s*[<(=:]/,
    );
  });

  it('keeps the API client module graph strictly acyclic', () => {
    expect(referencing('src/lib/v1-contract.ts', 'api-client')).toEqual([]);
    expect(referencing('src/lib/domain-types.ts', 'api-client')).toEqual([]);
    expect(referencing('src/lib/domain-types.ts', 'v1-contract')).toEqual([]);

    const roots = [
      'src/api/index.ts',
      'src/api/generated.ts',
      'src/api/transport.ts',
      'src/lib/domain-types.ts',
      'src/lib/v1-contract.ts',
      'src/lib/api-client.ts',
      'src/lib/schemas.ts',
      'src/lib/error-messages.ts',
    ];
    const resolveTarget = (fromRel: string, spec: string): string | null => {
      let base: string | null = null;
      if (spec.startsWith('@/')) {
        base = path.posix.join('src', spec.slice(2));
      } else if (spec.startsWith('.')) {
        base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
      }
      if (!base) return null;
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
        if (fs.existsSync(path.join(REPO_ROOT, candidate)) && fs.statSync(path.join(REPO_ROOT, candidate)).isFile()) {
          return candidate;
        }
      }
      return null;
    };

    const adj = new Map<string, string[]>();
    const queue = [...roots];
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (adj.has(file)) continue;
      const targets = importSpecifiers(read(file))
        .map((spec) => resolveTarget(file, spec))
        .filter((target): target is string => target !== null);
      adj.set(file, targets);
      for (const target of targets) {
        if (!adj.has(target)) queue.push(target);
      }
    }

    const state = new Map<string, 'visiting' | 'done'>();
    const cycles: string[] = [];
    const visit = (node: string, trail: string[]) => {
      state.set(node, 'visiting');
      for (const next of adj.get(node) ?? []) {
        if (state.get(next) === 'visiting') {
          cycles.push([...trail.slice(trail.indexOf(next)), next].join(' -> '));
        } else if (!state.has(next)) {
          visit(next, [...trail, next]);
        }
      }
      state.set(node, 'done');
    };
    for (const node of adj.keys()) {
      if (!state.has(node)) visit(node, [node]);
    }
    expect(cycles).toEqual([]);
  });

  it('keeps handwritten response types out of the generator', () => {
    expect(read('scripts/generate-api-client.mjs')).not.toContain('RESPONSE_TYPES_SECTION');
  });
});
