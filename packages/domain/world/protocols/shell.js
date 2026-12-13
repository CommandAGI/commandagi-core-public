/**
 * A computer's shell channel (format `shell`, docs/devices.md § shell): a terminal on the computer a host runs on.
 * Pure: the command shapes, and reading what the terminal said back out of its stream. This module spawns no process.
 * packages/runtime/local-host/drivers/pty-shell.mjs does, and only after a principal arms the session.
 *
 * The channel is `{ dir: duplex, medium: bytes, format: shell, encoding: { type: raw } }`. Its stream folder holds
 *   data.bin        every byte the terminal said, in order (a raw capture: ANSI escapes and all)
 *   records.jsonl   what went in and when things came out:
 *                     command { verb: 'input', data }            text typed into the terminal (control characters too)
 *                     command { verb: 'resize', cols, rows }     the terminal's size changed (programs get SIGWINCH)
 *                     reply   { at, n }                          bytes [at, at + n) of data.bin arrived at t
 *                     state   { status: open | exited | unknown, code? }
 *                     note    arming, stops, failures
 * so the terminal at any moment t is data.bin up to the last reply at or before t (`outputAt`).
 *
 * This is old commandagi's PTY terminal (web-app-worker PtyTerminal.tsx over the VM runtime's `pty_open` /
 * `pty_input` / `pty_resize` / `pty-v1` bytes) as a channel: pty_input → `input`, pty_resize → `resize`, the pty-v1
 * byte stream → data.bin with its timing in reply records.
 */
export const VERBS = Object.freeze(['input', 'resize']);
/** At most this much text in one input command (the sender splits a larger paste and never truncates it). */
export const MAX_INPUT = 64 * 1024;
export const MAX_COLS = 1000, MAX_ROWS = 500;
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };
/** A shell command record's action part, checked: { verb: 'input', data } or { verb: 'resize', cols, rows }. */
export function validateShellCommand(record) {
    const verb = record?.verb;
    if (verb === 'input') {
        if (typeof record.data !== 'string')
            fail('shell input is { verb: "input", data: <text> }');
        if (!record.data.length)
            fail('shell input is empty');
        if (record.data.length > MAX_INPUT)
            fail(`shell input is at most ${MAX_INPUT} characters per command; send a longer paste in parts`);
        return { verb, data: record.data };
    }
    if (verb === 'resize') {
        const cols = record.cols, rows = record.rows;
        if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > MAX_COLS || rows > MAX_ROWS)
            fail(`shell resize is { verb: "resize", cols: 1..${MAX_COLS}, rows: 1..${MAX_ROWS} }`);
        return { verb, cols, rows };
    }
    return fail(`a shell channel takes ${VERBS.join(' or ')} (and arm, disarm), not ${verb}`);
}
/**
 * How to rebuild the terminal's screen at time t (ms): its size changes and its output, in the order they happened —
 * `[{ resize: [cols, rows] } | { write: [from, to] }]`, byte ranges of data.bin (never past `size`, the bytes there are).
 * A terminal emulator that applies these in order shows the screen as it was at t (the replay, workbench terminal.js):
 * full-screen programs included, which plain text cannot show. The first size is the first resize recorded, else
 * 80×24 (the driver's default).
 */
export function screenScript(records, t = Infinity, size = Infinity) {
    const events = [];
    (records ?? []).forEach((r, i) => {
        const at = Date.parse(r.t);
        if (!(at <= t))
            return;
        if (r.kind === 'reply' && Number.isInteger(r.at) && Number.isInteger(r.n) && r.n > 0)
            events.push({ at, i, op: { write: [r.at, r.at + r.n] } });
        else if (r.kind === 'command' && r.verb === 'resize' && Number.isInteger(r.cols) && Number.isInteger(r.rows))
            events.push({ at, i, op: { resize: [r.cols, r.rows] } });
    });
    events.sort((a, b) => a.at - b.at || a.i - b.i);
    const ops = [];
    const first = events.find(e => e.op.resize);
    ops.push({ resize: first ? first.op.resize : [80, 24] });
    let end = 0;
    for (const { op } of events) {
        if (op.resize) {
            const last = ops.at(-1);
            if (last.resize && end === 0)
                last.resize = op.resize;
            else
                ops.push(op);
            continue;
        }
        // Writes are the bytes not written yet, in file order (a repeated or overlapping reply range is written once).
        const from = Math.max(op.write[0], end), to = Math.min(op.write[1], size);
        if (to > from) {
            if (from > end)
                ops.push({ gap: [end, from] });
            ops.push({ write: [from, to] });
            end = to;
        }
    }
    return ops;
}
/** How many bytes of data.bin the terminal had said at time t (ms), from the stream's reply records. */
export function outputAt(records, t = Infinity) {
    let end = 0;
    for (const r of records ?? [])
        if (r.kind === 'reply' && Number.isInteger(r.at) && Number.isInteger(r.n) && Date.parse(r.t) <= t)
            end = Math.max(end, r.at + r.n);
    return end;
}
/** Where the recorded output is incomplete: reply ranges that leave a gap or run past the file (a partial copy). */
export function outputGaps(records, size) {
    const gaps = [];
    let end = 0;
    for (const r of (records ?? []).filter(r => r.kind === 'reply' && Number.isInteger(r.at)).sort((a, b) => a.at - b.at)) {
        if (r.at > end)
            gaps.push({ from: end, to: r.at });
        end = Math.max(end, r.at + r.n);
    }
    if (end > size)
        gaps.push({ from: size, to: end, missing: true });
    return gaps;
}
// CSI (ESC [ … final), OSC (ESC ] … BEL or ESC \), other two-byte escapes, and stray controls except \n and \t.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|[\u0000-\u0008\u000b-\u001f\u007f]/g;
/**
 * A terminal's bytes as plain text for reading (a replay, an agent): escapes removed, carriage returns resolved per
 * line (the last overwrite wins), backspaces applied. Not an emulator: it does not rebuild a full-screen program's screen.
 */
export function plainText(bytes) {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    return text.replace(/\r\n/g, '\n').split('\n').map(line => {
        const parts = line.replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g, '').split('\r');
        let out = '';
        for (const p of parts) {
            let seg = '';
            for (const ch of p)
                ch === '\b' ? (seg = seg.slice(0, -1)) : (seg += ch);
            out = seg + out.slice(seg.length);
        }
        return out.replace(ANSI, '');
    }).join('\n');
}
