import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MarkdownRenderer } from './MarkdownRenderer';

it('keeps the rendered nodes across a parent re-render, so a click is never lost', () => {
  const { rerender } = render(<MarkdownRenderer content="[link](https://example.com)" />);
  const link = screen.getByRole('link');
  rerender(<MarkdownRenderer content="[link](https://example.com)" />);
  expect(screen.getByRole('link')).toBe(link);
});
