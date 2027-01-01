import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import OrbitStudio from './OrbitStudio';
import { OrbitModuleCard } from '@/components/studio/OrbitModuleCard';
import zhMessages from '@/i18n/zh.json';
import enMessages from '@/i18n/en.json';
import {
  getOrbitModuleById,
  getOrbitModulesByCategory,
  getPanelFeaturedExperiences,
  getPanelWorkbenchModules,
  type OrbitModuleManifest,
} from '@/features/studio/registry';

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="studio-location-search">{location.pathname}{location.search}</span>;
}

/** The module icon is the material glyph whose ligature text is the manifest icon name. */
function moduleIcon(root: HTMLElement, icon: string): HTMLElement {
  const match = Array.from(root.querySelectorAll<HTMLElement>('.material-symbols-outlined'))
    .find((element) => element.textContent?.trim() === icon);
  if (!match) throw new Error(`Module icon "${icon}" not found inside ${root.dataset.testid ?? 'root'}`);
  return match;
}

function renderStudio(initialEntry = '/studio') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/studio" element={<OrbitStudio />} />
        <Route path="/studio/:moduleId" element={<OrbitStudio />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe('Orbit Studio registry & page', () => {
  it('provides curated panel workbenches and flexibly customizable panel experiences', () => {
    const workbenches = getPanelWorkbenchModules();
    expect(workbenches.map((item) => item.id)).toEqual([
      'entity-graph',
      'photo-import',
    ]);
    expect(workbenches[0].route).toBe('/maintenance/entities');

    const defaultFeatured = getPanelFeaturedExperiences();
    expect(defaultFeatured.map((item) => item.id)).toEqual([
      'biography',
      'reflective-companion',
      'legacy-dialogue',
    ]);

    const customFeatured = getPanelFeaturedExperiences(['annual-echo', 'biography']);
    expect(customFeatured.map((item) => item.id)).toEqual(['annual-echo', 'biography']);
  });

  it('renders the full Orbit Studio catalog and filters by category', async () => {
    render(
      <MemoryRouter initialEntries={['/studio']}>
        <Routes>
          <Route path="/studio" element={<OrbitStudio />} />
          <Route path="/studio/:moduleId" element={<OrbitStudio />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('orbit-studio-page')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^orbit-module-card-/)).toHaveLength(
      getOrbitModulesByCategory('all').length,
    );

    fireEvent.click(screen.getByTestId('studio-filter-experience'));
    await waitFor(() => {
      expect(screen.getAllByTestId(/^orbit-module-card-/)).toHaveLength(
        getOrbitModulesByCategory('experience').length,
      );
    });

    fireEvent.click(screen.getByTestId('studio-filter-workbench'));
    await waitFor(() => {
      expect(screen.getAllByTestId(/^orbit-module-card-/)).toHaveLength(
        getOrbitModulesByCategory('workbench').length,
      );
    });
  });

  it('renders a focused blueprint preview for planned studio modules', () => {
    render(
      <MemoryRouter initialEntries={['/studio/biography']}>
        <Routes>
          <Route path="/studio" element={<OrbitStudio />} />
          <Route path="/studio/:moduleId" element={<OrbitStudio />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('orbit-module-blueprint-biography')).toBeInTheDocument();
    expect(screen.getByText('人物传记工坊')).toBeInTheDocument();
  });

  it('keeps developer contract prose off the studio page', () => {
    render(
      <MemoryRouter initialEntries={['/studio']}>
        <Routes>
          <Route path="/studio" element={<OrbitStudio />} />
          <Route path="/studio/:moduleId" element={<OrbitStudio />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByText('统一模块插槽契约')).not.toBeInTheDocument();
    expect(screen.queryByText(/Unified Module Slot Contract/i)).not.toBeInTheDocument();
    expect(screen.queryByText('MODULAR REGISTRY')).not.toBeInTheDocument();
    expect(screen.queryByText(/以太视觉模具/)).not.toBeInTheDocument();
  });

  it('keeps the active filter in the ?filter= URL param and restores it from the URL (F19)', () => {
    renderStudio('/studio?filter=experience');

    expect(screen.getAllByTestId(/^orbit-module-card-/)).toHaveLength(
      getOrbitModulesByCategory('experience').length,
    );
    expect(screen.getByTestId('studio-filter-experience')).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByTestId('studio-filter-workbench'));
    expect(screen.getAllByTestId(/^orbit-module-card-/)).toHaveLength(
      getOrbitModulesByCategory('workbench').length,
    );
    expect(screen.getByTestId('studio-location-search').textContent).toContain('filter=workbench');

    // The default filter owns no param at all, so a plain /studio link stays canonical.
    fireEvent.click(screen.getByTestId('studio-filter-all'));
    expect(screen.getAllByTestId(/^orbit-module-card-/)).toHaveLength(
      getOrbitModulesByCategory('all').length,
    );
    expect(screen.getByTestId('studio-location-search').textContent).not.toContain('filter=');
  });

  it('preserves the filter through a blueprint visit and its Back to Studio links (F19)', () => {
    renderStudio('/studio?filter=experience');

    expect(screen.getByTestId('orbit-module-card-biography')).toHaveAttribute(
      'href',
      '/studio/biography?filter=experience',
    );
    fireEvent.click(screen.getByTestId('orbit-module-card-biography'));

    expect(screen.getByTestId('orbit-module-blueprint-biography')).toBeInTheDocument();
    expect(screen.getByTestId('studio-location-search').textContent).toContain(
      '/studio/biography?filter=experience',
    );

    fireEvent.click(screen.getAllByRole('link', { name: '返回星轨工坊' })[0]);
    expect(screen.getByTestId('studio-location-search').textContent).toContain(
      '/studio?filter=experience',
    );
    expect(screen.getAllByTestId(/^orbit-module-card-/)).toHaveLength(
      getOrbitModulesByCategory('experience').length,
    );
  });

  it('does not carry the filter onto non-studio routes or default-filter card links (F19)', () => {
    renderStudio('/studio?filter=workbench');

    // entity-graph routes to /maintenance/entities — a page without a studio filter.
    expect(screen.getByTestId('orbit-module-card-entity-graph')).toHaveAttribute(
      'href',
      '/maintenance/entities',
    );
    expect(screen.getByTestId('orbit-module-card-photo-import')).toHaveAttribute(
      'href',
      '/studio/photo-import?filter=workbench',
    );

    renderStudio('/studio');
    expect(screen.getByTestId('orbit-module-card-biography')).toHaveAttribute(
      'href',
      '/studio/biography',
    );
  });

  it('keeps filter tabs compact and single-line on narrow phones (F22)', () => {
    renderStudio();

    expect(screen.getByTestId('studio-filter-all')).toHaveTextContent('全部');
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab).toHaveClass('whitespace-nowrap');
    }
  });

  it('marks every planned studio card with the film-plate module status and honest roadmap copy (J3)', () => {
    renderStudio();

    const cards = screen.getAllByTestId(/^orbit-module-card-/);
    expect(cards.length).toBe(getOrbitModulesByCategory('all').length);
    for (const card of cards) {
      expect(card).toHaveAttribute('data-module-status', 'planned');
    }
    expect(screen.getAllByText('规划中 · 后续版本')).toHaveLength(cards.length);
    expect(screen.queryByText(/SEALED/)).not.toBeInTheDocument();
  });

  it('renders honest roadmap status, film-plate blueprint status, and calm development note on planned blueprints (J3)', () => {
    renderStudio('/studio/biography');

    const blueprint = screen.getByTestId('orbit-module-blueprint-biography');
    expect(blueprint).toBeInTheDocument();
    expect(blueprint.querySelector('[data-surface-tier="slab-stage"]')).toHaveAttribute(
      'data-module-status',
      'planned',
    );
    // The status line reads "runtime · status", so assert against the whole section text.
    expect(blueprint.textContent).toContain('规划中 · 后续版本');
    expect(screen.getByTestId('blueprint-planned-note')).toHaveTextContent(
      '该模块正在开发中，计划随后续版本推出。',
    );
    expect(screen.queryByText(/SEALED/)).not.toBeInTheDocument();
  });

  it('paints every planned module icon the same grey, in the catalog and on its blueprint page', () => {
    const modules = getOrbitModulesByCategory('all');
    // The accents differ per module, so a per-module colour would be visible.
    expect(new Set(modules.map((mod) => mod.accentVar)).size).toBeGreaterThan(1);
    expect(modules.every((mod) => mod.status === 'planned')).toBe(true);

    const catalog = renderStudio();
    const cards = screen.getAllByTestId(/^orbit-module-card-/);
    expect(cards).toHaveLength(modules.length);
    for (const [index, card] of cards.entries()) {
      expect(moduleIcon(card, modules[index].icon).style.color).toBe('var(--color-muted)');
    }
    catalog.unmount();

    const biography = getOrbitModuleById('biography');
    expect(biography.accentVar).toBe('--color-gold');
    renderStudio('/studio/biography');
    expect(
      moduleIcon(screen.getByTestId('orbit-module-blueprint-biography'), biography.icon).style.color,
    ).toBe('var(--color-muted)');
  });

  it('gives its accent colour only to a ready module icon', () => {
    const ready: OrbitModuleManifest = {
      ...getOrbitModuleById('biography'),
      status: 'ready',
      accentVar: '--color-cyan',
    };
    render(
      <MemoryRouter>
        <OrbitModuleCard module={ready} presentation="leaf" />
      </MemoryRouter>,
    );

    expect(moduleIcon(screen.getByTestId('orbit-module-card-biography'), ready.icon).style.color)
      .toBe('var(--color-cyan)');
  });

  it('keeps every studio module brief and planned copy free of SEALED or milestone-unlock wording in zh and en (J3)', () => {
    const checkKeys = (dict: Record<string, string>, locale: string) => {
      for (const [key, value] of Object.entries(dict)) {
        if (
          /^module.*Brief$/.test(key)
          || key === 'studioStatusPlannedRoadmap'
          || key === 'studioPlannedBlueprintNote'
        ) {
          expect(value, `${locale}.${key} must never imply SEALED/user-unlock`).not.toMatch(/SEALED|解锁|unlock/i);
        }
      }
    };
    checkKeys(zhMessages as Record<string, string>, 'zh');
    checkKeys(enMessages as Record<string, string>, 'en');
  });

  it('keeps the grid mounted across filter changes with data-flip-id wrappers for FLIP reflow', () => {
    renderStudio();

    const grid = screen.getByTestId('orbit-studio-grid');
    expect(grid.querySelectorAll('[data-flip-id]')).toHaveLength(
      getOrbitModulesByCategory('all').length,
    );

    fireEvent.click(screen.getByTestId('studio-filter-experience'));

    // Same DOM node across the filter switch — the FLIP hook can animate survivors.
    expect(screen.getByTestId('orbit-studio-grid')).toBe(grid);
    expect(screen.getByTestId('orbit-studio-grid').querySelectorAll('[data-flip-id]')).toHaveLength(
      getOrbitModulesByCategory('experience').length,
    );
  });
});
