/**
 * Calendars and contacts as plain files (docs/formats.md, `packages/domain/core/src/profile-fs.ts`): a calendar is a
 * folder of `.ics` files (one event each, optional `calendar.json` naming it); a contact is one `.vcf`. No index, no
 * server: a change writes one file. The account's drive keeps the same files at `calendar/` and `contacts/` (the api
 * worker indexes them and serves CalDAV), so account and local projects work the same.
 *
 * Every `.ics` and `.vcf` in the project counts, wherever it is; hidden folders and the Trash do not. New events go to
 * `calendar/<name>/`, new contacts to `contacts/`, as on the account's drive. Pure apart from `files`
 * ({ list(dir) → paths, read(path) → bytes | null, write?, remove? }).
 */
import { eventFileText, parseEventFile, parseEventOverrides, excludeOccurrence as dropOccurrence, contactFileText, firstVcard } from '@commandagi/primitives/pim-files';
import { expandOccurrences } from '@commandagi/primitives/calendar';
import { parseVcard } from '@commandagi/primitives/vcard';
import { l10n } from '../../i18n.js';
import { TRASH_DIR } from '../../../../domain/world/sync.js';

export const EVENT_EXT = '.ics', CONTACT_EXT = '.vcf', CALENDAR_META = 'calendar.json';
export const CALENDAR_DIR = 'calendar', CONTACTS_DIR = 'contacts';
const decoder = new TextDecoder(), encoder = new TextEncoder();
const NEUTRAL = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#14b8a6', '#ec4899', '#6b7280'];
// A deleted event or card sits in the Trash (docs/sync.md): it is not an event or a contact any more.
const hidden = path => path.split('/').some(s => s.startsWith('.')) || path === TRASH_DIR || path.startsWith(`${TRASH_DIR}/`);
const dirOf = path => path.split('/').slice(0, -1).join('/');
const nameOf = path => path.split('/').pop();
const text = bytes => typeof bytes === 'string' ? bytes : decoder.decode(bytes);
const rand8 = () => { const b = new Uint8Array(4); (globalThis.crypto ?? { getRandomValues: a => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(b); return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); };

/** Each path once. roots: the whole project, or the account's `calendar/` or `contacts/`. */
async function listUnder(files, roots) {
    const seen = new Set();
    for (const root of roots)
        for (const p of await files.list(root))
            seen.add(p);
    return [...seen];
}

/** Lowercase letters, digits and dashes only, so the api worker's `profileSegment` keeps it unchanged. */
export function slug(title, fallback = 'event') {
    const s = String(title ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/[^a-z0-9-]/gi, '').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 48);
    return s || fallback;
}
const two = n => String(n).padStart(2, '0');
const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`; };

// ─── calendars ─────────────────────────────────────────────────────────────────────────────────────────────────

/** True when a rewrite keeps the whole file: one VEVENT, nothing the codec drops. */
export function roundTrips(source, event) {
    if ((source.match(/^BEGIN:VEVENT/gim) ?? []).length !== 1) return false;
    if (/^BEGIN:(?!VCALENDAR|VEVENT|VALARM|VTIMEZONE)/im.test(source)) return false;
    const again = parseEventFile(eventFileText(event, { stamp: 0 }), event.id);
    return !!again && JSON.stringify(again) === JSON.stringify(event);
}

/**
 * A calendar is a folder with `.ics` files or a `calendar.json`; events carry their `path`. A file that cannot be read
 * or holds no event is reported, never dropped. Resolves { calendars, events, unreadable: [{ path, reason }] } in old
 * commandagi's shapes (packages/domain/core/src/calendar.ts), so its month view draws them unchanged.
 */
export async function loadCalendars(files, { writable = typeof files.write === 'function', now = Date.now(), roots = [''] } = {}) {
    const paths = (await listUnder(files, roots)).filter(p => !hidden(p));
    const icsPaths = paths.filter(p => p.toLowerCase().endsWith(EVENT_EXT));
    const metaPaths = paths.filter(p => nameOf(p) === CALENDAR_META);
    const byDir = new Map();
    const dirEntry = dir => { let e = byDir.get(dir); if (!e) byDir.set(dir, e = { dir, meta: null }); return e; };
    for (const p of icsPaths) dirEntry(dirOf(p));
    await Promise.all(metaPaths.map(async p => {
        try { dirEntry(dirOf(p)).meta = JSON.parse(text(await files.read(p))); } catch { dirEntry(dirOf(p)).meta = null; }
    }));
    const dirs = [...byDir.keys()].sort();
    const calendars = dirs.map((dir, i) => {
        const meta = byDir.get(dir).meta ?? {};
        const readOnly = !writable || meta.readOnly === true;
        return {
            id: dir || '.', userId: 'local', name: typeof meta.name === 'string' && meta.name ? meta.name : (dir.split('/').pop() || files.name || 'calendar'),
            color: typeof meta.color === 'string' && meta.color ? meta.color : NEUTRAL[i % NEUTRAL.length], source: 'manual', icsUrl: '', readOnly, lastSyncedAt: 0,
            access: readOnly ? 'viewer' : 'owner', createdAt: Number(meta.createdAt) || 0, updatedAt: Number(meta.updatedAt) || 0, dir
        };
    });
    const events = [], unreadable = [];
    await Promise.all(icsPaths.map(async path => {
        const bytes = await files.read(path);
        if (!bytes) return void unreadable.push({ path, reason: l10n('workbench.ui.could-not-be-read', 'Could not be read') });
        const source = text(bytes);
        const stem = nameOf(path).replace(/\.ics$/i, '');
        let ev = null;
        try { ev = parseEventFile(source, stem); } catch (e) { return void unreadable.push({ path, reason: e.message }); }
        if (!ev) return void unreadable.push({ path, reason: l10n('workbench.ui.no-event-with-a-start-in', 'No event with a start in it') });
        // `excludable`: a series whose one date can be dropped even when the file holds more than the codec keeps whole.
        events.push({ ...ev, id: path, eventId: ev.id, userId: 'local', calendarId: dirOf(path) || '.', path, editable: writable && roundTrips(source, ev), excludable: writable && !!ev.rrule, overrides: ev.rrule ? parseEventOverrides(source) : [], createdAt: 0, updatedAt: now });
    }));
    events.sort((a, b) => a.start - b.start || a.path.localeCompare(b.path));
    unreadable.sort((a, b) => a.path.localeCompare(b.path));
    return { calendars, events, unreadable };
}

/**
 * The occurrences that fall in the window [start, end]: a recurring event appears on every day its rule names (less its
 * `EXDATE`s, with an instance that has its own VEVENT drawn from that VEVENT), not only its first; a plain event appears
 * when it overlaps. Each row is its file's event at that occurrence — same `path`, `editable` and `excludable` (so a row
 * still opens, edits and deletes its one file), a distinct `id` per occurrence, its own `start`/`end`, `seriesStart`
 * (the file's own start) and `occurrenceStart` (the instant the rule gives, which an EXDATE names).
 */
export function occurrencesIn(events, { start, end }) {
    const out = [];
    for (const e of events) {
        if (!e.rrule) {
            if (expandOccurrences({ start: e.start, end: e.end, rrule: '' }, start, end).length) out.push(e);
            continue;
        }
        const replaced = new Set((e.overrides ?? []).map(o => o.recurrenceId));
        for (const o of expandOccurrences({ start: e.start, end: e.end, rrule: e.rrule, exdates: e.exdates ?? [] }, start, end)) {
            if (replaced.has(o.start)) continue;
            out.push({ ...e, id: `${e.id}#${o.start}`, start: o.start, end: o.end, seriesStart: e.start, occurrenceStart: o.start });
        }
        for (const o of e.overrides ?? []) {
            if (o.status === 'cancelled' || (o.end ?? o.start) < start || o.start > end) continue;
            out.push({ ...e, ...o, id: `${e.id}#${o.recurrenceId}`, seriesStart: e.start, occurrenceStart: o.recurrenceId, overrides: [], editable: false });
        }
    }
    return out.sort((a, b) => a.start - b.start || a.path.localeCompare(b.path));
}

