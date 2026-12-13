// AI assistant exports: ChatGPT (Settings > Data controls > Export data) and Claude (Settings > Privacy > Export).
import { stableId } from '../events.ts';
import { type Importer, find, has, readJson, batcher, toMs, clip } from './common.ts';

function chatgptText(content: any): string {
  if (!content) return '';
  switch (content.content_type) {
    case 'text': case 'multimodal_text':
      return (content.parts ?? []).map((p: any) => (typeof p === 'string' ? p : p?.content_type === 'audio_transcription' ? p.text ?? '' : p?.text ?? '')).filter(Boolean).join('\n');
    case 'code': case 'execution_output': return content.text ?? '';
    case 'thoughts': return (content.thoughts ?? []).map((t: any) => t.content ?? '').join('\n');
    case 'reasoning_recap': return content.content ?? '';
    case 'user_editable_context': return [content.user_profile, content.user_instructions].filter(Boolean).join('\n');
    case 'tether_quote': return [content.title, content.text].filter(Boolean).join('\n');
    default: return typeof content.text === 'string' ? content.text : (content.parts ?? []).filter((p: any) => typeof p === 'string').join('\n');
  }
}

export const chatgpt: Importer = {
  id: 'chatgpt',
  name: 'ChatGPT',
  hint: 'chatgpt.com > Settings > Data controls > Export data; you get a zip by email.',
  detect(entries) {
    if (!has(entries, /(^|\/)conversations(-\d+)?\.json$/)) return 0;
    if (has(entries, /(^|\/)(chat\.html|message_feedback\.json|user\.json|shared_conversations\.json|model_comparisons\.json)$/)) return 0.95;
    if (has(entries, /(^|\/)(users|projects)\.json$/)) return 0.1; // that's Claude's layout
    return 0.4;
  },
  async run(ctx) {
    const b = batcher(ctx);
    const files = find(ctx.archive.entries(), /(^|\/)conversations(-\d+)?\.json$/);
    for (const f of files) {
      const convs: any[] = await readJson(ctx.archive, f.path);
      if (!Array.isArray(convs) || (convs[0] && !convs[0].mapping)) { ctx.log(`${f.path}: not ChatGPT's conversation format, skipped`); continue; }
      convs.forEach((c, ci) => {
        const cid = c.conversation_id ?? c.id ?? String(c.create_time);
        const thread = 'chatgpt:' + cid;
        const title = c.title || 'Untitled chat';
        // the branch the user last saw, so edited-away branches can be marked
        const main = new Set<string>();
        for (let n = c.current_node; n && c.mapping[n]; n = c.mapping[n].parent) main.add(n);
        let first = true;
        for (const [nid, node] of Object.entries<any>(c.mapping ?? {})) {
          const m = node.message;
          if (!m) continue;
          const role = m.author?.role;
          if (role === 'system' && !m.content?.user_profile) continue;
          const text = chatgptText(m.content).trim();
          if (!text) continue;
          if (m.metadata?.is_visually_hidden_from_conversation) continue;
          const time = toMs(m.create_time ?? c.create_time);
          let parent = node.parent;
          while (parent && c.mapping[parent] && !c.mapping[parent].message?.content) parent = c.mapping[parent].parent;
          b.add({
            id: stableId('chatgpt', cid, nid),
            type: 'import.item', source: 'chatgpt',
            kind: role === 'user' ? 'chat.user' : role === 'assistant' ? 'chat.assistant' : role === 'tool' ? 'chat.tool' : 'chat.' + role,
            time: Number.isFinite(time) ? time : toMs(c.create_time),
            actor: role === 'user' ? 'me' : (m.author?.name ?? 'ChatGPT'),
            thread, title,
            text: clip(text, 20000),
            parents: parent && c.mapping[parent]?.message ? [stableId('chatgpt', cid, parent)] : undefined,
            payload: { conversation: cid, model: m.metadata?.model_slug, contentType: m.content?.content_type, branch: main.has(nid) ? 'main' : 'edited', first: first || undefined },
          });
          first = false;
        }
        if (ci % 50 === 0) ctx.progress({ stage: `conversations (${f.path.split('/').pop()})`, done: ci, total: convs.length });
      });
    }
    return b.done();
  },
};

export const claude: Importer = {
  id: 'claude',
  name: 'Claude',
  hint: 'claude.ai > Settings > Privacy > Export data; you get a zip by email.',
  detect(entries) {
    if (!has(entries, /(^|\/)conversations\.json$/)) return 0;
    return has(entries, /(^|\/)(users|projects)\.json$/) ? 0.9 : 0.2;
  },
  async run(ctx) {
    const b = batcher(ctx);
    for (const f of find(ctx.archive.entries(), /(^|\/)conversations\.json$/)) {
      const convs: any[] = await readJson(ctx.archive, f.path);
      if (!Array.isArray(convs) || (convs[0] && !convs[0].chat_messages)) { ctx.log(`${f.path}: not Claude's format, skipped`); continue; }
      convs.forEach((c, ci) => {
        let prev: string | undefined;
        for (const m of c.chat_messages ?? []) {
          const text = (m.text || (m.content ?? []).map((p: any) => p.text ?? p.thinking ?? '').join('\n')).trim();
          if (!text) continue;
          const id = stableId('claude', c.uuid, m.uuid);
          b.add({
            id, type: 'import.item', source: 'claude',
            kind: m.sender === 'human' ? 'chat.user' : 'chat.assistant',
            time: toMs(m.created_at), actor: m.sender === 'human' ? 'me' : 'Claude',
            thread: 'claude:' + c.uuid, title: c.name || 'Untitled chat', text: clip(text, 20000),
            parents: prev ? [prev] : undefined,
            payload: { conversation: c.uuid, attachments: (m.attachments ?? []).length || undefined },
          });
          prev = id;
        }
        if (ci % 50 === 0) ctx.progress({ stage: 'conversations', done: ci, total: convs.length });
      });
    }
    return b.done();
  },
};
