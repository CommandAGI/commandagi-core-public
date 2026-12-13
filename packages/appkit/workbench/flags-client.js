/**
 * The feature flags' admin routes, for the settings page's flags view (flags-view.js, docs/feature-flags.md § changing a
 * flag). No DOM: a test runs this client over the real routes.
 */
const BASE = '/platform/v1/admin';
const path = encodeURIComponent;

/** `fetchImpl` → { list, setFlag, setMember }. A refusal throws with the route's own reason. */
export function flagClient(fetchImpl = (...a) => fetch(...a)) {
    const call = async (method, route, body) => {
        const r = await fetchImpl(`${BASE}${route}`, { method, cache: 'no-store', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
        const out = await r.json().catch(() => ({}));
        if (!r.ok)
            // i18n-ignore: the platform's own reason (or its status code), shown as it said it
            throw Object.assign(Error(out.detail ?? out.error ?? `HTTP ${r.status}`), { code: out.error, status: r.status });
        return out;
    };
    return {
        list: () => call('GET', '/flags'),
        /** `state` on | off, or null to clear the row. `subject`: a cohort's name, an account's user id, '' for global. */
        setFlag: (flag, scope, subject, state) => call('PUT', `/flags/${path(flag)}`, { scope, subject, state }),
        setMember: (cohort, userId, member) => call(member ? 'PUT' : 'DELETE', `/cohorts/${path(cohort)}/members/${path(userId)}`)
    };
}

/**
 * Pure. `GET /admin/flags` → one row per flag: `global` (the stored global state, or null), `on` (what an account with
 * no cohort and no override gets) and `overrides` (its cohort and account rows, in a stable order).
 */
export function flagRows({ flags }) {
    return flags.map(f => {
        const global = f.rows.find(r => r.scope === 'global')?.state ?? null;
        const overrides = f.rows.filter(r => r.scope !== 'global').map(({ scope, subject, state }) => ({ scope, subject, state })).sort((a, b) => a.scope.localeCompare(b.scope) || a.subject.localeCompare(b.subject));
        return { name: f.name, description: f.description, shipped: f.shipped, base: f.base, global, on: global ? global === 'on' : f.base, overrides };
    });
}
