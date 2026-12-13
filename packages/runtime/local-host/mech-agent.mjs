/**
 * THE MECHANICAL ENGINEER'S LOOP (docs/mech-engineer.md; docs/next/serverless.md § B, item 3): the model and its turns,
 * on an edge (./engineering-edge.mjs). Each model call is one step of the edge. Each tool call is a file of the folder
 * (read_file, write_file: the edge's folder, no container) or one host function (./mech-engineer.mjs `MECH_HOST`: the
 * kernel's checks, the slicer, the studies, a picture), which in the Workflow is one short call of the `HostTools`
 * container. So no container waits on a model. The function review is an agent of its own, its model calls steps too.
 * What lasts between turns is the folder (the gates' answer and the studies already solved are files of it,
 * `runs/mechanical/`) and the steps' answers, so a replay of the Workflow rebuilds the loop without a step run twice.
 *
 * On a computer with no job the edge is this process (`localEdge`): the host functions run here with the step's own
 * 3D design service. This file imports no host code, so the Workflow bundles it alone.
 */
import path from 'node:path';
import { memoryMarks } from '../../domain/world/services.js';
import { fileTools, openRouterChat } from './model-agent.mjs';
import { runAgent } from '../../domain/world/agent-loop.js';

/** The model that writes the geometry: a strong coder with vision and tools, on OpenRouter. */
export const MECH_MODEL = 'anthropic/claude-opus-5.5';
/** The printer every printed part is checked and sliced for, unless the run names another. */
export const PRINTER = 'cloud://home/user-commandagi/global/devices/creality-ender3-v3-se/definition.tsx';
// Named, not written in an import: the Workflow's bundle leaves the host code out (./engineering.mjs does the same).
const MECH_ENGINEER = './mech-engineer.mjs', THREED = './threed.mjs', JOB_FOLDER = './job-folder.mjs';
const parsed = text => { try { return JSON.parse(text); } catch { return null; } };
/** A path of the design folder: relative, inside it. */
const inside = (dir, rel) => {
    const abs = path.resolve(dir, String(rel ?? ''));
    if (!rel || path.relative(dir, abs).startsWith('..') || path.isAbsolute(path.relative(dir, abs)))
        throw Error(`${rel} is not a path inside the design folder`);
    return abs;
};

/**
 * The edge of this process with no job: the folder is this computer's, a step is its body now, and a host function
 * runs here with `service` (the step's 3D design service), the person's `accounts` and `quote`.
 */
export async function localEdge({ root, service = null, accounts = async () => [], quote = null, fetchImpl = fetch, now = () => Date.now(), env = process.env }) {
    const [{ MECH_HOST }, { nodeFolder }] = await Promise.all([import(MECH_ENGINEER), import(JOB_FOLDER)]);
    return {
        where: 'computer',
        folder: nodeFolder(path.parse(process.cwd()).root),
        step: (_name, fn) => fn(),
        host: (fn, args, { say } = {}) => MECH_HOST[fn]({ ...args, root, service, accounts, quote, fetchImpl, env, ...(say ? { log: say } : {}) }),
        now,
    };
}

// ── the model agent ─────────────────────────────────────────────────────────────────────────────────────────────

