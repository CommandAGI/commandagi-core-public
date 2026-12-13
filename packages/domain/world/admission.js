/**
 * The admission gate of a channel's declared bounds (docs/devices.md § the admission gate): its `verbs`, its
 * `minIntervalMs`, its `bounds`, the unit's `interlocks` (declared-bounds.js) and a program's reach, the same on every
 * driver, a channel with no driver included, and at every door. A driver's own rules hold after it. Pure, but for
 * gatedSession's clock.
 */
import { channelVerbs } from './drivers.js';
import { boundsRefusal, boundedValues, interlockRefusal, interlockTrips, stateValue } from './declared-bounds.js';
import { gcodeReader, parseGcode } from './gcode.js';
import { isSafingCommand } from './safing.js';
import { workholdingAdmission } from './machining.js';

/**
 * Whether a command counts for `minIntervalMs`: arming changes a gate and a retry of it is not a rate, and a program's
 * lines go at the driver's pace.
 */
const paced = (record, channel) => !isSafingCommand(record, channel) && record?.verb !== 'arm' && record?.verb !== 'run';
/**
 * Why `record` may not go to `channel`, or null. `lastAt` and `now` are in ms, the time of the last command admitted and
 * this one's. Safing passes at any rate and in any list. A record with no verb (a raw line) is not a verb the list names,
 * so a channel that lists verbs refuses it. → null, or { text, status }: what the note and the caller are told.
 */
export function channelAdmission(channel, record, { lastAt = null, now = 0 } = {}) {
    if (isSafingCommand(record, channel))
        return null;
    const what = record?.verb ? String(record.verb).slice(0, 60) : 'a line with no verb';
    if (Array.isArray(channel?.verbs)) {
        const verbs = [...new Set([...channelVerbs(channel).map(v => v.verb), ...channel.verbs])];
        if (!record?.verb || !verbs.includes(record.verb))
            return { status: 422, rule: 'verbs', text: `${what} refused, not sent: not a verb this channel allows (${verbs.join(', ')})` };
    }
    if (paced(record, channel) && Number.isFinite(channel?.minIntervalMs) && lastAt !== null && now - lastAt < channel.minIntervalMs)
        return { status: 429, rule: 'minIntervalMs', text: `${what} refused, not sent: too fast (at least ${channel.minIntervalMs} ms apart, the channel's minIntervalMs)` };
    return null;
}

const AXIS_NAMES = ['X', 'Y', 'Z'];
const round3 = v => Math.round(v * 1000) / 1000;
/** A GRBL settings write, `$<n>=<value>`: the controller's configuration, a person's confirmed act (docs/devices.md § a guided calibration of a G-code machine). */
const SETTING_WRITE = /^\$\d+=\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*$/;
/** How close a program may come to a declared limit and pass: under G-code's own rounding of three decimals. */
const REACH_TOLERANCE_MM = 1e-3;
/**
 * Where an axis's home stands in a limit's reach, in mm from its low end, or null: `spec` is 'min', 'max', or a number of
 * mm from the low end (a declared position's `at`, or the definition's `travel_from`).
 */
const anchorMm = (spec, mm) => spec === 'min' ? 0 : spec === 'max' ? mm : typeof spec === 'number' && Number.isFinite(spec) ? spec : null;
/** One axis's word of a `travel_from` or a declared `at`: 'min' | 'max' | [per axis 'min' | 'max' | mm]. */
const anchorOf = (spec, i) => Array.isArray(spec) ? spec[i] ?? null : spec ?? null;
/** Why a declared `at` cannot be read, or null: 'min', 'max', or three of 'min' | 'max' | mm from the low end. */
export function declaredAtError(at) {
    if (at === undefined || at === 'min' || at === 'max')
        return null;
    const word = v => v === 'min' || v === 'max' || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
    return Array.isArray(at) && at.length === 3 && at.every(word) ? null : `declare-position: at must be "min", "max" or [x, y, z] of "min", "max" or mm from the low end of the travel (got ${JSON.stringify(at)})`;
}
/**
 * Why `extents` (gcode.js) do not fit `limits`, in `what`'s words, or null. `axes`: the axes to judge (by default, all).
 * `line`: name the program's line. `anchors`: per axis, where the session's home or declared position stands in the
 * travel (`anchorMm`); an axis with one is held to the box [-anchor, travel - anchor] around its home, not only its span.
 * `origins`: per axis, the machine position (MPos, mm) the home or declaration read; with an anchor too, the G53 words
 * of that axis are held to the same box in machine coordinates, [origin - anchor, origin - anchor + travel].
 */
