/**
 * THE MODULAR BODY'S DESIGNER (docs/mech-engineer.md § the body's style): a model chooses how the body looks for the
 * request (its shell, proportion, radii, colours and face, from ./body-style.mjs), sees each try drawn by the kernel in
 * its colours, judges it against the rubric below, and keeps one. The geometry, the fit, the mounts and the print rules
 * stay the step's (./mechanical.mjs `bodyStep`): the model chooses only within them, and a value out of them is moved
 * and reported. Then the chosen look is made in full (STEP, STL, the checks).
 *
 * On the job's edge (./engineering-agents.mjs): each model call is a step; each try is one host call `body.step` with
 * `preview` (a short container call in the Workflow). Bounded: at most MAX_TRIES tries, MAX_TURNS model calls and
 * CAP_USD. Whatever the model does, the body is made: with no look kept (a refusal, the cap, a broken answer) it is the
 * plain soft box, and a look whose full build fails falls back to it, so a job passes no less often than before.
 */
import { DESIGN_TOOL, PALETTE, RULES, SHELLS } from './body-style.mjs';

export const MAX_TRIES = 3, MAX_TURNS = 6, CAP_USD = 1.5;

/** The rubric the model designs to, and the A/B's judge scores by (docs/verification.md 2026-11-13, cute bodies). */
export const RUBRIC = [
    ['silhouette', 'reads at a glance as one friendly object, not a box of parts: a clear, simple outline with soft corners'],
    ['proportion', 'pleasing ratios (no flat slab, no tall tower; height about 0.4 to 0.8 of the short side for a desk object), the face or display where the eye lands'],
    ['radii', 'generous plan corners and softened edges, consistent across box and lid'],
    ['seams and parts', 'few parts and seams; the box-lid line reads as a deliberate band, inserts are worth their part'],
    ['colour and material', 'a palette of two or three filament colours that suit the product (calm for a sensor, playful for a toy), good contrast for a face'],
    ['character', 'where the product is a companion, gadget or toy: a face or a hint of one, placed and sized well; none where it would be silly (a tool, a meter)'],
    ['printability', 'prints with no support on a hobby printer: the rules hold (the step reports anything it had to move)'],
];

const brief = () => `You design how a small 3D-printed electronic product looks: a HeyFabLab robot or gadget that a person will want on their desk. Customers care about "cute, and it works" far more than about records of weight or pins.

The body is a printed box (printed opening up) and its lid (printed plate down), sized by the step around the person's modules, with a boss under each module's holes, a slot for the USB-C cable, an opening in the lid over each module that needs the outside (a display's window, a sensor's aperture or vents, a speaker's grille) and a thin skin over a light ring (a light lid colour glows). You choose only how it looks, with the tool design_body:
- the shell: ${Object.entries(SHELLS).map(([k, v]) => `${k} (${v})`).join('; ')};
- its proportion: width and depth may grow up to ${RULES.growMax} x what the modules need; the height defaults to ${RULES.heightShare} of the short side and may reach ${RULES.tallMax} of it (the volume at most ${RULES.volumeMax} x what the modules need);
- its radii: the plan corner radius; the floor's and the lid's top edge rounding (each at most ${RULES.bedEdgeMaxMm} mm: those faces print on the bed); the lid's plate ${RULES.lidMm[0]} to ${RULES.lidMm[1]} mm;
- its colours, from these PLA filaments: ${Object.keys(PALETTE).join(', ')} (body, lid, and the accent of the eyes);
- a face on the front: none, eyes, or eyes and blush cheeks (eyes are press-fit discs in the accent colour).

What tends to read well on a desk (judge it in the pictures, do not copy it): a body colour that says what the product is about, a lid in a second colour or a lighter tint as a band, an accent that contrasts strongly with the body (dark eyes on a light body, light on dark); eyes about an eighth to a sixth of the front's width, a little above its middle; a height near half the short side rather than a slab.

Score yourself against this rubric (each 1 to 5) and design to it:
${RUBRIC.map(([k, v], i) => `${i + 1}. ${k}: ${v}`).join('\n')}

Work: call design_body with your first choice for this product; you will see it drawn from the front and three-quarter, in its colours, with what the step moved. Change what the pictures show is weak and draw again, at most ${MAX_TRIES} tries in all. Then call finish with the try to keep. Choose for this product, not a template: a CO2 owl and a plant waterer should not look the same, and no colour is the default. Before finish, look hard at the pictures: if any rubric item is under 4, draw again. Do not add features the tool does not have.`;

const FINISH = { description: 'Keep one of your tries as the body: it is made in full (STEP, STL, the checks).', parameters: { type: 'object', properties: { keep: { type: 'integer', description: 'the try number to keep (1-based)' }, scores: { type: 'object', description: 'your 1-5 score for each rubric item of the kept try, by its name', properties: Object.fromEntries(RUBRIC.map(([k]) => [k, { type: 'integer' }])) }, why: { type: 'string' } }, required: ['keep', 'scores', 'why'] } };

const parsedArgs = s => { try { return JSON.parse(s || '{}'); } catch { return null; } };

/**
 * The step. `a`: { modular, folder, stem, proposal }. `chat`: the step's model (`step: 'body'` picks it at the job's
 * door). → bodyStep's answer, with `usd` (what the model calls cost) and `styling: { tries, kept, scores, stopped }`.
 */
