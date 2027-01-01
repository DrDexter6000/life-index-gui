import { useEffect, useMemo, useRef } from 'react';
import DOMPurify from 'dompurify';
import { Marked, type Token, type Tokens } from 'marked';
import { attachmentUrl, isMediaFileUrl } from '@/lib/attachments';

interface MarkdownRendererProps {
  content: string;
  allowedJournalHrefs?: ReadonlySet<string>;
  /** Journal pages open with a drop cap when the text starts with real prose. */
  editorialDropCap?: boolean;
}

const DROP_CAP_MIN_LENGTH = 40;

function visibleText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === 'image') return '';
      if (token.type === 'br') return ' ';
      if ('tokens' in token && token.tokens) return visibleText(token.tokens);
      return 'text' in token ? String(token.text) : '';
    })
    .join('');
}

/** True when the first block is a plain paragraph long enough to carry a drop cap. */
function opensWithProse(content: string): boolean {
  const normalized = (content || '').replace(/\r\n?/g, '\n');
  const first = new Marked({ gfm: true, breaks: true })
    .lexer(normalized)
    .find((token) => token.type !== 'space' && token.type !== 'def');
  // `#tag` and a broken table row are paragraphs to the parser, but not prose.
  if (first?.type !== 'paragraph' || /^\s*[#>|]/.test(first.raw)) return false;
  const tokens = (first as Tokens.Paragraph).tokens;
  if (tokens[0]?.type === 'image') return false;
  const text = visibleText(tokens).replace(/\s+/g, ' ').trim();
  return [...text].length >= DROP_CAP_MIN_LENGTH;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderMarkdownToSafeHtml(
  content: string,
  allowedJournalHrefs?: ReadonlySet<string>,
): string {
  const normalized = (content || '').replace(/\r\n?/g, '\n');
  const parser = new Marked({ gfm: true, breaks: true });

  parser.use({
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag) {
        // Treat raw HTML in diary / model text as untrusted literal text.
        return escapeHtmlAttr(text);
      },
      heading({ tokens, depth }: Tokens.Heading) {
        const inner = this.parser.parseInline(tokens);
        if (depth === 1) {
          return `<h1 class="text-2xl font-bold mt-8 mb-4 pb-2 border-b border-white/[0.06]" style="color: var(--color-primary)">${inner}</h1>`;
        }
        if (depth === 2) {
          return `<h2 class="text-xl font-semibold mt-7 mb-3" style="color: var(--color-primary)">${inner}</h2>`;
        }
        return `<h3 class="text-lg font-semibold mt-5 mb-2" style="color: var(--color-primary)">${inner}</h3>`;
      },
      paragraph({ tokens }: Tokens.Paragraph) {
        const inner = this.parser.parseInline(tokens);
        return `<p class="leading-[1.8] mb-5 text-[0.9375rem]" style="color: var(--color-primary); font-family: var(--font-narrative)">${inner}</p>`;
      },
      strong({ tokens }: Tokens.Strong) {
        return `<strong style="color: var(--color-gold)">${this.parser.parseInline(tokens)}</strong>`;
      },
      em({ tokens }: Tokens.Em) {
        return `<em class="italic">${this.parser.parseInline(tokens)}</em>`;
      },
      codespan({ text }: Tokens.Codespan) {
        return `<code class="px-1.5 py-0.5 bg-[var(--color-ether-control)] rounded text-sm" style="color: var(--color-gold)">${escapeHtmlAttr(text)}</code>`;
      },
      code({ text }: Tokens.Code) {
        return `<pre class="border border-white/[0.06] rounded-xl p-4 overflow-x-auto my-4 text-sm" style="background: var(--color-void)"><code>${escapeHtmlAttr(text)}</code></pre>`;
      },
      blockquote({ tokens }: Tokens.Blockquote) {
        const inner = this.parser.parse(tokens);
        return `<blockquote class="border-l-4 pl-4 py-1 my-4 bg-[var(--color-ether-surface-ghost)] rounded-r-lg italic" style="border-left-color: var(--color-gold); color: var(--color-muted)">${inner}</blockquote>`;
      },
      list({ ordered, start, items }: Tokens.List) {
        const body = items
          .map((item) => {
            // The opening paragraph stays inline so it sits beside its marker;
            // anything after it (sub-list, quote, code) is a block of its own.
            const [first, ...rest] = item.tokens;
            const itemHtml = first
              ? this.parser.parse([first.type === 'paragraph' ? { ...first, type: 'text' } as Tokens.Text : first, ...rest])
              : '';
            return `<li class="ml-4 leading-[1.75] [&>ul]:mt-1.5 [&>ul]:mb-0 [&>ol]:mt-1.5 [&>ol]:mb-0" style="color: var(--color-primary)">${itemHtml}</li>`;
          })
          .join('');
        if (ordered) {
          const startAttr = typeof start === 'number' && start !== 1 ? ` start="${start}"` : '';
          return `<ol${startAttr} class="list-decimal list-inside mb-4 space-y-1.5" style="color: var(--color-primary)">${body}</ol>`;
        }
        return `<ul class="list-disc list-inside mb-4 space-y-1.5" style="color: var(--color-primary)">${body}</ul>`;
      },
      hr() {
        return '<hr class="border-white/[0.06] my-8" />';
      },
      table({ header, rows, align }: Tokens.Table) {
        const alignClass = (a: 'center' | 'left' | 'right' | null | undefined) => {
          if (a === 'right') return 'text-right';
          if (a === 'center') return 'text-center';
          return 'text-left';
        };
        const headCells = header
          .map(
            (cell, idx) =>
              `<th class="px-3.5 py-2.5 text-xs font-semibold uppercase tracking-wider whitespace-nowrap border-b border-white/[0.12] ${alignClass(align[idx])}" style="color: var(--color-gold)">${this.parser.parseInline(cell.tokens)}</th>`,
          )
          .join('');
        const bodyRows = rows
          .map((row) => {
            const cells = row
              .map((cell, idx) => {
                const compactToken = /^(?:\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)?)$/.test(cell.text.trim());
                return `<td class="px-3.5 py-2.5 align-top border-b border-white/[0.06] leading-relaxed ${compactToken ? 'whitespace-nowrap' : ''} ${alignClass(align[idx])}" style="color: var(--color-primary)">${this.parser.parseInline(cell.tokens)}</td>`;
              })
              .join('');
            return `<tr>${cells}</tr>`;
          })
          .join('');
        return `<div class="li-table-scroll rounded-xl border border-white/[0.08] bg-[var(--color-ether-surface-ghost)]"><table class="w-full border-collapse text-sm"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
      },
      image({ href, text }: Tokens.Image) {
        const resolved = attachmentUrl(href || '');
        return `<img src="${escapeHtmlAttr(resolved)}" alt="${escapeHtmlAttr(text || '')}" class="rounded-xl max-w-full my-4 border border-white/[0.06]" loading="lazy" />`;
      },
      link({ href, tokens }: Tokens.Link) {
        const url = href || '';
        const label = this.parser.parseInline(tokens);
        const isJournal = url === '/journal' || url.startsWith('/journal/');
        if (isJournal && allowedJournalHrefs && !allowedJournalHrefs.has(url)) {
          return label;
        }
        const resolved = isJournal ? url : attachmentUrl(url);
        const isAttachment = isMediaFileUrl(resolved);
        const isExternal = url.startsWith('http://') || url.startsWith('https://');
        const icon = isAttachment
          ? '<span class="material-symbols-outlined text-sm mr-1 align-text-bottom">download</span>'
          : isExternal
            ? '<span class="material-symbols-outlined text-sm mr-1 align-text-bottom">open_in_new</span>'
            : '';
        const downloadAttr = isAttachment ? ' download' : '';
        const targetAttr = isExternal || isAttachment ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a href="${escapeHtmlAttr(resolved)}" class="hover:text-[var(--color-gold)] transition-colors underline underline-offset-2 inline-flex items-center" style="color: var(--color-cyan)"${targetAttr}${downloadAttr}>${icon}${label}</a>`;
      },
    },
  });

  const rawHtml = parser.parse(normalized);
  const htmlString = typeof rawHtml === 'string' ? rawHtml : '';
  return DOMPurify.sanitize(htmlString, { ADD_ATTR: ['target'] });
}