function outOfReach(limits, extents, what, { axes = AXIS_NAMES, line = true, anchors = null, origins = null } = {}) {
    const at = entry => line ? ` (line ${entry.line})` : '';
    if (extents.unread.length)
        return { status: 422, text: `${what} refused, not sent: its extents cannot be read, so it is not known to fit ${limits[0].of}: ${extents.unread.slice(0, 3).join('; ')}` };
    for (const { of, mm } of limits)
        for (const [i, axis] of AXIS_NAMES.entries()) {
            if (!(mm[i] > 0) || !axes.includes(axis))
                continue;
            const a = anchors ? anchorMm(anchors[i], mm[i]) : null, r = extents.reach?.[axis];
            if (a !== null && r) {
                const where = a === 0 ? 'its low end' : a === mm[i] ? 'its high end' : `${a} mm from its low end`;
                if (r.low < -a - REACH_TOLERANCE_MM)
                    return { status: 422, text: `${what} refused, not sent: it goes ${-r.low} mm below the home on ${axis}${at({ line: r.lowLine })}, and the home is at ${where} of the ${mm[i]} mm of ${of}, so ${a} mm is the most it may go that way` };
                if (r.high > mm[i] - a + REACH_TOLERANCE_MM)
                    return { status: 422, text: `${what} refused, not sent: it goes ${r.high} mm above the home on ${axis}${at({ line: r.highLine })}, and the home is at ${where} of the ${mm[i]} mm of ${of}, so ${round3(mm[i] - a)} mm is the most it may go that way` };
            }
            const o = origins?.[i], w = extents.words?.[axis];
            if (a !== null && Number.isFinite(o) && w) {
                const lo = round3(o - a), hi = round3(lo + mm[i]), box = `the ${mm[i]} mm of ${of} that stand from ${lo} to ${hi} in machine coordinates (the home read MPos ${o} and stands ${a} mm from the low end)`;
                if (w.low < lo - REACH_TOLERANCE_MM)
                    return { status: 422, text: `${what} refused, not sent: its G53 move goes to ${w.low} on ${axis}${at({ line: w.lowLine })}, below ${box}` };
                if (w.high > hi + REACH_TOLERANCE_MM)
                    return { status: 422, text: `${what} refused, not sent: its G53 move goes to ${w.high} on ${axis}${at({ line: w.highLine })}, above ${box}` };
            }
            const span = extents.span[axis], machine = extents.machine[axis];
            if (span?.mm > mm[i] + REACH_TOLERANCE_MM)
                return { status: 422, text: `${what} refused, not sent: it spans ${span.mm} mm on ${axis}${at(span)}, over the ${mm[i]} mm of ${of}` };
            if (machine?.mm > mm[i] + REACH_TOLERANCE_MM)
                return { status: 422, text: `${what} refused, not sent: its G53 moves reach ${machine.mm} mm on ${axis}${at(machine)}, over the ${mm[i]} mm of ${of}` };
        }
    return null;
}
/**
 * Why a program may not run within the channel's declared limits (`channel.programLimits`, `programLimitsOf`), or null.
 * First the program alone: each axis compares its span with the limit, and a G53 move, in machine coordinates, its
 * size. Then, given the session's `reach` (`lineReach`), each line as the machine will move it, from where the session
 * left it, through the work offset read from the controller (`reach.program`): the same judgement as a line sent alone.
 * A print host runs the file itself, so `hostPlace` (`lineReach` `program`) is what it said just now, and it stands for the session's reach.
 * A channel with no limit is not bounded here. A program whose motion cannot be read is refused with the reason: nobody
 * can say it stays within the machine, and no person is there to judge it.
 */
