/**
 * Firmware rollouts on this host (docs/firmware-updates.md): push one release (`.firmware.tsx`) to the units of one world
 * in stages, as a `.rollout.tsx` says. What the MCP tools (`rollout_check`, `rollout_start`, `rollout_advance`,
 * `rollout_retry`, `rollout_rollback`, `rollout_status`, `rollout_close`), the command line (`commandagi rollout …`)
 * and the page's `/rollouts/*` routes share.
 *
 * A rollout runs as a recipe run of its world (`control.begin`: run.json `rollout` names it), of the reality the caller
 * says. Its `rollout` stream records the plan, what each unit ran before, each wave, each unit's outcome, each health
 * check, a halt and the end; the host seals it (docs/integrity.md). Every update, report and rollback is a command on
 * the unit's firmware channel through `control.send`: checked against the caller's grants and recorded with the
 * principal before it is sent.
 *
 *   start    checks the release (the image's digest, the SBOM, the revisions), plans the waves, offers the image to the
 *            unit's driver (./firmware-images.mjs) and records what each unit runs now (unknown until it says)
 *   advance  runs the next wave: an update to each unit that does not run the release, then waits for the unit to
 *            report the release's digest, then its health checks. One failure halts the rollout: the run records why,
 *            and no later wave starts in that run. Nothing is retried.
 *   retry    a principal's own decision to send one unit the update again: a new recorded command (`retryOf`)
 *   rollback a principal's command to boot the image a unit ran before, recorded the same way
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readOntology } from './ontology.mjs';
import { channelsOf } from '../../domain/world/streams.js';
import { resolveRef, nameOf } from '../../domain/world/addresses.js';
import { codeFile } from '../../domain/world/catalogs.js';
import { checkRecord } from '../../domain/world/studies.js';
import { ROLLOUT_STREAM, FIRMWARE_FORMAT, ASSUMED_SETTLE_MS, releaseProblems, rolloutProblems, ineligible, antiRollback, planWaves, rolloutState, healthOf } from '../../domain/world/firmware.js';
import { ASSUMED_TIMEOUT_MS } from '../../domain/world/testplans.js';

import { AGENT_WROTE } from './agent-writes.mjs';
const refuse = (message, status = 422, extra = {}) => Object.assign(Error(message), { status, ...extra });
const ROLLOUT = codeFile('\\.rollout', 'i'), RELEASE = codeFile('\\.firmware', 'i');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const failedOf = checks => checks.filter(c => c.status === 'fail');

/** `images` (./firmware-images.mjs): what this host offers the drivers that fetch an image by its digest. */
export function createRollouts({ control, files, here, images, wait = sleep }) {
    const addressOf = ref => files.addressFor(ref, here.folder());
    const text = async a => readFile(here.pathOf(a), 'utf8').catch(() => null);
    const bytes = async a => readFile(here.pathOf(a)).catch(() => null);
    async function codeAt(a, re, what) {
        if (!re.test(nameOf(a)))
            throw refuse(`${a} is not ${what}`, 400);
        const t = await text(a);
        if (t === null)
            throw refuse(`no file ${a}`, 404);
        if (await files.refused?.(a, t))
            throw refuse(`${a}: ${AGENT_WROTE}`, 422);
        try {
            return await readOntology(a, t);
        }
        catch (e) {
            throw refuse(`${a}: ${e.message}`, 422);
        }
    }
    /** The rollout, its release, the world and each target read now; what they lack; the stages. */
    async function prepare(rolloutRef) {
        const address = addressOf(rolloutRef), doc = await codeAt(address, ROLLOUT, 'a rollout (<name>.rollout.tsx)');
        const releaseAddress = resolveRef(address, doc.firmware), release = await codeAt(releaseAddress, RELEASE, 'a firmware release (<name>.firmware.tsx)');
        const imageAddress = resolveRef(releaseAddress, release.image), image = await bytes(imageAddress);
        const checks = [
            ...releaseProblems(release, { image: image ? { sha256: createHash('sha256').update(image).digest('hex'), size: image.length } : null, sbom: await text(resolveRef(releaseAddress, release.sbom)) }),
            ...rolloutProblems(doc),
        ];
        const world = await files.world(resolveRef(address, doc.world)), device = resolveRef(releaseAddress, release.device);
        const named = doc.targets?.map(t => t.unit);
        const targets = named ? named.map(uid => world.units.find(u => u.uid === uid) ?? { uid, missing: true }) : world.units.filter(u => u.deviceAddress === device);
        const units = [];
        for (const u of targets) {
            if (u.missing) {
                checks.push(checkRecord(`target:${u.uid}`, 'fail', `world ${world.address} has no unit ${u.uid}`));
                continue;
            }
            const why = ineligible(release, u, device);
            let channels = [];
            try {
                channels = channelsOf(await files.device(u.deviceAddress, u.inputs), u);
            }
            catch (e) {
                checks.push(checkRecord(`target:${u.uid}`, 'fail', `${u.uid}: ${e.message}`));
                continue;
            }
            const ch = channels.find(c => c.id === doc.channel);
            if (!why && ch?.format !== FIRMWARE_FORMAT)
                checks.push(checkRecord(`target:${u.uid}`, 'fail', `${u.uid} has no ${FIRMWARE_FORMAT} channel ${doc.channel}`));
            for (const h of doc.health ?? [])
                if (!why && !channels.some(c => c.id === h.channel))
                    checks.push(checkRecord(`health:${h.id}`, 'fail', `health ${h.id}: ${u.uid} has no channel ${h.channel}`));
            units.push({ uid: u.uid, ...(u.serial ? { serial: u.serial } : {}), ...(u.revision ? { revision: u.revision } : {}), ...(why ? { ineligible: why } : {}) });
        }
        const eligible = units.filter(u => !u.ineligible).map(u => u.uid);
        if (!eligible.length)
            checks.push(checkRecord('targets', 'fail', `no unit of ${world.address} takes this release${units.length ? `: ${units.map(u => u.ineligible).filter(Boolean).join('; ')}` : ''}`));
        const stages = failedOf(checks).some(c => ['canary', 'waves'].includes(c.id)) ? [] : planWaves(eligible, doc.canary, doc.waves);
        return { address, doc, releaseAddress, release, imageAddress, image, world, units, stages, checks };
    }
    /** The rollouts under way on this host, by run address: what advance, retry and rollback act with. */
    const live = new Map();
    const liveAt = runRef => {
        const held = control.heldAt(runRef), key = `${held.root}/runs/${held.writer.id}`;
        const ctx = live.get(key);
        if (!ctx)
            throw refuse(`${key} is not a rollout under way on this host`, 404);
        return ctx;
    };
    async function session(ctx, uid, channel) {
        const key = `${uid}.${channel}`;
        if (!ctx.sessions.has(key))
            ctx.sessions.set(key, (await control.open(ctx.who, { world: ctx.p.world.address, unit: uid, channel, reality: ctx.reality })).session);
        return ctx.sessions.get(key);
    }
    const lastSeq = async (who, s) => (await control.read(who, { session: s, after: 0, limit: 1 })).records?.at(-1)?.seq ?? 0;
    /**
     * What a unit's firmware channel says after `after`: the release running (`updated`), another image running after
     * the device said it was updating (`failed`: it went back), or nothing in `ms` (`unknown`). A reply is never proof.
     */
    async function settle(who, s, after, sha256, ms) {
        const end = Date.now() + ms;
        let last = null, updating = false;
        for (;;) {
            const recs = (await control.read(who, { session: s, after, limit: 1000 })).records ?? [];
            for (const r of recs.filter(x => x.kind === 'state')) {
                if (r.status === 'updating')
                    updating = true;
                last = r;
            }
            const running = last?.status === 'running' ? last.firmware?.sha256 : undefined;
            const floor = Number.isInteger(last?.minSecurityVersion) ? { minSecurityVersion: last.minSecurityVersion } : {};
            if (running === sha256)
                return { status: 'updated', running, seq: last.seq, ...floor };
            if (running && updating)
                return { status: 'failed', running, seq: last.seq, ...floor, detail: `the unit runs ${running} after the update: it went back to the image before it` };
            if (Date.now() >= end)
                return running ? { status: 'failed', running, seq: last.seq, ...floor, detail: `the unit still runs ${running} after ${ms} ms` } : { status: 'unknown', detail: `the unit did not say what runs within ${ms} ms: its state is unknown` };
            await wait(Math.min(50, Math.max(1, end - Date.now())));
        }
    }
    /** One health check of one unit: the check's command (if any), then the newest value its channel reports. */
    async function healthCheck(ctx, uid, h) {
        let s;
        try {
            s = await session(ctx, uid, h.channel);
        }
        catch (e) {
            return { id: h.id, status: 'unknown', detail: `${uid}.${h.channel} did not open: ${e.message}` };
        }
        const after = await lastSeq(ctx.who, s);
        if (h.command !== undefined)
            try {
                // A safing command whose link failed answers unknown; it does not throw.
                const answered = await control.send(ctx.who, { session: s, record: h.command });
                if (answered?.sent === 'unknown')
                    throw Error(answered.error);
            }
            catch (e) {
                return { id: h.id, status: 'unknown', detail: `the check's command was not carried out as asked: ${e.message}` };
            }
        const limit = h.timeoutMs ?? ASSUMED_TIMEOUT_MS, end = Date.now() + limit;
        // With no command, nothing has to arrive: the newest state the channel has now is the reading.
        const since = h.command === undefined ? Math.max(0, after - 1) : after;
        for (;;) {
            const st = [...((await control.read(ctx.who, { session: s, after: since, limit: 1000 })).records ?? [])].reverse().find(r => r.kind === 'state' && r.values?.[h.read] !== undefined);
            if (st)
                return { ...healthOf(h, { value: st.values[h.read] }), seq: st.seq };
            if (Date.now() >= end)
                return healthOf(h, { missing: `${uid}.${h.channel} reported no ${h.read} within ${limit} ms` });
            await wait(Math.min(50, Math.max(1, end - Date.now())));
        }
    }
    /** Update one unit (or send it again: `retryOf`), wait for what it runs, then its health. → { status, running?, health, detail? }. */
    async function updateOne(ctx, uid, retryOf) {
        const { release, imageAddress, doc } = ctx.p;
        const s = await session(ctx, uid, doc.channel), after = await lastSeq(ctx.who, s);
        try {
            await control.send(ctx.who, { session: s, record: { verb: 'update', version: release.version, sha256: release.sha256, size: ctx.p.image.length, image: imageAddress, ...(retryOf !== undefined ? { retryOf } : {}) } });
        }
        catch (e) {
            return { status: 'unknown', health: [], detail: `the update was not carried out as asked (${e.message}): what the unit runs is unknown` };
        }
        const settled = await settle(ctx.who, s, after, release.sha256, doc.settleMs ?? ASSUMED_SETTLE_MS);
        const health = [];
        if (settled.status === 'updated')
            for (const h of doc.health ?? [])
                health.push(await healthCheck(ctx, uid, h));
        return { ...settled, health };
    }
    async function recordUnit(ctx, what, uid, r) {
        for (const h of r.health ?? [])
            await ctx.record({ what: 'health', uid, check: h.id, status: h.status, ...(h.value !== undefined ? { value: h.value } : {}), detail: h.detail });
        const healthy = (r.health ?? []).every(h => h.status === 'pass');
        const status = r.status === 'updated' && !healthy ? 'unhealthy' : r.status;
        await ctx.record({ what, uid, status, ...(r.running ? { running: r.running } : {}), ...(r.minSecurityVersion !== undefined ? { minSecurityVersion: r.minSecurityVersion } : {}), ...(r.detail ? { detail: r.detail } : status === 'unhealthy' ? { detail: (r.health ?? []).filter(h => h.status !== 'pass').map(h => `${h.id}: ${h.detail}`).join('; ') } : {}) });
        return status;
    }
    /** The rollout's channels close as whoever opened them; the run closes as `closer`, whose seat was asked. */
    async function finish(ctx, reason, closer = ctx.who) {
        for (const s of ctx.sessions.values())
            await control.close(ctx.who, { session: s }).catch(() => { });
        ctx.sessions.clear();
        images?.withdraw(ctx.p.release.sha256, ctx.key);
        live.delete(ctx.key);
        await control.closeRun(closer, { run: ctx.key }).catch(() => { });
        return reason;
    }
    const stateOf = ctx => rolloutState(ctx.stream.records);
    const answer = ctx => ({ run: ctx.key, rollout: ctx.p.address, release: { version: ctx.p.release.version, sha256: ctx.p.release.sha256 }, reality: ctx.reality, ...stateOf(ctx) });
    return {
        /** What the rollout and its release lack, the units it would update and its stages, without sending anything. */
        async check({ rollout }) {
            const p = await prepare(rollout);
            return { rollout: p.address, release: p.releaseAddress, world: p.world.address, status: failedOf(p.checks).length ? 'fail' : 'pass', checks: p.checks, units: p.units, stages: p.stages };
        },
        /** Start a rollout as `who`, in a run of its world of `reality`: the plan and what each unit runs now. */
        async start(who, { rollout, reality }) {
            const p = await prepare(rollout), failed = failedOf(p.checks);
            if (failed.length)
                throw refuse(`${p.address} cannot start: ${failed.map(c => c.detail).join('; ')}`, 422, { checks: p.checks });
            const begun = await control.begin(who, { world: p.world.address, reality, title: `${nameOf(p.address)}: ${p.release.version} to ${p.stages.flat().length} unit(s)`, rollout: p.address });
            const held = control.heldAt(begun.run), stream = await held.writer.open(null, ROLLOUT_STREAM);
            const ctx = { key: begun.run, who, reality: begun.reality, p, sessions: new Map(), stream, record: async r => { stream.append({ src: 'operator', kind: 'evidence', ...r }); await stream.flush(); } };
            live.set(ctx.key, ctx);
            images?.offer(p.release.sha256, p.image, ctx.key);
            try {
                await ctx.record({ what: 'rollout-plan', rollout: p.address, release: p.releaseAddress, version: p.release.version, sha256: p.release.sha256, stages: p.stages, canary: p.doc.canary, waves: p.doc.waves, settleMs: p.doc.settleMs ?? ASSUMED_SETTLE_MS, ...(p.doc.settleMs === undefined ? { settleMsAssumed: true } : {}), by: who.principal ?? who });
                for (const u of p.units) {
                    if (u.ineligible) {
                        await ctx.record({ what: 'unit-before', uid: u.uid, ...(u.serial ? { serial: u.serial } : {}), status: 'skipped', detail: u.ineligible });
                        continue;
                    }
                    let running = null, floor, detail;
                    try {
                        const s = await session(ctx, u.uid, p.doc.channel), after = await lastSeq(who, s);
                        await control.send(who, { session: s, record: { verb: 'report' } });
                        const end = Date.now() + ASSUMED_TIMEOUT_MS;
                        for (;;) {
                            const st = ((await control.read(who, { session: s, after, limit: 1000 })).records ?? []).filter(r => r.kind === 'state').at(-1);
                            if (st) {
                                running = st.status === 'running' ? st.firmware?.sha256 ?? null : null;
                                floor = Number.isInteger(st.minSecurityVersion) ? st.minSecurityVersion : undefined;
                                break;
                            }
                            if (Date.now() >= end)
                                break;
                            await wait(50);
                        }
                        if (!running)
                            detail = 'the unit did not say what runs: unknown';
                    }
                    catch (e) {
                        detail = `the firmware channel did not answer (${e.message}): what runs is unknown`;
                    }
                    await ctx.record({ what: 'unit-before', uid: u.uid, ...(u.serial ? { serial: u.serial } : {}), ...(u.revision ? { revision: u.revision } : {}), ...(running ? { running } : {}), ...(floor !== undefined ? { minSecurityVersion: floor } : {}), ...(detail ? { detail } : {}) });
                }
            }
            catch (e) {
                await finish(ctx, e.message);
                throw e;
            }
            return answer(ctx);
        },
        /**
         * The next wave. Refused on a halted or finished rollout. A unit that already runs the release is not sent it.
         * Any unit that does not end up running the release and healthy halts the rollout after its wave.
         */
        async advance(who, { run }) {
            const ctx = liveAt(run), st = stateOf(ctx);
            if (st.phase === 'halted')
                throw refuse(`${ctx.key} halted: ${st.halt.reason}. A halted rollout does not advance; retry a unit (rollout_retry) or roll units back (rollout_rollback), each your own recorded command, or start a new rollout`, 409);
            const wave = st.passed + 1;
            if (wave >= ctx.p.stages.length)
                throw refuse(`${ctx.key} has run every wave`, 409);
            await ctx.record({ what: 'wave-start', wave, units: ctx.p.stages[wave], by: who.principal ?? who });
            const outcomes = [];
            for (const uid of ctx.p.stages[wave]) {
                if (st.units[uid]?.running === ctx.p.release.sha256) {
                    await ctx.record({ what: 'unit-update', uid, status: 'already', running: ctx.p.release.sha256, detail: 'it runs the release already: nothing was sent' });
                    outcomes.push('already');
                    continue;
                }
                const below = antiRollback(ctx.p.release, st.units[uid]);
                if (below) {
                    await ctx.record({ what: 'unit-update', uid, status: 'refused', detail: below });
                    outcomes.push('refused');
                    continue;
                }
                outcomes.push(await recordUnit(ctx, 'unit-update', uid, await updateOne(ctx, uid)));
            }
            const pass = outcomes.every(o => o === 'updated' || o === 'already');
            await ctx.record({ what: 'wave-end', wave, status: pass ? 'pass' : 'fail' });
            if (!pass) {
                const bad = ctx.p.stages[wave].filter((_, i) => !['updated', 'already'].includes(outcomes[i]));
                await ctx.record({ what: 'halt', wave, reason: `wave ${wave}: ${bad.map(u => `${u} ${stateOf(ctx).units[u]?.status}`).join(', ')}`, units: bad });
            }
            else if (wave === ctx.p.stages.length - 1) {
                await ctx.record({ what: 'done' });
                const out = answer(ctx);
                await finish(ctx, 'done');
                return out;
            }
            return answer(ctx);
        },
        /** A principal's decision to send one unit the update again: a new command, recorded; it does not resume the waves. */
        async retry(who, { run, unit }) {
            const ctx = liveAt(run), st = stateOf(ctx);
            if (!ctx.p.stages.flat().includes(unit))
                throw refuse(`${unit} is not a unit of this rollout`, 404);
            const before = ctx.stream.records.filter(r => r.kind === 'evidence' && ['unit-update', 'retry'].includes(r.what) && r.uid === unit).at(-1);
            if (!before)
                throw refuse(`${unit} was not sent the update in this rollout: nothing to retry`, 409);
            const prior = ctx.who;
            ctx.who = who;
            try {
                await recordUnit(ctx, 'retry', unit, await updateOne(ctx, unit, before.seq));
            }
            finally {
                ctx.who = prior;
            }
            return { ...answer(ctx), retried: unit, phase: st.phase === 'halted' ? 'halted' : stateOf(ctx).phase };
        },
        /** Boot the image each unit ran before (a command each, recorded); what runs after is what the unit says. */
        async rollback(who, { run, units }) {
            const ctx = liveAt(run);
            const prior = ctx.who;
            ctx.who = who;
            try {
                for (const uid of units ?? []) {
                    if (!ctx.p.stages.flat().includes(uid))
                        throw refuse(`${uid} is not a unit of this rollout`, 404);
                    const s = await session(ctx, uid, ctx.p.doc.channel), after = await lastSeq(who, s);
                    const before = ctx.stream.records.filter(r => r.kind === 'evidence' && r.what === 'unit-before' && r.uid === uid).at(-1)?.running;
                    let r;
                    try {
                        await control.send(who, { session: s, record: { verb: 'rollback' } });
                        r = before ? await settle(who, s, after, before, ctx.p.doc.settleMs ?? ASSUMED_SETTLE_MS) : { status: 'unknown', detail: 'what the unit ran before the rollout is unknown' };
                    }
                    catch (e) {
                        r = { status: 'unknown', detail: `the rollback was not carried out as asked (${e.message})` };
                    }
                    await ctx.record({ what: 'rollback', uid, status: r.status === 'updated' ? 'rolled-back' : r.status === 'failed' ? 'not-rolled-back' : 'unknown', ...(r.running ? { running: r.running } : {}), ...(r.minSecurityVersion !== undefined ? { minSecurityVersion: r.minSecurityVersion } : {}), ...(r.detail ? { detail: r.detail } : {}), by: who.principal ?? who });
                }
            }
            finally {
                ctx.who = prior;
            }
            return answer(ctx);
        },
        /** Where a rollout under way stands. */
        status({ run }) { return answer(liveAt(run)); },
        /**
         * End a rollout under way: its channels close, the image is no longer offered, the run ends. Only a member of
         * its run or the account's person ends it, the question `closeRun` asks, before anything closes. A safing stop
         * of a unit is another door and needs no seat.
         */
        async close(who, { run }) {
            const ctx = liveAt(run), out = answer(ctx);
            await control.seatToClose(who, run);
            await finish(ctx, `closed by ${who.principal ?? who}`, who);
            return { ...out, closed: true };
        },
    };
}
