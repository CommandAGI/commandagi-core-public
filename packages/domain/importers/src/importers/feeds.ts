// A person's own posts on open networks, as events: the answer of each network's public API mapped to the events an
// export's importer emits. Ported from Exocortex's app/apps/server/src/integrations/index.ts at 4ab8ff8 (its
// `bluesky`, `mastodon` and `github` connectors' `sync`), the mapping only: each app fetches the JSON itself (Exocortex
// on the device, CommandAGI by a source of its own) and hands the parsed answer here. The ids are Exocortex's, so one
// post read by either app is one event. These are machine formats, read by their documented fields.
//
//   Bluesky   GET https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=<handle>   { feed: FeedViewPost[] }
//   Mastodon  GET https://<server>/api/v1/accounts/<id>/statuses                                 Status[]
//   GitHub    GET https://api.github.com/users/<user>/events/public                              Event[]
import { stableId, type NewEv } from '../events.ts';

/** HTML (a Mastodon status's `content`) as its words. */
export const unhtml = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

/**
 * Bluesky's `app.bsky.feed.getAuthorFeed` answer: the person's posts and replies (`actor: 'me'`), and their reposts
 * of others' posts (`kind: 'repost'`, the post's author as actor). `now` is the time of a post with no time (as
 * Exocortex's connector gave it).
 */
export function blueskyEvents(answer: { feed?: any[] } | null | undefined, o: { now?: number } = {}): NewEv[] {
  return (answer?.feed ?? []).map((it: any) => {
    const post = it.post, mine = !it.reason, rec = post?.record ?? {};
    const time = Date.parse(mine ? rec.createdAt : it.reason?.indexedAt ?? post.indexedAt);
    return {
      id: stableId('bluesky', mine ? post.uri : `${it.reason?.$type}:${post.uri}`), type: 'comm.message' as const, source: 'bluesky',
      kind: !mine ? 'repost' : rec.reply ? 'reply' : 'post', time: Number.isFinite(time) ? time : (o.now ?? Date.now()), actor: mine ? 'me' : post.author?.handle,
      people: mine ? [] : [String(post.author?.handle ?? '').toLowerCase()].filter(Boolean), thread: 'bluesky:' + (rec.reply?.root?.uri ?? post.uri),
      text: String(rec.text ?? '').slice(0, 8000), payload: { uri: post.uri, url: `https://bsky.app/profile/${post.author?.handle}/post/${String(post.uri).split('/').pop()}`, likes: post.likeCount, reposts: post.repostCount },
    };
  });
}

/** Mastodon's `GET /api/v1/accounts/:id/statuses` answer: the person's posts and replies, and their boosts. */
export function mastodonEvents(statuses: any[] | null | undefined): NewEv[] {
  return (statuses ?? []).map((st) => {
    const boost = st.reblog, src = boost ?? st;
    return {
      id: stableId('mastodon', st.uri), type: 'comm.message' as const, source: 'mastodon', kind: boost ? 'boost' : st.in_reply_to_id ? 'reply' : 'post',
      time: Date.parse(st.created_at), actor: boost ? src.account?.acct : 'me', people: boost ? [String(src.account?.acct ?? '').toLowerCase()] : (st.mentions ?? []).map((m: any) => String(m.acct).toLowerCase()),
      thread: 'mastodon:' + (st.in_reply_to_id ?? st.id), text: unhtml(src.content ?? '').slice(0, 8000) || (src.media_attachments?.length ? '[media]' : ''),
      payload: { url: src.url, favourites: src.favourites_count, boosts: src.reblogs_count },
    };
  });
}

/**
 * GitHub's `GET /users/:user/events/public` answer: each public event of the person (a push with its commits' messages,
 * an issue, a pull request, a comment, a star, a branch or tag made); `kind` is the event's type without `Event`, in
 * lower case (`push`, `issues`, `pullrequest`, `issuecomment`, `watch`, `create` …).
 */
export function githubEvents(events: any[] | null | undefined): NewEv[] {
  return (events ?? []).map((e) => {
    const p = e.payload ?? {}, repo = e.repo?.name ?? '';
    const what = e.type === 'PushEvent' ? [`pushed to ${repo}${p.ref ? ` (${String(p.ref).replace(/^refs\/heads\//, '')})` : ''}`, ...(p.commits ?? []).map((c: any) => c.message)].join('\n')
      : e.type === 'IssuesEvent' ? `${p.action} issue: ${p.issue?.title} (${repo})\n${p.issue?.body ?? ''}`
      : e.type === 'PullRequestEvent' ? `${p.action} pull request: ${p.pull_request?.title} (${repo})\n${p.pull_request?.body ?? ''}`
      : e.type === 'IssueCommentEvent' || e.type === 'PullRequestReviewCommentEvent' ? `commented on ${p.issue?.title ?? p.pull_request?.title} (${repo})\n${p.comment?.body ?? ''}`
      : e.type === 'WatchEvent' ? `starred ${repo}` : e.type === 'CreateEvent' ? `created ${p.ref_type} ${p.ref ?? ''} in ${repo}`
      : `${String(e.type).replace(/Event$/, '')} ${repo}`;
    return {
      id: stableId('github', e.id), type: 'comm.message' as const, source: 'github', kind: String(e.type).replace(/Event$/, '').toLowerCase(), time: Date.parse(e.created_at), actor: 'me',
      thread: 'github:' + repo, title: repo, text: what.slice(0, 8000), payload: { url: `https://github.com/${repo}`, type: e.type },
    };
  });
}
