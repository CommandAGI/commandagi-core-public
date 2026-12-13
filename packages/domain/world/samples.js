/**
 * Samples of a stream as evidence (docs/integrity.md § evidence). A contract names a stream and a time window; the
 * stream's records are stamped by the device's clock, never by "now". A selector picks the records whose `t` is in
 * [from, to) — the last, the first, or all. A proof bundle carries those records with their Merkle paths, the records
 * just outside the window (so the pick is provably complete), every seal between them, the signer's certificates and
 * anchor proofs. A verifier needs nothing else, and trusts nobody who passed the bundle along. It reports facts, and
 * never more than they show.
 */
import { lines, lineLeaf, isErased, merklePath, verifyMerklePath, hex, unhex, sha256, validateSeal, verifySealLine, keyId, unb64, b64u, canonical, verifySignature } from './seals.js';
import { certificates, verifyIdentity, identityFacts, deviceProfile } from './certs.js';
import { verifyBeacon } from './anchors.js';
export const PICKS = ['last', 'first', 'all'];
export const MAX_SAMPLES = 1000;
// Separate from a stream seal: this is the recorder's statement about run.json at proof time.
const runMessage = (bundle, text) => `commandagi.run-statement\n${canonical({ stream: bundle.stream, text, seals: bundle.seals })}`;
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));
/** A selector: { from, to } ISO times (to exclusive), pick, kinds? (record kinds to consider), limit? (for all). */
export function validateSelector(s) {
    if (!s || !time(s.from) || !time(s.to) || Date.parse(s.to) <= Date.parse(s.from))
        throw Error('a selector needs from < to (ISO times; to is exclusive)');
    if (s.pick !== undefined && !PICKS.includes(s.pick))
        throw Error(`pick must be one of ${PICKS.join(', ')}`);
    if (s.kinds !== undefined && (!Array.isArray(s.kinds) || !s.kinds.every(k => typeof k === 'string')))
        throw Error('kinds must be a list of record kinds');
    if (s.limit !== undefined && !(Number.isInteger(s.limit) && s.limit > 0 && s.limit <= MAX_SAMPLES))
        throw Error(`limit must be 1..${MAX_SAMPLES}`);
    return s;
}
/**
 * A window relative to a named moment: what an agreement stipulates (`at`: signed, delivered, deadline, checked, or an
 * ISO time), resolved against the moments the contract recorded. `beforeMs` and `afterMs` widen it either side.
 */
export function windowAt(at, { beforeMs = 0, afterMs = 0 } = {}, moments = {}) {
    const t = time(at) ? Date.parse(at) : moments[at];
    if (!Number.isFinite(t))
        throw Error(`the moment ${at} is not known`);
    if (!(beforeMs >= 0 && afterMs >= 0) || beforeMs + afterMs <= 0)
        throw Error('a window needs beforeMs or afterMs > 0');
    return { from: new Date(t - beforeMs).toISOString(), to: new Date(t + afterMs).toISOString() };
}
/** The seal groups of parsed lines: each seal with the lines it covers (in order), and the lines after the last seal. */
function groups(all) {
    const out = [];
    let pending = [];
    for (const l of all) {
        if (l.rec.kind === 'seal') {
            out.push({ seal: l, covered: pending });
            pending = [];
        }
        else
            pending.push(l);
    }
    return { sealed: out, tail: pending, all };
}
/** Whether a parsed line is a candidate sample for a selector: not a seal, and of a kind it names. */
const candidate = (rec, selector) => rec.kind !== 'seal' && !isErased(rec) && (!selector.kinds || selector.kinds.includes(rec.kind));
/**
 * Pick the samples in a window from a records.jsonl, and the span that proves the pick complete. Records are in time
 * order (a device stamps them so; a verifier checks it over the span). → { picked: [line], span: [line] }: the span
 * runs from the candidate just before the window (or the stream's first line) to the candidate just after it (or the
 * last line there is), every line between included, so no candidate can hide inside it.
 */