export function programReach(channel, program, reach = null, hostPlace = null) {
    const limits = channel?.programLimits;
    if (!limits?.length)
        return null;
    let extents;
    try {
        extents = parseGcode(String(program ?? '')).extents;
    }
    catch (e) {
        return outOfReach(limits, { unread: [e.message] }, 'a program');
    }
    return outOfReach(limits, extents, 'a program') ?? reach?.program(program, hostPlace) ?? null;
}

/** A controller's own commands that move nothing: `$$`, `$X`, `$I`, `$G`, `$#`, `$N`, `$C`, `$SLP`, `$10=1`, and the status and resume bytes. */
const STILL_LINE = /^(?:\$|\$\$|\$X|\$I|\$G|\$#|\$N|\$C|\$SLP|\$\d+=[\d.]*|\$RST=[$#*]|\?|~)$/;
/** A line of one realtime byte, or its label, and the safing lines of linuxcncrsh: what each does to the place of the tool. */
const RESET_BYTE = /^(?:\x18|0x18)$/i, JOG_CANCEL_BYTE = /^(?:\x85|0x85)$/i, FEED_HOLD_BYTE = /^!$/, LINUXCNC_LOSES = /^SET\s+(?:ABORT|ESTOP|HOME|UNHOME)\b/;
/** A hold is a pause: a resume ends the move where it was told to go, and whatever ends it otherwise says so. */
const HOLDS = new Set(['hold', 'pause']);
/** A principal's statement that the head stands where the controller reports it: on a machine with no homing switches, it stands for a home. */
const DECLARE = 'declare-position';
const homeVerb = record => record?.verb === 'home' || record?.verb === DECLARE;
const GRBL_HOME = /^\$H([XYZ]*)$/, G28_HOME = /^G0*28(?![\d.])(.*)$/;
/** How each controller is asked for its place, for a refusal to say. */
const readLineOf = channel => channel.format === 'linuxcnc-rsh' ? 'get rel_act_pos' : channel.dialect === 'marlin' || channel.dialect === 'smoothie' ? 'M114' : '$#';
const textOf = raw => String(raw).replace(/\([^)]*\)/g, '').split(';')[0].trim().toUpperCase();
/**
 * The axes (indexes) a line homes on this channel, or null when it homes none. G28 homes only on Marlin: on GRBL and
 * LinuxCNC it goes to a stored position, and on Smoothie the driver homes with `$H`. A print host's G28 is a printer's.
 */
function homesOf(text, channel) {
    const named = GRBL_HOME.exec(text)?.[1] ?? (channel.dialect === 'marlin' || channel.format === 'print-job' ? G28_HOME.exec(text)?.[1] : undefined);
    if (named === undefined)
        return null;
    const axes = [0, 1, 2].filter(i => named.includes(AXIS_NAMES[i]));
    return axes.length ? axes : [0, 1, 2];
}
/** The G-code a record carries, line by line: a driver writes every line of a `line`. LinuxCNC's is the words of `set mdi`, and its other `get` and `set` lines are the controller's, read by its own grammar. */
function linesOf(record, channel) {
    if (typeof record?.line !== 'string' || record.verb || record.realtime)
        return [];
    const lines = record.line.split(/[\r\n]+/);
    return channel.format !== 'linuxcnc-rsh' ? lines : lines.flatMap(l => {
        const mdi = /^\s*set\s+mdi\s+(.*)$/i.exec(l);
        return mdi ? [mdi[1]] : /^\s*set\s+(?:jog|jog_incr)\b/i.test(l) ? [l] : [];
    });
}
/**
 * What a session has told a G-code machine, so that one line can be held to the same limits as a program (`outOfReach`;
 * docs/devices.md § the admission gate, a line's reach). The modes, the position and the span come from the one G-code
 * reader, fed every line and program the session sent. The host does not know a machine's place until it homes: a
 * session starts with every axis unknown, and a lost link, a state unknown, a stop or a reset makes them unknown
 * again. A home is the origin of the span. A word in the work frame ends at a work offset only the controller holds,
 * so after a home, and after the session changed an offset, nothing but G53 is judged until the driver's answer says
 * `place`: { at: [x, y, z] mm, the tool in the words' frame; frame?, the system in use; modes?, what it left set }.
 * `place: null` is a read that failed. A place re-names where the span's measure stands, so the span runs on through
 * it. Safing and a realtime byte are never refused. Reset and every failure are read here too. A program is judged by
 * the same reading, line by line (`program`). → null for a channel with no limit, or { check, program, placed, through,
 * running, lose, heard, begin }.
 */
