/**
 * THE FIRMWARE STEP (docs/firmware-engineer.md): a board the electronics engineer made, in, and its firmware out,
 * written against the board's own pin map. A model agent writes the code with tools; deterministic gates decide when it
 * is done, and their findings go back to the agent until they pass. Nothing reads the agent's words.
 *
 *   commandagi firmware prepare <board folder>     board.py from the board's result.json (the step does this first)
 *   commandagi firmware gate <board folder>        the gates on <board folder>/firmware/
 *   commandagi firmware design <board folder> [--model M] [--rounds 4]
 *
 * The firmware is `<board folder>/firmware/`: `board.py` (the step's), `main.py` and `lib/*.py` (the agent's), and
 * `result.json` (the step's record). It sits in the board's folder because it is that board's: the gate reads the board
 * from `..`, so nothing names the board by a pointer.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT_MODULES, boardModule, firmwareTarget, firmwareVerdict, pinFindings, restLevels, wakeFindings } from '../../domain/world/firmware-writer.js';
import { parseSexpr } from '../../domain/world/sexpr.js';
import { stemOf } from './electronics.mjs';
import { personChat } from './model-agent.mjs';
import { design } from './firmware-agent.mjs';
export { AGENT_FILES, design, firmwareBrief } from './firmware-agent.mjs';

const CHECK = fileURLToPath(new URL('./firmware-check.py', import.meta.url));
const print = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n');
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

function run(cmd, args, { timeout = 120000, env = process.env } = {}) {
    return new Promise(resolve => execFile(cmd, args, { timeout, env, maxBuffer: 32 << 20 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr, missing: err?.code === 'ENOENT' })));
}

/** Two-pad resistors of the KiCad board, by their pads' nets: what holds a GPIO at rest. */
function resistorsOf(pcbText) {
    const out = [];
    // parseSexpr: a list is an array, a quoted string is { s }, a bare atom is itself.
    const tree = parseSexpr(pcbText);
    const atom = v => (v && typeof v === 'object' && !Array.isArray(v) ? v.s : v);
    const lists = n => (Array.isArray(n) ? n.filter(Array.isArray) : []);
    for (const fp of lists(tree).filter(n => n[0] === 'footprint')) {
        const ref = lists(fp).find(n => n[0] === 'property' && atom(n[1]) === 'Reference');
        const name = String(atom(ref?.[2]) ?? '');
        if (!/^R\d+$/.test(name))
            continue;
        const nets = lists(fp).filter(n => n[0] === 'pad').map(p => lists(p).find(n => n[0] === 'net')).filter(Boolean).map(n => String(atom(n.at(-1)) ?? ''));
        if (nets.length === 2)
            out.push({ ref: name, nets });
    }
    return out;
}

/** The board as the firmware is written against it: its record, target, rest levels and board.py. */
export async function boardOf(folder) {
    folder = path.resolve(folder);
    const file = path.join(folder, 'result.json');
    if (!existsSync(file))
        throw Error(`${folder} holds no result.json: the firmware is written against a board the electronics engineer finished (commandagi electronics finish)`);
    const result = JSON.parse(await readFile(file, 'utf8'));
    if (!result.mcu?.chip || !Array.isArray(result.pins))
        throw Error(`${file} names no microcontroller or pin map`);
    const target = firmwareTarget(result.mcu);
    const stem = result.stem ?? stemOf(folder);
    const pcb = path.join(folder, 'kicad', `${stem}.kicad_pcb`);
    const resistors = existsSync(pcb) ? resistorsOf(await readFile(pcb, 'utf8')) : [];
    const rails = (result.power?.rails ?? []).map(r => r.rail);
    const rest = restLevels({ pins: result.pins, resistors, rails });
    return { folder, stem, result, target, rest, boardPy: target.refused ? null : boardModule({ stem, mcu: result.mcu, pins: result.pins, rest, target }) };
}

/** board.py into the firmware folder (the step's file; the agent's files grant does not cover it). */
export async function prepare(folder) {
    const b = await boardOf(folder);
    if (b.target.refused)
        throw Error(b.target.refused);
    const fw = path.join(b.folder, 'firmware');
    await mkdir(fw, { recursive: true });
    await writeFile(path.join(fw, 'board.py'), b.boardPy);
    return { folder: fw, target: b.target, pins: b.result.pins.length };
}

const pyFiles = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter(n => n.endsWith('.py') && !n.includes('__pycache__')).sort() : [];

/**
 * THE GATES on `<folder>/firmware/`: board.py is the board's; every .py compiles under MicroPython for the chip
 * (mpy-cross); the code names pins only by board.py and its run makes only the board's pins, none held; main.py is
 * setup(), loop() and stop() with loop() run inside a try whose finally calls stop(); after stop() every output is at
 * the board's rest level and every PWM is off. → the record (also written to firmware/result.json unless `keep` is
 * false: the agent's own gate tool reads and writes nothing).
 */
