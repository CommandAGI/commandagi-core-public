/**
 * The preview page (`preview.html?file=<address>&width=<px>&height=<px>&theme=dark|light`; docs/suggestions.md § the
 * hosted renderer; the theme is the shell's, default dark):
 * one file's picture, drawn by the workbench's own previews (previews.js) and nothing else, with no shell around it. The
 * Drive's renderer (api-worker drive-thumbnail.ts) opens it in a headless browser and stores what it draws.
 *
 * It reads through the workbench's own sources: a cloud home through the platform door, cloud://home/user-commandagi/global and its
 * examples from the site's files, a share link through its door. The page holds no credential: the renderer's
 * read-only one is an httpOnly cookie (PREVIEW_COOKIE) that the site's worker forwards as the bearer of each read.
 *
 * The verdict, which the renderer polls: `window.__thumbReady = true` when the picture is on screen, else
 * `window.__thumbFailed = true` with the reason in `window.__thumbError`. A failed page drew nothing. With the verdict
 * it reports `window.__thumbDeps`, every address the picture read (previews.js `dependenciesOf`), which the renderer
 * keeps beside the picture so a change to one of them makes it stale.
 *
 * `window.__thumbTheme(theme)` draws the same file again in the other theme, in this page: the renderer loads the page
 * once and captures each theme (a second page load cost as much browser time as the first). It clears the verdict,
 * sets the theme as the shell's theme switch does, and puts it in the page's address, so the renderer knows the
 * verdict it then reads is that theme's.
 */
import { h } from './dom.js';
import { configurePreviews, preview, previewFor, failureOf, dependenciesOf } from './previews.js';
import { registry } from './editors/registry.js';
import './shell-previews.js';
import { registerBundled } from './bundled.js';
import { createAppRegistry } from './apps.js';
import { AccountSource, GlobalDrive, ShareSource } from '../../runtime/adapters/files.js';
import { parseAddress, SHIPPED_DRIVE, SHIPPED_ACCOUNT } from '../../domain/world/addresses.js';
import { previewOf, previewTheme, PREVIEW_SIZE } from '../../domain/world/previews.js';

const query = new URLSearchParams(location.search);
const pixels = (value, otherwise) => Math.round(Math.min(2048, Math.max(16, Number(value) || otherwise)));
const file = query.get('file'), width = pixels(query.get('width'), PREVIEW_SIZE.width), height = pixels(query.get('height'), PREVIEW_SIZE.height);
/** The card layout (docs/shares.md § link previews): a share link's unfurl picture, drawn at SHARE_CARD_SIZE. */
const card = query.get('card') === '1', cardTitle = query.get('title') ?? '', cardBy = query.get('by') ?? '';
/** The brand's name on a card: the same in every language, so it is no message to translate. */ // i18n-ignore
const BRAND = 'CommandAGI';
// The shell's theme, set as the shell sets it (settings.js): the stylesheet's tokens follow it, and so does each preview.
let theme = null;
function setTheme(next) {
    theme = previewTheme(next);
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=color-scheme]')?.setAttribute('content', theme);
}
setTheme(query.get('theme'));

function fail(reason) {
    window.__thumbError = String(reason?.message ?? reason).slice(0, 300);
    window.__thumbFailed = true;
}
/** Ready after two frames, so the picture is painted before the capture. */
const ready = () => requestAnimationFrame(() => requestAnimationFrame(() => { window.__thumbReady = true; }));

const json = async url => { const r = await fetch(url); if (!r.ok)
    throw Error(`${url}: HTTP ${r.status}`); return r.json(); }; // i18n-ignore: the renderer logs it; no person reads this page
/** A source whose listing is read when it is first read from. */
const later = make => { let made = null; return { read: path => (made ??= make()).then(s => s.read(path)) }; };
const sources = new Map();
/** The workbench's source for a drive, as the shell makes it (app.js), read-only. */
function sourceOf(drive) {
    if (!sources.has(drive))
        sources.set(drive, drive === SHIPPED_DRIVE ? later(async () => new GlobalDrive(await json('/fs/list/global.json'), (await json('/fs/list/examples.json')).map(e => e.name), { account: () => new AccountSource(SHIPPED_ACCOUNT) }))
            : drive.startsWith('cloud://home/') ? new AccountSource(drive.slice('cloud://home/'.length))
                : drive.startsWith('share://') ? new ShareSource(drive.slice('share://'.length), null)
                    : null);
    return sources.get(drive);
}
configurePreviews({
    locate: addr => { const { drive, path } = parseAddress(addr), source = sourceOf(drive); return source ? { source, path } : null; },
    theme: () => theme,
});

