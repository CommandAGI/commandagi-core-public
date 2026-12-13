/**
 * THE ELECTRONICS ENGINEER'S AGENT (docs/eda-engineer.md § the step; docs/next/serverless.md § B, one implementation,
 * two edges): the brief, the tools and the rounds of the board's step. It runs where its edge runs it
 * (./engineering-edge.mjs): in this process on a computer, or in the engineering job's Workflow, where each model call
 * and each turn's tools are steps and the gates and the board run as host functions (./engineering-host.mjs) in a
 * container. It touches the folder only through `edge.folder` and runs nothing native itself.
 */
import path from 'node:path';
import { KICAD_LIBRARY_TOOLS } from '../../domain/world/kicad-refs.js';
import { fileTools } from './model-agent.mjs';
import { runAgent } from '../../domain/world/agent-loop.js';

/** The computer's edge, for a step run with none: named by a variable, so the Workflow's bundle leaves it out. */
const COMPUTER_EDGE = './engineering-edge.mjs';

/** The one schematic of a folder: `<Stem>`, or null when there is none or more than one. */
export async function stemIn(fs, folder) {
    const sch = (await fs.list(folder)).filter(n => !n.includes('/') && /\.sch\.tsx$/.test(n));
    return sch.length === 1 ? sch[0].replace(/\.sch\.tsx$/, '') : null;
}

