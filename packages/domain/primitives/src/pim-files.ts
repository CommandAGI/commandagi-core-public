/**
 * The bytes of the personal-information files (docs/next.md §5, `profile-fs.ts` for where they live): one event is one
 * `.ics` file, one contact one `.vcf` file. PURE, and shared by the api worker (which projects them into its index) and
 * the workbench's calendar and contacts apps (which read and write a project's own files), so a file either side
 * writes reads the same on the other.
 *
 * An event file is a plain iCalendar file any client opens. Three CommandAGI-only fields the iCalendar codec does not
 * model — the event's time zone, colour and conference link — and the event's id and uid ride as `X-CAGI-*` lines
 * inside the VEVENT (an unknown `X-` property is allowed by RFC 5545 and ignored by other clients); a file with none of
 * them (one an agent or another client wrote) reads as an event named by its file, so nothing is required of a writer.
 */
import { Contact } from "./contacts";
import { generateVcard } from "./vcard";
import { generateIcs, parseIcs, parseIcsDate, type CalendarAttendee, type CalendarEventStatus, type CalendarReminder } from "./calendar";

/** What an event file says (no owner, no calendar: those are where the file lives). */
export interface EventFile {
  id: string;
  uid: string;
  title: string;
  description: string;
  location: string;
  start: number;
  end: number | null;
  allDay: boolean;
  rrule: string;
  /** Occurrences of the rule the file drops (`EXDATE`, RFC 5545 §3.8.5.1), as the instants the rule would give. */
  exdates: number[];
  status: CalendarEventStatus;
  url: string;
  organizer: CalendarAttendee | null;
  attendees: CalendarAttendee[];
  sequence: number;
  reminders: CalendarReminder[];
  timezone: string;
  color: string;
  conferenceUrl: string;
}

const xEscape = (v: string): string => (v || "").replace(/\r?\n/g, "\\n");
const xUnescape = (v: string): string => (v || "").replace(/\\n/g, "\n").trim();

/** One `X-CAGI-<KEY>:<value>` line's value from an iCalendar string ("" when absent). */
export function readCagiProp(ics: string, key: string): string {
  const m = ics.match(new RegExp(`^X-CAGI-${key}:(.*)$`, "m"));
  return m ? xUnescape(m[1]!) : "";
}

/** An event as the bytes of its file: iCalendar, with the CommandAGI-only fields as `X-CAGI-*` lines in the VEVENT. */
export function eventFileText(event: Partial<EventFile> & Pick<EventFile, "id" | "title" | "start">, opts: { stamp?: number } = {}): string {
  const uid = event.uid || event.id;
  // An all-day event's start is its local midnight (see `CalendarEvent`); the file names a floating DATE, so it is
  // written as that calendar day whatever zone this runs in (`generateIcs` reads the day off the instant in UTC).
  const day = (ms: number) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  const ics = generateIcs(
    [
      {
        uid,
        title: event.title,
        description: event.description,
        location: event.location,
        start: event.allDay ? day(event.start) : event.start,
        end: event.end == null ? null : event.allDay ? day(event.end) : event.end,
        allDay: event.allDay,
        rrule: event.rrule,
        status: event.status,
        url: event.url,
        organizer: event.organizer ?? null,
        attendees: event.attendees ?? [],
        sequence: event.sequence,
        reminders: event.reminders ?? [],
        ...(opts.stamp !== undefined ? { stamp: opts.stamp } : {}),
      },
    ],
  );
  const props = [
    `X-CAGI-EVENT-ID:${xEscape(event.id)}`,
    `X-CAGI-UID:${xEscape(uid)}`,
    ...(event.timezone ? [`X-CAGI-TIMEZONE:${xEscape(event.timezone)}`] : []),
    ...(event.color ? [`X-CAGI-COLOR:${xEscape(event.color)}`] : []),
    ...(event.conferenceUrl ? [`X-CAGI-CONFERENCE-URL:${xEscape(event.conferenceUrl)}`] : []),
  ].join("\r\n");
  const withProps = ics.replace(/BEGIN:VEVENT\r?\n/, (m) => `${m}${props}\r\n`);
  const dropped = event.rrule ? uniqueSorted(event.exdates ?? []).map((ms) => exdateLine(ms, !!event.allDay)) : [];
  return dropped.length ? withProps.replace(/^RRULE:.*\r?\n/m, (m) => `${m}${dropped.join("\r\n")}\r\n`) : withProps;
}

