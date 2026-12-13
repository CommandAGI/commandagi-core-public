/**
 * Calendar — first-party per-user calendars + events. Each calendar and event is owned by exactly one
 * `userId`; a user may keep several color-coded calendars and explicitly share a calendar through the
 * same Drive-folder ACL substrate used by its source files.
 *
 * Ownership & visibility (the load-bearing rules):
 *   - Every calendar/event has exactly one owner; there is no arbitrary cross-user id browsing.
 *   - Explicit shares grant viewer or editor access. Owners alone manage calendar settings/shares;
 *     owners and editors change events; viewers read.
 *
 * Times are epoch milliseconds. `start` is the start instant (for all-day events, local midnight);
 * `end` is the end instant or null (a point-in-time event).
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

/** How a calendar was created. */
export const CalendarSource = lazySchema(() => z.enum(["manual", "ics", "agent"]));
export type CalendarSource = z.infer<typeof CalendarSource>;

/** A calendar as surfaced to an authenticated caller (DB row → API shape). */
export const Calendar = lazySchema(() => z.object({
  id: z.string(),
  /** Owner — the platform user whose calendar this belongs to. */
  userId: z.string(),
  name: z.string().default(""),
  /** hex like "#3b82f6" or "" -> default neutral */
  color: z.string().default(""),
  source: CalendarSource.default("manual"),
  /** for subscribed/imported calendars; "" otherwise */
  icsUrl: z.string().default(""),
  readOnly: z.boolean().default(false),
  /** last refresh of a subscribed calendar (epoch ms; 0 = never). */
  lastSyncedAt: z.number().default(0),
  /** The acting caller's access to this calendar: "owner" (theirs) or a shared role. */
  access: z.enum(["owner", "editor", "viewer"]).default("owner"),
  createdAt: z.number(),
  updatedAt: z.number(),
}));
export type Calendar = z.infer<typeof Calendar>;
export type CalendarAccess = z.infer<typeof Calendar>["access"];

/** The lifecycle status of an event (mirrors the ICS STATUS values we care about). */
export const CalendarEventStatus = lazySchema(() => z.enum(["confirmed", "tentative", "cancelled"]));
export type CalendarEventStatus = z.infer<typeof CalendarEventStatus>;

/** An attendee's RSVP state (maps to the ICS PARTSTAT values). */
export const CalendarAttendeeStatus = lazySchema(() => z.enum(["needs-action", "accepted", "declined", "tentative"]));
export type CalendarAttendeeStatus = z.infer<typeof CalendarAttendeeStatus>;

/** An event participant (organizer or invitee). */
export const CalendarAttendee = lazySchema(() => z.object({
  email: z.string().default(""),
  name: z.string().default(""),
  /** ICS ROLE (e.g. "REQ-PARTICIPANT", "CHAIR") — informational. */
  role: z.string().default(""),
  status: CalendarAttendeeStatus.default("needs-action"),
  /** true = this attendee is the organizer. */
  organizer: z.boolean().default(false),
}));
export type CalendarAttendee = z.infer<typeof CalendarAttendee>;

/** ICS itip method for an invite payload (VCALENDAR-level METHOD). */
export const IcsMethod = lazySchema(() => z.enum(["REQUEST", "REPLY", "CANCEL", "PUBLISH"]));
export type IcsMethod = z.infer<typeof IcsMethod>;

/** A reminder: fire `minutes` before the event start, via `method`. */
export const CalendarReminder = lazySchema(() => z.object({
  minutes: z.number().int().nonnegative().default(10),
  method: z.enum(["popup", "email"]).default("popup"),
}));
export type CalendarReminder = z.infer<typeof CalendarReminder>;

