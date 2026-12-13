/**
 * The baseline harness of the computer-use bake-off (../README.md): the eval's first model policy under the contract.
 * One screenshot in, one action out, every step: the model sees the frame (1280×720 of the 1920×1080 screen) and
 * answers one action in Anthropic's computer-toolset vocabulary (`actionOf` maps it to a computer-use action). It uses
 * no accessibility tree, no browser and no shell: it is the number the other harnesses beat.
 */
import { createStalls, isAttempt, targetHolds, targetRefused } from '../reliability.mjs';

export const meta = {
    name: 'baseline',
    about: 'one action per screenshot: the frame to a vision model, its one action to the driver, repeat',
    models: ['vision']
};

const pt = (c) => Array.isArray(c) && c.length === 2 && c.every(Number.isFinite) ? { x: Math.round(c[0]), y: Math.round(c[1]) } : null;
const modsOf = (text) => typeof text === 'string' && text.trim() ? { mods: text.trim().toLowerCase().replace(/\s*\+\s*/g, '+') } : {};

/** One toolset call (`name`, `input`) → a computer-use action, { screenshot: true }, or { refuse: why }. */
export function actionOf(name, input = {}) {
    const at = pt(input.coordinate);
    switch (name) {
        case 'screenshot': return { screenshot: true };
        case 'left_click': return at ? { verb: 'click', ...at, ...modsOf(input.text) } : { refuse: 'left_click needs coordinate [x, y]' };
        case 'double_click': case 'triple_click': case 'right_click': case 'middle_click':
            return at ? { verb: name, ...at, ...modsOf(input.text) } : { refuse: `${name} needs coordinate [x, y]` };
        case 'mouse_move': return at ? { verb: 'move', ...at } : { refuse: 'mouse_move needs coordinate [x, y]' };
        case 'left_click_drag': {
            const from = pt(input.start_coordinate);
            return from && at ? { verb: 'drag', x: from.x, y: from.y, toX: at.x, toY: at.y, ...modsOf(input.text) } : { refuse: 'left_click_drag needs start_coordinate and coordinate' };
        }
        case 'scroll': {
            const n = Math.max(1, Math.min(50, Math.round(Number(input.scroll_amount) || 3))), d = input.scroll_direction;
            const delta = d === 'down' ? { dy: n } : d === 'up' ? { dy: -n } : d === 'right' ? { dx: n } : d === 'left' ? { dx: -n } : null;
            return delta ? { verb: 'scroll', ...(at ?? {}), ...delta, ...modsOf(input.text) } : { refuse: 'scroll_direction is up, down, left or right' };
        }
        case 'left_mouse_down': return { verb: 'mouse_down', ...(at ?? {}), button: 'left' };
        case 'left_mouse_up': return { verb: 'mouse_up', ...(at ?? {}), button: 'left' };
        case 'type': return { verb: 'type', text: String(input.text ?? '') };
        case 'key': return { verb: 'key', key: String(input.text ?? input.key ?? '') };
        case 'wait': return { verb: 'wait', ms: Math.round(Math.min(10, Number(input.duration) || 1) * 1000) };
        default: return { refuse: `${name} is not offered by this computer; use left_click, double_click, triple_click, right_click, middle_click, mouse_move, left_click_drag, left_mouse_down, left_mouse_up, scroll, type, key or wait` };
    }
}

const system = (w, h) => `You operate a Linux desktop. Each turn you get the screen as a ${w}×${h} image. Send normalized coordinates from 0 to 1000 on BOTH axes: (0,0) is the image's top left and (1000,1000) is its bottom right, x to the right, y down. Answer with ONE JSON object and nothing else:
{"thought": "<one short sentence>", "action": "<name>", ...arguments}
Actions: left_click {coordinate:[x,y], text?: "shift"|"ctrl"}, double_click, triple_click, right_click {coordinate}, mouse_move {coordinate}, left_click_drag {start_coordinate:[x,y], coordinate:[x,y]}, left_mouse_down {coordinate?}, left_mouse_up {coordinate?}, scroll {coordinate, scroll_direction: up|down|left|right, scroll_amount}, type {text}, key {text: e.g. "Return", "ctrl+a", "Tab"}, wait {duration: seconds}.
When the task is done, answer {"thought": "...", "action": "done", "final": "<one sentence>"}. If it cannot be done, answer {"action": "fail", "final": "<why>"}.
Do one action a turn. After each action you see the new screen.`;

