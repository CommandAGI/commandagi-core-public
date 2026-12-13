/**
 * Old commandagi's pages are React server components; in a pane they run in the browser. This resolves such a tree
 * (pure apart from calling the components; React's element helpers are passed in):
 *
 * - a function component that is not a client component is a server component: it is called with its props and
 *   replaced by its result, awaited when async (data fetching). A sync layout over async pages is still server code.
 * - React renders the client components: exports of a "use client" module (`isClient`, marked by
 *   scripts/workbench/pages-plugin.mjs), class components, and any function that calls hooks outside a render (a
 *   library helper the bundler does not mark).
 * - the walk continues through `children` and every prop holding elements (a layout's slots), so a server component
 *   passed into a client one still resolves.
 *
 * One resolver for every page app (react/pages.jsx pageApp and pages()).
 */
import { l10n } from '../i18n.js';
const HOOK_CALL = /Invalid hook call|Minified React error #321|useContext|Cannot read properties of null \(reading 'use/;
export async function resolveServerTree(node, { isValidElement, cloneElement, isClient = () => false }, depth = 0) {
    const walk = n => resolveServerTree(n, { isValidElement, cloneElement, isClient }, depth + 1);
    if (depth > 200)
        throw Error('server component tree too deep');
    if (node === null || node === undefined || typeof node !== 'object')
        return node;
    if (typeof node.then === 'function')
        return walk(await node);
    if (Array.isArray(node))
        return Promise.all(node.map(walk));
    if (!isValidElement(node))
        return node;
    const { type, props } = node;
    if (typeof type === 'function' && !isClient(type) && !type.prototype?.isReactComponent) {
        let out;
        try {
            out = type(props);
        }
        catch (e) {
            if (HOOK_CALL.test(String(e?.message)))
                return node;
            throw e;
        }
        return walk(await out);
    }
    let next = null;
    for (const [k, v] of Object.entries(props ?? {})) {
        const holds = k === 'children' ? v !== null && v !== undefined && typeof v === 'object' : isValidElement(v) || (Array.isArray(v) && v.some(isValidElement));
        const r = holds ? await walk(v) : await inPlainObject(v, walk, isValidElement);
        if (r !== v)
            (next ??= {})[k] = r;
    }
    return next ? cloneElement(node, next) : node;
}
/**
 * Elements in a plain object prop (a provider's `value: { header: <Suspense><Async/></Suspense> }`, the Files home's
 * DriveHomeProvider) resolve as a slot does. Left to React, a server component there renders as an async client
 * component that React re-calls without end, fetching each time. Only plain objects are entered, one or two levels
 * deep; an unchanged object comes back as the same object.
 */
async function inPlainObject(v, walk, isValidElement, depth = 0) {
    if (depth > 2 || v === null || typeof v !== 'object' || Array.isArray(v) || isValidElement(v) || Object.getPrototypeOf(v) !== Object.prototype)
        return v;
    let out = null;
    for (const [k, x] of Object.entries(v)) {
        const r = isValidElement(x) || (Array.isArray(x) && x.some(isValidElement)) ? await walk(x) : await inPlainObject(x, walk, isValidElement, depth + 1);
        if (r !== x)
            (out ??= { ...v })[k] = r;
    }
    return out ?? v;
}
