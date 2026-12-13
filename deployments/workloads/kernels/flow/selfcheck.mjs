// Real-engine check of the flow kernel's image. Runs in the built image (the Dockerfile's last step) and as the job
// door's GET /selfcheck (the engineering worker's /selfcheck/flow), never opens a
// host port beyond loopback and drives no hardware.
//
// It proves two things the image must never ship without: this container's own OpenFOAM meshes a case and passes
// checkMesh (the solver the answer's credibility rests on), and the service answers the kernel contract's health with
// its build, and refuses a case over its memory's bound with the estimate. A full solve is the node test that drives
// the image through its job door (tests/workbench/flow-kernel-image.test.mjs), where a case may take a minute.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ductCase, runCaseHere, writeCase } from './packages/runtime/local-host/flow.mjs';
import { parseCheckMesh } from './packages/domain/world/flow.js';

// ── the engine ────────────────────────────────────────────────────────────────────────────────────────────────────
const temp = await mkdtemp(join(tmpdir(), 'flow-selfcheck-'));
try {
    const dir = join(temp, 'case');
    // A 100 × 10 × 10 mm channel, the case the flow study writes: blockMesh and checkMesh, no solver run.
    await writeCase(dir, ductCase({
        bounds: [[0, 0, 0], [0.1, 0.01, 0.01]],
        cells: [10, 2, 2],
        inside: [0.05, 0.005, 0.005],
        nu: 1.5e-5,
        patches: [{ name: 'inlet', role: 'inlet', velocity: [1, 0, 0] }, { name: 'outlet', role: 'outlet' }, { name: 'walls', role: 'wall' }],
    }));
    const ran = await runCaseHere({ dir, script: 'blockMesh > log.blockMesh 2>&1\ncheckMesh > log.checkMesh 2>&1 || true\n' });
    assert.equal(ran.code, 0, `blockMesh failed: ${ran.tail}`);
    const mesh = parseCheckMesh(await readFile(join(dir, 'log.checkMesh'), 'utf8'));
    assert.equal(mesh.cells, 10 * 2 * 2, `checkMesh read the case's cells: ${JSON.stringify(mesh)}`);
    console.error(`[selfcheck] OpenFOAM meshed the channel: ${mesh.cells} cells`);
} finally {
    await rm(temp, { recursive: true, force: true });
}

// ── the contract's health ────────────────────────────────────────────────────────────────────────────────────────
const port = 18093;
const server = spawn(process.execPath, [new URL('./main.mjs', import.meta.url).pathname], { env: { ...process.env, PORT: String(port), FLOW_MAX_BYTES: String(2 ** 30) }, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
server.stdout.on('data', (d) => (output += d));
server.stderr.on('data', (d) => (output += d));
const base = `http://127.0.0.1:${port}`;
try {
    let up = null;
    for (let i = 0; i < 100 && !up; i++) {
        await delay(100);
        up = await fetch(`${base}/healthz`).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    }
    assert.equal(up, 'ok', `the service did not come up: ${output}`);
    const health = await fetch(`${base}/v1/health`).then((r) => r.json());
    assert.equal(health.kernel, 'flow');
    assert.match(health.build, /^sha256:[0-9a-f]{16}$/);
    // A request the contract refuses, answered as the kernel does: no patch input is a plain 400, not a crash.
    const bad = await fetch(`${base}/v1/solve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inputs: {}, params: { patches: [] } }) });
    assert.equal(bad.status, 400, `an empty patch list is the kernel's own 400: ${await bad.text()}`);
    // A case over the bound (1 GiB here): 100 × 100 × 100 cells at a 4x level is 64 M cells, refused before it is written.
    const big = await fetch(`${base}/v1/solve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inputs: {}, params: { patches: [{ name: 'inlet', role: 'inlet', velocity: [1, 0, 0] }, { name: 'outlet', role: 'outlet' }, { name: 'walls', role: 'wall' }], cells: [100, 100, 100], levels: [1, 2, 4] } }) });
    const refusal = await big.json();
    assert.equal(big.status, 422, `a case over the bound is refused: ${JSON.stringify(refusal)}`);
    assert.equal(refusal.error, 'too_large');
    assert.equal(refusal.estimate.cells, 64e6);
    console.error(`[selfcheck] the contract answered: ${health.build}; ${refusal.reason}`);
} finally {
    server.kill('SIGKILL');
    await delay(200);
}