/** The model's JSON (it may wrap it in a code fence or add words around it). */
export function parseAnswer(text) {
    const s = String(text ?? '');
    const start = s.indexOf('{'), end = s.lastIndexOf('}');
    if (start < 0 || end <= start)
        return null;
    try {
        return JSON.parse(s.slice(start, end + 1));
    }
    catch {
        return null;
    }
}

export async function run({ goal, computer, models, limits = {}, log = () => { }, verifyTarget }) {
    const maxSteps = limits.steps ?? 15, until = Date.now() + (limits.seconds ?? 300) * 1000;
    const history = [];
    const stalls = createStalls();
    let steps = 0, shot = await computer.screenshot();
    for (let turn = 0; turn < maxSteps + 5 && steps < maxSteps && Date.now() < until; turn++) {
        const recent = history.slice(-12).map((h, i) => `${i + 1}. ${h}`).join('\n');
        const messages = [
            { role: 'system', content: system(shot.width, shot.height) },
            { role: 'user', content: [{ type: 'text', text: `Task: ${goal}\n${recent ? `What you did so far:\n${recent}\n` : ''}The screen now:` }, { type: 'image', png: shot.png }] }
        ];
        let answer;
        try {
            answer = await models.vision(messages, { maxTokens: 400 });
        }
        catch (e) {
            log({ kind: 'model_error', error: e.message });
            return { done: false, final: `model error: ${e.message}`, steps };
        }
        const a = parseAnswer(answer.text);
        log({ kind: 'model', ms: answer.ms, usd: answer.usd, said: String(answer.text).slice(0, 300) });
        if (!a?.action) {
            history.push(`(your answer was not one JSON action: ${String(answer.text).slice(0, 80)})`);
            continue;
        }
        if (a.action === 'done' || a.action === 'fail') {
            // The screen model's "done" is a claim: the target's own report decides, and a claim it refuses ends no run.
            if (a.action === 'done' && (await targetHolds(verifyTarget)) === false) {
                history.push(targetRefused);
                continue;
            }
            return { done: a.action === 'done', final: String(a.final ?? a.thought ?? '').slice(0, 300), steps };
        }
        const pixelPoint = c => Array.isArray(c) && c.length === 2 && c.every(n => Number.isFinite(n) && n >= 0 && n <= 1000)
            ? [Math.min(shot.width - 1, Math.round(c[0] * shot.width / 1000)), Math.min(shot.height - 1, Math.round(c[1] * shot.height / 1000))] : null;
        const action = actionOf(a.action, { ...a, ...(a.coordinate ? { coordinate: pixelPoint(a.coordinate) } : {}), ...(a.start_coordinate ? { start_coordinate: pixelPoint(a.start_coordinate) } : {}) });
        if (action.refuse) {
            history.push(`${a.action}: refused (${action.refuse})`);
            continue;
        }
        if (action.screenshot) {
            shot = await computer.screenshot();
            continue;
        }
        // A click that changed nothing is not repeated: the model is told to take another way, and it is not sent.
        if (isAttempt(action.verb) && stalls.blocked(action)) {
            history.push(`${a.action}: not sent again, because the same action changed nothing on the screen; take another way (a different place, a key, or the control's own action)`);
            log({ kind: 'stall', action });
            continue;
        }
        steps++;
        const r = await computer.act(action, { screenshot: true });
        stalls.note(action, r);
        log({ kind: 'act', action, status: r.status, changed: r.changed ?? null, error: r.error });
        history.push(`${a.action} ${JSON.stringify(Object.fromEntries(Object.entries(a).filter(([k]) => !['action', 'thought'].includes(k))))} → ${r.error ? `error: ${r.error}` : r.changed ? 'the screen changed' : 'nothing changed on the screen: do not repeat this action'}`);
        shot = r.png ? { id: r.frame.id, png: r.png, width: r.frame.width, height: r.frame.height } : await computer.screenshot();
    }
    return { done: false, final: 'out of steps or time', steps };
}
