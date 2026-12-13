/**
 * Editing a calendar event or a contact in the pane (the shell's sheet, sheet.js), over the project's own files
 * (pim-files.js): an event's title, day, times, all-day flag, place and notes go into its one `.ics`; a contact's
 * name, organization, phone and notes into its `.vcf` (the address is its key, so the email is shown, not edited).
 * Only a file the codec keeps whole is offered here (`editable`); the page opens every other row as text instead.
 *
 * After a write the page re-runs (`commandagi:revalidate`, pages.jsx), so the month and the list show the file now.
 */
import { h, button, checkbox } from '../../dom.js';
import { openSheet } from '../../sheet.js';
import { l10n } from '../../i18n.js';
import { updateEvent, deleteEvent, excludeOccurrence, saveContact } from './pim-files.js';

const pad = n => String(n).padStart(2, '0');
const dateOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeOf = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const again = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event('commandagi:revalidate')); };

const field = (label, el) => h('div', { class: 'field' }, h('label', {}, label), el);

/**
 * The sheet that edits one event file: save rewrites it, delete removes it. A row of a series also offers "delete this
 * occurrence" (an EXDATE for that date; the series stays); save and delete then act on the whole series, and the sheet
 * says so. A series in a file the codec does not keep whole (an override, another event) offers only that one action.
 */
