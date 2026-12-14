// Markdown for the text parts of a form. Raw HTML is never passed through:
// the spec allows markdown syntax only.

import { Marked } from 'marked';

const esc = (s) => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const SAFE_HREF = /^(https?:|mailto:|#)/i;

const md = new Marked({ gfm: true, breaks: false });
md.use({
  renderer: {
    html(token) {
      return esc(token.text ?? token.raw ?? '');
    },
    link(token) {
      const inner = this.parser.parseInline(token.tokens);
      if (!SAFE_HREF.test(token.href)) return inner;
      return `<a href="${esc(token.href)}" rel="noopener noreferrer" target="_blank">${inner}</a>`;
    },
    image(token) {
      return esc(token.text || '');
    },
  },
});

export function renderMarkdown(text) {
  return md.parse(text);
}
