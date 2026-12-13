/**
 * A read-only browse of one page over the Chrome DevTools Protocol (docs/computer-use.md § read-only browsing): what a
 * page adapter's read may do in a person's own signed-in browser. Pure: the verbs, the one CDP call each verb is, and
 * the guard every call passes before the host driver (packages/runtime/local-host/page-render.mjs `cdpBrowse`) sends
 * it.
 *
 * The verbs are `open` (a new tab at the page's address, once), `read` (the page's address, title and the outer HTML
 * of the elements one CSS selector picks), `scroll` (a mouse wheel turn), `close` (the tab this browse opened). Nothing
 * else is sent. A click, a key, typed text, a navigation after `open`, a form, a script other than the one read
 * expression: each changes or may change state on the site, and the guard refuses it by name. A refusal is a thrown
 * error with `status: 403`; the driver never sends the call.
 */

export const READ_VERBS = Object.freeze(['open', 'read', 'scroll', 'close']);

/** A CSS selector the read takes: selector characters only; it is written into the script as a JSON string. */
const SELECTOR = /^[A-Za-z0-9_\-[\]="'.#:>*, ()]{1,200}$/;

const refuse = message => { throw Object.assign(new Error(message), { status: 403 }); };

/** The one script a read evaluates: the page's address, its title and the outer HTML of what `pick` selects. */
export function readExpression(pick) {
    if (typeof pick !== 'string' || !SELECTOR.test(pick)) refuse(`a read-only browse reads a plain CSS selector, not ${JSON.stringify(pick)}`);
    return `JSON.stringify({ href: location.href, title: document.title, parts: Array.from(document.querySelectorAll(${JSON.stringify(pick)}), e => e.outerHTML) })`;
}

/** The CDP call of one verb: { method, params }, or a refusal for any verb that is not a read. */
export function browseCall(verb, args = {}) {
    if (verb === 'open') {
        if (typeof args.url !== 'string' || !/^https:\/\//.test(args.url)) refuse(`open takes an https address, not ${JSON.stringify(args.url)}`);
        return { method: 'Target.createTarget', params: { url: args.url } };
    }
    if (verb === 'read') return { method: 'Runtime.evaluate', params: { expression: readExpression(args.pick), returnByValue: true } };
    if (verb === 'scroll') {
        const dy = Number(args.deltaY ?? 800);
        if (!Number.isFinite(dy) || dy <= 0 || dy > 4000) refuse(`a scroll turns the wheel down by 1 to 4000 px, not ${args.deltaY}`);
        return { method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', x: 400, y: 400, deltaX: 0, deltaY: dy } };
    }
    if (verb === 'close') {
        if (typeof args.targetId !== 'string' || !args.targetId) refuse('close names the tab this browse opened');
        return { method: 'Target.closeTarget', params: { targetId: args.targetId } };
    }
    return refuse(`a read-only browse refuses ${JSON.stringify(verb)}: it reads only (${READ_VERBS.join(', ')}), and a ${verb} may change state on the site`);
}

/**
 * The guard of every call the driver sends: null when `{ method, params }` is a read verb's call (for `open`, the
 * page's own address `url`; for `close`, the tab `targetId` the browse opened), else a refusal. A call is never
 * matched loosely: a mouse event that is not a wheel turn, a Runtime.evaluate of any other script, any Page.*,
 * DOM.*, Input.dispatchKeyEvent or Input.insertText is refused.
 */
export function guardCall({ method, params = {} } = {}, { url, pick, targetId } = {}) {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (method === 'Target.createTarget' && same(params, browseCall('open', { url }).params)) return null;
    if (method === 'Runtime.evaluate' && pick !== undefined && same(params, browseCall('read', { pick }).params)) return null;
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseWheel' && same(params, browseCall('scroll', { deltaY: params.deltaY }).params)) return null;
    if (method === 'Target.closeTarget' && targetId && same(params, browseCall('close', { targetId }).params)) return null;
    if (method === 'Target.attachToTarget' && targetId && same(params, { targetId, flatten: true })) return null;
    return refuse(`a read-only browse refuses ${method}${params?.type ? ` (${params.type})` : ''}: only open, read, scroll and close are sent`);
}