export function lineReach(channel) {
    const limits = channel?.programLimits;
    if (!limits?.length)
        return null;
    // Where a home stands in the travel, as the definition says (`programLimitsOf` `from`): the first limit that says.
    const travelFrom = limits.find(l => l.from !== undefined)?.from ?? null;
    // homeWord: the word the controller called the home spot, read just after a home, per axis; null once an offset changes.
    // anchors: per axis, where the last home or declared position stands in the travel ('min' | 'max' | mm from the low end), or null.
    // stood: per axis, whether a home or a declaration has set the machine coordinates' origin since the session began or lost its place.
    let reader, homed, stood, anchors, origins, offsetRead, changed, active, homeWord, programs = 0, commits = 0, last = null;
    const unread = () => {
        offsetRead = changed = false;
        active = null;
        homeWord = [null, null, null];
    };
    const begin = () => {
        reader = gcodeReader({ start: [null, null, null], followed: true });
        homed = [false, false, false];
        stood = [false, false, false];
        anchors = [null, null, null];
        origins = [null, null, null];
        unread();
        last = null;
        commits++;
    };
    const lose = () => {
        reader.lose();
        homed.fill(false);
        stood.fill(false);
        anchors.fill(null);
        origins.fill(null);
        unread();
        last = null;
        commits++;
    };
    const shifts = did => did.offset || (did.frame !== null && did.frame !== active);
    /** After a line: an axis the reader lost is unknown, whatever homed it; a change of work offset stays until it is read. */
    const settle = did => {
        reader.at().forEach((v, i) => { if (v === null)
            homed[i] = false; });
        if (shifts(did)) {
            offsetRead = false;
            changed = true;
            homeWord = [null, null, null];
        }
        reader.drain();
    };
    /**
     * What a driver's answer said of the controller's offsets: nothing, a read that failed, or the place of the tool.
     * Read just after a home of `axes`, the place is the word of the home spot, where a later home in a program stands.
     */
    function learned(place, axes = []) {
        if (place === null)
            offsetRead = false;
        if (!place)
            return;
        place.at.forEach((v, i) => { if (homed[i])
            reader.place(i, v); });
        // The machine position of the axes just homed or declared: the box's machine origin, never guessed when the read lacks it.
        for (const i of axes) {
            homeWord[i] = place.at[i] ?? null;
            origins[i] = Number.isFinite(place.mpos?.[i]) ? place.mpos[i] : null;
        }
        if (place.modes)
            settle(reader.read(place.modes, 1));
        active = place.frame ?? null;
        offsetRead = true;
        changed = false;
        commits++;
    }
    /** Why the line just read may not go, or null. `line`: its number in a program. */
    function judged(did, what, line = null) {
        const unread = reader.unread();
        if (unread.length)
            return outOfReach(limits, { unread }, what);
        const moved = [...did.axes], adrift = moved.find(i => !homed[i]), at = line ? ` at line ${line}` : '';
        const orphan = [...did.machine].find(i => !stood[i]);
        if (orphan !== undefined)
            return { status: 409, text: `${what} refused, not sent: the origin of the machine coordinates is unknown on ${AXIS_NAMES[orphan]}${at}, so a G53 move cannot be held to ${limits[0].of}; home the machine first, or declare its position (declare-position)` };
        if (moved.length && programs)
            return { status: 409, text: `${what} refused, not sent: a program is running, so the position is unknown` };
        if (adrift !== undefined)
            return { status: 409, text: `${what} refused, not sent: the position is unknown on ${AXIS_NAMES[adrift]} (home the machine first)${at}, so ${did.relative ? 'a relative move from an unknown position' : 'an absolute move that depends on the work offset'} cannot be held to ${limits[0].of}; a machine with no homing switches: declare its position (declare-position)` };
        if (moved.length && (!offsetRead || shifts(did)))
            return { status: 409, text: `${what} refused, not sent: work offset unknown (${changed || shifts(did) ? 'this session changed it' : 'not read from the controller since the home'})${at}, so where the move ends cannot be held to ${limits[0].of}; read it with ${readLineOf(channel)}, or send a G53 move` };
        return outOfReach(limits, reader.extents(), what, { axes: [...moved, ...did.machine].map(i => AXIS_NAMES[i]), line: line !== null, anchors, origins });
    }
    /**
     * A home in a program, which no answer follows: its axes stand at the span's origin, at the word the controller
     * called that spot after the session's own home. Where that is not known, the offset is not known either.
     */
    function homedIn(axes) {
        for (const i of axes) {
            reader.home(i);
            homed[i] = true;
            stood[i] = true;
            anchors[i] = anchorOf(travelFrom, i);
            origins[i] = null;
            if (homeWord[i] !== null)
                reader.place(i, homeWord[i]);
            else
                offsetRead = false;
        }
    }
    /**
     * Read one line of what goes to the machine, the one way for a line sent alone and for a program's. A home in a line
     * sent alone is read when its driver answers (`arrived`); in a program (`line`), where it stands. `judge`: why it may
     * not go, or null; without it, what it does is only read. → why it may not go, or null.
     */
    function step(raw, { what, line = null, judge = true }) {
        const text = textOf(raw);
        if (!text || STILL_LINE.test(text) || RESET_BYTE.test(text) || JOG_CANCEL_BYTE.test(text) || FEED_HOLD_BYTE.test(text))
            return null;
        const homes = homesOf(text, channel);
        if (homes) {
            if (line !== null)
                homedIn(homes);
            return null;
        }
        const jog = /^\$J=(.*)$/.exec(text);
        // A settings write moves nothing. What it changes (steps per mm, direction, travel) makes the place unknown (leaving).
        if (SETTING_WRITE.test(text))
            return null;
        if (judge && text.startsWith('$') && !jog)
            return outOfReach(limits, { unread: ['not a command this gate reads'] }, what);
        const did = jog ? reader.jog(jog[1]) : reader.read(text, line ?? 1), no = judge ? judged(did, what, line) : null;
        if (!no)
            settle(did);
        return no;
    }
    const snapshot = () => {
        const saved = reader.save(), was = [offsetRead, changed, active, [...homeWord]], wasHomed = [...homed], wasStood = [...stood], wasAnchors = [...anchors], wasOrigins = [...origins];
        return () => { reader.load(saved); reader.drain(); [offsetRead, changed, active, homeWord] = was; homed = wasHomed; stood = wasStood; anchors = wasAnchors; origins = wasOrigins; };
    };
    /** Why the record may not go, or null. What it says is read here, and taken back when it is refused. */
    function check(record) {
        if (record?.verb === DECLARE) {
            const bad = declaredAtError(record.at);
            if (bad)
                return { status: 422, text: `${bad}; not sent` };
        }
        const lines = isSafingCommand(record, channel) ? [] : linesOf(record, channel), back = snapshot();
        last = null;
        for (const raw of lines) {
            const no = step(raw, { what: String(raw).trim().slice(0, 60) });
            if (no) {
                back();
                return no;
            }
        }
        if (lines.length)
            last = { back, at: ++commits };
        return null;
    }
    /**
     * Why a print host's file may not run, or null. The host's own read (`hostPlace`: { offset, home, at }, mm, X Y Z)
     * replaces the session: the measure starts at machine zero, so a word ends at itself plus the offset. `offset` holds
     * until a G28, and `home` holds after it on the axes it homes. `at`: the tool's word, null when the host has not homed.
     * A home starts a new measure, so what went before it is judged first.
     */
    function hostProgram(text, { offset, home, at }) {
        const stood = gcodeReader({ start: [null, null, null], followed: true });
        const judged = () => {
            const no = outOfReach(limits, stood.extents(), 'a program');
            return no && { ...no, text: `${no.text}, with the work offset on the host counted` };
        };
        const stand = (i, shift) => { stood.home(i); stood.place(i, -shift); };
        offset.forEach((shift, i) => stand(i, shift));
        if (at)
            stood.read(`G0 X${at[0].toFixed(3)} Y${at[1].toFixed(3)} Z${at[2].toFixed(3)}`, 0);
        for (const [i, raw] of String(text ?? '').split(/\r?\n/).entries()) {
            const homes = homesOf(textOf(raw), channel);
            if (!homes) {
                stood.read(raw, i + 1);
                continue;
            }
            const no = judged();
            if (no)
                return no;
            homes.forEach(axis => stand(axis, home[axis]));
        }
        return judged();
    }
    /**
     * Why `text` may not run from where the session left the machine, or null: each line as `check` judges one. What it
     * read is taken back. A print-job host runs the file itself: it is judged by what the host said (`hostProgram`), and
     * by its span alone when the host said nothing.
     */
    function program(text, hostPlace = null) {
        if (channel.format === 'print-job')
            return hostPlace ? hostProgram(text, hostPlace) : null;
        const back = snapshot();
        try {
            for (const [i, raw] of String(text ?? '').split(/\r?\n/).entries()) {
                const no = step(raw, { what: 'a program', line: i + 1 });
                if (no)
                    return no;
            }
            return null;
        }
        finally {
            back();
        }
    }
    /** What the record does to the place of the tool before it can answer. */
    function leaving(record) {
        const said = record?.verb ?? (typeof record?.line === 'string' ? textOf(record.line) : '');
        if (said === 'reset' || RESET_BYTE.test(said) || /^\$RST=/.test(said))
            begin();
        else if (SETTING_WRITE.test(said) || (isSafingCommand(record, channel) && !HOLDS.has(said)) || JOG_CANCEL_BYTE.test(said) || LINUXCNC_LOSES.test(said) || said === 'home' || said === DECLARE || linesOf(record, channel).some(l => homesOf(textOf(l), channel)))
            lose();
    }
    /** The axes a record homed, once its driver answered. */
    function arrived(record) {
        const named = homeVerb(record) ? String(record.axes ?? '').toUpperCase() : null;
        const axes = named !== null ? [0, 1, 2].filter(i => !named || named.includes(AXIS_NAMES[i])) : linesOf(record, channel).flatMap(l => homesOf(textOf(l), channel) ?? []);
        for (const i of axes) {
            reader.home(i);
            homed[i] = true;
            stood[i] = true;
            anchors[i] = anchorOf(record?.verb === DECLARE && record.at !== undefined ? record.at : travelFrom, i);
            origins[i] = null;
        }
        return axes;
    }
    begin();
    return {
        check, program, lose, begin,
        /** Whether every axis is homed and the work offset read since: what a program needs before it can be judged. */
        placed: () => homed.every(Boolean) && offsetRead,
        /** `call`, the send of the record that `check` admitted. A refusal sent nothing, so what `check` read is taken back; after any other failure the bytes may have left. */
        async through(record, call) {
            const taken = last;
            last = null;
            leaving(record);
            try {
                const answer = await call(), axes = arrived(record);
                // A page's answer comes through the relay as its `result`.
                learned(answer?.place !== undefined ? answer.place : answer?.result?.place, axes);
                return answer;
            }
            catch (e) {
                if (e?.safety || (e?.status >= 400 && e?.status < 500)) {
                    if (taken?.at === commits)
                        taken.back();
                }
                else if (linesOf(record, channel).some(l => !STILL_LINE.test(textOf(l))) || homeVerb(record))
                    lose();
                else if (linesOf(record, channel).length)
                    offsetRead = false;
                throw e;
            }
        },
        /** `call`, a run of `program` that the program gate admitted. Its modes, its homes and its end are the session's. While it runs no line moves, and a fault in it leaves the place unknown. */
        async running(program, call) {
            const back = snapshot(), at = ++commits;
            for (const [i, raw] of String(program).split(/\r?\n/).entries())
                step(raw, { line: i + 1, judge: false });
            programs++;
            try {
                return await call();
            }
            catch (e) {
                if (!(e?.status >= 400 && e?.status < 500))
                    lose();
                else if (at === commits)
                    back();
                throw e;
            }
            finally {
                programs--;
            }
        },
        /** A record of the session: a state unknown is a position unknown. */
        heard(record) {
            if (record?.kind === 'state' && record.status === 'unknown')
                lose();
        }
    };
}

