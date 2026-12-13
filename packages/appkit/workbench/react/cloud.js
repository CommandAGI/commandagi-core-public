// Platform routes the workbench answers in the page. All other platform requests go through the local host's one door
// (packages/runtime/local-host/account.mjs; account state: react/platform.js).
/**
 * Registers a platform route the page answers (e.g. react/apps/task-server.js answers /me/tasks from the project's files).
 * `route(localPath) → bool`, `handle(request parts) → Response`. Returns the unregister function. The last registered
 * matching route wins.
 */
const localRoutes = [];
export function answerEdgeLocally(route, handle) {
    const entry = { route, handle };
    localRoutes.push(entry);
    return () => { const i = localRoutes.indexOf(entry); if (i >= 0)
        localRoutes.splice(i, 1); };
}
let installed = false;
let unrouted = null;
/**
 * A request that goes past the routes answered here, to the host and its platform link: `/platform/v1/me/tasks` across
 * every drive, while the tasks app answers the same path from its pane's files.
 */
export function fetchPastLocal(input, init) {
    return (unrouted ?? fetch)(input, init);
}
/**
 * Pages call `fetch('/platform/v1/…')` directly. The host answers those
 * (packages/runtime/local-host/account.mjs); this takes only the routes registered with answerEdgeLocally. All other
 * URLs go to fetch unchanged.
 */
export function installEdgeFetch() {
    if (installed || typeof window === 'undefined')
        return;
    installed = true;
    const original = window.fetch.bind(window);
    unrouted = original;
    window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
        const local = typeof url === 'string' ? url.replace(location.origin, '') : '';
        const mine = local.startsWith('/platform/v1/') ? [...localRoutes].reverse().find(r => r.route(local)) : null;
        if (mine) {
            const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
            const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));
            const text = init?.body !== undefined ? Promise.resolve(typeof init.body === 'string' ? init.body : new Response(init.body).text()) : input instanceof Request ? input.text() : Promise.resolve('');
            return text.then(t => mine.handle(method, local, headers, t)).catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { 'content-type': 'application/json' } }));
        }
        return original(input, init);
    };
}
