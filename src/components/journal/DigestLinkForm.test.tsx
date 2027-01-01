import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DigestLinkForm } from './DigestLinkForm';
import { journalAPI } from '@/lib/api-client';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/api-client', () => ({ journalAPI: { search: vi.fn() } }));

const LINKED = 'Journals/2026/12/life-index_2026-12-01_001.md';
const FREE = 'Journals/2026/12/life-index_2026-12-02_001.md';

function submit(text: string) {
  fireEvent.change(screen.getByTestId('digest-link-input'), { target: { value: text } });
  fireEvent.click(screen.getByTestId('digest-link-add-button'));
}

describe('DigestLinkForm', () => {
  beforeEach(() => vi.mocked(journalAPI.search).mockReset());

  it('finds entries by words and links the picked one, hiding those already linked', async () => {
    vi.mocked(journalAPI.search).mockResolvedValue({
      results: [
        { id: 'a', relPath: LINKED, title: '已关联', date: '2026-12-01' },
        { id: 'b', relPath: FREE, title: '湖边晨走', date: '2026-12-02' },
      ],
    } as never);
    const onAdd = vi.fn().mockResolvedValue(true);
    render(<DigestLinkForm linkedPaths={[LINKED]} pending={false} onAdd={onAdd} />);

    submit('晨走');
    fireEvent.click(await screen.findByRole('button', { name: /湖边晨走/ }));

    expect(screen.queryByText('已关联')).toBeNull();
    expect(onAdd).toHaveBeenCalledWith(FREE, expect.objectContaining({ title: '湖边晨走' }));
    await waitFor(() => expect(screen.getByTestId('digest-link-input')).toHaveValue(''));
  });

  it('links a pasted path directly and reports an empty search', async () => {
    const onAdd = vi.fn().mockResolvedValue(false);
    render(<DigestLinkForm linkedPaths={[]} pending={false} onAdd={onAdd} />);
    submit(FREE);
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(FREE, undefined));
    expect(journalAPI.search).not.toHaveBeenCalled();

    vi.mocked(journalAPI.search).mockResolvedValue({ results: [] } as never);
    submit('没有的词');
    expect(await screen.findByText('digestRelatedNoMatch')).toBeInTheDocument();
  });

  it('searches on Enter without submitting the form around it, and not while an IME composes', async () => {
    vi.mocked(journalAPI.search).mockResolvedValue({ results: [] } as never);
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <DigestLinkForm linkedPaths={[]} pending={false} onAdd={vi.fn()} />
      </form>,
    );
    const input = screen.getByTestId('digest-link-input');
    fireEvent.change(input, { target: { value: '晨走' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(journalAPI.search).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(journalAPI.search).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('digest-link-add-button'));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
