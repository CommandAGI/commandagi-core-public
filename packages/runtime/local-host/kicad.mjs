/**
 * KiCad's own renderer for the workbench's KiCad viewer (packages/appkit/workbench/editors/kicad.js): `kicad-cli pcb export
 * svg` and `kicad-cli sch export svg`, which this host runs on a copy of the file in a throwaway folder. The workbench
 * draws Gerber and drill files itself (world/gerber.js). KiCad draws a `.kicad_pcb` or `.kicad_sch`, because it is the
 * one program that defines what its own files look like; otherwise nothing draws it. `check` runs KiCad's own DRC or
 * ERC on a project the same way (./kicad-check.mjs: `commandagi kicad check`, `kicad_check`).
 *
 * Which KiCad, first found wins:
 *
 *   COMMANDAGI_KICAD_CLI   the path of a kicad-cli (a pinned install, an AppImage, a flatpak wrapper)
 *   kicad-cli              on the PATH
 *
 * COMMANDAGI_KICAD_VERSION pins the release line ("10.0", "10"). The host refuses a kicad-cli whose version does not
 * start with it, and names both versions. So the version the host was told to trust always renders what a viewer shows.
 * Every render reports the version that made it.
 *
 * Nothing here reads the project. The page sends the file's text (a KiCad board or schematic carries its footprints and
 * symbols). The host writes it to a new folder under the system temp folder, renders it, reads the result back and
 * deletes the folder. No shell. This host writes no user config (kicad-cli keeps its own) and does not pass on its
 * platform key. One render at a time per slot and never more than two, a time limit, a size limit on both sides. A
 * failure says what KiCad said.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_IN = 32 * 1024 * 1024, MAX_OUT = 64 * 1024 * 1024, SLOTS = 2;
/** The board layers kicad-cli names (KiCad 10). */
export const PCB_LAYERS = Object.freeze(['F.Cu', ...Array.from({ length: 30 }, (_, i) => `In${i + 1}.Cu`), 'B.Cu', 'F.Adhes', 'B.Adhes', 'F.Paste', 'B.Paste', 'F.SilkS', 'B.SilkS', 'F.Mask', 'B.Mask', 'Dwgs.User', 'Cmts.User', 'Eco1.User', 'Eco2.User', 'Edge.Cuts', 'Margin', 'F.CrtYd', 'B.CrtYd', 'F.Fab', 'B.Fab', ...Array.from({ length: 45 }, (_, i) => `User.${i + 1}`)]);
const DEFAULT_LAYERS = ['F.Cu', 'B.Cu', 'F.SilkS', 'Edge.Cuts'];
const refused = (message, status = 422) => Object.assign(Error(message), { status });
const run = (file, args, opts) => new Promise(resolve => execFile(file, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...opts }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), timedOut: !!error?.killed })));
function onPath(name, env) {
    for (const dir of (env.PATH ?? '').split(path.delimiter))
        if (dir && existsSync(path.join(dir, name)))
            return path.join(dir, name);
    return null;
}
export function createKicad({ env = process.env, exec = run, timeoutMs = 60000, tmp = os.tmpdir() } = {}) {
    let described = null, at = 0, busy = 0;
    /** { available, version?, cli?, pinned?, reason? }: what this host can render with, and why not when it cannot. */
    async function describe() {
        // Remember a found KiCad. Look again for a missing one after a few seconds (someone may have installed it).
        if (described && (described.available || Date.now() - at < 10000))
            return described;
        at = Date.now();
        described = null;
        const cli = env.COMMANDAGI_KICAD_CLI?.trim() || onPath('kicad-cli', env);
        if (!cli)
            return described = { available: false, reason: 'KiCad is not installed here: put kicad-cli on the PATH or name it in COMMANDAGI_KICAD_CLI (KiCad 8 or later; https://www.kicad.org/download/)' };
        const r = await exec(cli, ['version'], { timeout: 15000, env: safeEnv(env) });
        const version = r.stdout.trim().split('\n')[0];
        if (r.code !== 0 || !/^\d+\.\d+/.test(version))
            return described = { available: false, reason: `${cli} did not answer \`version\` (${(r.stderr || r.stdout).trim().slice(0, 200) || 'no output'})` };
        const pin = env.COMMANDAGI_KICAD_VERSION?.trim();
        if (pin && !(version === pin || version.startsWith(`${pin}.`)))
            return described = { available: false, version, pinned: pin, reason: `KiCad ${version} is installed but this host is pinned to KiCad ${pin} (COMMANDAGI_KICAD_VERSION)` };
        if (Number(version.split('.')[0]) < 8)
            return described = { available: false, version, reason: `KiCad ${version} is too old: KiCad 8 or later is needed` };
        return described = { available: true, version, cli, ...(pin ? { pinned: pin } : {}) };
    }
    /**
     * Render a board (`kind: 'pcb'`, `layers`) or a schematic (`kind: 'sch'`) → { svg, version, kind, layers?, sheets? }.
     * `text` is the file's text. Throws with a status the route passes on.
     */
    async function render({ kind, text, layers, blackAndWhite = false } = {}) {
        const k = await describe();
        if (!k.available)
            throw refused(k.reason, 503);
        if (kind !== 'pcb' && kind !== 'sch')
            throw refused('kind is pcb or sch');
        if (typeof text !== 'string' || !text.trim())
            throw refused('the file\'s text is required');
        if (Buffer.byteLength(text) > MAX_IN)
            throw refused(`the file is larger than ${MAX_IN / 1024 / 1024} MiB`);
        const wanted = kind === 'pcb' ? [...new Set(layers?.length ? layers : DEFAULT_LAYERS)] : undefined;
        if (wanted?.some(l => !PCB_LAYERS.includes(l)))
            throw refused(`unknown layer ${wanted.find(l => !PCB_LAYERS.includes(l))}`);
        if (busy >= SLOTS)
            throw refused('two renders are already running; try again in a moment', 429);
        busy++;
        const dir = await mkdtemp(path.join(tmp, 'commandagi-kicad-render-'));
        try {
            const input = path.join(dir, kind === 'pcb' ? 'board.kicad_pcb' : 'schematic.kicad_sch'), out = path.join(dir, 'out');
            await writeFile(input, text);
            const args = kind === 'pcb'
                ? ['pcb', 'export', 'svg', '--mode-single', '--layers', wanted.join(','), '--page-size-mode', '2', '--exclude-drawing-sheet', ...(blackAndWhite ? ['--black-and-white'] : []), '-o', path.join(dir, 'board.svg'), input]
                : ['sch', 'export', 'svg', '--exclude-drawing-sheet', ...(blackAndWhite ? ['--black-and-white'] : []), '-o', out, input];
            const r = await exec(k.cli, args, { cwd: dir, timeout: timeoutMs, env: safeEnv(env) });
            if (r.timedOut)
                throw refused(`KiCad did not finish within ${timeoutMs / 1000} s`, 504);
            const svgs = kind === 'pcb' ? [path.join(dir, 'board.svg')] : (await readdir(out).catch(() => [])).filter(f => f.endsWith('.svg')).sort().map(f => path.join(out, f));
            if (r.code !== 0 || !svgs.length || !existsSync(svgs[0]))
                throw refused(`KiCad ${k.version} could not render it: ${(r.stderr || r.stdout).trim().split('\n').filter(Boolean).slice(-3).join(' · ').slice(0, 400) || 'no output'}`);
            const svg = await readFile(svgs[0], 'utf8');
            if (svg.length > MAX_OUT)
                throw refused('the rendering is too large to send');
            return { svg, version: k.version, kind, ...(wanted ? { layers: wanted } : { sheets: svgs.length }) };
        }
        finally {
            busy--;
            await rm(dir, { recursive: true, force: true });
        }
    }
    /**
     * KiCad's own check of a project (./kicad-check.mjs): `files` ({ name, content }) written into a new folder, then
     * `kicad-cli pcb drc --schematic-parity --refill-zones` (`check: 'drc'`) or `kicad-cli sch erc` (`'erc'`) on `target`, errors and
     * warnings, as JSON → { report, version }. The folder is removed after.
     */
    async function check({ check, target, files } = {}) {
        const k = await describe();
        if (!k.available)
            throw refused(k.reason, 503);
        if (check !== 'drc' && check !== 'erc')
            throw refused('check is drc or erc');
        if (!Array.isArray(files) || !files.some(f => f.name === target) || files.some(f => typeof f.name !== 'string' || f.name.includes('/') || f.name.includes('\\') || f.name.startsWith('.')))
            throw refused('files: the project\'s files by plain names, the target among them');
        if (files.reduce((n, f) => n + Buffer.byteLength(f.content), 0) > MAX_IN)
            throw refused(`the project is larger than ${MAX_IN / 1024 / 1024} MiB`);
        if (busy >= SLOTS)
            throw refused('two KiCad runs are already running; try again in a moment', 429);
        busy++;
        const dir = await mkdtemp(path.join(tmp, 'commandagi-kicad-check-'));
        try {
            for (const f of files)
                await writeFile(path.join(dir, f.name), f.content);
            const out = path.join(dir, 'report.json');
            const severities = ['--severity-error', '--severity-warning'];
            const args = check === 'drc'
                // A board in code holds its pours' outlines, not their fill: KiCad fills them before it checks, or each
                // pad a pour joins reads as unconnected (230 on UpperBody-001's base board, 2026-11-04).
                ? ['pcb', 'drc', '--format', 'json', ...severities, '--schematic-parity', '--refill-zones', '--units', 'mm', '-o', out, target]
                : ['sch', 'erc', '--format', 'json', ...severities, '--units', 'mm', '-o', out, target];
            const r = await exec(k.cli, args, { cwd: dir, timeout: timeoutMs, env: safeEnv(env) });
            if (r.timedOut)
                throw refused(`KiCad did not finish within ${timeoutMs / 1000} s`, 504);
            const text = await readFile(out, 'utf8').catch(() => null);
            if (text === null)
                throw refused(`KiCad ${k.version} could not check it: ${(r.stderr || r.stdout).trim().split('\n').filter(Boolean).slice(-3).join(' · ').slice(0, 400) || 'no output'}`);
            return { report: JSON.parse(text), version: k.version };
        }
        finally {
            busy--;
            await rm(dir, { recursive: true, force: true });
        }
    }
    return { describe, render, check };
}
/** KiCad does not need the host's platform credentials. */
function safeEnv(env) {
    const out = { ...env };
    for (const k of Object.keys(out))
        if (/^COMMANDAGI_(API_KEY|TOKEN|CONTROL_URL)$/.test(k))
            delete out[k];
    return out;
}
