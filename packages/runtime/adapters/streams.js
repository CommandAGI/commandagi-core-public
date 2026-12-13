/**
 * Recording runs and streams (docs/devices.md, docs/worlds-and-runs.md). A sink is a file source rooted at the RUN
 * ROOT, the folder holding runs/ (the folder of the file the run is of by default; the pane's folder when that one
 * cannot be written, docs/addresses.md § runs), with write(path, bytes) (and append when it can grow a file in place).
 * Without one (a read-only example) the run still happens in memory and says it is not recorded. Every record goes
 * through core appendRecord, so each write enforces the run's source rule (its reality) and the channel's direction. Every join and leave goes through members.jsonl.
 *
 * A recorder owns the files it writes: each replacing write names the version it last wrote there (null the first
 * time: the file must not exist yet), through `put` — the sink refuses with "changed elsewhere" when something else
 * changed it (files.js). The recorder never retries a refused write. The error surfaces, and a stream left without
 * its end reads as interrupted, state unknown. The recorder grows a file (records.jsonl, members.jsonl, a media file,
 * data.bin) through `appendTo`, naming the size it last left it (0 first: every run a recorder writes is new). The sink
 * refuses an append to a file that some other writer grew or cut.
 *
 * Strands (docs/sync.md § rule 2): a recorder is one replica (`replica`: a host's id, a browser's id). Every stream
 * folder it writes is its own strand, `<stream>@<replica>`, and every record it writes carries its clock (`hlc`), which
 * is later than every record this recorder wrote or was shown (`saw`). A strand file changes only by bytes at its end.
 *
 * Sealing (docs/integrity.md): a recorder given a `seal` key seals every stream it writes — a signed checkpoint over the
 * lines and media bytes since the last one, every `everyMs` and at close. A stream that a device seals itself is opened
 * with `{ sealedBy: 'device' }`: the device is its only writer, and the recorder keeps the device's lines byte for byte
 * (appendLines). Lines are kept as written, so what was signed is what is in the file.
 */