/** A calendar event as surfaced to admins (DB row → API shape). */
export const CalendarEvent = lazySchema(() => z.object({
  id: z.string(),
  /** Owner — the platform user whose event this belongs to. */
  userId: z.string(),
  calendarId: z.string(),
  title: z.string().default("Untitled event"),
  description: z.string().default(""),
  location: z.string().default(""),
  /** epoch ms (start instant; for all-day, local midnight) */
  start: z.number(),
  /** epoch ms or null (point-in-time) */
  end: z.number().nullable().default(null),
  allDay: z.boolean().default(false),
  /** raw RRULE string ("" = non-recurring) */
  rrule: z.string().default(""),
  status: CalendarEventStatus.default("confirmed"),
  url: z.string().default(""),
  /** Reminders (fire N minutes before start). */
  reminders: z.array(CalendarReminder).default([]),
  /** IANA timezone id ("" = floating/UTC). */
  timezone: z.string().default(""),
  /** Per-event color hex ("" inherits the calendar color). */
  color: z.string().default(""),
  /** Video-conference URL (Meet/Zoom/etc.). */
  conferenceUrl: z.string().default(""),
  /** ICS UID — stable identity for invites ("" for plain local events). */
  uid: z.string().default(""),
  /** The organizer (invite sender), if any. */
  organizer: CalendarAttendee.nullable().default(null),
  /** The guest list (invitees), excluding the organizer. */
  attendees: z.array(CalendarAttendee).default([]),
  /** ICS SEQUENCE revision counter. */
  sequence: z.number().default(0),
  createdAt: z.number(),
  updatedAt: z.number(),
}));
export type CalendarEvent = z.infer<typeof CalendarEvent>;

/** A parsed ICS VEVENT, ready to persist (epoch-ms times, not Date objects). */
export type ParsedIcsEvent = {
  /** ICS UID — stable identity across REQUEST/REPLY/CANCEL updates ("" when absent). */
  uid: string;
  title: string;
  start: number | null;
  end: number | null;
  allDay: boolean;
  location: string;
  description: string;
  rrule: string;
  status: CalendarEventStatus;
  url: string;
  /** The ORGANIZER, if present. */
  organizer: CalendarAttendee | null;
  /** All ATTENDEE lines (excluding the organizer). */
  attendees: CalendarAttendee[];
  /** ICS SEQUENCE (revision counter; 0 when absent). */
  sequence: number;
  /** Reminders parsed from VALARM sub-components. */
  reminders: CalendarReminder[];
};

/** A parsed ICS document: the VCALENDAR-level METHOD plus its events. */
export type ParsedIcs = {
  /** VCALENDAR METHOD (REQUEST/REPLY/CANCEL/PUBLISH), uppercased; "" when absent. */
  method: string;
  events: ParsedIcsEvent[];
};

/** A few neutral-friendly hex options for the calendar color picker. */
export const CALENDAR_PALETTE: readonly string[] = [
  "#6b7280", // neutral gray
  "#3b82f6", // blue
  "#10b981", // green
  "#f59e0b", // amber
  "#ef4444", // red
  "#8b5cf6", // violet
  "#ec4899", // pink
  "#14b8a6", // teal
];

/** Pick a stable default color for the Nth calendar (cycles through the palette). */
export function defaultCalendarColor(index: number): string {
  const palette = CALENDAR_PALETTE;
  if (palette.length === 0) return "";
  const i = ((index % palette.length) + palette.length) % palette.length;
  return palette[i]!;
}

/** Unescape an ICS TEXT value (`\n`, `\,`, `\;`, `\\`). */
function unescapeIcsText(v: string): string {
  return v.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

/**
 * Parse an ICS date value into an epoch-ms instant + whether it's an all-day (date-only) value.
 * `YYYYMMDD` → all-day (local midnight); `YYYYMMDDTHHMMSS(Z)` → timed (UTC when suffixed with `Z`).
 */
export function parseIcsDate(raw: string): { ms: number | null; allDay: boolean } {
  try {
    const v = raw.trim();
    // YYYYMMDD (all-day)
    const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (dateOnly) {
      const [, y, m, d] = dateOnly;
      return {
        ms: new Date(Number(y), Number(m) - 1, Number(d)).getTime(),
        allDay: true,
      };
    }
    // YYYYMMDDTHHMMSS(Z)
    const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(v);
    if (dt) {
      const [, y, m, d, hh, mm, ss, z] = dt;
      if (z) {
        return {
          ms: Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)),
          allDay: false,
        };
      }
      return {
        ms: new Date(
          Number(y),
          Number(m) - 1,
          Number(d),
          Number(hh),
          Number(mm),
          Number(ss),
        ).getTime(),
        allDay: false,
      };
    }
    return { ms: null, allDay: false };
  } catch {
    return { ms: null, allDay: false };
  }
}

