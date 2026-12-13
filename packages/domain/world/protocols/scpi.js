/**
 * SCPI over a raw socket (RIGOL DP832 / DS1054Z on 5555, Siglent SDG1032X on 5025): one line in, a reply line out for a
 * query. Pure grammar and the supply's rating check; the socket is packages/runtime/local-host/drivers/scpi-tcp.mjs.
 * A set point above an output's rating, and a changing line this grammar does not read, are refused here, before anything
 * is sent. The instrument's own over-voltage and over-current protection stays the first line
 * (commissioning/plans/electronics-bench.md).
 */
export const PORT = 5555;

/** Ratings by the model that `*IDN?` names; a channel's `limits.outputs` replaces them. */
export const RATINGS = Object.freeze({
    DP832: { CH1: { volt: 30, curr: 3 }, CH2: { volt: 30, curr: 3 }, CH3: { volt: 5, curr: 3 } }
});
/** What stop sends, by model: the safing verb on every output. A model without an entry has no output to switch off. */
export const SAFING = Object.freeze({
    DP832: ['OUTP CH1,OFF', 'OUTP CH2,OFF', 'OUTP CH3,OFF'],
    SDG1032X: ['C1:OUTP OFF', 'C2:OUTP OFF']
});

/**
 * The instrument's own error queue (`SYST:ERR?`): what it says of the last command it refused. A written line is an
 * ack from the socket, not from the instrument, so a driver reads this queue after each one. Only models that have the
 * queue answer it; a channel's `config.errorQueue` overrides the list.
 */
export const ERROR_QUERY = 'SYST:ERR?';
export const ERROR_QUEUE_MODELS = Object.freeze(['DP832', 'DS1054Z', 'SDG1032X']);

/** `+0,"No error"` → null; `-113,"Undefined header"` → { code: -113, message }. Throws on a reply that is not an entry. */
export function parseErrorQueue(text) {
    const m = /^\s*([+-]?\d+)\s*(?:,\s*(.*?)\s*)?$/.exec(String(text));
    if (!m)
        throw Error(`not an error-queue entry: "${String(text).slice(0, 80)}"`);
    const code = Number(m[1]);
    if (code === 0)
        return null;
    return { code, message: (m[2] ?? '').replace(/^"|"$/g, '') };
}

export function parseIdn(text) {
    const [manufacturer, model, serial, version] = String(text).split(',').map(s => s.trim());
    if (!manufacturer || !model)
        throw Error(`not a SCPI identity: "${String(text).slice(0, 80)}"`);
    return { manufacturer, model: model.toUpperCase().replace(/^DP832A$/, 'DP832'), serial, version, text: String(text).trim() };
}

/** A command line: one command, no terminator inside, printable ASCII. */
export function checkLine(text) {
    if (typeof text !== 'string' || !text.trim())
        throw Error('a SCPI command is a non-empty line');
    if (/[\r\n;]/.test(text))
        throw Error('one command per line: no newline and no ";" (a second command would pass the checks)');
    if (!/^[\x20-\x7e]+$/.test(text) || text.length > 256)
        throw Error('a SCPI command is printable ASCII, at most 256 characters');
    return text.trim();
}

export const isQuery = line => /\?$/.test(line.trim().split(/\s+/)[0]);

/** The safing verb: switches outputs off. Always allowed to any principal with any grant. */
export const isSafing = line => /^(?:[A-Za-z0-9]+:)?:?OUTP(?:UT)?(?::STAT(?:E)?)?\s+(?:CH[1-3]\s*,\s*)?(?:OFF|0)\s*$/i.test(line);

/** Asks a supply which output a bare VOLT, CURR or APPL addresses. */
export const SELECTED_QUERY = 'INST?';

/** `CH2` → 'CH2'; any other reply (a model that answers otherwise, a number) names no output, so it is null. */
export function parseSelected(text) {
    const m = /^\s*(CH[1-3])\s*$/i.exec(String(text));
    return m ? m[1].toUpperCase() : null;
}