export function pick(text, selector, all = lines(text).filter(l => l.rec)) {
    validateSelector(selector);
    const from = Date.parse(selector.from), to = Date.parse(selector.to);
    const isCand = l => candidate(l.rec, selector);
    const inWindow = l => isCand(l) && Date.parse(l.rec.t) >= from && Date.parse(l.rec.t) < to;
    const idx = all.map((l, i) => inWindow(l) ? i : -1).filter(i => i >= 0);
    const mode = selector.pick ?? 'last';
    let chosen = mode === 'first' ? idx.slice(0, 1) : mode === 'last' ? idx.slice(-1) : idx;
    chosen = chosen.slice(0, selector.limit ?? MAX_SAMPLES);
    if (!chosen.length) {
        // Nothing in the window: the span shows the candidates either side of it, when there are any.
        const after = all.findIndex(l => isCand(l) && Date.parse(l.rec.t) >= to);
        const beforeIdx = (() => { for (let i = (after < 0 ? all.length : after) - 1; i >= 0; i--)
            if (isCand(all[i]) && Date.parse(all[i].rec.t) < from)
                return i; return -1; })();
        const lo = Math.max(0, beforeIdx), hi = after < 0 ? all.length - 1 : after;
        return { picked: [], span: all.length ? all.slice(lo, hi + 1) : [] };
    }
    let lo = chosen[0], hi = chosen.at(-1);
    if (mode !== 'last')
        while (lo > 0 && !(isCand(all[lo - 1]) && Date.parse(all[lo - 1].rec.t) < from))
            lo--;
    if (mode !== 'last' && lo > 0)
        lo--;
    if (mode !== 'first')
        while (hi < all.length - 1 && !(isCand(all[hi + 1]) && Date.parse(all[hi + 1].rec.t) >= to))
            hi++;
    if (mode !== 'first' && hi < all.length - 1)
        hi++;
    if (mode === 'last')
        lo = chosen[0];
    if (mode === 'first')
        hi = chosen.at(-1);
    return { picked: chosen.map(i => all[i]), span: all.slice(lo, hi + 1) };
}
/**
 * Build a proof bundle for a selector over one stream. `stream` is the stream folder's address (what the evidence
 * names). `anchors` maps a seal line's sha256 to its anchor proof, and `beacons` a log head (hash) to its beacon proof,
 * when the caller has them. `run` is the run.json text as read here; `signer` is its recorder's key. The statement
 * binds that text to this stream and these seals. It is a claim at proof time, not a time anchor for run.json.
 * → { stream, selector, span: [proof], picks: [index into span], seals, keys, anchors?, beacons?, unsealed? }
 */
