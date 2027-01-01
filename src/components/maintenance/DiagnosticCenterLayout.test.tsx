import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DiagnosticCenterLayout from './DiagnosticCenterLayout';

const mockInvalidateQueries = vi.fn();

vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual('@tanstack/react-query');
  return {
    ...actual,
    useQueryClient: () => ({
      invalidateQueries: mockInvalidateQueries,
    }),
  };
});

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        diagnosticCenter: '诊断中心',
        diagnosticCenterSubtitle: '全局健康一目了然，下钻诊断与维护。',
        diagnosticNavHealth: '健康状态',
        diagnosticNavEntities: '实体图谱',
        diagnosticNavIndex: '索引诊断',
        diagnosticNavIndexTree: '目录树',
        healthRetry: '重新检查',
      };
      return map[key] ?? key;
    },
  }),
}));

function renderLayout(initialEntry = '/maintenance/health') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/maintenance" element={<DiagnosticCenterLayout />}>
            <Route path="health" element={<div data-testid="health-page">Health</div>} />
            <Route path="entities" element={<div data-testid="entities-page">Entities</div>} />
            <Route path="index" element={<div data-testid="index-page">Index</div>} />
            <Route path="index-tree" element={<div data-testid="index-tree-page">IndexTree</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('DiagnosticCenterLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the diagnostic center title and subtitle', () => {
    renderLayout();
    expect(screen.getByText('诊断中心')).toBeInTheDocument();
    expect(screen.getByText('全局健康一目了然，下钻诊断与维护。')).toBeInTheDocument();
  });

  it('renders sub-navigation with four items', () => {
    renderLayout();
    expect(screen.getByText('健康状态')).toBeInTheDocument();
    expect(screen.getByText('实体图谱')).toBeInTheDocument();
    expect(screen.getByText('索引诊断')).toBeInTheDocument();
    expect(screen.getByText('目录树')).toBeInTheDocument();
  });

  it('highlights only the active tab as selected', () => {
    renderLayout('/maintenance/entities');
    expect(screen.getByTestId('diagnostic-nav-diagnosticNavEntities')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('diagnostic-nav-diagnosticNavEntities')).toHaveAttribute(
      'data-sliding-active',
      'true',
    );
    for (const labelKey of ['diagnosticNavHealth', 'diagnosticNavIndex', 'diagnosticNavIndexTree']) {
      expect(screen.getByTestId(`diagnostic-nav-${labelKey}`)).toHaveAttribute('aria-selected', 'false');
    }
  });

  it('renders the four routes on the shared sliding capsule, each with its icon and label', () => {
    renderLayout();
    const nav = screen.getByTestId('diagnostic-subnav');
    const tablist = within(nav).getByRole('tablist', { name: '诊断中心' });

    // The SSOT capsule shell and its LiquidPill marker, not four bordered links.
    expect(tablist).toHaveClass('inline-flex', 'rounded-full', 'border-white/10');
    expect(tablist).toHaveAttribute('aria-label', '诊断中心');
    expect(within(tablist).getByTestId('sliding-capsule-indicator')).toBeInTheDocument();
    expect(within(nav).queryByRole('link')).not.toBeInTheDocument();
    expect(within(nav).getAllByRole('tab')).toHaveLength(4);

    const expected: [string, string, string][] = [
      ['diagnosticNavHealth', '健康状态', 'monitor_heart'],
      ['diagnosticNavEntities', '实体图谱', 'hub'],
      ['diagnosticNavIndex', '索引诊断', 'manage_search'],
      ['diagnosticNavIndexTree', '目录树', 'account_tree'],
    ];
    for (const [labelKey, label, icon] of expected) {
      // Icon is aria-hidden, so the accessible name is exactly the visible label.
      const tab = within(tablist).getByRole('tab', { name: label });
      expect(tab).toBe(screen.getByTestId(`diagnostic-nav-${labelKey}`));
      // Native buttons: focusable, and Enter / Space activate them like a click.
      expect(tab.tagName).toBe('BUTTON');
      expect(tab).toHaveAttribute('type', 'button');
      const glyph = tab.querySelector('.material-symbols-outlined');
      expect(glyph).toHaveTextContent(icon);
      expect(glyph).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('switches diagnostic routes from the capsule tabs', () => {
    renderLayout();
    expect(screen.getByTestId('health-page')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('diagnostic-nav-diagnosticNavEntities'));
    expect(screen.getByTestId('entities-page')).toBeInTheDocument();
    expect(screen.queryByTestId('health-page')).not.toBeInTheDocument();
    expect(screen.getByTestId('diagnostic-nav-diagnosticNavEntities')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('diagnostic-nav-diagnosticNavHealth')).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(screen.getByTestId('diagnostic-nav-diagnosticNavIndexTree'));
    expect(screen.getByTestId('index-tree-page')).toBeInTheDocument();
    expect(screen.getByTestId('diagnostic-nav-diagnosticNavIndexTree')).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps refresh outside the route tabs as a ghost pill page action', () => {
    renderLayout();
    const nav = screen.getByTestId('diagnostic-subnav');
    const refreshBtn = screen.getByTestId('diagnostic-refresh-button');

    expect(within(nav).getAllByRole('tab')).toHaveLength(4);
    expect(within(nav).queryByRole('link')).not.toBeInTheDocument();
    expect(nav).not.toContainElement(refreshBtn);
    expect(refreshBtn).toHaveClass('li-ghost-btn', 'rounded-full');
    expect(refreshBtn.parentElement).toContainElement(screen.getByTestId('diagnostic-back-to-panel'));
    // Exactly one re-check per page: the header's.
    expect(screen.getAllByRole('button', { name: '重新检查' })).toHaveLength(1);
  });

  it('refreshes all diagnostic queries when refresh is clicked', () => {
    renderLayout();
    const refreshBtn = screen.getByTestId('diagnostic-refresh-button');
    fireEvent.click(refreshBtn);
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['health'] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['index-diagnostics'] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['entities'] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['index-tree'] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['maintenance'] });
  });

  it('renders child route content through Outlet', () => {
    renderLayout('/maintenance/index-tree');
    expect(screen.getByTestId('index-tree-page')).toBeInTheDocument();
  });
});
