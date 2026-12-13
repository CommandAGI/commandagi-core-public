# @commandagi/importers

Read a person's own data exports into events, on their own machine. Pure: an importer reads an archive and nothing else.
No network, no clock, no runtime dependencies.

Exports read: ChatGPT, Claude, X, Google Takeout (activity, Chrome, YouTube, Chat, Photos, Location History), Facebook
and Instagram, LinkedIn, Discord, Slack, Telegram, Reddit, WhatsApp, Notion, mail (.mbox, .eml), calendars (.ics), and
photos and videos (time and place from the export's record, a JPEG's or HEIC's EXIF, or an MP4 or MOV's movie header).

```js
import { runImport, recordOf, lifeEventOf } from '@commandagi/importers';
import { openPath, inflate } from '@commandagi/importers/node';

const archive = await openPath('takeout-20261121.zip');
const events = [];
await runImport(archive, inflate, (evs) => { events.push(...evs); return evs.length; }, (p) => console.log(p.platform, p.stage));
```

An event is `{ id, type, source, kind, time, actor, people, thread, title, text, parents, payload }`. Ids are stable:
the same item imported twice is the same event, and one photo from an export, a folder or a phone is one event (its id
is the hash of its bytes). `recordOf` turns an event into a CommandAGI record (`message.sent`, `message.received`,
`post.published`, `media.captured`, `file.changed`, `place.visit`, `place.location`, `activity.logged`), and
`lifeEventOf` turns a record back into the event.

Used by [Exocortex](https://exocortex2.com) on the device, and by CommandAGI for exports dropped into a Drive.

MIT licence.
