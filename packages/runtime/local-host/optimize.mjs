/**
 * The optimization runner (docs/optimization.md): one loop for generated media, run from a `<name>.optimize.tsx`.
 *
 *   candidate → execution → observation → evaluation → revision → selection
 *
 * A model agent with tools writes the candidates and revises the ones that failed (no template writes a word): it may
 * measure a draft with the glance model before it proposes. Each candidate is executed (a text drawn by our own
 * renderer at the size the eye resolves; a clip generated and its frames sampled), observed (measured, or read by a
 * model judge of another family) and evaluated against its objective. The selection applies the file's declared rule
 * to the three objectives, kept apart. Every step is one record of a simulated run of the file, `runs/<id>/` beside
 * it; the renders are the run's evidence. A winner is never published here: with `<publish to>` the run writes a
 * proposed task that a principal approves.
 *
 * Model calls go through the api worker's model door (`POST /v1/models/call`): each logical call has its own `callId`,
 * so the worker holds one reservation of the payer's credits for it (docs/billing.md § model calls). The run stops
 * before a call when the file's budget (`usd`, `calls`) is spent.
 */
import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { RunWriter } from '../adapters/streams.js';
import { folderSink } from './control.mjs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
    OBJECTIVES, entriesOf, glanceModel, glancePixels, judgeRefusal, objectivesOf, pictureMeasures, readAccuracy, replay, select,
} from '../../domain/world/optimize.js';

/** The run's one stream: every step of the experiment, in order. */
export const EXPERIMENT = Object.freeze({ id: 'experiment', dir: 'out', medium: 'records', format: 'experiment' });
const GENERATOR_TURNS = 4;
/** FHWA's 30 ft of legibility per inch of letter height (docs/research/glanceable-text.md, reported): 0.36 m per mm. */
const LEGIBLE_M_PER_MM = (30 * 0.3048) / 25.4;

/**
 * The code runner and the 2D renderer are TypeScript that Node's type stripping cannot read (parameter properties), so
 * they load through tsx, from a checkout's own devDependencies (as platform.mjs loads the link's sources).
 */
const loaded = new Map();
function tsModule(rel) {
    if (!loaded.has(rel))
        loaded.set(rel, (async () => {
            let api;
            try {
                api = createRequire(import.meta.url).resolve('tsx/esm/api');
            } catch {
                throw Object.assign(Error('commandagi optimize runs in a checkout with its dependencies installed: no TypeScript loader (tsx)'), { code: 'NO_TSX' });
            }
            const { tsImport } = await import(pathToFileURL(api).href);
            return tsImport(new URL(rel, import.meta.url).href, import.meta.url);
        })());
    return loaded.get(rel);
}
const renderer = () => tsModule('./glance-render.ts');

/** The account key this host acts with: the environment, else host.json (docs/devices.md § the account key). */
export function accountKey(env = process.env) {
    if (env.COMMANDAGI_API_KEY) return env.COMMANDAGI_API_KEY;
    try {
        return JSON.parse(readFileSync(path.join(env.COMMANDAGI_CONFIG_DIR || path.join(homedir(), '.commandagi'), 'host.json'), 'utf8')).apiKey || null;
    } catch {
        return null;
    }
}

/** A model call through the worker's model door. Answers `{ ok, answer }` or `{ ok: false, status, error, why }`. */
export function workerCaller({ api, key, fetchImpl = fetch }) {
    return async body => {
        const res = await fetchImpl(`${api}/v1/models/call`, {
            method: 'POST',
            headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        const j = await res.json().catch(() => ({}));
        return res.ok ? { ok: true, answer: j } : { ok: false, status: res.status, error: j.error ?? `http_${res.status}`, why: String(j.why ?? j.message ?? '').slice(0, 300) };
    };
}

/**
 * A clip through the worker's generate door (`POST /v1/generate`, the generative models' registry): the still from its
 * prompt, then the still animated by the motion model; each output is a file of the account's Drive, read back by
 * `GET /v1/drive/:id/content`. Answers `{ clip, generations, files }`; a refusal throws with the door's reason.
 */
export function workerProducer({ api, key, fetchImpl = fetch }) {
    const auth = { authorization: `Bearer ${key}` };
    const generate = async (modelId, inputs) => {
        const res = await fetchImpl(`${api}/v1/generate`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ modelId, inputs }) });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`the generate door answered ${res.status} ${j.error ?? ''} for ${modelId}: ${String(j.reason ?? j.why ?? '').slice(0, 200)}`);
        return j;
    };
    const bytes = async id => {
        const res = await fetchImpl(`${api}/v1/drive/${encodeURIComponent(id)}/content`, { headers: auth });
        if (!res.ok) throw new Error(`the Drive answered ${res.status} for the generated file ${id}`);
        return new Uint8Array(await res.arrayBuffer());
    };
    return async (candidate, clip) => {
        const still = await generate(clip.still, { prompt: candidate.still });
        const image = await bytes(still.file.id);
        const motion = await generate(clip.motion, { image_url: `data:${still.file.contentType ?? 'image/png'};base64,${Buffer.from(image).toString('base64')}`, prompt: candidate.text });
        return { clip: await bytes(motion.file.id), generations: [{ model: clip.still }, { model: clip.motion }], files: { still: still.file.id, clip: motion.file.id } };
    };
}

