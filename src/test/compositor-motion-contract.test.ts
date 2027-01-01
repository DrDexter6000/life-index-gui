import { describe, expect, it } from 'vitest';
import { globSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/**
 * Compositor-only motion contract (DESIGN.md "The Compositor Motion Rule").
 *
 * Machine-enforced guarantees:
 *   1. Every @keyframes block in src/styles/tailwind.css animates ONLY
 *      compositor-safe properties (transform / opacity / background-position);
 *      box-shadow, border-color and filter are forbidden inside keyframes —
 *      glows must be pre-painted statically and animated via opacity.
 *   2. Zero "transition: all" — transitions must enumerate explicit properties.
 *   3. Zero references to the retired background systems (bg-video.mp4 /
 *      ParticleCanvas) in production source.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');
const CSS_PATH = resolve(ROOT, 'src', 'styles', 'tailwind.css');

const FORBIDDEN_KEYFRAME_PROPERTY_RE = /box-shadow|border-color|filter\s*:/i;
const TRANSITION_ALL_RE = /transition:\s*all/i;
const RETIRED_BACKGROUND_RE = /bg-video\.mp4|ParticleCanvas/i;

interface KeyframesBlock {
  name: string;
  body: string;
}

/** Extract every @keyframes block with balanced-brace body parsing. */
function extractKeyframesBlocks(css: string): KeyframesBlock[] {
  const blocks: KeyframesBlock[] = [];
  const headerRe = /@keyframes\s+([A-Za-z0-9_-]+)\s*\{/g;
  let match: RegExpExecArray | null;

  while ((match = headerRe.exec(css)) !== null) {
    const bodyStart = match.index + match[0].length;
    let depth = 1;
    let cursor = bodyStart;
    while (cursor < css.length && depth > 0) {
      const char = css[cursor];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      cursor += 1;
    }
    blocks.push({
      name: match[1],
      body: css.slice(bodyStart, cursor - 1),
    });
    headerRe.lastIndex = cursor;
  }

  return blocks;
}

/** Collect production source files (test infrastructure excluded). */
function collectSourceFiles(): string[] {
  const files = globSync('src/**/*.{ts,tsx}', {
    cwd: ROOT,
    exclude: ['src/test/**', 'node_modules/**'],
  });
  return files
    .map((file) => relative(ROOT, resolve(ROOT, file)).replace(/\\/g, '/'))
    .sort();
}

describe('compositor-only motion contract', () => {
  it('keeps every @keyframes block free of box-shadow, border-color and filter', () => {
    const css = readFileSync(CSS_PATH, 'utf8');
    const blocks = extractKeyframesBlocks(css);

    // The stylesheet must actually declare keyframes — an empty parse would
    // make this test vacuously pass on a broken/renamed stylesheet.
    expect(blocks.length).toBeGreaterThan(0);

    const violations = blocks
      .filter((block) => FORBIDDEN_KEYFRAME_PROPERTY_RE.test(block.body))
      .map((block) => block.name);

    expect(
      violations,
      `@keyframes blocks animating paint-heavy properties: ${violations.join(', ')}. ` +
        'Only transform / opacity / background-position are allowed inside @keyframes ' +
        '(pre-paint glows statically and animate opacity instead).',
    ).toEqual([]);
  });

  it('contains zero "transition: all" — transitions enumerate explicit properties', () => {
    const css = readFileSync(CSS_PATH, 'utf8');
    const lines = css.split('\n');

    const violations = lines
      .map((line, index) => ({ line: index + 1, text: line }))
      .filter(({ text }) => TRANSITION_ALL_RE.test(text))
      .map(({ line, text }) => `  line ${line}: ${text.trim()}`);

    expect(
      violations,
      `transition: all found in src/styles/tailwind.css:\n${violations.join('\n')}\n` +
        'Replace with explicit properties (background-color / opacity / transform / ...).',
    ).toEqual([]);
  });

  it('has zero references to the retired background systems in production source', () => {
    const files = collectSourceFiles();
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(resolve(ROOT, file), 'utf8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (RETIRED_BACKGROUND_RE.test(lines[i])) {
          violations.push(`  ${file}:${i + 1}: ${lines[i].trim()}`);
        }
      }
    }

    expect(
      violations,
      `Retired background system references (bg-video.mp4 / ParticleCanvas) found:\n` +
        `${violations.join('\n')}\nStarLoomBackground is the only background system.`,
    ).toEqual([]);
  });

  it('locks .starloom-stage to constant 100lvh (never 100dvh) to prevent mobile address-bar scroll jump', () => {
    const css = readFileSync(CSS_PATH, 'utf8');
    const stageMatch = css.match(/\.starloom-stage\s*\{([\s\S]*?)\}/);
    expect(stageMatch).not.toBeNull();
    const stageBody = stageMatch![1];
    expect(stageBody).toContain('100lvh');
    expect(stageBody).not.toContain('100dvh');

    const fixedStageMatch = css.match(/\.li-fixed-viewport-stage\s*\{([\s\S]*?)\}/);
    expect(fixedStageMatch).not.toBeNull();
    expect(fixedStageMatch![1]).toContain('height: 100lvh');
  });

  it('locks html/body/#root and scrolls inside .li-main-shell so mobile address bars never shift the backdrop', () => {
    const css = readFileSync(CSS_PATH, 'utf8');
    const mainShellMatch = css.match(/\.li-main-shell\s*\{([\s\S]*?)\}/);
    expect(mainShellMatch).not.toBeNull();
    expect(mainShellMatch![1]).toContain('position: fixed');
    expect(mainShellMatch![1]).toContain('inset: 0');
    expect(mainShellMatch![1]).toContain('overflow-y: auto');
    expect(css).toMatch(/#root\s*\{[\s\S]*?height:\s*100%[\s\S]*?overflow:\s*hidden/);
  });

  it('enforces systematic cross-app motion parity (zero animate-pulse, zero retired glass-lens or planet-spin, unified spotlight & shared CSS primitives)', () => {
    const css = readFileSync(CSS_PATH, 'utf8');
    for (const primitive of [
      '.star-beam-pill',
      '.li-skeleton-shimmer',
      '.li-hl-mark',
      '.li-action-btn',
      '.li-ghost-btn',
      '.li-loom-loader',
      '.li-planned-film',
    ]) {
      expect(css, `Missing systematic motion primitive ${primitive} in src/styles/tailwind.css`).toContain(primitive);
    }

    const files = collectSourceFiles().filter((file) => !file.endsWith('.test.ts') && !file.endsWith('.test.tsx'));
    const pulseViolations: string[] = [];
    const glassLensViolations: string[] = [];
    const planetSpinViolations: string[] = [];
    const spotlightViolations: string[] = [];

    for (const file of files) {
      const content = readFileSync(resolve(ROOT, file), 'utf8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (/\banimate-pulse\b/.test(lines[i])) {
          pulseViolations.push(`  ${file}:${i + 1}: ${lines[i].trim()}`);
        }
        if (/glass-lens|feDisplacementMap/.test(lines[i])) {
          glassLensViolations.push(`  ${file}:${i + 1}: ${lines[i].trim()}`);
        }
        if (/animate-celestial-outer-spin|animate-celestial-inner-spin|animate-celestial-core-breathe|animate-celestial-particle|animate-celestial-spin/.test(lines[i])) {
          planetSpinViolations.push(`  ${file}:${i + 1}: ${lines[i].trim()}`);
        }
      }
      if (
        file !== 'src/components/surface/Surface.tsx'
        && /\b(li-metric|li-exhibit|li-facet)\b/.test(content)
        && !content.includes('handleSpotlightPointerMove')
      ) {
        spotlightViolations.push(file);
      }
    }

    expect(
      pulseViolations,
      `Tailwind animate-pulse found (use .li-skeleton-shimmer instead):\n${pulseViolations.join('\n')}`,
    ).toEqual([]);
    expect(
      glassLensViolations,
      `Retired liquid-glass refraction found (use M1 LiquidPill .star-beam-pill instead):\n${glassLensViolations.join('\n')}`,
    ).toEqual([]);
    expect(
      planetSpinViolations,
      `Retired spinning-planet loader animation found (use L2 CelestialLoader .li-loom-loader instead):\n${planetSpinViolations.join('\n')}`,
    ).toEqual([]);
    expect(
      spotlightViolations,
      `Files using .li-metric/.li-exhibit/.li-facet without handleSpotlightPointerMove:\n${spotlightViolations.join('\n')}`,
    ).toEqual([]);

    // J3 red line: planned slabs must preserve multi-layer padding-box/border-box surface
    // AND replace warm-gold inset box-shadow on ::before with cool neutral rim (zero warm gold).
    const plannedSlabSurface = css.match(
      /\.li-slab--leaf\[data-module-status='planned'\],\s*\.li-slab--stage\[data-module-status='planned'\]\s*\{([\s\S]*?)\}/,
    );
    expect(plannedSlabSurface, 'Missing multi-layer planned Slab surface override').not.toBeNull();
    expect(plannedSlabSurface![1]).toContain('padding-box');
    expect(plannedSlabSurface![1]).toContain('border-box');
    expect(plannedSlabSurface![1]).not.toContain('255, 231, 146');

    const plannedSlabBefore = css.match(
      /\.li-slab--leaf\[data-module-status='planned'\]::before,\s*\.li-slab--stage\[data-module-status='planned'\]::before\s*\{([\s\S]*?)\}/,
    );
    expect(plannedSlabBefore, 'Missing planned Slab ::before cool-rim override').not.toBeNull();
    expect(plannedSlabBefore![1]).toContain('background: none');
    expect(plannedSlabBefore![1]).toContain('box-shadow:');
    expect(plannedSlabBefore![1]).not.toContain('255, 231, 146');

    // Loading animation division-of-labor: route <Suspense> fallback in Layout.tsx must stay
    // silent (never render .li-skeleton-shimmer) so route chunks never flash a skeleton right
    // before the mounted route's own L2 CelestialLoader.
    const layoutSource = readFileSync(resolve(ROOT, 'src', 'Layout.tsx'), 'utf8');
    expect(layoutSource).not.toContain('li-skeleton-shimmer');
    expect(css).toContain('@keyframes li-loader-reveal');
  });
});
