/**
 * The calendar app over plain `.ics` files (pim-files.js, docs/formats.md): old commandagi's month view (web-app-worker
 * routes/app/calendar: `CalendarView`, "new event" sheet, layout messages) over the files. Each `.ics` is an event of
 * its folder, expanded to each day a rule names. "New event" writes one file (`calendar/<name>/<day>-<title>-<id>.ics`,
 * the account drive's layout). An agenda row of a file the calendar keeps whole edits or deletes that event; any other
 * opens as text.
 *
 * Two sources (local-pim.jsx): the project's files (default, watched, so another program's `.ics` reaches the open
 * pane) and, with a linked account, `my account`: the drive's `calendar/` folder, the files the api worker indexes and
 * serves over CalDAV, so an event written here reaches the phone and the cloud calendar.
 *
 *   /app/calendar                the project's month (`?m=YYYY-MM`)
 *   /app/calendar?on=account     the account's
 */
import { createElement as h } from 'react';
import { pages } from '../pages.jsx';
import { CalendarView, visibleRange } from '@web/routes/app/calendar/CalendarView.tsx';
import { NewEventButton } from '@web/routes/app/calendar/NewEventButton.tsx';
import { loadCalendars, createEvent, occurrencesIn } from './pim-files.js';
import { editEvent } from './pim-editors.js';
import { withProjectFiles, sourceFor, SourceSwitch, Notice, unreadableNote } from './local-pim.jsx';
import { FilesWatch } from './watch-client.jsx';
import { l10n } from '../../i18n.js';

/** Replaces the "new event" server action: writes one file in the shown source. */
const creatorFor = files => async input => {
    try {
        const calendarId = input.calendarId && input.calendarId !== '.' ? input.calendarId : undefined;
        await createEvent(files, { title: input.title, start: input.start, end: input.end, allDay: input.allDay, location: input.location, description: input.description, calendarDir: calendarId });
        return { ok: true };
    }
    catch (e) {
        return { ok: false, error: e.message };
    }
};

async function CalendarHome({ searchParams }) {
    const { m, on } = await searchParams;
    const source = await sourceFor(on, 'calendar');
    const { files, kind, roots } = source;
    const { calendars, events, unreadable } = await loadCalendars(files, { roots });
    const range = visibleRange(m);
    const writable = typeof files.write === 'function';
    // A row of a file the calendar keeps whole opens the event's sheet (edit or delete); any other opens as text.
    // A series in a file the calendar does not keep whole still opens the sheet, for dropping one date.
    const openRow = e => e.editable || (e.excludable && e.occurrenceStart !== undefined) ? editEvent(files, e) : files.open?.(e.path);
    return h('div', null,
        h(FilesWatch, { files, match: p => /(\.ics|calendar\.json)$/i.test(p) }),
        h(SourceSwitch, { kind, linked: source.linked, project: files.name, href: to => `/app/calendar${to === 'account' ? '?on=account' : ''}` }),
        !writable ? h(Notice, null, l10n('workbench.ui.this-folder-is-read-only-open-a-folder-to-add-events', 'This folder is read-only: open another folder to add events')) : null,
        unreadable.length ? h(Notice, null, unreadableNote(unreadable)) : null,
        h(CalendarView, {
            m,
            query: kind === 'account' ? 'on=account' : undefined,
            calendars,
            events: occurrencesIn(events, range),
            action: writable ? h(NewEventButton, { calendars, create: creatorFor(files) }) : null,
            openEvent: writable || typeof files.open === 'function' ? openRow : undefined
        }));
}

export default withProjectFiles(pages({
    '/app/calendar': { page: CalendarHome }
}, { home: '/app/calendar' }), () => l10n('workbench.ui.the-calendar', 'The calendar'));
