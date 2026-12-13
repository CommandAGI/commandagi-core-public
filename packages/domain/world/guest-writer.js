/**
 * A guest writer's turn (docs/worlds-and-runs.md § a prompt makes a file): a model with the tools of the writer a
 * public page names (guest-writers.js) writes one file in a folder, and the page checks it by its format's reader before
 * the turn ends: a design as the 3D editor and the simulation read it, a document as Markdown, a page as HTML, a program
 * with the G-code reader.
 *
 * Pure: the model, the definitions, the folder and the code runner are given (`step`, `io`). The page gives them on the
 * hosted site (workbench/guest-writer.js: the platform's guest door, `cloud://home/user-commandagi/global`, the guest's browser drive and the
 * page's code worker); a test gives a recorded model and a folder.
 *
 * Every step is recorded in the run's `agent-<kind>-writer` stream (format agent-turns, agent-clis.js), in order: the
 * prompt with who sent it, before anything is decided; each model call before it is sent, then what it answered; each
 * tool call before it runs, then its result; then the outcome. Nothing is retried: a failed call ends the turn
 * `failed`, with its words.
 */
import { GUEST_WRITER_LIMITS, WRITER_FOLDER, guestWriter } from './guest-writers.js';
import { agentStream, programPrompt, turnEvent, turnOutcome } from './agent-clis.js';
import { sha256Parts } from './sha256.js';
import { resolveRef } from './addresses.js';
import { readDesign, sceneOfDesign } from './designs.js';
import { resolveSim } from './sim.js';
import { robotModel } from './sim-robots.js';
import { parseMarkdown, outline } from './markdown.js';
import { analyzeGcode } from './gcode.js';

/** The shipped definitions' folder: a robot names its definition there by address. */
export const DEVICES = 'cloud://home/user-commandagi/global/devices';
/** The run's stream of a writer's turns. */
export const writerStream = kind => agentStream(writerOf(kind).harness);

const sha = text => sha256Parts().update(new TextEncoder().encode(text)).hex();
// At most n characters with its mark: the door refuses a tool result of more than its limit (GUEST_WRITER_LIMITS.result).
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const json = v => JSON.stringify(v);
function writerOf(kind) {
    const w = guestWriter(kind);
    if (!w)
        throw Error(`no guest writer ${kind}`);
    return w;
}
/** A 3D feature that makes a body (a sketch, a plane or a parameter makes none). */
const makesBody = node => node?.inputs?.operation === 'new';

/**
 * What a design file declares, checked as the 3D editor and the simulation will read it (pure but for
 * `readDefinition`): the design, its scene, each robot's definition and the machine the engine makes of it. `doc` is
 * what the file declares (its graph or its 3D document; null: it declares nothing), `address` the file's.
 * `readDefinition(address)` → the definition's document, or null. `scene: true` (the world writer's) requires a scene.
 * → { ok: true, design: { name, bodies, robots: [{ id, device, joints }], sceneBodies, policies } } or { ok: false, problems: [text] }.
 */
export async function checkDesignDoc(doc, address, { readDefinition, scene: needsScene = false }) {
    if (!doc)
        return { ok: false, problems: ['the file declares no design: it default-exports a function that returns <part>'] };
    let design, scene = {};
    try {
        design = readDesign(doc, address);
        if (design.scene || needsScene) {
            scene = sceneOfDesign(design);
            resolveSim(scene);
        }
    }
    catch (e) {
        return { ok: false, problems: [e.message] };
    }
    const bodies = Object.values(doc.nodes ?? {}).filter(makesBody).map(n => n.label ?? n.id);
    if (!design.scene && !bodies.length)
        return { ok: false, problems: ['the design makes no body: a feature with operation="new" (an extrude of a closed sketch, a cylinder) makes one'] };
    const problems = [], robots = [];
    for (const r of scene.robots ?? []) {
        let at;
        try {
            at = resolveRef(address, r.device);
        }
        catch (e) {
            problems.push(`robot ${r.id}: ${e.message}`);
            continue;
        }
        const def = await readDefinition(at).catch(e => { problems.push(`robot ${r.id}: ${at}: ${e.message}`); return undefined; });
        if (def === undefined)
            continue;
        if (!def) {
            problems.push(`robot ${r.id}: no device definition at ${at}`);
            continue;
        }
        try {
            const model = robotModel(def, at);
            robots.push({ id: r.id, device: r.device, joints: model.joints.map(j => j.name) });
        }
        catch (e) {
            problems.push(`robot ${r.id}: the simulation cannot step ${at}: ${e.message}`);
        }
    }
    if (problems.length)
        return { ok: false, problems };
    return { ok: true, design: { name: design.name, bodies, robots, sceneBodies: (scene.bodies ?? []).map(b => b.id), policies: (scene.policies ?? []).map(p => p.id) } };
}