/**
 * Split a folded property line into its key (before first `;` or `:`), the raw head (everything
 * before the first `:`, including params) and value (after first `:`).
 */
function splitIcsProperty(line: string): { key: string; head: string; value: string } {
  const colon = line.indexOf(":");
  if (colon === -1) return { key: line.toUpperCase(), head: line, value: "" };
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const semi = head.indexOf(";");
  const key = (semi === -1 ? head : head.slice(0, semi)).toUpperCase().trim();
  return { key, head, value };
}

/** Map a raw ICS STATUS value to our enum (defaults to "confirmed"). */
function icsStatus(raw: string): CalendarEventStatus {
  const v = raw.trim().toUpperCase();
  if (v === "TENTATIVE") return "tentative";
  if (v === "CANCELLED" || v === "CANCELED") return "cancelled";
  return "confirmed";
}

/** Map a raw ICS PARTSTAT value to our attendee-status enum (defaults to "needs-action"). */
function icsPartStat(raw: string): CalendarAttendeeStatus {
  const v = raw.trim().toUpperCase();
  if (v === "ACCEPTED") return "accepted";
  if (v === "DECLINED") return "declined";
  if (v === "TENTATIVE") return "tentative";
  return "needs-action";
}

/**
 * Parse the parameter segment of a property head (the part after the property name, e.g.
 * `;CN=John Doe;PARTSTAT=ACCEPTED`) into an uppercased-key map. Quoted values are unwrapped.
 */
function parseIcsParams(head: string): Record<string, string> {
  const out: Record<string, string> = {};
  // head looks like `ATTENDEE;CN=John Doe;ROLE=REQ-PARTICIPANT` — drop the leading property name.
  const firstSemi = head.indexOf(";");
  if (firstSemi === -1) return out;
  const paramStr = head.slice(firstSemi + 1);
  // Split on `;` that are not inside quotes.
  const parts: string[] = [];
  let buf = "";
  let inQuote = false;
  for (const ch of paramStr) {
    if (ch === '"') inQuote = !inQuote;
    if (ch === ";" && !inQuote) {
      parts.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf) parts.push(buf);
  for (const p of parts) {
    const eq = p.indexOf("=");
    if (eq === -1) continue;
    const k = p.slice(0, eq).toUpperCase().trim();
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    out[k] = v;
  }
  return out;
}

/** Parse an ORGANIZER/ATTENDEE property line into a CalendarAttendee (value is a `mailto:` addr). */
function parseIcsParticipant(head: string, value: string, isOrganizer: boolean): CalendarAttendee {
  const params = parseIcsParams(head);
  const email = value
    .trim()
    .replace(/^mailto:/i, "")
    .trim();
  return {
    email,
    name: params.CN ? unescapeIcsText(params.CN) : "",
    role: params.ROLE ?? "",
    status: isOrganizer ? "accepted" : icsPartStat(params.PARTSTAT ?? ""),
    organizer: isOrganizer,
  };
}

function emptyParsedEvent(): ParsedIcsEvent {
  return {
    uid: "",
    title: "",
    start: null,
    end: null,
    allDay: false,
    location: "",
    description: "",
    rrule: "",
    status: "confirmed",
    url: "",
    organizer: null,
    attendees: [],
    sequence: 0,
    reminders: [],
  };
}

/** Parse an ICS VALARM TRIGGER duration (e.g. `-PT10M`, `-PT1H`, `-P1D`, `PT0S`) into minutes-before
 *  (absolute; a positive/zero trigger → 0). Returns null when unparseable. */
function parseAlarmMinutes(trigger: string): number | null {
  const m = /^(-)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    trigger.trim().toUpperCase(),
  );
  if (!m) return null;
  const [, , w, d, h, min] = m;
  const total =
    (w ? +w * 7 * 24 * 60 : 0) + (d ? +d * 24 * 60 : 0) + (h ? +h * 60 : 0) + (min ? +min : 0);
  return total;
}