const NUM = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(m?)([VA]?)$/i;
function number(arg, unit) {
    const m = NUM.exec(arg.trim());
    if (!m)
        throw Error(`set point "${arg.trim()}" is not a number${unit}: a named value (MAX, UP) is not checked, so it is refused`);
    const v = Number(m[1]) * (m[2] === 'm' ? 1e-3 : 1);
    if (m[3] && m[3].toUpperCase() !== unit)
        throw Error(`set point "${arg.trim()}" has the wrong unit (${unit})`);
    return v;
}

const SELECT = /^:?INST(?:RUMENT)?(?::SEL(?:ECT)?)?\s+(CH[1-3])$/i;
const NSELECT = /^:?INST(?:RUMENT)?:NSEL(?:ECT)?\s+([1-3])$/i;
const APPLY = /^:?APPL(?:Y)?\s+(.+)$/i;
const LEVEL = /^:?(?:SOUR(?:CE)?([1-3])?:)?(VOLT(?:AGE)?|CURR(?:ENT)?)(?:(?::LEV(?:EL)?)?(?::IMM(?:EDIATE)?)?(?::AMPL(?:ITUDE)?)?|(?::LEV(?:EL)?)?:TRIG(?:GERED)?(?::AMPL(?:ITUDE)?)?|:PROT(?:ECTION)?(?::LEV(?:EL)?)?)\s+(.+)$/i;
/** Lines that set no level: an output's switch and clearing the status registers. */
const NO_LEVEL = /^(?::?OUTP(?:UT)?(?::STAT(?:E)?)?\s+(?:CH[1-3]\s*,\s*)?(?:ON|OFF|1|0)|\*CLS)$/i;

/** True for a level line that addresses whichever output is selected: it can be judged only against that output. */
export function namesNoOutput(line) {
    const apply = APPLY.exec(line);
    if (apply)
        return !/^CH[1-3]$/i.test(apply[1].split(',')[0].trim());
    const set = LEVEL.exec(line);
    return !!set && !set[1];
}

/**
 * Throws when the line would set a supply output above its rating, or when it changes the supply in a way this grammar
 * does not read: a bound fails closed, so `*RST`, `*RCL`, tracking and the rest are refused, not passed. The headers are
 * the DP800 Programming Guide's, each in its short and long form. `selected` is the output a bare VOLT / CURR / APPL
 * addresses, or null when it is not known: such a line is then refused, because no output's rating can be said to hold.
 */
export function checkSupply(line, ratings, selected = null) {
    const addressed = () => {
        if (!selected)
            throw Error(`"${line}" names no output and the selected output is not known, so no rating can hold for it: not sent. Name the output (:SOUR3:VOLT, APPL CH3,…)`);
        return selected;
    };
    if (SELECT.test(line) || NSELECT.test(line))
        return;
    const limit = (ch, kind, value) => {
        const rated = ratings[ch];
        if (!rated)
            throw Error(`${ch} is not an output of this supply`);
        const max = rated[kind];
        if (!(value >= 0) || value > max)
            throw Error(`${kind === 'volt' ? 'voltage' : 'current'} ${value} ${kind === 'volt' ? 'V' : 'A'} on ${ch} is outside its rating 0..${max}: not sent`);
    };
    const apply = APPLY.exec(line);
    if (apply) {
        const args = apply[1].split(',').map(a => a.trim());
        const named = /^CH[1-3]$/i.test(args[0]) ? args.shift().toUpperCase() : null;
        if (args.length > 2)
            throw Error(`"${line}" is not understood: APPLY takes an output, a voltage and a current: not sent`);
        const ch = named ?? addressed();
        if (args[0] !== undefined)
            limit(ch, 'volt', number(args[0], 'V'));
        if (args[1] !== undefined)
            limit(ch, 'curr', number(args[1], 'A'));
        return;
    }
    const set = LEVEL.exec(line);
    if (set) {
        const ch = set[1] ? `CH${set[1]}` : addressed();
        const volt = /^V/i.test(set[2]);
        limit(ch, volt ? 'volt' : 'curr', number(set[3], volt ? 'V' : 'A'));
        return;
    }
    if (NO_LEVEL.test(line))
        return;
    throw Error(`"${line}" is not understood by the supply's bounds, so they cannot hold for it: not sent`);
}
