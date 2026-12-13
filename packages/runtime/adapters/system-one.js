/**
 * The System One executor (docs/system-one.md): sends one call that packages/domain/world/system-one.js writes to the
 * route that serves the model, and reads the typed result back. The local host calls it with the person's own
 * accounts; a script with the accounts of the cascade.
 *
 * A route's credential is a field of an account of its service (`openrouter.API_KEY`, docs/services.md). The account
 * is chosen at each call. A call is one pass with no output before its answer, so it is repeatable: when the route's
 * answer says the account cannot serve now (a limit, a spent quota, a refused key), the call moves to the caller's
 * next account of that service, and the move is said. Nothing else is retried: a route that fails, or that answers
 * something its wire does not promise, is an error with its words.
 */
import { MODELS, ROUTES, modelById, routeOf, validateInput, requestOf, resultOf, usageOf, SystemOneError } from '../../domain/world/system-one.js';
import { memoryMarks, runWithAccounts, unavailableText } from '../../domain/world/services.js';

const ERROR_TEXT_MAX = 300;
/** A route's words with every key cut out: a route may echo a key back. */
function scrub(text, keys) {
    let s = String(text ?? '');
    for (const key of keys) if (key && key.length >= 6) s = s.split(key).join('[key]');
    return s.length > ERROR_TEXT_MAX ? `${s.slice(0, ERROR_TEXT_MAX - 1)}…` : s;
}

/**
 * One call. `call`: { task, model, input }. `opts`:
 *   accounts(service)  the caller's accounts of a service (services.js Account[]); never logged or returned
 *   marks              where an account's state is kept between calls (`memoryMarks`)
 *   baseUrl(route)     an origin that replaces the route's own (a stand-in in a test), or null
 *   onMove(move)       each move from one account to the next (no credential in it)
 *   fetch, timeoutMs   the HTTP edge
 * → { task, model, route, account, served, ms, usage: { input, output, costUsd, costFrom }, result, moves }
 */
export async function systemOne({ task, model: id, input }, { accounts, marks = memoryMarks(), baseUrl = () => null, onMove, fetch: fetchImpl = fetch, timeoutMs = 60000, now = () => Date.now() } = {}) {
    const m = modelById(id);
    if (!m) throw new SystemOneError('unknown_model', `unknown model ${id}; one of ${MODELS.map(x => x.id).join(', ')}`);
    const clean = validateInput(task, input, m);
    const held = {};
    for (const r of m.routes) held[ROUTES[r.via].service] ??= await accounts(ROUTES[r.via].service);
    const route = routeOf(m, (service, door) => held[service].some(a => fills(door, a)));
    if (!route) throw new SystemOneError('not_configured', `${m.id} needs an account of ${m.routes.map(r => ROUTES[r.via].service).join(' or ')} on this computer (${m.routes.map(r => ROUTES[r.via].need).join(' or ')})`);
    const base = baseUrl(route), keys = held[route.service].map(a => a.fields.API_KEY);
    const started = now();
    const out = await runWithAccounts({
        service: route.service, accounts: held[route.service], marks, needs: route.needs ?? [route.need], now, repeatable: true, onMove,
        async call(account) {
            const http = requestOf(m, task, clean, fromAccount(route, account, base), base);
            let res, body;
            try {
                res = await fetchImpl(http.url, { method: 'POST', headers: { authorization: `Bearer ${account.fields.API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(http.body), signal: AbortSignal.timeout(timeoutMs) });
                body = await res.text();
            }
            catch (e) {
                throw new SystemOneError('route_error', `${route.label} did not answer (${e?.name === 'TimeoutError' ? `no answer in ${timeoutMs} ms` : scrub(e?.cause?.code ?? e?.message, keys)})`);
            }
            return { value: { status: res.status, ok: res.ok, body }, answer: { status: res.status, headers: Object.fromEntries(res.headers ?? []), body } };
        },
    });
    if (out.unavailable) throw new SystemOneError('route_error', unavailableText(out.unavailable));
    const { status, ok, body } = out.value;
    let json = null;
    try { json = JSON.parse(body); } catch { /* an error page: its text is the message */ }
    if (!ok) throw new SystemOneError('route_error', `${route.label} answered ${status}: ${scrub(json?.error?.message ?? json?.message ?? body, keys)}`);
    return { task, model: m.id, route: route.id, account: out.account.id, served: typeof json?.model === 'string' ? json.model.slice(0, 120) : fromAccount(route, out.account, base).model, ms: now() - started, usage: usageOf(m, json), result: resultOf(m, task, clean, json, route), moves: out.moves };
}

/** Does `account` fill every field the door reads? (`needs` is `<service>.<FIELD>`, all of the door's own service.) */
const fills = (door, account) => account.enabled !== false && (door.needs ?? [door.need]).every(n => account.fields[n.slice(n.indexOf('.') + 1)]);

/**
 * The door as the chosen account writes it: a door the person owns (Microsoft Foundry) has no origin or model of its
 * own, and the account holds both. A test's `base` still replaces the origin.
 */
function fromAccount(route, account, base = null) {
    if (!route.fields) return route;
    const origin = base ?? account.fields[route.fields.base];
    if (!origin) throw new SystemOneError('not_configured', `${route.label} needs ${route.service}.${route.fields.base} on the account`);
    // A door that names its own model (a local server serving the weights the route names) keeps it.
    return { ...route, base: origin, ...(route.fields.model ? { model: account.fields[route.fields.model] } : {}) };
}