/**
 * `<calendar dir>/<yyyymmdd>-<title slug>-<8 hex>.ics`: the day sorts the folder; the suffix keeps same-title events
 * apart and the id unique in the account's index. `calendarDir` defaults to `calendar/my-calendar`.
 * → { path, text, meta? }; `meta` is a `calendar.json` to write first for a new folder.
 */
export function newEventFile({ calendarDir, title, start, end = null, allDay = false, location = '', description = '', now = Date.now() }, existing = new Set()) {
    if (!Number.isFinite(start)) throw Error(l10n('workbench.ui.an-event-has-a-start', 'An event has a start'));
    if (end !== null && Number.isFinite(end) && end <= start && !allDay) throw Error(l10n('workbench.ui.an-event-ends-after-it-starts', 'An event ends after it starts'));
    const dir = String(calendarDir ?? `${CALENDAR_DIR}/my-calendar`).replace(/^\/+|\/+$/g, '');
    let stem;
    do stem = `${dayOf(start)}-${slug(title)}-${rand8()}`; while (existing.has(`${dir}/${stem}.ics`));
    const event = { id: stem, uid: `${stem}@commandagi`, title: String(title ?? '').trim() || l10n('workbench.ui.untitled-event', 'Untitled event'), description, location, start, end: Number.isFinite(end) ? end : null, allDay, status: 'confirmed', sequence: 0, reminders: [], attendees: [], organizer: null, rrule: '', url: '', timezone: '', color: '', conferenceUrl: '' };
    const path = dir ? `${dir}/${stem}.ics` : `${stem}.ics`;
    return { path, id: stem, text: eventFileText(event, { stamp: now }), ...(existing.has(`${dir}/${CALENDAR_META}`) || dir === '' ? {} : { metaPath: `${dir}/${CALENDAR_META}` }) };
}

