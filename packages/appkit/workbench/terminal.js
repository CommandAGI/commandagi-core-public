/**
 * A terminal: old commandagi's PtyTerminal (web-app-worker components/backends/PtyTerminal.tsx) without React. Same
 * xterm.js options (13px, blinking cursor, raw bytes in, keystrokes out, fit and report size), over a `shell` channel
 * instead of `pty-v1` socket frames.
 *
 * The app bundler copies xterm.js (@xterm/xterm 5.5, @xterm/addon-fit) into dist-apps/xterm/ (apps.json `copy`); it
 * loads on first use, so the workbench stays unbundled plain JS. An unbundled workbench gets a plain reader (text with
 * escapes removed, a line to send) and says so.
 *
 *   terminalView({ onData(text), onResize({ cols, rows }), label }) → { el, kind: 'xterm' | 'plain', ready, write(bytes),
 *                                                                     focus(), fit(), dispose() }
 * `el` can move between renders: a re-rendered card appends the same element again and keeps its terminal.
 */
import { h, button } from './dom.js';
import { plainText } from '../../domain/world/protocols/shell.js';
import { l10n } from './i18n.js';
const base = new URL('./dist-apps/xterm/', import.meta.url);
let loading = null;
const script = src => new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(Error(`${src} did not load`));
    document.head.append(s);
});
/** xterm.js and its fit addon (UMD globals) with their stylesheet; null when the workbench is not bundled. */
export function loadXterm() {
    loading ??= (async () => {
        if (!document.querySelector('link[data-xterm]')) {
            const link = h('link', { rel: 'stylesheet', href: new URL('xterm.css', base).href });
            link.dataset.xterm = '1';
            document.head.append(link);
        }
        await script(new URL('xterm.js', base).href);
        await script(new URL('addon-fit.js', base).href);
        // The serialize addon gives the replay its checkpoints.
        await script(new URL('addon-serialize.js', base).href);
        const Terminal = globalThis.Terminal, FitAddon = globalThis.FitAddon?.FitAddon, SerializeAddon = globalThis.SerializeAddon?.SerializeAddon;
        if (typeof Terminal !== 'function' || typeof FitAddon !== 'function' || typeof SerializeAddon !== 'function')
            throw Error('xterm.js loaded without its Terminal, FitAddon or SerializeAddon');
        return { Terminal, FitAddon, SerializeAddon };
    })().catch(e => { console.warn(`terminal: ${e.message}; using the plain reader`); return null; });
    return loading;
}
const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
/** The emulator's colours for the shell theme (`<html data-theme>`). Light keeps ANSI white and yellow readable on paper. */
const TERM_THEMES = {
    dark: { background: '#0a0a09', foreground: '#ededed', cursor: '#ededed', cursorAccent: '#0a0a09', selectionBackground: '#ffffff33' },
    light: { background: '#f7f7f8', foreground: '#18181b', cursor: '#18181b', cursorAccent: '#f7f7f8', selectionBackground: '#18181b26', white: '#6e6e73', brightWhite: '#3f3f46', yellow: '#946c00', brightYellow: '#7a5900' }
};
const termTheme = () => TERM_THEMES[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
/** Re-colours `term` when the shell theme changes → stop(). */
function followTheme(term) {
    const watch = new MutationObserver(() => { term.options.theme = termTheme(); });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => watch.disconnect();
}
export function terminalView({ onData, onResize, label = 'terminal' }) {
    const el = h('div', { class: 'terminal-view', 'aria-label': label });
    const pending = [];
    let term = null, fit = null, plain = null, disposed = false, observer = null, unfollow = null;
    const view = {
        el, kind: 'loading',
        write(bytes) { if (term)
            term.write(bytes);
        else if (plain)
            plain.write(bytes);
        else
            pending.push(bytes); },
        focus() { term?.focus(); plain?.focus(); },
        fit() { if (!term || !fit || !el.isConnected)
            return; try {
            fit.fit();
        }
        catch { /* not measured yet */ } },
        dispose() { disposed = true; observer?.disconnect(); unfollow?.(); try {
            term?.dispose();
        }
        catch { /* gone */ } }
    };
    view.ready = loadXterm().then(lib => {
        if (disposed)
            return view;
        if (!lib) {
            plain = plainReader(el, onData);
            view.kind = 'plain';
        }
        else {
            // Old commandagi's PtyTerminal options, with the shell's monospace font.
            term = new lib.Terminal({ fontSize: 13, cursorBlink: true, convertEol: false, fontFamily: cssVar('--font-mono', 'ui-monospace, monospace'), theme: termTheme() });
            unfollow = followTheme(term);
            fit = new lib.FitAddon();
            term.loadAddon(fit);
            term.open(el);
            term.onData(data => onData?.(data));
            term.onResize(({ cols, rows }) => onResize?.({ cols, rows }));
            observer = new ResizeObserver(() => view.fit());
            observer.observe(el);
            view.kind = 'xterm';
            view.fit();
            onResize?.({ cols: term.cols, rows: term.rows });
        }
        for (const b of pending.splice(0))
            view.write(b);
        return view;
    });
    return view;
}
/**
 * The replay: a read-only emulator fed the stream's sizes and output in order up to the playhead (protocols/shell.js
 * screenScript), so a full-screen program (vim, htop) shows its real screen. Forward writes only the new ops; back
 * restarts from the nearest checkpoint (a serialize-addon snapshot every CHECKPOINT bytes).
 *
 *   terminalReplay({ bytes: Uint8Array, label }) → { el, kind: 'xterm' | 'plain', ready, show(ops), text() }
 */
const CHECKPOINT = 256 * 1024;
export function terminalReplay({ bytes, label = l10n('workbench.ui.terminal-replay', 'Terminal replay') }) {
    const el = h('div', { class: 'terminal-view terminal-replay', 'aria-label': label });
    let term = null, ser = null, plain = null, applied = [], checkpoints = [], latest = null, drawing = null, unfollow = null;
    const same = (a, b) => a.write ? !!b.write && a.write[0] === b.write[0] && a.write[1] === b.write[1] : a.resize ? !!b.resize && a.resize[0] === b.resize[0] && a.resize[1] === b.resize[1] : JSON.stringify(a) === JSON.stringify(b);
    const write = data => new Promise(r => term.write(data, r));
    const bytesOf = ops => ops.reduce((n, o) => n + (o.write ? o.write[1] - o.write[0] : 0), 0);
    /** Apply ops[from…] onto the current screen (which has ops[0…from) applied). */
    async function apply(ops, from) {
        let written = bytesOf(ops.slice(0, from)), since = checkpoints.at(-1)?.written ?? 0;
        for (let i = from; i < ops.length; i++) {
            const op = ops[i];
            if (op.resize)
                term.resize(op.resize[0], op.resize[1]);
            else if (op.write) {
                await write(bytes.subarray(op.write[0], op.write[1]));
                written += op.write[1] - op.write[0];
                if (written - since >= CHECKPOINT) {
                    checkpoints.push({ index: i + 1, written, cols: term.cols, rows: term.rows, state: ser.serialize() });
                    since = written;
                }
            }
        }
    }
    async function draw(ops) {
        if (plain)
            return plain(ops);
        const prefix = applied.length <= ops.length && applied.every((o, i) => same(o, ops[i]));
        if (prefix)
            await apply(ops, applied.length);
        else {
            // Back or elsewhere: start from the latest snapshot both histories share, else a blank screen.
            const cp = [...checkpoints].reverse().find(c => c.index <= ops.length && ops.slice(0, c.index).every((o, i) => same(o, applied[i])));
            checkpoints = cp ? checkpoints.filter(c => c.index <= cp.index) : [];
            term.reset();
            if (cp) {
                term.resize(cp.cols, cp.rows);
                await write(cp.state);
            }
            await apply(ops, cp ? cp.index : 0);
        }
        applied = ops.slice();
    }
    const view = {
        el, kind: 'loading',
        /** The screen after `ops` (screenScript up to the playhead). While one draws, only the newest waits. */
        show(ops) {
            latest = ops;
            if (!term && !plain)
                return Promise.resolve();
            return drawing ??= (async () => {
                try {
                    while (latest) {
                        const next = latest;
                        latest = null;
                        await draw(next);
                    }
                }
                finally {
                    drawing = null;
                }
            })();
        },
        /** The screen as text, for copying. */
        text() {
            if (!term)
                return el.textContent ?? '';
            const b = term.buffer.active, lines = [];
            for (let i = 0; i < b.length; i++)
                lines.push(b.getLine(i)?.translateToString(true) ?? '');
            return lines.join('\n').replace(/\n+$/, '');
        },
        dispose() { unfollow?.(); try {
            term?.dispose();
        }
        catch { /* gone */ } }
    };
    view.ready = loadXterm().then(async lib => {
        if (!lib) {
            // No emulator: the text at the playhead, escapes removed; a full-screen program's screen is not rebuilt.
            const pre = h('pre', { class: 'source-code selectable devices-terminal' });
            el.append(h('p', { class: 'muted' }, l10n('workbench.ui.plain-reader-this-workbench-was-not', 'Plain reader: this workbench was not bundled, so the screen is not rebuilt (text only).')), pre);
            plain = ops => { const end = Math.max(0, ...ops.filter(o => o.write).map(o => o.write[1])); pre.textContent = plainText(bytes.slice(0, end)) || l10n('workbench.ui.nothing-said-yet-2', '(nothing said yet)'); };
            view.kind = 'plain';
        }
        else {
            term = new lib.Terminal({ fontSize: 13, cursorBlink: false, disableStdin: true, convertEol: false, scrollback: 5000, fontFamily: cssVar('--font-mono', 'ui-monospace, monospace'), theme: termTheme() });
            unfollow = followTheme(term);
            ser = new lib.SerializeAddon();
            term.loadAddon(ser);
            term.open(el);
            view.kind = 'xterm';
        }
        if (latest)
            await view.show(latest);
        return view;
    });
    return view;
}
/** Without xterm.js: the output as plain text, a line to send, ctrl-c. */
function plainReader(el, onData) {
    const chunks = [];
    const screen = h('pre', { class: 'source-code selectable devices-terminal', tabIndex: 0 });
    const line = h('input', { type: 'text', spellcheck: false, autocomplete: 'off', placeholder: l10n('workbench.ui.a-line-for-the-shell-enter', 'A line for the shell (Enter sends it)'), 'aria-label': l10n('workbench.ui.terminal-input', 'Terminal input'), style: { fontFamily: 'var(--font-mono, monospace)', flex: '1' } });
    const send = () => { const v = line.value; line.value = ''; onData?.(v + '\n'); };
    line.addEventListener('keydown', e => { if (e.key === 'Enter') {
        e.preventDefault();
        send();
    } });
    el.append(h('p', { class: 'muted' }, l10n('workbench.ui.plain-reader-this-workbench-was-not-2', 'Plain reader: this workbench was not bundled (pnpm workbench:bundle), so there is no terminal emulator; full-screen programs will not draw.')), screen, h('div', { class: 'toolbar' }, line, button(l10n('workbench.ui.send', 'Send'), send), button(l10n('workbench.ui.ctrl-c', 'ctrl-c'), () => onData?.('\u0003'), { title: l10n('workbench.ui.interrupt-what-runs-in-the-shell', 'Interrupt what runs in the shell') })));
    return {
        write(bytes) {
            chunks.push(bytes);
            const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
            let at = 0;
            for (const c of chunks) {
                all.set(c, at);
                at += c.length;
            }
            screen.textContent = plainText(all.slice(-65536));
            screen.scrollTop = screen.scrollHeight;
        },
        focus() { line.focus(); }
    };
}