/** What the agent is asked, once: the task, the folder's contract, the tools and the rules. The proposal is a file. */
export function engineerBrief({ folder, envelope, stem = '<Stem>', tools = 'mcp' }) {
    const t = tools === 'mcp'
        ? { part: 'the tool electronics_part { symbol, footprint }', find: 'kicad_library { kind: "footprint" | "symbol", query }', parts: 'electronics_parts { query }', lcsc: 'electronics_lcsc { lcsc }', gate: 'electronics_gate', finish: 'electronics_finish' }
        : { part: '`commandagi electronics part <Symbol Lib:Name> <Footprint Lib:Name>`', find: '`commandagi kicad footprint|symbol <words>`', parts: '`commandagi electronics parts <words>`', lcsc: '`commandagi electronics lcsc C…`', gate: '`commandagi electronics gate .`', finish: '`commandagi electronics finish .`' };
    return `You are the electronics engineer of a product. Design its custom PCB, for real: a board a house (JLCPCB) assembles and that the product's firmware and enclosure are built on.

The product is proposal.json in this folder (${folder}); ${envelope ? 'its mechanical envelope is envelope.json (maxWidth, maxDepth in mm; holes [{x, y, drill}] in the board frame, origin at the top-left corner, y down; edges {REF: "top"|"bottom"|"left"|"right"}: the part that must sit on that edge)' : 'it has no mechanical envelope: choose the board size the parts need and say it'}.

Write, in this folder:
1. ${stem}.circuit.ts: the circuit in the CommandAGI SDK's call form (import { board, circuit, component, net, constraint, type Footprint } from "commandagi/design"; export default () => circuit("${stem}", () => { … })). board({ width, height, layers: 2 or 4, thicknessMm: 1.6 }) with its corner at (0, 0). Place what the envelope fixes (edge connectors, mounting holes) with at: { x, y, rot }; leave every other part unplaced (the layout places it). Declare the rules with constraint("netclass", { name, nets, width, clearance, viaDiameter, viaDrill, edgeClearance }) (JLCPCB 2-layer: 0.127 mm track and space, 0.3 mm drill, 0.6 mm via; JLCPCB 4-layer costs little more and routes a dense board; power nets as wide as their current needs, with minWidth to neck down where a fine-pitch pad cannot take the full width) and keep-outs with constraint("keepout", { name, layers, no: ["track", "via", "pour"], points }) (a WROOM module's antenna at a board edge, no copper under it).
2. ${stem}.sch.tsx, exactly: export default () => (<group name="${stem}"><code name="${stem.toLowerCase()}" source="${stem}.circuit.ts" /><check id="erc" kind="erc" /></group>);
3. decisions.json: { "mcu": "<ref of the microcontroller part>", "offBoard": [{ "part": "<the proposal's part name>", "why": "…" }], "refusals": [{ "part": "<the proposal's part name>", "intent": "…", "why": "…" }], "openQuestions": ["…"] }.

The SDK's part, in full (each field is optional but ref and footprint):
  const u3 = component({ ref: "U3", value: "AP2112K-3.3", footprint: SOT_23_5 /* from electronics_part */, at: { x: 10, y: 5, rot: 90, side: "top" } /* only when fixed */,
    noConnect: ["4"], manufacturer: "Diodes Incorporated", mpn: "AP2112K-3.3TRG1", datasheet: "https://…", suppliers: [{ name: "LCSC", sku: "C51118" }],
    rating: "600 mA", draw: "55 uA", attrs: { Supplies: "+3V3", Volts: "3.3 V", From: "VSYS", Quiescent: "55 uA", Role: "3.3 V regulator" } });
  net("+3V3", u3.pin("VOUT"), c5.pin(1));   // a pin by its name (the symbol's) or its number; net() again adds pins to the net
A pin is named as the Footprint's pads name it (u3.pin("VOUT") or u3.pin(5)); pads of one number are one pin. The file runs in a sandbox with no network and no files but those it imports by a relative path.

Every part of the proposal is built on the board (its part says attrs { For: "<the proposal's part name, exactly>" }), left off the board with a why (a printed shell; a motor or servo the board drives through a connector is built: its connector says For), or refused with a why. Never turn an intention you cannot support into a different circuit that looks plausible: refuse it and say why.

Each part states (the SDK's fields; the gates read them):
- its footprint as KiCad's land pattern, passives too: ${t.part} prints the Footprint literal to paste, its pads named by the symbol's pins (find refs with ${t.find}). A part KiCad has no land pattern for: draw it from its datasheet and cite the page in footprintVerified.
- manufacturer, mpn and suppliers: [{ name: "LCSC", sku: "C…" }] from JLCPCB's library (${t.parts}, ${t.lcsc}): basic parts first, extended parts cost a loading fee; stock for 100 boards. datasheet. A part JLCPCB does not place (a test pad, a hole) keeps KiCad's "exclude_from_bom" attribute.
- for the power budget, quantities ("240 mA", "10 uA", "3.3 V", "2500 mAh"): a load: attrs Rail (the net it draws from), Peak, Sleep, Duty (0 to 1), and its draw (the SDK's draw: "240 mA"). A source: attrs Supplies (its net), Volts, From (a regulator's input net), Quiescent, Efficiency (a switcher), and its rating (the SDK's rating: "600 mA"). A battery: Supplies, Volts, Capacity. A charger: Charges, From, and its draw. A USB-C sink without power negotiation is rated 500 mA.
- Role on each part the firmware drives ("head pan servo"): the pin map shows it beside each GPIO.

A module with a PCB antenna (ESP32-S3-WROOM-1, ESP32-C3-WROOM-02, -MINI-1) sits with its antenna end at the board's edge${envelope?.antenna ? ` (the envelope's antenna edge: ${envelope.antenna})` : ''}, within 0.5 mm of it or past it, and the keep-out Espressif's guidelines give (15 mm round the antenna; KiCad draws it as the footprint's courtyard) holds no track, via, pour or part on any copper layer: the gate names each rectangle and the constraint("keepout", …) that keeps it. A keep-out that forbids parts ("component") never reaches the module's own courtyard: KiCad's DRC fails the module itself in it, so declare the ones the gate names, not one band over the module. The silkscreen is held too: no reference on a pad, on another reference or on a part's drawing (our check and KiCad's silk_overlap and silk_over_copper are errors); give the parts room, and fix a part's place when its label has none.

Engineer it as a person would for a small run: a module with its antenna keep-out (ESP32-S3-WROOM-1, ESP32-C3-MINI-1), not a bare QFN chip; USB-C with 5.1 kΩ on each CC and ESD protection on D+/D-; a Li-ion charger with its programming resistor; regulators with their datasheet's capacitors; servo and motor power apart from logic, with bulk capacitance; reverse-polarity protection where batteries are swapped; boot and reset buttons; test points on the rails and the programming lines. Read each part's datasheet for its pins; a pin left open on purpose is in noConnect.

Check your work with ${t.gate} until it passes (the circuit runs, ERC, the proposal's coverage, the power budget, the pin map, every part against JLCPCB's library, the envelope). Then ${t.finish} lays the board out and has KiCad referee it; read result.json and repair what fails (a placement, a rule, the board's size) in the circuit, then finish again. Do not write the board file by hand: it comes from the circuit. Keep working in this turn until result.json's verdict is pass, or you have said exactly what blocks it. If the folder already holds a circuit, read it and continue from it. Say what you could not do.`;
}
/**
 * The electronics engineer's tools (docs/eda-engineer.md § the tools): the folder's files (its own: the circuit in code,
 * decisions.json and helper modules; never the board or its outputs, which finish writes), KiCad's land patterns and
 * library, JLCPCB's parts library, the gates and the board. The library, the parts and the gates are host functions.
 */
export function engineerTools(folder, { edge, finishOptions = {}, say = () => { }, state = {} }) {
    const fs = edge.folder;
    const theirs = rel => rel === 'proposal.json' || rel === 'envelope.json' || rel === 'result.json' || /\.pcb\.tsx$/.test(rel) || /^(kicad|fab|renders)\//.test(rel) || /\.pretty\//.test(rel);
    const own = rel => !theirs(rel) && (/\.(ts|tsx)$/.test(rel) || rel === 'decisions.json');
    const host = (fn, args = {}) => edge.host(fn, { folder, ...args }, { say });
    // A lookup asked again in the step gets its first answer, without a host call, and is told so: on dev
    // (ej_85f1da9b3b714f9e9768) the agent searched one MPN four times and one module three times, 17 s a search.
    const asked = new Map();
    const lookup = (fn, args) => {
        const key = `${fn} ${JSON.stringify(args)}`;
        const first = asked.get(key);
        if (first)
            return first.then(answer => ({ askedBefore: 'the same lookup earlier in this step: the same answer. Write what you need from an answer into your files when you read it.', answer }));
        const p = host(fn, args);
        asked.set(key, p);
        p.catch(() => asked.delete(key));
        return p;
    };
    // `state.passed`: the board the agent's own finish passed, until it changes a file (design reads it, and does not
    // lay the same circuit out again: on dev that second layout took 8 minutes after a pass).
    const files = fileTools(folder, { writable: own, fs });
    for (const name of ['write_file', 'edit_file']) {
        const run = files[name].run;
        files[name] = { ...files[name], run: a => { state.passed = null; return run(a); } };
    }
    return {
        ...files,
        electronics_part: { parallel: true, description: 'A KiCad land pattern as the SDK\'s Footprint literal to paste into the circuit: every pad named by the symbol\'s pin of its number, the symbol\'s pins, the pins without a pad and the pads without a pin, a module\'s antenna keep-out (keepout), the 3D models it names.', parameters: { type: 'object', properties: { symbol: { type: 'string', description: 'the KiCad symbol, Library:Name (Regulator_Linear:AP2112K-3.3), or "-" for none' }, footprint: { type: 'string', description: 'the KiCad footprint, Library:Name (Package_TO_SOT_SMD:SOT-23-5)' }, id: { type: 'string', description: 'the name of the constant in the code it prints' } }, required: ['footprint'] }, run: a => lookup('electronics.part', { symbol: a.symbol ?? null, footprint: a.footprint ?? null, id: a.id ?? null }) },
        kicad_library: { parallel: true, description: KICAD_LIBRARY_TOOLS.find.description, parameters: { type: 'object', properties: { ...KICAD_LIBRARY_TOOLS.find.properties }, required: [...KICAD_LIBRARY_TOOLS.find.required] }, run: a => lookup('electronics.library', { query: a }) },
        electronics_parts: { parallel: true, description: 'JLCPCB\'s parts library (the library its assembly places from), searched by words or an MPN: each part\'s LCSC number, MPN, maker, package, library (basic, preferred, or extended), stock, price breaks (USD) and datasheet. Several searches in one turn run side by side.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] }, run: a => lookup('electronics.parts', { query: String(a.query ?? ''), limit: Number(a.limit ?? 10) }) },
        electronics_lcsc: { parallel: true, description: 'One part of JLCPCB\'s parts library by its LCSC number (C25744), or found: false.', parameters: { type: 'object', properties: { lcsc: { type: 'string' } }, required: ['lcsc'] }, run: a => lookup('electronics.lcsc', { lcsc: String(a.lcsc ?? '') }) },
        electronics_gate: { description: 'The gates on the folder\'s circuit: it runs; ERC; every proposal part built, left off or refused with a why; the power budget; the pin map; every part against JLCPCB\'s library; the envelope. Answers verdict pass or fail and every finding.', parameters: { type: 'object', properties: {} }, run: () => host('electronics.gate') },
        electronics_finish: { description: 'The board from the circuit once its gates pass: started from the circuit, placed, routed, KiCad\'s DRC with parity and ERC, the fabrication set, the 3D model, renders and the Gerbers read back. Writes the board and its outputs and answers the result record (result.json).', parameters: { type: 'object', properties: { budgetMinutes: { type: 'number', description: 'the layout loop\'s budget in minutes (default 4)' }, improve: { type: 'boolean' } } }, run: async a => {
                if (!(await stemIn(fs, folder)))
                    return { error: 'there is no <Stem>.sch.tsx in the folder yet' };
                const r = await customBoard({ folder, edge, finishOptions: { ...finishOptions, ...(a.budgetMinutes ? { budgetMinutes: Number(a.budgetMinutes) } : {}), improve: !!a.improve }, say });
                state.passed = r.verdict === 'pass' ? r : null;
                return summaryForAgent(r);
            } },
    };
}

/**
 * THE CUSTOM BOARD (docs/next/serverless.md § B, `custom_board`): the board started from the circuit, then N
 * place-and-route candidates of our layout loop (seeds × grid), scored by our DRC (unrouted, errors, vias, length);
 * KiCad referees the best two (DRC with schematic parity, ERC) and the first it passes makes the board, its
 * fabrication set and result.json. When none passes, one more round around the best candidate's parameters, once.
 * KiCad routes nothing. `edge.candidates` is N (1 on a computer, where the layout runs one at a time) and
 * `edge.parallel` how many run at once. This is one instance of the design-space search (§ B, a design-space search
 * study is a shared primitive): variants fanned out, each checked, ranked, the evidence kept (`candidates`).
 * → the result record with `candidates` (each one's parameters, score and KiCad's verdict).
 */
export async function customBoard({ folder, edge, finishOptions = {}, say = () => { } }) {
    const host = (fn, args) => edge.host(fn, { folder, ...args }, { say });
    const started = await host('electronics.boardStart', {});
    if (!started.ready)
        return started.result;
    const n = Math.max(1, Math.min(16, edge.candidates ?? 1));
    const variants = n === 1 ? [{ k: 0 }] : Array.from({ length: n }, (_, k) => ({ k, seed: 1 + k, grid: k % 2 ? 0.2 : 0.25 }));
    const run = vs => mapLimit(vs, edge.parallel ?? 1, v => host('electronics.candidate', { ...finishOptions, ...v }));
    const rank = cs => cs.filter(c => c.ok).sort((a, b) => a.unrouted - b.unrouted || a.drcErrors - b.drcErrors || a.vias - b.vias || a.lengthMm - b.lengthMm);
    const candidates = await run(variants);
    let result = null;
    const judged = [];
    const referee = async ranked => {
        for (const c of ranked.slice(0, 2)) {
            result = await host('electronics.finishFrom', { record: started.record, candidate: c, judgeFirst: true });
            Object.assign(c, { kicad: { errors: result.layout?.kicad?.errors ?? null, first: (result.layout?.kicad?.firstErrors ?? []).slice(0, 3), verdict: result.verdict } });
            judged.push(c);
            if (result.verdict === 'pass')
                return true;
        }
        return false;
    };
    let passed = await referee(rank(candidates));
    const best = rank(candidates)[0];
    // Two layouts KiCad fails with the same errors fail on the circuit (a keep-out over its own part, a rule), not on
    // the layout: another round of layouts would fail the same way, and the agent fixes the circuit instead.
    const same = judged.length > 1 && judged[0].kicad.first.length > 0 && judged.every(c => JSON.stringify(c.kicad.first) === JSON.stringify(judged[0].kicad.first));
    if (same)
        say(`KiCad fails ${judged.length} layouts with the same errors: the circuit's to fix, not another layout's`);
    if (!passed && !same && n > 1 && best) {
        say(`no candidate passed KiCad: ${Math.ceil(n / 2)} more around candidate ${best.k}`);
        const more = await run(Array.from({ length: Math.ceil(n / 2) }, (_, i) => ({ k: n + i, seed: (best.seed ?? 1) + 100 + i, grid: best.grid })));
        candidates.push(...more);
        passed = await referee(rank(more));
    }
    if (!result)
        result = await host('electronics.finishFrom', { record: started.record, candidate: candidates[0] });
    return { ...result, candidates: candidates.map(({ open, failing, problems, ...c }) => c) };
}

/** `fn` over `items`, at most `limit` at once, in their order. */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
    return out;
}

/** The result record as the agent reads it: the verdicts and what fails, not every number. */
function summaryForAgent(r) {
    const lay = r.layout?.layout;
    // Why the board was not laid out: without it the answer reads "fail" with no error, and on dev the agent read
    // result.json and its own files eight turns in a row to find out.
    return { verdict: r.verdict, verdicts: r.verdicts, ...(r.board?.run === false ? { board: r.board.reason } : {}), errors: r.findings.filter(f => f.severity === 'error').map(f => `${f.check}: ${f.message}`).slice(0, 40), unrouted: (lay?.open ?? []).slice(0, 20), failing: (lay?.failing ?? []).slice(0, 20), kicad: r.layout?.kicad?.firstErrors ?? [], ...(r.candidates ? { candidates: r.candidates } : {}), result: 'result.json' };
}

/**
 * THE STEP: the proposal and the envelope into the folder, then the model agent (`chat`, ./model-agent.mjs) with the
 * brief and the tools, then the gates and the board; a round that fails sends its findings back as the next turn, up
 * to `rounds`. `edge` is where it runs (a computer's own folder when none is given). → { rounds, round?, result, usd }.
 */
export async function design({ proposal, envelope = null, folder, stem, chat, rounds = 4, say = () => { }, finishOptions = {}, capUsd = 30, turns = 120, minutes = 90, findings = null, edge = null }) {
    folder = path.resolve(folder);
    edge ??= (await import(COMPUTER_EDGE)).computerEdge({ root: folder });
    const fs = edge.folder;
    const deadline = edge.now() + minutes * 60_000;
    await fs.write(path.join(folder, 'proposal.json'), JSON.stringify(proposal, null, 2) + '\n');
    if (envelope)
        await fs.write(path.join(folder, 'envelope.json'), JSON.stringify(envelope, null, 2) + '\n');
    const state = { passed: null };
    const tools = engineerTools(folder, { edge, finishOptions, say, state });
    // The proposal and the envelope go in the task itself, which stays in the conversation: a file read is dropped after
    // it is answered (ELECTRONICS_DROP), and on dev (ej_85f1da9b3b714f9e9768) the agent read proposal.json again every
    // second turn, about half its turns.
    let text = `${engineerBrief({ folder: '.', envelope, stem })}\n\nproposal.json (you need not read it):\n${JSON.stringify(proposal)}${envelope ? `\n\nenvelope.json:\n${JSON.stringify(envelope)}` : ''}`, result = null, messages = null, usd = 0, used = 0;
    // Faults a later step found that only the board can fix (the body's review, the firmware's wake check): this round
    // continues from the circuit already here and fixes them, as one change request with the circuit in it. On dev the
    // fix round's agent read the circuit, then read it again once the read was dropped ("Need circuit file; read again").
    const stemNow = findings?.length ? await stemIn(fs, folder) : null;
    if (findings?.length) {
        const circuit = stemNow ? await fs.read(path.join(folder, `${stemNow}.circuit.ts`)).catch(() => null) : null;
        const request = { changeRequest: findings.map((f, i) => ({ id: f.id ?? `F${i + 1}`, finding: f.finding ?? f.message, ...(f.evidence ? { evidence: f.evidence } : {}), from: f.from ?? (String(f.evidence ?? '').startsWith('electronics/firmware') ? 'firmware' : 'body') })), keep: 'every part, pin and rule that is not named here', then: 'electronics_gate, then electronics_finish' };
        text = `${engineerBrief({ folder: '.', envelope, stem })}\n\nThe board in this folder was finished and passed. A later step found faults only the board can fix. Change only what they need (a part on another pin, another part, a value), keep the rest, and finish again. The change request (JSON):\n${JSON.stringify(request, null, 1)}${circuit ? `\n\n${stemNow}.circuit.ts as it is now (you need not read it):\n${circuit}` : ''}\n\nproposal.json (you need not read it):\n${JSON.stringify(proposal)}${envelope ? `\n\nenvelope.json:\n${JSON.stringify(envelope)}` : ''}`;
    }
    for (let round = 1; round <= rounds; round++) {
        say(`round ${round}: the agent's turn`);
        const turn = await runAgent({ chat, system: ELECTRONICS_SYSTEM, task: text, tools, messages, step: 'electronics', maxTurns: Math.max(1, turns - used), capUsd: Math.max(1, capUsd - usd), deadline, drop: ELECTRONICS_DROP, log: say, edge });
        messages = turn.messages;
        usd += turn.usd;
        used += turn.turns;
        if (turn.stopped !== 'answered')
            say(`the agent stopped at ${turn.stopped}`);
        // A step, so a replay takes the same branch (state.passed lives in this process only).
        result = await edge.step('electronics kept', () => state.passed);
        result ??= (await stemIn(fs, folder)) ? await customBoard({ folder, edge, finishOptions, say }) : null;
        if (result?.verdict === 'pass')
            return { round, result, usd, turns: used };
        if (usd >= capUsd)
            return { round, result, usd, turns: used, error: `the step's model spend reached its cap ($${capUsd}) before the board passed` };
        if (used >= turns)
            return { round, result, usd, turns: used, error: `the step's turn limit (${turns}) passed before the board passed` };
        if (edge.now() > deadline)
            return { round, result, usd, error: `the step's time limit (${minutes} min) passed before the board passed` };
        const lay = result?.layout?.layout;
        const failing = result ? [
            ...result.findings.filter(f => f.severity === 'error').map(f => `${f.check}: ${f.message}`),
            ...(lay?.open ?? []).map(u => `routed: ${u.net} ${u.from} to ${u.to}: ${u.reason}`),
            ...(lay?.failing ?? []).filter(c => (c.severity === 'error' || c.check === 'silkscreen') && c.check !== 'routed').map(c => `${c.check} (${c.count}): ${c.first.join('; ')}`),
            ...(result.layout?.kicad?.firstErrors ?? []).map(e => `KiCad: ${e}`),
            ...Object.entries(result.layout?.kicad?.violationTypes ?? {}).filter(([t]) => /:silk_(overlap|over_copper)$/.test(t)).map(([t, n]) => `KiCad silkscreen: ${n} x ${t.split(':')[1]} (kicad/drc.json)`),
            ...Object.entries(result.verdicts).filter(([, v]) => v === 'fail').map(([k]) => `${k}: failed (result.json)`),
        ] : ['there is no <Stem>.sch.tsx in the folder'];
        text = `The step ran the gates and the board. These fail; repair them in the circuit and finish again:\n- ${failing.slice(0, 40).join('\n- ')}`;
    }
    return { rounds, result, usd };
}

/** The agent's standing instructions; the task itself is the brief (engineerBrief). */
const ELECTRONICS_SYSTEM = 'You are an electronics engineer working in a folder through tools: read and write its files, look up KiCad\'s library and JLCPCB\'s parts, run the gates and the board. Paths are relative to the folder. Change a file with edit_file; write_file only a new file, a large one in parts (write_file, then edit_file). A long tool answer is dropped from the conversation after you answer it: note what you need from it (a footprint goes into the circuit file at once). Work until the gates and the board pass, or say exactly what blocks them.';
/** The answers the board's agent reads once: the gates, the board's record, the libraries and the files it read. */
const ELECTRONICS_DROP = ['electronics_gate', 'electronics_finish', 'electronics_part', 'electronics_parts', 'electronics_lcsc', 'kicad_library', 'read_file', 'list_files'];
