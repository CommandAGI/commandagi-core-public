/**
 * Words written as Markdown, where the shell shows them in a line of its own: an agent's reply, a note in a run's
 * conversation, a question, a search answer, release notes. DOM nodes from the parsed tree, never HTML: raw HTML in
 * the text stays the text it is, so another party's words are safe to draw (domain/world/markdown.js). The words keep
 * the size and colour of the place they are in, and a line break the writer typed stays a line break (editors.css,
 * `.md.md-text`).
 */
import { h } from './dom.js';
import { parseMarkdown } from '../../domain/world/markdown.js';
import { renderMarkdown } from './editors/doc-editor.js';
import { ensureEditorStyles } from './editors/save.js';

export function markdownText(text, cls = '') {
    // the `.md` rules are the editors' stylesheet's, which a dock or a settings page may be first to need
    if (typeof document?.querySelectorAll === 'function') void ensureEditorStyles();
    return h('div', { class: `md md-text${cls ? ` ${cls}` : ''}` }, renderMarkdown(parseMarkdown(String(text ?? ''))));
}