/** Name and colour: what the account's index reads back. */
export function calendarMetaText({ id, name, color = '', now = Date.now() }) {
    return `${JSON.stringify({ id, name, color, source: 'manual', icsUrl: '', readOnly: false, lastSyncedAt: 0, createdAt: now, updatedAt: now }, null, 2)}\n`;
}

/** Also writes the folder's `calendar.json` when it has none. Resolves the event's path. */
export async function createEvent(files, input) {
    if (typeof files.write !== 'function') throw Error(l10n('workbench.ui.this-folder-is-read-only', 'This folder is read-only'));
    const dirOfNew = String(input.calendarDir ?? `${CALENDAR_DIR}/my-calendar`).replace(/^\/+|\/+$/g, '');
    const paths = new Set(await files.list(dirOfNew));
    const made = newEventFile(input, paths);
    if (made.metaPath) {
        const dir = dirOf(made.path), name = dir.split('/').pop();
        await files.write(made.metaPath, encoder.encode(calendarMetaText({ id: name, name: input.calendarName || name.replace(/-/g, ' ') })));
    }
    await files.write(made.path, encoder.encode(made.text));
    return { path: made.path, id: made.id };
}

/**
 * Refuses a file the codec would not keep whole (several events, dropped components); edit that one as text.
 */
export async function updateEvent(files, path, patch) {
    if (typeof files.write !== 'function') throw Error(l10n('workbench.ui.this-folder-is-read-only', 'This folder is read-only'));
    const bytes = await files.read(path);
    if (!bytes) throw Error(l10n('workbench.ui.path-could-not-be-read', '{path} could not be read', { path }));
    const source = text(bytes), ev = parseEventFile(source, nameOf(path).replace(/\.ics$/i, ''));
    if (!ev) throw Error(l10n('workbench.ui.path-holds-no-event', '{path} holds no event', { path }));
    if (!roundTrips(source, ev)) throw Error(l10n('workbench.ui.path-holds-more-than-the-calendar', '{path} holds more than the calendar keeps whole (several events, or parts it does not model): edit it as text', { path }));
    const next = { ...ev, ...patch, sequence: (ev.sequence ?? 0) + 1 };
    await files.write(path, encoder.encode(eventFileText(next)));
    return { path };
}

/**
 * Drops one date of a series: an `EXDATE` in the file (RFC 5545), the rest of the file as it was. `occurrenceStart` is
 * the row's `occurrenceStart`. Works on a file with overrides or other events, which `updateEvent` refuses.
 */
export async function excludeOccurrence(files, path, occurrenceStart) {
    if (typeof files.write !== 'function') throw Error(l10n('workbench.ui.this-folder-is-read-only', 'This folder is read-only'));
    const bytes = await files.read(path);
    if (!bytes) throw Error(l10n('workbench.ui.path-could-not-be-read', '{path} could not be read', { path }));
    let next;
    try { next = dropOccurrence(text(bytes), occurrenceStart); }
    catch { throw Error(l10n('workbench.ui.path-holds-no-repeating-event', '{path} holds no repeating event', { path })); }
    await files.write(path, encoder.encode(next));
    return { path };
}

export async function deleteEvent(files, path) {
    if (typeof files.remove !== 'function') throw Error(l10n('workbench.ui.this-folder-cannot-delete-files-here', 'This folder cannot delete files here'));
    await files.remove(path);
    return { path };
}

