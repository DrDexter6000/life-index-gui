/**
 * The CLI writes `# <title>` as the first line of a journal body, while the GUI
 * shows the title in its own header. These helpers keep the two in step without
 * ever touching a heading the user wrote under a different name.
 */

export const TITLE_MAX_LENGTH = 20;

/** Drop the leading H1 line(s) that merely repeat the entry title. */
export function stripTitleHeading(
  content: string,
  title: string,
): { body: string; stripped: boolean } {
  const cleanTitle = title.trim();
  let body = content;
  let stripped = false;
  while (cleanTitle) {
    const match = body.match(/^\s*#[ \t]+([^\r\n]+)(?:(?:\r?\n){1,2}|$)/);
    if (!match || match[1].trim() !== cleanTitle) break;
    body = body.slice(match[0].length);
    stripped = true;
  }
  return { body, stripped };
}

/** Put exactly one `# <title>` line back on top of an edited body. */
export function withTitleHeading(body: string, title: string): string {
  return `# ${title.trim()}\n\n${stripTitleHeading(body, title).body}`;
}
