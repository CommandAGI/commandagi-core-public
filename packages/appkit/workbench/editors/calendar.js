/**
 * Calendar viewer for `.ics` (domain/world/agenda.js): every occurrence in order, grouped by day, in the viewer's time
 * zone. Read-only and offline; it accepts and answers no invitation. A repeating event is expanded (its rule also read
 * out); a rule with no end is shown for a year from its start and its last row says it goes on. A time with no zone,
 * or a zone this browser does not know, is shown as written and says so. A multi-day event is under its first day and
 * says how long it runs. `view: { bar: false, zone: <IANA zone> }`.
 */
import { h, notice } from '../dom.js';
import { headerTools } from './chrome.js';
import { events, lastDay } from '../../../domain/world/agenda.js';
import { l10n, currentLocale } from '../i18n.js';
import { viewPicture } from './view-picture.js';

/** A day's heading: its weekday in the shell's locale (Intl names it; the pseudolocale reads as English), then its date. */
export const heading = (date, locale = currentLocale()) => {
    let names;
    try {
        names = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
    }
    catch {
        names = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: 'UTC' });
    }
    return `${names.format(new Date(`${date}T00:00:00Z`))} ${date}`;
};
const viewerZone = () => { try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
catch {
    return 'UTC';
} };
const span = e => {
    if (e.start.allDay)
        return lastDay(e) === e.start.date ? l10n('workbench.ui.all-day', 'All day') : l10n('workbench.ui.all-day-until-lastday', 'All day until {lastDay}', { lastDay: lastDay(e) });
    const end = e.end && !e.end.allDay ? (e.end.date === e.start.date ? e.end.time : `${e.end.date} ${e.end.time}`) : null;
    return `${e.start.time}${end ? ` – ${end}` : ''}`;
};
/** What a row says about its time beyond the clock: written with no zone, or in a zone not known here. */
const asWritten = e => e.start.allDay || e.start.zone ? null : e.start.tzid ? l10n('workbench.ui.time-in-tzid-as-written', 'In {tzid}, as written (a zone this browser does not know)', { tzid: e.start.tzid }) : l10n('workbench.ui.time-as-written-no-zone', 'As written (the file gives no zone)');

/** The agenda's rules (editors.css `.cal …`). */
const RULES = /^\.cal(?=[\s>:.[-]|$)/;
const byDay = list => { const days = new Map(); for (const e of list)
    (days.get(e.start.date) ?? days.set(e.start.date, []).get(e.start.date)).push(e); return days; };

export default {
    // Not the declared default: a `.ics` opens in the calendar app (apps.json), and this read-only viewing of one file
    // stays its "open with". With no bundle (a checkout), this is still what opens an `.ics`: its own extension outranks
    // the text fallback.
    id: 'calendar-view', name: 'Calendar view', extensions: ['.ics'], capabilities: { edit: false },
    /**
     * The top of its agenda page as the view lays it out (docs/suggestions.md § previews): its first days, each with its
     * events' times, titles and places. Only the file's own words: a day is its date, an all-day event has no time.
     */
    preview(file, ctx) {
        const { events: list } = events(new TextDecoder().decode(file.bytes), { zone: viewerZone() });
        if (!list.length)
            return null;
        const time = e => e.start.allDay ? '' : span(e);
        const page = h('div', { class: 'cal' }, [...byDay(list.slice(0, 24))].map(([date, es]) => h('section', { class: 'cal-day' }, h('h3', {}, date), es.map(e => h('div', { class: 'cal-event' }, h('span', { class: 'cal-time' }, time(e)), h('b', { class: 'cal-title' }, e.summary), e.location ? h('span', { class: 'cal-where' }, e.location) : null)))));
        return viewPicture(page, ctx, { rules: RULES });
    },
    mount(container, file, ctx) {
        const zone = typeof ctx.state?.zone === 'string' ? ctx.state.zone : viewerZone();
        const { events: list, skipped } = events(new TextDecoder().decode(file.bytes), { zone });
        const row = e => h('div', { class: 'cal-event', ...(e.occurrence ? { 'data-occurrence': e.occurrence } : {}) },
            h('span', { class: 'cal-time' }, span(e)),
            h('b', { class: 'cal-title' }, e.summary),
            e.location ? h('span', { class: 'cal-where' }, e.location) : null,
            asWritten(e) ? h('span', { class: 'cal-note' }, asWritten(e)) : null,
            e.repeats ? h('span', { class: 'cal-repeat' }, e.notExpanded
                ? l10n('workbench.ui.repeats-not-expanded', 'Repeats {repeats}; shown once ({part} is not expanded here)', { repeats: e.repeats, part: e.notExpanded })
                : e.continues ? l10n('workbench.ui.repeats-and-goes-on', 'Repeats {repeats}; goes on after this', { repeats: e.repeats }) : l10n('workbench.ui.repeats-repeats', 'Repeats {repeats}', { repeats: e.repeats })) : null,
            e.description ? h('span', { class: 'cal-note' }, e.description) : null);
        const body = h('div', { class: 'cal' }, list.length ? [...byDay(list)].map(([date, es]) => h('section', { class: 'cal-day', 'data-date': date }, h('h3', {}, heading(date)), es.map(row))) : notice(l10n('workbench.ui.no-events-in-this-file', 'No events in this file.'), 'muted'), skipped ? notice(l10n('workbench.ui.count-events-without-a-readable-start-left-out', '{count, plural, one {# event} other {# events}} without a readable start left out.', { count: skipped }), 'warn') : null);
        container.append(...[ctx.state?.bar === false ? null : headerTools(file, ctx, h('span', { class: 'ed-ro' }, l10n('workbench.ui.count-events-in-zone', '{count, plural, one {# event} other {# events}} · times in {zone}', { count: list.length, zone }))), body].filter(Boolean));
        return () => { };
    }
};
