/**
 * THE PEOPLE OF A FACTORY FLOOR (docs/formats.md § a factory floor, "workers"): their roles, what each role does, what
 * each wears, and when each works.
 *
 *   roles    machine-operator, assembler, material-handler, forklift-driver, yard-driver, quality-inspector,
 *            maintenance-tech, supervisor, picker, packer. A role names the tasks its people take (`ROLES[role].tasks`),
 *            the vehicles they may drive (`drives`: a forklift driver's licence covers forklifts and reach trucks; a
 *            material handler's pallet jacks and tuggers; a yard driver's yard tractors), and the protective equipment they wear by default (`ppe`).
 *   ppe      hi-vis-vest, safety-glasses, hard-hat, gloves, safety-shoes, hearing-protection, esd-smock (electronics),
 *            cleanroom-gown. A `ppe` zone of the floor lists what a person in it wears; a worker's own list replaces
 *            its role's.
 *   shifts   `{ id, start: "HH:MM", end: "HH:MM", breaks: [{ at: "HH:MM", minutes }] }`; the floor's `clock` is the
 *            time of day at the run's first step, so a run of ten minutes starts wherever the day is. A worker's own
 *            `breaks` replace its shift's (breaks are staggered so a line keeps running).
 *
 * Pure: no DOM, no engine.
 */
export const PPE = Object.freeze(['hi-vis-vest', 'safety-glasses', 'hard-hat', 'gloves', 'safety-shoes', 'hearing-protection', 'esd-smock', 'cleanroom-gown']);
/**
 * Each role: the tasks it takes (docs/formats.md § a factory floor, tasks), the vehicle classes its people may drive,
 * and what it wears. Every person on a logistics floor wears a hi-vis vest and safety shoes.
 */
