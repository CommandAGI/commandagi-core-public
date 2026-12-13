/**
 * A computer's notebook kernel (format `kernel`, dialect `python`, docs/devices.md § kernel): the interpreter a
 * notebook's cells run in, on the computer a host runs on. This is old commandagi's notebook execution (the Code app's
 * NotebookBody: a cell's source run by python3 on a computer embodiment through `spawn`, or on the platform's
 * serverless REPL, `/app/repl`) as a channel of the computer. So a cell run is an action like any other: the host
 * records it before it sends it, with its principal, under a standing grant (`send`). `stop` interrupts
 * (KeyboardInterrupt) and is always allowed. The kernel keeps its namespace between cells (a variable defined in one
 * cell is there in the next), as a notebook's kernel does.
 *
 * Pure: the command shape and the reply shape. packages/runtime/local-host/drivers/python-kernel.mjs runs the kernel.
 *
 * The channel is `{ dir: duplex, medium: records, format: kernel, dialect: python, transport: process }`. Its stream's
 * records.jsonl holds
 *   command { verb: 'execute', code, cell? }                   the cell's source, before it runs
 *   reply   { cell?, n, status: ok | error, outputs: [...] }   what it printed and returned, `n` the execution count
 *   state   { status: open | exited | unknown }
 *   note    stops, restarts, failures
 * An output is { kind: 'text' | 'error' | 'result' | 'image' | 'rich', value, mime? } — stdout, stderr, the last
 * expression's value, a picture (base64, `image/png` unless `mime` says otherwise) and any other MIME a value renders
 * itself as (`rich`, with its `mime`), as a notebook's outputs were.
 */
export const VERBS = Object.freeze(['execute']);
/** At most this much source in one cell (a larger program belongs in a file the cell imports). */
export const MAX_CODE = 256 * 1024;
/** At most this much output kept per cell. Beyond it the reply says that it cut the output; it never cuts silently. */
export const MAX_OUTPUT = 1024 * 1024;
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };
const CELL = /^[A-Za-z0-9._:-]{1,80}$/;
/** A kernel command record's action part, checked: { verb: 'execute', code, cell? }. */
export function validateKernelCommand(record) {
    if (record?.verb !== 'execute')
        return fail(`a kernel channel takes ${VERBS.join(', ')} (and stop), not ${record?.verb}`);
    if (typeof record.code !== 'string')
        fail('kernel execute is { verb: "execute", code: <source> }');
    if (record.code.length > MAX_CODE)
        fail(`a cell is at most ${MAX_CODE} characters`);
    if (record.cell !== undefined && (typeof record.cell !== 'string' || !CELL.test(record.cell)))
        fail('cell is a short id (letters, digits, . _ : -)');
    return { verb: 'execute', code: record.code, ...(record.cell !== undefined ? { cell: record.cell } : {}) };
}
const KINDS = new Set(['text', 'error', 'result', 'image', 'rich']);
/**
 * A reply's outputs, checked and bounded: [{ kind, value, mime? }] with at most MAX_OUTPUT characters in all. An
 * `image` is base64 (`image/png` by default); a `rich` output names the MIME its value is in, and without one it is
 * dropped, as an unreadable output would be.
 */
export function kernelOutputs(list) {
    const out = [];
    let left = MAX_OUTPUT;
    for (const o of Array.isArray(list) ? list : []) {
        if (!o || !KINDS.has(o.kind) || typeof o.value !== 'string' || !o.value)
            continue;
        const mime = o.kind === 'image' ? (typeof o.mime === 'string' && o.mime ? o.mime : 'image/png') : o.kind === 'rich' ? (typeof o.mime === 'string' ? o.mime : '') : '';
        if ((o.kind === 'image' || o.kind === 'rich') && !mime)
            continue;
        if (left <= 0)
            break;
        const value = o.value.length > left ? `${o.value.slice(0, left)}\n… output cut at ${MAX_OUTPUT} characters` : o.value;
        left -= value.length;
        out.push({ kind: o.kind, value, ...(mime ? { mime } : {}) });
    }
    return out;
}
