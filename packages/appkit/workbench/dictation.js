/**
 * The mic of a prompt bar: dictation into its field (dist-apps/speech, packages/runtime/speech; docs/regions.md § the
 * new tab). The words go in at the caret, between what was before and after it, and stay editable. The first press
 * downloads the speech model once (about 28 MB, then the browser keeps it); audio never leaves the page.
 *
 * `field()`: the field now (a repaint replaces it); `onInput(value)`: the field's value after each change. Returns
 * { button(), note(), stop() }: call button() and note() on each paint; the session survives repaints and stops when
 * its button leaves the page.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { speechModule } from './apps.js';

const spaced = (a, b) => !a || !b || /\s$/.test(a) || /^[\s.,;:!?]/.test(b) ? a + b : `${a} ${b}`;

export function dictation({ field, onInput }) {
    let state = 'idle', detail = null, session = null, owner = null, btn = null, noteEl = null, edge = null;
    const words = () => {
        if (state === 'loading')
            return detail == null ? l10n('workbench.ui.loading-the-speech-model', 'Loading the speech model…') : l10n('workbench.ui.loading-the-speech-model-percent', 'Loading the speech model… {percent}%', { percent: Math.round(detail * 100) });
        if (state === 'listening')
            return l10n('workbench.ui.listening-press-the-mic-again-to-stop', 'Listening… press the mic again to stop');
        if (state === 'error')
            return detail?.say ?? (/denied|NotAllowed|Permission/i.test(`${detail?.name} ${detail?.message}`) ? l10n('workbench.ui.the-microphone-is-not-allowed-for-this', 'The microphone is not allowed for this page') : l10n('workbench.ui.dictation-failed-message', 'Dictation failed: {message}', { message: detail?.message ?? String(detail) }));
        return '';
    };
    const paint = () => {
        const on = state === 'loading' || state === 'listening';
        if (btn) {
            btn.dataset.dictation = state;
            btn.setAttribute('aria-pressed', String(on));
            const say = on ? l10n('workbench.ui.stop-dictation', 'Stop dictation') : l10n('workbench.ui.dictate', 'Dictate');
            btn.title = say;
            btn.setAttribute('aria-label', say);
            btn.replaceChildren(icon(on ? 'stop-square' : 'mic', 14));
        }
        if (noteEl) {
            noteEl.textContent = words();
            noteEl.hidden = !noteEl.textContent;
            noteEl.dataset.dictation = state;
        }
    };
    const set = (s, d = null) => { state = s; detail = d; paint(); };
    const write = text => {
        const f = field();
        if (!f || !edge)
            return;
        const middle = spaced(edge.before, text);
        f.value = spaced(middle, edge.after);
        f.setSelectionRange?.(middle.length, middle.length);
        onInput(f.value);
    };
    // The words still being read when stop is pressed go in; a later start owns the field from then on.
    const stop = async () => {
        const s = session;
        session = null;
        if (state !== 'error')
            set('idle');
        await s?.stop();
    };
    const start = async () => {
        const f = field();
        const at = f?.selectionStart ?? f?.value.length ?? 0, to = f?.selectionEnd ?? at;
        edge = { before: f?.value.slice(0, at) ?? '', after: f?.value.slice(to) ?? '' };
        if (!navigator.mediaDevices?.getUserMedia)
            return set('error', { say: l10n('workbench.ui.this-page-cannot-reach-a-microphone', 'This page cannot reach a microphone (it needs https or localhost)') });
        set('loading');
        let mod;
        try {
            mod = await speechModule();
        }
        catch {
            return set('error', { say: l10n('workbench.ui.this-build-has-no-dictation-pnpm-workbench', 'This build has no dictation (pnpm workbench:bundle makes it)') });
        }
        let mine = null;
        mine = mod.startDictation({
            base: mod.base,
            onText: text => { if (owner === mine) write(text); },
            onState: (s, d) => {
                if (owner !== mine)
                    return;
                if (session === mine || s === 'error')
                    set(s, d);
            },
        });
        session = owner = mine;
        // A closed tab or pane takes its button away: the microphone closes with it. A render of the shell also takes
        // it away while it lists the folder (seconds on a busy machine), so only 5 s gone in a row is a close.
        let gone = 0;
        const watch = setInterval(() => {
            gone = btn?.isConnected ? 0 : gone + 1;
            if (session !== mine)
                clearInterval(watch);
            else if (gone >= 5) {
                clearInterval(watch);
                void stop();
            }
        }, 1000);
        f?.focus();
    };
    return {
        button: () => {
            btn = h('button', { type: 'button', class: 'prompt-mic', 'data-start': 'dictate', onClick: () => { if (session) void stop(); else void start(); } });
            paint();
            return btn;
        },
        note: () => {
            noteEl = h('small', { class: 'prompt-note', role: 'status', 'aria-live': 'polite' });
            paint();
            return noteEl;
        },
        stop,
    };
}
