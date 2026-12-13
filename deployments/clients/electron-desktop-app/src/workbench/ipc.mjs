/**
 * Who is asking, for every IPC call (main process). Only the workbench page answers: this app's window, its top frame,
 * on the local host's origin. One case is neither trusted nor an intruder: a call from our own window's top frame that
 * names no document — no `senderFrame`, a destroyed one, or one whose URL is empty. The packaged app at a fresh HOME's
 * first launch showed it (2026-09-30, under Xvfb): one `updates:state` call arrived naming our window's top frame with
 * URL "" while the webContents was on the workbench page — a document being replaced as it loads. That is "gone":
 * nothing is done and nothing is answered (a reply would reach no page that asked), rather than an "untrusted IPC
 * caller" error logged at every first launch. A frame on any other URL, a subframe, or another window stays untrusted.
 * Electron-free: the event and window are plain objects in node tests.
 */

/**
 * @param {{ sender?: unknown, senderFrame?: { url?: string, parent?: unknown, isDestroyed?: () => boolean } | null }} event
 * @param {{ webContents?: unknown } | null} win the app's one window (null when there is none)
 * @param {(url: string | undefined | null) => boolean} ownOrigin whether a URL is on the local host's origin
 * @returns {'trusted' | 'gone' | 'untrusted'}
 */
export function ipcCaller(event, win, ownOrigin) {
    if (!win || event?.sender !== win.webContents)
        return 'untrusted';
    const frame = event.senderFrame;
    if (frame?.parent)
        return 'untrusted';
    if (!frame || frame.isDestroyed?.() || frame.url === '')
        return 'gone';
    return ownOrigin(frame.url) ? 'trusted' : 'untrusted';
}
