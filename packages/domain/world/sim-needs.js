/**
 * WHERE A SIMULATION RUNS (docs/formats.md § where a session runs; docs/next/one-simulation-surface.md): what a scene
 * needs, and the cheapest place that meets it. Pure: the planner reads a scene and an ask, never a clock, a network or a
 * machine, and it names no solver and no provider. Its places are the compute pool's capabilities (compute.js
 * CAPABILITIES): the page's own worker, a `serverless` object, a `container`, a `gpu` job.
 *
 *   sceneNeeds(scene, { devices? })           → { needs, counts, memoryBytes, stepMs, hz }
 *   placeSim(needs, { worlds?, realtime?, seconds?, within?, page?, places? })
 *                                             → { place, why, left, load }
 *
 * The estimates are a linear model of what the scene holds, fitted to the engine's measured step time and memory over
 * the shipped scenes (COSTS, with the date and the machine). They decide a place; they are not a promise, and a place
 * that cannot keep up says so as it runs (the session's `sps`), which the planner reads back as `page.keeps`.
 */
import { particleCapacity } from './sim.js';
import { robotModel } from './sim-robots.js';

/** What a scene can need, each a family of state some solver must hold. */
export const NEEDS = Object.freeze(['rigid', 'articulation', 'joints', 'contact-pairs', 'rod', 'cloth', 'soft', 'fluid', 'granular', 'particles',
    'grid', 'systems', 'flow', 'entities', 'optics', 'aircraft', 'parallel-worlds']);

/**
 * The cost of each thing a scene holds, per step (ms) and in memory (bytes): fitted to `node
 * scripts/workbench/sim-costs.mjs` on 2026-11-18 (the engine in Node 24 on one core of an arm64 Cortex-X925, every
 * shipped scene; docs/formats.md § where a session runs). A particle set, a grid and a system cost by their kind: a
 * cloth's particle costs 4000 times a firework's. `base` is the engine with Rapier and nothing in it; a Durable Object
 * measured 1.4 MiB of Rapier memory for a 7-joint arm and 30 boxes (tests/workbench/sim-worker.test.mjs).
 */
export const COSTS = Object.freeze({
    base: { ms: 0.005, bytes: 16e6 },
    body: { ms: 0.002, bytes: 4e3 },
    vertex: { ms: 0.00002, bytes: 200 },
    joint: { ms: 0.003, bytes: 2e3 },
    robotJoint: { ms: 0.012, bytes: 40e3 },
    particle: Object.freeze({ granular: { ms: 0.01, bytes: 250 }, fluid: { ms: 0.003, bytes: 250 }, molecular: { ms: 0.0025, bytes: 200 }, cells: { ms: 0.019, bytes: 250 },
        soft: { ms: 0.0002, bytes: 400 }, pyro: { ms: 0.00002, bytes: 120 }, cloth: { ms: 0.08, bytes: 1200 }, rod: { ms: 0.05, bytes: 1200 } }),
    cell: Object.freeze({ diffusion: { ms: 0.000007, bytes: 60 }, 'reaction-diffusion': { ms: 0.000008, bytes: 80 }, wave: { ms: 0.000012, bytes: 60 },
        fluid: { ms: 0.001, bytes: 200 }, em: { ms: 0.000012, bytes: 160 }, potential: { ms: 0.002, bytes: 120 } }),
    system: Object.freeze({ ode: { ms: 0.002, bytes: 4e3 }, society: { ms: 1.5, bytes: 2e6 }, flow: { ms: 0.01, bytes: 200e3 }, other: { ms: 0.005, bytes: 20e3 } }),
    neuron: { ms: 0.000085, bytes: 120 },
    entity: { ms: 0.002, bytes: 4e3 },
    bench: { ms: 0.35, bytes: 200e3 },
    aircraft: { ms: 0.012, bytes: 20e3 }
});

/**
 * The places a session can run, cheapest first, as the pool models them. `memory` is what the place gives one world
 * (bytes), `cores` what it gives the session. A `serverless` object is one isolate: 128 MB for the script, its
 * WebAssembly and its heap, so a scene's estimate must leave room for the rest (`spare`). A container is sized by the
 * work: the smallest whose memory and cores meet it.
 */
