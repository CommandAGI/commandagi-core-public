/** Bench transport only: deadlines are requests; only the target can attest input landing. */
const sleep = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

export const distribution = values => {
    const a = values.filter(Number.isFinite).sort((a, b) => a - b);
    const q = p => a.length ? a[Math.min(a.length - 1, Math.ceil(p * a.length) - 1)] : null;
    return { n: a.length, min: a[0] ?? null, p50: q(0.5), p95: q(0.95), max: a.at(-1) ?? null };
};

/** Continuous capture independent of decisions, with one latest frame and no growing image queue. */
export function frameStream(computer, { hz = 10 } = {}) {
    if (!Number.isFinite(hz) || hz <= 0 || hz > 60) throw Error('frame rate must be in (0, 60]');
    const period = 1000 / hz, samples = [];
    let stopped = false, latest = null, error = null, wake = () => {};
    const ended = new Promise(resolve => { wake = resolve; });
    const job = (async () => {
        let due = performance.now();
        while (!stopped) {
            const captureStartedAt = Date.now();
            const shot = await computer.screenshot();
            latest = { ...shot, sequence: samples.length, captureStartedAt, readyAt: Date.now() };
            samples.push({ sequence: latest.sequence, captureStartedAt, readyAt: latest.readyAt });
            due += period;
            if (due < performance.now()) due = performance.now();
            await Promise.race([sleep(due - performance.now()), ended]);
        }
    })().catch(e => { error = e; });
    return {
        samples, hz,
        get latest() { if (error) throw error; return latest; },
        async close() { stopped = true; wake(); await job; if (error) throw error; },
    };
}

/**
 * Give the driver an input's deadline (it keeps the timer) and return at once; the caller keeps deciding.
 *
 * A target event attests a landed input only inside this window, which is the transport's own path: the driver checks
 * focus and starts the input tool, so a send lands 20–60 ms after its deadline on an idle machine and over a second
 * on one whose jobs oversubscribe its cores (measured at load 127). A window narrower than that path reported a key
 * that did land as unknown. The target still judges each key: its own rule decides what scores.
 */
export async function scheduleInput(computer, action, { at = Date.now(), frame = null, windowMs = 1500 } = {}) {
    if (!Number.isFinite(at)) throw Error('input deadline must be finite');
    if (!computer.schedule) throw Error('this computer takes no deadline: it does not schedule input');
    const row = await computer.schedule(action, { at, frame });
    return { ...row, window: { from: row.requestedAt - 60, to: row.requestedAt + windowMs } };
}

/** Scheduled input still passes through the driver's admission, recording and one-send path. */
export async function scheduledInput(computer, action, { at = Date.now(), frame = null } = {}) {
    if (!Number.isFinite(at)) throw Error('input deadline must be finite');
    const decisionAt = Date.now();
    await sleep(at - Date.now());
    const submittedAt = Date.now();
    const reply = await computer.act(action);
    return { action, requestedAt: at, decisionAt, submittedAt, acknowledgedAt: Date.now(),
        frameSequence: frame?.sequence ?? null, captureStartedAt: frame?.captureStartedAt ?? null,
        frameReadyAt: frame?.readyAt ?? null, reply, landedAt: null };
}

/**
 * Match each send to a distinct target key event. A driver reply alone leaves landing unknown. A scheduled input
 * names a `window` instead of a send and an acknowledgement: only the target can attest when its own key arrived.
 */
export function inputTimings(inputs, events) {
    const used = new Set();
    const rows = inputs.map(input => {
        const from = input.window ? input.window.from : input.submittedAt;
        const to = input.window ? input.window.to : input.acknowledgedAt;
        const index = events.findIndex((e, i) => !used.has(i) && e.event === 'input' &&
            e.key === input.action.key && e.at >= from && e.at <= to);
        if (index < 0) return { ...input, landedAt: null, landedElapsedMs: null };
        used.add(index);
        return { ...input, landedAt: events[index].at, landedElapsedMs: events[index].elapsedMs ?? null };
    });
    return { rows, unknown: rows.filter(r => r.landedAt === null).length,
        reactionMs: distribution(rows.filter(r => r.landedAt !== null && r.captureStartedAt !== null).map(r => r.landedAt - r.captureStartedAt)),
        deadlineErrorMs: distribution(rows.filter(r => r.landedAt !== null).map(r => r.landedAt - r.requestedAt)) };
}

/**
 * Compare ordered recorded MIDI note-ons, in milliseconds on the same clock as the target.
 *
 * `alignFirst` judges the take against the target from the player's own first note: an instrument's take is a
 * performance, and when the instrument's transport start is not observable to the harness at better than a frame, the
 * first note's absolute offset is the app's start latency, not the player's timing. The intervals after it still are.
 */
export function scoreMidi(target, recorded, { onsetToleranceMs = 80, driftToleranceMs = 40, alignFirst = false } = {}) {
    const valid = notes => notes.every(n => Number.isInteger(n.pitch) && n.pitch >= 0 && n.pitch <= 127 && Number.isFinite(n.onsetMs) && n.onsetMs >= 0);
    if (!target.length || !valid(target) || !valid(recorded)) throw Error('MIDI needs a nonempty target and finite note-on times and pitches');
    const actual = [...recorded].sort((a, b) => a.onsetMs - b.onsetMs);
    const expected = [...target].sort((a, b) => a.onsetMs - b.onsetMs);
    // The shift is the first recorded note's own error; a wrong first pitch still fails on the pitch comparison below.
    const shift = alignFirst && actual.length ? actual[0].onsetMs - expected[0].onsetMs : 0;
    const pitches = expected.filter((n, i) => actual[i]?.pitch === n.pitch).length;
    const errors = expected.map((n, i) => actual[i] ? actual[i].onsetMs - shift - n.onsetMs : null);
    const onset = distribution(errors.filter(e => e !== null).map(Math.abs));
    const driftMs = actual.length === expected.length ? errors.at(-1) - errors[0] : null;
    return { expected: expected.length, recorded: actual.length, pitches, shiftMs: Math.round(shift), onsetErrorMs: onset, tempoDriftMs: driftMs,
        ok: pitches === expected.length && actual.length === expected.length && onset.max <= onsetToleranceMs && Math.abs(driftMs) <= driftToleranceMs };
}
