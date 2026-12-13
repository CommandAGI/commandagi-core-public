import { h, button, notice } from './dom.js';
import { l10n } from './i18n.js';
import { localGrantBody } from './grants.js';

/** Private desktops use the ordinary computer console and standing grants. No second input path. */
export function mountComputer(node, { token, openScreen }) {
    let disposed = false, busy = false, state = null, error = null;
    const principals = new Map(), granted = new Map();
    const request = async (url, body) => {
        const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': token() }, body: JSON.stringify(body) });
        const text = await response.text();
        let result;
        try { result = JSON.parse(text); } catch { result = { error: text }; }
        if (!response.ok) throw Error(result.error);
        return result;
    };
    const read = async () => { state = await request('/devices/screens', { op: 'list' }); };
    const act = async fn => {
        if (busy || disposed) return;
        busy = true;
        error = null;
        draw();
        try { await fn(); }
        catch (e) { error = e.message; }
        finally { busy = false; draw(); }
    };
    function draw() {
        if (disposed) return;
        node.replaceChildren(h('h2', {}, l10n('workbench.ui.desktop-title', 'Computer')),
            notice(l10n('workbench.ui.desktop-local-intro', 'Private desktops on this host. Each desktop has its own home and screen. Stopping deletes its files and closes its sessions.')));
        if (!token()) {
            node.append(notice(l10n('workbench.ui.desktop-host-required', 'Open this pane through a local host to start a desktop.')));
            return;
        }
        node.append(h('div', { class: 'toolbar' },
            button(l10n('workbench.ui.desktop-start', 'Start desktop'), () => void act(async () => { await request('/devices/screens', { op: 'add', desktop: true, size: '1280x800' }); await read(); }), { disabled: busy, class: 'primary' }),
            button(l10n('workbench.ui.refresh', 'Refresh'), () => void act(read), { disabled: busy })));
        if (busy) node.append(notice(l10n('workbench.ui.desktop-working', 'Waiting for the host…')));
        if (error) node.append(h('div', { class: 'notice warn', role: 'alert' }, error));
        if (state?.reason) node.append(h('div', { class: 'notice warn', role: 'alert' }, state.reason));
        if (state && !state.screens.length && !state.reason) node.append(notice(l10n('workbench.ui.desktop-none', 'No private desktops are running.')));
        for (const screen of state?.screens ?? []) {
            const input = h('input', { value: principals.get(screen.unit) ?? '', placeholder: 'agent:name@host', 'aria-label': l10n('workbench.ui.desktop-agent', 'Agent principal'), oninput: e => principals.set(screen.unit, e.target.value) });
            const card = h('section', { class: 'card', 'data-desktop': screen.unit },
                h('h3', {}, screen.unit),
                h('p', {}, screen.state === 'running' ? l10n('workbench.ui.desktop-running', 'Running') : l10n('workbench.ui.desktop-unknown', 'State unknown')),
                screen.reason ? notice(screen.reason, 'warn') : null,
                h('p', {}, l10n('workbench.ui.desktop-apps', 'Apps: {apps}', { apps: (screen.apps ?? []).join(', ') || l10n('workbench.ui.desktop-no-apps', 'None reported') })),
                h('div', { class: 'toolbar' },
                    button(l10n('workbench.ui.desktop-open', 'Open screen'), () => void act(() => openScreen(screen)), { disabled: busy || screen.state !== 'running' }),
                    button(l10n('workbench.ui.desktop-stop', 'Stop desktop and delete files'), () => void act(async () => { await request('/devices/screens', { op: 'remove', unit: screen.unit }); granted.delete(screen.unit); principals.delete(screen.unit); await read(); }), { disabled: busy })),
                notice(l10n('workbench.ui.desktop-grant-explained', 'Grant this agent control of only this screen for eight hours. Open screen to watch, take over, and hand back. Manage or revoke grants in Settings → grants.')),
                h('div', { class: 'toolbar' }, input,
                    button(l10n('workbench.ui.desktop-grant', 'Grant agent control'), () => void act(async () => {
                        const body = localGrantBody({ principal: principals.get(screen.unit), world: screen.world, units: screen.unit, channels: 'computer', verbs: ['open', 'arm', 'send'], hours: 8 });
                        if (!body.principal.startsWith('agent:')) throw Error(l10n('workbench.ui.desktop-agent-required', 'Enter an agent principal (agent:name@host).'));
                        await request('/devices/grants', body);
                        granted.set(screen.unit, body.principal);
                    }), { disabled: busy })),
                granted.has(screen.unit) ? notice(l10n('workbench.ui.desktop-granted', 'Granted {principal} control of this screen.', { principal: granted.get(screen.unit) })) : null);
            node.append(card);
        }
    }
    node.classList.add('computer-pane');
    draw();
    if (token()) void act(read);
    return () => { disposed = true; };
}
