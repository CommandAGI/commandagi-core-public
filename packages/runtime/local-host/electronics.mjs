/**
 * THE ELECTRONICS ENGINEER (docs/eda-engineer.md): a product's proposal in, a manufacturable board out.
 *
 *   commandagi electronics part <Symbol Lib:Name | -> <Footprint Lib:Name> [--id NAME]   a KiCad land pattern as SDK code,
 *                                                                                      its pads named by the symbol's pins
 *   commandagi electronics parts <words> [--limit N]     JLCPCB's parts library: LCSC number, MPN, basic or extended,
 *                                                        stock and price breaks
 *   commandagi electronics lcsc <C…>                      one part of that library by its LCSC number
 *   commandagi electronics gate <folder>                  the circuit's gates: ERC, every proposal part built or
 *                                                        refused, the power budget, the firmware's pins, each part
 *                                                        against JLCPCB's library, the mechanical envelope
 *   commandagi electronics finish <folder> [--budget-minutes M] [--improve]
 *                                                        the board: placed, routed, KiCad's DRC, ERC and parity, the
 *                                                        fabrication set, the 3D model, the Gerbers read back; the
 *                                                        result record (result.json)
 *   commandagi electronics design <proposal.json> --out <folder> [--envelope E.json] [--model M] [--rounds N]
 *                                                        the whole step: a model agent (./model-agent.mjs, on your
 *                                                        OpenRouter account) writes the circuit, the gates send it back
 *                                                        until they pass, then finish
 *
 * The folder holds the step's files: proposal.json and envelope.json (its inputs), decisions.json (the agent's: the
 * microcontroller, what it left to others or refused and why, its open questions), `<Stem>.circuit.ts` and
 * `<Stem>.sch.tsx` (the circuit in code), then `<Stem>.pcb.tsx` and `<Stem>.pretty/` (the board), kicad/ (KiCad's
 * project and verdict), fab/ (what a board house takes), renders/ and result.json.
 *
 * The model designs; nothing here reads its words. Every gate is arithmetic or a rule over what the circuit declares
 * (packages/domain/world/electronics.js), and KiCad referees the board.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { antennaCheck, antennaZone, COURTYARD_MARGIN, coverage, envelopeCheck, firmwarePins, footprintCode, jlcpcbFees, kicadFootprint, partsCost, ownCourtyard, powerBudget, sourcingVerdict } from '../../domain/world/electronics.js';
import { parseSexpr, q, stringifySexpr } from '../../domain/world/sexpr.js';
import { readKicadSymbol } from '../../domain/world/kicad-refs.js';
import { zipFilesCompressed } from '../../domain/world/zip.js';
import { evaluateCodePart } from './code.mjs';
import { circuitTools } from './circuit-tools.mjs';
import { fetchKicadModels, kicadFolders, kicadSource } from './kicad-library.mjs';
import { personChat } from './model-agent.mjs';
import { design } from './electronics-agent.mjs';
export { design, engineerBrief, engineerTools } from './electronics-agent.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const print = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n');
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

// ── JLCPCB's parts library ──────────────────────────────────────────────────────────────────────────────────

/** The search JLCPCB's parts page calls (jlcpcb.com/parts): no key, the library's own fields. */
export const JLCPCB_PARTS = 'https://jlcpcb.com/api/overseas-pcb-order/v1/shoppingCart/smtGood/selectSmtComponentList';

/** One row of JLCPCB's library as the gates read it. `library`: basic, preferred (an extended part with no loading fee) or extended. */
export function jlcRow(x) {
    const library = x.componentLibraryType === 'base' ? 'basic' : x.preferredComponentFlag ? 'preferred' : x.componentLibraryType === 'expand' ? 'extended' : String(x.componentLibraryType ?? 'unknown');
    return {
        lcsc: x.componentCode, model: x.componentModelEn, brand: x.componentBrandEn, package: x.componentSpecificationEn, library,
        stock: Number(x.stockCount ?? 0), description: x.describe ?? '', datasheet: x.dataManualUrl || null,
        prices: (x.componentPrices ?? []).map(p => ({ quantity: Number(p.startNumber), unitPrice: Number(p.productPrice) })).sort((a, b) => a.quantity - b.quantity),
        url: x.urlSuffix ? `https://jlcpcb.com/partdetail/${x.urlSuffix}` : null,
    };
}

