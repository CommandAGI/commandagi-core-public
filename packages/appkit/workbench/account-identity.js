/**
 * The account menu's top note (docs/regions.md § the rail's foot): who acts. A person shows the name, then the email;
 * an agent shows its name, then its principal id. Read from the account state already loaded (`account.me`): no request.
 * A long value is cut by the line's ellipsis and the note's tooltip holds the whole.
 */
import { h } from './dom.js';
import { l10n } from './i18n.js';

export function accountIdentityNote(me) {
    if (!me)
        return null;
    const agent = me.principalType === 'agent';
    const first = me.name ?? me.handle ?? (agent ? me.id : me.email) ?? null;
    const second = agent ? me.id : me.email ?? null;
    const lines = [first, second === first ? null : second].filter(Boolean);
    if (!lines.length)
        return null;
    const title = agent
        ? l10n('workbench.ui.account-agent-identity', 'Agent {name}, principal {id}', { name: first, id: me.id ?? '' })
        : lines.join(', ');
    return {
        title,
        note: lines.map((line, i) => h('span', { class: 'menu-note-line' + (i === 0 ? ' menu-note-name' : ''), title: line }, line))
    };
}
