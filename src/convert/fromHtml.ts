import { sanitizeHtml } from './sanitize';
import { MIME } from './shared';

/** Untrusted HTML as the Markdown the note editor understands. */
export async function markdownFromHtml(html: string): Promise<Blob> {
  const { htmlToMarkdown } = await import('../editors/note/markdown');
  return new Blob([htmlToMarkdown(sanitizeHtml(html))], { type: MIME.md });
}
