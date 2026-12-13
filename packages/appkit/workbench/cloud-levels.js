/**
 * The signed-in account's chain (docs/addresses.md § settings, § the cloud): `cloud/<owner accounts, root first> →
 * cloud/<account>`; each is an account's home on the platform (`cloud://home/<account>`), its level the folder
 * `.commandagi/` of it. One call to the API's chain answer (`GET /v1/accounts/me/chain`) brings every level's settings
 * text; settings are the one thing that merges. Each account's home is also a drive (adapters/files.js AccountSource):
 * the person's own is writable. The page reaches them through the one platform door (`/platform.json`, `/platform/v1/*`), which
 * the local host (its key) or the hosted site's worker (the visitor's session) answers. The page never holds a credential.
 *
 * When the person is signed out, the platform is unreachable or there is no host door, there are no account levels.
 * That is a state, returned with its reason, never an error that stops the workbench.
 *
 * The account worked in: by default the signed-in person's own, or an organisation they manage (an account owned by
 * theirs; `GET /v1/accounts` lists them). Working in an organisation realizes its chain (`cloud/<owners, root
 * first> → cloud/<organisation>`, the person's own level among the owners), and writes go to the organisation's level:
 * its settings.json, and the files saved to the account's home. This browser keeps the choice
 * (`localStorage`, like the project it opened), so two windows can work in two accounts.
 */
const WORK_IN = 'commandagi-work-in';
/** The account this browser works in (an account id), or null for the signed-in person's own. */
export function workingAccount() { try {
    return localStorage.getItem(WORK_IN) || null;
}
catch {
    return null;
} }
/** Work in `id` (an organisation the person manages), or null for their own account. The caller then realizes the levels again. */
export function setWorkingAccount(id) { try {
    if (id)
        localStorage.setItem(WORK_IN, id);
    else
        localStorage.removeItem(WORK_IN);
}
catch { /* private browsing: this window only */ } }
/**
 * ONE PAGE of the accounts the signed-in person manages: { accounts: [{ id, name, owners }], nextCursor, total? } (theirs
 * and the organisations they own). The API lists them a page at a time (an operator account owns thousands) and the
 * page never walks the rest: a caller that wants more asks again with `after` set to `nextCursor`, when the person
 * asks for it. `total` comes with the first page.
 */
export async function manageableAccounts({ token = '', after = null, limit = 20, fetchImpl = (...a) => fetch(...a) } = {}) {
    const qs = `?limit=${limit}${after ? `&after=${encodeURIComponent(after)}` : ''}`;
    const r = await fetchImpl(`/platform/v1/accounts${qs}`, { headers: { 'x-commandagi-window': token }, cache: 'no-store' });
    if (!r.ok)
        throw Error(l10n('workbench.ui.the-platform-did-not-list-your', 'The platform did not list your accounts ({status})', { status: r.status }));
    const page = await r.json();
    return { accounts: page.accounts ?? [], nextCursor: page.nextCursor && page.nextCursor !== after ? page.nextCursor : null, total: page.total };
}
import { AccountSource, ChangedElsewhere, etagVersion, preconditions, versionOf } from '../../runtime/adapters/files.js';
import { l10n } from './i18n.js';

/**
 * How long the chain may take. The boot draws no pane before it answers, and on 2026-11-13 the hosted site's answer
 * took 11.7 s at a fresh tab's boot (0.4 s warm): past this the page goes on signed in with no account levels, and says
 * so with a retry (app.js realizeAccount).
 */
export const CHAIN_MS = 6000;
/**
 * { signedIn, me?, account?, accounts: [ids root first], names: {id: name}, levels: [...], problems, reason?, late? }.
 * `platform`: the door's answer (/platform.json) when the caller already read it. `late`: the chain did not answer
 * within `within` ms.
 */