export function systemPrompt({ printer, board }) {
    return `You are the mechanical engineer of a small product that will really be built: printed on ${printer.split('/').slice(-2, -1)[0]} (${printer}), assembled by hand with screws, sold. You design its mechanical body as one 3D document in code and you make it pass every check.

Read the proposal (the product's words) and, ${board ? 'the board (parts/Board.3d.tsx: the electronics step\'s board as a part, with its mounting holes as engineering.mountingHoles and its keep-outs), placed as it is' : 'since no board is designed yet, draw the electronics board as its envelope from the proposal in a part file of its own (parts/Board.3d.tsx: its outline, thickness, the tallest parts\' height, its mounting holes as engineering.mountingHoles, its connectors\' keep-outs) and say in its header that it is an envelope until the real board lands'}. Then design:

FILES (all under the design's folder; paths are relative to it):
- <Stem>.3d.tsx: the assembly. <assembly name=…>. It places every part with <externalPart id name fileName="parts/X.3d.tsx" importer="3d" placement={{ position, quaternion: [x, y, z, w], scale: 1 }} operation="new" />. It holds the joints, fasteners, assembly steps, the checks and a <library> for the screws. Frame: millimetres, z up, the product standing on z = 0, its front toward -y.
- parts/<Printed>.3d.tsx: one file per printed part, drawn IN ITS PRINT POSE: +z is the build direction, the face that lies on the bed at z = 0, overhangs kept within 30° of vertical (or bridged under 10 mm), walls at least 1.2 mm, every part within the bed (220 × 220 × 250 mm). The assembly turns it into place with its placement's quaternion. Its body states engineering={{ partNumber, description, process: "fdm-printing", material: "PLA" (or "PETG" outdoors or wet), make: { device: "${printer}", parameters: { layer_mm: 0.2, walls: 3, supports: false }, setupMinutes: 5, cycleMinutes: <from slice>, ratePerHour: 0.5, currency: "USD" } }}.
- parts/<Bought>.3d.tsx: bought parts, copied from the library by use_part. Never edit their geometry. Each carries its engineering (part number, supplier offer, mass), its mountingHoles, its keep-outs (reference bodies named "… (keep-out)": a plug's way in, a cable's exit, a horn's hub) and, for an actuator, the joint "output" (its horn turning through its whole range) and the parameter stall_torque_Nm.
- parts/<Printed>.study.tsx: a structural study of each printed part that carries a load (the check tool names which, with the load case ids and the least force each needs).

GEOMETRY: native features, which the 3D editor edits: <box id name center size operation consumes>, <cylinder id center axis radius height operation consumes> (center is its base), <cone>, <sphere>, <extrude> of a <sketch>, <fillet>/<chamfer> of picked edges, <hole>, <mirror>, <linearPattern>, <transform>. operation "new" starts a body, "add" and "cut" change the body of the feature it consumes (consumes={["previous feature id"]}). A body's id is the id of the feature that started it; state <body id=… name engineering material={{ color: "#rrggbb" }} />. Ids: letters, digits, _ only. Write plain numbers or small helper functions in the same file; you may import from lib/ files the kit gives (read them with read_file).

ASSEMBLY ELEMENTS:
- <joint id kind="fixed" a="<placement or placement/body>" b="<…>" anchor={[x, y, z]} /> (anchor: a point where they meet) fixes a part to another (an arm to a servo's horn: a="armL" b="servoL/horn"), so a sweep moves it with the horn. A bought actuator's own joint comes with it as "<placement>/output".
- <fastener id part="iso-4762-m2" length={8} at={[x, y, z]} axis={[0, 0, -1]} clamped={["<placement id or placement/body>"]} receiver="<placement id>" torque={0.2} />: at is on the face the head bears on, axis the way the shank runs. A screw into a printed part needs a pilot hole there (a self-tapping thread into plastic: the pilot 0.8 × d) or a clearance hole through a clamped printed part (d + 0.2…0.4). A bought part's mountingHoles are its holes. Accept the fasteners check's no-tapped-hole findings on printed receivers with <accept … rule="no-tapped-hole" region=… reason="a thread-forming screw cuts its thread in the Ø… pilot"> as the house designs do.
- The screws' data: import { screwLibrary } from "./lib/fasteners.tsx" and place {screwLibrary()} once in the assembly (read the file): every screw size you use must be one of its rows.
- <assemble id order parts={[…]} fasteners={[…]} tools={[…]} by="in-house" minutes ratePerHour={30} currency="USD" instruction="…" />: the order a person builds it. Every part and fastener is in a step. A screw must be reachable at its step: a driver as wide as its head, 60 mm straight back along its axis, must meet nothing already assembled. Parts named by "<placement>/<body name>", by part number or by a name with *.
- Checks, all required: <check id="clash" kind="interference" />, <check id="screws" kind="fasteners" />, <check id="print" kind="printability" options={{ device: "${printer}" }} />, <check id="assembly" kind="assembly" />, <check id="cost" kind="cost" />, and one swept check per actuator: <check id="rom-<placement>" kind="interference" sweep={{ joints: ["<placement>/output"], step: 0.1745 }} />.
- <accept id check body other rule region maxVolume reason> covers a finding on purpose, with the reason a person can check. Never accept a clash with a keep-out: move the part.
- The fit (check and finish measure it when the board is designed; its answer is fit: each check with its numbers and, when it fails, a fix): the board has printed parts on all six sides; nothing but its standoffs and screws within 0.4 mm of its edges or over its tallest part; nothing in it or its keep-outs; each USB plug and slide switch reached through an opening, each button through an opening, a plunger that comes within 1 mm of it, or a lid put on in a later step; each screw through the board on a mounting hole's axis; the battery holder the board's power record names placed inside the body and named in finish's coverage.

STUDY (parts/<Part>.study.tsx):
export default () => (<study kind="structural" part="<Part>.3d.tsx" units="mm-N-MPa-t"><material grade="PLA" /><fixture id="…" type="fixed" faces={{ kind: "face", select: { … } }} /><loadCase id="<the case the check names>"><force id="…" faces={{ kind: "face", select: { … } }} total={[fx, fy, fz]} /></loadCase><mesh order={2} size={2} refine={[1, 0.7, 0.5]} /><criterion id="strength" quantity="vonMises.max" limit="yield / 2" /></study>);
Three mesh levels are needed for the convergence check. A stress that peaks at a sharp inside edge and grows with each refinement is a singularity: the study names it, reads the stress a distance from it, and gives its remedy (the study's remedies: the part, the edges and the <fillet …> to add, with the largest radius that fits there; or, where no round that fits would help, its advice: thicken the part there or move the load path). Apply a remedy with the fillet it names (consumes the part's last feature), or do what its advice says, when the study is not passing, and prefer rounded inside corners on parts that carry load. A study that stays unknown or failed for the same cause in ${STUDY_ROUNDS} finishes in a row ends the step failed: change what the cause names, not something else. A face pick's select: normal [x, y, z], inBox { min, max } (the face's centre, in the part file's own frame), geometry "plane" | "cylinder", radius { min, max }, area { min, max }, farthest [x, y, z]. A stall case: the part fixed where it is held, and the actuator's reaction as two opposite forces on the faces its screws bear on. The drop case: the part fixed on the face it lands on, and the rest of the product's weight times the drop factor on the faces that carry it.

EDITABLE: the 3D editor opens every file and writes each edit back into it, which it can do only for an attribute written as a literal number or array on its own element. So write each feature of a printed part with literal numbers (center={[12.5, 0, 4]}), one element per feature, never made in a loop or by a function, and computed values only in the assembly's placements and fasteners if you must.

WORK: one file per write_file call. Use catalog and use_part for the bought parts, read lib/ files, write the files, call check (it runs the gates and answers every problem), view to look at it, slice to get a part's print time (its cycleMinutes), fix and check again. Keep what passes. Build every part the proposal lists. Call finish when check passes, with its coverage: for each part the proposal lists (its name exactly as the proposal writes it), the placements, fastener stacks or <item>s that are it; a printed or off-the-shelf part must be placed, electronics may say why the body does not hold them (the board carries them), but a part the board reaches through a connector (ee/result.json: its coverage names only J or P refs, a probe, a panel button, a pump) is a bought part you place and price, with a way for its lead out of the case. When every gate passes, a reviewer reads the design and its pictures: does it do what the proposal says end to end (what it senses with, what it acts with, its water or material source), can a person build, use and keep it (refill, battery change, cleaning), is it safe (water kept from the electronics, drip paths, hot parts, pinch points); its blocking findings come back like a gate's. It slices, exports and runs the studies, and answers what fails. Every number you write comes from a part's drawing, a measure, a check, or a stated design choice; say open questions in finish. The battery and its holder are the board's: ee/result.json's power record names the battery (its cells, volts, capacity) the board was made for, and the holder you place holds exactly that (on dev a 3xAA holder was placed for a 4xAA board, and the whole board was sent back); when the library has no such holder, write its part with its maker's mpn and price it.`;
}