export async function designBody({ edge, chat, a, say = () => { } }) {
    const host = (style, preview) => edge.host('body.step', { modular: a.modular, folder: a.folder, stem: a.stem, style, preview }, { say });
    const plain = async (why, extra = {}) => ({ ...(await host(null, false)), styling: { ...extra, stopped: why } });
    if (!chat)
        return plain('no model for the body step');
    const p = a.proposal ?? {};
    const modules = (a.modular?.modules ?? []).filter(m => m.category !== 'connector').map(m => `- ${m.name} (${m.category}${m.dims ? `, ${m.dims.wMm} x ${m.dims.dMm} x ${m.dims.hMm} mm` : ''})`).join('\n');
    const task = `The product: ${p.title ?? a.modular?.title ?? a.stem}${p.tagline ? ` — ${p.tagline}` : ''}\n${p.summary ?? a.modular?.form ?? ''}\n\nIts modules:\n${modules}\n\nDesign its look.`;
    const tools = [{ type: 'function', function: { name: 'design_body', ...DESIGN_TOOL } }, { type: 'function', function: { name: 'finish', ...FINISH } }];
    const convo = [{ role: 'system', content: brief() }, { role: 'user', content: task }];
    const tries = [];
    let usd = 0, kept = null, scores = null, stopped = 'answered', pushed = false;
    for (let turn = 0; ; turn++) {
        if (turn >= MAX_TURNS) { stopped = `the turn limit (${MAX_TURNS})`; break; }
        if (usd > CAP_USD) { stopped = `the spend cap ($${CAP_USD})`; break; }
        let answer;
        try {
            answer = await edge.step('body model', () => chat({ messages: convo, tools, maxTokens: 4000, step: 'body' }));
        }
        catch (e) {
            stopped = `the model was not reached: ${e.message}`;
            break;
        }
        usd += typeof answer.usage?.cost === 'number' ? answer.usage.cost : 0;
        const msg = answer.choices?.[0]?.message ?? {};
        const calls = msg.tool_calls ?? [];
        convo.push({ role: 'assistant', content: String(msg.content ?? ''), ...(calls.length ? { tool_calls: calls } : {}) });
        if (!calls.length) { stopped = 'the model answered without a tool'; break; }
        const pictures = [];
        let done = false;
        for (const call of calls) {
            const args = parsedArgs(call.function?.arguments);
            let result;
            if (call.function?.name === 'design_body' && args && tries.length < MAX_TRIES) {
                const r = await host(args, true).catch(e => ({ error: e.message }));
                tries.push({ style: args, look: r.look ?? null, fit: r.fit ?? null, error: r.error ?? r.why ?? null, views: (r.views ?? []).map(v => v.file) });
                result = r.error || r.why ? { try: tries.length, error: r.error ?? r.why } : { try: tries.length, look: r.look, fit: r.fit, parts: r.parts, triesLeft: MAX_TRIES - tries.length };
                if (r.views?.length)
                    pictures.push({ n: tries.length, views: r.views });
                say(`body look ${tries.length}: ${args.shell}, ${args.colors?.body ?? '?'}/${args.colors?.lid ?? '?'}, face ${args.face?.kind ?? 'none'}${r.error || r.why ? ` (${r.error ?? r.why})` : ''}`);
            }
            else if (call.function?.name === 'design_body')
                result = { error: args ? `no tries left (${MAX_TRIES}): call finish` : 'the arguments were not JSON: call it again' };
            else if (call.function?.name === 'finish' && args) {
                const t = tries[(args.keep ?? 0) - 1];
                const low = Object.entries(args.scores ?? {}).filter(([, s]) => typeof s === 'number' && s < 4);
                if (!t || t.error)
                    result = { error: `try ${args.keep} is not one that drew: ${tries.map((x, i) => `${i + 1}${x.error ? ' (failed)' : ''}`).join(', ') || 'none yet'}` };
                else if (low.length && tries.length < MAX_TRIES && !pushed) {
                    // The loop's one rule of judgement: a look the model itself scores under 4 is drawn again while tries are left (once).
                    pushed = true;
                    result = { error: `you scored ${low.map(([k, s]) => `${k} ${s}`).join(', ')}: draw again to fix that (${MAX_TRIES - tries.length} tries left), then finish` };
                }
                else {
                    kept = args.keep;
                    scores = args.scores ?? null;
                    result = { kept };
                    done = true;
                }
            }
            else
                result = { error: `no tool ${call.function?.name}` };
            convo.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
        if (done)
            break;
        // The newest try's pictures only: an older picture is dropped, so the conversation stays short.
        for (const m of convo)
            if (Array.isArray(m.content) && m.content.some(c => c.type === 'image_url'))
                m.content = m.content.filter(c => c.type !== 'image_url').concat([{ type: 'text', text: '(an earlier try\'s pictures, dropped)' }]);
        const last = pictures.at(-1);
        if (last)
            convo.push({ role: 'user', content: [{ type: 'text', text: `Try ${last.n}, drawn by the kernel in its colours: ${last.views.map(v => v.name).join('; ')}. Judge it against the rubric; draw again or finish.` }, ...last.views.map(v => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${v.png}` } }))] });
    }
    const record = { tries, kept, scores, stopped, usd: Math.round(usd * 10000) / 10000 };
    if (!kept) {
        // No try kept: the last one that drew, else the plain box.
        const last = tries.map((t, i) => [t, i + 1]).filter(([t]) => !t.error).at(-1);
        if (!last)
            return { ...(await plain(stopped, record)), usd };
        kept = record.kept = last[1];
    }
    const made = await host(tries[kept - 1].style, false);
    if (made.verdict === 'pass')
        return { ...made, usd, styling: record };
    // The look did not make in full: the plain box, which the step made before looks existed, so a job still passes.
    say(`body look ${kept} did not pass in full (${made.why ?? made.error ?? made.verdict}): the plain soft box instead`);
    return { ...(await plain(`look ${kept} did not pass in full: ${made.why ?? made.error ?? made.verdict}`, record)), usd };
}