const uniqueSorted = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b);
const two = (n: number): string => String(n).padStart(2, "0");

/** One `EXDATE` line for an occurrence: a day for an all-day series, else the instant in UTC. */
function exdateLine(ms: number, allDay: boolean): string {
  const d = new Date(ms);
  if (allDay) return `EXDATE;VALUE=DATE:${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`;
  return `EXDATE:${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}T${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`;
}

/** One VEVENT of a file, as the slice of the file's text it covers (`BEGIN:VEVENT` to the end of `END:VEVENT`'s line). */
export interface VeventBlock {
  start: number;
  end: number;
  text: string;
  /** The instance this block replaces (`RECURRENCE-ID`), or null for the event or series itself. */
  recurrenceId: number | null;
}

/** The instants a series row's `exdates` column holds (epoch ms, comma-separated): its EXDATEs and replaced instances. */
export function parseExdates(raw: string | null | undefined): number[] {
  return (raw ?? "").split(",").filter(Boolean).map(Number).filter(Number.isFinite);
}

const unfold = (s: string): string => s.replace(/\r?\n[ \t]/g, "");

/** Every VEVENT of a file in order, the overrides of a series (`RECURRENCE-ID`) included. */
export function veventBlocks(ics: string): VeventBlock[] {
  const out: VeventBlock[] = [];
  const re = /^BEGIN:VEVENT[ \t]*\r?\n[\s\S]*?^END:VEVENT[ \t]*(?:\r?\n|$)/gim;
  for (let m = re.exec(ics); m; m = re.exec(ics)) {
    const rid = /^RECURRENCE-ID[^:\r\n]*:(.*)$/im.exec(unfold(m[0]));
    out.push({ start: m.index, end: m.index + m[0].length, text: m[0], recurrenceId: rid ? parseIcsDate(rid[1]!).ms : null });
  }
  return out;
}

/** The `EXDATE` instants of one VEVENT block (comma lists and repeated lines both). */
export function exdatesOf(block: string): number[] {
  const out: number[] = [];
  for (const line of unfold(block).split(/\r?\n/)) {
    const m = /^EXDATE[^:]*:(.*)$/i.exec(line);
    if (!m) continue;
    for (const v of m[1]!.split(",")) {
      const ms = parseIcsDate(v).ms;
      if (ms !== null) out.push(ms);
    }
  }
  return uniqueSorted(out);
}