/**
 * MarkdownRenderer — Full GFM Markdown renderer (headings, tables, ordered/unordered
 * lists, emphasis, links, images, code blocks, blockquotes) with DOMPurify sanitization
 * and strict verified-journal href allowlisting.
 */
export function MarkdownRenderer({
  content,
  allowedJournalHrefs,
  editorialDropCap = false,
}: MarkdownRendererProps) {
  // Keep the object identity stable: React rewrites the whole subtree whenever
  // it changes, and a re-render between mousedown and mouseup (an input losing
  // focus) would then swallow the reader's click on a link.
  const containerRef = useRef<HTMLDivElement>(null);
  const sanitizedHtml = useMemo(
    () => ({ __html: renderMarkdownToSafeHtml(content, allowedJournalHrefs) }),
    [allowedJournalHrefs, content],
  );
  const hasDropCap = useMemo(
    () => editorialDropCap && opensWithProse(content),
    [content, editorialDropCap],
  );

  // Only reveal the mobile right-edge scroll fade when a table actually overflows horizontally.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return undefined;
    const scrollers = [...root.querySelectorAll<HTMLElement>('.li-table-scroll')];
    if (scrollers.length === 0) return undefined;

    const sync = (el: HTMLElement) => {
      const hasRight = el.scrollWidth > el.clientWidth + 2
        && el.scrollLeft < el.scrollWidth - el.clientWidth - 2;
      if (hasRight) {
        el.setAttribute('data-overflow-right', 'true');
      } else {
        el.removeAttribute('data-overflow-right');
      }
    };

    const listeners: Array<() => void> = [];
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => scrollers.forEach(sync))
      : null;

    for (const el of scrollers) {
      sync(el);
      const onScroll = () => sync(el);
      el.addEventListener('scroll', onScroll, { passive: true });
      listeners.push(() => el.removeEventListener('scroll', onScroll));
      observer?.observe(el);
      const table = el.querySelector('table');
      if (table) observer?.observe(table);
    }

    return () => {
      listeners.forEach((off) => off());
      observer?.disconnect();
    };
  }, [sanitizedHtml]);

  return (
    <div
      ref={containerRef}
      className={`prose prose-invert max-w-none journal-content${hasDropCap ? ' journal-content--editorial' : ''}`}
      dangerouslySetInnerHTML={sanitizedHtml}
    />
  );
}
