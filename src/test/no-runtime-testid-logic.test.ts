import { describe, expect, it } from 'vitest';
import { globSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import ts from 'typescript';

/**
 * @vitest-environment node
 *
 * Enforces AGENTS.md §0.2.6 Guardrail #3:
 * "严禁把 data-testid 写进运行时事件或业务逻辑判断".
 *
 * Uses the TypeScript compiler AST (ignoring comments and JSX attribute
 * emissions) so generic calls, optional chaining, trailing commas, and local
 * const selector variables are all checked accurately.
 */

const PROJECT_ROOT = resolve(import.meta.dirname, '..', '..');

const DOM_QUERY_METHODS = new Set(['closest', 'querySelector', 'querySelectorAll', 'matches']);
const ATTR_READ_METHODS = new Set(['getAttribute', 'hasAttribute']);

interface Violation {
  file: string;
  line: number;
  kind: string;
  excerpt: string;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function collectProductionFiles(): string[] {
  return globSync('src/**/*.{ts,tsx}', {
    cwd: PROJECT_ROOT,
    exclude: ['src/test/**', 'node_modules/**'],
  })
    .map((file) => normalizePath(relative(PROJECT_ROOT, resolve(PROJECT_ROOT, file))))
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .sort();
}

function staticStringValue(node: ts.Expression, constStrings: Map<string, string>): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const inner = staticStringValue(span.expression, constStrings);
      out += (inner ?? '') + span.literal.text;
    }
    return out;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticStringValue(node.left, constStrings);
    const right = staticStringValue(node.right, constStrings);
    if (left !== null || right !== null) return `${left ?? ''}${right ?? ''}`;
  }
  if (ts.isIdentifier(node)) {
    return constStrings.get(node.text) ?? null;
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return staticStringValue(node.expression, constStrings);
  }
  return null;
}

function scanSource(file: string, source: string): Violation[] {
  const scriptKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind);
  const lines = source.split('\n');
  const violations: Violation[] = [];

  // Collect static const string declarations for single-hop selector indirection.
  const constStrings = new Map<string, string>();
  const collectConsts = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.initializer
      && ts.isVariableDeclarationList(node.parent)
      && (node.parent.flags & ts.NodeFlags.Const) !== 0
    ) {
      const val = staticStringValue(node.initializer, constStrings);
      if (val !== null) constStrings.set(node.name.text, val);
    }
    ts.forEachChild(node, collectConsts);
  };
  collectConsts(sf);

  const report = (node: ts.Node, kind: string) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    violations.push({
      file,
      line: line + 1,
      kind,
      excerpt: lines[line]?.trim() ?? '',
    });
  };

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const firstArg = node.arguments[0];
        if (firstArg) {
          const argText = staticStringValue(firstArg, constStrings);
          if (DOM_QUERY_METHODS.has(method) && argText !== null && argText.includes('data-testid')) {
            report(node, `DOM query by data-testid (.${method})`);
          } else if (ATTR_READ_METHODS.has(method) && argText === 'data-testid') {
            report(node, `attribute read by data-testid (.${method})`);
          }
        }
      }
    } else if (
      ts.isPropertyAccessExpression(node)
      && node.name.text === 'testid'
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'dataset'
    ) {
      report(node, 'dataset read of data-testid (.dataset.testid)');
    } else if (
      ts.isElementAccessExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'dataset'
    ) {
      const key = staticStringValue(node.argumentExpression, constStrings);
      if (key === 'testid') {
        report(node, "dataset read of data-testid (.dataset['testid'])");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return violations;
}

describe('runtime data-testid AST guard scanner', () => {
  it.each([
    ['closest with single quotes', "el.closest('[data-testid=\"media-exif-panel\"]');"],
    ['optional closest', "el.closest?.('[data-testid=\"media-exif-panel\"]');"],
    ['generic querySelector', "el.querySelector<HTMLElement>('[data-testid=\"photo\"]');"],
    ['multiline querySelectorAll', "el.querySelectorAll(\n  '[data-testid=\"photo\"]',\n);"],
    ['matches', "el.matches('[data-testid=\"photo\"]');"],
    ['const selector indirection', "const SEL = '[data-testid=\"x\"]';\nel.closest(SEL);"],
    ['getAttribute with trailing comma', "el.getAttribute('data-testid',);"],
    ['hasAttribute', 'el.hasAttribute("data-testid");'],
    ['dataset dot access', 'el.dataset.testid;'],
    ['dataset bracket access', "el.dataset['testid'];"],
  ])('flags %s', (_label, snippet) => {
    expect(scanSource('fixture.tsx', snippet)).not.toHaveLength(0);
  });

  it('allows emitting data-testid in JSX and mentioning selectors in comments', () => {
    const snippet = [
      '// Do not write el.closest(\'[data-testid="media-exif-panel"]\') in runtime code.',
      'export function Demo({ testId }: { testId: string }) {',
      '  return (',
      '    <div data-testid="media-exif-panel" className="overlay">',
      '      <button data-testid={testId} type="button" />',
      '    </div>',
      '  );',
      '}',
    ].join('\n');
    expect(scanSource('fixture.tsx', snippet)).toEqual([]);
  });
});

describe('No runtime data-testid logic in production source', () => {
  const productionFiles = collectProductionFiles();

  it('scans non-test production source files', () => {
    expect(productionFiles.length).toBeGreaterThan(0);
    expect(productionFiles).toContain('src/components/journal/MediaLightbox.tsx');
    expect(productionFiles.some((file) => file.startsWith('src/test/'))).toBe(false);
    expect(productionFiles.some((file) => /\.test\.tsx?$/.test(file))).toBe(false);
  });

  it('never queries, reads, or branches on data-testid at runtime', () => {
    const violations = productionFiles.flatMap((file) =>
      scanSource(file, readFileSync(resolve(PROJECT_ROOT, file), 'utf-8')),
    );

    if (violations.length > 0) {
      const details = violations
        .map((violation) => `  ${violation.file}:${violation.line} [${violation.kind}] ${violation.excerpt}`)
        .join('\n');
      expect.fail(
        `Found ${violations.length} runtime data-testid usage(s) in production source:\n${details}\n\n` +
          'Per AGENTS.md §0.2.6 Guardrail #3, data-testid may only be emitted for tests — never queried, ' +
          'read, or branched on at runtime. Attach event handlers to the correct DOM layer instead.',
      );
    }
  });
});