const TOOLS = [
    { name: 'catalog', description: 'The bought parts in the library: each part file\'s path and its header (what it is, its dimensions and their source).', parameters: { type: 'object', properties: {} } },
    { name: 'use_part', description: 'Copy a library part into parts/ and answer its file: its geometry, engineering, keep-outs and joints. The placement id you give it in the assembly is yours.', parameters: { type: 'object', properties: { part: { type: 'string', description: 'its path from catalog' } }, required: ['part'] } },
    { name: 'read_file', description: 'A file of the design folder (or of lib/).', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
    { name: 'write_file', description: 'Write a file of the design folder (a .tsx). It replaces the whole file.', parameters: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path', 'text'] } },
    { name: 'check', description: 'Run every gate but slicing and the studies\' solves: the design\'s checks, motion, access, the loads each study must carry. Answers pass, or every problem.', parameters: { type: 'object', properties: {} } },
    { name: 'measure', description: 'The bodies of a document as built: each body\'s box (min, max, mm) and volume.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'a .3d.tsx of the folder (default the assembly)' } } } },
    { name: 'view', description: 'Pictures of a document as built (front, side, top, iso), each body in its colour; explode > 0 moves parts apart.', parameters: { type: 'object', properties: { path: { type: 'string' }, explode: { type: 'number' } } } },
    { name: 'slice', description: 'Slice one printed part file for the printer: time (s), filament and support (g), warnings.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
    { name: 'finish', description: 'Run every gate in full (slices, exports, studies, the instant price). Answers done, or what fails.', parameters: { type: 'object', properties: { coverage: { type: 'array', description: 'one entry for each part the proposal lists, its name exactly as the proposal writes it: the placements (or the board) that are it, or why the body does not hold it (the board carries it; it is an item in the box; it is left out, and why)', items: { type: 'object', properties: { part: { type: 'string' }, placements: { type: 'array', items: { type: 'string' } }, why: { type: 'string' } }, required: ['part'] } }, openQuestions: { type: 'array', items: { type: 'string' }, description: 'what a person must still settle, each a sentence' } }, required: ['coverage'] } },
    { name: 'price_part', description: 'An engineering job only: ask the suppliers (DigiKey, Mouser) for a bought part the price book lacks, by its maker and part number, and write its row (its price breaks, the supplier\'s answer as the source, the day; the mass you give with its source). Answers the row, or what each supplier said.', parameters: { type: 'object', properties: { part_number: { type: 'string', description: 'the partNumber its part file states' }, manufacturer: { type: 'string' }, mpn: { type: 'string', description: 'the maker\'s part number, one word' }, name: { type: 'string' }, mass_g: { type: 'number', description: 'one unit\'s mass in grams' }, mass_source: { type: 'string', description: 'where the mass is stated (a datasheet\'s URL)' } }, required: ['part_number', 'manufacturer', 'mpn'] } },
];
const toolSpecs = () => TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

/** The tools a host function answers (the rest are the folder's, or the loop's own). */
const HOST_TOOLS = new Set(['use_part', 'check', 'measure', 'view', 'slice', 'finish', 'price_part']);

/**
 * THE FUNCTION REVIEW: a body that passes every gate is read by an agent of its own before it passes, the proposal and
 * the assembled design in hand (its files and its pictures), and judged on three questions no gate answers: does it do
 * what the proposal says end to end (it senses and acts; a water or material source where one is needed), can a person
 * build, use and keep it (refill, battery change, cleaning), and is it safe (water kept from the electronics, drip
 * paths, hot parts, pinch points)? Each finding names its evidence in the files. A blocking finding goes back to the
 * designer as a gate failure. Nothing here reads the reviewer's words: its findings come back as a tool's arguments,
 * read from the conversation (a replay rebuilds it from the steps' answers). The pictures are a host function
 * (`mechanical.views`); the model calls are steps of `edge`.
 * → { answered, findings: [{ severity, area, finding, evidence }], summary, usd, turns }
 */
export async function reviewBody({ root, dir, stem, proposal, chat, service = null, open = [], log = () => { }, edge = null }) {
    edge ??= await localEdge({ root, service });
    let pictures = [];
    try {
        pictures = await edge.step('review pictures', async () => {
            const { views } = await edge.host('mechanical.views', { dir, stem });
            const wanted = ['assembled-iso', 'exploded-iso', 'assembled-front', 'assembled-top'].map(n => `views/${n}.png`).filter(n => views.includes(n));
            const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
            return Promise.all(wanted.map(async n => b64(await edge.folder.readBytes(path.join(dir, n)))));
        });
    }
    catch (e) {
        log(`review: no pictures (${e.message})`);
    }
    const files = fileTools(dir, { writable: () => false, fs: edge.folder });
    const tools = {
        list_files: files.list_files,
        read_file: files.read_file,
        report: {
            description: 'Your review, once: every finding, each with its evidence in the files. Blocking: the product would not do what the proposal says, a person could not build, use or keep it, or it is unsafe. Note: anything else worth fixing.',
            parameters: { type: 'object', properties: { summary: { type: 'string' }, previous: { type: 'array', description: 'each earlier blocking finding by its id: fixed or open, with the evidence in the files now', items: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['fixed', 'open'] }, evidence: { type: 'string' } }, required: ['id', 'status', 'evidence'] } }, findings: { type: 'array', description: 'the new findings only', items: { type: 'object', properties: { severity: { type: 'string', enum: ['blocking', 'note'] }, area: { type: 'string', enum: ['function', 'use', 'safety'] }, fixes: { type: 'string', enum: ['body', 'board'], description: 'whose files must change to fix it: the body (the 3D documents) or the board (the circuit, its parts and pins)' }, finding: { type: 'string' }, evidence: { type: 'string', description: 'the file and the element or line that shows it' } }, required: ['severity', 'area', 'fixes', 'finding', 'evidence'] } } }, required: ['summary', 'previous', 'findings'] },
            run: async a => ({ recorded: Array.isArray(a.findings) ? a.findings.length : 0, rechecked: Array.isArray(a.previous) ? a.previous.length : 0 }),
        },
    };
    const task = [
        { type: 'text', text: `${open.length ? `Earlier reviews left these blocking findings open. Re-check each against the files as they are now and report it, by its id, fixed or open with the evidence (in report's previous); an id you leave out stays open:\n${open.map(f => `- ${f.id} (${f.area}, the ${f.fixes}'s to fix): ${f.finding} [${f.evidence}]`).join('\n')}\n\n` : ''}Review the body of this product before it is made. The proposal (what it must do) is proposal.json; the assembly is ${stem}.3d.tsx, its parts in parts/, the board's record in ee/result.json, the bill of materials and checks in the assembly. The pictures below are the design as built (assembled and exploded). Read the files, then call report once.\n\nAnswer three questions, each finding with its evidence (the file and the element):\n1. Does it do what the proposal says, end to end? Every function the proposal names has its parts placed and connected: what it senses with, what it acts with, and its source of water or material where it needs one.\n2. Can a person build it from its assembly steps, use it and keep it: refill, change the battery, clean it?\n3. Is it safe: water kept from the electronics with a drip path, no hot part or pinch point a hand reaches?\nA gap that makes the product fail one of these is blocking. Say for each finding whose files must change: the body's (the 3D documents) or the board's (the circuit, its parts and its pins: a part on a pin that cannot do its job, a power design that cannot run from the battery it names). A battery holder that does not match the battery ee/result.json names is the body's to fix: the board's power record stands. Do not judge what the gates have checked already (interference, fasteners, printability, strength, price).` },
        ...pictures.map(b64 => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } })),
    ];
    const r = await runAgent({ chat, system: 'You are a product engineer who reviews a design before it is made: you read its files and pictures and report what would stop it working, being built, used or kept, or being safe. You do not write files.', task, tools, step: 'review', maxTurns: 30, capUsd: 3, log, edge });
    // The report: the last call of `report` whose arguments parse.
    const a = r.messages.flatMap(m => m.tool_calls ?? []).filter(c => c.function?.name === 'report').map(c => parsed(c.function?.arguments || '')).filter(Boolean).at(-1);
    const answer = a ? {
        summary: String(a.summary ?? ''),
        previous: (Array.isArray(a.previous) ? a.previous : []).map(p => ({ id: String(p.id ?? ''), status: p.status === 'fixed' ? 'fixed' : 'open', evidence: String(p.evidence ?? '').slice(0, 300) })),
        findings: (Array.isArray(a.findings) ? a.findings : []).map(f => ({ severity: f.severity === 'blocking' ? 'blocking' : 'note', area: ['function', 'use', 'safety'].includes(f.area) ? f.area : 'function', fixes: f.fixes === 'board' ? 'board' : 'body', finding: String(f.finding ?? '').slice(0, 600), evidence: String(f.evidence ?? '').slice(0, 300) })),
    } : null;
    // The ledger: an earlier blocking finding stays open until a review reports it fixed; a new finding gets the next id.
    const said = new Map((answer?.previous ?? []).map(p => [p.id, p]));
    const previous = open.map(f => ({ ...f, status: said.get(f.id)?.status ?? 'open', recheck: said.get(f.id)?.evidence ?? 'not re-checked: it stays open' }));
    let next = Math.max(0, ...open.map(f => Number(String(f.id).slice(1)) || 0));
    const findings = (answer?.findings ?? []).map(f => ({ id: `R${++next}`, ...f }));
    const stillOpen = [...previous.filter(f => f.status === 'open').map(({ status, recheck, ...f }) => ({ ...f, evidence: recheck || f.evidence })), ...findings.filter(f => f.severity === 'blocking')];
    return { answered: !!answer, summary: answer?.summary ?? r.text.slice(0, 600), previous, findings, open: stillOpen, usd: r.usd, turns: r.turns, at: new Date(edge.now()).toISOString() };
}