export const PLACES = Object.freeze([
    { kind: 'page', memory: 1.5e9, cores: 1 },
    { kind: 'serverless', memory: 128e6, spare: 40e6, cores: 1 },
    { kind: 'container', size: 'standard-1', memory: 4 * 2 ** 30, cores: 0.5 },
    { kind: 'container', size: 'standard-2', memory: 6 * 2 ** 30, cores: 1 },
    { kind: 'container', size: 'standard-4', memory: 12 * 2 ** 30, cores: 4 },
    { kind: 'gpu', memory: 96e9, cores: Infinity }
]);

/**
 * What a GPU job holds: free and fixed bodies of every shape, robots (`articulation`) and constraints between bodies
 * (`joints`), in many worlds (the batch
 * runtime/adapters/sim-alloy.js compiles). A branch with anything else goes to a CPU place or is refused.
 */
export const GPU_NEEDS = Object.freeze(['rigid', 'articulation', 'joints', 'parallel-worlds']);

/** The fraction of a core a place may give the steps, for the rest (frames, commands, the run's writes) to keep up. */
const HEADROOM = 0.7;

const shapeVertices = sh => !sh ? 0 : sh.packed ? sh.packed.length / 3 : sh.type === 'hull' ? sh.points.length : sh.type === 'hulls' ? sh.pieces.reduce((n, p) => n + p.length, 0)
    : sh.type === 'mesh' || sh.type === 'trimesh' ? (sh.vertices?.length ?? 0) / 3 : sh.type === 'heightfield' ? sh.nx * sh.ny : 8;

/** A robot's joints and collision points, from its definition; a typical arm's (7 joints, 2000 points) without one. */
function robotSize(def, ref) {
    try {
        const m = robotModel(def, ref);
        return { joints: m.joints.length, vertices: m.links.reduce((n, l) => n + l.hulls.reduce((k, h) => k + h.length, 0), 0) };
    }
    catch {
        return { joints: 7, vertices: 2000 };
    }
}

/**
 * What a validated scene needs and what it costs to step. `devices`: the definitions its robots name (by the ref the
 * scene writes), for their size; without them a robot is costed as a typical arm.
 */
export function sceneNeeds(scene, { devices = {} } = {}) {
    const needs = new Set(), c = { bodies: 0, dynamic: 0, vertices: 0, joints: 0, robots: 0, robotJoints: 0, particles: {}, cells: {}, systems: {}, neurons: 0, entities: 0, benches: 0, aircraft: 0 };
    const add = (o, k, n) => { o[k] = (o[k] ?? 0) + n; };
    for (const b of scene.bodies ?? []) {
        c.bodies++;
        c.vertices += shapeVertices(b.shape);
        if ((b.type ?? 'dynamic') === 'dynamic') {
            c.dynamic++;
            needs.add('rigid');
        }
    }
    c.joints = (scene.constraints ?? []).length;
    if (c.joints)
        needs.add('joints');
    if ((scene.contacts ?? []).length)
        needs.add('contact-pairs');
    for (const r of scene.robots ?? []) {
        const z = robotSize(devices[r.device], r.device);
        c.robots++;
        c.robotJoints += z.joints;
        c.vertices += z.vertices;
        needs.add('articulation');
    }
    for (const p of scene.particles ?? []) {
        add(c.particles, p.kind, particleCapacity(p) ?? 0);
        needs.add(['rod', 'cloth', 'soft', 'fluid', 'granular'].includes(p.kind) ? p.kind : 'particles');
    }
    for (const g of scene.grids ?? []) {
        add(c.cells, g.kind, g.size.reduce((a, n) => a * n, 1));
        needs.add(g.kind === 'fluid' ? 'fluid' : 'grid');
    }
    for (const y of scene.systems ?? []) {
        add(c.systems, COSTS.system[y.kind] ? y.kind : 'other', 1);
        if (y.kind === 'neurons')
            c.neurons += y.groups.reduce((a, g) => a + g.count, 0);
        needs.add(y.kind === 'flow' ? 'flow' : 'systems');
    }
    c.entities = (scene.entities ?? []).length;
    if (c.entities)
        needs.add('entities');
    c.benches = (scene.optics ?? []).length;
    if (c.benches)
        needs.add('optics');
    c.aircraft = (scene.aircraft ?? []).length;
    if (c.aircraft)
        needs.add('aircraft');
    const K = COSTS, by = (table, counts, f) => Object.entries(counts).reduce((a, [k, n]) => a + n * (table[k] ?? Object.values(table)[0])[f], 0);
    const sum = f => K.base[f] + c.dynamic * K.body[f] + (c.bodies - c.dynamic) * K.body[f] / 4 + c.vertices * K.vertex[f] + c.joints * K.joint[f]
        + c.robotJoints * K.robotJoint[f] + by(K.particle, c.particles, f) + by(K.cell, c.cells, f) + by(K.system, c.systems, f)
        + c.neurons * K.neuron[f] + c.entities * K.entity[f] + c.benches * K.bench[f] + c.aircraft * K.aircraft[f];
    return { needs: NEEDS.filter(n => needs.has(n)), counts: c, memoryBytes: Math.round(sum('bytes')), stepMs: sum('ms'), hz: scene.hz };
}

