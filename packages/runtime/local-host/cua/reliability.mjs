/**
 * The reliability patterns every harness of the bench shares (README.md § a harness; docs/computer-use.md § what an
 * action changed), one implementation so a harness cannot close one failure class and leave another open.
 *
 *  - **The focus guard.** An action names the window it is meant for (`window`), so the driver refuses it, with nothing
 *    sent, when another window holds the focus. `windowOf` turns the window an observation named into that pattern.
 *  - **A stalled action is evidence, not a step.** A driver answer of `changed: false` means the action reached
 *    nothing; `createStalls` remembers it, and a harness asks `blocked` before it sends the same action again, then
 *    `alternateRoute` offers another way to do the same thing (an element's press instead of a click in its box).
 *  - **Long forms are bounded by their fields, not by a fixed number of steps.** `fieldBudget` gives a task one or
 *    two actions per field plus what navigation needs, so an eleven-field form is never ended by a fifteen-step limit.
 *  - **The target decides the end of a task.** `targetHolds` reads the eval's own door to the target's verdict; a
 *    harness's "done" is its claim, never the answer (docs/computer-use.md § the eval).
 */

/** A window title as an action's `window` pattern: the whole title, with regex characters taken literally. */
export const windowPattern = (seen) => {
    const title = typeof seen?.window === 'string' ? seen.window : typeof seen?.window?.title === 'string' ? seen.window.title : null;
    return title ? `^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$` : null;
};

/**
 * The verbs that aim at something and so should change the screen. A `move` or a `wait` may leave it as it was, and
 * `changed: false` says nothing about them; a click, a press, a set_text or a drag that changes nothing reached nothing.
 */
export const isAttempt = (verb) => ['click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'press', 'set_text', 'drag'].includes(verb);

/** One action's identity for the stall ledger: the verb, where it acts, and the text or key it carries. */
export const actionKey = (a) => {
    const where = a?.element ? `element:${a.element}` : a?.x !== undefined ? `${a.x},${a.y}` : '';
    return [a?.verb ?? '', where, a?.key ?? '', a?.text ?? '', a?.mods ?? ''].join('|');
};

/**
 * Remember what the driver answered. `changed === false` is a stall (the action reached nothing); a `changed: true`
 * clears the same action, so an action that worked once is not held against it later.
 */
export function createStalls() {
    const stalls = new Map();
    return {
        /** Note one driver answer. → { stalled, key, times } */
        note(action, result) {
            const changed = result?.steps ? result.steps.at(-1)?.changed : result?.changed;
            const key = actionKey(action);
            if (changed === false) {
                const times = (stalls.get(key) ?? 0) + 1;
                stalls.set(key, times);
                return { stalled: true, key, times };
            }
            if (changed === true)
                stalls.delete(key);
            return { stalled: false, key };
        },
        /** The key of an action that already changed nothing, or null. A harness does not send it again. */
        blocked(action) {
            return stalls.has(actionKey(action)) ? actionKey(action) : null;
        },
        /** The actions that changed nothing, newest last, for a planner's history. */
        keys() {
            return [...stalls.keys()];
        },
        clear() {
            stalls.clear();
        }
    };
}

const center = (box) => ({ x: Math.round(box[0] + box[2] / 2), y: Math.round(box[1] + box[3] / 2) });
const inside = (box, x, y) => box && x >= box[0] && y >= box[1] && x < box[0] + box[2] && y < box[1] + box[3];

/**
 * Another route for the same intent on this screen, after one changed nothing: a click in an element's box becomes
 * the element's own press, and a press on an element that has a box becomes a click at the box's centre. Anything
 * else has no automatic alternative (the planner must choose one from the observation), so it answers null.
 */
export function alternateRoute(action, seen = null) {
    const items = seen?.items ?? seen?.elements ?? [];
    if (!action || typeof action !== 'object')
        return null;
    if (action.element) {
        const item = items.find((i) => i.id === action.element);
        if (!item?.box || action.verb !== 'press')
            return null;
        const { element: _drop, ...rest } = action;
        return { ...rest, verb: 'click', ...center(item.box) };
    }
    if (action.verb === 'click' && action.x !== undefined) {
        const item = items.find((i) => Array.isArray(i.box) && inside(i.box, action.x, action.y) && i.actions?.includes('press'));
        if (!item)
            return null;
        const { x: _x, y: _y, ...rest } = action;
        return { ...rest, verb: 'press', element: item.id };
    }
    return null;
}

/** The steps a form of `fields` fields is allowed: two actions each (a click and its typing) plus two to submit. */
export const fieldBudget = (fields) => (Number(fields) > 0 ? Number(fields) * 2 + 2 : 0);

/**
 * The target's verdict through the eval's door. → true | false | null (null: this run has no target door, so the
 * harness's claim is all there is and it says so). A verifier that throws is a refusal, never a pass.
 */
export async function targetHolds(verifyTarget) {
    if (typeof verifyTarget !== 'function')
        return null;
    try {
        return (await verifyTarget()) === true;
    }
    catch {
        return false;
    }
}

/** The line a planner reads when it claimed a task the target does not show. */
export const targetRefused = 'You said the task is done, but the target does not show it: keep working, or say why it cannot be done.';
