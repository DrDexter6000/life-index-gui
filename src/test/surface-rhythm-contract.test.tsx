import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Archives from '@/app/routes/Archives';

vi.mock('@/hooks/useArchivesDashboard', () => ({
  useArchivesDashboard: () => ({
    isLoading: false,
    isError: false,
    data: {
      period: { selected_month: '2026-12', today: '2026-12-22', current_month: '2026-12' },
      totals: {
        journal_count: 128,
        month_entry_count: 12,
        month_active_day_count: 8,
        today_entry_count: 2,
      },
      daily_activity: [
        { date: '2026-12-02', count: 1 },
        { date: '2026-12-12', count: 4 },
      ],
      facets: {
        topics: [{ value: '工事', count: 42 }],
        tags: [{ value: '夜读', count: 27 }],
        people: [{ value: '家人', count: 22 }],
      },
      warnings: [],
    },
  }),
  useArchivesBrief: () => ({ data: undefined, isLoading: false, isError: false }),
  useArchivesHeatmap: () => ({ data: undefined, isLoading: false, isError: false }),
}));

const TOKENS_PATH = resolve(import.meta.dirname, '..', '..', 'design', 'tokens.json');

describe('Scheme C surface hierarchy & visual rhythm contract', () => {
  it('enforces the exact /archives rhythm budget from design/tokens.json without legacy GlassCard boxes', () => {
    const tokens = JSON.parse(readFileSync(TOKENS_PATH, 'utf8'));
    const budget = tokens.extensions.pageRhythm.routes.archives;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Archives />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 1. Exact four editorial bands (I -> IV)
    const bands = Array.from(container.querySelectorAll('[data-band]'));
    expect(bands).toHaveLength(budget.bandCount);
    expect(bands.map((b) => b.getAttribute('data-band'))).toEqual(['I', 'II', 'III', 'IV']);

    // 2. Exact 2 rounded Slabs on the entire Panel (Living Brief, Monthly Weave)
    const slabs = Array.from(container.querySelectorAll('[data-surface-tier^="slab-"]'));
    expect(slabs).toHaveLength(budget.slabCount);
    expect(slabs.length).toBeLessThanOrEqual(budget.maxSlabs);

    // 3. Zero legacy GlassCard containers on /archives
    expect(container.querySelectorAll('[data-testid="glasscard-div"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid="glasscard-button"]')).toHaveLength(0);

    // 4. Metrics & Facets remain unboxed L1 ruled surfaces (never wrapped in a Slab)
    const metricsGrid = container.querySelector('[data-ruled-layout="metrics"]');
    expect(metricsGrid).toBeInTheDocument();
    expect(metricsGrid?.closest('[data-surface-tier^="slab-"]')).toBeNull();

    const facetsGrid = container.querySelector('[data-ruled-layout="facets"]');
    expect(facetsGrid).toBeInTheDocument();
    expect(facetsGrid?.closest('[data-surface-tier^="slab-"]')).toBeNull();

    // 5. Both Band II Archive Workbenches & Band III Orbit Studio exhibits render as unboxed L1 ruled native <a> links
    const exhibitsGrids = Array.from(container.querySelectorAll('[data-ruled-layout="exhibits"]'));
    expect(exhibitsGrids).toHaveLength(2);
    expect(exhibitsGrids[0]?.querySelectorAll('a[href]')).toHaveLength(2);
    expect(exhibitsGrids[1]?.querySelectorAll('a[href]').length).toBeGreaterThanOrEqual(3);

    const colophon = container.querySelector('[data-ruled-layout="colophon"]');
    expect(colophon).toBeInTheDocument();
    expect(colophon?.querySelectorAll('a[href]')).toHaveLength(2);
  });
});
