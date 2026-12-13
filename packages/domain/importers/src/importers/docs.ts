// Calendars (.ics), Notion workspace exports, LinkedIn data exports.
import { stableId, normPerson } from '../events.ts';
import { type Importer, find, has, batcher, clip, csvObjects, toMs } from './common.ts';
import { readText } from '../archive.ts';

// ---- iCalendar ----
function icsDate(v: string, params: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/.exec(v);
  if (!m) return NaN;
  const [, y = '', mo = '', d = '', h = '0', mi = '0', s = '0', z] = m;
  if (z) return Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  void params; // TZID: treated as local time (the exocortex runs in the user's zone)
  return new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime();
}
const icsText = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

export function parseIcs(text: string) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out: Record<string, { v: string; p: string }[]>[] = [];
  let cur: Record<string, { v: string; p: string }[]> | null = null;
  for (const l of lines) {
    if (l === 'BEGIN:VEVENT' || l === 'BEGIN:VTODO') { cur = { _kind: [{ v: l.slice(6), p: '' }] }; continue; }
    if ((l === 'END:VEVENT' || l === 'END:VTODO') && cur) { out.push(cur); cur = null; continue; }
    if (!cur) continue;
    const m = /^([A-Z-]+)((?:;[^:]*)?):(.*)$/.exec(l);
    if (m) (cur[m[1]!] ??= []).push({ p: m[2]!, v: m[3]! });
  }
  return out.map((e) => {
    const g = (k: string) => e[k]?.[0];
    const st = g('DTSTART') ?? g('DUE') ?? g('DTSTAMP') ?? g('CREATED');
    return {
      kind: g('_kind')!.v, uid: g('UID')?.v ?? '', summary: icsText(g('SUMMARY')?.v ?? ''), description: icsText(g('DESCRIPTION')?.v ?? ''),
      location: icsText(g('LOCATION')?.v ?? ''), start: st ? icsDate(st.v, st.p) : NaN, end: g('DTEND') ? icsDate(g('DTEND')!.v, g('DTEND')!.p) : NaN,
      attendees: (e['ATTENDEE'] ?? []).map((a) => (/CN=([^;:]+)/.exec(a.p)?.[1] ?? a.v.replace(/^mailto:/i, '')).replace(/"/g, '')),
      organizer: g('ORGANIZER') ? (/CN=([^;:]+)/.exec(g('ORGANIZER')!.p)?.[1] ?? g('ORGANIZER')!.v.replace(/^mailto:/i, '')).replace(/"/g, '') : undefined,
      status: g('STATUS')?.v, rrule: g('RRULE')?.v,
    };
  });
}

export const calendar: Importer = {
  id: 'calendar',
  name: 'Calendar (.ics)',
  hint: 'Google Calendar > Settings > Import & export > Export; Apple Calendar > File > Export; Google Takeout > Calendar.',
  detect: (entries) => (has(entries, /\.ics$/i) ? 0.85 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    for (const f of find(ctx.archive.entries(), /\.ics$/i)) {
      const cal = f.path.split('/').pop()!.replace(/\.ics$/i, '');
      for (const e of parseIcs(await readText(ctx.archive, f.path))) {
        if (!Number.isFinite(e.start)) continue;
        b.add({
          id: stableId('calendar', e.uid || e.summary, e.start), type: 'import.item', source: 'calendar',
          kind: e.kind === 'VTODO' ? 'task' : 'event', time: e.start, actor: e.organizer ? e.organizer : 'me',
          people: [...new Set(e.attendees.map(normPerson))].slice(0, 40), title: e.summary || '(untitled)',
          text: clip([e.summary, e.location, e.description].filter(Boolean).join('\n'), 8000),
          payload: { end: Number.isFinite(e.end) ? e.end : undefined, location: e.location || undefined, calendar: cal, recurring: e.rrule || undefined, status: e.status },
        });
      }
    }
    return b.done();
  },
};

// ---- Notion ----
const NOTION_ID = / ([0-9a-f]{32})\.(md|html|csv)$/;
export const notion: Importer = {
  id: 'notion',
  name: 'Notion',
  hint: 'Notion > Settings > Workspace > Export all workspace content (Markdown & CSV); the zip may hold a Part-1.zip, that is fine.',
  detect: (entries) => (find(entries, NOTION_ID).length ? 0.9 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    const pages = find(ctx.archive.entries(), NOTION_ID).filter((e) => !e.path.endsWith('.csv') || !e.path.endsWith('_all.csv'));
    for (const [i, f] of pages.entries()) {
      const [, id, ext] = NOTION_ID.exec(f.path)!;
      const name = f.path.split('/').pop()!.replace(NOTION_ID, '');
      let text = await readText(ctx.archive, f.path);
      if (ext === 'html') text = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      const created = /^(?:Created|Created time|Date Created):\s*(.+)$/im.exec(text)?.[1];
      const edited = /^(?:Last edited time|Last Edited|Updated):\s*(.+)$/im.exec(text)?.[1];
      const t = toMs(created ?? edited ?? '');
      b.add({
        id: stableId('notion', id), type: 'import.item', source: 'notion', kind: ext === 'csv' ? 'database' : 'page',
        time: Number.isFinite(t) ? t : f.mtime ?? 0, actor: 'me', title: name, text: clip(text.trim(), 30000),
        thread: 'notion:' + (f.path.split('/').slice(0, -1).join('/') || 'root'),
        payload: { notionId: id, path: f.path, timeFrom: Number.isFinite(t) ? 'page property' : 'export file time' },
      });
      ctx.progress({ stage: 'pages', done: i + 1, total: pages.length });
    }
    return b.done();
  },
};

// ---- LinkedIn ----
export const linkedin: Importer = {
  id: 'linkedin',
  name: 'LinkedIn',
  hint: 'LinkedIn > Settings > Data privacy > Get a copy of your data; the basic archive comes in minutes, the full one in a day.',
  detect(entries) {
    if (has(entries, /(^|\/)Profile\.csv$/) && (has(entries, /(^|\/)(Connections|messages|Shares|Positions|Skills|Invitations|Reactions)\.csv$/i) || has(entries, /(^|\/)Articles\/.*\.html$/))) return 0.95;
    if (has(entries, /(^|\/)Connections\.csv$/)) return 0.6;
    return 0;
  },
  async run(ctx) {
    const b = batcher(ctx);
    const E = ctx.archive.entries();
    const csv = async (re: RegExp, header?: RegExp) => { const f = find(E, re)[0]; return f ? csvObjects(await readText(ctx.archive, f.path), header) : []; };
    const prof = (await csv(/(^|\/)Profile\.csv$/))[0];
    const myName = prof ? `${prof['First Name']} ${prof['Last Name']}`.trim() : '';
    for (const m of await csv(/(^|\/)messages\.csv$/i)) {
      const fromMe = myName && m['FROM'] === myName;
      const others = [m['FROM'], ...(m['TO'] ?? '').split(/,\s*/)].filter((p): p is string => !!p && p !== myName);
      b.add({
        id: stableId('linkedin', 'msg', m['CONVERSATION ID'], m['DATE'], m['FROM'], (m['CONTENT'] ?? '').slice(0, 40)), type: 'import.item', source: 'linkedin',
        kind: 'message', time: toMs(m['DATE']), actor: fromMe ? 'me' : m['FROM'], people: [...new Set(others.map(normPerson))],
        thread: 'linkedin:' + m['CONVERSATION ID'], title: m['CONVERSATION TITLE'] || m['SUBJECT'] || undefined, text: clip(m['CONTENT'] ?? '', 12000),
        payload: { folder: m['FOLDER'] },
      });
    }
    for (const c of await csv(/(^|\/)Connections\.csv$/, /^First Name,/)) {
      const name = `${c['First Name']} ${c['Last Name']}`.trim();
      b.add({
        id: stableId('linkedin', 'conn', c['URL'] || name), type: 'import.item', source: 'linkedin', kind: 'connection',
        time: toMs(c['Connected On']), actor: 'me', people: [normPerson(name)], title: `Connected with ${name}`,
        text: [name, c['Position'], c['Company']].filter(Boolean).join(' · '), payload: { company: c['Company'], position: c['Position'], url: c['URL'] },
      });
    }
    for (const s of await csv(/(^|\/)Shares\.csv$/)) {
      b.add({ id: stableId('linkedin', 'share', s['ShareLink'] || s['Date']), type: 'import.item', source: 'linkedin', kind: 'post', time: toMs(s['Date']), actor: 'me', text: s['ShareCommentary'] ?? '', payload: { url: s['ShareLink'] } });
    }
    for (const s of await csv(/(^|\/)Comments\.csv$/)) {
      b.add({ id: stableId('linkedin', 'comment', s['Date'], s['Link']), type: 'import.item', source: 'linkedin', kind: 'comment', time: toMs(s['Date']), actor: 'me', text: s['Message'] ?? '', payload: { url: s['Link'] } });
    }
    for (const s of await csv(/(^|\/)Invitations\.csv$/)) {
      const other = s['Direction'] === 'OUTGOING' ? s['To'] : s['From'];
      b.add({ id: stableId('linkedin', 'inv', s['Sent At'], other), type: 'import.item', source: 'linkedin', kind: 'invitation', time: toMs(s['Sent At']), actor: s['Direction'] === 'OUTGOING' ? 'me' : other, people: other ? [normPerson(other)] : [], text: s['Message'] ?? '', title: `Invitation ${s['Direction']?.toLowerCase() ?? ''}` });
    }
    for (const f of find(E, /(^|\/)Articles\/.*\.html$/)) {
      const html = await readText(ctx.archive, f.path);
      const title = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]?.replace(/<[^>]+>/g, '').trim() || /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim();
      const stamp = /(\d{4}-\d{2}-\d{2})[ _](\d{2})[:-](\d{2})[:-](\d{2})/.exec(f.path);
      const t = stamp ? new Date(`${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}`).getTime() : f.mtime ?? 0;
      b.add({ id: stableId('linkedin', 'article', f.path), type: 'import.item', source: 'linkedin', kind: 'article', time: t, actor: 'me', title, text: clip(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), 30000) });
    }
    if (prof) b.add({ id: stableId('linkedin', 'profile'), type: 'import.item', source: 'linkedin', kind: 'profile', time: find(E, /(^|\/)Profile\.csv$/)[0]?.mtime ?? 0, actor: 'me', title: 'LinkedIn profile', text: [prof['Headline'], prof['Summary'], prof['Industry'], prof['Geo Location']].filter(Boolean).join('\n') });
    return b.done();
  },
};
