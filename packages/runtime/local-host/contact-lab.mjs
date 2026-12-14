#!/usr/bin/env node
/**
 * CommandAGI Contact & Weight-Space Lab host bridge (`packages/runtime/local-host/contact-lab.mjs`).
 *
 * Bridges the Python MuJoCo / 32x32 Patch / DEM backend into CommandAGI's local-host CLI
 * and Run/Stream recording format (`reality: simulation`, JSONL streams), and launches the
 * interactive experiment viewer.
 *
 * Usage:
 *   node packages/runtime/local-host/contact-lab.mjs viewer [--port 8765]
 *   node packages/runtime/local-host/contact-lab.mjs inspect <checkpoint.json>
 *   node packages/runtime/local-host/contact-lab.mjs diff <orig.json> <edited.json>
 */

import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { diffWspCheckpoints, loadWspCheckpoint } from '../../domain/world/sim-contact-patch.js';

const CORE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ROOT = existsSync(join(CORE_ROOT, 'experiments', 'weight-space-contact')) ? CORE_ROOT : join(CORE_ROOT, '..');
const EXP_DIR = join(ROOT, 'experiments', 'weight-space-contact');
const VENV_PY = join(EXP_DIR, '.venv', 'bin', 'python');

export function runContactLabCli(argv = process.argv.slice(2)) {
    const [cmd, ...rest] = argv;
    if (!cmd || cmd === '--help' || cmd === '-h') {
        console.log('Usage: contact-lab.mjs <viewer [--port 8765] | inspect <ckpt.json> | diff <a.json> <b.json>>');
        return 0;
    }
    if (cmd === 'inspect') {
        const payload = JSON.parse(readFileSync(rest[0], 'utf8'));
        const pol = loadWspCheckpoint(payload);
        console.log(JSON.stringify({
            arch: pol.config.arch,
            sha256: pol.sha256,
            parameterCount: pol.parameterCount,
            sampleActionZeroObs: pol.act(new Float64Array(14)),
        }, null, 2));
        return 0;
    }
    if (cmd === 'diff') {
        const a = JSON.parse(readFileSync(rest[0], 'utf8'));
        const b = JSON.parse(readFileSync(rest[1], 'utf8'));
        const d = diffWspCheckpoints(a, b);
        console.log(JSON.stringify({
            totalParams: d.totalParams,
            numChanged: d.numChanged,
            fractionChanged: Number(d.fractionChanged.toFixed(4)),
            l1Norm: Number(d.l1Norm.toFixed(4)),
            l2Norm: Number(d.l2Norm.toFixed(4)),
        }, null, 2));
        return 0;
    }
    if (cmd === 'viewer') {
        const portIdx = rest.indexOf('--port');
        const port = portIdx >= 0 ? rest[portIdx + 1] : '8765';
        const child = spawn(VENV_PY, [join(EXP_DIR, 'viewer', 'server.py'), '--port', port], { stdio: 'inherit' });
        child.on('exit', (code) => process.exit(code ?? 0));
        return 0;
    }
    throw new Error(`Unknown contact-lab command: ${cmd}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    runContactLabCli();
}
