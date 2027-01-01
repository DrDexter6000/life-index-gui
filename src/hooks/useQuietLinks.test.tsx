import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useQuietLinks } from './useQuietLinks';

function Page() {
  useQuietLinks();
  return (
    <main>
      <a href="/journal/one"><span>Entry</span></a>
      <a href="https://example.com/">Elsewhere</a>
      <p>Text</p>
    </main>
  );
}

const hover = (element: Element, pointerType = 'mouse') => {
  fireEvent(element, Object.assign(new MouseEvent('pointerover', { bubbles: true }), { pointerType }));
};

describe('useQuietLinks', () => {
  it('withholds the address of an in-app link only while the mouse rests on it', () => {
    render(<Page />);
    const link = screen.getByRole('link', { name: 'Entry' });
    hover(screen.getByText('Entry'));
    expect(link).not.toHaveAttribute('href');
    expect(screen.getByRole('link', { name: 'Entry' })).toBe(link);

    hover(screen.getByText('Text'));
    expect(link).toHaveAttribute('href', '/journal/one');
    expect(link).not.toHaveAttribute('role');
  });

  it.each(['pointerDown', 'keyDown'] as const)('gives the address back on %s, before the browser needs it', (event) => {
    render(<Page />);
    const link = screen.getByRole('link', { name: 'Entry' });
    hover(link);
    fireEvent[event](link);
    expect(link).toHaveAttribute('href', '/journal/one');
  });

  it('leaves other sites, touch and the focused link alone', () => {
    render(<Page />);
    const outside = screen.getByRole('link', { name: 'Elsewhere' });
    hover(outside);
    expect(outside).toHaveAttribute('href', 'https://example.com/');
    const link = screen.getByRole('link', { name: 'Entry' });
    hover(link, 'touch');
    expect(link).toHaveAttribute('href', '/journal/one');
    link.focus();
    hover(link);
    expect(link).toHaveAttribute('href', '/journal/one');
  });

  it('gives the address back when the page goes away', () => {
    const { unmount } = render(<Page />);
    const link = screen.getByRole('link', { name: 'Entry' });
    hover(link);
    unmount();
    expect(link).toHaveAttribute('href', '/journal/one');
  });
});
