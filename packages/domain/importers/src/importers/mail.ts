// Email: mbox files (Google Takeout Mail, Thunderbird, Apple Mail export, most backup tools) and folders of .eml.
import { stableId, normPerson, type NewEv } from '../events.ts';
import { type Importer, find, has, batcher, clip } from './common.ts';

const latin1 = new TextDecoder('latin1');

function decodeCharset(bytes: Uint8Array, charset = 'utf-8'): string {
  try { return new TextDecoder(charset.toLowerCase().replace(/^(us-ascii|ascii)$/, 'utf-8'), { fatal: false }).decode(bytes); }
  catch { return new TextDecoder('utf-8').decode(bytes); }
}
function b64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9+/=]/g, '');
  const bin = atob(clean.slice(0, clean.length - (clean.length % 4)));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function qp(s: string): Uint8Array {
  const t = s.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { out.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(t.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(out);
}
// RFC 2047 encoded words in headers
export function decodeWords(h: string): string {
  return h.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=(\s+(?==\?))?/g, (_m, cs, enc, data) =>
    decodeCharset(enc.toUpperCase() === 'B' ? b64(data) : qp(data.replace(/_/g, ' ')), cs));
}

function splitHeaders(raw: string): [Record<string, string>, string] {
  const i = raw.search(/\r?\n\r?\n/);
  const head = i < 0 ? raw : raw.slice(0, i), body = i < 0 ? '' : raw.slice(raw.indexOf('\n', i + 1) + 1).replace(/^\r?\n/, '');
  const h: Record<string, string> = {};
  let last = '';
  for (const line of head.split(/\r?\n/)) {
    if (/^\s/.test(line) && last) h[last] += ' ' + line.trim();
    else { const m = /^([!-9;-~]+):\s*(.*)$/.exec(line); if (m) { last = m[1]!.toLowerCase(); h[last] = h[last] ? h[last] + ', ' + m[2]! : m[2]!; } }
  }
  return [h, body];
}
const param = (v: string | undefined, name: string) => { const m = new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, 'i').exec(v ?? ''); return m?.[1]; };