export async function proveSamples(text, selector, { stream, anchors = {}, beacons = {}, run = null, signer = null } = {}) {
    const all = lines(text).filter(l => l.rec);
    const { picked, span } = pick(text, selector, all);
    const { sealed, tail } = groups(all);
    const sealOf = new Map();
    sealed.forEach((g, gi) => { g.covered.forEach((l, i) => sealOf.set(l, { g, gi, i })); sealOf.set(g.seal, { g, gi, i: -1 }); });
    const leavesOf = new Map();
    const proofOf = async (l) => {
        const at = sealOf.get(l);
        if (!at)
            return { line: l.line, sealed: false };
        if (at.i < 0)
            return { line: l.line, sealed: true, seal: at.gi };
        if (!leavesOf.has(at.gi))
            leavesOf.set(at.gi, await Promise.all(at.g.covered.map(c => lineLeaf(c.line, c.rec))));
        const leaves = leavesOf.get(at.gi);
        return { line: l.line, sealed: true, seal: at.gi, index: at.i, size: leaves.length, path: (await merklePath(at.i, leaves)).map(hex) };
    };
    const touched = span.map(l => sealOf.get(l)?.gi).filter(x => x !== undefined);
    // The seals from the one before the earliest touched (its block hash bounds the samples from below) to the latest.
    const lo = touched.length ? Math.max(0, Math.min(...touched) - 1) : 0, hi = touched.length ? Math.max(...touched) : -1;
    const seals = sealed.slice(lo, hi + 1).map(g => g.seal.line);
    const keys = {};
    for (const g of sealed) {
        const k = g.seal.rec.seal;
        if ((k.chain || k.spki) && !keys[k.key])
            keys[k.key] = k.chain ? { chain: k.chain } : { spki: k.spki };
    }
    const proofs = await Promise.all(span.map(proofOf));
    const bundle = {
        stream, selector,
        span: proofs.map(p => p.seal === undefined ? p : { ...p, seal: p.seal - lo }),
        picks: picked.map(l => span.indexOf(l)),
        seals, keys,
    };
    const used = {};
    for (const line of seals) {
        const h = hex(await sha256(line));
        if (anchors[h])
            used[h] = anchors[h];
    }
    if (Object.keys(used).length)
        bundle.anchors = used;
    const named = {};
    for (const line of seals) {
        const head = JSON.parse(line).seal.log?.head;
        if (head && beacons[head])
            named[head] = beacons[head];
    }
    if (Object.keys(named).length)
        bundle.beacons = named;
    if (tail.length && span.some(l => !sealOf.has(l)))
        bundle.unsealed = true;
    if (run !== null) {
        if (typeof run !== 'string' || !signer)
            throw Error('a run statement needs run.json text and its recorder signing key');
        // A recorder that is not the sealing device states the run under its own key: its certificate chain, when it
        // has one, goes beside the seals' keys so verifySamples checks it the same way.
        if (Array.isArray(signer.chain) && !bundle.keys[signer.key])
            bundle.keys[signer.key] = { chain: signer.chain };
        bundle.run = { text: run, alg: signer.alg, key: signer.key, spki: b64u(signer.spki), sig: b64u(await signer.sign(new TextEncoder().encode(runMessage(bundle, run)))) };
    }
    return bundle;
}
/**
 * Whether every key that sealed the picks has a certificate a trust store verifies that names `runKey` its stream's
 * recorder (`deviceProfile.recorder`, certs.js): a factory-certified binding, so a submitter's own key cannot be one.
 */
async function namedRecorder(bundle, sealKeys, runKey, trust, at) {
    if (!trust)
        return false;
    for (const k of sealKeys) {
        const chain = bundle.keys?.[k]?.chain;
        if (!chain)
            return false;
        const found = await verifyIdentity(certificates(chain), trust, { at });
        if (!found.ok || await keyId(found.path[0].spki) !== k)
            return false;
        const profile = found.path.map(deviceProfile).find(Boolean);
        if (profile?.recorder !== runKey)
            return false;
    }
    return true;
}
/**
 * Verify a bundle. `trust` is a trust store (certs.js); `block(chain, slot)` → { hash, time } | null looks a block up
 * (a chain RPC), for a seal that names a block and for the beacon a seal's log head descends from (`bundle.beacons`,
 * anchors.js verifyBeacon); `anchor(proof, sealHash)` → { time, ... } | null checks an anchor proof (the contract log and its
 * checkpoints). Both are optional: without them the facts say "not checked".
 * → { stream, window, pick, samples: [{ seq, t, record }], complete, sealed, signer (the picks' key), signers (every key
 *     that sealed a seal of the bundle), chain, notBefore, notAfter, clock, problems }
 */
