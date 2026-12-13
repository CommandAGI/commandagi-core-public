/**
 * The grounding harness: one screenshot and one target description to one point. It is the protocol ScreenSpot and
 * ScreenSpot-Pro score (a click inside the target box), asked of a model that is made to ground rather than to plan:
 * no history, no second screenshot, no accessibility tree, no OCR. It is the number a grounding model earns on its
 * own, and the reference the router's observation paths are compared against.
 *
 * Four prompt profiles, because a grounding model is trained to answer in its own shape:
 *   ui-tars  bytedance/ui-tars-1.5-7b's own action template, `click(start_box='<|box_start|>(x,y)<|box_end|>')`;
 *            it answers in the screenshot's own pixels (measured on the frozen subset: 12 of 36 hits at scale 1.0,
 *            0 at any 0–1000 reading), so its prompt asks for pixels and its answer is read as pixels: a prompt must
 *            state the scale the harness reads; a 0–1000 line changed nothing (17 / 52 with that line, 14 / 52
 *            without, on 2026-10-27)
 *   os-atlas OS-Atlas-Pro's own grounding question; it answers a box `(x1,y1),(x2,y2)` on 0–1000, read as its centre
 *   json      a point as JSON; the model is told the image's size and answers on a 0–1000 scale
 *   claude    the same JSON question in pixels for the owner's Claude Code login (`models.claude`, `via: 'claude'`)
 * A coordinate pair over 1000 is read as pixels whatever the profile says: no 0–1000 point can be.
 */
export const meta = {
    name: 'grounding',
    about: 'one screenshot and one target description to one point: the grounding model\'s own score',
    models: ['vision', 'claude']
};

export const TARS_PROMPT = `You are a GUI agent. You are given a task and a screenshot. You need to point at the target that completes the task.

## Output Format
Thought: ...
Action: ...

## Action Space
click(start_box='<|box_start|>(x,y)<|box_end|>')

Coordinates are pixels of the screenshot: (0,0) is the top left, x to the right, y down.

## User Instruction
`;

const jsonPrompt = (instruction, width, height) => `Point at the target that answers this task: ${instruction}

The screenshot is ${width}×${height} pixels. Answer with ONE JSON object and nothing else:
{"point": [x, y]}
x and y are on a 0-1000 scale of the image's width and height (0,0 is the top left).`;

const claudePrompt = (instruction, width, height) => `Point at the target that answers this task: ${instruction}

The screenshot is ${width}×${height} pixels. Answer with ONE JSON object and nothing else:
{"point": [x, y]}
x and y are pixel coordinates of the image (0,0 is the top left, x to the right, y down).`;

const atlasPrompt = (instruction) => `In this UI screenshot, what is the position of the element corresponding to the command "${instruction}" (with bbox)?`;

export const profileOf = (model = '') => /ui-tars/i.test(model) ? 'ui-tars' : /os-atlas/i.test(model) ? 'os-atlas' : 'json';

/** The model's answer → a point on a 0–1000 scale (the profile's scale), or null. */
export function parsePoint(text) {
    const s = String(text ?? '');
    const box = s.match(/<point>\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*<\/point>/i)
        ?? s.match(/start_box\s*=\s*'?\s*\(?\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i);
    const pair = box ?? s.match(/"point"\s*:\s*\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i) ?? s.match(/\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)/)
        ?? s.match(/\b(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\b/);
    if (!pair)
        return null;
    // A box (OS-Atlas: `(x1,y1),(x2,y2)`) is read as its centre.
    const two = !box && s.match(/\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)\s*,\s*\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)/);
    if (two)
        return { x: (Number(two[1]) + Number(two[3])) / 2, y: (Number(two[2]) + Number(two[4])) / 2 };
    const x = Number(pair[1]), y = Number(pair[2]);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/** A point as the harness reads it → pixels of the frame. `scale` is what the profile asked for. */
export function toPixels(point, { width, height, scale = 'normalized' }) {
    if (!point)
        return null;
    if (scale === 'pixels' || point.x > 1000 || point.y > 1000)
        return { x: Math.round(point.x), y: Math.round(point.y) };
    return { x: Math.min(width, Math.max(0, Math.round(point.x / 1000 * width))), y: Math.min(height, Math.max(0, Math.round(point.y / 1000 * height))) };
}

export async function run({ goal, computer, models, limits = {}, log = () => { } }) {
    const shot = await computer.screenshot();
    const model = limits.model ?? null, via = limits.via ?? 'vision';
    const profile = profileOf(model ?? '');
    const prompt = profile === 'ui-tars' ? `${TARS_PROMPT}${goal}` : profile === 'os-atlas' ? atlasPrompt(goal)
        : (via === 'claude' ? claudePrompt : jsonPrompt)(goal, shot.width, shot.height);
    let answer;
    try {
        answer = via === 'claude'
            ? await models.claude(prompt, { images: [shot.png], model: model ?? undefined })
            : await models.vision([{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image', png: shot.png }] }], { model: model ?? undefined, maxTokens: 200 });
    }
    catch (e) {
        log({ kind: 'model_error', error: e.message });
        return { done: false, final: `model error: ${e.message}`, steps: 0 };
    }
    log({ kind: 'model', ms: answer.ms, usd: answer.usd, said: String(answer.text).slice(0, 300) });
    const said = parsePoint(answer.text);
    const point = toPixels(said, { width: shot.width, height: shot.height, scale: via === 'claude' || profile === 'ui-tars' ? 'pixels' : 'normalized' });
    if (!point) {
        log({ kind: 'no_point', said: String(answer.text).slice(0, 300) });
        return { done: false, final: 'the answer held no point', steps: 0 };
    }
    const r = await computer.act({ verb: 'click', x: point.x, y: point.y });
    log({ kind: 'act', action: { verb: 'click', ...point }, status: r.status, changed: r.changed ?? null });
    return { done: true, final: `${point.x},${point.y}`, steps: 1 };
}