export async function gate(folder, { env = process.env, loops = 50, keep = true } = {}) {
    const b = await boardOf(folder);
    const fw = path.join(b.folder, 'firmware');
    const checks = { target: [], board: [], compile: [], structure: [], pins: [], run: [], stop: [] };
    if (b.target.refused) {
        checks.target.push({ severity: 'error', rule: 'target', message: b.target.refused });
        return record(b, fw, checks, {}, [], keep);
    }
    const own = existsSync(path.join(fw, 'board.py')) ? await readFile(path.join(fw, 'board.py'), 'utf8') : null;
    if (own !== b.boardPy)
        checks.board.push({ severity: 'error', rule: 'board', message: own === null ? 'firmware/board.py is missing: commandagi firmware prepare writes it from the board' : 'firmware/board.py is not the board\'s pin map (it was edited, or the board changed): commandagi firmware prepare writes it again' });
    const files = pyFiles(fw);
    if (!files.includes('main.py'))
        checks.structure.push({ severity: 'error', rule: 'structure', message: 'firmware/main.py is missing' });
    // MicroPython's own compiler for the chip's architecture: what compiles here is bytecode that port loads.
    const mpy = env.COMMANDAGI_MPY_CROSS || 'mpy-cross';
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'commandagi-mpy-'));
    try {
        for (const f of files) {
            const r = await run(mpy, [`-march=${b.target.march}`, '-o', path.join(tmp, `${f.replace(/[/\\]/g, '_')}.mpy`), path.join(fw, f)], { env });
            if (r.missing) {
                checks.compile.push({ severity: 'unavailable', rule: 'mpy-cross', message: `mpy-cross is not on this computer (MicroPython's compiler; \`uv tool install mpy-cross==1.27.0.post2\`, or COMMANDAGI_MPY_CROSS names it)` });
                break;
            }
            if (r.code !== 0)
                checks.compile.push({ severity: 'error', rule: 'compile', message: `${f}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}` });
        }
        const config = path.join(tmp, 'config.json');
        await writeFile(config, JSON.stringify({ modules: [...PORT_MODULES.common, ...(PORT_MODULES[b.target.port] ?? [])], loops }));
        const python = env.COMMANDAGI_FIRMWARE_PYTHON || 'python3';
        const r = files.includes('main.py') ? await run(python, ['-I', '-B', CHECK, fw, config], { env, timeout: 120000 }) : null;
        let out = null;
        try {
            out = r ? JSON.parse(r.stdout) : null;
        }
        catch {
            checks.run.push({ severity: 'error', rule: 'run', message: `the run check did not answer: ${(r?.stderr || '').trim().split('\n').slice(-3).join(' ')}` });
        }
        if (out) {
            for (const s of out.static)
                (s.rule === 'structure' || s.rule === 'syntax' ? checks.structure : checks.pins).push(s);
            for (const e of out.errors)
                (e.rule === 'stop' ? checks.stop : checks.run).push(e);
            for (const f of pinFindings({ used: out.used, after: out.after, pins: b.result.pins, rest: b.rest }))
                (f.rule === 'stop' ? checks.stop : checks.pins).push(f);
            for (const f of wakeFindings({ used: out.used, pins: b.result.pins, target: b.target }))
                checks.pins.push(f);
            if (!Object.keys(out.after).length && !out.errors.length)
                checks.stop.push({ severity: 'warning', rule: 'stop', message: 'the firmware drove no output in setup() and loop(): nothing to stop' });
        }
        return record(b, fw, checks, out ?? {}, files, keep);
    }
    finally {
        await rm(tmp, { recursive: true, force: true });
    }
}

async function record(b, fw, checks, out, files = [], keep = true) {
    const digest = async f => createHash('sha256').update(await readFile(path.join(fw, f))).digest('hex');
    const { verdict, verdicts } = firmwareVerdict(checks);
    const used = [...new Map((out.used ?? []).map(u => [u.gpio, u])).values()].sort((x, y) => x.gpio - y.gpio)
        .map(u => ({ gpio: u.gpio, net: b.result.pins.find(p => p.gpio === u.gpio)?.net ?? null, as: u.as }));
    const rec = {
        board: b.stem, at: new Date().toISOString(), verdict, verdicts,
        target: b.target, mcu: b.result.mcu,
        files: await Promise.all(files.map(async f => ({ path: f, bytes: (await readFile(path.join(fw, f))).length, sha256: await digest(f) }))),
        pins: used, rest: b.rest, after: out.after ?? {},
        findings: Object.entries(checks).flatMap(([check, list]) => list.map(f => ({ check, ...f }))),
    };
    if (keep && existsSync(fw))
        await writeFile(path.join(fw, 'result.json'), JSON.stringify(rec, null, 2) + '\n');
    return rec;
}


const USAGE = 'commandagi firmware prepare <board folder> | gate <board folder> | design <board folder> [--model M] [--rounds N]';

export async function firmwareCli(argv, { write = print, say = line => process.stderr.write(`${line}\n`), env = process.env, userDir } = {}) {
    const [cmd, ...rest] = argv;
    const words = rest.filter((a, i) => !a.startsWith('--') && !(rest[i - 1] ?? '').startsWith('--'));
    if (words.length !== 1)
        throw Error(USAGE);
    switch (cmd) {
        case 'prepare':
            return write(await prepare(words[0]));
        case 'gate': {
            const out = await gate(words[0], { env });
            if (out.verdict !== 'pass')
                process.exitCode = 1;
            return write({ verdict: out.verdict, verdicts: out.verdicts, result: path.join(path.resolve(words[0]), 'firmware', 'result.json'), errors: out.findings.filter(f => f.severity === 'error').map(f => `${f.check}: ${f.message}`) });
        }
        case 'design': {
            const r = await design({ folder: words[0], rounds: Number(flag(rest, 'rounds') ?? 4), say, env, chat: await personChat({ userDir, env, ...(flag(rest, 'model') ? { model: flag(rest, 'model') } : {}) }) });
            if (r.result?.verdict !== 'pass')
                process.exitCode = 1;
            return write(r);
        }
        default:
            throw Error(USAGE);
    }
}
