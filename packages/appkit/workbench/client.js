/**
 * What the shell runs in, by one rule: 'desktop-app' (the Electron preload's `window.commandagi`), 'phone-app' (the
 * Expo WebView: `window.ReactNativeWebView`, its bridge says `isMobile`), 'mobile-web' (a phone or tablet browser: the
 * browser says mobile, or its primary pointer is a finger) or 'desktop-web'. The width of the window is no part of it:
 * a narrow desktop window is still a desktop browser.
 */
export function clientKind(win = globalThis) {
    if (win.ReactNativeWebView || win.commandagi?.isMobile)
        return 'phone-app';
    if (win.commandagi)
        return 'desktop-app';
    const nav = win.navigator ?? {};
    const ipad = nav.platform === 'MacIntel' && nav.maxTouchPoints > 1;
    if (nav.userAgentData?.mobile || ipad || /Android|iPhone|iPad|iPod|Mobile/.test(nav.userAgent ?? '') || win.matchMedia?.('(pointer: coarse)').matches)
        return 'mobile-web';
    return 'desktop-web';
}
/** The desktop app is offered only in a desktop browser: never inside an app, never on a phone or tablet. */
export const offersDesktopApp = kind => kind === 'desktop-web';
