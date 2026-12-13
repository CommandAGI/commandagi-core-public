# the open networks' answers, written by hand

Each file is one answer of a network's public API, written by hand in the shape its documentation gives. The posts,
handles, ids and times are made up; no account was read.

- `bluesky-getAuthorFeed.json`: `app.bsky.feed.getAuthorFeed` (https://docs.bsky.app/docs/api/app-bsky-feed-get-author-feed):
  `{ feed: FeedViewPost[], cursor }`, each `{ post: PostView, reply?, reason? }`; a post of the person's, a reply
  (`record.reply.root`), and a repost (`reason: app.bsky.feed.defs#reasonRepost`).
- `mastodon-statuses.json`: `GET /api/v1/accounts/:id/statuses` (https://docs.joinmastodon.org/methods/accounts/#statuses,
  the Status entity https://docs.joinmastodon.org/entities/Status/): a post, a reply with a mention, and a boost
  (`reblog`) of a post that has only an image.
- `github-events.json`: `GET /users/{username}/events/public`
  (https://docs.github.com/en/rest/activity/events#list-public-events-for-a-user, the payloads
  https://docs.github.com/en/rest/using-the-rest-api/github-event-types): a push with two commits, an issue opened, a
  comment, a star (`WatchEvent`) and a branch made (`CreateEvent`).
