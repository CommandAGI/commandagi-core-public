/**
 * Old commandagi's agent sidebar and quick command bar for an editor pane (lazy-loaded by react/host.jsx's frame).
 *
 * As in old commandagi's editor frame: one agent thread per surface, owned by `AgentThreadHost` (one
 * socket), shown as the "agent" tab (`AgentSidebar`) and the quick command bar over the canvas (`QuickCommandBar`).
 * Here the tab is the pane's right-dock tab while the pane has focus (the regions rule); the bar floats over the canvas.
 *
 * The agent loop runs in the cloud account this host is linked to. The thread works in the open file's folder on this
 * computer, through the host's link; nothing is uploaded. With no linked account the tab says so and the bar is
 * absent: a composer with nowhere to send would silently do nothing. Local agents use MCP instead.
 */
import { createElement as h } from 'react';
import { ShellStageProvider } from '@commandagi/ui';
import { AgentThreadHost, useAgentSidebarThread } from '@/components/agentThreadHost';
import { useEffect } from 'react';
import { AgentSidebar } from '@/components/AgentSidebar';
import { QuickCommandBar } from '@/components/quickCommand/QuickCommandBar';
import { BaseProviders, usePlatform } from './pages.jsx';
import { l10n } from '../i18n.js';

const linked = p => p?.state === 'linked' && !!p.account?.id;

/**
 * An editor asks the pane's agent for something (the video editor's comment on a frame, docs/media.md): it fires
 * `commandagi:ask-agent` with `detail.text`, and the surface's one agent thread takes it as a turn.
 */
function AskAgentListener() {
    const agent = useAgentSidebarThread();
    useEffect(() => {
        const on = e => { if (agent && typeof e.detail?.text === 'string') void agent.send(e.detail.text); };
        window.addEventListener('commandagi:ask-agent', on);
        return () => window.removeEventListener('commandagi:ask-agent', on);
    }, [agent]);
    return null;
}

/**
 * The surface's agent thread and screen-centered quick command bar. Renders nothing without an account.
 *
 * `AgentThreadHost` and `AskAgentListener` stay mounted per pane so each editor pane keeps its own socket and
 * right-dock `AgentSidebar` state across focus changes. `QuickCommandBar` portals directly to `document.body`
 * anchored at the bottom center of the viewport (unaffected by pane splits, sidebars, or `.cagi-app` layout
 * containment), and `active` ensures only the focused pane presents the one screen-centered bar.
 */
export function AgentStage({ active = true, name, dir, appId, onOpenAgentTab }) {
    const platform = usePlatform();
    if (!linked(platform))
        return null;
    return h(BaseProviders, { platform },
        h(ShellStageProvider, { value: true },
            h(AgentThreadHost, { key: `${dir}/${name}`, subject: { kind: 'dir', nodeId: null, name, cwd: dir || '/', appId: appId ?? undefined }, untitled: name }),
            h(AskAgentListener),
            h(QuickCommandBar, { active, onOpenAgentTab })));
}

/** The right dock's agent tab. */
export function AgentPanel() {
    const platform = usePlatform();
    if (!platform)
        return null;
    return h(BaseProviders, { platform }, linked(platform) ? h(AgentSidebar) : h(SignInNote));
}

/**
 * The agent tab with no account: one line and one button. The button asks the shell for its one sign-in dialog
 * (`commandagi:sign-in`, app.js). A whole sign-in card stood here until 2026-11-24, a second one beside the shell's own.
 */
function SignInNote() {
    return h('div', { className: 'flex flex-col items-start gap-3 px-4 py-6 text-sm', 'data-agent-sign-in': '' },
        h('p', { className: 'text-text-soft' }, l10n('workbench.ui.agents-work-in-your-account', 'Agents work in your account. Sign in, and what you made here comes with you.')),
        h('button', { type: 'button', className: 'border-line hover:border-line-strong text-text-strong h-8 rounded-full border px-4', onClick: () => window.dispatchEvent(new CustomEvent('commandagi:sign-in')) }, l10n('workbench.ui.sign-in', 'Sign in')));
}