// ─── contacts ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The api worker's `profileSegment`: lowercase, no slash, no leading dot. */
export const contactStem = email => String(email ?? '').trim().toLowerCase().replace(/[\\/\u0000-\u001f]+/g, '-').replace(/^\.+/, '') || '_';

const MODELLED = new Set(['BEGIN', 'END', 'VERSION', 'FN', 'N', 'EMAIL', 'ORG', 'TEL', 'NOTE', 'CATEGORIES']);
/** True when the address book keeps the card whole (one card, one email and phone, no photo or address); else edit as text. */
export function cardRoundTrips(source) {
    if ((source.match(/^BEGIN:VCARD/gim) ?? []).length !== 1) return false;
    const names = source.replace(/\r?\n[ \t]/g, '').split(/\r?\n/).filter(Boolean).map(l => l.split(/[:;]/)[0].trim().toUpperCase());
    if (names.some(n => !MODELLED.has(n) && !n.startsWith('X-CAGI-'))) return false;
    return names.filter(n => n === 'EMAIL').length <= 1 && names.filter(n => n === 'TEL').length <= 1;
}

/**
 * Each `.vcf`'s first card with an email. { contacts: [{ id, path, email, name, organization, phone, notes, tags,
 * editable }], unreadable }, sorted by name, then address.
 */
export async function loadContacts(files, { roots = [''] } = {}) {
    const paths = (await listUnder(files, roots)).filter(p => p.toLowerCase().endsWith(CONTACT_EXT) && !hidden(p));
    const contacts = [], unreadable = [];
    await Promise.all(paths.map(async path => {
        const bytes = await files.read(path);
        if (!bytes) return void unreadable.push({ path, reason: l10n('workbench.ui.could-not-be-read', 'Could not be read') });
        let c;
        try { c = parseVcard(firstVcard(text(bytes))); } catch (e) { return void unreadable.push({ path, reason: e.message }); }
        if (!c.email) return void unreadable.push({ path, reason: l10n('workbench.ui.no-email-in-the-card', 'No email in the card') });
        contacts.push({ id: path, path, email: c.email, name: c.name, organization: c.organization, phone: c.phone, notes: c.notes, tags: c.tags, editable: typeof files.write === 'function' && cardRoundTrips(text(bytes)) });
    }));
    contacts.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email) || a.path.localeCompare(b.path));
    unreadable.sort((a, b) => a.path.localeCompare(b.path));
    return { contacts, unreadable };
}

/** Writes `contacts/<email>.vcf`, or updates the card with that address: the address is the key. */
export async function saveContact(files, input, { roots = [''] } = {}) {
    if (typeof files.write !== 'function') throw Error(l10n('workbench.ui.this-folder-is-read-only', 'This folder is read-only'));
    const email = String(input.email ?? '').trim();
    if (!email || !email.includes('@')) throw Error(l10n('workbench.ui.an-email-address-is-required', 'An email address is required'));
    const { contacts } = await loadContacts(files, { roots });
    const same = contacts.find(c => c.email.trim().toLowerCase() === email.toLowerCase());
    if (same && !same.editable) throw Error(l10n('workbench.ui.path-holds-more-than-the-address', '{path} holds more than the address book keeps whole (several cards, a photo, an address, …): edit it as text', { path: same.path }));
    const path = same?.path ?? `${CONTACTS_DIR}/${contactStem(email)}${CONTACT_EXT}`;
    // A blank field is omitted, so saving an existing address changes only the filled fields.
    const given = v => (typeof v === 'string' ? v.trim() : v) || undefined;
    const merged = { email: same?.email ?? email, name: given(input.name) ?? same?.name ?? '', organization: given(input.organization) ?? same?.organization ?? '', phone: given(input.phone) ?? same?.phone ?? '', notes: given(input.notes) ?? same?.notes ?? '', tags: input.tags?.length ? input.tags : same?.tags ?? [] };
    await files.write(path, encoder.encode(contactFileText({ ...merged, name: String(merged.name).trim(), organization: String(merged.organization).trim(), phone: String(merged.phone).trim(), notes: String(merged.notes).trim() })));
    return { path, created: !same };
}

export async function deleteContact(files, path) {
    if (typeof files.remove !== 'function') throw Error(l10n('workbench.ui.this-folder-cannot-delete-files-here', 'This folder cannot delete files here'));
    await files.remove(path);
    return { path };
}
