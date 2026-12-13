// The open networks' answers as events (Bluesky, Mastodon, GitHub; ported from Exocortex's connectors at 4ab8ff8), over
// answers written by hand in each API's documented shape (fixtures/feeds/README.md), and each event as a record of its
// class in CommandAGI's catalog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blueskyEvents, mastodonEvents, githubEvents } from '../src/importers/feeds.ts';
import { stableId } from '../src/events.ts';
import { recordOf } from '../src/records.ts';
import { recordProblems } from '../../world/records.js';

const FX = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/feeds/${f}`, import.meta.url), 'utf8'));
const NOW = Date.parse('2026-11-21T00:00:00Z');

test('a Bluesky author feed: the person\'s posts and replies, and a repost by its author', () => {
  const evs = blueskyEvents(FX('bluesky-getAuthorFeed.json'), { now: NOW });
  assert.deepEqual(evs.map((e) => [e.kind, e.actor, e.time]), [
    ['post', 'me', Date.parse('2026-11-14T09:12:00.000Z')],
    ['reply', 'me', Date.parse('2026-11-14T11:40:00.000Z')],
    ['repost', 'Priya.bsky.social', Date.parse('2026-11-14T12:05:00.000Z')],
  ]);
  const [post, reply, repost] = evs;
  assert.equal(post!.id, stableId('bluesky', 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3lbxyz2kq2c2a'), 'Exocortex\'s id');
  assert.equal(post!.text, 'Morning light over the Seine.');
  assert.deepEqual(post!.payload, { uri: 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3lbxyz2kq2c2a', url: 'https://bsky.app/profile/alex.bsky.social/post/3lbxyz2kq2c2a', likes: 7, reposts: 2 });
  assert.equal(reply!.thread, 'bluesky:at://did:plc:q6gjnaw2blty4crticxkmujt/app.bsky.feed.post/3lbxyw5ab1c2x', 'a reply is in its root\'s thread');
  assert.deepEqual(repost!.people, ['priya.bsky.social']);
  assert.equal(repost!.id, stableId('bluesky', 'app.bsky.feed.defs#reasonRepost:at://did:plc:q6gjnaw2blty4crticxkmujt/app.bsky.feed.post/3lbxzaa77k2c2'));
  assert.deepEqual(blueskyEvents({ feed: [{ post: { uri: 'at://x/app.bsky.feed.post/1', record: {} } }] }, { now: NOW }).map((e) => e.time), [NOW], 'a post with no time takes now');
  assert.deepEqual(blueskyEvents(null), []);
});

test('Mastodon statuses: a post, a reply with its mention, and a boost of an image', () => {
  const evs = mastodonEvents(FX('mastodon-statuses.json'));
  assert.deepEqual(evs.map((e) => [e.kind, e.actor, e.thread]), [
    ['post', 'me', 'mastodon:113487264123456789'],
    ['reply', 'me', 'mastodon:113487290000000001'],
    ['boost', 'Sam@fosstodon.org', 'mastodon:113487310000000777'],
  ]);
  const [post, reply, boost] = evs;
  assert.equal(post!.id, stableId('mastodon', 'https://mastodon.social/users/alex/statuses/113487264123456789'));
  assert.equal(post!.text, 'Packing for Basel & the # rhine .', 'the HTML as its words, as Exocortex reads it');
  assert.deepEqual(reply!.people, ['sam@fosstodon.org']);
  assert.equal(boost!.text, '[media]');
  assert.deepEqual(boost!.payload, { url: 'https://fosstodon.org/@sam/113487000000000555', favourites: 30, boosts: 9 });
});

test('GitHub public events: a push with its commits, an issue, a comment, a star, a branch', () => {
  const evs = githubEvents(FX('github-events.json'));
  assert.deepEqual(evs.map((e) => e.kind), ['push', 'issues', 'issuecomment', 'watch', 'create']);
  assert.deepEqual(evs.map((e) => e.text), [
    'pushed to alexexample/trips (main)\nAdd the Basel leg\nFix the train time',
    'opened issue: Basel stations missing (octo-org/maps)\nThe SBB stops are not on the map.',
    'commented on Basel stations missing (octo-org/maps)\nHere is the GTFS feed.',
    'starred osm/rail',
    'created branch basel in alexexample/trips',
  ]);
  assert.equal(evs[0]!.id, stableId('github', '43521234567'));
  assert.equal(evs[0]!.thread, 'github:alexexample/trips');
  assert.deepEqual(evs[0]!.payload, { url: 'https://github.com/alexexample/trips', type: 'PushEvent' });
  assert.ok(evs.every((e) => e.actor === 'me' && e.source === 'github'));
});

test('every event of the three networks is a record of its class', () => {
  const evs = [...blueskyEvents(FX('bluesky-getAuthorFeed.json'), { now: NOW }), ...mastodonEvents(FX('mastodon-statuses.json')), ...githubEvents(FX('github-events.json'))];
  const classes: Record<string, string[]> = {};
  for (const e of evs) {
    const r = recordOf({ ...e, id: e.id! }, { importer: e.source });
    assert.deepEqual(recordProblems(r, { source: true }), [], `${e.source}/${e.kind} ${e.id}`);
    (classes[r.class] ??= []).push(`${e.source}/${e.kind}`);
  }
  assert.deepEqual(classes, {
    'post.published': ['bluesky/post', 'bluesky/reply', 'mastodon/post', 'mastodon/reply'],
    'activity.logged': ['bluesky/repost', 'mastodon/boost', 'github/push', 'github/issues', 'github/issuecomment', 'github/watch', 'github/create'],
  });
});
