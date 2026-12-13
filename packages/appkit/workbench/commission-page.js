/**
 * Commissioning in the page (docs/commissioning.md § the page walks the same checklist): a driver the bench runner
 * cannot open (Web Bluetooth for the phone relays, a camera, a microphone, screen capture) opens in the browser, so the
 * workbench walks the same family checklist over the session this page opens for the unit's channel, asks its person
 * what only a person can say, records a session run of the world beside it, and hands the report to the host to write
 * beside the world's runs (`commissioning/<driver>-<uid>-<UTC>.json`; the bench plan reads that folder).
 *
 *   commissionInPage({ world, unit, channel, driver, source, ofRef, io, open, write, principal }) → { report, validation, file }
 *   commissionIo({ title, danger }) → { io, done(result), dispose() }   the dialog a person at the machine answers
 *
 * The walk itself is world/commission-run.js, the same one the bench runner uses. Nothing here moves a machine by
 * itself: every action goes through the session, which records it first. The page adds no grant check of its own; the
 * caller asks the host for the standing grants the walk needs before it opens anything.
 */
import { h, button } from './dom.js';
import { ensureEditorStyles } from './editors/save.js';
import { l10n } from './i18n.js';
import { RunWriter } from '../../runtime/adapters/streams.js';
import { commissionRun } from '../../domain/world/commission-run.js';

/** The report's file name: the driver, the unit and the UTC start, as the bench runner names it. */
export const reportName = (driver, uid, started) => `${driver}-${uid}-${String(started).replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.json`;

/**
 * Walk `driver`'s checklist for one channel over `open` (the page's session), record it as a session run of `world` on
 * `source`, and write the report by `write(file, text)`. `io` is the person's questions; `principal` is who acts.
 */
export async function commissionInPage({ world, unit, channel, driver, level = 'bench', source, ofRef, io, open, write, principal, config = {}, options = {}, machine = {}, only = null, replica = 'page', now, sleep }) {
    if (!principal)
        throw Error('the walk acts as a named principal (person:… or agent:…)'); // i18n-ignore: a programming error, never shown to a person
    if (!source?.write || typeof write !== 'function')
        throw Error('a report is a file beside the world: no folder here can be written'); // i18n-ignore: the caller refuses first, in the person's words
    // A run is a file's record: it starts and ends even when the session never opens (a run.json that says so is honest).
    const at = now ? () => new Date(now()).toISOString() : undefined;
    const writer = await RunWriter.start(source, { of: world, ofRef, reality: 'physical', kind: 'session', title: `commissioning ${driver}`, replica, ...(at ? { now: at } : {}) });
    let stream = null, result;
    try {
        stream = await writer.open(unit, channel);
        const recorder = { run: writer.id, record: r => { try {
            stream.append(r);
        }
        catch (e) {
            io.say(l10n('workbench.ui.records-not-kept-message', '! records not kept: {message}', { message: e.message }));
        } } };
        result = await commissionRun({ driver, channel, unit, config, level, options, principal, io, machine, recorder, only, open, ...(now ? { now } : {}), ...(sleep ? { sleep } : {}) });
    }
    finally {
        await Promise.resolve(stream?.flush?.()).catch(() => { });
        await writer.close({ reason: 'commissioning finished' }).catch(() => { }); // i18n-ignore: run.json's reason, data
    }
    if (!result.report)
        return { ...result, file: null };
    const file = `commissioning/${reportName(driver, unit.uid, result.report.started)}`;
    await write(file, JSON.stringify(result.report, null, 2) + '\n');
    return { ...result, file };
}

/**
 * The dialog for the person at the machine: a running log of what the walk did, one question at a time, a cancel that
 * answers the question it stands on (a step the person will not answer fails; it is never taken as a pass). `done`
 * shows the report's outcome and waits for the person to close it.
 */
export function commissionIo({ title, subhead, danger }) {
    void ensureEditorStyles();
    let closed = false, pending = null, cancelWith = null;
    const log = h('div', { class: 'cagi-commission-log', role: 'log', 'aria-live': 'polite', style: { maxHeight: '38vh', overflow: 'auto', whiteSpace: 'pre-wrap', textAlign: 'left' } });
    const prompt = h('div', { class: 'cagi-commission-prompt' });
    const dlg = h('dialog', { class: 'ed-dialog', style: { maxWidth: '720px', width: '90vw' } });
    const line = text => { for (const part of String(text).split('\n'))
        log.append(h('div', {}, part || ' ')); log.scrollTop = log.scrollHeight; };
    const settle = value => { const p = pending; pending = null; cancelWith = null; prompt.replaceChildren(); p?.(value); };
    const cancel = () => { if (pending)
        settle(cancelWith);
    else
        close(); };
    const close = () => { if (!dlg.open)
        return; dlg.close(); dlg.remove(); closed = true; };
    const actions = h('div', { class: 'ed-dialog-actions' }, button(l10n('workbench.ui.cancel', 'Cancel'), cancel));
    dlg.append(h('div', { class: 'ed-dialog-title' }, title), ...(subhead ? [h('p', {}, subhead)] : []), h('p', {}, danger), log, prompt, actions);
    document.body.append(dlg);
    dlg.addEventListener('cancel', e => { e.preventDefault(); cancel(); });
    dlg.showModal();
    const io = {
        say: line,
        ask(question) {
            return new Promise(resolve => {
                if (closed)
                    return resolve('');
                const input = h('input', { 'aria-label': question, style: { width: '100%' } });
                const send = () => settle(input.value.trim());
                input.addEventListener('keydown', e => { if (e.key === 'Enter') {
                    e.preventDefault();
                    send();
                } });
                pending = resolve;
                cancelWith = '';
                prompt.replaceChildren(h('div', {}, question), input, h('div', { class: 'ed-dialog-actions' }, button(l10n('workbench.ui.answer', 'Answer'), send, { class: 'primary' })));
                requestAnimationFrame(() => input.focus());
            });
        },
        attest(question) {
            return new Promise(resolve => {
                if (closed)
                    return resolve({ ok: false, note: l10n('workbench.ui.cancelled', 'Cancelled') });
                const note = h('input', { 'aria-label': question, placeholder: l10n('workbench.ui.a-note-optional', 'A note (optional)'), style: { width: '100%' } });
                const said = ok => () => settle({ ok, ...(note.value.trim() ? { note: note.value.trim() } : {}) });
                pending = resolve;
                cancelWith = { ok: false, note: l10n('workbench.ui.cancelled', 'Cancelled') };
                prompt.replaceChildren(h('div', {}, question), note, h('div', { class: 'ed-dialog-actions' }, button(l10n('workbench.ui.yes', 'Yes'), said(true), { class: 'primary' }), button(l10n('workbench.ui.no', 'No'), said(false))));
                requestAnimationFrame(() => note.focus());
            });
        }
    };
    return {
        io,
        /** Show where the report went and whether it earned the level; resolve when the person closes the dialog. */
        done(result, extra = '') {
            line(extra);
            return new Promise(resolve => {
                if (closed)
                    return resolve();
                pending = () => resolve();
                cancelWith = undefined;
                prompt.replaceChildren(h('div', { class: 'ed-dialog-actions' }, button(l10n('workbench.ui.done', 'Done'), () => { settle(undefined); close(); resolve(); }, { class: 'primary' })));
            });
        },
        dispose: close
    };
}
