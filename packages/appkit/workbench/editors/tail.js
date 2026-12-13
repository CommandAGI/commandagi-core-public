/**
 * The live tail (docs/regions.md § a growing file): a file that grows (the shell's events log, a `.jsonl` log) shown
 * as it grows, its end followed like a terminal, read only; and a G-code program's numbered lines (Open With). A run's
 * stream records open in the stream viewer (stream.js), which matches them first.
 */
import { h } from '../dom.js';
import { l10n } from '../i18n.js';
import { followFile } from '../../../runtime/adapters/files.js';
const firstLine = e => String(e?.message ?? e ?? l10n('workbench.ui.unknown-error', 'Unknown error')).split('\n')[0].slice(0, 200);
/** The last `n` non-empty lines of a text (a log's tail), and how many were cut. */
export function tail(text, n = 200) {
    const lines = String(text).split('\n');
    while (lines.length && lines.at(-1) === '')
        lines.pop();
    return { lines: lines.slice(-n), skipped: Math.max(0, lines.length - n), total: lines.length };
}

/** A records line's own moment (its `t`), or null for a line that has none (a program's line, a note without a stamp). */
const stampOf = line => { if (line[0] !== '{')
    return null; try {
    const t = Date.parse(JSON.parse(line).t);
    return Number.isFinite(t) ? t : null;
}
catch {
    return null;
} };

/**
 * The read-only raw tail of a file (a `.jsonl` log, a `.gcode` program) filling its pane. A file that grows is
 * followed (adapters/files.js followFile): the host says when it changed and only the bytes written since are read, so
 * a long log costs what its end costs. A source with no watcher (a cloud drive) is looked at every 2 s while shown and
 * still reads only what grew; a static source is read once. What is held is bounded: the lines past the hold are
 * counted, so the total stays the file's own.
 *
 * `clock` is the pane's own time. A file whose records stamp their moments (`t`) makes the pane time-bearing: the tail
 * registers their span with it, and stops at the playhead: the records up to that moment, and how many come after it.
 * A file with no stamps (a program, a plain log) shows all of it, which is the whole of what that file says.
 */
const TAIL_HOLD = 200_000;
const TAIL_LINES = 5000;
export function tailView({ source, path, kind, clock = null }) {
    return container => {
        const status = h('span', { class: 'tail-status' }), out = h('pre', { class: 'tail selectable', 'aria-label': l10n('workbench.ui.path-read-only', '{path} (read only)', { path }) });
        container.append(h('div', { class: 'tail-head' }, h('span', { class: 'tail-path', title: path }, path), status), out);
        let span = null, unregister = null;
        let alive = true, text = '', dropped = 0, shown = null, read = null, decoder = new TextDecoder(), follow = null;
        const at = () => { const t = clock?.time(); return Number.isFinite(t) ? t : null; };
        const paint = (force = false, scroll = false) => {
            if (!read || (!force && text === shown))
                return;
            // Follow the end like a terminal, unless the person scrolled up: read before the lines are replaced.
            const atEnd = shown === null || out.scrollTop + out.clientHeight >= out.scrollHeight - 8;
            shown = text;
            const stop = at();
            let keep = read.lines.length, stamped = false;
            // A record stamps its own moment; the first one after the playhead ends the tail (an unstamped line between
            // two records belongs after the one before it).
            if (stop !== null)
                for (let i = 0; i < read.lines.length; i++) {
                    const t = read.stamps[i];
                    if (t === null)
                        continue;
                    stamped = true;
                    if (t > stop) {
                        keep = i;
                        break;
                    }
                }
            const from = Math.max(0, keep - 500), lines = read.lines.slice(from, keep), later = read.lines.length - keep, first = dropped + read.skipped + from;
            out.textContent = (first > 0 ? `… ${first} earlier lines not shown\n` : '') + lines.map((l, i) => kind === 'gcode' ? `${String(first + i + 1).padStart(6)}  ${l}` : l).join('\n');
            if (scroll && atEnd)
                out.scrollTop = out.scrollHeight;
            status.textContent = l10n('workbench.ui.value-total-lines-read-only-value2', '{value} · {total} lines · read only{value2}', { value: kind === 'gcode' ? l10n('workbench.ui.program', 'Program') : l10n('workbench.ui.log', 'Log'), total: dropped + read.total, value2: follow ? l10n('workbench.ui.following', ' · following') : '' })
                + (stamped && later > 0 ? ' · ' + l10n('workbench.ui.to-the-playhead-count-more', 'to the playhead · {count} more', { count: later }) : '');
        };
        // The held text is tailed again after each chunk: what is shown is its end, and the count stays the file's own.
        const take = (bytes, { reset = false } = {}) => {
            if (reset) {
                text = '';
                dropped = 0;
                shown = null;
                decoder = new TextDecoder();
            }
            // A character is two bytes or more: a chunk boundary is not a character boundary.
            text += decoder.decode(bytes, { stream: true });
            if (text.length > TAIL_HOLD) {
                let cut = text.indexOf('\n', text.length - TAIL_HOLD);
                if (cut < 0)
                    cut = text.length - TAIL_HOLD;
                dropped += text.slice(0, cut + 1).split('\n').length - 1;
                text = text.slice(cut + 1);
            }
            if (!alive)
                return;
            const t = tail(text, TAIL_LINES);
            read = { lines: t.lines, stamps: kind === 'gcode' ? t.lines.map(() => null) : t.lines.map(stampOf), skipped: t.skipped, total: t.total };
            const stamps = read.stamps.filter(x => x !== null);
            if (stamps.length)
                span = { start: stamps[0], end: stamps.at(-1) };
            if (span && !unregister && clock?.register)
                unregister = clock.register(`tail:${path}`, { label: path.split('/').pop(), kind: 'records', span: () => span });
            paint(false, true);
        };
        const say = e => { if (alive)
            status.textContent = l10n('workbench.ui.could-not-read-firstline', 'Could not read: {firstLine}', { firstLine: firstLine(e) }); };
        follow = followFile(source, path, { onBytes: take, onError: say, everyMs: () => document.visibilityState === 'visible' ? 2000 : 10000 });
        if (!follow)
            void source.read(path).then(f => take(f.bytes, { reset: true }), say);
        // The playhead moves without the file changing: the same lines, cut at another moment.
        const off = clock?.subscribe(() => { if (alive)
            paint(true); });
        return () => { alive = false; follow?.close(); off?.(); unregister?.(); };
    };
}


export default {
    id: 'tail', name: 'Live tail', icon: 'path', extensions: ['.jsonl', '.gcode', '.nc', '.tap'], defaults: ['.jsonl'], capabilities: { edit: false, recording: true }, keepAlive: true,
    mount(container, file, ctx) {
        const path = ctx.path ?? file.path ?? file.name, kind = /\.(gcode|nc|tap)$/i.test(path) ? 'gcode' : 'jsonl';
        // It follows its file itself (followFile): the shell does not draw the pane again each time the file grows.
        if (ctx.surface)
            ctx.surface.followsFile = true;
        return tailView({ source: ctx.source, path, kind, clock: ctx.clock })(container);
    }
};
