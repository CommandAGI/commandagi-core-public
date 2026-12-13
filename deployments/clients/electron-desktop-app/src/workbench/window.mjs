/**
 * The app's one workbench window (main process). The local host outlives it: closing the window normally hides it to
 * the tray (main.ts), but a window can also really close — the page calls `window.close()`, which Electron honours
 * without a cancellable `close` event on the window, or it is destroyed some other way. A destroyed window must never
 * be touched again: every BrowserWindow method then throws "Object has been destroyed", which in a tray click or a
 * second instance is an uncaught main-process exception and a blocking error box. So the keeper forgets a window when
 * it closes, and `show()` opens a new one on the same local host when there is none.
 * Electron-free: `create` makes the window and `load` loads it, so node tests drive it with fakes.
 */

/**
 * @param {{ create: () => any, load: (w: any) => Promise<void>, canOpen?: () => boolean }} o `create` makes a
 *   BrowserWindow (it is current from then on, so the page's IPC is answered while it loads); `load` loads the
 *   workbench into it; `canOpen` says whether a window may be opened now (not while quitting).
 */
export function windowKeeper({ create, load, canOpen = () => true }) {
    let win = null, opening = null;
    const live = () => (win && !win.isDestroyed() ? win : null);
    const open = () => {
        if (opening) return opening;
        opening = (async () => {
            try {
                const w = create();
                win = w;
                w.once('closed', () => { if (win === w) win = null; });
                await load(w);
                return live() === w ? w : null;
            }
            finally { opening = null; }
        })();
        return opening;
    };
    return {
        /** The open window, or null (never a destroyed one). */
        current: live,
        /** Open a window (the one already opening, if any). */
        open,
        /** Bring the window forward, opening a new one if the last was closed. */
        async show() {
            const w = live();
            if (!w) return canOpen() ? open() : null;
            if (w.isMinimized()) w.restore();
            if (!w.isVisible()) w.show();
            w.focus();
            return w;
        },
    };
}