export const ROLES = Object.freeze({
    'machine-operator': { tasks: ['operate', 'load-machine', 'unload-machine'], drives: [], ppe: ['hi-vis-vest', 'safety-shoes', 'safety-glasses', 'hearing-protection'] },
    assembler: { tasks: ['assemble', 'hand'], drives: [], ppe: ['hi-vis-vest', 'safety-shoes', 'safety-glasses', 'gloves'] },
    'material-handler': { tasks: ['replenish', 'move-pallet', 'move-cart', 'hand'], drives: ['pallet-jack', 'tugger'], ppe: ['hi-vis-vest', 'safety-shoes', 'gloves'] },
    'forklift-driver': { tasks: ['put-away', 'retrieve', 'load-truck', 'unload-truck'], drives: ['forklift', 'reach-truck'], ppe: ['hi-vis-vest', 'safety-shoes', 'hard-hat'] },
    'yard-driver': { tasks: ['spot-trailer'], drives: ['yard-tractor'], ppe: ['hi-vis-vest', 'safety-shoes'] },
    'quality-inspector': { tasks: ['inspect'], drives: [], ppe: ['hi-vis-vest', 'safety-shoes', 'safety-glasses'] },
    'maintenance-tech': { tasks: ['maintain', 'operate'], drives: [], ppe: ['hi-vis-vest', 'safety-shoes', 'safety-glasses', 'gloves', 'hard-hat'] },
    supervisor: { tasks: ['patrol', 'respond'], drives: [], ppe: ['hi-vis-vest', 'safety-shoes', 'hard-hat'] },
    picker: { tasks: ['pick'], drives: [], ppe: ['hi-vis-vest', 'safety-shoes', 'gloves'] },
    packer: { tasks: ['pack'], drives: [], ppe: ['hi-vis-vest', 'safety-shoes'] },
});
/** The task kinds, each the role that takes it first (a task may name another role that lists it). */
export const TASK_KINDS = Object.freeze([...new Set(Object.values(ROLES).flatMap(r => r.tasks))]);
/** How PPE shows on a person (its look, sim-bodies.js): what a garment colours, and whether its sleeves are long. */
export const PPE_LOOK = Object.freeze({
    'hi-vis-vest': { top: [0.86, 0.93, 0.12] },
    'esd-smock': { top: [0.42, 0.62, 0.86], sleeves: 'long' },
    'cleanroom-gown': { top: [0.94, 0.95, 0.96], bottom: [0.94, 0.95, 0.96], sleeves: 'long' },
    'safety-shoes': { shoes: [0.12, 0.11, 0.1] },
});

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
/** Seconds after midnight of "HH:MM" or "HH:MM:SS". */
export function clockSeconds(s, where = 'time') {
    const m = HHMM.exec(String(s ?? ''));
    if (!m)
        throw Error(`${where}: ${JSON.stringify(s)} is a time of day "HH:MM" or "HH:MM:SS"`);
    return +m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0);
}
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** The problems of a floor's shifts and workers, [] when none. `units`: the unit ids of the scene's people. */
export function workforceProblems({ clock, shifts = [], workers = [] }, { units = null, where = 'floor' } = {}) {
    const out = [], ok = f => { try { f(); return true; } catch (e) { out.push(e.message); return false; } };
    if (clock !== undefined)
        ok(() => clockSeconds(clock, `${where}: clock`));
    const sids = new Set();
    for (const s of shifts) {
        const at = `${where}: shift ${s?.id}`;
        if (!s || !ID.test(s.id ?? '') || sids.has(s.id)) {
            out.push(`${at}: missing, malformed or duplicate id`);
            continue;
        }
        sids.add(s.id);
        for (const k of Object.keys(s))
            if (!['id', 'start', 'end', 'breaks', 'label'].includes(k))
                out.push(`${at}: unknown field ${k}`);
        ok(() => clockSeconds(s.start, `${at}: start`)) && ok(() => clockSeconds(s.end, `${at}: end`));
        breaksProblems(s.breaks, at, out);
    }
    const seen = new Set();
    for (const w of workers) {
        const at = `${where}: worker ${w?.unit}`;
        if (!w || typeof w.unit !== 'string' || seen.has(w.unit)) {
            out.push(`${at}: missing or duplicate unit`);
            continue;
        }
        seen.add(w.unit);
        for (const k of Object.keys(w))
            if (!['unit', 'role', 'shift', 'breaks', 'ppe', 'home', 'vehicle', 'label'].includes(k))
                out.push(`${at}: unknown field ${k}`);
        if (units && !units.has(w.unit))
            out.push(`${at}: no person of this scene is ${w.unit}`);
        if (!ROLES[w.role])
            out.push(`${at}: role is one of ${Object.keys(ROLES).join(', ')}`);
        if (w.shift !== undefined && !sids.has(w.shift))
            out.push(`${at}: shift ${w.shift} is not a shift of this floor`);
        if (w.ppe !== undefined && !(Array.isArray(w.ppe) && w.ppe.every(x => PPE.includes(x))))
            out.push(`${at}: ppe lists items of ${PPE.join(', ')}`);
        breaksProblems(w.breaks, at, out);
    }
    return out;
}
function breaksProblems(breaks, at, out) {
    if (breaks === undefined)
        return;
    if (!Array.isArray(breaks))
        return out.push(`${at}: breaks are [{ at: "HH:MM", minutes }]`);
    breaks.forEach((b, i) => {
        try {
            clockSeconds(b?.at, `${at}: breaks[${i}].at`);
        }
        catch (e) {
            out.push(e.message);
        }
        if (!(Number.isFinite(b?.minutes) && b.minutes > 0 && b.minutes <= 120))
            out.push(`${at}: breaks[${i}].minutes is from 0 to 120`);
    });
}

/** What a worker wears: its own list, else its role's. */
export const wornBy = w => w.ppe ?? ROLES[w.role]?.ppe ?? [];
/** A worker's look with its PPE over it (the vest colours the top, a smock or a gown its sleeves). */
export function ppeLook(look, ppe) {
    const out = { ...(look ?? {}) };
    for (const item of ['safety-shoes', 'esd-smock', 'cleanroom-gown', 'hi-vis-vest'])
        if (ppe.includes(item))
            Object.assign(out, PPE_LOOK[item]);
    return out;
}

/**
 * Where a worker is in its day at scene time t (s): `off` (before or after its shift), `break` (with when it ends), or
 * `on`. `clock0`: seconds after midnight at t = 0.
 */
export function dutyAt(w, shifts, clock0, t) {
    const s = shifts.find(x => x.id === w.shift);
    if (!s)
        return { state: 'on' };
    const now = (clock0 + t) % 86400, start = clockSeconds(s.start), end = clockSeconds(s.end);
    const within = (a, b) => a <= b ? now >= a && now < b : now >= a || now < b;
    if (!within(start, end))
        return { state: 'off' };
    for (const b of w.breaks ?? s.breaks ?? []) {
        const a = clockSeconds(b.at), e = (a + b.minutes * 60) % 86400;
        if (within(a, e))
            return { state: 'break', until: t + ((e - now + 86400) % 86400) };
    }
    return { state: 'on' };
}
/** May this worker take a task of `kind`? */
export const takes = (w, kind) => !!ROLES[w.role]?.tasks.includes(kind);
/** May this worker drive a vehicle of class `cls`? */
export const drives = (w, cls) => !!ROLES[w.role]?.drives.includes(cls);
