/** The round up-arrow that sends a post or a prompt (the shell's one send control, as home.js draws it). */
import { createElement as h } from 'react';
import { l10n } from '../i18n.js';
import { iconMarkup } from '../icons.js';

export function SendButton({ disabled, onClick }) {
    const label = l10n('workbench.ui.send', 'Send');
    return h('button', { type: 'button', className: 'send-round', disabled, onClick, title: label, 'aria-label': label },
        h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false', dangerouslySetInnerHTML: { __html: iconMarkup('arrow-up') } }));
}