/** The text writers' checks, by kind: each reads the file by its format's grammar. → { ok, output }. */
const TEXT_CHECKS = {
    document(text) {
        const heads = outline(parseMarkdown(text));
        if (heads[0]?.level !== 1)
            return { ok: false, problems: ['the document starts with one "# " heading that names it'] };
        return { ok: true, holds: { outline: heads.map(h => `${'#'.repeat(h.level)} ${h.text}`) } };
    },
    site(text) {
        const t = text.trim().toLowerCase();
        if (!t.startsWith('<!doctype html'))
            return { ok: false, problems: ['the page starts with <!doctype html>'] };
        if (!t.endsWith('</html>'))
            return { ok: false, problems: ['the page ends with </html>'] };
        return { ok: true, holds: { characters: text.length } };
    },
    gcode(text) {
        let a;
        try {
            a = analyzeGcode(text);
        }
        catch (e) {
            return { ok: false, problems: [e.message] };
        }
        const working = a.moves.filter(m => m.type !== 'rapid');
        if (!working.length)
            return { ok: false, problems: ['the program makes no feed move: give a G1 (or G2/G3) with a feed'] };
        return { ok: true, holds: { flavor: a.flavor, bounds_mm: a.bounds, moves: a.moves.length, secondsAtLeast: a.estimate.seconds, warnings: a.warnings.slice(0, 20) } };
    },
};

/**
 * The tools of the writer of `kind`, over `io` (each async):
 *   devices()               → [{ name, address }] of the shipped definitions (the 3D writers)
 *   definition(address)     → the definition's document, or null (the 3D writers)
 *   write(path, text)       → writes a file of the turn's folder (replacing it)
 *   declared(path)          → what the code file at `path` of that folder declares (null: nothing), run as the page runs it
 *   address(path)           → that file's address (a robot's ref is read against it)
 * → { names, run(call) → { ok, output, file? } }; `file` is the path of a file that checked.
 */
export function writerTools(kind, io) {
    const writer = writerOf(kind), names = writer.tools.map(t => t.name), write = names.at(-1);
    const describe = def => {
        const channels = (def?.channels ?? []).map(c => ({ id: c.id, kind: c.kind ?? undefined, dir: c.dir ?? undefined }));
        let robot = null;
        try {
            const m = robotModel(def, 'definition');
            robot = { joints: m.joints.map(j => ({ name: j.name, ...(Number.isFinite(j.lo) && Number.isFinite(j.hi) ? { range_rad: [j.lo, j.hi] } : {}) })) };
        }
        catch (e) {
            robot = { no: e.message };
        }
        return { name: def?.name, description: def?.description, channels, simulatesAsRobot: !robot.no, ...(robot.no ? { why: robot.no } : { joints: robot.joints }) };
    };
    const tools = {
        // The names, a page at a time: 348 definitions with their addresses were 33 000 characters on 2026-11-18, past
        // the door's limit of one tool result, so the turn failed at its first call. Each address is the pattern's.
        async list_devices({ after } = {}) {
            if (after !== undefined && typeof after !== 'string')
                return { ok: false, output: { error: 'after: a name list_devices gave, to list the names after it' } };
            const names = (await io.devices()).map(d => d.name).sort().filter(n => after === undefined || n > after);
            const page = { address: `${DEVICES}/<name>/definition.tsx`, names: [] };
            const budget = GUEST_WRITER_LIMITS.result - 200;
            let size = json(page).length;
            for (const n of names) {
                if (size + n.length + 3 > budget)
                    return { ok: true, output: { ...page, next: page.names.at(-1) } };
                page.names.push(n);
                size += n.length + 3;
            }
            return { ok: true, output: page };
        },
        async read_device({ name }) {
            if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(name))
                return { ok: false, output: { error: 'name: a definition\'s name, as list_devices gives it' } };
            const address = `${DEVICES}/${name}/definition.tsx`, def = await io.definition(address);
            return def ? { ok: true, output: { address, ...describe(def) } } : { ok: false, output: { error: `no definition named ${name}` } };
        },
        async [write](args) {
            const { folder } = args, text = args[writer.field];
            if (typeof folder !== 'string' || !WRITER_FOLDER.test(folder))
                return { ok: false, output: { error: 'folder: lower-case letters, digits and dashes, at most 48' } };
            const path = writer.path(folder);
            if (typeof text !== 'string' || !text.trim() || text.length > GUEST_WRITER_LIMITS.file)
                return { ok: false, output: { error: `${writer.field}: the whole ${path.split('/').pop()} (at most ${GUEST_WRITER_LIMITS.file} characters)` } };
            await io.write(path, text);
            if (TEXT_CHECKS[kind]) {
                const checked = TEXT_CHECKS[kind](text);
                return checked.ok ? { ok: true, output: { path, holds: checked.holds }, file: path } : { ok: false, output: { path, problems: checked.problems } };
            }
            let doc;
            try {
                doc = await io.declared(path);
            }
            catch (e) {
                return { ok: false, output: { path, problems: [e.message] } };
            }
            const checked = await checkDesignDoc(doc, io.address(path), { readDefinition: io.definition, scene: kind === 'world' });
            return checked.ok ? { ok: true, output: { path, declares: checked.design }, file: path } : { ok: false, output: { path, problems: checked.problems } };
        },
    };
    return {
        names,
        async run(call) {
            if (!names.includes(call.name))
                return { ok: false, output: { error: `no tool ${call.name}` } };
            if (!call.args || typeof call.args !== 'object' || Array.isArray(call.args))
                return { ok: false, output: { error: 'the arguments are not a JSON object' } };
            try {
                return await tools[call.name](call.args);
            }
            catch (e) {
                return { ok: false, output: { error: e.message } };
            }
        },
    };
}

