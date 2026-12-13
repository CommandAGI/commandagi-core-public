/**
 * Augury's forecast stream on a host (docs/forecasts.md, docs/organization.md § Augury; the pure module is
 * domain/world/forecasts.js). The stream is a thread run's own `forecasts` strand — Augury's executive thread holds
 * the questions, and this strand holds every forecast and outcome.
 *
 * `commit` appends a forecast note and seals the strand at once, so the forecast's line is under a signed seal before
 * the call answers: a forecast is committed before anyone knows its outcome. `resolve` appends the outcome note when
 * the question settles; a forecast with an outcome is never resolved twice. `track` reads the strand back with its
 * seals and says every forecast's standing, the problems and the scores (`readTrack`, `scoreTrack`).
 *
 * Nothing anchors a seal here: the anchor is the platform's proof of the seal's batch on the contract's log
 * (docs/integrity.md § not after), served by a deployed worker, and this host stands in for none. Until the platform
 * anchors a seal, a resolved forecast reads `unproven` with its reason, never a score. No anchor time is invented.
 */
import { FORECASTS, validateForecast, validateOutcome, readTrack, scoreTrack } from '../../domain/world/forecasts.js';
import { verifySeals } from '../../domain/world/seals.js';
import { PRINCIPAL } from './grants.mjs';

const principal = who => {
    const id = who ?? {};
    if (!PRINCIPAL.test(id.principal ?? ''))
        throw Object.assign(Error('committing or resolving a forecast is an act: it needs a verified principal'), { status: 401 });
    return { principal: id.principal, account: id.account ?? null };
};

/**
 * `control` (./control.mjs) holds the runs; `record(who, fields)` writes the act to writes.jsonl before it happens.
 * → { commit, resolve, track }.
 */
export function createForecasts({ control, record = async () => { } }) {
    /** The thread run `ref` names, held open by this host: held, or held again after a restart (`control.hold`). */
    async function heldRun(ref) {
        if (typeof ref !== 'string' || !ref)
            throw Object.assign(Error('run names the thread run that holds the forecast stream: its folder (<folder>/runs/<id>), as run_start_thread answers'), { status: 400 });
        try {
            return control.heldAt(ref);
        }
        catch (e) {
            if (e.status !== 404)
                throw e;
            return control.hold(ref);
        }
    }
    /** The run's `forecasts` strand, opened (a closed strand rejoins: the same folder, seq keeps increasing). */
    const strand = async held => held.writer.open(null, FORECASTS);
    /** The strand read back now: its text and the seals' verdict over it. */
    async function readBack(strand) {
        const text = strand.text();
        return { text, seals: await verifySeals(text) };
    }

    return {
        /**
         * Commit a forecast into the run's forecast stream: a probability `p` that the yes/no `question` resolves yes,
         * with its resolution `rule` (what counts as yes, what as no, and who says), the latest time it resolves
         * (`closes`), the records it rests on (`basis`, refs) and who made it (`by`, default: the committing
         * principal). The note is appended and the strand sealed before this answers, so the line is under a signed
         * seal. A forecast already committed under the id is not made again. Recorded with the principal.
         * → { run, id, seq, t, forecast }
         */
        async commit(who, { run, ...rest } = {}) {
            const id = principal(who);
            const held = await heldRun(run);
            const s = await strand(held);
            const { text, seals } = await readBack(s);
            const { forecasts } = readTrack(text, { seals });
            if (forecasts.some(f => f.id === rest.id))
                throw Object.assign(Error(`forecast ${rest.id} is already committed in ${run}: a forecast is never made again`), { status: 409 });
            const valid = validateForecast({ ...rest, by: rest.by ?? id.principal });
            const now = held.writer.now();
            if (!(Date.parse(now) < Date.parse(valid.closes)))
                throw Object.assign(Error(`a forecast is made before its question closes (${valid.closes}); now is ${now}`), { status: 422 });
            const rec = s.append({ src: 'operator', kind: 'note', by: id.principal, forecast: valid });
            await record(who, { action: 'forecast_commit', run, id: valid.id, p: valid.p });
            await s.sealNow();
            await s.flush();
            return { run, id: valid.id, seq: rec.seq, t: rec.t, forecast: valid };
        },
        /**
         * Resolve a forecast of the run's forecast stream: `result` (yes | no | void), known at `at` (default: now),
         * resting on `basis` (refs). The outcome note is appended after the forecast's line. A forecast with an
         * outcome is never resolved twice, and one that is not committed is not resolved. Recorded with the principal.
         * → { run, forecast, seq, t, outcome }
         */
        async resolve(who, { run, forecast, ...rest } = {}) {
            const id = principal(who);
            const held = await heldRun(run);
            const s = await strand(held);
            const { text, seals } = await readBack(s);
            const { forecasts } = readTrack(text, { seals });
            const mine = forecasts.find(f => f.id === forecast);
            if (!mine)
                throw Object.assign(Error(`no forecast ${forecast} is committed in ${run}`), { status: 404 });
            if (mine.standing !== 'open')
                throw Object.assign(Error(`forecast ${forecast} already resolved (${mine.standing}); an outcome is never written twice`), { status: 409 });
            const valid = validateOutcome({ ...rest, forecast, at: rest.at ?? held.writer.now() });
            const rec = s.append({ src: 'operator', kind: 'note', by: id.principal, outcome: valid });
            await record(who, { action: 'forecast_resolve', run, forecast: valid.forecast, result: valid.result });
            await s.sealNow();
            await s.flush();
            return { run, forecast: valid.forecast, seq: rec.seq, t: rec.t, outcome: valid };
        },
        /**
         * The run's track record, read back from its strand with its seals: every forecast with its standing (and why
         * an unproven one is not scored), the stream's problems, and the scores over the scored ones (Brier, log loss,
         * the 0.25 baseline and the calibration table). No anchor time is read here: the anchors are the platform's
         * (a deployed worker), so a resolved forecast reads `unproven` until the platform anchors its seal.
         * → { run, forecasts, problems, score }
         */
        async track(who, { run } = {}) {
            const held = await heldRun(run);
            const s = await strand(held);
            const { text, seals } = await readBack(s);
            const { forecasts, problems } = readTrack(text, { seals });
            return { run, forecasts, problems, score: scoreTrack(forecasts) };
        },
    };
}