export function editEvent(files, event) {
    return openSheet({
        id: 'pim-event',
        title: l10n('workbench.ui.edit-the-event', 'Edit the event'),
        render: (body, sheet) => {
            const title = h('input', { type: 'text', value: event.title ?? '', 'aria-label': l10n('workbench.ui.title', 'Title') });
            // A row of a series is one occurrence; the file's own date is the series' first.
            const date = h('input', { type: 'date', value: dateOf(event.seriesStart ?? event.start), 'aria-label': l10n('workbench.ui.date', 'Date') });
            const allDay = checkbox({ 'aria-label': l10n('workbench.ui.all-day', 'All day') });
            allDay.checked = !!event.allDay;
            const start = h('input', { type: 'time', value: timeOf(event.start), 'aria-label': l10n('workbench.ui.start-time', 'Start time') });
            const end = h('input', { type: 'time', value: event.end ? timeOf(event.end) : '', 'aria-label': l10n('workbench.ui.end-time', 'End time') });
            const location = h('input', { type: 'text', value: event.location ?? '', 'aria-label': l10n('workbench.ui.location', 'Location') });
            const notes = h('textarea', { rows: 3, 'aria-label': l10n('workbench.ui.notes', 'Notes') }, event.description ?? '');
            const times = h('div', { class: 'field' }, h('label', {}, l10n('workbench.ui.time', 'Time')), h('div', { style: 'display:flex;gap:8px' }, start, end));
            const paint = () => { times.style.display = allDay.checked ? 'none' : ''; };
            allDay.addEventListener('change', paint);
            paint();
            const error = h('p', { class: 'text-bad' });
            const busy = { value: false };
            const run = async fn => {
                if (busy.value) return;
                busy.value = true;
                error.textContent = '';
                try {
                    await fn();
                    sheet.close();
                    again();
                }
                catch (e) {
                    error.textContent = e?.message ?? String(e);
                }
                finally {
                    busy.value = false;
                }
            };
            const save = () => run(async () => {
                const t = title.value.trim();
                const at = allDay.checked || !start.value ? new Date(`${date.value}T00:00`).getTime() : new Date(`${date.value}T${start.value}`).getTime();
                const to = allDay.checked || !end.value ? null : new Date(`${date.value}T${end.value}`).getTime();
                if (!t) throw Error(l10n('workbench.ui.give-the-event-a-title', 'Give the event a title'));
                if (!Number.isFinite(at)) throw Error(l10n('workbench.ui.pick-a-valid-date', 'Pick a valid date'));
                if (to !== null && to <= at) throw Error(l10n('workbench.ui.an-event-ends-after-it-starts', 'An event ends after it starts'));
                await updateEvent(files, event.path, { title: t, start: at, end: to, allDay: allDay.checked, location: location.value.trim(), description: notes.value.trim() });
            });
            const remove = () => run(() => deleteEvent(files, event.path));
            const series = event.occurrenceStart !== undefined && event.excludable;
            const removeOccurrence = () => run(() => excludeOccurrence(files, event.path, event.occurrenceStart));
            const whole = event.editable !== false;
            if (!whole) {
                body.append(
                    h('p', { class: 'muted' }, l10n('workbench.ui.this-file-holds-more-than-the-calendar', 'This file holds more than the calendar keeps whole: it can drop this date, and the rest is edited as text')),
                    error,
                    h('div', { style: 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px' },
                        button(l10n('workbench.ui.cancel', 'Cancel'), () => sheet.close()),
                        button(l10n('workbench.ui.delete-this-occurrence', 'Delete this occurrence'), removeOccurrence, { class: 'primary' })));
                return;
            }
            body.append(
                series ? h('p', { class: 'muted' }, l10n('workbench.ui.this-event-repeats-save-and-delete', 'This event repeats: save and delete change the whole series')) : null,
                h('div', { class: 'fields' },
                    field(l10n('workbench.ui.title', 'Title'), title),
                    field(l10n('workbench.ui.date', 'Date'), date),
                    field(l10n('workbench.ui.all-day', 'All day'), allDay),
                    times,
                    field(l10n('workbench.ui.location', 'Location'), location),
                    field(l10n('workbench.ui.notes', 'Notes'), notes)),
                error,
                h('div', { class: 'row', style: 'display:flex;justify-content:space-between;gap:8px;margin-top:12px' },
                    h('div', { style: 'display:flex;gap:8px' },
                        button(l10n('workbench.ui.delete', 'Delete'), remove),
                        series ? button(l10n('workbench.ui.delete-this-occurrence', 'Delete this occurrence'), removeOccurrence) : null),
                    h('div', { style: 'display:flex;gap:8px' },
                        button(l10n('workbench.ui.cancel', 'Cancel'), () => sheet.close()),
                        button(l10n('workbench.ui.save', 'Save'), save, { class: 'primary' }))));
            title.focus();
        }
    });
}

/** The sheet that edits one contact card: the fields not given stay as they are. */
export function editContact(files, contact) {
    return openSheet({
        id: 'pim-contact',
        title: l10n('workbench.ui.edit-the-contact', 'Edit the contact'),
        render: (body, sheet) => {
            const name = h('input', { type: 'text', value: contact.name ?? '', 'aria-label': l10n('workbench.ui.name', 'Name') });
            const organization = h('input', { type: 'text', value: contact.organization ?? '', 'aria-label': l10n('workbench.ui.organization', 'Organization') });
            const phone = h('input', { type: 'text', value: contact.phone ?? '', 'aria-label': l10n('workbench.ui.phone', 'Phone') });
            const notes = h('textarea', { rows: 3, 'aria-label': l10n('workbench.ui.notes', 'Notes') }, contact.notes ?? '');
            const error = h('p', { class: 'text-bad' });
            let busy = false;
            const save = async () => {
                if (busy) return;
                busy = true;
                error.textContent = '';
                try {
                    await saveContact(files, { email: contact.email, name: name.value, organization: organization.value, phone: phone.value, notes: notes.value });
                    sheet.close();
                    again();
                }
                catch (e) {
                    error.textContent = e?.message ?? String(e);
                }
                finally {
                    busy = false;
                }
            };
            body.append(
                h('p', { class: 'muted' }, contact.email),
                h('div', { class: 'fields' },
                    field(l10n('workbench.ui.name', 'Name'), name),
                    field(l10n('workbench.ui.organization', 'Organization'), organization),
                    field(l10n('workbench.ui.phone', 'Phone'), phone),
                    field(l10n('workbench.ui.notes', 'Notes'), notes)),
                error,
                h('div', { style: 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px' },
                    button(l10n('workbench.ui.cancel', 'Cancel'), () => sheet.close()),
                    button(l10n('workbench.ui.save', 'Save'), save, { class: 'primary' })));
            name.focus();
        }
    });
}