export async function loadCloudLevels({ token = '', platform = undefined, account: workIn = null, within = CHAIN_MS, fetchImpl = (...a) => fetch(...a) } = {}) {
    const headers = { 'x-commandagi-window': token };
    const chainOf = id => fetchImpl(`/platform/v1/accounts/${encodeURIComponent(id)}/settings`, { headers, cache: 'no-store', signal: AbortSignal.timeout(within) }).catch(e => ({ ok: false, status: e.message, late: e?.name === 'TimeoutError' || e?.name === 'AbortError' }));
    const none = (reason, extra = {}) => ({ signedIn: false, accounts: null, names: {}, levels: [], problems: [], reason, ...extra });
    const door = platform !== undefined ? platform : await fetchImpl('/platform.json', { cache: 'no-store' }).then(r => r.ok || r.status === 503 ? r.json() : null).catch(() => null);
    if (!door)
        return none(l10n('workbench.ui.no-platform-door-here-sign-in', 'No platform door here (sign in through a local host or the hosted site)'));
    if (door.state !== 'linked')
        return none(door.reason ?? l10n('workbench.ui.not-signed-in', 'Not signed in'));
    const me = door.account ?? null;
    let r = await chainOf(workIn || 'me');
    // An organisation this person no longer manages (or never did): go back to their own account, and say so.
    let fellBack = null;
    if (!r.ok && workIn && (r.status === 403 || r.status === 404)) {
        fellBack = l10n('workbench.ui.you-do-not-manage-workin-status', 'You do not manage {workIn} ({status}): working in your own account', { workIn, status: r.status });
        r = await chainOf('me');
    }
    if (!r.ok)
        return { ...none(l10n('workbench.ui.the-platform-did-not-answer-the', 'The platform did not answer the account\'s levels ({status})', { status: r.status })), signedIn: true, me, ...(r.late ? { late: true } : {}) };
    // The deadline covers the body too: a body that stops coming is the same late answer.
    const chain = await r.json().catch(e => ({ failed: e }));
    if (chain.failed)
        return { ...none(l10n('workbench.ui.the-platform-did-not-answer-the', 'The platform did not answer the account\'s levels ({status})', { status: chain.failed.message })), signedIn: true, me, late: true };
    const own = chain.account;
    const levels = chain.levels.filter(l => l.account).map(l => ({
        realization: l.realization,
        account: l.account,
        name: l.name ?? l.account,
        settings: l.text ?? null,
        source: new AccountSource(l.account, { name: l.name ?? l.account, writable: l.account === own, token, fetchImpl })
    }));
    return {
        signedIn: true,
        me,
        account: own,
        /** Whether the account worked in is an organisation (not the signed-in person's own). */
        organisation: !!workIn && !fellBack && own !== (me?.id ? `acct:user:${me.id}` : null),
        ...(fellBack ? { fellBack } : {}),
        accounts: levels.map(l => l.account),
        names: Object.fromEntries(levels.map(l => [l.account, l.name])),
        levels,
        problems: chain.problems ?? [],
        globalConfigured: !!chain.globalConfigured
    };
}

/**
 * Replace the account's own settings.json (the platform checks it against the settings schema), naming the version
 * read: `expect` is that version (If-Match), or null when the account had none (If-None-Match: *). → { version }.
 * A file changed elsewhere throws ChangedElsewhere (412), as at every settings level.
 */
export async function saveAccountSettings(obj, { expect, account = 'me', token = '', fetchImpl = (...a) => fetch(...a) } = {}) {
    const r = await fetchImpl(`/platform/v1/accounts/${encodeURIComponent(account || 'me')}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-commandagi-window': token, ...(expect === undefined ? {} : preconditions(expect)) }, body: JSON.stringify(obj) });
    if (r.status === 412)
        throw new ChangedElsewhere(l10n('workbench.ui.your-account-s-settings-json', 'Your account\'s settings.json'), etagVersion(r.headers.get('etag')), expect ?? null);
    if (!r.ok)
        throw Object.assign(Error(l10n('workbench.ui.saving-your-account-s-settings-status', 'Saving your account\'s settings: {status} {value}', { status: r.status, value: await r.text() })), { status: r.status });
    const out = await r.json().catch(() => ({}));
    return { version: out.version ?? etagVersion(r.headers.get('etag')) };
}

/** The version of a level's settings text as the chain answered it (the SHA-256 of its bytes), or null. */
export const settingsVersion = text => text == null ? Promise.resolve(null) : versionOf(new TextEncoder().encode(text));