/** JLCPCB's parts library: `search(words)` and `byLcsc(code)`, each answer kept for the process. */
export function jlcParts({ fetch: doFetch = globalThis.fetch } = {}) {
    const seen = new Map();
    const ask = async (keyword, pageSize) => {
        const key = `${keyword}\u0000${pageSize}`;
        if (!seen.has(key))
            seen.set(key, (async () => {
                // A refused or dropped read is asked again, three times in all, a little later each time; the
                // library answers many reads at once with a dropped connection.
                let r;
                for (let attempt = 1; ; attempt++) {
                    try {
                        r = await doFetch(JLCPCB_PARTS, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (CommandAGI electronics engineer)' }, body: JSON.stringify({ keyword, currentPage: 1, pageSize, searchSource: 'search' }) });
                        if (r.ok || attempt >= 3)
                            break;
                    }
                    catch (e) {
                        if (attempt >= 3)
                            throw e;
                    }
                    await new Promise(res => setTimeout(res, 1500 * attempt));
                }
                if (!r.ok)
                    throw Error(`JLCPCB's parts library answered HTTP ${r.status} for ${JSON.stringify(keyword)}`);
                const body = await r.json();
                if (body.code !== 200)
                    throw Error(`JLCPCB's parts library refused ${JSON.stringify(keyword)}: ${body.message ?? body.code}`);
                return (body.data?.componentPageInfo?.list ?? []).map(jlcRow);
            })());
        return seen.get(key).catch(e => { seen.delete(key); throw e; });
    };
    return {
        search: (words, limit = 10) => ask(String(words), Math.min(Math.max(1, limit), 50)),
        async byLcsc(code) {
            const rows = await ask(String(code).toUpperCase(), 5);
            return rows.find(r => r.lcsc === String(code).toUpperCase()) ?? null;
        },
    };
}

// ── a KiCad land pattern as SDK code ────────────────────────────────────────────────────────────────────────

/**
 * A footprint of KiCad's library as the SDK's `Footprint` literal, each pad named by the symbol's pin of its number:
 * what a circuit in code declares (`component({ footprint })`). A courtyard more than three times the body's area
 * (a module's antenna keep-out drawn as its courtyard) is not the part's: the body's box with 0.25 mm is, and the
 * drawn one comes back as `keepout`, for the circuit to declare as a keep-out where it places the part.
 */
export async function partCode({ symbol, footprint, id }, source = kicadSource()) {
    const ref = String(footprint);
    const [library, name] = ref.split(':');
    if (!library || !name)
        throw Error(`the footprint is named Library:Name (Package_TO_SOT_SMD:SOT-23-5), not ${JSON.stringify(ref)}`);
    const bytes = await source.read(`footprints/${library}.pretty/${name}.kicad_mod`);
    if (!bytes)
        throw Error(`KiCad's library has no footprint ${ref} (${source.where('footprint')}): find one with \`commandagi kicad footprint <words>\``);
    const sym = symbol && symbol !== '-' ? await readKicadSymbol(symbol, source) : null;
    const names = Object.fromEntries((sym?.pins ?? []).map(p => [p.number, p.name]));
    const read = kicadFootprint(new TextDecoder().decode(bytes), { names }, parseSexpr);
    const fp = { ...read.footprint, name: ref };
    // The part's own extent: its body and its copper. A courtyard more than 2 mm past it on a side is a keep-out
    // drawn as a courtyard (a module's antenna area), not the room the part takes: the code's courtyard is the part's
    // own (`ownCourtyard`, the one the antenna gate keeps its keep-out clear of).
    const own = ownCourtyard(read);
    let keepout = null;
    if (own && fp.courtyard) {
        const [c0, c1] = fp.courtyard, m = COURTYARD_MARGIN;
        if (own[0].x + m - c0.x > 2 || own[0].y + m - c0.y > 2 || c1.x - own[1].x + m > 2 || c1.y - own[1].y + m > 2) {
            keepout = fp.courtyard;
            fp.courtyard = own;
        }
    }
    const padNumbers = new Set(fp.pads.map(p => p.number).filter(Boolean));
    const pinsWithoutPad = (sym?.pins ?? []).filter(p => !padNumbers.has(p.number)).map(p => `${p.number} ${p.name}`);
    const padsWithoutPin = sym ? [...padNumbers].filter(n => !names[n]) : [];
    const ident = String(id ?? name).replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1');
    return {
        footprint: ref, ...(sym ? { symbol: sym.ref, pins: sym.pins } : {}), pads: fp.pads.length,
        ...(keepout ? { keepout, keepoutWhy: 'KiCad draws this footprint\'s courtyard round a keep-out (a module\'s antenna area): the code\'s courtyard is the body; declare the keep-out with constraint("keepout", …) where the part sits' } : {}),
        ...(pinsWithoutPad.length ? { pinsWithoutPad } : {}), ...(padsWithoutPin.length ? { padsWithoutPin } : {}),
        models: read.models, code: footprintCode(ident, fp),
    };
}

// ── the circuit as the gates read it ────────────────────────────────────────────────────────────────────────

/** The one schematic of a folder: `<Stem>.sch.tsx`. */
export function stemOf(folder) {
    const sch = readdirSync(folder).filter(n => /\.sch\.tsx$/.test(n));
    if (sch.length !== 1)
        throw Error(`${folder} holds ${sch.length} schematics (${sch.join(', ') || 'none'}): the engineer's folder holds one, <Stem>.sch.tsx`);
    return sch[0].replace(/\.sch\.tsx$/, '');
}

/** A KiCad property form in the IR's own s-expression nodes → [name, value]. */
const propertyOf = form => {
    const items = form?.items ?? [];
    return items[0]?.v === 'property' ? [String(items[1]?.v ?? ''), String(items[2]?.v ?? '')] : null;
};

/** The parts the schematic's code declares: ref, value, footprint, pins with pads, place, attributes and fields. */
export async function circuitParts(folder, stem) {
    const read = p => readFile(path.join(folder, p), 'utf8');
    const out = await evaluateCodePart({ rel: `${stem}.sch.tsx`, read, folder });
    // The schematic's run, and each code part's run inside it.
    const runs = [];
    const walk = list => { for (const r of list ?? []) { runs.push(r); walk(r.nested); } };
    walk(out.runs);
    const errors = runs.filter(r => r.error).map(r => `${r.source}: ${r.error}`);
    if (errors.length)
        return { errors, parts: [], board: null };
    const parts = [];
    let board = null;
    for (const run of runs)
        for (const node of Object.values(run.graph?.nodes ?? {})) {
            if (node.type === 'eda.board' && run.source !== `${stem}.sch.tsx`)
                board = node.inputs;
            if (!String(node.type).startsWith('eda.part.'))
                continue;
            const i = node.inputs;
            parts.push({
                ref: i.ref, value: i.value ?? '', footprint: i.footprint ?? '', attr: i.attr ?? [], placement: i.placement ?? null,
                pins: (i.pins ?? []).map(p => ({ number: p.number, name: p.name, pad: p.pad })),
                fields: Object.fromEntries((i.foreign ?? []).map(propertyOf).filter(Boolean)),
                courtyard: i.boardArtwork?.graphics?.find(g => g.id === 'courtyard')?.points ?? null,
            });
        }
    return { errors, parts, board };
}

/** Where a part's courtyard (else its pads) reaches on the board: its box, turned and placed. */
function placedBox(part) {
    const at = part.placement;
    const pts = part.courtyard ?? part.pins.filter(p => p.pad).flatMap(p => [{ x: p.pad.at.x - p.pad.size.w / 2, y: p.pad.at.y - p.pad.size.h / 2 }, { x: p.pad.at.x + p.pad.size.w / 2, y: p.pad.at.y + p.pad.size.h / 2 }]);
    if (!at || !pts.length)
        return null;
    const r = ((at.rot ?? 0) * Math.PI) / 180, flip = at.side === 'bottom' ? -1 : 1;
    // KiCad turns a footprint counter-clockwise on the screen, y down: x' = x cos + y sin, y' = -x sin + y cos.
    const turned = pts.map(p => ({ x: at.x + p.x * flip * Math.cos(r) + p.y * Math.sin(r), y: at.y - p.x * flip * Math.sin(r) + p.y * Math.cos(r) }));
    const xs = turned.map(p => p.x), ys = turned.map(p => p.y);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** The board's size and origin from its outline, the mounting holes and each placed part's box (the envelope's input). */
export function boardFacts(board, parts) {
    const pts = (board?.boardArtwork?.graphics ?? []).flatMap(g => g.points ?? []);
    if (!pts.length)
        return null;
    const x0 = Math.min(...pts.map(p => p.x)), y0 = Math.min(...pts.map(p => p.y));
    const width = Math.max(...pts.map(p => p.x)) - x0, height = Math.max(...pts.map(p => p.y)) - y0;
    const holes = parts.filter(p => p.placement && /^MountingHole/i.test(p.footprint)).map(p => {
        const hole = p.pins.find(q => q.pad?.drill);
        return { ref: p.ref, x: p.placement.x - x0, y: p.placement.y - y0, drill: hole?.pad.drill.w ?? 0 };
    });
    const placed = parts.filter(p => p.placement).map(p => {
        const b = placedBox(p);
        return { ref: p.ref, ...(p.fields?.For ? { for: p.fields.For } : {}), x: p.placement.x - x0, y: p.placement.y - y0, ...(b ? { box: { x0: b.x0 - x0, y0: b.y0 - y0, x1: b.x1 - x0, y1: b.y1 - y0 } } : {}) };
    });
    return { origin: { x: x0, y: y0 }, width, height, layers: (board.layers ?? []).filter(l => /\.Cu$/.test(l.name)).length, thickness: board.thicknessMm ?? null, holes, parts: placed };
}

/** For the envelope's edges: each part's mark on an edge is the side of its box nearest that edge. */
function edgeMarks(facts, edges = {}) {
    return facts.parts.map(p => {
        const edge = edges[p.ref] ?? (p.for ? edges[p.for] : undefined);
        if (!edge || !p.box)
            return p;
        const mark = { top: { x: p.x, y: p.box.y0 }, bottom: { x: p.x, y: p.box.y1 }, left: { x: p.box.x0, y: p.y }, right: { x: p.box.x1, y: p.y } }[edge];
        return { ...p, ...(mark ? { edge: { x: mark.x, y: Math.max(0, Math.min(facts.height, mark.y)) } } : {}) };
    }).map(p => (p.edge ? { ...p, edge: { x: Math.max(0, Math.min(facts.width, p.edge.x)), y: p.edge.y } } : p));
}

const readJson = async (file, fallback) => {
    if (!existsSync(file))
        return fallback;
    try {
        return JSON.parse(await readFile(file, 'utf8'));
    }
    catch (e) {
        throw Error(`${path.basename(file)} is not JSON: ${e.message}`);
    }
};

/** The parts that a house assembles: not a hole, a test pad or a part the circuit keeps out of its BOM. */
const assembled = p => !(p.attr.includes('exclude_from_bom') || p.attr.includes('board_only')) && p.pins.some(q => q.pad && q.pad.type !== 'np_thru_hole');

/**
 * THE GATES of a folder's circuit (docs/eda-engineer.md § the gates). → { verdict: "pass" | "fail", stem, checks,
 * findings }: each finding has its check, severity, rule and message; an error fails the gate.
 */
export async function gate(folder, { parts: catalogue = jlcParts(), batch = 100, kicad = kicadSource() } = {}) {
    folder = path.resolve(folder);
    const stem = stemOf(folder);
    const proposal = await readJson(path.join(folder, 'proposal.json'), null);
    const envelope = await readJson(path.join(folder, 'envelope.json'), {});
    const decisions = await readJson(path.join(folder, 'decisions.json'), null);
    const findings = [];
    const add = (check, list) => findings.push(...list.map(f => ({ check, ...f })));
    const checks = {};
    if (!proposal)
        add('inputs', [{ severity: 'error', rule: 'proposal', message: 'proposal.json is not in the folder: the step starts from the maker API\'s proposal', refs: [] }]);
    if (!decisions)
        add('inputs', [{ severity: 'error', rule: 'decisions', message: 'decisions.json is not in the folder: { "mcu": "<ref>", "offBoard": [{ "part", "why" }], "refusals": [{ "part", "intent", "why" }], "openQuestions": [] }', refs: [] }]);
    const circuit = await circuitParts(folder, stem);
    checks.circuit = { runs: circuit.errors.length === 0, parts: circuit.parts.length, errors: circuit.errors };
    if (circuit.errors.length) {
        add('circuit', circuit.errors.map(message => ({ severity: 'error', rule: 'run', message, refs: [] })));
        return { verdict: 'fail', stem, checks, findings };
    }
    const { parts } = circuit;
    // ERC and the netlist, as the editor and `commandagi check` have them.
    const run = await circuitTools({ base: folder, rel: `${stem}.sch.tsx` });
    const erc = await run('sch_erc', {});
    const ercFindings = (erc.findings ?? erc.violations ?? []);
    const ercErrors = erc.error ? [{ severity: 'error', rule: 'erc', message: String(erc.error), refs: [] }]
        : ercFindings.filter(f => (f.severity ?? 'error') === 'error').map(f => ({ severity: 'error', rule: f.rule ?? f.kind ?? 'erc', message: f.message, refs: f.refs ?? [] }));
    add('erc', ercErrors);
    add('erc', ercFindings.filter(f => f.severity === 'warning').map(f => ({ severity: 'warning', rule: f.rule ?? 'erc', message: f.message, refs: f.refs ?? [] })));
    checks.erc = { errors: ercErrors.length, warnings: ercFindings.filter(f => f.severity === 'warning').length };
    const netlist = await run('sch_netlist', {});
    const nets = Object.fromEntries((netlist.nets ?? []).map(n => [n.name, n.terminals.map(t => ({ ref: t.ref, pin: t.pin, ...(t.pinName ? { name: t.pinName } : {}) }))]));
    // Every proposal part built, left to another engineer, or refused with a why.
    const cov = coverage(proposal ?? { parts: [] }, parts, decisions ?? {});
    add('coverage', cov.findings);
    checks.coverage = cov.parts;
    // The power budget.
    const power = powerBudget(parts);
    add('power', power.findings);
    checks.power = { rails: power.rails, battery: power.battery };
    // The firmware's pins.
    const mcu = decisions?.mcu;
    if (!mcu || !parts.some(p => p.ref === mcu))
        add('pins', [{ severity: 'error', rule: 'mcu', message: `decisions.json names the microcontroller as "mcu" (its ref); ${mcu ? `${mcu} is no part of the circuit` : 'it names none'}`, refs: [] }]);
    else {
        const pinTable = await run('sch_pins', { part: mcu });
        const byRef = Object.fromEntries(parts.map(p => [p.ref, { value: p.value, fields: p.fields }]));
        const pins = firmwarePins({ mcu, pins: pinTable.pins ?? [], nets, parts: byRef });
        add('pins', pins.findings);
        checks.pins = { mcu: pins.mcu, chip: pins.chip, value: pins.value, pins: pins.pins };
    }
    // Each part against JLCPCB's library.
    const lines = [];
    const sourcing = [];
    const byLcsc = new Map();
    for (const p of parts.filter(assembled)) {
        const lcsc = (p.fields['LCSC Part'] ?? '').trim();
        if (!lcsc) {
            sourcing.push({ ref: p.ref, value: p.value, verdict: 'error', message: `${p.ref} (${p.value}) has no LCSC number: JLCPCB cannot place it. Name one (suppliers: [{ name: "LCSC", sku }]), or keep the part out of the BOM (a test pad, a hole)` });
            continue;
        }
        byLcsc.set(lcsc, [...(byLcsc.get(lcsc) ?? []), p]);
    }
    for (const [lcsc, group] of byLcsc) {
        let found = null, failed = null;
        try {
            found = await catalogue.byLcsc(lcsc);
        }
        catch (e) {
            failed = e.message;
        }
        if (failed) {
            sourcing.push({ ref: group.map(p => p.ref).join(','), lcsc, verdict: 'unknown', message: `${lcsc}: the library was not reached (${failed})` });
            continue;
        }
        // One LCSC number is one part: each MPN the circuit gives it is held to the library's (a part that names none
        // takes the number's). The stock is for every part of the number.
        const byMpn = new Map();
        for (const p of group)
            byMpn.set(p.fields.MPN ?? '', [...(byMpn.get(p.fields.MPN ?? '') ?? []), p]);
        for (const [mpn, refs] of byMpn) {
            const v = sourcingVerdict({ ref: refs.map(p => p.ref).join(','), value: refs[0].value, lcsc, ...(mpn ? { mpn } : {}), quantity: group.length }, found, { batch });
            sourcing.push({ ...v, quantity: refs.length });
        }
        lines.push({ ref: group.map(p => p.ref).join(','), quantity: group.length, prices: found?.prices ?? [] });
    }
    add('sourcing', sourcing.filter(s => s.verdict !== 'ok').map(s => ({ severity: s.verdict === 'error' ? 'error' : 'warning', rule: s.verdict === 'error' ? 'part' : 'unreached', message: s.message, refs: String(s.ref ?? '').split(',').filter(Boolean) })));
    checks.sourcing = { batch, parts: sourcing, cost: partsCost(lines, [1, 10, 100]) };
    // The board in its envelope.
    const facts = boardFacts(circuit.board, parts);
    if (!facts)
        add('envelope', [{ severity: 'error', rule: 'board', message: 'the circuit declares no board(): its outline and copper layers', refs: [] }]);
    else {
        const env = envelopeCheck({ ...facts, parts: edgeMarks(facts, envelope.edges) }, envelope);
        add('envelope', env.findings);
        checks.envelope = { width: facts.width, height: facts.height, layers: facts.layers, holes: facts.holes };
        // Each module with a PCB antenna: at the board's edge, the envelope's antenna edge, the keep-out kept clear.
        const copper = (circuit.board.layers ?? []).filter(l => /\.Cu$/.test(l.name)).map(l => l.name);
        const keepouts = (circuit.board.constraints ?? []).filter(c => c.constraint === 'keepout');
        // The board's code (`.pcb.tsx`) holds one constraint of a tag and a name: a second is dropped from the board
        // (Sip Waterer on dev, 2026-11-13: one of two keep-outs called "U1 antenna" was never on it).
        const named = new Map();
        for (const c of circuit.board.constraints ?? [])
            if (typeof c.name === 'string')
                named.set(`${c.constraint}\u0000${c.name}`, (named.get(`${c.constraint}\u0000${c.name}`) ?? 0) + 1);
        add('circuit', [...named].filter(([, n]) => n > 1).map(([key, n]) => { const [tag, name] = key.split('\u0000'); return { severity: 'error', rule: 'constraint-name', message: `${n} constraint("${tag}", …) are called "${name}": the board holds one of a name, so give each its own name`, refs: [] }; }));
        const antennas = [];
        for (const p of parts.filter(q => /^RF_Module:/.test(q.footprint))) {
            const [library, name] = p.footprint.split(':');
            const bytes = await kicad.read(`footprints/${library}.pretty/${name}.kicad_mod`).catch(() => null);
            const zone = bytes ? antennaZone(kicadFootprint(new TextDecoder().decode(bytes), {}, parseSexpr)) : null;
            if (!zone)
                continue;
            const r = antennaCheck({ module: { ref: p.ref, zone, at: p.placement, courtyard: p.courtyard ? placedBox(p) : null }, board: { width: facts.width, height: facts.height, origin: facts.origin, copper }, keepouts, edge: envelope.antenna ?? null });
            add('antenna', r.findings);
            antennas.push({ ref: p.ref, footprint: p.footprint, edge: r.side ?? null, gapMm: r.gap ?? null, keepout: (r.rects ?? []).map(q => [q.x0, q.y0, q.x1, q.y1].map(v => Math.round(v * 100) / 100)) });
        }
        if (envelope.antenna && !antennas.length)
            add('antenna', [{ severity: 'warning', rule: 'antenna-none', message: `the envelope gives the antenna the ${envelope.antenna} edge, and the board has no module with a PCB antenna`, refs: [] }]);
        checks.antenna = antennas;
        // JLCPCB's fees for 1, 10 and 100 boards, apart from the parts.
        const libraryOf = new Map(sourcing.filter(v => v.lcsc).map(v => [v.lcsc, v.library]));
        const placed = parts.filter(assembled).filter(p => (p.fields['LCSC Part'] ?? '').trim()).map(p => ({
            ref: p.ref, lcsc: p.fields['LCSC Part'].trim(), library: libraryOf.get(p.fields['LCSC Part'].trim()) ?? 'extended', footprint: p.footprint,
            smdJoints: p.pins.filter(q => q.pad?.type === 'smd' && q.pad.layers.some(l => /Cu$/.test(l))).length,
            thtJoints: p.pins.filter(q => q.pad?.type === 'thru_hole').length,
        }));
        checks.fabrication = [1, 10, 100].map(boards => jlcpcbFees({ boards, layers: facts.layers, widthMm: facts.width, heightMm: facts.height, parts: placed }));
    }
    return { verdict: findings.some(f => f.severity === 'error') ? 'fail' : 'pass', stem, checks, findings };
}

// ── the board ───────────────────────────────────────────────────────────────────────────────────────────────

const execOut = (cmd, args, opts = {}) => new Promise(resolve => execFile(cmd, args, { maxBuffer: 256 << 20, ...opts }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })));
const kicadCli = env => env.COMMANDAGI_KICAD_CLI || ['/usr/bin/kicad-cli', '/usr/local/bin/kicad-cli'].find(p => existsSync(p)) || null;

/**
 * Each footprint the board's library holds as the circuit declared it (pads and courtyard only) gains what KiCad's
 * own footprint of that name draws: its silkscreen and fabrication artwork and its 3D model, when KiCad's has the
 * same lands (each pin's pad by number, place, size and shape; a number of several pads, as a ground pad's thermal
 * vias, shares one). The pads and the courtyard stay the circuit's. → the names enriched.
 */
export async function withKicadArtwork(prettyDir, refs, source = kicadSource()) {
    const done = [];
    // A library file is named for its footprint without the library's nickname: the circuit's ref says whose it is.
    const libraryOf = new Map([...refs].filter(r => r.includes(':')).map(r => [r.slice(r.indexOf(':') + 1), r.slice(0, r.indexOf(':'))]));
    const layer = c => String(c.find(k => Array.isArray(k) && k[0] === 'layer')?.[1] ?? '');
    const drawing = c => Array.isArray(c) && /^fp_(line|rect|poly|circle|arc)$/.test(c[0]) && /^[FB]\.(SilkS|Fab)$/.test(layer(c));
    const fieldText = c => Array.isArray(c) && ((c[0] === 'property' && ['Reference', 'Value'].includes(String(c[1]))) || (c[0] === 'fp_text' && ['reference', 'value'].includes(String(c[1]))));
    for (const file of (await readdir(prettyDir)).filter(f => f.endsWith('.kicad_mod'))) {
        const ours = parseSexpr(await readFile(path.join(prettyDir, file), 'utf8'));
        const fpName = file.replace(/\.kicad_mod$/, ''), library = libraryOf.get(fpName);
        const bytes = library ? await source.read(`footprints/${library}.pretty/${fpName}.kicad_mod`).catch(() => null) : null;
        const theirs = bytes ? parseSexpr(new TextDecoder().decode(bytes)) : null;
        const padKey = p => {
            const kid = tag => p.find(c => Array.isArray(c) && c[0] === tag) ?? [];
            return [String(p[1]), String(p[3]), ...kid('at').slice(1, 3).map(v => Number(String(v)).toFixed(3)), ...kid('size').slice(1, 3).map(v => Number(String(v)).toFixed(3))].join(' ');
        };
        // The same part: every pin's land where KiCad has it. A number with one pad is held to KiCad's pad; a number
        // with several (a module's ground pad and its thermal vias, which a design may thin out for its fab's drill)
        // needs one pad in common; a pad of no number (a paste window) is the design's.
        const byNumber = list => {
            const m = new Map();
            for (const c of list.filter(c => Array.isArray(c) && c[0] === 'pad' && String(c[1]) !== ''))
                m.set(String(c[1]), [...(m.get(String(c[1])) ?? []), padKey(c)]);
            return m;
        };
        const a = byNumber(ours), b = theirs ? byNumber(theirs) : new Map();
        const same = !!theirs && a.size === b.size && [...a].every(([n, keys]) => {
            const other = b.get(n);
            if (!other)
                return false;
            return keys.length === 1 && other.length === 1 ? keys[0] === other[0] : keys.some(k => other.includes(k));
        });
        // Every footprint gets its reference on the silkscreen and its value on the fabrication layer, so the layout's
        // silkscreen pass sees and moves the reference: a footprint with none was given one by KiCad at its origin, over
        // its own pads, and our check never saw it. KiCad's own texts where KiCad has the footprint, else KiCad's style.
        const own = ours.filter(fieldText);
        const silkRef = own.some(c => /SilkS$/.test(layer(c)) && /^reference$/i.test(String(c[1])));
        const texts = theirs?.filter(fieldText).length ? theirs.filter(fieldText) : silkRef ? own : [
            ['property', q('Reference'), q('REF**'), ['at', '0', '0', '0'], ['layer', q('F.SilkS')], ['effects', ['font', ['size', '1', '1'], ['thickness', '0.15']]]],
            ['property', q('Value'), q(fpName), ['at', '0', '0', '0'], ['layer', q('F.Fab')], ['effects', ['font', ['size', '1', '1'], ['thickness', '0.15']]]],
        ];
        // A part too small to carry its label beside it (a chip passive, a test pad: two pads or fewer, a courtyard under
        // 7 mm², an 0805 and smaller) has its reference on the fabrication layer, the assembly drawing, as a dense board's are: on the
        // silkscreen its label had no free place on the boards of 2026-11-08, and sat on pads and other labels.
        const copperPads = ours.filter(c => Array.isArray(c) && c[0] === 'pad' && String(c[1]) !== '' && (c.find(k => Array.isArray(k) && k[0] === 'layers') ?? []).slice(1).some(l => /Cu$/.test(String(l))));
        const crt = ours.filter(c => Array.isArray(c) && /^fp_(line|rect|poly)$/.test(c[0]) && /CrtYd$/.test(layer(c))).flatMap(c => ['start', 'end'].map(t => c.find(k => Array.isArray(k) && k[0] === t)).filter(Boolean)).map(xy => ({ x: Number(String(xy[1])), y: Number(String(xy[2])) }));
        const area = crt.length ? (Math.max(...crt.map(p => p.x)) - Math.min(...crt.map(p => p.x))) * (Math.max(...crt.map(p => p.y)) - Math.min(...crt.map(p => p.y))) : 0;
        const small = new Set(copperPads.map(c => String(c[1]))).size <= 2 && area > 0 && area < 7;
        if (small)
            for (const t of texts)
                if (/^reference$/i.test(String(t[1])))
                    for (let i = 0; i < t.length; i++)
                        if (Array.isArray(t[i]) && t[i][0] === 'layer')
                            t[i] = ['layer', q('F.Fab')];
        const art = same ? theirs.filter(drawing) : ours.filter(drawing);
        const models = same ? theirs.filter(c => Array.isArray(c) && c[0] === 'model') : ours.filter(c => Array.isArray(c) && c[0] === 'model');
        const kept = ours.filter(c => !(Array.isArray(c) && (c[0] === 'model' || fieldText(c) || drawing(c))));
        await writeFile(path.join(prettyDir, file), `${stringifySexpr([...kept, ...texts, ...art, ...models])}\n`);
        if (same)
            done.push(`${library}:${fpName}`);
    }
    return done;
}

/** A child process of the repository's scripts, its output kept; it runs at the lowest priority this machine gives. */
function script(args, { cwd = ROOT, env = process.env } = {}) {
    return new Promise(resolve => {
        const child = spawn('nice', ['-n', '10', process.execPath, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        child.stdout.on('data', d => { stdout += d; });
        child.stderr.on('data', d => { stderr += d; });
        child.on('close', code => resolve({ code, stdout, stderr }));
    });
}

/**
 * A routing run: one at a time on this computer (the machine's `route` slot, scripts/testing/bounded.mjs), killed at
 * `seconds`. A full slot is waited for, up to 30 minutes, and the wait is said.
 */
async function heavy(args, { env, say = () => { }, seconds = 600 } = {}) {
    const bounded = path.join(ROOT, 'scripts/testing/bounded.mjs');
    if (!existsSync(bounded))
        return script(args, { env });
    for (const until = Date.now() + 30 * 60000; ;) {
        const r = await script([bounded, '--slot', 'route', '--seconds', String(seconds), '--', process.execPath, ...args], { env });
        if (r.code !== 3 || !/slot route is full/.test(r.stderr) || Date.now() > until)
            return r;
        say('the route slot is held by another run: waiting');
        await new Promise(res => setTimeout(res, 15000));
    }
}

/** The Gerber readback: each of our Gerbers and KiCad's own plot of the same board, rendered and compared (Python, pygerber). */
async function gerberReadback({ ours, kicad, out, env }) {
    const python = env.COMMANDAGI_GERBER_PYTHON || 'python3';
    const probe = await execOut(python, ['-c', 'import pygerber, PIL; print(pygerber.__version__)']);
    if (probe.code !== 0)
        return { run: false, reason: `pygerber is not importable by ${python} (pip install pygerber; or name a Python with it in COMMANDAGI_GERBER_PYTHON)` };
    const r = await execOut(python, ['-I', fileURLToPath(new URL('./electronics-gerbers.py', import.meta.url)), ours, kicad, out]);
    if (r.code !== 0)
        return { run: true, error: (r.stderr || r.stdout).slice(-2000) };
    return { run: true, viewer: `pygerber ${probe.stdout.trim()}`, ...JSON.parse(r.stdout) };
}

/**
 * THE BOARD AND ITS FILES (docs/eda-engineer.md § finish): the board started from the circuit (its constraints too),
 * the library footprints' artwork and 3D models, the layout loop, KiCad's DRC with parity and ERC, the fabrication
 * set (Gerbers and drill zipped, JLCPCB's BOM and CPL, PCBWay's BOM), the 3D model (STEP and GLB), renders, the
 * Gerbers read back by a viewer and compared with KiCad's own plot, and result.json. Writes only in the folder.
 */
export async function finish(folder, options = {}) {
    const started = await boardStart(folder, options);
    if (!started.ready)
        return started.result;
    const candidate = await layoutCandidate(folder, { ...options, k: 0 });
    return finishFrom(folder, { ...options, record: started.record, candidate });
}

/** The result record of `record` into result.json. → the record as summarized. */
async function writeResult(folder, record) {
    await writeFile(path.join(folder, 'result.json'), JSON.stringify(summarize(record, folder), null, 2) + '\n');
    return summarize(record, folder);
}

/**
 * The board's start (docs/next/serverless.md § B, `custom_board`): the circuit's gates, the board started from the
 * circuit and the library footprints' artwork. → { ready, record } to lay it out from, or { ready: false, result }
 * when it cannot be (result.json written).
 */
export async function boardStart(folder, { env = process.env, parts: catalogue, say = () => { } } = {}) {
    folder = path.resolve(folder);
    const stem = stemOf(folder);
    say(`gate ${stem}`);
    const gated = await gate(folder, { ...(catalogue ? { parts: catalogue } : {}), kicad: kicadSource({ env }) });
    const record = { stem, at: new Date().toISOString(), startedAt: Date.now(), gate: { verdict: gated.verdict, findings: gated.findings }, checks: gated.checks };
    if (gated.verdict !== 'pass') {
        record.board = { run: false, reason: 'the circuit does not pass its gates: the board is not laid out from it' };
        return { ready: false, result: await writeResult(folder, record) };
    }
    // The board is the circuit's: started again from it each time.
    const board = path.join(folder, `${stem}.pcb.tsx`);
    await rm(board, { force: true });
    await rm(path.join(folder, `${stem}.pretty`), { recursive: true, force: true });
    await rm(path.join(folder, 'runs', 'candidates'), { recursive: true, force: true });
    say(`board ${stem}.pcb.tsx`);
    const begun = await script(['scripts/workbench/pcb-layout.mjs', 'board', path.join(folder, `${stem}.sch.tsx`)], { env });
    if (begun.code !== 0) {
        record.board = { run: false, reason: `the board was not started: ${(begun.stderr || begun.stdout).slice(-1500)}` };
        return { ready: false, result: await writeResult(folder, record) };
    }
    const { parts: declared } = await circuitParts(folder, stem);
    record.enrichedFootprints = await withKicadArtwork(path.join(folder, `${stem}.pretty`), new Set(declared.map(p => p.footprint)), kicadSource({ env }));
    return { ready: true, record };
}

/**
 * The errors of our DRC that KiCad's DRC also fails: the design rules (`drcErrors`), and the keep-outs and courtyards
 * of our layout checks (KiCad's `items_not_allowed`, `courtyards_overlap`). A candidate and the board's `drc` verdict
 * count them all, so a board our DRC passes is not one KiCad fails on these (Sip Waterer on dev, 2026-11-13: a keep-out
 * over the module's own courtyard, `keepout` 1 in every candidate, `drc` pass, and KiCad's DRC failed each).
 */
const KICAD_ALSO = new Set(['keepout', 'courtyard']);
const ruleErrors = ours => ours.drcErrors + ours.checks.filter(c => !c.pass && c.severity === 'error' && KICAD_ALSO.has(c.check)).reduce((n, c) => n + c.count, 0);

/**
 * One place-and-route candidate of the board (`custom_board`'s fan-out): our layout loop with these parameters, into
 * runs/candidates/<k>/, scored by our own DRC; KiCad is not run on it (it judges only the best, `finishFrom`).
 * → { k, ok, seed, grid, complete, unrouted, drcErrors, vias, lengthMm, score, seconds, open, failing, problems }.
 */
export async function layoutCandidate(folder, { k = 0, seed = null, grid = null, budgetMinutes = 4, improve = false, env = process.env, say = () => { } } = {}) {
    folder = path.resolve(folder);
    const stem = stemOf(folder);
    const out = path.join(folder, 'runs', 'candidates', String(k));
    await rm(out, { recursive: true, force: true });
    say(`layout candidate ${k} (${budgetMinutes} min${seed != null ? `, seed ${seed}` : ''}${grid != null ? `, grid ${grid} mm` : ''}${improve ? ', improve' : ''})`);
    const laid = await heavy(['scripts/workbench/pcb-layout.mjs', 'layout', path.join(folder, `${stem}.pcb.tsx`), '--out', out, '--place', 'unplaced', '--budget', String(budgetMinutes), ...(seed != null ? ['--seed', String(seed)] : []), ...(grid != null ? ['--grid', String(grid)] : []), ...(improve ? ['--improve'] : [])], { env: { ...env, COMMANDAGI_KICAD_CLI: path.join(out, 'no-kicad-for-a-candidate') }, say, seconds: 120 + budgetMinutes * 90 });
    const report = await readJson(path.join(out, 'report.json'), null);
    if (!report || !existsSync(path.join(out, `${stem}.pcb.tsx`)))
        return { k, ok: false, seed, grid, reason: `the layout did not finish: ${(laid.stderr || laid.stdout).slice(-1500)}` };
    return {
        k, ok: true, seed, grid, complete: report.layout?.complete ?? null, unrouted: report.ours.unrouted, drcErrors: ruleErrors(report.ours), vias: report.ours.vias, lengthMm: report.ours.length, score: report.ours.score,
        seconds: Math.round((report.layout?.ms ?? 0) / 100) / 10, open: (report.layout?.unrouted ?? []).slice(0, 30), failing: report.ours.checks.filter(c => !c.pass).map(c => ({ check: c.check, severity: c.severity, count: c.count, first: c.first })), problems: report.layout?.problems ?? [],
    };
}

/**
 * The candidate made the board: KiCad referees it (DRC with schematic parity, ERC: `pcb-layout.mjs check`), then the
 * fabrication set (Gerbers and drill zipped, JLCPCB's BOM and CPL, PCBWay's BOM), the 3D model (STEP and GLB), renders,
 * the Gerbers read back by a viewer and compared with KiCad's own plot, and result.json. Writes only in the folder.
 */
export async function finishFrom(folder, { record, candidate, judgeFirst = false, env = process.env, say = () => { } } = {}) {
    folder = path.resolve(folder);
    const stem = record.stem;
    const write = () => writeResult(folder, record);
    if (!candidate?.ok) {
        record.board = { run: false, reason: candidate?.reason ?? 'no layout candidate' };
        return write();
    }
    const board = path.join(folder, `${stem}.pcb.tsx`);
    await copyFile(path.join(folder, 'runs', 'candidates', String(candidate.k), `${stem}.pcb.tsx`), board);
    const kicadDir = path.join(folder, 'kicad');
    await rm(kicadDir, { recursive: true, force: true });
    say(`KiCad referees candidate ${candidate.k}`);
    const judged = await script(['scripts/workbench/pcb-layout.mjs', 'check', board, '--out', kicadDir], { env });
    const report = await readJson(path.join(kicadDir, 'report.json'), null);
    const { k, ...laid } = candidate;
    record.board = {
        run: true, enrichedFootprints: record.enrichedFootprints ?? [], candidate: { k, seed: candidate.seed, grid: candidate.grid },
        layout: { complete: laid.complete, unrouted: report?.ours.unrouted ?? laid.unrouted, open: laid.open, drcErrors: report ? ruleErrors(report.ours) : laid.drcErrors, vias: laid.vias, lengthMm: laid.lengthMm, failing: report ? report.ours.checks.filter(c => !c.pass).map(c => ({ check: c.check, severity: c.severity, count: c.count, first: c.first })) : laid.failing, seconds: laid.seconds, problems: laid.problems },
        kicad: report?.kicad ?? { run: false, reason: `KiCad's check did not finish: ${(judged.stderr || judged.stdout).slice(-1500)}` },
    };
    const routed = (report?.ours.unrouted ?? laid.unrouted) === 0 && record.board.layout.drcErrors === 0;
    // custom_board asks KiCad first: a board KiCad fails is not fabricated, rendered or read back (each minutes), so the
    // next candidate is judged sooner.
    if (!routed || (judgeFirst && (record.board.kicad?.errors ?? 0) > 0))
        return write();
    // The fabrication set.
    say('fabricate');
    const t0 = record.startedAt ?? Date.now();
    const fab = path.join(folder, 'fab');
    await rm(fab, { recursive: true, force: true });
    await mkdir(fab, { recursive: true });
    const tools = await circuitTools({ base: folder, rel: `${stem}.pcb.tsx` });
    const made = await tools('pcb_fabricate', { gerberJob: true, drillMap: true, jlcpcb: true, pcbway: true }, { keep: true });
    if (made.error) {
        record.fabrication = { run: false, reason: String(made.error) };
        return write();
    }
    for (const w of made.writes)
        await writeFile(path.join(fab, path.basename(w.path)), Buffer.from(w.bytes));
    const names = await readdir(fab);
    const gerbers = names.filter(n => /\.(gbr|drl|gbrjob)$/.test(n));
    const zip = await zipFilesCompressed(Object.fromEntries(gerbers.map(n => [n, new Uint8Array(readFileSync(path.join(fab, n)))])));
    await writeFile(path.join(fab, `${stem}-gerbers.zip`), zip);
    record.fabrication = { run: true, folder: 'fab', zip: `fab/${stem}-gerbers.zip`, files: names.sort(), ...(made.omitted ? { omitted: made.omitted } : {}) };
    // KiCad's 3D model, its renders and its own Gerber plot (for the readback's comparison).
    const cli = kicadCli(env);
    const pcb = path.join(kicadDir, `${stem}.kicad_pcb`);
    const renders = path.join(folder, 'renders');
    await mkdir(renders, { recursive: true });
    if (cli && existsSync(pcb)) {
        // A host with no library (the engineering worker's container) fetches the models this board names, outside the folder.
        const models = kicadFolders(env).model ?? await fetchKicadModels(readFileSync(pcb, 'utf8'), path.join(os.tmpdir(), `kicad-models-${process.pid}`), { env });
        const kenv = { ...env, ...(models ? { KICAD10_3DMODEL_DIR: models, KICAD9_3DMODEL_DIR: models } : {}) };
        say('3D model and renders');
        const step = await execOut(cli, ['pcb', 'export', 'step', '--subst-models', '--include-tracks', '--include-pads', '--force', '-o', path.join(fab, `${stem}.step`), pcb], { env: kenv });
        const glb = await execOut(cli, ['pcb', 'export', 'glb', '--subst-models', '--include-tracks', '--include-pads', '--force', '-o', path.join(fab, `${stem}.glb`), pcb], { env: kenv });
        const shots = [];
        for (const [side, rotate] of [['top', null], ['bottom', null], ['iso', '-45,0,45']]) {
            const file = path.join(renders, `${stem}-${side}.png`);
            const r = await execOut(cli, ['pcb', 'render', '--quality', 'high', '--width', '1600', '--height', '1200', '--background', 'opaque', ...(side === 'bottom' ? ['--side', 'bottom'] : []), ...(rotate ? ['--rotate', rotate, '--perspective'] : []), '-o', file, pcb], { env: kenv });
            if (r.code === 0 && existsSync(file))
                shots.push(`renders/${path.basename(file)}`);
        }
        const plot = path.join(kicadDir, 'gerbers');
        await mkdir(plot, { recursive: true });
        await execOut(cli, ['pcb', 'export', 'gerbers', '--no-protel-ext', '--check-zones', '-o', `${plot}/`, pcb], { env: kenv });
        await execOut(cli, ['pcb', 'export', 'drill', '--format', 'excellon', '-o', `${plot}/`, pcb], { env: kenv });
        // A part whose 3D model is not in the library is a box-less part in the STEP: the enclosure must know which.
        const named = [...new Set([...readFileSync(pcb, 'utf8').matchAll(/\(model "([^"]+)"/g)].map(m => m[1]))];
        const missing = named.filter(m => !existsSync(m.replace(/\$\{KICAD\d*_3DMODEL_DIR\}/, models ?? '\u0000')));
        record.model3d = {
            ...(missing.length ? { missingModels: missing } : {}),
            step: step.code === 0 && existsSync(path.join(fab, `${stem}.step`)) ? `fab/${stem}.step` : { error: step.stderr.slice(-800) },
            glb: glb.code === 0 && existsSync(path.join(fab, `${stem}.glb`)) ? `fab/${stem}.glb` : { error: glb.stderr.slice(-800) },
            models: models ?? 'KiCad\'s 3D model library is not on this computer: the parts are their boxes',
        };
        record.renders = shots;
        say('Gerber readback');
        record.gerberReadback = await gerberReadback({ ours: fab, kicad: plot, out: path.join(renders, 'gerbers'), env });
    }
    else
        record.model3d = { run: false, reason: 'kicad-cli is not installed (COMMANDAGI_KICAD_CLI)' };
    record.seconds = Math.round((Date.now() - t0) / 1000);
    return write();
}

/**
 * THE RESULT RECORD (docs/eda-engineer.md § the result record): what the maker API, the firmware writer and the
 * mechanical engineer read. Each check's verdict, the pin map, the MCU, the outline and holes, the power budget, the
 * unit cost, every refusal and open question, and the files.
 */
function summarize(record, folder) {
    const c = record.checks ?? {};
    const decisions = existsSync(path.join(folder, 'decisions.json')) ? JSON.parse(readFileSync(path.join(folder, 'decisions.json'), 'utf8')) : {};
    const errors = check => (record.gate?.findings ?? []).filter(f => f.check === check && f.severity === 'error').length;
    const k = record.board?.kicad;
    const verdicts = {
        circuit: c.circuit?.runs ? 'pass' : 'fail',
        erc: errors('erc') ? 'fail' : 'pass',
        coverage: errors('coverage') ? 'fail' : 'pass',
        power: errors('power') ? 'fail' : 'pass',
        pins: errors('pins') ? 'fail' : c.pins ? 'pass' : 'not run',
        sourcing: errors('sourcing') ? 'fail' : (record.gate?.findings ?? []).some(f => f.check === 'sourcing' && f.rule === 'unreached') ? 'unknown' : 'pass',
        envelope: errors('envelope') ? 'fail' : 'pass',
        antenna: errors('antenna') ? 'fail' : 'pass',
        routed: record.board?.run ? (record.board.layout.unrouted === 0 ? 'pass' : 'fail') : 'not run',
        drc: record.board?.run ? (record.board.layout.drcErrors === 0 ? 'pass' : 'fail') : 'not run',
        kicadDrc: k && k.errors !== undefined ? (k.errors === 0 ? 'pass' : 'fail') : 'not run',
        kicadParity: k && k.parity !== undefined ? (k.parity === 0 ? 'pass' : 'fail') : 'not run',
        kicadErc: k?.erc?.violations !== undefined ? (k.erc.violations === 0 ? 'pass' : 'fail') : 'not run',
        // The silkscreen: our check (silk.ts textFaults and drawingFaults) and KiCad's silk_overlap and silk_over_copper,
        // as errors: a label on a pad or on another label is not read at assembly. A library drawing at the board's edge
        // (a module or a connector fixed there: KiCad's silk_edge_clearance) is cut by the fab, and stays a warning.
        silkscreen: record.board?.run ? ((record.board.layout.failing ?? []).some(c => c.check === 'silkscreen') || Object.keys(k?.violationTypes ?? {}).some(t => /:silk_(overlap|over_copper)$/.test(t)) ? 'fail' : 'pass') : 'not run',
        fabrication: record.fabrication?.run ? 'pass' : 'not run',
        gerberReadback: record.gerberReadback?.run ? (record.gerberReadback.error ? 'fail' : record.gerberReadback.layers?.every(l => l.ok) ? 'pass' : 'fail') : 'not run',
    };
    return {
        stem: record.stem, at: record.at, ...(record.seconds !== undefined ? { seconds: record.seconds } : {}),
        verdict: Object.values(verdicts).every(v => v === 'pass') ? 'pass' : 'fail',
        verdicts,
        mcu: c.pins ? { ref: c.pins.mcu, chip: c.pins.chip, value: c.pins.value } : null,
        pins: (c.pins?.pins ?? []).map(p => ({ gpio: p.gpio, pin: p.pin, net: p.net, parts: p.parts.map(q => `${q.ref}.${q.pin}${q.name ? ` ${q.name}` : ''}`), role: p.role, ...(p.held ? { held: p.held } : {}) })),
        outline: c.envelope ? { widthMm: c.envelope.width, depthMm: c.envelope.height, layers: c.envelope.layers, holes: c.envelope.holes } : null,
        power: c.power ?? null,
        cost: c.sourcing ? { parts: c.sourcing.cost, fabrication: c.fabrication ?? null } : null,
        antenna: c.antenna ?? [],
        parts: c.sourcing?.parts?.map(p => ({ ref: p.ref, lcsc: p.lcsc, model: p.model, library: p.library, stock: p.stock, verdict: p.verdict, ...(p.message ? { message: p.message } : {}) })) ?? [],
        coverage: c.coverage ?? [],
        refusals: decisions.refusals ?? [],
        openQuestions: decisions.openQuestions ?? [],
        findings: record.gate?.findings ?? [],
        layout: record.board ?? null,
        fabrication: record.fabrication ?? null,
        model3d: record.model3d ?? null,
        renders: record.renders ?? [],
        gerberReadback: record.gerberReadback ?? null,
    };
}

// ── the command ─────────────────────────────────────────────────────────────────────────────────────────────

const USAGE = 'commandagi electronics part <Symbol Lib:Name | -> <Footprint Lib:Name> [--id NAME] | parts <words> [--limit N] | lcsc <C…> | gate <folder> | finish <folder> [--budget-minutes M] [--improve] | design <proposal.json> --out <folder> [--stem S] [--envelope E.json] [--model M] [--rounds N] [--budget-minutes M]';

export async function electronicsCli(argv, { write = print, say = line => process.stderr.write(`${line}\n`), env = process.env, userDir } = {}) {
    const [cmd, ...rest] = argv;
    const words = rest.filter((a, i) => !a.startsWith('--') && !(rest[i - 1] ?? '').startsWith('--'));
    switch (cmd) {
        case 'part': {
            if (words.length !== 2)
                throw Error(USAGE);
            return write(await partCode({ symbol: words[0], footprint: words[1], id: flag(rest, 'id') }, kicadSource({ env })));
        }
        case 'parts':
            if (!words.length)
                throw Error(USAGE);
            return write(await jlcParts().search(words.join(' '), Number(flag(rest, 'limit') ?? 10)));
        case 'lcsc': {
            if (words.length !== 1)
                throw Error(USAGE);
            const row = await jlcParts().byLcsc(words[0]);
            if (!row)
                process.exitCode = 1;
            return write(row ?? { lcsc: words[0], found: false });
        }
        case 'gate': {
            if (words.length !== 1)
                throw Error(USAGE);
            const out = await gate(words[0]);
            if (out.verdict !== 'pass')
                process.exitCode = 1;
            return write(out);
        }
        case 'finish': {
            if (words.length !== 1)
                throw Error(USAGE);
            const out = await finish(words[0], { budgetMinutes: Number(flag(rest, 'budget-minutes') ?? 4), improve: rest.includes('--improve'), env, say });
            if (out.verdict !== 'pass')
                process.exitCode = 1;
            return write({ verdict: out.verdict, verdicts: out.verdicts, result: path.join(path.resolve(words[0]), 'result.json'), errors: out.findings.filter(f => f.severity === 'error').map(f => `${f.check}: ${f.message}`) });
        }
        case 'design': {
            const out = flag(rest, 'out');
            if (words.length !== 1 || !out)
                throw Error(USAGE);
            const proposal = JSON.parse(await readFile(words[0], 'utf8'));
            const envelope = flag(rest, 'envelope') ? JSON.parse(await readFile(flag(rest, 'envelope'), 'utf8')) : null;
            const stem = flag(rest, 'stem') ?? path.basename(path.resolve(out)).replace(/[^A-Za-z0-9_-]+/g, '-');
            const r = await design({
                proposal: proposal.proposal ?? proposal, envelope, folder: out, stem, rounds: Number(flag(rest, 'rounds') ?? 4), say,
                chat: await personChat({ userDir, env, ...(flag(rest, 'model') ? { model: flag(rest, 'model') } : {}) }),
                finishOptions: { env, budgetMinutes: Number(flag(rest, 'budget-minutes') ?? 4) },
            });
            if (r.result?.verdict !== 'pass')
                process.exitCode = 1;
            return write(r);
        }
        default:
            throw Error(USAGE);
    }
}

