// Every synthetic export of Exocortex's fixtures is detected by its importer and read into events (ported from
// Exocortex's app/packages/core/test/store.test.ts at 4ab8ff8, the importer cases, with a set of events by id in place
// of its store).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../src/importers/index.ts';
import { decodeWords, parseMessage } from '../src/importers/mail.ts';
import { waTime } from '../src/importers/social.ts';
import { Events, FX, WANT, importPath } from './helpers.ts';


test('importers: every synthetic export is detected and parsed', async () => {
  const s = new Events();
  for (const [f, id] of Object.entries(WANT)) {
    const res = await importPath(FX + f, s);
    const p = res.platforms.find((x) => x.id === id);
    assert.ok(p, `${f} -> ${id} (got ${res.platforms.map((x) => x.id)})`);
    assert.ok(Object.values(p.counts).reduce((x, y) => x + y, 0) > 0, `${f}: no events`);
  }
  const gpt = s.where({ source: 'chatgpt' });
  assert.equal(gpt.length, 10);
  assert.ok(gpt.every((e) => e.thread?.startsWith('chatgpt:')));
  assert.ok(gpt.some((e) => e.parents?.length), 'assistant turns link to the user turn');
  assert.ok(s.where({ source: 'facebook' }).some((e) => e.text === 'Happy birthday! 🎉'), 'Meta mojibake undone');
  assert.ok(s.where({ source: 'telegram' }).some((e) => e.text === 'yes, bringing the helmet' && e.actor === 'me'));
  const mail = s.where({ source: 'email' });
  assert.ok(mail.some((e) => e.title === 'Shell v2 ✓' && e.text === 'The shell v2 print is done.'));
  assert.ok(mail.some((e) => e.actor === 'me' && e.text?.includes('Tuesday at 3')));
  const x = s.where({ source: 'x', kind: 'dm' });
  assert.equal(x.length, 76, 'the X archive as a zip and as a folder is one set of events');
  assert.ok(x.every((e) => e.people?.includes('sam_rivera')), 'DM ids resolved to screen names via mentions');
});

test('detect: unknown layouts are not claimed', () => {
  assert.equal(detect([{ path: 'random/file.bin', size: 3 }]).length, 0);
  assert.equal(detect([{ path: 'conversations.json', size: 3 }, { path: 'chat.html', size: 3 }])[0]!.importer.id, 'chatgpt');
  assert.equal(detect([{ path: 'conversations.json', size: 3 }, { path: 'users.json', size: 3 }, { path: 'projects.json', size: 3 }])[0]!.importer.id, 'claude');
});

test('mail and WhatsApp dates', () => {
  assert.equal(decodeWords('=?UTF-8?Q?Shell_v2_=E2=9C=93?='), 'Shell v2 ✓');
  const m = parseMessage('From: A <a@x.org>\nSubject: hi\nDate: Mon, 19 Oct 2026 10:00:00 +0000\nContent-Type: text/html\n\n<p>Hello <b>there</b></p>')!;
  assert.equal(m.text, 'Hello there');
  assert.equal(new Date(waTime('9/30/26', '8:15:02 PM')).getHours(), 20);
  assert.equal(new Date(waTime('30.09.26', '20:15')).getDate(), 30);
});