/**
 * One turn of the writer of `kind`. `words`: the person's words. `by`: who sent them (`person:<id>`). `step(messages)` →
 * { text, toolCalls: [{ id, name, args }], model?, usage? } (one model call: the platform's guest door, or a recorded
 * answer). `tools`: writerTools(kind, io). `record(r)`: appends a record to the run's writer stream. `turn`: its id.
 * → { state: done | failed, text, file: <path of the file written> | null, error? }. The turn's file is the last one
 * that checked: a later write that did not check leaves it.
 */
export async function writerTurn({ kind, words, by, step, tools, record, turn, model = 'the platform\'s guest model', limits = GUEST_WRITER_LIMITS }) {
    const writer = writerOf(kind);
    record(programPrompt({ turn, by, agent: writer.agent, harness: writer.harness, textSha256: sha(words), model }));
    const messages = [{ role: 'user', content: words }];
    let file = null, text = '';
    for (let round = 1; round <= limits.rounds; round++) {
        const id = `${turn}-m${round}`;
        record(turnEvent(turn, { type: 'model', id, model, task: kind, inputSha256: sha(json(messages)) }));
        const started = Date.now();
        let out;
        try {
            out = await step(messages);
        }
        catch (e) {
            record(turnEvent(turn, { type: 'model-result', id, ok: false, ms: Date.now() - started, output: e.message }));
            record(turnOutcome({ turn, state: 'failed', error: e.message }));
            return { state: 'failed', text: '', file, error: e.message };
        }
        const calls = Array.isArray(out?.toolCalls) ? out.toolCalls : [];
        text = typeof out?.text === 'string' ? out.text : '';
        record(turnEvent(turn, { type: 'model-result', id, ok: true, served: out?.model ?? undefined, ms: Date.now() - started, usage: out?.usage ?? undefined, output: clip(json({ text, toolCalls: calls.map(c => c.name) }), 4000) }));
        if (!calls.length) {
            record(turnOutcome({ turn, state: 'done' }));
            return { state: 'done', text, file };
        }
        messages.push({ role: 'assistant', content: text, toolCalls: calls.map(c => ({ id: String(c.id), name: String(c.name), args: c.args ?? null })) });
        const results = [];
        for (const c of calls) {
            record(turnEvent(turn, { type: 'tool', id: String(c.id), name: String(c.name), input: c.args ?? null }));
            const r = await tools.run(c);
            if (r.file)
                file = r.file;
            const content = clip(json(r.output), limits.result);
            record(turnEvent(turn, { type: 'tool-result', id: String(c.id), ok: r.ok, output: content }));
            results.push({ id: String(c.id), content });
        }
        messages.push({ role: 'user', content: '', toolResults: results });
    }
    const error = `the turn stopped after ${limits.rounds} model calls`;
    record(turnOutcome({ turn, state: file ? 'done' : 'failed', ...(file ? {} : { error }) }));
    return file ? { state: 'done', text, file } : { state: 'failed', text, file, error };
}
