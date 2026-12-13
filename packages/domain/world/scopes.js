/**
 * Settings levels (docs/addresses.md § settings). Settings are the one thing that still merges, by key, broad →
 * specific: `global` (what ships with CommandAGI: cloud://home/user-commandagi/global/settings.json) → the account chain (the accounts that
 * own the signed-in one, root first, then it: `cloud/<account>`) → `user` (this computer's ~/.commandagi, or this
 * browser's own level signed out) → every folder from the focused pane's drive root down to its folder
 * (`folder:<address>`: that folder's .commandagi/settings.json), the nearest winning. Worlds, device definitions and
 * dashboards are files named by refs; nothing merges them.
 */
const ACCOUNT = /^acct:(user|org):[^/]+$/;
/** `cloud/<account id>` for an account level; null for anything else. */
export const accountOfRealization = r => typeof r === 'string' && r.startsWith('cloud/') && ACCOUNT.test(r.slice(6)) ? r.slice(6) : null;
/** `folder:<address>` for a folder level; null for anything else. */
export const folderOfRealization = r => typeof r === 'string' && r.startsWith('folder:') ? r.slice(7) : null;
/** What kind of level a realization is: global | user (an account's level is a person's) | folder. */
export function levelOf(r) {
    if (r === 'global')
        return 'global';
    if (r === 'user' || accountOfRealization(r))
        return 'user';
    if (folderOfRealization(r))
        return 'folder';
    throw Error(`${r} is not a settings level`);
}
/**
 * The settings order: global → `cloud/<account>` for each of `accounts` (owners root first, the signed-in account
 * last) → `user` when there is a level of its own (`user: false` when the account's own level is the person's, as on
 * the hosted site signed in) → `folder:<address>` for each of `folders`, root first.
 */
export function settingsOrder({ accounts = null, user = true, folders = [] } = {}) {
    for (const a of accounts ?? [])
        if (!ACCOUNT.test(a ?? ''))
            throw Error(`${a} is not an account (acct:user:<id> or acct:org:<id>)`);
    if (accounts && new Set(accounts).size !== accounts.length)
        throw Error('an account appears twice in the chain');
    return ['global', ...(accounts ?? []).map(a => `cloud/${a}`), ...(user ? ['user'] : []), ...folders.map(f => `folder:${f}`)];
}
export const LABELS = { global: 'commandagi', user: 'you', folder: 'this folder' };
/** The words an account level is named with, by catalog key (`workbench.level.<key>`, the shell's resolver reads them). */
export const ACCOUNT_LABELS = { named: '{name} (account)', organisation: 'an organisation account', own: 'your account' };
const plainSay = (key, english, values) => values ? english.replace(/\{(\w+)\}/g, (_, n) => values[n]) : english;
/**
 * A human name for a level; account levels use `names[account]` when given. `say(key, english, values)` is the shell's
 * resolver (the words are `workbench.level.<kind>`, or one of ACCOUNT_LABELS); without it the English.
 */
export const realizationLabel = (r, names = {}, say = plainSay) => {
    const account = accountOfRealization(r);
    if (account)
        return names[account] ? say('workbench.level.named', ACCOUNT_LABELS.named, { name: names[account] }) : account.startsWith('acct:org:') ? say('workbench.level.organisation', ACCOUNT_LABELS.organisation) : say('workbench.level.own', ACCOUNT_LABELS.own);
    const kind = r === 'global' || r === 'user' ? r : folderOfRealization(r) ? 'folder' : null;
    return kind ? say(`workbench.level.${kind}`, LABELS[kind]) : r;
};
