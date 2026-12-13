// Google Takeout, Facebook / Instagram (Meta "Download your information", JSON), Discord data package, Slack
// workspace export, Telegram Desktop export (JSON), Reddit data request, WhatsApp "Export chat".
import { stableId, normPerson } from '../events.ts';
import { type Importer, find, has, readJson, batcher, clip, csvObjects, toMs, fixMojibake } from './common.ts';
import { readText } from '../archive.ts';

export const takeout: Importer = {
  id: 'google',
  name: 'Google Takeout',
  hint: 'takeout.google.com: pick My Activity (JSON), Chrome, YouTube, Google Chat; Mail (.mbox) and Calendar (.ics) are picked up too.',
  detect(entries) {
    if (has(entries, /(^|\/)My Activity\/.+\.json$/i) || has(entries, /(^|\/)(BrowserHistory|History)\.json$/) || has(entries, /(^|\/)Google Chat\/.+messages\.json$/)) return 0.9;
    if (has(entries, /(^|\/)Takeout\//)) return 0.6;
    return 0;
  },
  async run(ctx) {
    const b = batcher(ctx);
    const E = ctx.archive.entries();
    const act = find(E, /(^|\/)(My Activity\/.+\.json|watch-history\.json|search-history\.json)$/i);
    for (const f of act) {
      const product = f.path.split('/').slice(-2, -1)[0];
      const items: any[] = await readJson(ctx.archive, f.path);
      if (!Array.isArray(items)) continue;
      items.forEach((a, i) => {
        b.add({
          id: stableId('google', 'act', a.time, a.title, a.titleUrl), type: 'import.item', source: 'google',
          kind: 'activity.' + (a.header ?? product).toLowerCase().replace(/\s+/g, '-'), time: toMs(a.time), actor: 'me',
          title: a.title, text: [a.title, ...(a.subtitles ?? []).map((s: any) => s.name), ...(a.details ?? []).map((d: any) => d.name)].filter(Boolean).join('\n'),
          payload: { url: a.titleUrl, products: a.products },
        });
        if (i % 5000 === 0) ctx.progress({ stage: `activity: ${product}`, done: i, total: items.length });
      });
    }
    for (const f of find(E, /(^|\/)(BrowserHistory|History)\.json$/)) {
      const h = await readJson(ctx.archive, f.path);
      for (const v of h['Browser History'] ?? []) {
        b.add({ id: stableId('google', 'web', v.time_usec, v.url), type: 'import.item', source: 'google', kind: 'web.visit', time: Math.round(Number(v.time_usec) / 1000), actor: 'me', title: v.title, text: `${v.title ?? ''}\n${v.url ?? ''}`, payload: { url: v.url, transition: v.page_transition } });
      }
    }
    for (const f of find(E, /(^|\/)Google Chat\/.+\/messages\.json$/)) {
      const g = await readJson(ctx.archive, f.path);
      const group = f.path.split('/').slice(-2, -1)[0];
      const msgs: any[] = g.messages ?? [];
      const names = [...new Set(msgs.map((m) => m.creator?.name).filter(Boolean))] as string[];
      const meName = names.length === 1 ? names[0] : undefined;
      for (const m of msgs) {
        const who = m.creator?.name ?? 'unknown';
        b.add({ id: stableId('google', 'chat', group, m.created_date, who), type: 'import.item', source: 'google', kind: 'chat.message', time: toMs(String(m.created_date ?? '').replace(/ at /, ' ')), actor: who === meName ? 'me' : who, people: names.filter((n) => n !== who).map(normPerson), thread: 'google:chat:' + group, text: m.text ?? '' });
      }
    }
    return b.done();
  },
};

// Meta: one importer for Facebook and Instagram, the JSON flavour of "Download your information".
export const meta: Importer = {
  id: 'meta',
  name: 'Facebook / Instagram',
  hint: 'Accounts Center > Your information and permissions > Download your information; choose JSON, not HTML.',
  detect(entries) {
    if (has(entries, /(^|\/)messages\/(inbox|archived_threads|message_requests|e2ee_cutover)\/[^/]+\/message_\d+\.json$/)) return 0.95;
    if (has(entries, /(^|\/)(your_instagram_activity|your_facebook_activity|your_activity_across_facebook)\//)) return 0.7;
    return 0;
  },
  async run(ctx) {
    const b = batcher(ctx);
    const E = ctx.archive.entries();
    const files = find(E, /(^|\/)messages\/(inbox|archived_threads|message_requests|e2ee_cutover)\/[^/]+\/message_\d+\.json$/);
    const platform = (p: string) => (/instagram/i.test(p) || has(E, /(^|\/)your_instagram_activity\//) ? 'instagram' : 'facebook');
    // the owner appears in every thread: the most common participant name
    const freq = new Map<string, number>();
    const threads: { f: string; t: any }[] = [];
    for (const [i, f] of files.entries()) {
      const t = await readJson(ctx.archive, f.path);
      threads.push({ f: f.path, t });
      for (const p of t.participants ?? []) { const n = fixMojibake(p.name); freq.set(n, (freq.get(n) ?? 0) + 1); }
      if (i % 100 === 0) ctx.progress({ stage: 'reading threads', done: i, total: files.length });
    }
    const owner = threads.length > 1 ? [...freq].sort((a, b) => b[1] - a[1])[0]?.[0] : undefined;
    for (const { f, t } of threads) {
      const names = (t.participants ?? []).map((p: any) => fixMojibake(p.name)) as string[];
      const thread = t.thread_path ?? f.split('/').slice(-2, -1)[0];
      for (const m of t.messages ?? []) {
        const who = fixMojibake(m.sender_name);
        const text = fixMojibake(m.content ?? (m.share?.link ? m.share.link : m.photos ? '[photo]' : m.audio_files ? '[voice message]' : ''));
        if (!text) continue;
        b.add({
          id: stableId('meta', thread, m.timestamp_ms, who), type: 'import.item', source: platform(f), kind: names.length > 2 ? 'dm.group' : 'dm',
          time: m.timestamp_ms, actor: who === owner ? 'me' : who, people: names.filter((n) => n !== owner).map(normPerson),
          thread: 'meta:' + thread, title: fixMojibake(t.title), text,
          payload: { reactions: m.reactions?.length || undefined },
        });
      }
    }
    for (const f of find(E, /(^|\/)posts\/your_posts(_\d+)?\.json$|(^|\/)content\/posts_\d+\.json$/)) {
      const posts: any[] = await readJson(ctx.archive, f.path);
      if (!Array.isArray(posts)) continue;
      for (const p of posts) {
        const text = fixMojibake(p.data?.find((d: any) => d.post)?.post ?? p.title ?? p.media?.[0]?.title ?? '');
        const ts = p.timestamp ?? p.creation_timestamp ?? p.media?.[0]?.creation_timestamp;
        if (!ts) continue;
        b.add({ id: stableId('meta', 'post', ts, text.slice(0, 40)), type: 'import.item', source: platform(f.path), kind: 'post', time: toMs(ts), actor: 'me', text });
      }
    }
    return b.done();
  },
};

export const discord: Importer = {
  id: 'discord',
  name: 'Discord',
  hint: 'Discord > Settings > Data & Privacy > Request all of my data; the package arrives by email within 30 days.',
  detect: (entries) => (has(entries, /(^|\/)messages\/c?\d+\/(messages\.(json|csv)|channel\.json)$/) ? 0.95 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    const E = ctx.archive.entries();
    const dirs = [...new Set(find(E, /(^|\/)messages\/c?\d+\/channel\.json$/).map((e) => e.path.replace(/channel\.json$/, '')))];
    let index: Record<string, string> = {};
    const idx = find(E, /(^|\/)messages\/index\.json$/)[0];
    if (idx) index = await readJson(ctx.archive, idx.path);
    for (const [i, d] of dirs.entries()) {
      const ch = await readJson(ctx.archive, d + 'channel.json');
      const name = index[ch.id] ?? ch.name ?? (ch.guild ? `${ch.guild.name} #${ch.name}` : 'Direct message');
      const isDm = /^(DM|GROUP_DM|1|3)$/.test(String(ch.type));
      const people = (ch.recipients ?? []).map((r: any) => normPerson(typeof r === 'string' ? 'discord:' + r : r.username ?? r.id));
      let msgs: any[] = [];
      const js = E.find((e) => e.path === d + 'messages.json'), cs = E.find((e) => e.path === d + 'messages.csv');
      if (js) msgs = await readJson(ctx.archive, js.path);
      else if (cs) msgs = csvObjects(await readText(ctx.archive, cs.path));
      for (const m of msgs) {
        const text = m.Contents ?? m.contents ?? '';
        if (!text && !(m.Attachments ?? m.attachments)) continue;
        b.add({ id: stableId('discord', m.ID ?? m.id), type: 'import.item', source: 'discord', kind: isDm ? 'dm' : 'channel.message', time: toMs(m.Timestamp ?? m.timestamp), actor: 'me', people, thread: 'discord:' + ch.id, title: name, text: text || '[attachment]' });
      }
      if (i % 50 === 0) ctx.progress({ stage: 'channels', done: i, total: dirs.length });
    }
    return b.done();
  },
};

export const slack: Importer = {
  id: 'slack',
  name: 'Slack',
  hint: 'Workspace settings > Import/Export data > Export (admins); the zip holds one folder per channel.',
  detect: (entries) => (has(entries, /(^|\/)users\.json$/) && has(entries, /(^|\/)channels\.json$/) && has(entries, /\/\d{4}-\d{2}-\d{2}\.json$/) ? 0.95 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    const E = ctx.archive.entries();
    const users = new Map<string, string>();
    const uf = find(E, /(^|\/)users\.json$/)[0];
    for (const u of uf ? await readJson<any[]>(ctx.archive, uf.path) : []) users.set(u.id, u.real_name || u.profile?.real_name || u.name);
    const days = find(E, /(^|\/)[^/]+\/\d{4}-\d{2}-\d{2}\.json$/);
    for (const [i, f] of days.entries()) {
      const channel = f.path.split('/').slice(-2, -1)[0];
      for (const m of await readJson<any[]>(ctx.archive, f.path)) {
        if (m.type !== 'message' || !m.text) continue;
        const who = m.user_profile?.real_name ?? users.get(m.user) ?? m.user ?? 'unknown';
        b.add({ id: stableId('slack', channel, m.ts), type: 'import.item', source: 'slack', kind: m.thread_ts && m.thread_ts !== m.ts ? 'thread.reply' : 'channel.message', time: Math.round(Number(m.ts) * 1000), actor: who, people: [normPerson(who)], thread: `slack:${channel}:${m.thread_ts ?? m.ts}`, title: '#' + channel, text: m.text, parents: m.thread_ts && m.thread_ts !== m.ts ? [stableId('slack', channel, m.thread_ts)] : undefined });
      }
      if (i % 100 === 0) ctx.progress({ stage: 'channel days', done: i, total: days.length });
    }
    return b.done();
  },
};

const tgText = (t: any): string => (typeof t === 'string' ? t : Array.isArray(t) ? t.map((p) => (typeof p === 'string' ? p : p.text ?? '')).join('') : '');
export const telegram: Importer = {
  id: 'telegram',
  name: 'Telegram',
  hint: 'Telegram Desktop > Settings > Advanced > Export Telegram data; choose "Machine-readable JSON".',
  detect: (entries) => (has(entries, /(^|\/)result\.json$/) ? 0.6 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    for (const f of find(ctx.archive.entries(), /(^|\/)result\.json$/)) {
      const r = await readJson(ctx.archive, f.path);
      const me = r.personal_information ? `${r.personal_information.first_name ?? ''} ${r.personal_information.last_name ?? ''}`.trim() : undefined;
      const meId = r.personal_information?.user_id ? 'user' + r.personal_information.user_id : undefined;
      const chats = r.chats?.list ?? (r.messages ? [r] : []);
      for (const c of chats) {
        for (const m of c.messages ?? []) {
          if (m.type !== 'message') continue;
          const text = tgText(m.text); if (!text) continue;
          const mine = (meId && m.from_id === meId) || (me && m.from === me);
          b.add({ id: stableId('telegram', c.id, m.id), type: 'import.item', source: 'telegram', kind: c.type === 'personal_chat' ? 'dm' : 'group.message', time: m.date_unixtime ? Number(m.date_unixtime) * 1000 : toMs(m.date), actor: mine ? 'me' : m.from ?? 'unknown', people: c.type === 'personal_chat' && c.name ? [normPerson(c.name)] : m.from && !mine ? [normPerson(m.from)] : [], thread: 'telegram:' + c.id, title: c.name, text, parents: m.reply_to_message_id ? [stableId('telegram', c.id, m.reply_to_message_id)] : undefined });
        }
      }
    }
    return b.done();
  },
};

export const reddit: Importer = {
  id: 'reddit',
  name: 'Reddit',
  hint: 'reddit.com/settings/data-request; the zip holds comments.csv, posts.csv, messages.csv.',
  detect: (entries) => (has(entries, /(^|\/)comments\.csv$/) && has(entries, /(^|\/)(posts|post_votes|subscribed_subreddits)\.csv$/) ? 0.95 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    const E = ctx.archive.entries();
    const csv = async (re: RegExp) => { const f = find(E, re)[0]; return f ? csvObjects(await readText(ctx.archive, f.path)) : []; };
    for (const c of await csv(/(^|\/)comments\.csv$/)) b.add({ id: stableId('reddit', 'c', c.id), type: 'import.item', source: 'reddit', kind: 'comment', time: toMs(c.date), actor: 'me', title: 'r/' + c.subreddit, thread: 'reddit:' + (c.link || c.permalink), text: c.body, payload: { url: c.permalink } });
    for (const p of await csv(/(^|\/)posts\.csv$/)) b.add({ id: stableId('reddit', 'p', p.id), type: 'import.item', source: 'reddit', kind: 'post', time: toMs(p.date), actor: 'me', title: p.title, thread: 'reddit:' + p.permalink, text: [p.title, p.body, p.url].filter(Boolean).join('\n'), payload: { url: p.permalink, subreddit: p.subreddit } });
    for (const m of await csv(/(^|\/)messages\.csv$/)) b.add({ id: stableId('reddit', 'm', m.id), type: 'import.item', source: 'reddit', kind: 'dm', time: toMs(m.date), actor: m.from || 'unknown', people: [m.from, m.to].filter((p): p is string => !!p).map(normPerson), thread: 'reddit:dm:' + m.thread_id, title: m.subject, text: m.body });
    return b.done();
  },
};

const WA_LINE = /^\[?(\d{1,4}[./-]\d{1,2}[./-]\d{2,4}),? (\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?)\]?(?: -|:)? ([^:]+?): (.*)$/;
export function waTime(d: string, t: string): number {
  const p = d.split(/[./-]/).map(Number);
  let [mo = NaN, da = NaN, y = NaN] = p; // US order by default; day-first when the first field cannot be a month
  const first = p[0] ?? NaN;
  if (first > 31) [y = NaN, mo = NaN, da = NaN] = p; else if (first > 12) [da = NaN, mo = NaN, y = NaN] = p;
  if (y < 100) y += 2000;
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s?([AaPp])?/.exec(t)!;
  let h = +m[1]!; if (m[4]) { if (/p/i.test(m[4]) && h < 12) h += 12; if (/a/i.test(m[4]) && h === 12) h = 0; }
  return new Date(y, mo - 1, da, h, +m[2]!, +(m[3] ?? 0)).getTime();
}
export const whatsapp: Importer = {
  id: 'whatsapp',
  name: 'WhatsApp',
  hint: 'In a chat: More > Export chat > Without media; drop the .txt or .zip here.',
  detect: (entries) => (has(entries, /(^|\/)(WhatsApp Chat.*|_chat)\.txt$/i) ? 0.9 : 0),
  async run(ctx) {
    const b = batcher(ctx);
    for (const f of find(ctx.archive.entries(), /(^|\/)(WhatsApp Chat.*|_chat)\.txt$/i)) {
      const chat = f.path.split('/').pop()!.replace(/^WhatsApp Chat (with )?|\.txt$/gi, '');
      const lines = (await readText(ctx.archive, f.path)).replace(/‎/g, '').split(/\r?\n/);
      const msgs: { time: number; who: string; text: string }[] = [];
      for (const l of lines) {
        const m = WA_LINE.exec(l);
        if (m) msgs.push({ time: waTime(m[1]!, m[2]!), who: m[3]!.trim(), text: m[4]! });
        else if (msgs.length && l) msgs[msgs.length - 1]!.text += '\n' + l;
      }
      const senders = [...new Set(msgs.map((m) => m.who))];
      // the exporter is the sender whose name is not the chat's title
      const me = senders.find((s) => s.toLowerCase() !== chat.toLowerCase() && senders.length === 2) ?? undefined;
      msgs.forEach((m, i) => b.add({ id: stableId('whatsapp', chat, m.time, m.who, i), type: 'import.item', source: 'whatsapp', kind: senders.length > 2 ? 'group.message' : 'dm', time: m.time, actor: m.who === me ? 'me' : m.who, people: senders.filter((s) => s !== me).map(normPerson), thread: 'whatsapp:' + chat, title: chat, text: m.text }));
    }
    return b.done();
  },
};