function stripHtml(s: string): string {
  return s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

// Body text of a (latin1-decoded) MIME entity: prefer text/plain, fall back to stripped text/html.
function bodyText(h: Record<string, string>, body: string, depth = 0): { text: string; html: boolean; attachments: number } {
  const ct = (h['content-type'] ?? 'text/plain').toLowerCase();
  const cte = (h['content-transfer-encoding'] ?? '').toLowerCase().trim();
  if (ct.startsWith('multipart/') && depth < 6) {
    const boundary = param(h['content-type'], 'boundary');
    if (!boundary) return { text: '', html: false, attachments: 0 };
    const parts = body.split('--' + boundary).slice(1).filter((p) => !p.startsWith('--'));
    let plain = '', html = '', att = 0;
    for (const p of parts) {
      const [ph, pb] = splitHeaders(p.replace(/^\r?\n/, ''));
      if (/attachment/i.test(ph['content-disposition'] ?? '')) { att++; continue; }
      const r = bodyText(ph, pb, depth + 1);
      att += r.attachments;
      if (r.html) html ||= r.text; else plain ||= r.text;
    }
    return { text: plain || html, html: !plain && !!html, attachments: att };
  }
  if (!ct.startsWith('text/')) return { text: '', html: false, attachments: 1 };
  const bytes = cte === 'base64' ? b64(body) : cte === 'quoted-printable' ? qp(body) : Uint8Array.from(body, (c) => c.charCodeAt(0) & 0xff);
  const t = decodeCharset(bytes, param(h['content-type'], 'charset') ?? 'utf-8');
  return ct.startsWith('text/html') ? { text: stripHtml(t), html: true, attachments: 0 } : { text: t, html: false, attachments: 0 };
}

export function addresses(v: string | undefined): { name: string; addr: string }[] {
  if (!v) return [];
  const out: { name: string; addr: string }[] = [];
  for (const part of decodeWords(v).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>/.exec(part) ?? /^\s*()([^\s<>]+@[^\s<>]+)/.exec(part);
    if (m) out.push({ name: m[1]!.trim(), addr: m[2]!.trim().toLowerCase() });
  }
  return out;
}

export interface Mail { id: string; time: number; from: { name: string; addr: string }[]; to: { name: string; addr: string }[]; subject: string; text: string; inReplyTo?: string; references: string[]; attachments: number; labels?: string }

export function parseMessage(raw: string): Mail | null {
  const [h, body] = splitHeaders(raw);
  if (!h['from'] && !h['subject']) return null;
  const b = bodyText(h, body);
  const id = (h['message-id'] ?? '').replace(/[<>\s]/g, '') || '';
  return {
    id, time: Date.parse(h['date'] ?? ''), from: addresses(h['from']), to: [...addresses(h['to']), ...addresses(h['cc'])],
    subject: decodeWords(h['subject'] ?? '').trim(), text: b.text.replace(/\r/g, ''),
    inReplyTo: h['in-reply-to']?.replace(/[<>\s]/g, ''), references: (h['references'] ?? '').match(/<[^>]+>/g)?.map((r) => r.slice(1, -1)) ?? [],
    attachments: b.attachments, labels: h['x-gmail-labels'],
  };
}

// Split an mbox (bytes) on "From " separator lines without decoding the whole file as one string.
export function* mboxMessages(buf: Uint8Array): Generator<string> {
  let start = -1;
  const isSep = (i: number) => buf[i] === 70 && buf[i + 1] === 114 && buf[i + 2] === 111 && buf[i + 3] === 109 && buf[i + 4] === 32 && (i === 0 || buf[i - 1] === 10);
  for (let i = 0; i < buf.length; i++) {
    if ((i === 0 || buf[i - 1] === 10) && isSep(i)) {
      if (start >= 0) yield latin1.decode(buf.subarray(start, i)).replace(/^>(>*From )/gm, '$1');
      const nl = buf.indexOf(10, i); start = nl < 0 ? buf.length : nl + 1; i = start - 1;
    }
  }
  if (start >= 0 && start < buf.length) yield latin1.decode(buf.subarray(start)).replace(/^>(>*From )/gm, '$1');
}

const msgKey = (id: string) => stableId('email', id);

/** latin1, as an mbox is read: parseMessage decodes each part by its own charset */
export const decodeRaw = (bytes: Uint8Array) => latin1.decode(bytes);

/**
 * One message as an event. An .mbox import, a folder of .eml and a live mailbox (Exocortex's IMAP connector) all make
 * it here, so one message is one event (its id is the Message-ID's) however it arrived. `isMe` says which addresses are
 * the mailbox owner's; `sent`: it came from the Sent mailbox, so it is the owner's whatever its From says.
 */
export function mailEvent(m: Mail, isMe: (addr: string) => boolean, sent = false): NewEv & { id: string } {
  const fromMe = sent || m.from.some((a) => isMe(a.addr));
  const others = [...m.from, ...m.to].filter((a) => !isMe(a.addr));
  const root = m.references[0] ?? m.inReplyTo ?? m.id;
  return {
    id: m.id ? msgKey(m.id) : stableId('email', m.time, m.subject, m.from[0]?.addr), type: 'import.item', source: 'email',
    kind: fromMe ? 'email.sent' : 'email.received', time: Number.isFinite(m.time) ? m.time : 0,
    actor: fromMe ? 'me' : (m.from[0]?.name || m.from[0]?.addr || 'unknown'),
    people: [...new Set(others.map((a) => normPerson(a.name || a.addr)))].slice(0, 30),
    thread: 'email:' + (root || m.subject.replace(/^(re|fwd?):\s*/gi, '')), title: m.subject || '(no subject)',
    text: clip(m.text.trim(), 12000),
    parents: m.inReplyTo ? [msgKey(m.inReplyTo)] : undefined,
    payload: { from: m.from[0]?.addr, to: m.to.map((a) => a.addr).slice(0, 20), attachments: m.attachments || undefined, labels: m.labels },
  };
}

export const mail: Importer = {
  id: 'email',
  name: 'Email (mbox / eml)',
  hint: 'Google Takeout > Mail gives an .mbox; Thunderbird and Apple Mail export .mbox; any folder of .eml files works.',
  detect(entries) {
    if (has(entries, /\.mbox$/i)) return 0.9;
    if (find(entries, /\.eml$/i).length >= 1) return 0.8;
    return 0;
  },
  async run(ctx) {
    const b = batcher(ctx);
    const files = find(ctx.archive.entries(), /\.(mbox|eml)$/i);
    const all: Mail[] = [];
    let fi = 0;
    for (const f of files) {
      const bytes = await ctx.archive.read(f.path);
      if (/\.eml$/i.test(f.path)) { const m = parseMessage(latin1.decode(bytes)); if (m) all.push(m); }
      else for (const raw of mboxMessages(bytes)) { const m = parseMessage(raw); if (m) all.push(m); }
      if (++fi % 50 === 0 || /\.mbox$/i.test(f.path)) ctx.progress({ stage: 'reading mail', done: fi, total: files.length });
    }
    // the mailbox owner is the address seen most often across From and To
    const freq = new Map<string, number>();
    for (const m of all) for (const a of [...m.from, ...m.to]) freq.set(a.addr, (freq.get(a.addr) ?? 0) + 1);
    const owner = [...freq].sort((a, b) => b[1] - a[1])[0]?.[0];
    all.forEach((m, i) => {
      b.add(mailEvent(m, (addr) => addr === owner));
      if (i % 1000 === 0) ctx.progress({ stage: 'messages', done: i, total: all.length });
    });
    return b.done();
  },
};