/** `n` frames sampled evenly over a clip, as PNGs 320 pixels wide, by ffmpeg (`FFMPEG_PATH`, else the PATH's). */
export async function sampleFrames(clipBytes, n, seconds, { ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg' } = {}) {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { spawnSync } = await import('node:child_process');
    const dir = mkdtempSync(path.join(tmpdir(), 'optimize-frames-'));
    try {
        writeFileSync(path.join(dir, 'clip.mp4'), clipBytes);
        const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', path.join(dir, 'clip.mp4'), '-vf', `fps=${n}/${seconds},scale=320:-2`, '-frames:v', String(n), path.join(dir, 'f%02d.png')], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`ffmpeg could not sample the clip: ${(r.stderr || r.error?.message || '').slice(0, 300)}`);
        return readdirSync(dir).filter(f => /^f\d+\.png$/.test(f)).sort().map(f => new Uint8Array(readFileSync(path.join(dir, f))));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** The document a `.optimize.tsx` declares, run by the platform's code runner with its relative imports read beside it. */
export async function readOptimization(file) {
    const [{ runCodeSource }, { gatherImports }] = await Promise.all([tsModule('../../domain/document/code/runner.ts'), tsModule('../../domain/document/code/imports.ts')]);
    const dir = path.dirname(file), rel = path.basename(file);
    const read = async p => {
        const abs = path.resolve(dir, p);
        return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
    };
    const text = readFileSync(file, 'utf8');
    const out = runCodeSource({ path: rel, source: text, inputs: {}, files: await gatherImports(rel, text, read) }).document;
    if (out?.format !== 'optimize') throw new Error(`${rel} declares ${out?.format ?? 'nothing'}, not an optimization`);
    return out.document;
}

/** The letter height a text gets on its panel: the declared largest, or smaller so every line fits. */
export async function fittedFormat(text, glance) {
    const { signLayout } = await renderer();
    const lay = signLayout(text, { ...glance, letterHeightMm: glance.letterMm });
    const s = Math.min(1, glance.panelMm[0] / lay.widthMm, glance.panelMm[1] / lay.heightMm);
    return { ...glance, letterHeightMm: Math.round(glance.letterMm * s * 10) / 10 };
}

/** The measured evaluators, by kind: the same function scores a run and its replay. */
export async function measure(evaluator, text, glance, { folder } = {}) {
    if (evaluator.kind === 'glance') {
        const g = glanceModel(text, await fittedFormat(text, glance));
        return { score: g.score, reason: g.reason, observations: g.observations };
    }
    if (evaluator.kind === 'sightline') {
        const f = await fittedFormat(text, glance);
        const legibleM = f.letterHeightMm * LEGIBLE_M_PER_MM;
        const score = Math.round(Math.min(1, legibleM / evaluator.approachM) * 1000) / 1000;
        return { score, reason: `legible from ${legibleM.toFixed(1)} m of a ${evaluator.approachM} m approach (letters ${f.letterHeightMm} mm)`,
            observations: [{ metric: 'letter-height', value: f.letterHeightMm, unit: 'mm' }, { metric: 'legible-distance', value: Math.round(legibleM * 10) / 10, unit: 'm' }] };
    }
    if (evaluator.kind === 'data') {
        const csv = path.resolve(folder, evaluator.data);
        if (!existsSync(csv)) return { score: null, reason: `${evaluator.data} does not exist: unmeasured`, observations: [] };
        const rows = readFileSync(csv, 'utf8').trim().split('\n').slice(1).map(l => {
            const i = l.lastIndexOf(',');
            return { text: l.slice(0, i).replace(/^"|"$/g, '').replace(/""/g, '"'), value: Number(l.slice(i + 1)) };
        }).filter(r => Number.isFinite(r.value));
        const max = Math.max(...rows.map(r => r.value), 0);
        const hit = rows.find(r => r.text === text);
        if (!hit || !max) return { score: null, reason: `${evaluator.data} holds no measured outcome of this text: unmeasured`, observations: [] };
        return { score: Math.round((hit.value / max) * 1000) / 1000, reason: `measured ${hit.value} (the file's best is ${max})`, observations: [{ metric: 'measured-outcome', value: hit.value, unit: 'as recorded' }] };
    }
    return null;
}

const dataUrl = png => `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
const tool = (name, description, properties, required = Object.keys(properties)) => ({ name, description, parameters: { type: 'object', properties, required } });
const VERDICT = tool('verdict', 'Your verdict.', { score: { type: 'number', description: '0 (fails) to 10 (excellent)' }, reason: { type: 'string', description: 'one or two sentences: why' } });
const READING = tool('reading', 'What you read and understood.', { read: { type: 'string', description: 'exactly the words you could read, line breaks as \\n; leave out what you could not read' }, meaning: { type: 'string', description: 'what it tells you to do or know, in your own words' } });

/**
 * Run one optimization. `call(body)` makes a model call (workerCaller, or a test's door); `now` and `id` fix the run's
 * clock and id for a recorded run. Returns `{ run, folder, selection, spentUsd, calls }`.
 */
export async function optimize({ file, doc, call, produce, frames: sample = sampleFrames, now, id, replica = 'optimize', log = () => {} }) {
    const folder = path.dirname(file), name = path.basename(file);
    doc ??= await readOptimization(file);
    const video = doc.medium === 'video';
    if (video && !produce) throw new Error(`${name}: a video optimization needs a producer (workerProducer: the generate door)`);
    const refusals = doc.objectives.flatMap(o => o.evaluators).map(e => judgeRefusal(doc.generator, e.model, e.id)).filter(Boolean);
    if (refusals.length) throw new Error(`${name} refused before any call: ${refusals.join('; ')}`);
    const perRound = doc.candidates ?? 4, rounds = doc.rounds ?? 3;
    const run = await RunWriter.start(folderSink(folder), {
        ofRef: name, reality: 'simulation', kind: 'recipe', id, replica, title: `Optimize ${doc.name}`, ...(now ? { now } : {}),
        simulator: { driver: 'optimize', settings: { medium: doc.medium, generator: doc.generator, candidates: perRound, rounds, budgetUsd: doc.budget.usd, ...(doc.budget.calls != null ? { budgetCalls: doc.budget.calls } : {}) } },
    });
    const s = await run.open(null, EXPERIMENT);
    const clock = now ?? (() => new Date().toISOString());
    const rec = (event, data) => s.append({ src: 'sim', kind: 'event', event, data });
    await rec('experiment.start', {
        experiment: run.id, of: name, brief: doc.brief, message: doc.message ?? null, audience: doc.audience ?? null, medium: doc.medium,
        format: video ? doc.clip : doc.glance, generator: doc.generator, budget: doc.budget,
        objectives: OBJECTIVES.map(n => doc.objectives.find(o => o.name === n) ?? { name: n, evaluators: [] })
            .map(o => ({ name: o.name, combine: o.combine ?? 'min', evaluators: o.evaluators })),
        selection: doc.select,
    });

    let spent = 0, calls = 0, stopped = null;
    class Stop extends Error {}
    /** One logical model call: its own callId (one reservation), its cost recorded as it ends. */
    async function modelCall(purpose, body) {
        if (doc.budget.calls != null && calls >= doc.budget.calls) throw new Stop(`the budget's ${doc.budget.calls} calls are spent`);
        if (spent >= doc.budget.usd) throw new Stop(`the budget's $${doc.budget.usd} is spent ($${spent.toFixed(4)})`);
        calls++;
        const callId = `${run.id}-${String(calls).padStart(3, '0')}`;
        const out = await call({ ...body, callId, final: true, parent: `optimize:${run.id}`, configuration: { harness: 'optimize', tools: (body.tools ?? []).map(t => t.name) } });
        const usd = out.ok ? out.answer.costUsd ?? 0 : 0;
        spent += usd;
        await rec('experiment.cost', { call: callId, purpose, model: body.model, ok: out.ok, usd, usage: out.ok ? out.answer.usage : null, ...(out.ok ? {} : { error: out.error, why: out.why }) });
        if (!out.ok) throw new Stop(`${purpose}: the model door answered ${out.status} ${out.error}${out.why ? `: ${out.why}` : ''}`);
        return out.answer;
    }

    /** The generator agent: it may measure drafts, then answers through `finish`. */
    async function agent(purpose, prompt, finish) {
        const tools = video ? [finish] : [tool('measure_glance', 'Measure a draft with the glance model: fixations, reading time against the glance, letter size and contrast on this panel.', { text: { type: 'string' } }), finish];
        const messages = [{ role: 'user', content: prompt }];
        for (let turn = 0; turn < GENERATOR_TURNS; turn++) {
            const a = await modelCall(purpose, { model: doc.generator, instructions: video ? VIDEO_INSTRUCTIONS : GENERATOR_INSTRUCTIONS, messages, tools, maxTokens: 6000 });
            const done = a.toolCalls?.find(t => t.name === finish.name);
            if (done) return done.args ?? {};
            if (!a.toolCalls?.length) throw new Stop(`${purpose}: the generator answered without ${finish.name}`);
            messages.push({ role: 'assistant', content: a.text ?? '', toolCalls: a.toolCalls });
            const results = [];
            for (const t of a.toolCalls) {
                const draft = String(t.args?.text ?? '');
                const g = t.name === 'measure_glance' ? glanceModel(draft, await fittedFormat(draft, doc.glance)) : null;
                const missing = g ? (await renderer()).missingGlyphs(draft) : [];
                results.push({ id: t.id, content: g ? JSON.stringify({ score: g.score, reason: g.reason, observations: g.observations, ...(missing.length ? { cannotDraw: missing } : {}) }) : `unknown tool ${t.name}` });
            }
            if (turn === GENERATOR_TURNS - 2)
                results.at(-1).content += `\nNo more measurements: your next answer is the ${finish.name} tool.`;
            messages.push({ role: 'user', content: '', toolResults: results });
        }
        throw new Stop(`${purpose}: no ${finish.name} after ${GENERATOR_TURNS} turns`);
    }

    const candidates = [];
    const evaluations = new Map();
    let nextId = 1;
    /** A text candidate is its text; a video candidate is the still's prompt and the motion's (its `text`). */
    const addCandidate = async (x, round, parent) => {
        const c = { candidate: `c${nextId++}`, round, text: String((video ? x.motion : x.text) ?? '').trim(), ...(video ? { still: String(x.still ?? '').trim() } : {}), why: String(x.why ?? ''), ...(parent ? { parent } : {}) };
        candidates.push(c);
        await rec('experiment.candidate', { ...c, by: doc.generator });
        return c;
    };

    /** One evaluation, its observations first; `r` is a measure's or a judge's answer. */
    async function record(c, o, e, source, r, evals, counter) {
        const ids = [];
        // The market manager's observation (docs/market-manager.md § the history): evidence with its values and its
        // provenance; what is not a number (what a judge read, why) rides in data.
        for (const { metric, value, ...rest } of r.observations.filter(ob => Number.isFinite(ob.value))) {
            const oid = `${c.candidate}-o${++counter.n}`;
            ids.push(oid);
            await s.append({ src: 'sim', kind: 'evidence', event: 'observation', by: 'program:optimize', values: { [metric]: value },
                provenance: { source: e.kind === 'glance' || e.kind === 'sightline' ? `the ${e.kind} model` : e.kind === 'data' ? e.data : e.kind === 'picture' ? 'the picture measures' : e.model, way: source, reader: e.model ?? 'program:optimize', at: clock() },
                data: { observation: oid, candidate: c.candidate, evaluator: e.id, ...rest } });
        }
        const ev = { candidate: c.candidate, evaluator: e.id, objective: o.name, source, score: r.score, ...(e.gate != null ? { gate: e.gate } : {}),
            pass: e.gate == null || (r.score != null && r.score >= e.gate), reason: r.reason, evidence: ids, ...(e.model ? { by: e.model } : {}) };
        evals.push(ev);
        await rec('experiment.evaluation', ev);
    }

    /**
     * A clip: the producer makes the still and the clip (each generation recorded as a cost: the generate door states
     * no price and holds no credits, so its usd is null), frames are sampled, measured and shown to the judges.
     */
    async function evaluateVideo(c) {
        const clip = doc.clip;
        let made;
        try {
            made = await produce(c, clip);
        } finally {
            for (const g of made?.generations ?? [{ model: clip.still }])
                await rec('experiment.cost', { call: `${c.candidate}-${g.model}`, purpose: `produce ${c.candidate}`, model: g.model, ok: !!made, usd: null, why: 'the generate door states no price and holds no credits (docs/next/optimization.md)' });
        }
        await s.evidence(`${c.candidate}-clip.mp4`, made.clip, { src: 'sim', kind: 'evidence', event: 'experiment.execution', data: { candidate: c.candidate, still: clip.still, motion: clip.motion, files: made.files ?? null } });
        const pngs = await sample(made.clip, clip.frames, clip.seconds);
        for (const [i, png] of pngs.entries())
            await s.evidence(`${c.candidate}-frame-${String(i + 1).padStart(2, '0')}.png`, png, { src: 'sim', kind: 'evidence', event: 'experiment.execution', data: { candidate: c.candidate, frame: i + 1, of: pngs.length } });
        const { decodePng } = await tsModule('../../domain/2d-core/image/png-rgba.ts');
        const pictures = pictureMeasures(pngs.map(p => decodePng(p)));
        const evals = [], counter = { n: 0 };
        for (const o of doc.objectives)
            for (const e of o.evaluators) {
                if (e.kind === 'picture') {
                    const m = pictures[e.metric];
                    await record(c, o, e, 'measured', { score: m.score, reason: m.reason, observations: [{ metric: e.metric, value: m.value, unit: m.unit }] }, evals, counter);
                } else
                    await record(c, o, e, 'judged', await judgeFrames(e, c, pngs), evals, counter);
            }
        evaluations.set(c.candidate, evals);
        return evals;
    }

    async function judgeFrames(e, c, pngs) {
        const a = await modelCall(`judge ${e.id} ${c.candidate}`, {
            model: e.model, maxTokens: 500, tools: [VERDICT],
            instructions: `You judge a short video from ${pngs.length} frames sampled evenly over its ${doc.clip.seconds} s, in order. Brief: ${doc.brief}. Audience: ${doc.audience ?? 'general'}. Rubric: ${e.rubric}. Low quality, artefacts, incoherent motion and clickbait score low. Answer through the verdict tool.`,
            messages: [{ role: 'user', content: [{ type: 'text', text: `The frames, first to last. What it was asked to show: ${c.text}` }, ...pngs.map(p => ({ type: 'image_url', image_url: { url: dataUrl(p) } }))] }],
        });
        const v = a.toolCalls?.find(t => t.name === 'verdict')?.args ?? {};
        const score = Number.isFinite(v.score) ? Math.max(0, Math.min(1, v.score / 10)) : null;
        return { score, reason: v.reason ?? 'no verdict', observations: [{ metric: e.id, value: score, unit: '0-1', why: v.reason ?? '' }] };
    }

    async function evaluate(c) {
        if (video) return evaluateVideo(c);
        const { renderGlance, signLayout, missingGlyphs } = await renderer();
        const fitted = await fittedFormat(c.text, doc.glance);
        const size = signLayout(c.text, fitted);
        const pixels = glancePixels(fitted, { widthMm: size.widthMm, heightMm: size.heightMm });
        const glanceImg = renderGlance(c.text, fitted, pixels);
        const missing = missingGlyphs(c.text);
        await s.evidence(`${c.candidate}-glance.png`, glanceImg.png, { src: 'sim', kind: 'evidence', event: 'experiment.execution', data: { candidate: c.candidate, renderer: glanceImg.renderer, font: glanceImg.font, pixels, letterHeightMm: fitted.letterHeightMm, distanceM: fitted.distanceM, why: 'one pixel per arcminute at the reading distance', ...(missing.length ? { missingGlyphs: missing } : {}) } });
        const evals = [], counter = { n: 0 };
        for (const o of doc.objectives)
            for (const e of o.evaluators) {
                const m = await measure(e, c.text, doc.glance, { folder });
                // A render that lacks glyphs is not the text: no judge sees it, and the judgement is unscored.
                const r = m ?? (missing.length
                    ? { score: null, reason: `not shown to the judge: the renderer's face (${glanceImg.font}) has no glyph for ${missing.join(' ')}`, observations: [] }
                    : await judge(e, c, glanceImg));
                await record(c, o, e, m ? 'measured' : 'judged', r, evals, counter);
            }
        evaluations.set(c.candidate, evals);
        return evals;
    }

    async function judge(e, c, img) {
        const f = doc.glance;
        if (e.kind === 'read') {
            // Blind: the reader is not told what the text should say.
            const a = await modelCall(`read ${c.candidate}`, {
                model: e.model, maxTokens: 600, tools: [READING],
                instructions: `You are a person walking past. You get one glance of ${f.seconds} s at ${f.distanceM} m. The picture is drawn at the detail your eye resolves at that distance. Report through the reading tool.`,
                messages: [{ role: 'user', content: [{ type: 'text', text: 'What does it say, and what does it tell you?' }, { type: 'image_url', image_url: { url: dataUrl(img.png) } }] }],
            });
            const got = a.toolCalls?.find(t => t.name === 'reading')?.args ?? {};
            const accuracy = readAccuracy(got.read ?? '', c.text);
            const m = await modelCall(`meaning ${c.candidate}`, {
                model: e.model, maxTokens: 400, tools: [VERDICT],
                instructions: 'You compare what a passer-by understood from a sign or post with what it had to tell them. 10: they would act exactly as intended; 0: they would not or would act wrongly. Answer through the verdict tool.',
                messages: [{ role: 'user', content: `It had to tell them: ${doc.message}\nThey understood: ${got.meaning ?? '(nothing)'}` }],
            });
            const v = m.toolCalls?.find(t => t.name === 'verdict')?.args ?? {};
            const meaning = Number.isFinite(v.score) ? Math.max(0, Math.min(1, v.score / 10)) : null;
            const score = meaning == null ? null : Math.min(accuracy, meaning);
            return { score, reason: `read "${got.read ?? ''}" (${Math.round(accuracy * 100)}% of the text); understood "${got.meaning ?? ''}": ${v.reason ?? 'no verdict'}`,
                observations: [{ metric: 'read-back', value: accuracy, unit: '0-1', read: got.read ?? '' }, { metric: 'meaning-match', value: meaning, unit: '0-1', understood: got.meaning ?? '', why: v.reason ?? '' }] };
        }
        if (e.kind === 'judge') {
            const a = await modelCall(`judge ${e.id} ${c.candidate}`, {
                model: e.model, maxTokens: 500, tools: [VERDICT],
                instructions: `You judge short text people read in ${f.seconds} s. Audience: ${doc.audience ?? 'general'}. Rubric: ${e.rubric}. Answer through the verdict tool.`,
                messages: [{ role: 'user', content: [{ type: 'text', text: `The text as shown:\n${c.text}` }, { type: 'image_url', image_url: { url: dataUrl(img.png) } }] }],
            });
            const v = a.toolCalls?.find(t => t.name === 'verdict')?.args ?? {};
            const score = Number.isFinite(v.score) ? Math.max(0, Math.min(1, v.score / 10)) : null;
            return { score, reason: v.reason ?? 'no verdict', observations: [{ metric: e.id, value: score, unit: '0-1', why: v.reason ?? '' }] };
        }
        throw new Error(`evaluator ${e.id}: ${e.kind} has no runner for text`);
    }

    const passed = c => (evaluations.get(c.candidate) ?? []).every(e => e.pass);
    try {
        const fields = video ? { still: { type: 'string', description: 'the prompt of the first frame' }, motion: { type: 'string', description: 'what moves, and how' } } : { text: { type: 'string' } };
        const first = await agent('generate', video ? videoBrief(doc, perRound) : generatorBrief(doc, perRound), tool('propose', `Propose ${perRound} different candidates.`, {
            candidates: { type: 'array', items: { type: 'object', properties: { ...fields, why: { type: 'string' } }, required: [...Object.keys(fields), 'why'] } },
        }));
        for (const x of (first.candidates ?? []).slice(0, perRound)) await addCandidate(x, 1);
        for (const c of [...candidates]) await evaluate(c);
        for (let round = 2; round <= rounds; round++) {
            const failed = candidates.filter(c => c.round === round - 1 && !passed(c));
            if (!failed.length) {
                log(`round ${round - 1}: every candidate passed; no revision`);
                break;
            }
            const asked = failed.map(c => ({ candidate: c.candidate, text: video ? { still: c.still, motion: c.text } : c.text, failed: evaluations.get(c.candidate).filter(e => !e.pass).map(e => `${e.evaluator}: ${e.reason}`) }));
            const rev = await agent(`revise round ${round}`, reviseBrief(doc, asked), tool('revise', 'One revision of each failed candidate.', {
                revisions: { type: 'array', items: { type: 'object', properties: { from: { type: 'string', enum: failed.map(f => f.candidate), description: 'the id of the candidate it revises, exactly' }, ...fields, why: { type: 'string' } }, required: ['from', ...Object.keys(fields), 'why'] } },
            }));
            const named = r => failed.some(f => f.candidate === r.from);
            for (const r of (rev.revisions ?? []).filter(r => !named(r)))
                await rec('experiment.revision', { from: String(r.from ?? ''), to: null, dropped: `it names no failed candidate (${failed.map(f => f.candidate).join(', ')})`, why: String(r.why ?? '') });
            for (const r of (rev.revisions ?? []).filter(named)) {
                const c = await addCandidate(r, round, r.from);
                await rec('experiment.revision', { from: r.from, to: c.candidate, reasons: asked.find(a => a.candidate === r.from).failed, why: c.why });
                await evaluate(c);
            }
        }
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        stopped = e.message;
        log(`stopped: ${stopped}`);
    }

    const start = { objectives: doc.objectives };
    const scored = candidates.map(c => ({ candidate: c.candidate, ...objectivesOf(evaluations.get(c.candidate) ?? [], start.objectives) }));
    const selection = select(scored, doc.select);
    // The experiment's <decision arm at by reason> (docs/market-manager.md), when there is a winner.
    await rec('experiment.selection', { ...selection, decision: selection.winner ? { arm: selection.winner, at: clock(), by: 'program:optimize', reason: selection.reason } : null });
    if (doc.publish && selection.winner) {
        const task = await publishProposal({ folder, name, doc, run: run.id, winner: candidates.find(c => c.candidate === selection.winner), selection, now });
        await rec('experiment.publish-request', { candidate: selection.winner, to: doc.publish.to, task, status: 'awaiting-approval' });
    }
    await rec('experiment.end', { candidates: candidates.length, calls, spentUsd: Math.round(spent * 1e6) / 1e6, ...(stopped ? { stopped } : {}) });
    await run.close({ reason: stopped ? `stopped: ${stopped}` : 'selected' });
    return { run: run.id, folder: path.join(folder, 'runs', run.id), selection, spentUsd: spent, calls, stopped };
}

const GENERATOR_INSTRUCTIONS = 'You write short text that people read in one to three eye movements: street signs, wayfinding, headlines and posts. ' +
    'Every word costs a fixation. Write for the reader\'s need, never for clicks. Measure drafts with measure_glance before you answer.';

const VIDEO_INSTRUCTIONS = 'You direct short videos: a first frame (a still made from your prompt) and the motion that animates it. ' +
    'Write for what the viewer needs from the brief, never for clicks: coherent motion, one clear subject, no text in the picture.';

function videoBrief(doc, n) {
    const c = doc.clip;
    return [`Brief: ${doc.brief}`, doc.audience ? `Audience: ${doc.audience}` : null,
        `The clip: ${c.seconds} s at ${c.aspect}; the still is made by ${c.still} and animated by ${c.motion}.`,
        `Propose ${n} candidates that differ in approach, each a still prompt and a motion prompt, through the propose tool.`].filter(Boolean).join('\n');
}

function generatorBrief(doc, n) {
    const g = doc.glance;
    return [`Brief: ${doc.brief}`, `What the reader must take away: ${doc.message}`, doc.audience ? `Audience: ${doc.audience}` : null,
        `How it is met: a glance of ${g.seconds} s at ${g.distanceM} m, on a panel ${g.panelMm[0]} x ${g.panelMm[1]} mm, letters at most ${g.letterMm} mm (smaller when the text needs more room), ${g.foreground} on ${g.background}.`,
        'The evaluation draws the text in Liberation Sans Bold: Latin, Greek and Cyrillic letters, digits, punctuation and arrows. It has no Chinese, Japanese or Korean glyphs, and a text that uses them cannot be judged.',
        `Use line breaks (\\n) where the panel should break. Propose ${n} candidates that differ in approach, through the propose tool.`].filter(Boolean).join('\n');
}

function reviseBrief(doc, asked) {
    return [`Brief: ${doc.brief}`, `What the reader must take away: ${doc.message}`, 'These candidates failed their evaluators. Revise each once, for the reasons given; keep what worked.',
        ...asked.map(a => `${a.candidate}: ${JSON.stringify(a.text)}\n  failed: ${a.failed.join(' | ')}`), 'Answer through the revise tool.'].join('\n');
}

/** A winner waits for a principal: the run writes a proposed task beside the file (as a scout's proposal is written). */
async function publishProposal({ folder, name, doc, run, winner, selection, now }) {
    const { writeBackDocument } = await tsModule('../../domain/document/code/documents.ts');
    const day = (now ? now() : new Date().toISOString()).slice(0, 10);
    const stem = name.replace(/\.optimize\.[jt]sx$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const idOf = `${day}-publish-${stem}`;
    const dir = path.join(folder, 'proposals', idOf);
    mkdirSync(dir, { recursive: true });
    const row = selection.table.find(r => r.candidate === winner.candidate);
    const fmt = x => (x == null ? 'unmeasured' : x.toFixed(3));
    writeFileSync(path.join(dir, 'README.md'), [`# Publish ${winner.candidate} of ${doc.name}`, '', `To: ${doc.publish.to}`, '', '```', winner.text, '```', '',
        `Quality ${fmt(row.quality)}, distribution ${fmt(row.distribution)}, impact ${fmt(row.impact)}. Rule: ${selection.rule}. ${selection.reason}.`, '',
        `The run: runs/${run}/ beside ${name}. Approving this task lets a principal publish the text; nothing is published before.`, ''].join('\n'));
    const task = { id: idOf, title: `Publish ${winner.candidate} of ${doc.name} to ${doc.publish.to}`, status: 'proposed', priority: 'medium', labels: ['optimize', 'publish'], assignees: ['agent:optimize'], createdBy: 'agent:optimize', readme: 'README.md' };
    const written = writeBackDocument('task', '', null, task, idOf);
    if (written.kind !== 'ok') throw new Error(`the publish proposal's task: ${written.reason}`);
    writeFileSync(path.join(dir, `${idOf}.task.tsx`), written.text);
    return `proposals/${idOf}/${idOf}.task.tsx`;
}

/** A run's entries, read from its experiment stream's strands. */
export function runEntries(runDir) {
    const streams = path.join(runDir, 'streams');
    const lines = readdirSync(streams).filter(d => d.startsWith(`${EXPERIMENT.id}@`))
        .flatMap(d => readFileSync(path.join(streams, d, 'records.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)));
    return entriesOf(lines.sort((a, b) => String(a.hlc).localeCompare(String(b.hlc))));
}

/**
 * Replay a recorded run: its selection derived again from its evaluations, and its measured evaluations measured again
 * from each candidate's text and the run's recorded format. No model is called.
 */
export async function replayRun(runDir) {
    const entries = runEntries(runDir);
    const start = entries.find(e => e.event === 'experiment.start');
    const evaluators = new Map(start.objectives.flatMap(o => o.evaluators.map(e => [e.id, e])));
    const folder = path.dirname(path.dirname(runDir));
    const remeasured = new Map();
    for (const e of entries.filter(x => x.event === 'experiment.evaluation' && x.source === 'measured')) {
        const c = entries.find(x => x.event === 'experiment.candidate' && x.candidate === e.candidate);
        remeasured.set(`${e.evaluator}|${e.candidate}`, await measure(evaluators.get(e.evaluator), c.text, start.format, { folder }));
    }
    return replay(entries, { measure: (id, c) => remeasured.get(`${id}|${c.candidate}`) });
}

/**
 * `commandagi optimize <file.optimize.tsx> [--api URL]`: one run beside the file; `commandagi optimize replay <run folder>`:
 * the run's selection and measured evaluations derived again. Prints JSON.
 */
export async function optimizeCli(rest, { write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n') } = {}) {
    const flag = (n, d) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : d);
    if (rest[0] === 'replay') {
        const out = await replayRun(path.resolve(rest[1]));
        write({ replays: out.diffs.length === 0, diffs: out.diffs, winner: out.selection?.winner ?? null, reason: out.selection?.reason ?? null, spentUsd: out.spentUsd });
        if (out.diffs.length) process.exitCode = 1;
        return;
    }
    const file = rest.find(a => /\.optimize\.[jt]sx$/i.test(a));
    if (!file) throw new Error('usage: commandagi optimize <file.optimize.tsx> [--api URL] | commandagi optimize replay <run folder>');
    const key = accountKey();
    if (!key) throw new Error('this host holds no account key (COMMANDAGI_API_KEY or host.json): model calls go through the account\'s model door');
    const api = flag('--api', process.env.COMMANDAGI_BASE_URL || 'https://api.commandagi.com');
    const out = await optimize({ file: path.resolve(file), call: workerCaller({ api, key }), produce: workerProducer({ api, key }), log: m => process.stderr.write(`${m}\n`) });
    write({ run: out.folder, winner: out.selection.winner, rule: out.selection.rule, reason: out.selection.reason, table: out.selection.table, calls: out.calls, spentUsd: out.spentUsd, ...(out.stopped ? { stopped: out.stopped } : {}) });
}