/**
 * Parse an ICS document into its VCALENDAR-level METHOD plus events (epoch-ms times). Unfolds folded
 * lines, walks BEGIN/END:VEVENT, and reads SUMMARY/DTSTART/DTEND/LOCATION/DESCRIPTION/RRULE/STATUS/
 * UID/URL/SEQUENCE/ORGANIZER/ATTENDEE. Events are sorted by start (undated last); never throws.
 */
export function parseIcs(text: string): ParsedIcs {
  const events: ParsedIcsEvent[] = [];
  let method = "";
  try {
    // Unfold: a CRLF (or LF) followed by a space/tab continues the previous line.
    const unfolded = (text || "").replace(/\r?\n[ \t]/g, "");
    const lines = unfolded.split(/\r?\n/);

    let cur: ParsedIcsEvent | null = null;
    let alarm: { minutes: number | null; method: "popup" | "email" } | null = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === "BEGIN:VEVENT") {
        cur = emptyParsedEvent();
        continue;
      }
      if (trimmed === "END:VEVENT") {
        if (cur) {
          events.push({
            ...cur,
            title: cur.title || "Untitled event",
          });
        }
        cur = null;
        continue;
      }
      // VALARM sub-component (a reminder) nested inside the VEVENT.
      if (trimmed === "BEGIN:VALARM" && cur) {
        alarm = { minutes: null, method: "popup" };
        continue;
      }
      if (trimmed === "END:VALARM" && cur) {
        if (alarm && alarm.minutes != null)
          cur.reminders.push({ minutes: alarm.minutes, method: alarm.method });
        alarm = null;
        continue;
      }

      const { key, head, value } = splitIcsProperty(line);

      if (alarm) {
        if (key === "TRIGGER") {
          const mins = parseAlarmMinutes(value);
          if (mins != null) alarm.minutes = mins;
        } else if (key === "ACTION") {
          alarm.method = value.trim().toUpperCase() === "EMAIL" ? "email" : "popup";
        }
        continue;
      }
      // METHOD lives at the VCALENDAR level (outside any VEVENT).
      if (!cur) {
        if (key === "METHOD") method = value.trim().toUpperCase();
        continue;
      }

      switch (key) {
        case "UID":
          cur.uid = value.trim();
          break;
        case "SUMMARY":
          cur.title = unescapeIcsText(value);
          break;
        case "DTSTART": {
          const { ms, allDay } = parseIcsDate(value);
          cur.start = ms;
          cur.allDay = allDay;
          break;
        }
        case "DTEND": {
          const { ms } = parseIcsDate(value);
          cur.end = ms;
          break;
        }
        case "LOCATION":
          cur.location = unescapeIcsText(value);
          break;
        case "DESCRIPTION":
          cur.description = unescapeIcsText(value);
          break;
        case "URL":
          cur.url = value.trim();
          break;
        case "RRULE":
          cur.rrule = value.trim();
          break;
        case "STATUS":
          cur.status = icsStatus(value);
          break;
        case "SEQUENCE": {
          const n = parseInt(value.trim(), 10);
          if (Number.isFinite(n)) cur.sequence = n;
          break;
        }
        case "ORGANIZER":
          cur.organizer = parseIcsParticipant(head, value, true);
          break;
        case "ATTENDEE":
          cur.attendees.push(parseIcsParticipant(head, value, false));
          break;
        default:
          break;
      }
    }
  } catch {
    return { method, events };
  }

  events.sort((a, b) => {
    const at = a.start ?? Number.POSITIVE_INFINITY;
    const bt = b.start ?? Number.POSITIVE_INFINITY;
    return at - bt;
  });
  return { method, events };
}

