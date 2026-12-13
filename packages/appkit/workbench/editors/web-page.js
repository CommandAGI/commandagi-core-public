/**
 * A web page (.html, .htm) as the page it is, not as its code (docs/regions.md § every document opens its surface): the
 * first thing a person who asked for a website sees is the website. The file's bytes are shown in a frame with no
 * rights: `sandbox` with no token, so no script runs, no form posts, the frame has an origin of its own and reaches
 * nothing of the workbench. The frame's address is a blob (the workbench's policy admits `frame-src blob:`), so a page
 * is drawn from the bytes on this computer and nothing is asked of a network for the page itself. Its code is one
 * step away: "View as Code" in the file menu, and the bar's button here.
 */
import { h, tool } from '../dom.js';
import { headerTools } from './chrome.js';
import { l10n } from '../i18n.js';

/** The widths the bar offers: the pane's own, and a phone's. */
const PHONE_WIDTH = 390;

export default {
    id: 'web-page', name: 'Web page', extensions: ['.html', '.htm'], defaults: true, capabilities: { edit: false },
    // A frame that mounts again loads its page again: every redraw of the shell would blank it. It mounts once per pane.
    keepAlive: true,
    mount(container, file, ctx) {
        const url = URL.createObjectURL(new Blob([file.bytes], { type: 'text/html' }));
        const frame = h('iframe', { class: 'wp-frame', src: url, sandbox: '', referrerpolicy: 'no-referrer', title: l10n('workbench.ui.web-page-of-name', 'The page {name}', { name: file.name }) });
        const stage = h('div', { class: 'wp-stage' }, frame);
        let phone = ctx.state?.phone === true;
        const paint = () => { stage.classList.toggle('is-phone', phone); frame.style.width = phone ? `${PHONE_WIDTH}px` : ''; wide.setAttribute('aria-pressed', String(!phone)); narrow.setAttribute('aria-pressed', String(phone)); };
        const set = v => { phone = v; paint(); ctx.onState?.({ phone }); };
        const wide = tool('monitor', l10n('workbench.ui.web-page-wide', 'Computer'), () => set(false), { title: l10n('workbench.ui.web-page-wide-title', 'Show the page as a computer shows it') });
        const narrow = tool('phone-screen', l10n('workbench.ui.web-page-phone', 'Phone'), () => set(true), { title: l10n('workbench.ui.web-page-phone-title', 'Show the page as a phone shows it') });
        const code = ctx.openWith ? tool('code', l10n('workbench.ui.web-page-code', 'Code'), () => ctx.openWith('code'), { title: l10n('workbench.ui.web-page-code-title', 'Edit the page\'s code') }) : null;
        container.append(...[headerTools(file, ctx, wide, narrow, code), stage].filter(Boolean));
        paint();
        return () => URL.revokeObjectURL(url);
    },
};
