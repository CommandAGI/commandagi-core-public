/**
 * vCard 3.0 — a PURE, dependency-free codec for a file-based contacts system, where each contact is
 * stored as one `.vcf` file (the lossless source of truth). It reuses the canonical {@link Contact}
 * shape from `./contacts` (the DB row → API shape) so a contact round-trips DB ⇄ file with no loss.
 *
 * Standard vCard fields (FN/N/EMAIL/ORG/TEL/NOTE/CATEGORIES) carry the human-portable data — a `.vcf`
 * written here imports cleanly into any address book. CommandAGI-specific bookkeeping that has no
 * standard field (id, userId, source, inbound/outbound counts, first/last-seen + created/updated
 * timestamps) is preserved verbatim via `X-CAGI-*` extended properties so nothing is dropped on the
 * file<->DB trip.
 *
 * Wire format follows RFC 6350 / RFC 2426: CRLF line endings, long lines folded at 75 octets
 * (continuation lines begin with a single space), and TEXT values escaped (\\, comma, semicolon,
 * newline). The parser is tolerant — it unfolds first, reads whatever it finds, and falls back to
 * empty-string / 0 defaults for anything missing (absent EMAIL → "").
 */
import { Contact, ContactSource } from "./contacts";

// ─── TEXT escaping (RFC 6350 §3.4) ──────────────────────────────────────────