import { validateRun, validateRunOf, unitMayJoin, openStream, closeStream, rejoinStream, interruptStream, validateRecord, streamPaths, streamId, membersPath, checkAppend, serializeRecords, stamp, parseRecords, isConversation as isConversationStream } from '../../domain/world/streams.js';
import { appendMember, forkSeed, message, parseMemberRef, parseMembers, CHAT } from '../../domain/world/runs.js';
import { encodeFrames, decodeFrames } from '../../domain/world/bytes.js';
import { stampFrame } from '../../domain/world/mjpeg.js';
import { sealer as makeSealer, sha256, hex, chainStands } from '../../domain/world/seals.js';
import { tick, later, REPLICA, sameStrand, recordSalt } from '../../domain/world/sync.js';
import { changedElsewhere, versionOf } from './files.js';
const encode = x => new TextEncoder().encode(typeof x === 'string' ? x : JSON.stringify(x, null, 2) + '\n');
const suffix = () => Math.random().toString(36).slice(2, 6).padEnd(4, '0');
export class RunWriter {
    /**
     * Start a run of the file `of` (as read: `{ address, kind?, units? }`; only a world has a kind; null: a
     * conversation about nothing) (session: a hand connection; recipe: a recipe; thread: a conversation). Writes
     * runs/<id>/run.json, whose `of` is `ofRef` (the caller's refFrom(<run.json address>, of.address); the file's
     * address when it gives none). `reality` (physical | simulation) is what the run is: given now, or once later
     * (`realize`), before its first unit joins; a physical run is of a physical world only. `from: { run: <ref>, t }`
     * names the moment it forked from; `simulator: { driver, settings }` how a simulation runs. `test`: what a recorded
     * test journey says about itself (docs/testing.md § test review); `amend` changes it later. `proposal`: the ref (from
     * run.json) of the approved proposal a physical run acts under. `testplan`, `rollout`: the ref (from run.json) of the
     * test plan or the firmware rollout a run of a world carries out. `id`: the run's folder name, when the caller names it
     * (a proposal's sketch, a recorder's own name); else the start time. `description`: a sentence on what the run is for. `replica`: the id of the replica that records (required): its stream
     * folders are `<stream>@<replica>`. `agent`: a thread's agent this host runs (`{ route }`, local-host/agent-clis.mjs).
     * `parent: { run, step }`: the run whose step called this one (a child workflow run, docs/workflows.md). `thread`:
     * the platform's id of the thread a cloud runtime records for (its door takes only that thread's runs).
     */
    static async start(sink, { of = null, ofRef, reality, kind, from, simulator, title, description, test, proposal, testplan, rollout, parent, id, replica, agent, thread, now = () => new Date().toISOString(), seal = null, salt = null }) {
        const started = now(), ref = ofRef ?? of?.address;
        const run = validateRunOf({ id: id ?? `${stamp(started).toLowerCase()}-${suffix()}`, ...(ref ? { of: ref } : {}), ...(reality ? { reality } : {}), kind, started, ...(title ? { title } : {}), ...(description ? { description } : {}), ...(thread ? { thread } : {}), ...(agent ? { agent } : {}), ...(from ? { from } : {}), ...(parent ? { parent } : {}), ...(simulator ? { simulator } : {}), ...(proposal ? { proposal } : {}), ...(testplan ? { testplan } : {}), ...(rollout ? { rollout } : {}), ...(test ? { test } : {}) }, of);
        const w = new RunWriter(sink, of, run, now, replica);
        w.seal = seal;
        /** Only generators and tests pass `salt` (a function returning 16 hex digits) so a re-run is byte-identical; a recorder always salts at random (docs/integrity.md § erasing one record). */
        w.salt = salt;
        await w.save();
        return w;
    }
    /**
     * Fork: a simulated run of the file `of` (the one the parent is of) from moment `t` of `parent` ({ run: run.json,
     * ref: the ref to it written in `from.run`, streams: [{ meta, records }] }). It starts with the parent's state
     * folded at t, written as each seeded stream's first record (the fork's step 0). A physical world's twin is such a
     * run, never a second world. Fork never writes the parent.
     */
    static async fork(sink, { of, ofRef, parent, t, kind = 'session', simulator, title, id, replica, now }) {
        const seeds = forkSeed({ parent: parent.run, parentStreams: parent.streams, t, reality: 'simulation', units: of?.units ?? [], ...(now ? { now } : {}) });
        const w = await RunWriter.start(sink, { of, ofRef, reality: 'simulation', kind, from: { run: parent.ref, t }, simulator, title, id, replica, now });
        for (const s of seeds) {
            const channel = parent.streams.find(p => p.meta?.unit === s.uid && p.meta?.channel === s.channel)?.meta;
            const writer = await w.open({ uid: s.uid, device: s.device }, { id: s.channel, dir: channel.dir, medium: 'records', format: channel.format, ...(channel.dialect ? { dialect: channel.dialect } : {}) }, { reason: `fork of ${parent.run.id} at ${t}` });
            writer.append(s.record);
        }
        await Promise.all([...w.streams.values()].map(s => s.flush()));
        return w;
    }
    /**
     * Hold again a run this replica recorded and did not end (a thread after its host started again): run.json,
     * members.jsonl and this replica's own strands (`strands`: [{ meta }], their stream.json as read) are read through the
     * sink, so each next write names the version or size the file has now. A strand of a unit or a session that has no
     * end was cut when the host stopped: it is ended here as interrupted (state unknown), and its unit leaves the run with
     * that reason; nothing papers over the gap. The conversation stays open. A sealed strand continues its own chain
     * (the last seal's hash and counter), and its next seal covers every line after the last one.
     */
    static async resume(sink, { of = null, run, strands = [], replica, now = () => new Date().toISOString(), seal = null }) {
        if (run.ended)
            throw Error(`run ${run.id} has ended: it is not held again`);
        const w = new RunWriter(sink, of, validateRunOf(run, of), now, replica);
        w.seal = seal;
        const bytesAt = async path => { try {
            const f = await sink.read(path);
            const b = f?.bytes ?? f;
            return b instanceof Uint8Array ? b : new Uint8Array(b);
        }
        catch {
            return null;
        } };
        // A host that stopped inside a write left a last line with no newline: it gets one, so the next line stands alone.
        const endLine = async (path, b) => {
            if (b.length && b.at(-1) !== 10 && sink.append)
                await w.appendTo(path, encode('\n'));
        };
        const lineRecord = line => { try {
            return JSON.parse(line);
        }
        catch {
            return null;
        } };
        const runBytes = await bytesAt(`runs/${run.id}/run.json`);
        if (!runBytes)
            throw Error(`run ${run.id} has no run.json to hold again`);
        w.versions.set(`runs/${run.id}/run.json`, await versionOf(runBytes));
        const membersBytes = await bytesAt(membersPath(run.id));
        if (membersBytes) {
            w.members = parseMembers(new TextDecoder().decode(membersBytes)).records;
            w.saw(w.members.at(-1)?.hlc);
            w.sizes.set(membersPath(run.id), membersBytes.length);
            await endLine(membersPath(run.id), membersBytes);
        }
        const cut = [];
        for (const { meta } of strands) {
            if (!meta || meta.run !== run.id)
                continue;
            const unit = meta.unit ? { uid: meta.unit, device: meta.device } : null;
            const channel = { id: meta.channel, dir: meta.dir, medium: meta.medium, format: meta.format, ...(meta.encoding ? { encoding: meta.encoding } : {}) };
            const s = new StreamWriter(w, unit, channel, { format: meta.file ? meta.file.split('.').pop() : null, encoding: meta.encoding });
            s.meta = meta;
            const metaBytes = await bytesAt(s.paths.meta);
            w.versions.set(s.paths.meta, metaBytes ? await versionOf(metaBytes) : null);
            const recordBytes = await bytesAt(s.paths.records);
            if (recordBytes) {
                const text = new TextDecoder().decode(recordBytes);
                s.lines = text.split('\n').filter(l => l.trim());
                s.records = parseRecords(text).records;
                s.written = s.lines.length;
                s.made = true;
                w.sizes.set(s.paths.records, recordBytes.length);
                await endLine(s.paths.records, recordBytes);
                for (const r of s.records)
                    w.saw(r.hlc ?? null);
            }
            if (s.paths.media)
                s.mediaSize = (await bytesAt(s.paths.media))?.length ?? 0;
            if (s.paths.data && (meta.encoding?.type === 'frames' || meta.encoding?.type === 'splats')) {
                // Frames go on after the strand's last: its size for the next append, its time for the next frame's.
                const data = await bytesAt(s.paths.data);
                if (data) {
                    w.sizes.set(s.paths.data, data.length);
                    const last = decodeFrames(meta.encoding, data).frames.at(-1);
                    if (last) {
                        s.lastT = last[0];
                        s.lastFrame = last;
                    }
                }
            }
            if (s.sealedBy === 'host') {
                // The chain goes on from the strand's last seal; the lines after it wait for the next one.
                let prev = null, counter = -1, after = 0;
                for (const [i, line] of s.lines.entries()) {
                    const r = lineRecord(line);
                    if (r?.kind === 'seal' && r.seal?.key === seal.key) {
                        prev = hex(await sha256(line));
                        counter = r.seal.counter;
                        after = i + 1;
                    }
                }
                s.sealer = makeSealer({ alg: seal.alg, key: seal.key, spki: seal.spki, chain: seal.chain, sign: seal.sign, clock: seal.clock ?? 'host', counter: counter + 1, prev, ...(seal.status ? { status: seal.status } : {}) });
                for (const line of s.lines.slice(after)) {
                    const r = lineRecord(line);
                    if (r && r.kind !== 'seal') {
                        await s.sealer.line(line, r.seq);
                        s.unsealed = (s.unsealed ?? 0) + 1;
                    }
                }
            }
            w.streams.set(s.key, s);
            if (meta.ended !== undefined)
                s.closed = true;
            else if (!isConversationStream(meta))
                cut.push(s);
        }
        for (const s of cut) {
            s.meta = interruptStream(s.meta, s.records.at(-1)?.t);
            s.closed = true;
            await s.save();
            if (s.unit && w.unitPresent(s.unit.uid, s.channel.id))
                w.leave({ uid: s.unit.uid, device: s.unit.device, channel: s.channel.id, reason: 'the host stopped: state unknown' });
        }
        await w.memberChain;
        return w;
    }
    /** Whether a unit is in the run now by `channel` (its last join or leave by that channel). */
    unitPresent(uid, channel) {
        let inRun = false;
        for (const r of this.members)
            if (r.uid === uid && (r.channel ?? null) === (channel ?? null))
                inRun = r.event === 'join';
        return inRun;
    }
    constructor(sink, of, run, now, replica) {
        if (!REPLICA.test(replica ?? ''))
            throw Error(`a recorder is one replica: it needs its id (a host's id, a browser's id), not ${replica}`);
        this.replica = replica;
        this.clock = null;
        this.sink = sink?.write ? sink : null; this.of = of; this.run = run; this.now = now; this.streams = new Map(); this.members = []; this.memberChain = Promise.resolve(); this.memberListeners = new Set(); this.versions = new Map(); this.writes = new Map(); this.sizes = new Map(); this.appends = new Map();
    }
    /**
     * The clock value of the next record this replica writes, whose time is `t` (ISO): later than all it wrote or was
     * shown, and not before `t` (sync.js tick). The record's own time is the wall time, so the clock asks no second one.
     */
    tick(t) { return (this.clock = tick(this.clock, Date.parse(t))); }
    /** A record of another replica was read here (its `hlc`): what this recorder writes next sorts after it. */
    saw(clock) { this.clock = later(this.clock, clock ?? null); }
    get id() { return this.run.id; }
    get recorded() { return !!this.sink; }
    get closed() { return !!this.run.ended; }
    /** What the run is: physical | simulation, or null while it holds only a conversation. */
    get reality() { return this.run.reality ?? null; }
    /**
     * Say what the run is, once, before its first unit joins (docs/worlds-and-runs.md § runs): the same reality again
     * is nothing; another one is refused, so a run never changes what it claims.
     */
    async realize(reality) {
        if (this.run.reality === reality)
            return;
        if (this.run.reality !== undefined)
            throw Error(`run ${this.id} is ${this.run.reality}: a run never changes its reality`);
        this.run = validateRunOf({ ...this.run, reality }, this.of);
        await this.save();
    }
    /**
     * Say how the simulation runs, once, before its first simulator record (a design launched from a page: the scene
     * it compiled to). A run names one simulator, and only a simulated run names one.
     */
    async simulates(simulator) {
        if (this.run.simulator)
            throw Error(`run ${this.id} already names its simulator (${this.run.simulator.driver})`);
        if (this.run.reality !== 'simulation')
            throw Error(`run ${this.id} is ${this.run.reality ?? 'of no reality'}: only a simulated run names a simulator`);
        this.run = validateRunOf({ ...this.run, simulator }, this.of);
        await this.save();
    }
    /**
     * Replace one of this run's files, naming the version this recorder last wrote there (null: it must not exist yet).
     * Writes to one path are chained, so each one names the version the one before it made.
     */
    put(path, bytes) {
        if (!this.sink)
            return Promise.resolve(null);
        const next = (this.writes.get(path) ?? Promise.resolve()).catch(() => { }).then(async () => {
            const r = await this.sink.write(path, bytes, { expect: this.versions.get(path) ?? null });
            this.versions.set(path, r?.version ?? null);
            return r;
        });
        this.writes.set(path, next);
        return next;
    }
    /**
     * Grow one of this run's files, naming the size this recorder last left it (0 the first time: the run is new) —
     * the append's version (files.js). The sink refuses it when something else changed the file. Appends to one path
     * are chained, so each one names the size the one before it made. Never retried.
     */
    appendTo(path, bytes) {
        if (!this.sink?.append)
            return Promise.reject(Error(`${this.sink ? 'this sink cannot append' : 'not recorded'}: ${path}`));
        const chunk = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        const next = (this.appends.get(path) ?? Promise.resolve()).catch(() => { }).then(async () => {
            const expectSize = this.sizes.get(path) ?? 0;
            const r = await this.sink.append(path, chunk, { expectSize });
            this.sizes.set(path, Number.isSafeInteger(r?.size) ? r.size : expectSize + chunk.byteLength);
            return r;
        });
        this.appends.set(path, next);
        return next;
    }
    /**
     * Grow a file while the page unloads, through the sink's appendNow (a keepalive request); never awaited. Each one
     * names the size the one before it made: a closing page may send a stream's safing note, then the rest.
     */
    appendNow(path, bytes) {
        const expectSize = this.sizes.get(path) ?? 0;
        this.sizes.set(path, expectSize + bytes.byteLength);
        void this.sink?.appendNow?.(path, bytes, { expectSize })?.catch?.(() => { });
    }
    /** The same, handed to the sink's writeNow (a keepalive request) while the page unloads; never awaited. */
    putNow(path, bytes) {
        const write = this.sink?.writeNow ?? this.sink?.write;
        void write?.call(this.sink, path, bytes, { expect: this.versions.get(path) ?? null })?.catch?.(() => { });
    }
    async save() { validateRun(this.run); await this.put(`runs/${this.run.id}/run.json`, encode(this.run)); }
    /** Change what run.json says of the run beside its identity (a test's status, its layout): `test` is merged. */
    async amend({ title, test, proposal }) {
        // A run names the proposal it acts under once: a page's run that an agent then acts in under one (its stream
        // says from when). It never names another.
        if (proposal !== undefined && this.run.proposal !== undefined && this.run.proposal !== proposal)
            throw Error(`run ${this.id} acts under ${this.run.proposal}, not ${proposal}`);
        this.run = validateRunOf({ ...this.run, ...(title !== undefined ? { title } : {}), ...(proposal !== undefined ? { proposal } : {}), ...(test ? { test: { ...this.run.test, ...test } } : {}) }, this.of);
        await this.save();
    }
    /** Where this run's run.json is (an address), when its sink names its folder; else null. */
    get runFile() { return this.sink?.id ? `${this.sink.id}/runs/${this.run.id}/run.json` : null; }
    /** Watch joins and leaves. Returns an unsubscribe function. */
    onMembers(fn) { this.memberListeners.add(fn); return () => this.memberListeners.delete(fn); }
    /**
     * Record a join or leave in members.jsonl ({ uid + device | person | agent, channel?, reason? }). Append in place
     * when the sink can, else rewrite the whole file. Writes are chained, so lines never cross.
     */
    member(event, who) {
        if (this.closed)
            throw Error(`run ${this.id} is closed`);
        const t = who.t ?? this.now(), record = { t, seq: (this.members.at(-1)?.seq ?? 0) + 1, hlc: this.tick(t), src: who.src ?? (who.uid && this.run.reality === 'simulation' ? 'sim' : 'operator'), kind: 'event', event, ...pick(who, ['uid', 'device', 'channel', 'person', 'agent', 'replica', 'reason']) };
        if (record.src === 'device' || record.src === 'sim') {
            // A unit's own join follows the run's reality; people and agents are operators.
            if (record.src !== ({ physical: 'device', simulation: 'sim' })[this.run.reality])
                throw Error(`${record.src} may not join ${this.run.reality ? `a ${this.run.reality} run` : 'a run with no reality'} (${this.id})`);
        }
        this.members = appendMember(this.members, record);
        for (const f of this.memberListeners)
            f(record);
        const path = membersPath(this.id), line = JSON.stringify(record) + '\n';
        if (this.sink)
            this.memberChain = this.memberChain.then(() => this.sink.append ? this.appendTo(path, encode(line)) : this.put(path, encode(serializeRecords(this.members)))).catch(e => console.warn('members', e));
        return record;
    }
    join(who) { return this.member('join', who); }
    leave(who) { return this.member('leave', who); }
    /** Whether a person or agent (`person:<id>` / `agent:<id>`) is in the run now. */
    present(ref) {
        const { kind, id } = parseMemberRef(ref);
        let inRun = false;
        for (const r of this.members)
            if (r[kind] === id)
                inRun = r.event === 'join';
        return inRun;
    }
    /**
     * Open one channel of one unit (video/audio need their container format, bytes an encoding), or with unit null
     * one of the run's own streams (its conversation). The unit joins the run by that channel. To open a stream that
     * this run already closed is a rejoin: the same folder continues, seq keeps increasing, a new span opens.
     * Opening is not connecting: the caller binds an adapter.
     */
    async open(unit, channel, { format, encoding, reason, sealedBy } = {}) {
        // A record names a unit's device by its absolute address: a stream file is not beside the world that holds the ref.
        if (unit?.deviceAddress)
            unit = { ...unit, device: unit.deviceAddress };
        if (this.closed)
            throw Error(`run ${this.id} is closed`);
        const refused = unit ? unitMayJoin(this.run, this.of) : null;
        if (refused)
            throw Error(refused);
        const key = streamId(unit ? unit.uid : null, channel.id);
        const existing = this.streams.get(key);
        if (existing && !existing.closed)
            return existing;
        let s = existing;
        if (s)
            s.rejoin();
        else {
            s = new StreamWriter(this, unit, channel, { format, encoding, sealedBy });
            this.streams.set(key, s);
        }
        await s.save();
        if (unit) {
            this.join({ uid: unit.uid, device: unit.device, channel: channel.id, ...(reason ? { reason } : {}) });
            await this.memberChain;
        }
        return s;
    }
    /** The run's conversation (a thread is a run with one): streams/chat/, opened on first use. */
    async chat() { return this.open(null, CHAT); }
    /** Say something in the run's conversation as person:<id> or agent:<id>; the speaker joins first if absent. */
    async say({ from, text }) {
        return this.note(message({ from, text }));
    }
    /** A note of the conversation built elsewhere (a question, a reply, a withdrawal: annotations.js); its speaker joins first if absent. */
    async note(m) {
        const { kind, id } = parseMemberRef(m.from);
        const chat = await this.chat();
        if (!this.present(m.from))
            this.join({ [kind]: id });
        return chat.append(m);
    }
    /** Close every stream (each unit leaves) and the run: `ended` written. */
    async close({ reason = 'run closed' } = {}) {
        for (const s of this.streams.values())
            await s.close({ reason });
        if (!this.run.ended) {
            for (const kind of ['person', 'agent'])
                for (const id of new Set(this.members.filter(r => r[kind]).map(r => r[kind])))
                    if (this.present(`${kind}:${id}`))
                        this.leave({ [kind]: id, reason });
            this.run = { ...this.run, ended: this.now() };
            await this.memberChain;
            await this.save();
        }
    }
    /**
     * Close now, without waiting (the page is going away). Every stream and the run get their `ended`, and the files
     * go to the sink's writeNow (a keepalive request that outlives the page) where it has one. A write that still does
     * not land leaves the stream without an end: interrupted, state unknown — never a false end.
     */
    closeNow({ reason = 'page closed' } = {}) {
        if (this.run.ended)
            return;
        const t = this.now(), put = (path, bytes) => { try {
            this.putNow(path, bytes);
        }
        catch { /* best effort: the page is unloading */ } };
        for (const s of this.streams.values()) {
            if (s.closed)
                continue;
            s.sealTailNow();
            if (s.paths.records && (s.timer || s.written < s.lines.length))
                try {
                    s.flushNow();
                }
                catch { /* best effort: the page is unloading */ }
            clearTimeout(s.timer);
            s.timer = null;
            const clean = s.end(t);
            put(s.paths.meta, encode(s.meta));
            if (s.unit && clean)
                this.members = appendMember(this.members, { t, seq: (this.members.at(-1)?.seq ?? 0) + 1, hlc: this.tick(t), src: this.run.reality === 'simulation' ? 'sim' : 'operator', kind: 'event', event: 'leave', uid: s.unit.uid, device: s.unit.device, channel: s.channel.id, reason });
        }
        for (const kind of ['person', 'agent'])
            for (const id of new Set(this.members.filter(r => r[kind]).map(r => r[kind])))
                if (this.present(`${kind}:${id}`))
                    this.members = appendMember(this.members, { t, seq: (this.members.at(-1)?.seq ?? 0) + 1, hlc: this.tick(t), src: 'operator', kind: 'event', event: 'leave', [kind]: id, reason });
        if (this.members.length)
            put(membersPath(this.id), encode(serializeRecords(this.members)));
        this.run = { ...this.run, ended: t };
        put(`runs/${this.run.id}/run.json`, encode(this.run));
    }
}
/**
 * A recorder in a run another replica is home of (docs/worlds-and-runs.md § a page in a host's run): a workbench page
 * that holds a channel records that channel's streams in the thread's run the local host holds. It writes only its own
 * strands (`<stream>@<replica>`). run.json and members.jsonl are the home's: this recorder never writes them, never says
 * the run's reality (the home said it before the page joined) and never ends the run. Each join and leave of its units
 * goes to `home(event, record)`, which the home records in members.jsonl (the page's call to its host). A leave the
 * home did not record is an error of the stream; a stream with no end reads as interrupted, state unknown.
 * `run` is run.json as the home has it.
 */
