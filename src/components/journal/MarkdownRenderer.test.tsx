import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MarkdownRenderer } from './MarkdownRenderer';

describe('MarkdownRenderer', () => {
  it('strips script tags to prevent XSS', () => {
    const xss = '<script>alert("xss")</script>';
    render(<MarkdownRenderer content={xss} />);
    const container = document.querySelector('.prose');
    // No raw <script> tag must survive in the rendered HTML
    expect(container?.innerHTML).not.toContain('<script>');
    expect(container?.innerHTML).not.toContain('</script>');
  });

  it('strips onerror handlers in img tags to prevent XSS', () => {
    const xss = '<img src=x onerror="alert(1)">';
    render(<MarkdownRenderer content={xss} />);
    const container = document.querySelector('.prose');
    // No onerror attribute must survive as an actual HTML attribute
    const imgTags = container?.querySelectorAll('img');
    if (imgTags && imgTags.length > 0) {
      imgTags.forEach((img) => {
        expect(img.getAttribute('onerror')).toBeNull();
      });
    }
    // Also verify no raw <img ... onerror= in innerHTML
    expect(container?.innerHTML).not.toMatch(/<img[^>]*\bonerror\b/i);
  });

  it('renders basic markdown headers correctly', () => {
    render(<MarkdownRenderer content="# Hello" />);
    const h1 = document.querySelector('h1');
    expect(h1).toBeInTheDocument();
    expect(h1?.textContent).toBe('Hello');
  });

  it('renders bold text correctly', () => {
    render(<MarkdownRenderer content="**bold text**" />);
    const strong = document.querySelector('strong');
    expect(strong).toBeInTheDocument();
    expect(strong?.textContent).toBe('bold text');
  });

  it('renders links correctly', () => {
    render(<MarkdownRenderer content="[click me](https://example.com)" />);
    const link = screen.getByText('click me');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('preserves canonical journal routes and can restrict them to a verified allowlist', () => {
    const verified = '/journal/2026/07/life-index_2026-07-22_001';
    const unverified = '/journal/2026/07/life-index_2026-07-22_002';
    render(
      <MarkdownRenderer
        content={`[verified](${verified}) [unverified](${unverified})`}
        allowedJournalHrefs={new Set([verified])}
      />,
    );

    expect(screen.getByRole('link', { name: 'verified' })).toHaveAttribute('href', verified);
    expect(screen.getByText('unverified').closest('a')).toBeNull();
  });

  it('gives resolved media-file attachment links the download icon, download attr, and new tab', () => {
    render(
      <MarkdownRenderer
        content={[
          '[报告.pdf](../attachments/2026/12/report.pdf)',
          '[图片.png](attachments/2026/12/photo.png)',
        ].join(' ')}
      />,
    );

    const pdfLink = screen.getByRole('link', { name: /报告\.pdf/ });
    expect(pdfLink.getAttribute('href')).toBe('/api/v1/media/file/attachments/2026/12/report.pdf');
    expect(pdfLink).toHaveAttribute('download');
    expect(pdfLink).toHaveAttribute('target', '_blank');
    expect(pdfLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(pdfLink.textContent).toContain('download');

    const imgLink = screen.getByRole('link', { name: /图片\.png/ });
    expect(imgLink.getAttribute('href')).toBe('/api/v1/media/file/attachments/2026/12/photo.png');
    expect(imgLink).toHaveAttribute('download');
    expect(imgLink).toHaveAttribute('target', '_blank');
  });

  it('leaves ordinary in-app journal links free of download affordances', () => {
    const verified = '/journal/2026/07/life-index_2026-07-22_001';
    render(
      <MarkdownRenderer
        content={`[某天的日记](${verified})`}
        allowedJournalHrefs={new Set([verified])}
      />,
    );

    const journalLink = screen.getByRole('link', { name: '某天的日记' });
    expect(journalLink.getAttribute('href')).toBe(verified);
    expect(journalLink).not.toHaveAttribute('download');
    expect(journalLink).not.toHaveAttribute('target');
    expect(journalLink.textContent).not.toContain('download');
    expect(journalLink.textContent).not.toContain('open_in_new');
  });

  it('keeps external links clickable when journal links are restricted', () => {
    render(
      <MarkdownRenderer
        content="[external](https://example.com) [invalid journal](/journal/../secret)"
        allowedJournalHrefs={new Set()}
      />,
    );

    expect(screen.getByRole('link', { name: /external/ })).toHaveAttribute('href', 'https://example.com');
    expect(screen.getByText('invalid journal').closest('a')).toBeNull();
  });

  it('sanitizes dangerous links (javascript: URI)', () => {
    render(<MarkdownRenderer content="[evil](javascript:alert(1))" />);
    const link = document.querySelector('a');
    // DOMPurify strips javascript: URIs — either the link is removed or href is cleaned
    if (link) {
      const href = link.getAttribute('href');
      expect(href === null || !/^javascript:/i.test(href)).toBe(true);
    }
  });

  it('wraps body prose in <p> after an H1 title with CRLF or single newline so drop-cap applies consistently', () => {
    const { container } = render(
      <MarkdownRenderer content={'# 西湖冬日漫步\r\n\r\n午后沿着苏堤走了半圈，阳光落进水面，整个人安静下来。'} />,
    );
    const h1 = container.querySelector('h1');
    const firstP = container.querySelector('p');
    expect(h1?.textContent).toBe('西湖冬日漫步');
    expect(firstP?.textContent).toBe('午后沿着苏堤走了半圈，阳光落进水面，整个人安静下来。');
  });

  it('renders GFM markdown tables and ordered lists cleanly', () => {
    const markdown = [
      '| 次序 | 日期 | 内容 |',
      '|---|---|---|',
      '| 1 | 2026-04-24 | 返程整理 |',
      '| 2 | 2026-09-12 | 同学小聚 |',
      '',
      '1. 第一项',
      '2. 第二项',
    ].join('\n');

    const { container } = render(<MarkdownRenderer content={markdown} />);
    const table = container.querySelector('table');
    expect(table).toBeInTheDocument();
    expect(table?.querySelectorAll('thead th')).toHaveLength(3);
    expect(table?.querySelectorAll('tbody tr')).toHaveLength(2);
    table?.querySelectorAll('thead th').forEach((cell) => {
      expect(cell).toHaveClass('whitespace-nowrap');
    });
    const firstRowCells = table?.querySelectorAll('tbody tr:first-child td');
    expect(firstRowCells?.[0]).toHaveClass('whitespace-nowrap');
    expect(firstRowCells?.[1]).toHaveClass('whitespace-nowrap');
    expect(firstRowCells?.[2]).not.toHaveClass('whitespace-nowrap');
    expect(container.querySelectorAll('ol li')).toHaveLength(2);
  });

  it('puts tables in one scroller that signals more columns only when overflowing', () => {
    const { container } = render(<MarkdownRenderer content={'| a | b |\n|---|---|\n| 1 | 2 |'} />);
    const scroller = container.querySelector('table')?.parentElement as HTMLElement;
    expect(scroller?.tagName).toBe('DIV');
    expect(scroller).toHaveClass('li-table-scroll');
    expect(scroller).not.toHaveAttribute('data-overflow-right');

    Object.defineProperties(scroller, {
      scrollWidth: { configurable: true, value: 600 },
      clientWidth: { configurable: true, value: 320 },
    });
    scroller.dispatchEvent(new Event('scroll'));
    expect(scroller).toHaveAttribute('data-overflow-right', 'true');
  });

  describe('editorial drop cap', () => {
    const prose = '午后沿着苏堤走了半圈，阳光落进水面，整个人慢慢安静下来，什么都没有想，只听见风从柳枝之间穿过去的声音。';
    const hasDropCap = (content: string, editorialDropCap?: boolean) => {
      const { container, unmount } = render(
        <MarkdownRenderer content={content} editorialDropCap={editorialDropCap} />,
      );
      const result = container.querySelector('.journal-content')?.classList.contains('journal-content--editorial');
      unmount();
      return result;
    };

    it('is opt-in and starts at 40 visible characters', () => {
      expect(hasDropCap(prose)).toBe(false);
      expect(hasDropCap(prose, true)).toBe(true);
      expect(hasDropCap(`\r\n\r\n${prose}`, true)).toBe(true);
      expect(hasDropCap('字'.repeat(40), true)).toBe(true);
      expect(hasDropCap('字'.repeat(39), true)).toBe(false);
      // Markup and link targets are not visible text.
      expect(hasDropCap(`**短句** [链接](https://example.com/${'a'.repeat(60)})`, true)).toBe(false);
      expect(hasDropCap(`**${'字'.repeat(40)}**`, true)).toBe(true);
    });

    it.each([
      ['heading', `# ${prose}`],
      ['hashtag', `#${prose}`],
      ['underlined heading', `${prose}\n===`],
      ['quote', `> ${prose}`],
      ['dash list', `- ${prose}`],
      ['star list', `* ${prose}`],
      ['plus list', `+ ${prose}`],
      ['ordered list', `1. ${prose}`],
      ['code', `\`\`\`\n${prose}\n\`\`\``],
      ['table', `| ${prose} |\n|---|\n| 1 |`],
      ['rule', `---\n\n${prose}`],
      ['picture', `![photo](attachments/a.jpg) ${prose}`],
    ])('never applies when the text opens with a %s', (_name, content) => {
      expect(hasDropCap(content, true)).toBe(false);
    });
  });

  describe('list items that hold more than one line of text', () => {
    const itemTexts = (container: HTMLElement) =>
      [...container.querySelectorAll('.prose > * > li')].map((li) => li.textContent?.trim());

    it('keeps an indented sub-list inside its parent item', () => {
      const { container } = render(<MarkdownRenderer content={'- 行李\n  - 护照\n  - **药**\n- 机票'} />);
      expect(container.querySelectorAll('.prose > ul > li')).toHaveLength(2);
      const nested = container.querySelectorAll('.prose > ul > li > ul > li');
      expect([...nested].map((li) => li.textContent)).toEqual(['护照', '药']);
      expect(nested[1].querySelector('strong')).toBeInTheDocument();
    });

    it('renders items separated by blank lines with the marker beside the text', () => {
      const { container } = render(<MarkdownRenderer content={'1. 早上\n\n2. 晚上\n\n   第二段'} />);
      expect(itemTexts(container)[0]).toBe('早上');
      expect(container.querySelector('ol > li')?.firstElementChild).toBeNull();
      expect(container.querySelectorAll('ol > li')[1].querySelector('p')).toHaveTextContent('第二段');
    });

    it('renders quotes, code and tick boxes inside items', () => {
      const { container } = render(
        <MarkdownRenderer content={'- 她说\n  > 慢慢来\n- 命令\n  ```\n  ls\n  ```\n- [x] 做完了'} />,
      );
      expect(container.querySelector('li blockquote')).toHaveTextContent('慢慢来');
      expect(container.querySelector('li pre')).toHaveTextContent('ls');
      expect(container.querySelector<HTMLInputElement>('li input[type="checkbox"]')?.checked).toBe(true);
    });
  });
});