/** After this many finishes in a row in which one study stays unknown or failed for the same cause, the step ends. */
export const STUDY_ROUNDS = 3;
/**
 * The stop rule of the body's studies (pure). Production, 2026-11-14 (`ej_e4964c98a9c544d6b576`): a drop study read
 * `unknown` at each finish for one cause (a singular sharp inside edge), and the agent changed the base until the
 * step's 240 minutes ran out. `said` is a finish's answer (its `studies`); `history` holds each cause's run of finishes
 * and is updated here. A cause is a study, its status and the ids of the checks and criteria that did not pass. A
 * finish that solved no study leaves the history as it is; a cause absent from a finish that solved them ends its run.
 * A failed criterion that came at least 5% nearer its limit since the last finish starts its count again: that is
 * progress. → { stop: the cause at `rounds`, or null; warn: the causes one finish before it }
 */
export function studyRounds(history, said, rounds = STUDY_ROUNDS) {
    if (!Array.isArray(said?.studies) || !said.studies.length)
        return { stop: null, warn: [] };
    const now = new Map();
    for (const s of said.studies) {
        if (s.status === 'pass' || s.status === 'not_available')
            continue;
        const ids = [...(s.failed ?? []).map(f => String(f).split(' ')[0]), ...(s.criteria ?? []).filter(c => c.status && c.status !== 'pass').map(c => `${c.id}:${c.loadCase ?? ''}`)];
        const key = `${s.study} ${s.status}: ${[...new Set(ids)].sort().join(', ')}`;
        const ratio = Math.max(0, ...(s.criteria ?? []).filter(c => c.status === 'fail' && Number(c.limit) > 0).map(c => Math.abs(c.value) / c.limit));
        const was = history.get(key);
        const count = was && !(ratio && was.ratio && ratio <= was.ratio * 0.95) ? was.count + 1 : 1;
        now.set(key, { key, count, ratio, study: s.study, status: s.status, failed: s.failed ?? [], remedies: s.remedies ?? [] });
    }
    history.clear();
    for (const [k, v] of now)
        history.set(k, v);
    const all = [...now.values()];
    return { stop: all.find(c => c.count >= rounds) ?? null, warn: all.filter(c => c.count === rounds - 1) };
}
const remedyWords = c => c.remedies.map(m => `in ${m.part}, ${m.sdk ?? m.advice}${m.edge ? ` (the edge from (${m.edge.from.join(', ')}) to (${m.edge.to.join(', ')}))` : ''}`).join('; ');