// ─────────────────────────────────────────────────────────────────────────────
// ICS generation (the inverse of parseIcs) — emit a VCALENDAR that Gmail/Apple/etc. detect as an
// invite. Handles TEXT escaping, 75-octet line folding, and DATE vs DATE-TIME formatting.
// ─────────────────────────────────────────────────────────────────────────────

/** Escape an ICS TEXT value (`\`, `;`, `,`, newline) per RFC 5545 §3.3.11. */
function escapeIcsText(v: string): string {
  return (v || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Two-digit zero-pad. */
function p2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Format an epoch-ms instant as an ICS UTC DATE-TIME (`YYYYMMDDTHHMMSSZ`). */
function formatIcsUtc(ms: number): string {
  const d = new Date(ms);
  return (
    `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}` +
    `T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}Z`
  );
}

/** Format an epoch-ms instant as an ICS all-day DATE (`YYYYMMDD`, UTC components). */
function formatIcsDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}`;
}

/** Fold a content line to ≤75 octets (approximated by chars) with CRLF + space continuations. */
function foldIcsLine(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  let rest = line;
  chunks.push(rest.slice(0, 75));
  rest = rest.slice(75);
  while (rest.length > 0) {
    chunks.push(rest.slice(0, 74));
    rest = rest.slice(74);
  }
  return chunks.join("\r\n ");
}

/** Serialize a participant to an ORGANIZER/ATTENDEE line. */
function participantLine(prop: "ORGANIZER" | "ATTENDEE", a: CalendarAttendee): string {
  const params: string[] = [];
  if (a.name) params.push(`CN=${a.name.replace(/[;:,"]/g, " ")}`);
  if (prop === "ATTENDEE") {
    params.push(`ROLE=${a.role || "REQ-PARTICIPANT"}`);
    params.push(`PARTSTAT=${a.status.toUpperCase()}`);
    if (a.status === "needs-action") params.push("RSVP=TRUE");
  }
  const head = params.length ? `${prop};${params.join(";")}` : prop;
  return `${head}:mailto:${a.email}`;
}

/** A single event to serialize into a VEVENT. */
export type IcsEventInput = {
  uid: string;
  title: string;
  description?: string;
  location?: string;
  start: number;
  end?: number | null;
  allDay?: boolean;
  rrule?: string;
  status?: CalendarEventStatus;
  url?: string;
  organizer?: CalendarAttendee | null;
  attendees?: CalendarAttendee[];
  sequence?: number;
  reminders?: CalendarReminder[];
  /** DTSTAMP instant (defaults to now). */
  stamp?: number;
};

export type GenerateIcsOptions = {
  method?: IcsMethod;
  /** PRODID value. */
  prodId?: string;
};

/**
 * Generate an RFC-5545 VCALENDAR string from one or more events. When `method` is set (e.g.
 * "REQUEST"), the payload is an iTIP invite that mail clients auto-detect and offer to add/RSVP.
 */
export function generateIcs(events: IcsEventInput[], opts: GenerateIcsOptions = {}): string {
  const lines: string[] = [];
  lines.push("BEGIN:VCALENDAR");
  lines.push("VERSION:2.0");
  lines.push(`PRODID:${opts.prodId ?? "-//CommandAGI//Calendar//EN"}`);
  lines.push("CALSCALE:GREGORIAN");
  if (opts.method) lines.push(`METHOD:${opts.method}`);

  for (const e of events) {
    const stamp = e.stamp ?? Date.now();
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${e.uid}`);
    lines.push(`DTSTAMP:${formatIcsUtc(stamp)}`);
    lines.push(`SEQUENCE:${e.sequence ?? 0}`);
    if (e.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(e.start)}`);
      // All-day DTEND is exclusive; default to the day after start when no end is given.
      const endMs = e.end ?? e.start + 24 * 60 * 60 * 1000;
      lines.push(`DTEND;VALUE=DATE:${formatIcsDate(endMs)}`);
    } else {
      lines.push(`DTSTART:${formatIcsUtc(e.start)}`);
      if (e.end != null) lines.push(`DTEND:${formatIcsUtc(e.end)}`);
    }
    lines.push(`SUMMARY:${escapeIcsText(e.title || "Untitled event")}`);
    if (e.description) lines.push(`DESCRIPTION:${escapeIcsText(e.description)}`);
    if (e.location) lines.push(`LOCATION:${escapeIcsText(e.location)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    if (e.rrule) lines.push(`RRULE:${e.rrule}`);
    lines.push(`STATUS:${(e.status ?? "confirmed").toUpperCase()}`);
    if (e.organizer && e.organizer.email) lines.push(participantLine("ORGANIZER", e.organizer));
    for (const a of e.attendees ?? []) {
      if (a.email) lines.push(participantLine("ATTENDEE", a));
    }
    for (const r of e.reminders ?? []) {
      lines.push("BEGIN:VALARM");
      lines.push(`ACTION:${r.method === "email" ? "EMAIL" : "DISPLAY"}`);
      lines.push(`TRIGGER:-PT${Math.max(0, Math.round(r.minutes))}M`);
      if (r.method === "email") lines.push(`DESCRIPTION:${escapeIcsText(e.title || "Reminder")}`);
      lines.push("END:VALARM");
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// Recurrence expansion (RRULE → concrete occurrences within a window)
// A pragmatic subset of RFC 5545: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY, INTERVAL, COUNT, UNTIL, and
// BYDAY (weekly). All math is UTC-based (the worker runs UTC); occurrences preserve the seed's
// duration. Bounded by a hard cap so a malformed rule can never loop unbounded.
// ─────────────────────────────────────────────────────────────────────────────

/** One materialized occurrence of a (possibly recurring) event. */
export type Occurrence = { start: number; end: number | null };

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY_NUM: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
/** Hard cap on generated occurrences — a runaway/malformed rule can never exceed this. */
const MAX_OCCURRENCES = 1000;

type ParsedRule = {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY" | null;
  interval: number;
  count: number | null;
  until: number | null;
  byday: number[]; // weekday numbers (0=SU..6=SA), weekly only
};

/** Parse an RRULE value string into its parts (best-effort; unknown parts ignored). */
export function parseRRule(rrule: string): ParsedRule {
  const out: ParsedRule = { freq: null, interval: 1, count: null, until: null, byday: [] };
  if (!rrule) return out;
  for (const part of rrule.replace(/^RRULE:/i, "").split(";")) {
    const [kRaw, vRaw] = part.split("=");
    const k = (kRaw ?? "").toUpperCase().trim();
    const v = (vRaw ?? "").trim();
    if (!v) continue;
    switch (k) {
      case "FREQ": {
        const f = v.toUpperCase();
        if (f === "DAILY" || f === "WEEKLY" || f === "MONTHLY" || f === "YEARLY") out.freq = f;
        break;
      }
      case "INTERVAL": {
        const n = parseInt(v, 10);
        if (Number.isFinite(n) && n > 0) out.interval = n;
        break;
      }
      case "COUNT": {
        const n = parseInt(v, 10);
        if (Number.isFinite(n) && n > 0) out.count = n;
        break;
      }
      case "UNTIL": {
        const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(v);
        if (m) {
          const [, y, mo, d, hh, mm, ss] = m;
          out.until = Date.UTC(+y!, +mo! - 1, +d!, hh ? +hh : 23, mm ? +mm : 59, ss ? +ss : 59);
        }
        break;
      }
      case "BYDAY":
        out.byday = v
          .split(",")
          .map((t) => WEEKDAY_NUM[t.trim().slice(-2).toUpperCase()])
          .filter((n): n is number => n !== undefined);
        break;
      default:
        break;
    }
  }
  return out;
}

/** Add `n` calendar months to a UTC instant, clamping the day (Jan 31 + 1mo → Feb 28/29). */
function addUtcMonths(ms: number, n: number): number {
  const d = new Date(ms);
  const targetMonth = d.getUTCMonth() + n;
  const y = d.getUTCFullYear() + Math.floor(targetMonth / 12);
  const m = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const day = Math.min(d.getUTCDate(), lastDay);
  return Date.UTC(y, m, day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
}

/**
 * Expand a (possibly recurring) event into concrete occurrences overlapping the window
 * [windowStart, windowEnd]. A non-recurring event (no/blank rrule) returns itself when it overlaps.
 * Occurrences whose start is in `exdates` (excluded dates, epoch ms) are skipped. Preserves duration.
 */
export function expandOccurrences(
  seed: { start: number; end: number | null; rrule: string; exdates?: number[] },
  windowStart: number,
  windowEnd: number,
): Occurrence[] {
  const duration = seed.end != null ? Math.max(0, seed.end - seed.start) : null;
  const withDuration = (start: number): Occurrence => ({
    start,
    end: duration != null ? start + duration : null,
  });
  const overlaps = (o: Occurrence): boolean =>
    o.start <= windowEnd && (o.end ?? o.start) >= windowStart;

  const rule = parseRRule(seed.rrule);
  if (!rule.freq) {
    const o = withDuration(seed.start);
    return overlaps(o) ? [o] : [];
  }

  const exdates = new Set(seed.exdates ?? []);
  const out: Occurrence[] = [];
  let emitted = 0; // counts toward COUNT (every generated instance, even before the window)
  const hardEnd = Math.min(windowEnd, rule.until ?? windowEnd);

  const tryEmit = (start: number): boolean => {
    // returns false to signal "stop" (COUNT reached)
    if (rule.until != null && start > rule.until) return false;
    emitted++;
    if (!exdates.has(start)) {
      const o = withDuration(start);
      if (overlaps(o)) out.push(o);
    }
    if (rule.count != null && emitted >= rule.count) return false;
    return true;
  };

  let guard = 0;
  if (rule.freq === "WEEKLY" && rule.byday.length > 0) {
    // Walk week by week; within each week emit the listed weekdays at the seed's time-of-day.
    // `weekAnchor` = UTC midnight of the seed week's Sunday; `todMs` = time-of-day offset in the day.
    const seedMidnight = seed.start - (((seed.start % DAY_MS) + DAY_MS) % DAY_MS);
    const todMs = seed.start - seedMidnight;
    const seedDow = new Date(seed.start).getUTCDay();
    const weekAnchor = seedMidnight - seedDow * DAY_MS;
    const days = [...new Set(rule.byday)].sort((a, b) => a - b);
    let base = weekAnchor;
    outer: while (base <= hardEnd + 7 * DAY_MS && guard++ < MAX_OCCURRENCES * 2) {
      for (const dow of days) {
        const start = base + dow * DAY_MS + todMs;
        if (start < seed.start) continue; // don't emit before the series start
        if (!tryEmit(start)) break outer;
        if (out.length >= MAX_OCCURRENCES) break outer;
      }
      base += 7 * DAY_MS * rule.interval;
    }
  } else {
    // Compute each occurrence from the SEED (index n) rather than compounding — so a monthly series
    // seeded on the 31st stays anchored to the 31st (clamped per month), not to a prior clamped day.
    for (let n = 0; guard++ < MAX_OCCURRENCES * 2; n++) {
      let start: number;
      if (rule.freq === "DAILY") start = seed.start + n * rule.interval * DAY_MS;
      else if (rule.freq === "WEEKLY") start = seed.start + n * rule.interval * 7 * DAY_MS;
      else if (rule.freq === "MONTHLY") start = addUtcMonths(seed.start, n * rule.interval);
      else if (rule.freq === "YEARLY") start = addUtcMonths(seed.start, n * 12 * rule.interval);
      else break;
      if (start > hardEnd) break;
      if (!tryEmit(start)) break;
      if (out.length >= MAX_OCCURRENCES) break;
    }
  }

  out.sort((a, b) => a.start - b.start);
  return out;
}