/** Whether a refusal is one that the unit's home (which reads the work offset after it) cures: the twin offers it. */
export const homeCures = text => /\(home the machine first\)|work offset unknown/.test(String(text ?? ''));
/**
 * Why a program may not run on `channel`, or null. A program is lines with no verb, so a channel that lists verbs runs
 * one only if it lists `run`, and it stays within what the channel's device declares (`programReach`), from where the
 * session's `reach` left the machine, and strikes none of the workholding the world declares on the channel (a clamp,
 * the holder on the stock, a rapid into it: machining.js `workholdingAdmission`).
 */
export const programAdmission = (channel, program, reach = null) => channelAdmission(channel, { verb: 'run' }) ?? programReach(channel, program, reach) ?? workholdingAdmission(channel, program);

/**
 * Hold a driver session to the admission: its `send`, `run` and `arm` refuse what the channel does not admit, and
 * `note(text, { rule })` records each refusal, before the driver is called. An admitted command counts for the interval unless
 * the driver refuses it (`safety`, or a 4xx `status`: nothing was sent); a failure counts, because bytes may have left.
 * `times` keeps the last admission by `key`, for sessions that share a channel. `unit`: the unit's key; `interlocks`:
 * what guards the unit (declared-bounds.js unitInterlocksOf); `stateOf(unitKey, channelId)`: the last state its holder
 * heard on a channel, `{ record, at }` in `now`'s clock, or null. `commanded` keeps, by `key`, each bounded field's last
 * admitted value, for a bound's `maxRate`. `unchecked(text, [{ rule, away }])` records `state: unknown` with that text
 * (a support table whose buses are not open here: declared-bounds.js interlockRefusal). → the session.
 */