export class MemberWriter extends RunWriter {
    constructor(sink, { of = null, run, replica, home, now = () => new Date().toISOString() }) {
        if (!run?.reality)
            throw Error(`run ${run?.id} says no reality yet: its home says it before a page records in it`);
        if (run.ended)
            throw Error(`run ${run.id} has ended`);
        super(sink, of, validateRunOf(run, of), now, replica);
        this.home = home;
        this.letGo = false;
    }
    /** Closed here: the page let go of the run, or the run ended. The run itself stays the home's. */
    get closed() { return this.letGo || !!this.run.ended; }
    async save() { }
    async realize(reality) {
        if (this.run.reality !== reality)
            throw Error(`run ${this.id} is ${this.run.reality}: its home said so, and a run never changes its reality`);
    }
    async simulates() { throw Error(`run ${this.id} is held by its home: only the home names its simulator`); }
    async amend() { throw Error(`run ${this.id} is held by its home: only the home changes run.json`); }
    member(event, who) {
        if (this.closed)
            throw Error(`run ${this.id} is closed here`);
        const record = { t: who.t ?? this.now(), event, ...pick(who, ['uid', 'device', 'channel', 'reason']) };
        this.members = [...this.members, record];
        for (const f of this.memberListeners)
            f(record);
        const step = this.memberChain.then(() => this.home(event, record));
        this.lastMember = step;
        this.memberChain = step.catch(e => { for (const s of this.streams.values())
            s.failed(e); });
        return record;
    }
    /** Open a channel's stream here: the unit's join must reach the home, or the open fails. */
    async open(unit, channel, opts) {
        const s = await super.open(unit, channel, opts);
        await this.lastMember;
        return s;
    }
    /** Close this recorder's streams (each unit leaves through the home). The run stays open: its home ends it. */
    async close({ reason = 'the page let go of the run' } = {}) {
        for (const s of this.streams.values())
            await s.close({ reason });
        await this.memberChain;
        this.letGo = true;
    }
    /**
     * The page is going away: each stream gets its end through the sink's keepalive write, and nothing else. The home
     * sees the page go and records each unit's leave, state unknown. A write that does not land leaves the stream with
     * no end, which reads as interrupted, state unknown.
     */
    closeNow() {
        if (this.closed)
            return;
        const t = this.now();
        for (const s of this.streams.values()) {
            if (s.closed)
                continue;
            try {
                s.sealTailNow();
                if (s.paths.records && (s.timer || s.written < s.lines.length))
                    s.flushNow();
            }
            catch { /* best effort: the page is unloading */ }
            clearTimeout(s.timer);
            s.timer = null;
            s.end(t);
            try {
                this.putNow(s.paths.meta, encode(s.meta));
            }
            catch { /* best effort: the page is unloading */ }
        }
        this.letGo = true;
    }
}
const TAIL_SEAL_MS = 150, FLUSH_MS = 400;
/** The longest a stream waits between two timed flushes (StreamWriter.flushDelay): a record reaches its file within it. */
export const FLUSH_MAX_MS = 5000;
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
export class StreamWriter {
    constructor(run, unit, channel, { format = null, encoding, sealedBy } = {}) {
        this.runWriter = run;
        // The most bytes of data.bin that may wait for the sink at once (paceData).
        this.dataQueueBytes = 8 * 1024 * 1024;
        this.unit = unit ? { uid: unit.uid, device: unit.device } : null;
        this.channel = channel;
        this.meta = openStream(run.run, unit, channel, run.now(), { format, encoding });
        this.paths = streamPaths(run.run.id, unit ? unit.uid : null, channel.id, run.replica, channel.medium, format);
        this.written = 0;
        this.made = false;
        this.flushing = Promise.resolve();
        this.chunks = [];
        this.records = [];
        this.lastT = -Infinity;
        this.closed = false;
        this.timer = null;
        this.listeners = new Set();
        this.errorListeners = new Set();
        this.error = null;
        this.lines = [];
        this.sealedBy = sealedBy === 'device' ? 'device' : run.seal ? 'host' : null;
        this.mediaSize = 0;
        this.sealing = Promise.resolve();
        if (this.sealedBy === 'host') {
            const k = run.seal;
            this.sealer = makeSealer({ alg: k.alg, key: k.key, spki: k.spki, chain: k.chain, sign: k.sign, clock: k.clock ?? 'host', ...(k.status ? { status: k.status } : {}) });
            this.sealEvery = k.everyMs ?? 1000;
            this.sealTimer = null;
        }
    }
    /** The file's text: every line as it was written, up to a seal still being signed (its place is kept). */
    text() {
        const end = this.unsignedAt(), done = end < 0 ? this.lines : this.lines.slice(0, end);
        return done.length ? done.join('\n') + '\n' : '';
    }
    /**
     * Where the first seal still being signed stands in `lines`, or -1. Every line before `written` is text already in
     * the file, so the search starts there and costs the lines not yet flushed, not the stream.
     */
    unsignedAt() {
        for (let i = this.written; i < this.lines.length; i++)
            if (typeof this.lines[i] !== 'string')
                return i;
        return -1;
    }
    get sink() { return this.runWriter.sink; }
    get key() { return streamId(this.unit ? this.unit.uid : null, this.channel.id); }
    async save() { await this.runWriter.put(this.paths.meta, encode(this.meta)); }
    /** Watch appended records (a live view of the stream). Returns an unsubscribe function. */
    subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    /** Append one record ({src, kind, ...}); this fills in t and seq. Throws, and writes nothing, if it does not belong. */
    append(partial) {
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        if (this.sealedBy === 'device')
            throw Error(`the device seals ${this.paths.dir}: only its own lines go there (appendLines)`);
        const t = partial.t ?? this.runWriter.now();
        const record = { t, seq: Math.max(this.records.at(-1)?.seq ?? 0, this.reserved ?? 0) + 1, hlc: this.runWriter.tick(t), salt: (this.runWriter.salt ?? recordSalt)(), ...partial };
        checkAppend(this.records, record, { run: this.runWriter.run, channel: this.channel });
        this.records.push(record);
        const line = JSON.stringify(record);
        this.lines.push(line);
        if (this.sealer) {
            this.unsealed = (this.unsealed ?? 0) + 1;
            this.sealing = this.sealing.then(() => this.sealer.line(line, record.seq));
            this.sealSoon();
        }
        for (const f of this.listeners)
            f(record);
        this.flushSoon();
        return record;
    }
    flushSoon() {
        if (this.sink && !this.timer)
            this.timer = setTimeout(() => { this.timer = null; this.flush().catch(e => this.failed(e)); }, this.flushDelay);
    }
    /**
     * Wait before the next timed flush. A sink that costs the whole file per append (a browser folder: the file is
     * copied to be grown) would otherwise spend all its time on that copy, so the wait is three times the last
     * append's time, up to FLUSH_MAX_MS: the copy takes at most a quarter of the time, however long the file is. A
     * sink that appends only the new bytes answers in a moment, and the wait stays FLUSH_MS.
     */
    get flushDelay() { return Math.min(FLUSH_MAX_MS, Math.max(FLUSH_MS, 3 * (this.lastAppendMs ?? 0))); }
    /**
     * A timed flush the sink refused. Nobody awaits it, so the stream keeps the error and tells its watchers (the
     * devices view logs it); it is never an unhandled rejection of the process. The recorder does not retry it.
     */
    failed(e) {
        this.error = e;
        for (const f of this.errorListeners)
            f(e);
    }
    /** Watch the writes nobody awaits that failed. Told the last one at once, if any. Returns an unsubscribe function. */
    onError(fn) {
        this.errorListeners.add(fn);
        if (this.error)
            fn(this.error);
        return () => this.errorListeners.delete(fn);
    }
    /**
     * Lines a device wrote and sealed itself, kept byte for byte (a stream opened with sealedBy: 'device'). Each must be a
     * record of this stream by the usual rules; a line that is not is refused, and nothing after it is kept.
     */
    appendLines(lines) {
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        if (this.sealedBy !== 'device')
            throw Error(`${this.paths.dir} is not sealed by its device`);
        const out = [];
        for (const line of lines) {
            if (typeof line !== 'string' || line.includes('\n'))
                throw Error('a device line is one line of JSON');
            const record = JSON.parse(line);
            checkAppend(this.records, record, { run: this.runWriter.run, channel: this.channel, device: true });
            this.records.push(record);
            this.lines.push(line);
            out.push(record);
            for (const f of this.listeners)
                f(record);
        }
        this.flushSoon();
        return out;
    }
    /**
     * Where a stream its device seals stands, for the next group the device sends (seals.js checkSealGroup `after`): its
     * last seq, its last seal's hash and counter, the keys its seals announced and its media file's length.
     */
    async stands() {
        return { ...(await chainStands(this.lines)), media: this.paths.media ? { file: this.paths.media.split('/').pop(), bytes: this.mediaSize } : null };
    }
    /**
     * The device's link was lost. A stream its device seals takes no line from the recorder, so its unit leaves the run
     * (members.jsonl) with the reason, and the span stays open until the link is back or the stream closes.
     */
    linkLost(reason = 'link lost; state unknown') {
        if (this.closed || this.lost)
            return;
        this.lost = true;
        if (this.unit && !this.runWriter.closed)
            this.runWriter.leave({ uid: this.unit.uid, device: this.unit.device, channel: this.channel.id, reason });
    }
    /** The link is back: the span the link lost ends at its last record, interrupted, and a new span opens. */
    async linkBack() {
        if (this.closed || !this.lost)
            return;
        this.lost = false;
        this.meta = rejoinStream(this.meta, this.runWriter.now(), { knownUntil: this.records.at(-1)?.t });
        await this.save();
        if (this.unit && !this.runWriter.closed)
            this.runWriter.join({ uid: this.unit.uid, device: this.unit.device, channel: this.channel.id, reason: 'link back' });
    }
    /** Seal within `everyMs` of the first unsealed line or byte. */
    sealSoon() {
        if (!this.sealTimer && !this.closed)
            this.sealTimer = setTimeout(() => { this.sealTimer = null; this.sealNow().catch(e => this.failed(e)); }, this.sealEvery);
        this.signAhead();
    }
    /**
     * Once the stream is quiet for TAIL_SEAL_MS, sign (without taking it) the seal over what is not yet sealed. Signing is
     * asynchronous and a closing page cannot wait for it, so closeNow takes this seal in one synchronous step
     * (`sealTailNow`), but only when nothing was added since it was signed.
     */
    signAhead() {
        clearTimeout(this.aheadTimer);
        this.ahead = null;
        if (this.closed)
            return;
        this.aheadTimer = setTimeout(() => {
            this.sealing = this.sealing.then(async () => {
                if (this.closed || this.unsignedAt() >= 0 || !this.sealer.pendingCount())
                    return;
                const seq = Math.max(this.records.at(-1)?.seq ?? 0, this.reserved ?? 0) + 1, t = this.runWriter.now(), clock = this.runWriter.tick(t);
                const made = await this.sealer.prepare({ t, seq, hlc: clock, src: this.runWriter.run.reality === 'simulation' ? 'sim' : 'device' });
                if (made.covers === this.sealer.pendingCount())
                    this.ahead = { ...made, seq };
            }).catch(() => { });
        }, TAIL_SEAL_MS);
    }
    /**
     * For closeNow: append the seal signed ahead, synchronously, if it covers exactly what is unsealed. → whether the
     * stream's lines now end in a seal. Otherwise the tail stays unsealed, and verifySeals says so.
     */
    sealTailNow() {
        const a = this.ahead;
        clearTimeout(this.aheadTimer);
        this.ahead = null;
        if (!this.sealer || !a || this.unsignedAt() >= 0 || a.covers !== this.sealer.pendingCount() || a.seq !== Math.max(this.records.at(-1)?.seq ?? 0, this.reserved ?? 0) + 1)
            return !this.sealer?.pendingCount();
        try {
            a.commit();
        }
        catch {
            return false;
        }
        const record = validateRecord(JSON.parse(a.line));
        this.records.push(record);
        this.lines.push(a.line);
        this.unsealed = 0;
        clearTimeout(this.sealTimer);
        this.sealTimer = null;
        this.runWriter.seal.onSeal?.(a.line, this);
        return true;
    }
    /** Append a seal over everything since the last one (nothing when there is nothing new). */
    async sealNow() {
        if (!this.sealer)
            return null;
        clearTimeout(this.sealTimer);
        this.sealTimer = null;
        if (!this.unsealed)
            return this.sealing.then(() => null);
        // The seal takes its seq, its time and its place in the file now, after the lines it covers. A line appended
        // while it is signed comes after it in seq, in time and in the file, and goes into the next seal.
        this.unsealed = 0;
        const seq = Math.max(this.records.at(-1)?.seq ?? 0, this.reserved ?? 0) + 1, t = this.runWriter.now(), clock = this.runWriter.tick(t), slot = {};
        this.reserved = seq;
        this.lines.push(slot);
        const done = this.sealing.then(async () => {
            const block = await this.runWriter.seal.block?.().catch(() => null);
            const log = await this.runWriter.seal.log?.().catch(() => null);
            const line = await this.sealer.seal({ t, seq, hlc: clock, ...(block ? { block } : {}), ...(log ? { log } : {}), src: this.runWriter.run.reality === 'simulation' ? 'sim' : 'device' });
            const record = validateRecord(JSON.parse(line));
            // The lines that passed this seal's slot while it was signed are the last few: search from the end.
            let at = this.records.length;
            while (at > 0 && this.records[at - 1].seq > seq)
                at--;
            this.records.splice(at, 0, record);
            this.lines[this.lines.lastIndexOf(slot)] = line;
            for (const f of this.listeners)
                f(record);
            this.runWriter.seal.onSeal?.(line, this);
            this.flushSoon();
            return line;
        });
        // A seal that could not be signed leaves its seq unused (a gap the file shows), never a line out of place.
        done.catch(() => { const i = this.lines.lastIndexOf(slot); if (i >= 0)
            this.lines.splice(i, 1); });
        this.sealing = done.catch(() => { });
        return done;
    }
    /** The lines not yet in the file, up to a seal still being signed: no line is written after an unsigned seal slot. */
    tail() {
        const end = this.unsignedAt(), upTo = end < 0 ? this.lines.length : end;
        return { upTo, text: upTo > this.written ? this.lines.slice(this.written, upTo).join('\n') + '\n' : '' };
    }
    /**
     * Append to records.jsonl the lines written since the last flush: the file changes only by bytes at its end
     * (docs/sync.md § rule 2). A sink that cannot append (an object store) takes the whole text, which is the same
     * bytes with more after them. (A bytes stream writes the file only once it has records.) Flushes are chained.
     * A flush that resolves has every line appended before it in the file: with a seal being signed, it waits for the
     * seal, since no line is written after an unsigned seal slot (a caller that awaited it reads its line back).
     */
    flush() {
        clearTimeout(this.timer);
        this.timer = null;
        if (!(this.sink && this.paths.records && (this.channel.medium === 'records' || this.records.length)))
            return Promise.resolve();
        const run = this.flushing.catch(() => { }).then(() => this.unsignedAt() >= 0 ? this.sealing : null).then(async () => {
            const { upTo, text } = this.tail();
            if (!text && this.made)
                return;
            if (this.sink.append) {
                const began = performance.now();
                try {
                    await this.runWriter.appendTo(this.paths.records, encode(text));
                }
                catch (e) {
                    if (!changedElsewhere(e) || !await this.erasedMeanwhile())
                        throw e;
                    await this.runWriter.appendTo(this.paths.records, encode(text));
                }
                this.lastAppendMs = performance.now() - began;
            }
            else
                await this.runWriter.put(this.paths.records, encode(this.text()));
            this.written = upTo;
            this.made = true;
        });
        this.flushing = run;
        return run;
    }
    /**
     * An append was refused because the file is another size. That is right when an erasure replaced one of this
     * strand's lines by its marker (docs/integrity.md § erasing one record). The recorder reads the file: when it is
     * line for line what this recorder wrote, with markers in place of some lines, the recorder takes its size and
     * goes on. Anything else is another writer, and the refusal stands.
     */
    async erasedMeanwhile() {
        if (!this.sink.read)
            return false;
        const file = await this.sink.read(this.paths.records).then(f => f?.bytes ?? f, () => null);
        if (!file)
            return false;
        const bytes = file instanceof Uint8Array ? file : new Uint8Array(file), own = this.lines.slice(0, this.written);
        if (!await sameStrand(own.length ? own.join('\n') + '\n' : '', new TextDecoder().decode(bytes)))
            return false;
        this.runWriter.sizes.set(this.paths.records, bytes.length);
        return true;
    }
    /** The same while the page unloads: handed to the sink's keepalive append (or its keepalive write); never awaited. */
    flushNow() {
        const { upTo, text } = this.tail();
        if (!text)
            return;
        if (this.sink?.appendNow)
            this.runWriter.appendNow(this.paths.records, encode(text));
        else if (!this.sink?.append)
            this.runWriter.putNow(this.paths.records, encode(this.text()));
        this.written = upTo;
    }
    /** Grow one file (media or data.bin): append in place when the sink can, else rewrite it whole, never partial. */
    async grow(path, bytes) {
        const chunk = new Uint8Array(bytes);
        if (path === this.paths.media) {
            const at = this.mediaSize;
            this.mediaSize += chunk.length;
            if (this.sealer) {
                this.unsealed = (this.unsealed ?? 0) + 1;
                this.sealing = this.sealing.then(() => this.sealer.media(path.split('/').pop(), at, chunk));
                this.sealSoon();
            }
        }
        if (this.sink?.append)
            return this.runWriter.appendTo(path, chunk);
        this.chunks.push(chunk);
        if (this.sink) {
            const all = new Uint8Array(this.chunks.reduce((n, c) => n + c.length, 0));
            let at = 0;
            for (const c of this.chunks) {
                all.set(c, at);
                at += c.length;
            }
            await this.runWriter.put(path, all);
        }
    }
    /**
     * Append recorded bytes to the stream's one media file. A sink that can append (the local host, folders, browser
     * storage) grows the file in place. For a sink that cannot, the recorder rewrites the whole file, so it is never a
     * partial copy.
     */
    async appendMedia(bytes) {
        if (!this.paths.media)
            throw Error(`channel ${this.channel.id} is ${this.channel.medium}; it has no media file`);
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        const grown = this.grow(this.paths.media, bytes);
        // Appends to one file are chained, so the last one settles after every one before it: close waits for it.
        this.mediaGrowing = grown.catch(() => { });
        return grown;
    }
    /**
     * One frame of a Motion-JPEG stream (opened with format mjpeg): the JPEG stamped with its capture time `t` (ISO;
     * domain/world/mjpeg.js stampFrame) and appended to video.mjpeg. The stream starts at its first frame, so a moment's
     * mediaTime is its second in the picture. Times never go backwards.
     */
    async appendFrame(jpeg, t) {
        if (this.meta.file !== 'video.mjpeg')
            throw Error(`${this.paths.dir} is not a Motion-JPEG stream`);
        const ms = Date.parse(t);
        if (ms < (this.lastFrame ?? -Infinity))
            throw Error(`a frame at ${t} comes before the last one`);
        const first = this.lastFrame === undefined;
        this.lastFrame = ms;
        const grown = this.appendMedia(stampFrame(jpeg, t));
        if (first)
            await this.moveStart(t);
        return grown;
    }
    /**
     * The whole media file a recorder wrote by itself (a native screen recorder's mp4, a browser's webm), whose first
     * frame was at `started` (ISO): the stream's start. It replaces the file, never appends to it.
     */
    async putMedia(bytes, { started }) {
        if (!this.paths.media)
            throw Error(`channel ${this.channel.id} is ${this.channel.medium}; it has no media file`);
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        await this.runWriter.put(this.paths.media, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        this.mediaSize = bytes.byteLength;
        await this.moveStart(started);
    }
    /**
     * Move the media's start to `t`: its first frame, or a trim. A stamped frame keeps its own time, so a Motion-JPEG file
     * keeps every frame and plays from the frame showing at `t`; a file without stamps is cut by its recorder first
     * (putMedia). Records keep the times they happened at.
     */
    async moveStart(t) {
        if (Number.isNaN(Date.parse(t)))
            throw Error(`a stream starts at an ISO time, not ${t}`);
        this.meta = { ...this.meta, started: t, ...(this.meta.spans ? { spans: [{ ...this.meta.spans[0], started: t }, ...this.meta.spans.slice(1)] } : {}) };
        await this.save();
    }
    /**
     * Grow data.bin. The sink chains the appends of one file, so the last one settles after every one before it; close
     * waits for it. `dataQueued` is the bytes handed to the sink and not yet settled; `peakQueued` is its highest value.
     * An append the sink refuses is counted in `meta.framesNotKept` (`frames` says how many frames the bytes held), so
     * the run never claims a frame it did not keep.
     */
    growData(bytes, frames = 0) {
        const n = bytes.byteLength;
        this.dataQueued = (this.dataQueued ?? 0) + n;
        this.peakQueued = Math.max(this.peakQueued ?? 0, this.dataQueued);
        const grown = this.grow(this.paths.data, bytes);
        this.dataGrowing = grown.then(() => { }, () => {
            const had = this.meta.framesNotKept ?? { frames: 0, bytes: 0 };
            this.meta = { ...this.meta, framesNotKept: { frames: had.frames + frames, bytes: had.bytes + n } };
        }).then(() => {
            this.dataQueued -= n;
            this.dataRoom?.();
        });
        return grown;
    }
    /**
     * Backpressure for a writer faster than its disk: `write()` (a growData call) runs when the queue has room for `n`
     * more bytes under `dataQueueBytes` (a write bigger than the cap runs when the queue is empty). Writers are served
     * in the order they came, so the file keeps their order. The caller waits, so a simulation that appends its frames
     * steps no faster than the disk takes them: its results are the same, its pace is slower, and no frame is dropped.
     */
    paceData(n, write) {
        let grown;
        const turn = (this.dataTurn ??= Promise.resolve()).then(async () => {
            while (this.dataQueued > 0 && this.dataQueued + n > this.dataQueueBytes)
                await new Promise(r => { this.dataRoom = r; });
            if (this.closed)
                throw Error(`stream ${this.paths.dir} is closed`);
            grown = write();
        });
        this.dataTurn = turn.catch(() => { });
        return turn.then(() => grown);
    }
    /**
     * Append frames to a bytes stream declared { type: 'frames' }: rows in field order (or objects by field), t in
     * seconds since the stream started, never going backwards. Validates before it writes a byte. `paced`: the returned
     * promise waits until the queue of unwritten bytes (`dataQueueBytes`, 8 MiB) has room, then settles when the bytes
     * are on disk; a caller that awaits it cannot get ahead of the disk.
     */
    async appendFrames(rows, { paced = false } = {}) {
        if (this.channel.medium !== 'bytes' || this.meta.encoding?.type !== 'frames')
            throw Error(`channel ${this.channel.id} is not a frames stream`);
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        const bytes = encodeFrames(this.meta.encoding, rows, { after: this.lastT });
        const last = rows.at(-1);
        if (last !== undefined)
            this.lastT = Array.isArray(last) ? last[0] : last.t;
        return paced ? this.paceData(bytes.byteLength, () => this.growData(bytes, rows.length)) : this.growData(bytes, rows.length);
    }
    /**
     * Append splat frames to a bytes stream declared { type: 'splats' }: each `{ t, splats }` (seconds since the stream
     * started, never going backwards; `splats` the frame's records in the .splat layout). Validates before it writes.
     */
    async appendSplats(frames) {
        if (this.channel.medium !== 'bytes' || this.meta.encoding?.type !== 'splats')
            throw Error(`channel ${this.channel.id} is not a splats stream`);
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        const bytes = encodeFrames(this.meta.encoding, frames, { after: this.lastT });
        if (frames.length)
            this.lastT = frames.at(-1).t;
        return this.growData(bytes);
    }
    /** Append an opaque capture to a bytes stream declared { type: 'raw' } (its timing lives in a records stream). */
    async appendBytes(bytes) {
        if (this.channel.medium !== 'bytes' || this.meta.encoding?.type !== 'raw')
            throw Error(`channel ${this.channel.id} is not a raw bytes stream`);
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        return this.growData(bytes);
    }
    /**
     * What a raw bytes channel said (a terminal's output): the bytes go to data.bin in order, and a record
     * `{ kind: 'reply', at, n }` says when bytes [at, at + n) arrived (docs/worlds-and-runs.md). Appends are chained, so a
     * sink that appends over the network never reorders them. The record is appended at once (its t is the arrival).
     */
    appendOutput(bytes, { src = this.runWriter.run.reality === 'simulation' ? 'sim' : 'device' } = {}) {
        if (this.channel.medium !== 'bytes' || this.meta.encoding?.type !== 'raw')
            throw Error(`channel ${this.channel.id} is not a raw bytes stream`);
        if (this.closed)
            throw Error(`stream ${this.paths.dir} is closed`);
        const chunk = new Uint8Array(bytes);
        if (!chunk.length)
            return this.growing ?? Promise.resolve();
        this.size ??= this.records.reduce((end, r) => r.kind === 'reply' && Number.isInteger(r.at) ? Math.max(end, r.at + r.n) : end, 0);
        const at = this.size;
        this.size += chunk.length;
        this.append({ src, kind: 'reply', at, n: chunk.length });
        this.growing = (this.growing ?? Promise.resolve()).then(() => this.grow(this.paths.data, chunk));
        return this.growing;
    }
    /** Something fed into an in/duplex channel (the program that was streamed), kept beside its stream. */
    async input(name, bytes) {
        if (this.channel.dir === 'out')
            throw Error(`channel ${this.channel.id} is out-only`);
        await this.runWriter.put(`${this.paths.input}/${name.replace(/[^\w.-]+/g, '_')}`, bytes);
    }
    /**
     * Keep a file as the run's evidence (`runs/<run>/evidence/<name>`, e.g. a screenshot this channel took) and record
     * it on this stream as `{ kind: 'evidence', file: 'evidence/<name>', … }`. The record is written after the file.
     * Not recorded (a read-only project): this writes nothing, and the record says so.
     */
    async evidence(name, bytes, record) {
        const safe = String(name).replace(/[^\w.-]+/g, '_');
        if (this.sink) // a new file: it must not exist yet (If-None-Match), as every recorder write names its version
            await this.runWriter.put(`runs/${this.runWriter.id}/evidence/${safe}`, bytes);
        return this.append({ ...record, file: `evidence/${safe}`, ...(this.sink ? {} : { kept: false }) });
    }
    /** Continue after the unit left and came back: a new span, the same folder and seq. The caller saves. */
    rejoin() {
        this.meta = rejoinStream(this.meta, this.runWriter.now(), { knownUntil: this.records.at(-1)?.t });
        this.closed = false;
        this.closing = null;
    }
    /**
     * The one rule of a stream's end, at `t`. Closed while its link was lost, it ends where it was last known,
     * interrupted, and its unit left when the link went. → whether the end is clean, so the unit leaves now.
     */
    end(t) {
        this.closed = true;
        this.meta = this.lost ? interruptStream(this.meta, this.records.at(-1)?.t) : closeStream(this.meta, t);
        return !this.lost;
    }
    /** Close: write the stream's `ended` (and its span's); its unit leaves by this channel with `reason`. */
    close({ reason } = {}) {
        // `closed` is set only after the awaits below: a second close that comes while the first waits joins it, so the unit leaves once.
        return this.closing ??= this.closeOnce({ reason });
    }
    async closeOnce({ reason }) {
        if (this.closed)
            return;
        await this.growing?.catch(() => { });
        await this.mediaGrowing;
        await this.dataTurn;
        await this.dataGrowing;
        if (this.sealer)
            await this.sealNow();
        await this.flush();
        const clean = this.end(this.runWriter.now());
        await this.save();
        if (this.unit && !this.runWriter.closed && clean) {
            this.runWriter.leave({ uid: this.unit.uid, device: this.unit.device, channel: this.channel.id, ...(reason ? { reason } : {}) });
            // Every action is recorded, leaving too: close resolves once the leave is in members.jsonl.
            await this.runWriter.memberChain;
        }
    }
}
/**
 * Record a MediaStream (camera, screen, microphone) into its stream's one media file: a single MediaRecorder whose
 * chunks are appended in order, so the file plays from the start at any moment. Returns stop(). Browsers only.
 */
export async function recordMedia(media, run, unit, channel, { sliceMs = 1000 } = {}) {
    const kinds = channel.medium === 'audio' ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'] : ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'];
    const mime = kinds.find(t => globalThis.MediaRecorder?.isTypeSupported?.(t));
    if (!mime)
        throw Error(`this browser cannot record ${channel.medium}`);
    const writer = await run.open(unit, channel, { format: mime.includes('mp4') ? 'mp4' : 'webm' });
    const rec = new MediaRecorder(media, { mimeType: mime });
    let chain = Promise.resolve();
    rec.ondataavailable = e => { if (e.data.size)
        chain = chain.then(async () => writer.appendMedia(await e.data.arrayBuffer())).catch(err => console.warn('recording', err)); };
    rec.start(sliceMs);
    return { writer, stop: async () => { if (rec.state !== 'inactive')
            await new Promise(res => { rec.onstop = res; rec.stop(); }); await chain; } };
}