/**
 * THE LOOP: a proposal to a checked `<Stem>.3d.tsx` in `dir`, by the model and its tools, on `edge` (this process when
 * none is given). `chat` is the model (the job's door), else the person's OpenRouter `accounts`. Ends when finish
 * passes, when a gate's tool is not available (no verdict), when the review sends faults back to the board, when a
 * study stays unknown or failed for one cause in STUDY_ROUNDS finishes (failed, `stopped` says why), or at the turn
 * limit; the spend cap and the time limit end it with an error. The gates' full answer is the folder's
 * (`runs/mechanical/gates.json`, ./mech-engineer.mjs `finalGates`). → { verdict, pass, turns, usd, record,
 * openQuestions, coverage, review, boardFindings, problemsAdded, stopped? }
 */
export async function engineer({ root, dir, stem, proposal, board = null, boardPart = null, priceRequired = true, priceRows = null, accounts = async () => [], chat = null, quote = null, review = {}, service = null, printer = PRINTER, model = MECH_MODEL, cap = 25, maxTurns = 80, minutes = Infinity, fetch: fetchImpl = fetch, marks = memoryMarks(), now = () => Date.now(), log = () => { }, edge = null, door = null, token = null }) {
    edge ??= await localEdge({ root, service, accounts, quote, fetchImpl, now });
    const deadline = edge.now() + minutes * 60_000;
    // The board's part, the kit, the proposal and what an earlier run left: written by the host before the model starts.
    const start = await edge.host('mechanical.start', { dir, stem, proposal, board, boardPart, priceRows }, { say: log });
    let fixed = start.fixed;
    const record = [];
    const usd = { model: 0 };
    const messages = [
        { role: 'system', content: systemPrompt({ printer, board }) + (priceRows ? `\n\nEvery bought part is priced from the studio's price book: use the library's parts (catalog, use_part) first, each of which the book lists. finish refuses a design whose instant price is blocked, and names each part the book lacks. Only when the product truly needs a part no library part is (a pump, tubing, inserts), give its part file engineering.partNumber, manufacturer and mpn (one word, as its maker sells it), and its mass with the source (a datasheet's URL), then call price_part: a supplier is asked for its price, and the row is written. A part no supplier quotes cannot be priced: use another.` : '') },
        { role: 'user', content: `The design's stem is "${stem}": write ${stem}.3d.tsx. The kit: ${start.kit.join(', ') || 'none'}.${board ? ` The board is parts/Board.3d.tsx (read it: its frame, its mounting holes, its plugs' and antenna's keep-outs); place it, do not edit it.` : ''}${start.earlier.length ? `\n\nThe folder already holds an earlier run's files: ${start.earlier.join(', ')}. Read them, run check, and go on from them.` : ''}\n\nThe proposal (JSON):\n${JSON.stringify(proposal, null, 2)}` },
    ];
    // The model: the job's door (`chat`), or the person's own OpenRouter accounts.
    const talk = chat ?? openRouterChat({ accounts: await accounts('openrouter'), model, marks, fetchImpl, now, record });
    const hostArgs = { dir, stem, printer, priceRequired, priceRows, ...(door ? { door, token } : {}) };
    let turns = 0, finished = false, verdict = 'fail', openQuestions = [], coverage = [], ledger = null, boardFindings = null, problemsAdded = [], stopped = null;
    const causes = new Map();
    while (turns < maxTurns && !finished) {
        if (usd.model > cap)
            throw Error(`the spend cap ($${cap}) is reached before the design passed`);
        // A body that does not converge (production 2026-11-11: 33 turns over 6 h rewriting the same five parts) ends.
        if (edge.now() > deadline)
            throw Error(`the time limit (${minutes} min) passed before the design passed, at turn ${turns}`);
        turns++;
        // The newest gate answer and pictures stay; older pictures are dropped so the context does not grow without end.
        let images = 0;
        for (let i = messages.length - 1; i >= 0; i--)
            if (Array.isArray(messages[i].content) && messages[i].content.some(c => c.type === 'image_url') && ++images > 1)
                messages[i] = { role: messages[i].role, content: messages[i].content.filter(c => c.type !== 'image_url').concat([{ type: 'text', text: '(older pictures dropped)' }]) };
        const answer = await edge.step('mechanical model', () => talk({ messages, tools: toolSpecs(), maxTokens: 32000, step: 'mechanical' }));
        log(`  the model answered: ${answer.usage?.completion_tokens ?? '?'} tokens out, ${answer.choices?.[0]?.finish_reason ?? '?'}`);
        usd.model += typeof answer.usage?.cost === 'number' ? answer.usage.cost : 0;
        const msg = answer.choices?.[0]?.message ?? {};
        const calls = msg.tool_calls ?? [];
        messages.push({ role: 'assistant', content: msg.content ?? '', ...(calls.length ? { tool_calls: calls } : {}) });
        if (answer.choices?.[0]?.finish_reason === 'length') {
            // A turn cut off at its token limit leaves its tool calls unfinished: none of them runs.
            log(`  cut off: ${String(msg.content ?? '').length} characters of text, calls ${calls.map(c => `${c.function?.name} (${String(c.function?.arguments ?? '').length} characters)`).join(', ') || 'none'}`);
            messages[messages.length - 1] = { role: 'assistant', content: msg.content ?? '' };
            messages.push({ role: 'user', content: 'Your answer was cut off at the token limit, so none of its tool calls ran. Write one file per turn, kept short.' });
            continue;
        }
        if (!calls.length) {
            messages.push({ role: 'user', content: 'Go on with the tools: write the files, check, fix, and finish when check passes.' });
            continue;
        }
        log(`turn ${turns} ($${usd.model.toFixed(2)}): ${calls.map(c => `${c.function?.name}${c.function?.name === 'write_file' || c.function?.name === 'read_file' ? ` ${parsed(c.function?.arguments || '{}')?.path ?? ''}` : ''}`).join(', ')}`);
        // The turn's tools, one step: a file of the folder here, a gate or a picture one host call each.
        const turn = await edge.step('mechanical tools', async () => {
            let held = fixed;
            const answers = [], pictures = [];
            let finish = null;
            for (const call of calls) {
                const args = parsed(call.function?.arguments || '{}') ?? {};
                const name = call.function?.name;
                let result;
                try {
                    if (name === 'catalog')
                        result = start.catalog;
                    else if (name === 'read_file')
                        result = { text: await edge.folder.read(inside(dir, args.path)) };
                    else if (name === 'write_file') {
                        const abs = inside(dir, args.path);
                        const rel = path.relative(dir, abs).split(path.sep).join('/');
                        if (!/\.tsx$/.test(abs))
                            throw Error('the design is written as .tsx files');
                        if (rel.startsWith('lib/'))
                            throw Error('lib/ is the kit: write your own files');
                        if (held.includes(rel))
                            throw Error(`${args.path} is a bought part or the board: place it as it is, never change it`);
                        await edge.folder.write(abs, String(args.text ?? ''));
                        result = { written: rel };
                    }
                    else if (HOST_TOOLS.has(name)) {
                        const got = await edge.host('mechanical.tool', { ...hostArgs, name, args, fixed: held, ...(name === 'finish' ? { proposal } : {}) }, { say: log });
                        result = got.result;
                        if (got.fixed)
                            held = got.fixed;
                        if (got.pictures)
                            pictures.push(...got.pictures);
                        if (name === 'finish')
                            finish = { index: answers.length, verdict: got.verdict, coverage: Array.isArray(args.coverage) ? args.coverage : [], openQuestions: Array.isArray(args.openQuestions) ? args.openQuestions.map(String) : [] };
                    }
                    else
                        result = { error: `no tool ${name}` };
                }
                catch (e) {
                    result = { error: e.message };
                }
                answers.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 60_000) });
            }
            return { answers, pictures, fixed: held, finish };
        });
        fixed = turn.fixed;
        if (turn.finish) {
            const f = turn.finish;
            ({ openQuestions, coverage } = f);
            let v = f.verdict, added = [], back = null;
            // The function review: only a body every gate passed is read, by an agent of its own.
            if (v === 'pass' && review) {
                ledger ??= await edge.step('review ledger', async () => parsed(await edge.folder.read(path.join(dir, 'review.json')).catch(() => '')) ?? { open: [], rounds: [] });
                const last = await reviewBody({ root, dir, stem, proposal, chat: talk, open: ledger.open, log, edge });
                usd.model += last.usd;
                usd.review = (usd.review ?? 0) + last.usd;
                ledger = { open: last.open, rounds: [...ledger.rounds, last] };
                const written = ledger;
                await edge.step('review ledger', () => edge.folder.write(path.join(dir, 'review.json'), `${JSON.stringify(written, null, 2)}\n`));
                if (last.open.length || !last.answered) {
                    v = 'fail';
                    added = last.answered ? last.open.filter(x => x.fixes !== 'board').map(x => `review ${x.id} (${x.area}): ${x.finding} [${x.evidence}]`) : ['review: the reviewer gave no verdict; finish again'];
                    // A fault only the board can fix goes back to the board's step: the body stops here.
                    const board = last.open.filter(x => x.fixes === 'board');
                    if (board.length)
                        back = board;
                }
            }
            const said = parsed(turn.answers[f.index].content) ?? {};
            // The studies' stop rule: the same unknown or failed cause, finish after finish, ends the step.
            const rule = v === 'fail' ? studyRounds(causes, said) : { stop: null, warn: [] };
            const studyRule = rule.warn.map(c => `${c.study} has been ${c.status} for the same cause in ${c.count} finishes in a row (${c.failed.slice(0, 2).map(x => String(x).slice(0, 200)).join('; ') || 'its criteria'}). ${c.remedies.length ? `Apply its remedy now: ${remedyWords(c)}.` : 'Change what that cause names.'} One more finish with the same cause ends this step failed.`);
            turn.answers[f.index] = { ...turn.answers[f.index], content: JSON.stringify({ ...said, problems: [...(said.problems ?? []), ...added], pass: v === 'pass', ...(studyRule.length ? { studyRule } : {}) }).slice(0, 60_000) };
            if (rule.stop) {
                const c = rule.stop;
                stopped = `${c.study} stayed ${c.status} for the same cause in ${c.count} finishes in a row: ${c.failed.slice(0, 2).map(x => String(x).slice(0, 300)).join('; ') || 'its criteria did not hold'}${c.remedies.length ? `; its remedy was not applied (${remedyWords(c)})` : ''}. The step ends at this rule (${STUDY_ROUNDS} finishes), not at its time limit`;
                finished = true;
                log(`finish: ${stopped}`);
            }
            log(`finish: ${v === 'fail' ? `${(said.problems?.length ?? 0) + added.length} problem(s): ${[...(said.problems ?? []), ...added].slice(0, 3).map(p => String(p).slice(0, 200)).join(' | ')}` : v === 'pass' ? 'pass' : `not available: ${(said.notAvailable ?? []).join(' | ')}`}`);
            verdict = v;
            problemsAdded = added;
            // A gate whose tool is not installed has no verdict, and another round would only repeat it.
            if (v !== 'fail')
                finished = true;
            else if (back) {
                boardFindings = back;
                finished = true;
                log(`finish: ${back.length} finding(s) only the board can fix: back to the board's step`);
            }
        }
        messages.push(...turn.answers);
        if (turn.pictures.length)
            messages.push({ role: 'user', content: [{ type: 'text', text: `The pictures: ${turn.pictures.map(p => p.name).join('; ')}.` }, ...turn.pictures.map(p => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${p.png}` } }))] });
    }
    verdict = finished ? verdict : 'fail';
    return { verdict, pass: verdict === 'pass', turns, usd, record, openQuestions, coverage, review: ledger, boardFindings, problemsAdded, ...(stopped ? { stopped } : {}) };
}

/**
 * THE ENGINEERING JOB'S STEP (packages/runtime/local-host/engineering.mjs `mechanicalStep`, ./engineering-agents.mjs):
 * the board's folder (`board`: its `<stem>.pcb.tsx`, circuit, footprints and `result.json`) is copied into
 * `folder/ee/`, the loop writes `<stem>.3d.tsx` and its parts in `folder`, and the host writes the record, the body's
 * model and its pictures. A board the studio's price book has no row for cannot be priced yet, so the instant price is
 * recorded, not required. With no `edge` this runs here, with a 3D design service of its own.
 * → { verdict, design, record, summary } as the job's seam reads it
 */
export async function mechanicalJobStep({ root, proposal, board, folder, stem, accounts = async () => [], chat = null, quote = null, boardPart = null, priceRows = null, model = MECH_MODEL, cap = 25, maxTurns = 80, minutes = Infinity, say = () => { }, env = process.env, edge = null, door = null, token = null }) {
    let threeD = null;
    if (!edge) {
        const [{ createThreeDService }, { randomBytes }] = await Promise.all([import(THREED), import('node:crypto')]);
        threeD = createThreeDService({ root, env, token: randomBytes(24).toString('hex') });
        edge = await localEdge({ root, service: await threeD.ensure(), accounts, quote, env });
    }
    try {
        const ee = await edge.host('mechanical.board', { board, folder });
        if (ee.error)
            return { state: 'failed', error: ee.error };
        const result = await engineer({ root, dir: folder, stem, proposal, board: `ee/${ee.pcb}`, boardPart: boardPart ?? { name: `${stem} board` }, priceRequired: !!priceRows, priceRows, accounts, chat, model, cap, maxTurns, minutes, log: say, edge, door, token });
        const { record: _raw, ...kept } = result;
        return await edge.host('mechanical.end', { dir: folder, stem, proposal, board: `ee/${ee.pcb}`, model, result: kept }, { say });
    }
    finally {
        threeD?.close();
    }
}