export function gatedSession(session, channel, { note, times = new Map(), reaches = new Map(), key = channel?.id, now = () => performance.now(), unit = null, interlocks = [], stateOf = () => null, commanded = new Map(), unchecked: say = null }) {
    reaches.set(key, lineReach(channel));
    const reach = () => reaches.get(key);
    const stop = session.stop;
    if (typeof stop === 'function')
        session.stop = function (...args) {
            reach()?.lose();
            return stop.apply(this, args);
        };
    const refused = no => {
        note(no.text, no.rule ? { rule: no.rule } : {});
        throw Object.assign(Error(no.text), { status: no.status, ...(no.rule ? { rule: no.rule } : {}) });
    };
    /** A bounded field's last known value: the newer of what was admitted here and what the channel read back. */
    const last = field => {
        const own = unit ? stateOf(unit, channel?.id) : null, sent = commanded.get(key)?.get(field);
        if (own?.record?.status === 'unknown' && !(sent && sent.at > own.at))
            return { unknown: true };
        const read = own ? stateValue(own.record, field) : undefined;
        const heard = typeof read === 'number' ? { v: read, at: own.at } : null;
        return !sent ? heard : !heard || sent.at >= heard.at ? sent : heard;
    };
    /** Declared bounds and interlocks: on what a command sets (`send`), and on a program as a whole (`run`). */
    const declared = (verb, record, at, unchecked) => isSafingCommand(record, channel) || verb === 'arm' ? null
        : (verb === 'send' ? boundsRefusal(channel, record, { last, now: at }) : null) ?? interlockRefusal(interlocks, channel, record, { stateOf, now: at, unchecked });
    /** A session whose host runs the file says the place just before a program is judged, and the note is on the record first. */
    const hostPlace = async () => {
        if (!reach() || typeof session.place !== 'function')
            return null;
        const place = await session.place();
        const named = mm => mm.map((v, i) => `${AXIS_NAMES[i]}${v}`).join(' ');
        note(place ? `work offset read from the host: ${named(place.offset)} mm, and ${named(place.home)} mm after a home` : `no work offset read from the host: the program is held by its span alone`);
        return place;
    };
    const gate = (verb, recordOf) => {
        const call = session[verb];
        if (typeof call !== 'function')
            return;
        session[verb] = async function (...args) {
            const record = recordOf(args[0]), before = times.get(key), at = now(), unchecked = [];
            const no = channelAdmission(channel, record, { lastAt: before ?? null, now: at }) ?? declared(verb, record, at, unchecked) ?? (verb === 'run' ? programReach(channel, args[0], reach(), await hostPlace()) ?? workholdingAdmission(channel, args[0]) : verb === 'send' ? reach()?.check(args[0]) : null);
            if (no)
                refused(no);
            // A table that could not be judged because a bus is closed here: the unknown state is on the record before the command.
            if (unchecked.length && say)
                say(`the payload limit was NOT checked: ${[...new Set(unchecked.flatMap(x => x.away))].join(', ')} not open here, so ${unchecked.map(x => x.rule).join(', ')} could not be judged; the payload and the arms' pose are not known to be within the table`, unchecked);
            if (paced(record, channel))
                times.set(key, at);
            // What it sets of a bounded field is the field's last value for the next command's rate, unless the driver refuses it.
            const values = verb === 'send' && !isSafingCommand(record, channel) ? boundedValues(channel, record) : [];
            const kept = commanded.get(key) ?? new Map(), was = values.map(([f]) => [f, kept.get(f)]);
            if (values.length) {
                for (const [f, v] of values)
                    kept.set(f, { v, at });
                commanded.set(key, kept);
            }
            const go = () => call.apply(this, args), lines = reach();
            try {
                return await (!lines ? go() : verb === 'send' ? lines.through(args[0], go) : verb === 'run' ? lines.running(args[0], go) : go());
            }
            catch (e) {
                if (e.safety || (e.status >= 400 && e.status < 500)) {
                    if (times.get(key) === at) {
                        if (before === undefined)
                            times.delete(key);
                        else
                            times.set(key, before);
                    }
                    for (const [f, prev] of was)
                        if (kept.get(f)?.at === at) {
                            if (prev)
                                kept.set(f, prev);
                            else
                                kept.delete(f);
                        }
                }
                throw e;
            }
        };
    };
    gate('send', record => record);
    gate('arm', () => ({ verb: 'arm' }));
    gate('run', () => ({ verb: 'run' }));
    /**
     * An interlock that stops its channel's motion (`stops`): the holder calls this when a state it heard may have
     * changed one (declared-bounds.js interlockTrips). For each one that no longer holds and had not tripped, the gate
     * notes it with its rule and sends the session's safing stop, as a cell's safety relay does, not waiting for the
     * next command. Its commands stay refused until it holds again.
     */
    const tripped = new Set();
    session.watchInterlocks = async (at = now()) => {
        const trips = interlockTrips(interlocks, channel, { stateOf, now: at }), names = new Set(trips.map(x => x.name));
        for (const n of [...tripped])
            if (!names.has(n))
                tripped.delete(n);
        for (const trip of trips) {
            if (tripped.has(trip.name))
                continue;
            tripped.add(trip.name);
            note(`stopped: ${trip.text.replace(/^.*?refused, not sent: /, '')}`, { rule: `interlock.${trip.name}` });
            await session.stop?.();
        }
    };
    return session;
}