/**
 * The cheapest place that meets a scene's needs for an ask.
 *
 * `worlds`: how many copies step together (a sweep, a batch of trials, a policy's rollouts); more than one needs
 * `parallel-worlds`. `realtime` (default true): a person or an agent acts in it now, so it steps at its clock, and no
 * GPU job takes it (a live interaction never waits on one). Otherwise `seconds` of scene time are done `within` wall
 * seconds (default an hour). `page`: the person's page, `{ present, keeps? }`: absent (an agent with no browser, a
 * headless run), or present and not keeping its clock (`keeps: false`, read from the session's `sps`), and the page is
 * passed over. `places`: the places to choose among, cheapest first (default PLACES).
 *
 * One world steps on one core wherever it is (the engine is one thread), so a bigger container does not make one world
 * faster; it holds more memory, or more worlds at once. When no place keeps a realtime world's clock, the cheapest that
 * holds it is chosen and `slower` says by how much it runs behind (the session's `sps` shows it as it runs).
 *
 * → `{ place, why, left: [{ place, why }], load, slower? }`: `place` is one of `places`, null when none holds it (`why`
 * says what); `load` is the cores the work takes at the asked rate.
 */
export function placeSim(est, { worlds = 1, realtime = true, seconds = 0, within = 3600, page = { present: false }, places = PLACES } = {}) {
    if (!(Number.isInteger(worlds) && worlds >= 1))
        throw Error('worlds is a whole number, 1 or more');
    const needs = worlds > 1 ? [...est.needs, 'parallel-worlds'] : est.needs;
    const rate = realtime ? est.hz : seconds * est.hz / Math.max(within, 1e-9);
    const one = est.stepMs * rate / 1000, load = worlds * one, memory = worlds * est.memoryBytes, left = [];
    const name = p => p.size ? `${p.kind} ${p.size}` : p.kind;
    let behind = null;
    for (const p of places) {
        const fits = p.memory - (p.spare ?? 0), cores = worlds > 1 ? p.cores : Math.min(p.cores, 1);
        let why = null;
        if (p.kind === 'page' && !page.present)
            why = 'there is no page';
        else if (p.kind === 'page' && page.keeps === false)
            why = 'the page does not keep the clock';
        else if (p.kind === 'page' && worlds > 1)
            why = 'a page steps one world';
        else if (p.kind === 'gpu' && realtime)
            why = 'a GPU job takes no live commands';
        else if (p.kind === 'gpu' && needs.some(n => !GPU_NEEDS.includes(n)))
            why = `a GPU job does not hold ${needs.filter(n => !GPU_NEEDS.includes(n)).join(', ')}`;
        else if (memory > fits)
            why = `the scene needs about ${mb(memory)} MB and it holds ${mb(fits)}`;
        else if (load > cores * HEADROOM) {
            why = `the steps take ${round2(load)} cores and it gives ${cores === Infinity ? 'any' : cores}`;
            // A world no single core keeps up with: the cheapest place that holds it, behind its clock.
            if (realtime && worlds === 1 && one > HEADROOM && p.kind !== 'gpu')
                behind ??= { place: p, slower: round2(one / HEADROOM) };
        }
        if (!why)
            return { place: p, why: `${name(p)}: ${reason(p, page)}`, left, load };
        left.push({ place: p, why });
    }
    if (behind)
        return { place: behind.place, why: `${name(behind.place)}: no place keeps its clock, so it runs about ${behind.slower} times slower than real time on the cheapest that holds it`, left, load, slower: behind.slower };
    return { place: null, why: `no place holds it: ${left.map(l => `${name(l.place)}, ${l.why}`).join('; ')}`, left, load };
}
const mb = b => Math.round(b / 1e6);
const round2 = x => Math.round(x * 100) / 100;
const reason = (p, page) => p.kind === 'page' ? 'the person\'s page runs it at no cost' : p.kind === 'gpu' ? 'no CPU place meets it' : page.present ? 'the page cannot hold it' : 'there is no page';