export async function verifySamples(bundle, { trust = null, block = null, anchor = null, at = null } = {}) {
    const problems = [];
    const sel = validateSelector(bundle.selector);
    const from = Date.parse(sel.from), to = Date.parse(sel.to);
    const mode = sel.pick ?? 'last';
    // Keys: a certificate chain (identity) or a bare key (no identity beyond itself).
    const spkiOf = new Map(), identity = new Map();
    for (const [id, k] of Object.entries(bundle.keys ?? {})) {
        try {
            const chain = k.chain ? certificates(k.chain) : null;
            const spki = chain ? chain[0].spki : unb64(k.spki);
            if (await keyId(spki) !== id) {
                problems.push(`key ${id} does not match its certificate`);
                continue;
            }
            spkiOf.set(id, spki);
            identity.set(id, chain ?? null);
        }
        catch (e) {
            problems.push(`key ${id}: ${e.message}`);
        }
    }
    const seals = [];
    for (const [i, line] of (bundle.seals ?? []).entries()) {
        try {
            const rec = validateSeal(JSON.parse(line));
            const spki = spkiOf.get(rec.seal.key);
            if (!spki)
                throw Error(`its key ${rec.seal.key} is not in the bundle`);
            await verifySealLine(line, spki);
            const hash = hex(await sha256(line));
            if (i > 0) {
                const p = seals[i - 1];
                if (!p)
                    problems.push(`seal ${rec.seq} follows a seal that does not verify`);
                else if (rec.seal.key !== p.rec.seal.key) {
                    // A key change starts a new chain (seals.js verifySeals): nothing proves that the second key follows
                    // the first, so a span across it proves nothing complete, certified keys or not.
                    problems.push(rec.seal.prev === p.hash
                        ? `seal ${rec.seq}: key ${rec.seal.key} continues the chain of key ${p.rec.seal.key}, and nothing proves that succession`
                        : `seal ${rec.seq}: key ${rec.seal.key} starts a new chain after key ${p.rec.seal.key}: nothing proves that it follows, so the span proves nothing across it`);
                    if (rec.seal.from !== p.rec.seq + 1)
                        problems.push(`seal ${rec.seq} does not start right after seal ${p.rec.seq}`);
                }
                else {
                    if (rec.seal.prev !== p.hash)
                        problems.push(`seal ${rec.seq} does not chain to seal ${p.rec.seq}`);
                    if (rec.seal.from !== p.rec.seq + 1)
                        problems.push(`seal ${rec.seq} does not start right after seal ${p.rec.seq}`);
                    if (rec.seal.counter <= p.rec.seal.counter)
                        problems.push(`seal ${rec.seq}: its counter does not increase`);
                }
            }
            seals.push({ rec, hash, line });
        }
        catch (e) {
            problems.push(`seal ${i + 1} of the bundle: ${e.message}`);
            seals.push(null);
        }
    }
    // The span: every line proven in its seal (or a seal itself), seqs contiguous, times in order.
    const span = [];
    for (const [i, p] of (bundle.span ?? []).entries()) {
        let rec;
        try {
            rec = JSON.parse(p.line);
        }
        catch {
            problems.push(`line ${i + 1} of the span is not JSON`);
            span.push(null);
            continue;
        }
        let sealed = false, seal = null;
        if (p.sealed) {
            seal = seals[p.seal] ?? null;
            if (!seal)
                problems.push(`seq ${rec.seq} names a seal that does not verify`);
            else if (p.index === undefined) {
                if (p.line !== seal.line)
                    problems.push(`seq ${rec.seq} claims to be a seal it is not`);
                else
                    sealed = true;
            }
            else if (rec.seq !== seal.rec.seal.from + p.index || p.size !== seal.rec.seal.to - seal.rec.seal.from + 1 || !await verifyMerklePath(await lineLeaf(p.line, rec), p.index, p.size, (p.path ?? []).map(unhex), unhex(seal.rec.seal.root)))
                problems.push(`seq ${rec.seq} is not in its seal`);
            else
                sealed = true;
        }
        // What an erased record held is not known: it may have been a sample of the window, so the span proves no pick complete.
        if (isErased(rec))
            problems.push(`seq ${rec.seq} was erased: what it held is not known`);
        span.push({ rec, sealed, seal, t: Date.parse(rec.t) });
    }
    const ok = span.filter(Boolean);
    for (let i = 1; i < ok.length; i++) {
        if (ok[i].rec.seq !== ok[i - 1].rec.seq + 1)
            problems.push(`the span skips from seq ${ok[i - 1].rec.seq} to ${ok[i].rec.seq}`);
        if (ok[i].t < ok[i - 1].t)
            problems.push(`seq ${ok[i].rec.seq} is earlier than seq ${ok[i - 1].rec.seq}: the records are not in time order`);
    }
    const picks = (bundle.picks ?? []).map(i => span[i]).filter(Boolean);
    let reality = null, realityBy = null;
    if (bundle.run) {
        try {
            const r = bundle.run, spki = unb64(r.spki);
            if (await keyId(spki) !== r.key || !await verifySignature(r.alg, spki, unb64(r.sig), runMessage(bundle, r.text)))
                throw Error('the signature does not verify');
            if (!picks.length || picks.some(p => !p.sealed))
                throw Error('the selected samples are not all sealed: the statement cannot cover them');
            // A submitter cannot relabel a device's signed samples with a statement under their own key: the statement
            // is the samples' own recorder's, or a recorder their certificates name (a factory-certified binding).
            const sealed = [...new Set(picks.map(p => p.seal.rec.seal.key))], own = sealed.every(k => k === r.key);
            if (!own && !await namedRecorder(bundle, sealed, r.key, trust, picks[0].t))
                throw Error('the key is not the selected samples\' recorder, and no certificate names it their run\'s recorder');
            const run = JSON.parse(r.text);
            if (run.reality !== 'physical' && run.reality !== 'simulation')
                throw Error('run.json says no reality');
            reality = run.reality;
            realityBy = { key: r.key, by: own ? 'device' : 'recorder' };
        }
        catch (e) {
            problems.push(`run statement: ${e.message}`);
        }
    }
    const isCand = x => candidate(x.rec, sel);
    const inWin = x => isCand(x) && x.t >= from && x.t < to;
    for (const x of picks) {
        if (!isCand(x))
            problems.push(`sample seq ${x.rec.seq} is a ${x.rec.kind}, not a sample of this selector`);
        else if (!inWin(x))
            problems.push(`sample seq ${x.rec.seq} at ${x.rec.t} is outside the window`);
    }
    // Complete: within the span, the picks are exactly what the mode asks of the window's candidates, and the span reaches
    // a candidate outside the window on each side the mode needs (or the stream's first line, before which nothing is).
    // A pick bounds its own side. With no pick, nothing does: both sides must be shown.
    const spanSealed = ok.length > 0 && ok.every(x => x.sealed);
    const windowCands = ok.filter(inWin);
    const want = mode === 'first' ? windowCands.slice(0, 1) : mode === 'last' ? windowCands.slice(-1) : windowCands;
    const sameSet = want.length === picks.length && want.every((x, i) => x === picks[i]);
    const first = ok[0], last = ok.at(-1);
    const boundedAfter = (mode === 'first' && picks.length > 0) || (last && isCand(last) && last.t >= to);
    const boundedBefore = (mode === 'last' && picks.length > 0) || (first && (first.rec.seq === 1 || (isCand(first) && first.t < from)));
    const complete = spanSealed && sameSet && !!boundedAfter && !!boundedBefore && !problems.length;
    const completeness = complete
        ? (!picks.length ? 'the window holds no sample: the sample after it is shown, and the one before it or the stream\'s start' : mode === 'last' ? 'the next sample is after the window' : mode === 'first' ? 'the sample before is before the window, or there is none' : 'the samples either side are outside the window')
        : !spanSealed ? 'a line between the pick and its bounds is not covered by a seal'
            : !sameSet ? 'the picks are not the ones the window holds'
                : !boundedAfter ? 'the stream has nothing sealed after the window yet'
                    : !boundedBefore ? 'nothing sealed is shown before the window' : 'the proof has problems';
    // Time bounds: the latest block named at or before the earliest pick's seal; the earliest anchor at or after it.
    const firstSealIdx = picks.length && picks.every(x => x.sealed) ? Math.min(...picks.map(x => seals.indexOf(x.seal))) : null;
    let notBefore = null, notAfter = null;
    // A seal names a block, or the contract log's head (proven to descend from a block the log holds), or both: the later
    // block bounds it.
    const boundOf = async (s) => {
        const out = [];
        const b = s.rec.seal.block, log = s.rec.seal.log;
        if (b) {
            const found = block ? await block(b.chain, b.slot) : null;
            if (found && found.hash !== b.hash)
                problems.push(`seal ${s.rec.seq} names block ${b.slot} with a hash the chain does not have`);
            else
                out.push(found ? { chain: b.chain, slot: b.slot, time: found.time } : { chain: b.chain, slot: b.slot, time: null, checked: false });
        }
        if (log) {
            const proof = bundle.beacons?.[log.head];
            if (!proof)
                out.push({ via: { seq: log.seq }, time: null, checked: false, unproven: true });
            else {
                const r = await verifyBeacon(proof, log, { block });
                if (r.problems.length)
                    problems.push(...r.problems.map(p => `seal ${s.rec.seq}'s log head: ${p}`));
                else
                    out.push({ chain: r.chain, slot: r.slot, time: r.time, ...(r.checked ? {} : { checked: false }), via: r.via });
            }
        }
        const proven = out.filter(x => !x.unproven);
        return proven.length ? proven.reduce((a, x) => x.slot > a.slot ? x : a) : out[0] ?? null;
    };
    if (firstSealIdx !== null && firstSealIdx >= 0) {
        for (let i = firstSealIdx - 1; i >= 0 && !notBefore; i--)
            if (seals[i])
                notBefore = await boundOf(seals[i]);
        for (let i = firstSealIdx; i < seals.length && !notAfter; i++) {
            const s = seals[i];
            const proof = s && bundle.anchors?.[s.hash];
            if (!proof)
                continue;
            const r = anchor ? await anchor(proof, s.hash) : null;
            if (r?.problems?.length)
                problems.push(...r.problems.map(p => `anchor of seal ${s.rec.seq}: ${p}`));
            const { problems: _p, ...found } = r ?? {};
            notAfter = r?.time ? { ...found, seal: s.rec.seq } : !r ? { checked: false, seal: s.rec.seq } : null;
        }
    }
    // A certificate is checked at the time the sample was signed: the anchor's when there is one, else the record's own.
    const when = at ?? (notAfter?.time ? Date.parse(notAfter.time) : picks.length ? picks[0].t : Date.now());
    for (const [id, chain] of identity)
        identity.set(id, chain ? (trust ? identityFacts(await verifyIdentity(chain, trust, { at: when })) : { trusted: false, problems: ['no trust store'] }) : { trusted: false, bare: true, problems: ['a bare key: no certificate names who holds it'] });
    const signing = picks.find(x => x.seal)?.seal.rec.seal ?? null;
    const signers = [...new Set(seals.filter(Boolean).map(s => s.rec.seal.key))].map(key => ({ key, ...identity.get(key) }));
    return {
        stream: bundle.stream, reality, realityBy, window: { from: sel.from, to: sel.to }, pick: mode,
        samples: picks.map(x => ({ seq: x.rec.seq, t: x.rec.t, sealed: x.sealed, record: x.rec })),
        complete, completeness, sealed: picks.length > 0 && picks.every(x => x.sealed), unsealed: !!bundle.unsealed,
        signer: signing ? { key: signing.key, ...identity.get(signing.key) } : null, signers,
        clock: signing?.clock ?? null, status: signing?.status ?? null,
        notBefore, notAfter, problems,
    };
}
// The device profile's `lock` (certs.js deviceProfile), as the factory certified it.
const LOCK_TEXT = {
    efuse: '; main chip locked in its eFuses at the factory (secure boot, flash and NVS encryption, JTAG off), checked before the key was certified: the key is software, encrypted at rest',
    none: '; main chip not locked (reflashable, its flash readable): anyone who held the unit could have copied the key',
};
// A sealing camera's status fields (its firmware's src/chip_lock_status.h), each as what it would show if true.
const STATUS_TEXT = {
    boot: v => v === 'verified' ? 'boot verified (it runs only signed firmware)' : `boot ${v} (any firmware can run)`,
    flash: v => v === 'release' ? 'flash encrypted, release mode (no readout, no plaintext reflash)' : v === 'development' ? 'flash encrypted, development mode (reflashable)' : `flash ${v} (readable)`,
    nvs: v => v === 'encrypted' ? 'NVS encrypted (the stored key is encrypted at rest)' : `NVS ${v} (the stored key is readable from flash)`,
    jtag: v => v === 'off' ? 'JTAG off' : `JTAG ${v} (a debugger can read memory)`,
    dl: v => v === 'secure' ? 'ROM download mode secure (it cannot read flash)' : v === 'off' ? 'ROM download mode off' : `ROM download mode ${v}`,
};
/** The facts as plain text: what a determination's seats read (one evidence item). */
export function samplesText(f) {
    const out = [];
    out.push(`Stream ${f.stream}`);
    const stated = !f.reality ? '' : f.realityBy?.by === 'recorder'
        ? ` (stated by key ${f.realityBy.key}, which the samples' certificate names their run's recorder)`
        : ' (stated by the samples\' own sealing key)';
    out.push(`Reality: ${f.reality ?? 'not proven'}${stated}.`);
    out.push(`Window [${f.window.from}, ${f.window.to}) by the record's own time; pick: ${f.pick}.`);
    if (!f.samples.length)
        out.push('No record of the stream is in the window.');
    for (const s of f.samples) {
        const { t: _t, seq: _seq, ...body } = s.record;
        out.push(`Record seq ${s.seq} at ${s.t}${s.sealed ? '' : ' (NOT sealed)'}: ${JSON.stringify(body)}`);
    }
    out.push(`Complete: ${f.complete ? 'yes' : 'no'} (${f.completeness}).`);
    if (!f.signers.length)
        out.push('Signed: no.');
    for (const i of f.signers) {
        const who = i.trusted ? `a certificate from ${i.anchor} (trust list ${i.set}) for ${i.subject?.CN ?? i.subject?.O ?? 'an unnamed subject'}${i.serial ? `, serial ${i.serial}` : ''}` : i.bare ? 'a bare key with no certificate' : `a certificate that no trusted list issued (${(i.problems ?? []).join('; ')})`;
        out.push(`Signed by key ${i.key}: ${who}.`);
        if (i.device)
            out.push(`The certificate says: product ${i.device.product ?? '?'}; key held in ${i.device.key ?? '?'}${i.device.element ? ` (${i.device.element})` : ''}; tamper envelope ${i.device.envelope ?? 'none'}${LOCK_TEXT[i.device.lock] ?? ''}.`);
        if (i.android)
            out.push(`Android key attestation: key in ${i.android.securityLevel}; boot ${i.android.verifiedBootState ?? 'unknown'}; bootloader ${i.android.deviceLocked ? 'locked' : 'unlocked'}.`);
    }
    if (f.status) {
        out.push(`The device declared at sealing: ${JSON.stringify(f.status)} (a claim by the device, signed).`);
        const said = Object.entries(STATUS_TEXT).filter(([k]) => typeof f.status[k] === 'string').map(([k, t]) => t(f.status[k]));
        if (said.length)
            out.push(`What the device says of its chip: ${said.join('; ')}. The key that signed this report is the key it protects, so the report holds only as far as the key's certificate and the factory that checked the chip are trusted. It says nothing about what the sensor saw.`);
    }
    out.push(`Clock: ${f.clock ?? 'not stated'}.`);
    const nb = f.notBefore;
    out.push(!nb ? 'Not before: no block hash bounds it.'
        : nb.unproven ? `Not before: the seal names the CommandAGI log head at seq ${nb.via.seq}, with no beacon proof, so no block bounds it.`
            : `Not before: made after block ${nb.chain} slot ${nb.slot}${nb.time ? ` (${nb.time})` : ' (not checked against the chain)'}${nb.via ? ` (via the CommandAGI log head at seq ${nb.via.seq})` : ''}.`);
    out.push(f.notAfter ? `Not after: ${f.notAfter.checked === false ? 'an anchor proof that was not checked' : `${f.notAfter.what ?? 'anchored'} at ${f.notAfter.time}${f.notAfter.tx ? ` (transaction ${f.notAfter.tx})` : ''}`}.` : 'Not after: not anchored.');
    if (f.unsealed)
        out.push('Some records in the window are after the last seal: nothing signed covers them.');
    out.push(f.problems.length ? `Problems: ${f.problems.join('; ')}.` : 'Problems: none.');
    return out.join('\n');
}
