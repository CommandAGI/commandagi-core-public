/**
 * What an embed's frame says while the platform lists the files its share reaches (ShareSource `onWait`): a listing that
 * failed shows its message and the wait before it is asked again, and a listing still being prepared says so. The source
 * asks again; this only paints. It reads no element it did not make.
 */
import { h } from './dom.js';
import { l10n } from './i18n.js';

/** → `onWait` for a ShareSource: it paints into `subject`, and clears what it painted when the wait ends. */
export function listingWait(subject) {
    let note = null;
    return wait => {
        if (!wait) {
            note?.remove();
            note = null;
            return;
        }
        const seconds = Math.max(1, Math.round(wait.retryMs / 1000));
        const words = wait.state === 'failed'
            ? l10n('workbench.ui.embed-listing-failed-retrying', '{message}; asking again in {seconds} s', { message: wait.message, seconds })
            : l10n('workbench.ui.embed-preparing-shared-files', 'Preparing the shared files…');
        const text = h('p', { class: 'embed-pending', role: 'status', 'data-embed-wait': wait.state }, words);
        if (note?.isConnected)
            note.replaceWith(text);
        else
            subject.replaceChildren(text);
        note = text;
    };
}
