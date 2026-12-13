/**
 * Where a client keeps what it opens (owner 2026-11-07; docs/regions.md § where a document opens). It is chosen once,
 * from what the shell runs in (client.js clientKind), never from the window's width:
 *
 *   'titlebar'  the desktop app: tabs in the window's title bar, as jterm draws them (app.js titleBar)
 *   'page'      a desktop browser: one view per browser tab, on a navigation stack in that tab as a phone's is; a
 *               document opens in a new browser tab (pageHref) only with `files.openInNewTab` on
 *   'stack'     a phone or tablet (the phone app, a mobile browser): a navigation stack; opening pushes, back pops
 *
 * Pure: the shell holds the tabs, this module says what each act does to them.
 */
export function tabHome(kind) {
    if (kind === 'desktop-app')
        return 'titlebar';
    if (kind === 'phone-app' || kind === 'mobile-web')
        return 'stack';
    return 'page';
}

/**
 * The navigation stack: an ordered list of tabs, the last one shown. `push` adds one on top; `back` drops the top one;
 * `backTo` drops every tab above the one with that id (the browser's back may skip several entries at once). A stack
 * is never empty: `back` on one tab and `backTo` an id it does not hold leave it as it is.
 */
export const stackTop = stack => stack.at(-1) ?? null;
export const canGoBack = stack => stack.length > 1;
export const push = (stack, tab) => [...stack, tab];
export const back = stack => canGoBack(stack) ? stack.slice(0, -1) : stack;
export function backTo(stack, id) {
    const i = stack.findIndex(t => t.id === id);
    return i < 0 ? stack : stack.slice(0, i + 1);
}

/**
 * The address of a browser page that shows `tab`: a tab of one file is the file's own link (`/?open=/file?path=…`, the
 * link the boot already reads, shareable), any other tab carries its layout (`/?tab=…`, read once by the boot and then
 * kept in that page's session). `fileAddress(pane)` gives a file pane's address, or null.
 */
export function pageHref(tab, fileAddress, base = '/') {
    // `base` is the path the workbench is served at: `/` on a host, `/app` on commandagi.com, whose `/` is the site's
    // landing page (2026-11-13: every app opened from the hosted picker landed there).
    const ids = Object.keys(tab.panes);
    const only = ids.length === 1 ? tab.panes[ids[0]] : null;
    const file = only ? fileAddress(only) : null;
    if (file)
        return base + '?open=' + encodeURIComponent('/file?path=' + encodeURIComponent(file));
    return base + '?tab=' + encodeURIComponent(JSON.stringify(tab));
}

/** The tab a page was opened with (`?tab=`), or null; `valid` checks its shape (app.js validTab). */
export function tabOfPage(search, valid) {
    const raw = new URLSearchParams(search).get('tab');
    if (!raw)
        return null;
    try {
        const tab = JSON.parse(raw);
        return tab && typeof tab === 'object' && valid(tab) ? tab : null;
    }
    catch {
        return null;
    }
}
