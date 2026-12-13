// X / Twitter archive (Settings > Your account > Download an archive of your data). Layout: data/manifest.js lists
// every data type and its part files; each file is `window.YTD.<type>.partN = [ ... ]`.
import { stableId, normPerson } from '../events.ts';
import { type Importer, type ImportContext, has, find, readYtd, batcher, toMs, clip } from './common.ts';
import { readText } from '../archive.ts';

const snowflakeMs = (id: string) => { try { return Number((BigInt(id) >> 22n) + 1288834974657n); } catch { return NaN; } };

async function filesFor(ctx: ImportContext, root: string, manifest: any, type: string, fallback: RegExp): Promise<string[]> {
  const paths = new Set(ctx.archive.entries().map((e) => e.path));
  const listed = manifest?.dataTypes?.[type]?.files?.map((f: any) => root + f.fileName).filter((p: string) => paths.has(p));
  if (listed?.length) return listed;
  return find(ctx.archive.entries(), fallback).map((e) => e.path);
}

export const x: Importer = {
  id: 'x',
  name: 'X (Twitter)',
  hint: 'x.com > Settings > Your account > Download an archive of your data; a zip arrives in a day or two.',
  detect(entries) {
    if (has(entries, /(^|\/)data\/manifest\.js$/) && has(entries, /(^|\/)data\/(tweets?|account)\.js$/)) return 0.98;
    if (has(entries, /(^|\/)data\/tweets?\.js$/)) return 0.7;
    return 0;
  },
  async run(ctx) {
    const b = batcher(ctx);
    const mf = find(ctx.archive.entries(), /(^|\/)data\/manifest\.js$/)[0];
    const root = mf ? mf.path.replace(/data\/manifest\.js$/, '') : (find(ctx.archive.entries(), /(^|\/)data\/tweets?\.js$/)[0]?.path.replace(/data\/tweets?\.js$/, '') ?? '');
    let manifest: any = null;
    if (mf) { const t = await readText(ctx.archive, mf.path); manifest = JSON.parse(t.slice(t.indexOf('=') + 1)); }
    let me = manifest?.userInfo?.accountId as string | undefined;
    let myName = manifest?.userInfo?.userName as string | undefined;
    const acct = await filesFor(ctx, root, manifest, 'account', /(^|\/)data\/account\.js$/);
    if (acct[0]) { const a = (await readYtd(ctx.archive, acct[0]))[0]?.account; me ??= a?.accountId; myName ??= a?.username; }
    const names = new Map<string, string>(); // user id -> screen name, learnt from mentions and replies

    const tweetFiles = await filesFor(ctx, root, manifest, 'tweets', /(^|\/)data\/tweets?(-part\d+)?\.js$/);
    const tweets: any[] = [];
    for (const f of tweetFiles) for (const w of await readYtd(ctx.archive, f)) tweets.push(w.tweet ?? w);
    for (const t of tweets) {
      for (const m of t.entities?.user_mentions ?? []) if (m.id_str && m.screen_name) names.set(m.id_str, m.screen_name);
      if (t.in_reply_to_user_id_str && t.in_reply_to_screen_name) names.set(t.in_reply_to_user_id_str, t.in_reply_to_screen_name);
    }
    const who = (id: string) => (id === me ? 'me' : names.get(id) ?? 'x:' + id);
    tweets.forEach((t, i) => {
      const text: string = t.full_text ?? t.text ?? '';
      const isRt = text.startsWith('RT @');
      const people = [...new Set([...(t.entities?.user_mentions ?? []).map((m: any) => normPerson(m.screen_name)), t.in_reply_to_screen_name && normPerson(t.in_reply_to_screen_name)].filter((p) => p && p !== normPerson(myName ?? '')))] as string[];
      b.add({
        id: stableId('x', 'tweet', t.id_str), type: 'import.item', source: 'x',
        kind: isRt ? 'retweet' : t.in_reply_to_status_id_str ? 'reply' : 'tweet',
        time: toMs(t.created_at), actor: 'me', people,
        thread: t.in_reply_to_status_id_str ? 'x:reply:' + (t.in_reply_to_screen_name ?? '') : undefined,
        text,
        parents: t.in_reply_to_status_id_str ? [stableId('x', 'tweet', t.in_reply_to_status_id_str)] : undefined,
        payload: { id: t.id_str, likes: Number(t.favorite_count) || 0, retweets: Number(t.retweet_count) || 0, lang: t.lang, url: myName ? `https://x.com/${myName}/status/${t.id_str}` : undefined },
      });
      if (i % 2000 === 0) ctx.progress({ stage: 'posts', done: i, total: tweets.length });
    });

    for (const f of await filesFor(ctx, root, manifest, 'noteTweet', /(^|\/)data\/note-tweet\.js$/)) {
      for (const w of await readYtd(ctx.archive, f)) {
        const n = w.noteTweet; if (!n?.core?.text) continue;
        b.add({ id: stableId('x', 'note', n.noteTweetId), type: 'import.item', source: 'x', kind: 'long-post', time: toMs(n.createdAt), actor: 'me', text: n.core.text, payload: { id: n.noteTweetId } });
      }
    }

    const likeFiles = await filesFor(ctx, root, manifest, 'like', /(^|\/)data\/like\.js$/);
    for (const f of likeFiles) {
      const likes = await readYtd(ctx.archive, f);
      likes.forEach((w: any, i: number) => {
        const l = w.like; if (!l?.tweetId) return;
        b.add({
          id: stableId('x', 'like', l.tweetId), type: 'import.item', source: 'x', kind: 'like',
          time: snowflakeMs(l.tweetId), actor: 'me', text: l.fullText ?? '',
          payload: { tweetId: l.tweetId, url: l.expandedUrl, timeIsPostTime: true },
        });
        if (i % 5000 === 0) ctx.progress({ stage: 'likes', done: i, total: likes.length });
      });
    }

    const dm = async (type: string, re: RegExp, kind: string) => {
      for (const f of await filesFor(ctx, root, manifest, type, re)) {
        const convs = await readYtd(ctx.archive, f);
        convs.forEach((w: any, ci: number) => {
          const c = w.dmConversation; if (!c) return;
          const ids = new Set<string>();
          for (const m of c.messages ?? []) { const mc = m.messageCreate; if (mc) { ids.add(mc.senderId); if (mc.recipientId) ids.add(mc.recipientId); } for (const u of m.joinConversation?.participantsSnapshot ?? []) ids.add(u); }
          ids.delete(me ?? '');
          const people = [...ids].map((id) => normPerson(who(id)));
          let title: string | undefined;
          const msgs = [...(c.messages ?? [])].reverse(); // the archive lists newest first
          for (const m of msgs) {
            if (m.conversationNameUpdate) title = m.conversationNameUpdate.name;
            const mc = m.messageCreate; if (!mc) continue;
            b.add({
              id: stableId('x', 'dm', mc.id), type: 'import.item', source: 'x', kind,
              time: toMs(mc.createdAt), actor: who(mc.senderId), people, thread: 'x:dm:' + c.conversationId, title,
              text: mc.text ?? '',
              payload: { conversation: c.conversationId, media: (mc.mediaUrls ?? []).length || undefined, reactions: (mc.reactions ?? []).length || undefined },
            });
          }
          if (ci % 200 === 0) ctx.progress({ stage: kind === 'dm' ? 'direct messages' : 'group messages', done: ci, total: convs.length });
        });
      }
    };
    await dm('directMessages', /(^|\/)data\/direct-messages(-part\d+)?\.js$/, 'dm');
    await dm('directMessagesGroup', /(^|\/)data\/direct-messages-group(-part\d+)?\.js$/, 'dm.group');

    for (const f of await filesFor(ctx, root, manifest, 'grokChatItem', /(^|\/)data\/grok-chat-item\.js$/)) {
      const items = await readYtd(ctx.archive, f);
      items.forEach((w: any, i: number) => {
        const g = w.grokChatItem; if (!g?.message) return;
        const user = /user/i.test(g.sender?.name ?? '');
        b.add({
          id: stableId('x', 'grok', g.chatId, g.createdAt, i), type: 'import.item', source: 'x',
          kind: user ? 'chat.user' : 'chat.assistant', time: toMs(g.createdAt), actor: user ? 'me' : 'Grok',
          thread: 'x:grok:' + g.chatId, title: 'Grok chat', text: clip(g.message, 20000), payload: { mode: g.grokMode?.name },
        });
      });
    }
    return b.done();
  },
};