const wrap = (block: string): string => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${block.replace(/\r?\n?$/, "\r\n")}END:VCALENDAR\r\n`;

/** The series the file holds: its first VEVENT that is not an override. */
function masterBlock(text: string): VeventBlock | null {
  return veventBlocks(text).find((b) => b.recurrenceId === null) ?? null;
}

/** An instance of a series that has its own VEVENT (`RECURRENCE-ID`): what it says in place of the rule's occurrence. */
export interface EventOverride {
  recurrenceId: number;
  title: string;
  description: string;
  location: string;
  start: number;
  end: number | null;
  allDay: boolean;
  status: CalendarEventStatus;
}

export function parseEventOverrides(text: string): EventOverride[] {
  const out: EventOverride[] = [];
  for (const b of veventBlocks(text)) {
    if (b.recurrenceId === null) continue;
    const p = parseIcs(wrap(b.text)).events[0];
    if (!p || p.start === null) continue;
    out.push({ recurrenceId: b.recurrenceId, title: p.title || "Untitled event", description: p.description || "", location: p.location || "", start: p.start, end: p.end ?? null, allDay: !!p.allDay, status: p.status || "confirmed" });
  }
  return out.sort((a, b) => a.recurrenceId - b.recurrenceId);
}

/**
 * The file's text with one occurrence of its series dropped: an `EXDATE` line in the series' VEVENT (SEQUENCE + 1),
 * and the override of that instance, if it has one, removed. Everything else in the file stays byte for byte (other
 * events, a VTODO, other clients' properties). Throws when the file has no series. `occurrence` is the instant the
 * rule gives (the row's `occurrenceStart`).
 */
export function excludeOccurrence(text: string, occurrence: number): string {
  const master = masterBlock(text);
  if (!master || !/^RRULE[:;]/im.test(unfold(master.text))) throw Error("the file holds no repeating event");
  if (!Number.isFinite(occurrence)) throw Error("the occurrence has no start");
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const allDay = /^DTSTART;[^:\r\n]*VALUE=DATE(?:;|:)/im.test(unfold(master.text));
  let block = master.text;
  if (!exdatesOf(block).includes(occurrence)) {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((l) => /^RRULE[:;]/i.test(l));
    // A folded RRULE continues on the lines after it; the new line goes after the whole property.
    let after = at + 1;
    while (after < lines.length && /^[ \t]/.test(lines[after]!)) after++;
    lines.splice(after, 0, exdateLine(occurrence, allDay));
    block = lines.join(nl);
  }
  block = /^SEQUENCE:(\d+)/im.test(block) ? block.replace(/^SEQUENCE:(\d+)/im, (_m, n) => `SEQUENCE:${Number(n) + 1}`) : block.replace(/^END:VEVENT/im, `SEQUENCE:1${nl}END:VEVENT`);
  const swaps = [{ start: master.start, end: master.end, text: block }];
  for (const b of veventBlocks(text)) if (b.recurrenceId === occurrence) swaps.push({ start: b.start, end: b.end, text: "" });
  swaps.sort((a, b) => b.start - a.start);
  let out = text;
  for (const r of swaps) out = out.slice(0, r.start) + r.text + out.slice(r.end);
  return out;
}

/**
 * The event a file says: its first VEVENT that is not an override (one event or series per file), with the id its `X-CAGI-EVENT-ID` line names or,
 * failing that, the file's name without `.ics` (`stem`). Null when the file has no VEVENT or the event no start.
 */
export function parseEventFile(text: string, stem: string): EventFile | null {
  const master = masterBlock(text);
  const parsed = (master ? parseIcs(wrap(master.text)) : parseIcs(text)).events[0];
  if (!parsed || parsed.start === null) return null;
  return {
    id: readCagiProp(text, "EVENT-ID") || stem,
    uid: readCagiProp(text, "UID") || parsed.uid || "",
    title: parsed.title || "Untitled event",
    description: parsed.description || "",
    location: parsed.location || "",
    start: parsed.start,
    end: parsed.end ?? null,
    allDay: !!parsed.allDay,
    rrule: parsed.rrule || "",
    exdates: master ? exdatesOf(master.text) : [],
    status: parsed.status || "confirmed",
    url: parsed.url || "",
    organizer: parsed.organizer ?? null,
    attendees: parsed.attendees ?? [],
    sequence: parsed.sequence ?? 0,
    reminders: parsed.reminders ?? [],
    timezone: readCagiProp(text, "TIMEZONE"),
    color: readCagiProp(text, "COLOR"),
    conferenceUrl: readCagiProp(text, "CONFERENCE-URL"),
  };
}

/** The first card of a `.vcf` (an exported address book holds many; a contact is one card, one file). */
export function firstVcard(text: string): string {
  const end = /^END:VCARD/im.exec(text);
  return end ? text.slice(0, end.index + "END:VCARD".length) : text;
}

/**
 * A contact as a plain vCard 3.0 file (FN, N, EMAIL, ORG, TEL, NOTE, CATEGORIES) with none of the platform's
 * bookkeeping lines: what the workbench's contacts app writes into a project, and what any address book imports.
 * (The api worker writes the same card with its `X-CAGI-*` counters, `generateVcard`; both read back with `parseVcard`.)
 */
export function contactFileText(c: { email: string; name?: string; organization?: string; phone?: string; notes?: string; tags?: string[] }): string {
  const card = generateVcard(
    Contact.parse({
      id: "", userId: "", email: c.email, name: c.name ?? "", organization: c.organization ?? "", phone: c.phone ?? "",
      notes: c.notes ?? "", tags: c.tags ?? [], firstSeenAt: 0, lastSeenAt: 0, createdAt: 0, updatedAt: 0,
    }),
  );
  return card.split("\r\n").filter((l) => !l.startsWith("X-CAGI-")).join("\r\n");
}
