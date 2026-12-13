/**
 * What every line-oriented G-code controller shares before a dialect is involved: a program becomes the lines that
 * are actually sent, each with its source line, so that a fault can say where it happened. It removes comments the way
 * core/gcode.js parseGcode removes them (`( … )` and `; …`) and drops blank lines and `%`. A line that a controller
 * could not take (non-printable bytes, longer than its line buffer) is a problem, never truncated.
 */
const PRINTABLE = /^[\x20-\x7e]+$/;
/**
 * -> { lines: [{ n, text }], problems: [string] }. `n` is the 1-based source line. `upper` upper-cases each line
 * (GRBL is case-insensitive and commandagi's preview parser upper-cases; Marlin keeps case for M117 text).
 */
export function programLines(text, { maxLine = 80, upper = false } = {}) {
    if (typeof text !== 'string')
        throw Error('program must be text');
    const lines = [], problems = [];
    text.split(/\r?\n/).forEach((raw, i) => {
        let line = raw.replace(/\([^)]*\)/g, '').split(';')[0].trim();
        if (!line || line === '%')
            return;
        if (upper)
            line = line.toUpperCase();
        if (!PRINTABLE.test(line))
            problems.push(`line ${i + 1}: non-printable characters`);
        else if (line.length > maxLine)
            problems.push(`line ${i + 1}: longer than the controller's ${maxLine}-character line buffer`);
        else
            lines.push({ n: i + 1, text: line });
    });
    return { lines, problems };
}
/** The largest S word in the program's lines, or null when there is none. */
export function maxSWord(lines) {
    let max = null;
    for (const { text } of lines)
        for (const m of text.matchAll(/S\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))/gi)) {
            const v = Number(m[1]);
            if (Number.isFinite(v) && (max === null || v > max))
                max = v;
        }
    return max;
}
/** A single line a controller may take: printable ASCII within its buffer. */
export const validLine = (line, maxLine = 80) => typeof line === 'string' && PRINTABLE.test(line) && line.length <= maxLine;
/** Printable spelling of a realtime byte for the record: `?`, `!`, `~` as themselves, others as `0x18`. */
export const byteLabel = b => /^[\x21-\x7e]$/.test(b) ? b : '0x' + b.charCodeAt(0).toString(16).padStart(2, '0');

/**
 * Bounds of the Marlin, Smoothieware and RRF bindings: no commissioned CNC cycle support. Extra axes require
 * reported letters, never a count or a guess. M-code parameters and display text are not motion axis words.
 */
export function motionProblems(lines, { axes = 'XYZ', dialect } = {}) {
    const out = [];
    for (const { n, text } of lines) {
        if (!/^(?:N\d+\s*)?(?:G\s*\d|[XYZABCUVW]\s*[+\-\d.])/i.test(text))
            continue;
        for (const m of text.matchAll(/G\s*(\d+(?:\.\d+)?)/gi)) {
            const g = Number(m[1]);
            if ([73, 74, 76, 81, 82, 83, 84, 85, 86, 87, 88, 89, 98, 99].includes(g))
                out.push(`line ${n}: G${m[1]}: CNC cycles are not supported by the ${dialect} binding; post-process as moves`);
        }
        for (const m of text.matchAll(/([ABCUVW])\s*[+\-]?(?:\d+(?:\.\d*)?|\.\d+)/gi)) {
            const axis = m[1].toUpperCase();
            if (!axes.includes(axis))
                out.push(`line ${n}: axis ${axis}: the ${dialect} binding has no reported ${axis} axis`);
        }
    }
    return out;
}
