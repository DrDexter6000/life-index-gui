import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { GlobalOverlay } from './GlobalOverlay';

describe('GlobalOverlay', () => {
  it('dims the decorative background without covering app content or clicks', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/recall']}>
        <GlobalOverlay />
      </MemoryRouter>,
    );

    const overlay = container.firstElementChild;
    expect(overlay).toHaveClass('pointer-events-none');
    expect((overlay as HTMLElement).style.zIndex).toBe('1');
    expect((overlay as HTMLElement).style.backgroundColor).toBe('black');
  });

  it('is a clean opacity-only scrim with no video or particle layers inside', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/recall']}>
        <GlobalOverlay />
      </MemoryRouter>,
    );

    const overlay = container.firstElementChild as HTMLElement;
    expect(overlay.childElementCount).toBe(0);
    expect(container.querySelector('video')).not.toBeInTheDocument();
    expect(container.querySelector('canvas')).not.toBeInTheDocument();
    expect(overlay).toHaveAttribute('data-target-opacity', '0.9');
  });

  it('keeps the Hero cover screen completely clear (opacity 0) on /', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <GlobalOverlay />
      </MemoryRouter>,
    );

    const overlay = container.firstElementChild as HTMLElement;
    expect(overlay).toHaveAttribute('data-target-opacity', '0');
  });

  it('uses the same unified 0.9 scrim on /home as on /recall and /archives', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/home']}>
        <GlobalOverlay />
      </MemoryRouter>,
    );

    const overlay = container.firstElementChild as HTMLElement;
    expect(overlay).toHaveAttribute('data-target-opacity', '0.9');
  });

  it('deepens the scrim slightly to 0.94 on long-form journal reading routes (F8)', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/journal/2026/05/life-index_2026-05-01_001']}>
        <GlobalOverlay />
      </MemoryRouter>,
    );

    const overlay = container.firstElementChild as HTMLElement;
    expect(overlay).toHaveAttribute('data-target-opacity', '0.94');
  });
});
