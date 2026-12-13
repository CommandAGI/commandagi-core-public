/** The Markdown document editor (source + preview + outline) is doc-editor.js. It loads on first use, or on hover to warm it. */
import { h } from '../dom.js';
import { dataUrl } from '../picture.js';
import { parseMarkdown } from '../../../domain/world/markdown.js';
import { viewPicture } from './view-picture.js';
const load = () => import('./doc-editor.js');
const IMAGE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
/** The rendered view's rules (editors.css `.md …`). */
const RULES = /^\.md(?=[\s>:.[]|$)/;
export default {
    load,
    id: 'doc', name: 'Document editor', extensions: ['.md', '.markdown'], defaults: true, capabilities: { edit: true },
    async mount(container, file, ctx) {
        return (await load()).openDoc(container, file, { source: ctx.source, path: ctx.path, onOpenPath: ctx.onOpenPath, state: ctx.state, surface: ctx.surface });
    },
    /**
     * The top of its page as the editor's preview renders it (docs/suggestions.md § previews): headings, lists, code
     * and tables, with the images it names beside it, in the theme.
     */
    async preview(file, ctx) {
        const text = new TextDecoder().decode(file.bytes.slice(0, 65536));
        if (!text.trim())
            return null;
        const { renderMarkdown } = await load(), images = [];
        // An image is carried as a data: URL: a picture loads nothing.
        const loadImage = src => {
            const p = ctx.read(src).then(f => f ? dataUrl(f.bytes, IMAGE[src.split('.').pop().toLowerCase()] ?? 'application/octet-stream') : null).catch(() => null);
            images.push(p);
            return p;
        };
        const page = h('article', { class: 'md' }, renderMarkdown(parseMarkdown(text), { loadImage }));
        await Promise.all(images);
        return viewPicture(page, ctx, { rules: RULES });
    }
};
