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
import { createElement as h, useEffect, useRef } from 'react';
import { ShellStageProvider } from '@commandagi/ui';
import { AgentThreadHost, useAgentSidebarThread } from '@/components/agentThreadHost';
import { AgentSidebar } from '@/components/AgentSidebar';
import { QuickCommandBar } from '@/components/quickCommand/QuickCommandBar';
import { BaseProviders, usePlatform } from './pages.jsx';
import { l10n } from '../i18n.js';

const linked = p => p?.state === 'linked' && !!p.account?.id;

/** Pull structured steering fields (`annotation`, `request`, `still`, `file`) off an `ask-agent` event detail. */
export function extractAnnotationSteer(detail) {
    if (!detail || typeof detail !== 'object')
        return null;
    const annotation = detail.annotation ?? null;
    const request = detail.request ?? null;
    const still = detail.still ?? request?.still ?? null;
    const file = detail.file || request?.file || annotation?.file || null;
    if (!annotation && !request && still === null && !file)
        return null;
    return {
        ...(file ? { file } : {}),
        ...(annotation ? { annotation } : {}),
        ...(request ? { request } : {}),
        ...(still !== null && still !== undefined ? { still } : {}),
    };
}

/** Whether a listener for `ownPaneId` (with focus state `active`) should claim this `ask-agent` event. */
export function shouldHandleAskAgentEvent(event, { ownPaneId = null, active = true, agent = null } = {}) {
    const detail = event?.detail;
    if (!agent || typeof detail?.text !== 'string')
        return false;
    if (detail.handled === true || event.defaultPrevented)
        return false;
    const targetPaneId = typeof detail.paneId === 'string' && detail.paneId ? detail.paneId : null;
    if (targetPaneId !== null)
        return ownPaneId !== null && targetPaneId === ownPaneId;
    return Boolean(active);
}

/** Ensure structured anchor/region/frame/still references survive when forwarding to a text-only `agent.send`. */
export function formatAskAgentPrompt(text, steer) {
    if (!steer)
        return text;
    const anchor = steer.annotation?.anchor ?? steer.request?.anchor ?? null;
    const region = steer.request?.region ?? steer.annotation?.region ?? null;
    const frame = steer.request?.frame ?? null;
    const summary = {
        ...(steer.file ? { file: steer.file } : {}),
        ...(steer.annotation?.id ? { annotationId: steer.annotation.id } : {}),
        ...(anchor ? { anchor } : {}),
        ...(region ? { region } : {}),
        ...(frame ? { frame } : {}),
        ...(steer.still !== null && steer.still !== undefined ? { still: steer.still } : {}),
    };
    if (!Object.keys(summary).length)
        return text;
    const hasEmbeddedRequest = Boolean(steer.request && text.includes('```json') && (!summary.annotationId || text.includes(summary.annotationId)));
    const hasAnchor = !summary.anchor
        || (typeof summary.anchor?.kind === 'string' && (text.includes(`"kind": "${summary.anchor.kind}"`) || text.includes(`"kind":"${summary.anchor.kind}"`)))
        || (summary.anchor?.kind === 'frame' && summary.frame && (text.includes('"frame": {') || text.includes('"frame":{')))
        || text.includes(JSON.stringify(summary.anchor));
    const hasStill = summary.still === undefined
        || (typeof summary.still === 'string'
            ? text.includes(summary.still)
            : text.includes(JSON.stringify(summary.still)) || text.includes(JSON.stringify(summary.still, null, 2)));
    if (hasEmbeddedRequest && hasAnchor && hasStill)
        return text;
    return `${text}\n\n\`\`\`json\n${JSON.stringify({ kind: 'annotation-steer', ...summary }, null, 2)}\n\`\`\``;
}

/**
 * An editor asks the pane's agent for something (annotations, video frame comments, docs/media.md): it fires
 * `commandagi:ask-agent` with `detail.text` (and optional `paneId`, `annotation`, `request`, `still`, `file`), and
 * only the matching pane's agent thread takes it as a turn.
 */
export function AskAgentListener({ active = true, paneId = null } = {}) {
    const agent = useAgentSidebarThread();
    const anchorRef = useRef(null);
    useEffect(() => {
        const on = e => {
            const ownPaneId = paneId ?? anchorRef.current?.closest?.('[data-pane]')?.getAttribute('data-pane') ?? null;
            if (!shouldHandleAskAgentEvent(e, { ownPaneId, active, agent }))
                return;
            e.detail.handled = true;
            e.preventDefault();
            const steer = extractAnnotationSteer(e.detail);
            const prompt = formatAskAgentPrompt(e.detail.text, steer);
            if (steer && typeof agent.sendSteer === 'function')
                void agent.sendSteer(prompt, steer);
            else if (Array.isArray(e.detail.attachments) && e.detail.attachments.length)
                void agent.send(prompt, e.detail.attachments);
            else
                void agent.send(prompt);
        };
        window.addEventListener('commandagi:ask-agent', on);
        return () => window.removeEventListener('commandagi:ask-agent', on);
    }, [agent, active, paneId]);
    return h('span', { ref: anchorRef, hidden: true, 'data-ask-agent-pane': paneId ?? '' });
}

/**
 * The surface's agent thread and screen-centered quick command bar. Renders nothing without an account.
 *
 * `AgentThreadHost` and `AskAgentListener` stay mounted per pane so each editor pane keeps its own socket and
 * right-dock `AgentSidebar` state across focus changes. `QuickCommandBar` portals directly to `document.body`
 * anchored at the bottom center of the viewport (unaffected by pane splits, sidebars, or `.cagi-app` layout
 * containment), and `active` ensures only the focused pane presents the one screen-centered bar.
 */
export function AgentStage({ active = true, paneId = null, name, dir, appId, onOpenAgentTab }) {
    const platform = usePlatform();
    if (!linked(platform))
        return null;
    return h(BaseProviders, { platform },
        h(ShellStageProvider, { value: true },
            h(AgentThreadHost, { key: `${dir}/${name}`, subject: { kind: 'dir', nodeId: null, name, cwd: dir || '/', appId: appId ?? undefined }, untitled: name }),
            h(AskAgentListener, { active, paneId }),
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
