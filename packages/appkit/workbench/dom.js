import { icon } from './icons.js';
export function h(tag, attrs = {}, ...children) { const n = document.createElement(tag); for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null)
        continue;
    if (key === 'class')
        n.className = value;
    else if (key === 'style' && typeof value === 'object')
        Object.assign(n.style, value);
    else if (key.startsWith('on'))
        n.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'text')
        n.textContent = value;
    else if (key in n)
        n[key] = value;
    else
        n.setAttribute(key, value);
} for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false)
        continue;
    n.append(child instanceof Node ? child : document.createTextNode(String(child)));
} return n; }
/**
 * The kit's checkbox and radio (docs/regions.md § naked components; `Checkbox` and `Radio` in @commandagi/ui): a native
 * input that style.css `.cagi-check` draws, so Space, forms and screen readers stay the browser's. `attrs` are h()'s.
 */
export function checkbox(attrs = {}) { return checkInput('checkbox', attrs); }
export function radio(attrs = {}) { return checkInput('radio', attrs); }
function checkInput(type, { class: cls, ...rest }) { return h('input', { type, ...rest, class: ['cagi-check', cls].filter(Boolean).join(' ') }); }
/**
 * A picture from a URL (an organisation's icon, an avatar, a logo). `fallback` (the letter glyph the other rows use)
 * shows until the picture has loaded, and stays when it does not load, so a person never sees the browser's
 * broken-image icon (owner, 2026-11-22).
 */
export function remoteImage(src, fallback, attrs = {}) {
    if (!src)
        return fallback;
    const img = h('img', { alt: '', ...attrs, src });
    img.addEventListener('load', () => fallback.replaceWith(img), { once: true });
    return fallback;
}
export function button(label, onClick, attrs = {}) { return h('button', { type: 'button', onClick, ...attrs }, label); }
/**
 * The element now in the page in place of `el`: `el` itself while it is in the page, else the one element a redraw put
 * at its place, found by the attribute that names it (`data-nav`, `data-dock`, `data-testid`, `id`) or its class and
 * accessible name. The shell draws its rails again on each render, so a button that had the focus (a menu's opener) is
 * a new element by the time the focus goes back to it.
 */
export function twinOf(el) {
    if (!(el instanceof Element) || el.isConnected)
        return el;
    const q = v => CSS.escape(v);
    const key = ['data-nav', 'data-dock', 'data-testid', 'id'].find(a => el.getAttribute(a));
    const at = key ? `${el.tagName}[${key}="${q(el.getAttribute(key))}"]`
        : el.classList.length && el.getAttribute('aria-label') ? `${el.tagName}${[...el.classList].map(c => '.' + q(c)).join('')}[aria-label="${q(el.getAttribute('aria-label'))}"]` : null;
    const found = at ? document.querySelectorAll(at) : [];
    return found.length === 1 ? found[0] : null;
}
/**
 * A toolbar's button (docs/regions.md § toolbars): a glyph of icons.js, never words. `label` is its accessible name and
 * the first line of its tooltip; `attrs.title`, when given, is the tooltip's second line (what it does in full).
 */
export function tool(glyph, label, onClick, attrs = {}) {
    const { class: cls, title, ...rest } = attrs;
    return h('button', { type: 'button', onClick, class: ['tool', cls].filter(Boolean).join(' '), title: title && title !== label ? `${label}\n${title}` : label, 'aria-label': label, 'data-icon': glyph, ...rest }, icon(glyph));
}
/** A tool that changes what a press does (play ⇄ pause): its glyph, name and tooltip's first line follow. */
export function retool(b, glyph, label) {
    const rest = b.title.includes('\n') ? b.title.slice(b.title.indexOf('\n')) : '';
    b.replaceChildren(icon(glyph));
    b.dataset.icon = glyph;
    b.setAttribute('aria-label', label);
    b.title = label + rest;
}
/** A hairline between a toolbar's groups of buttons. */
export const toolSep = () => h('span', { class: 'tool-sep', 'aria-hidden': 'true' });
/** Give a file to the person: in the Expo app, through its native share sheet (deployments/clients/expo-mobile-app/README.md); elsewhere, as a browser download. */
export function download(name, data, type = 'application/octet-stream') { if (window.ReactNativeWebView) {
    const blob = data instanceof Blob ? data : new Blob([data], { type }), r = new FileReader();
    r.onload = () => window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'save', id: crypto.randomUUID(), name, mime: type, base64: String(r.result).split(',')[1] ?? '' }));
    r.readAsDataURL(blob);
    return;
} const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type })); const a = h('a', { href: url, download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000); }
/** A read in flight: a small spinner and one line of words that never wraps (ellipsis when narrow). */
export function loading(words, attrs = {}) { return h('div', { class: 'loading-row', role: 'status', 'aria-live': 'polite', 'data-loading': '', ...attrs }, h('span', { class: 'loading-spin', 'aria-hidden': 'true' }), h('span', { class: 'loading-words' }, words)); }
/** The CommandAGI mark as one continuous path (appkit/ui LogoLoader's MARK_PATH: the looped square). */
const MARK_PATH = 'M4.635 8.265A3.63 3.63 0 1 1 8.265 4.635L8.265 19.365A3.63 3.63 0 1 1 4.635 15.735L19.365 15.735A3.63 3.63 0 1 1 15.735 19.365L15.735 4.635A3.63 3.63 0 1 1 19.365 8.265L4.635 8.265Z';
/** The mark's markup: a faint whole mark under a stroke that draws itself, holds, and unwinds (style.css .mark-loader). */
export const markLoaderSvg = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="${MARK_PATH}" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity=".16"/><path class="mark-loader-stroke" d="${MARK_PATH}" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" pathLength="1" stroke-dasharray="1 1"/></svg>`;
/**
 * A document or a view loading: the CommandAGI looped-square path animation, centered in its container.
 * When `label` is omitted or null/empty (the default for routine loads), renders only the centered animation with an
 * `aria-label` for screen readers (zero visible text). When `label` is provided (for multi-step/long operations),
 * renders a subtle centered caption underneath the animation.
 */
export function markLoading(label = null, opts = {}) {
    const { ariaLabel, class: cls, compact = false, ...attrs } = opts && typeof opts === 'object' ? opts : {};
    const text = typeof label === 'string' && label.trim() ? label.trim() : null;
    const mark = h('span', { class: 'mark-loader', 'aria-hidden': 'true' });
    mark.innerHTML = markLoaderSvg;
    const stack = h('div', { class: 'mark-loading-stack' }, mark, text ? h('span', { class: 'mark-loading-words' }, text) : null);
    return h('div', {
        class: ['cagi-loading-center', 'mark-loading', compact ? 'cagi-loading-compact' : '', cls].filter(Boolean).join(' '),
        role: 'status',
        'aria-live': 'polite',
        ...(text ? {} : { 'aria-label': ariaLabel || 'Loading' }),
        'data-loading': '',
        ...attrs,
    }, stack);
}
export function notice(message, tone = 'muted') { return h('div', { class: 'notice ' + tone }, message); }
export function money(n) { return n === null ? 'quote required' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(n); }
export function fileInput(accept, callback, multiple = false) { const input = h('input', { type: 'file', accept, multiple, onChange: () => callback(input.files) }); input.click(); return input; }
