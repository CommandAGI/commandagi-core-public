/**
 * The workbench window's frame, after jterm (owner 2026-11-07): the workbench's tabs live in the window's title-bar region
 * (packages/appkit/workbench/app.js titleBar). macOS keeps its native frame with the title bar hidden, so the traffic
 * lights stay where the system draws them, centred in the workbench's 32 px bar. Linux and Windows get no frame at all:
 * the workbench's bar drags the window and draws its own minimize, maximize and close (jterm: decorations false,
 * WindowControls). Plain JS, so tests/workbench/desktop-frame.test.mjs drives it with plain Node.
 */

/** The BrowserWindow options of the frame on `platform` (process.platform). */
export function windowChrome(platform) {
    if (platform === 'darwin')
        return { titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 9 } };
    return { frame: false };
}

/** What the workbench's title bar draws from the window: the restore glyph while maximized, no inset in full screen. */
export function frameState(win) {
    return { maximized: win.isMaximized(), fullscreen: win.isFullScreen() };
}

/** The window's events after which its frame state is told again. */
export const FRAME_EVENTS = ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'];

/**
 * The frame's acts the page may ask for (preload `commandagi.frame`), by IPC channel. Closing goes through the
 * window's own close, which the app turns into hiding to the tray.
 */
export const FRAME_ACTS = {
    'frame:minimize': win => win.minimize(),
    'frame:toggle-maximize': win => win.isMaximized() ? win.unmaximize() : win.maximize(),
    'frame:close': win => win.close(),
    'frame:state': win => frameState(win),
};