/** Escape a TEXT value: backslash, comma, semicolon, and newline. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r/g, "")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

/** Reverse {@link escapeText}. Handles \\, \n, \N, \, and \; (unknown escapes drop the backslash). */
function unescapeText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "\\" && i + 1 < value.length) {
      const next = value[++i];
      switch (next) {
        case "n":
        case "N":
          out += "\n";
          break;
        case "\\":
          out += "\\";
          break;
        case ",":
          out += ",";
          break;
        case ";":
          out += ";";
          break;
        default:
          out += next;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

// ─── Line folding (RFC 6350 §3.2) ───────────────────────────────────────────

const CRLF = "\r\n";

/**
 * Fold a single content line at 75 octets (UTF-8); continuation lines start with a single space.
 * We fold on octet boundaries but never split a multi-byte UTF-8 sequence.
 */
export function foldLine(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const chunks: Uint8Array[] = [];
  let start = 0;
  // First chunk: up to 75 octets. Subsequent chunks: 74 octets (the leading space counts as 1).
  let limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    // Don't split a multi-byte UTF-8 sequence: back up while the next byte is a continuation byte.
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    chunks.push(bytes.subarray(start, end));
    start = end;
    limit = 74;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return chunks.map((chunk) => decoder.decode(chunk)).join(CRLF + " ");
}

/** Unfold: join continuation lines (a CRLF/LF followed by a single space or tab). */
function unfold(text: string): string[] {
  const raw = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const lines: string[] = [];
  for (const line of raw) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

// ─── Generate ───────────────────────────────────────────────────────────────

/** Serialize a Contact to a vCard 3.0 string (CRLF, folded, escaped). */
export function generateVcard(contact: Contact): string {
  const c = Contact.parse(contact);
  const lines: string[] = [];
  const push = (l: string) => lines.push(foldLine(l));

  push("BEGIN:VCARD");
  push("VERSION:3.0");
  // FN (formatted name) is REQUIRED in 3.0. Fall back to the email so it's never empty.
  push(`FN:${escapeText(c.name || c.email)}`);
  // N: Family;Given;Additional;Prefix;Suffix — we only have a single display name → Given slot.
  push(`N:;${escapeText(c.name)};;;`);
  if (c.email) push(`EMAIL;TYPE=INTERNET:${escapeText(c.email)}`);
  if (c.organization) push(`ORG:${escapeText(c.organization)}`);
  if (c.phone) push(`TEL:${escapeText(c.phone)}`);
  if (c.notes) push(`NOTE:${escapeText(c.notes)}`);
  const cats = c.tags
    .map((t) => t.trim())
    .filter(Boolean)
    .map(escapeText)
    .join(",");
  if (cats) push(`CATEGORIES:${cats}`);
  // X-CAGI-* round-trip fields — CommandAGI bookkeeping with no standard vCard home.
  push(`X-CAGI-ID:${escapeText(c.id)}`);
  push(`X-CAGI-USER-ID:${escapeText(c.userId)}`);
  push(`X-CAGI-SOURCE:${escapeText(c.source)}`);
  push(`X-CAGI-INBOUND-COUNT:${c.inboundCount}`);
  push(`X-CAGI-OUTBOUND-COUNT:${c.outboundCount}`);
  push(`X-CAGI-FIRST-SEEN-AT:${c.firstSeenAt}`);
  push(`X-CAGI-LAST-SEEN-AT:${c.lastSeenAt}`);
  push(`X-CAGI-CREATED-AT:${c.createdAt}`);
  push(`X-CAGI-UPDATED-AT:${c.updatedAt}`);
  push("END:VCARD");

  return lines.join(CRLF) + CRLF;
}

// ─── Parse ────────────────────────────────────────────────────────────────

/** A single parsed content line: property name, params, and raw (still-escaped) value. */
interface ContentLine {
  name: string;
  value: string;
}

function parseContentLine(line: string): ContentLine | null {
  const colon = line.indexOf(":");
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  // head = NAME(;PARAM=val)* — the property name is everything before the first ";".
  const name = (head.split(";")[0] || "").trim().toUpperCase();
  return { name, value };
}

function toInt(v: string): number {
  const n = parseInt(v.trim(), 10);
  return Number.isFinite(n) ? n : 0;
}

/** Parse a vCard string back into a Contact. Tolerant of missing / garbage input. */
export function parseVcard(text: string): Contact {
  const lines = unfold(text || "");

  const fields = {
    id: "",
    userId: "",
    email: "",
    name: "",
    organization: "",
    phone: "",
    notes: "",
    tags: [] as string[],
    source: "manual" as ContactSource,
    inboundCount: 0,
    outboundCount: 0,
    firstSeenAt: 0,
    lastSeenAt: 0,
    createdAt: 0,
    updatedAt: 0,
  };
  let fnName = "";
  let nName = "";

  for (const raw of lines) {
    if (!raw.trim()) continue;
    const cl = parseContentLine(raw);
    if (!cl) continue;
    const val = unescapeText(cl.value);
    switch (cl.name) {
      case "FN":
        fnName = val;
        break;
      case "N": {
        // Family;Given;Additional;Prefix;Suffix — reconstruct a display name (Given Family).
        const segs = cl.value.split(/(?<!\\);/).map(unescapeText);
        const family = segs[0] || "";
        const given = segs[1] || "";
        nName = [given, family].filter(Boolean).join(" ").trim();
        break;
      }
      case "EMAIL":
        if (!fields.email) fields.email = val;
        break;
      case "ORG":
        // ORG can be Org;Unit;… — take the primary component.
        fields.organization = cl.value.split(/(?<!\\);/).map(unescapeText)[0] || "";
        break;
      case "TEL":
        if (!fields.phone) fields.phone = val;
        break;
      case "NOTE":
        fields.notes = val;
        break;
      case "CATEGORIES":
        fields.tags = cl.value
          .split(/(?<!\\),/)
          .map(unescapeText)
          .map((t) => t.trim())
          .filter(Boolean);
        break;
      case "X-CAGI-ID":
        fields.id = val;
        break;
      case "X-CAGI-USER-ID":
        fields.userId = val;
        break;
      case "X-CAGI-SOURCE": {
        const parsed = ContactSource.safeParse(val.trim());
        if (parsed.success) fields.source = parsed.data;
        break;
      }
      case "X-CAGI-INBOUND-COUNT":
        fields.inboundCount = toInt(val);
        break;
      case "X-CAGI-OUTBOUND-COUNT":
        fields.outboundCount = toInt(val);
        break;
      case "X-CAGI-FIRST-SEEN-AT":
        fields.firstSeenAt = toInt(val);
        break;
      case "X-CAGI-LAST-SEEN-AT":
        fields.lastSeenAt = toInt(val);
        break;
      case "X-CAGI-CREATED-AT":
        fields.createdAt = toInt(val);
        break;
      case "X-CAGI-UPDATED-AT":
        fields.updatedAt = toInt(val);
        break;
      default:
        break;
    }
  }

  // Prefer the structured N name, fall back to FN. If FN was just the email echo, drop it.
  let name = nName || fnName;
  if (name && fields.email && name === fields.email) name = "";
  fields.name = name;

  return Contact.parse(fields);
}