/** `url` drawn whole into a w × h canvas, centred (an image larger or smaller than the box is scaled to fit). */
async function canvasOf(url, w = width, ht = height) {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = img.naturalWidth && img.naturalHeight ? Math.min(w / img.naturalWidth, ht / img.naturalHeight) : 1;
    const dw = img.naturalWidth ? img.naturalWidth * k : w, dh = img.naturalHeight ? img.naturalHeight * k : ht;
    const canvas = h('canvas', { width: w, height: ht });
    canvas.getContext('2d').drawImage(img, (w - dw) / 2, (ht - dh) / 2, dw, dh);
    return canvas;
}
/**
 * A share link's card: the brand band, the file's own picture in the box the layout leaves for it, and the link's
 * title beneath. The picture is drawn at the size that box has, so the card's geometry is the stylesheet's (the card
 * itself is the captured element, and the browser is the compositor a Worker does not have).
 */
async function drawCard(row) {
    const subject = document.querySelector('[data-preview-subject]');
    Object.assign(subject.style, { width: `${width}px`, height: `${height}px` });
    subject.classList.add('card');
    const box = h('div', { class: 'card-picture' });
    subject.replaceChildren(
        h('div', { class: 'card-head' },
            h('span', { class: 'brand-logo', 'aria-hidden': 'true' }),
            h('span', { class: 'card-name' }, BRAND),
            // i18n-ignore: one picture serves every visitor of the link, so its words are the same for all of them.
            cardBy ? h('span', { class: 'card-by' }, `shared by ${cardBy}`) : null),
        box,
        h('div', { class: 'card-title' }, cardTitle || file.split('/').pop()));
    const at = box.getBoundingClientRect();
    const picture = await preview(file, { width: Math.round(at.width), height: Math.round(at.height) });
    if (!picture) {
        const why = failureOf(file, { width: Math.round(at.width), height: Math.round(at.height) });
        return fail(why ? `the ${row.id} preview failed: ${why}` : `the ${row.id} preview drew nothing, or ${file} could not be read`); // i18n-ignore: the renderer logs it; no person reads this page
    }
    box.replaceChildren(typeof picture.text === 'string' ? h('pre', { class: 'preview-text' }, picture.text) : await canvasOf(picture.url, Math.round(at.width), Math.round(at.height)));
    ready();
}

let bundled = null;
async function draw() {
    if (!file)
        return fail('no file: preview.html?file=<address>');
    parseAddress(file);
    const kind = query.get('kind');
    const row = previewOf(file, kind ? { kind } : null);
    if (!row)
        return fail(`no preview draws ${file.split('/').pop()}`); // i18n-ignore: the renderer logs it; no person reads this page
    // The bundled editors' previews join as they do in the shell, once; a page without the app bundle has the built-in ones.
    await (bundled ??= registerBundled({ editors: registry, apps: createAppRegistry() }).catch(() => null));
    if (!previewFor(file, kind ? { kind } : null))
        return fail(`the ${row.id} preview is not registered in this page`); // i18n-ignore: the renderer logs it; no person reads this page
    if (card)
        return drawCard(row);
    const picture = await preview(file, { width, height });
    if (!picture) {
        const why = failureOf(file, { width, height });
        return fail(why ? `the ${row.id} preview failed: ${why}` : `the ${row.id} preview drew nothing, or ${file} could not be read`); // i18n-ignore: the renderer logs it; no person reads this page
    }
    const subject = document.querySelector('[data-preview-subject]');
    Object.assign(subject.style, { width: `${width}px`, height: `${height}px` });
    subject.replaceChildren(typeof picture.text === 'string' ? h('pre', { class: 'preview-text' }, picture.text) : await canvasOf(picture.url));
    // Every file this picture read: the renderer keeps them, so a change to one of them makes the stored picture stale.
    window.__thumbDeps = dependenciesOf(file, { width, height });
    ready();
}
window.__thumbTheme = next => {
    window.__thumbReady = false;
    window.__thumbFailed = false;
    window.__thumbError = null;
    setTheme(next);
    const at = new URL(location.href);
    at.searchParams.set('theme', theme);
    history.replaceState(null, '', at);
    draw().catch(fail);
    return true;
};
draw().catch(fail);
