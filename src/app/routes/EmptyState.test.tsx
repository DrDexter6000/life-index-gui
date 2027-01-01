import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import EmptyState from './EmptyState';
import { useUIStore } from '@/stores/ui';

describe('EmptyState', () => {
  beforeEach(() => {
    useUIStore.getState().setHomeActivated(false);
  });

  it('calls explicit onWriteClick without running default navigation', () => {
    const onWriteClick = vi.fn();
    render(
      <MemoryRouter initialEntries={['/onboarding']}>
        <Routes>
          <Route path="/onboarding" element={<EmptyState onWriteClick={onWriteClick} />} />
          <Route path="/home" element={<div data-testid="home-page">Home</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button'));
    expect(onWriteClick).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().homeActivated).toBe(false);
    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
  });

  it('defaults to setHomeActivated(true) and navigating to /home when onWriteClick is omitted', () => {
    render(
      <MemoryRouter initialEntries={['/onboarding']}>
        <Routes>
          <Route path="/onboarding" element={<EmptyState />} />
          <Route path="/home" element={<div data-testid="home-page">Home</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button'));
    expect(useUIStore.getState().homeActivated).toBe(true);
    expect(screen.getByTestId('home-page')).toBeInTheDocument();
  });
});
