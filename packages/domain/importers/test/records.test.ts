// The importers' events as CommandAGI records and back: over every fixture, each event's record fits its class in
// CommandAGI's catalog (records.js, the check every ingest runs), and lifeEventOf(recordOf(e)) is e (as JSON, the form
// both apps keep). A message another way read (a Gmail API record) reads back as a comm.message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryArchive } from '../src/archive.ts';
import { recordOf, recordsOf, lifeEventOf, classOf, importContextProblems, type LifeEvent } from '../src/records.ts';
import { Events, FX, WANT, importArchive, importPath, type Kept } from './helpers.ts';
// CommandAGI's catalog, by path: the importers package has no dependency on it, the test holds the two together.
import { recordProblems } from '../../world/records.js';
import { messageRecord } from '../../world/sources/conversation-records.js';

const json = (v: unknown) => JSON.parse(JSON.stringify(v));

async function everyFixture(): Promise<Kept[]> {
  const s = new Events();
  for (const f of Object.keys(WANT)) await importPath(FX + f, s);
  const media = new MemoryArchive('photos.zip', Object.fromEntries(['paris.jpg', 'paris.avif', 'basel.mp4', 'basel.mov'].map((f) => [f, new Uint8Array(readFileSync(`${FX}media/${f}`))])));
  await importArchive(media, s, ['media'], async () => true); // with the bytes kept: payload.file is set
  return s.all;
}

test('every event of every fixture is a record of its class, and reads back as the same event', async () => {
  const evs = await everyFixture();
  const classes = new Map<string, number>();
  for (const e of evs) {
    const r = recordOf(e, { importer: 'test', archive: 'fixtures' });
    assert.deepEqual(recordProblems(r, { source: true }), [], `${e.source}/${e.kind} ${e.id}`);
    assert.equal(r.key, e.id, 'the key is the importer\'s id');
    assert.equal(r.at, new Date(e.time).toISOString());
    assert.deepEqual(json(lifeEventOf(json(r))), json({ id: e.id, type: e.type, source: e.source, kind: e.kind, time: e.time, actor: e.actor, people: e.people, thread: e.thread, title: e.title, text: e.text, parents: e.parents, payload: e.payload }), `${e.source}/${e.kind} ${e.id}`);
    classes.set(r.class, (classes.get(r.class) ?? 0) + 1);
  }
  assert.deepEqual([...classes.keys()].sort(), ['activity.logged', 'file.changed', 'media.captured', 'message.received', 'message.sent', 'place.location', 'place.visit', 'post.published']);
});

test('the classes: messages by who sent them, posts, media with their place, stays and moves', async () => {
  const evs = await everyFixture();
  const by = (f: (e: Kept) => boolean) => recordOf(evs.find(f)!);
  const sent = by((e) => e.source === 'telegram' && e.actor === 'me');
  assert.equal(sent.class, 'message.sent');
  assert.equal(sent.data.way, 'export');
  assert.match(sent.about, /^conversation:telegram:/);
  assert.equal(by((e) => e.source === 'email' && e.actor !== 'me').class, 'message.received');
  assert.equal(by((e) => e.source === 'x' && e.kind === 'tweet').class, 'post.published');
  assert.equal(by((e) => e.source === 'x' && e.kind === 'like').class, 'activity.logged');
  assert.equal(by((e) => e.source === 'notion').class, 'file.changed');
  const photo = by((e) => e.kind === 'photo' && (e.payload as any).name === 'paris.jpg');
  assert.equal(photo.class, 'media.captured');
  assert.match(String(photo.data.sha256), /^[0-9a-f]{64}$/);
  assert.equal(photo.about, 'platform:files');
  assert.deepEqual(photo.terms, ['own-export']);
  assert.equal((photo.data.places as any)[0].at.length, 2);
  const move = by((e) => e.kind === 'move');
  assert.equal(move.class, 'place.location');
  assert.equal((move.data.places as any).length, 2, 'a move has its from and its to');
  assert.equal(by((e) => e.kind === 'place.visit').class, 'place.visit');
  assert.equal(classOf({ kind: 'dm' }), 'activity.logged', 'a message with no thread is no conversation\'s');
  assert.equal(recordsOf([{ ...evs[0]!, time: NaN }]).length, 0, 'an event with no time has no record');
});

test('a message another way read reads back as a comm.message of its platform', () => {
  const r = messageRecord('received', { platform: 'gmail', conversation: 't1', messageId: 'm1', from: 'sam@example.com', fromName: 'Sam Rivera', to: 'me@example.com', text: 'hi', sentAt: '2026-11-20T10:00:00.000Z', way: 'api' });
  const e = lifeEventOf(r);
  assert.deepEqual(json(e), { id: r.key, type: 'comm.message', source: 'gmail', kind: 'message.received', time: Date.parse('2026-11-20T10:00:00Z'), actor: 'Sam Rivera', people: ['sam rivera'], thread: 'gmail:t1', text: 'hi', payload: { messageId: 'm1', way: 'api' } });
});

test('source, account and archive context is evidence outside the native event and survives both mappings', async () => {
  const evs = await everyFixture();
  for (const e of evs) {
    const context = { sourceRef: '../sources/personal.source.json', accountRef: '../accounts/alex.source.json',
      archiveRef: 'cloud://home/user_a/exports/export.zip', observedAt: '2026-11-27T05:00:00.000Z',
      inputVersion: '"input-etag"', inputSha256: 'ab'.repeat(32) };
    const r = recordOf(e, { ...context, importer: 'test', archive: 'export.zip' });
    assert.deepEqual(recordProblems(r, { source: true }), [], `${e.source}/${e.kind}`);
    assert.deepEqual(r.data.importContext, context);
    assert.equal(r.provenance.archive_ref, context.archiveRef);
    assert.equal(r.provenance.native_record_id, e.id);
    assert.equal(r.provenance.input_sha256, context.inputSha256);
    const round = lifeEventOf(json(r));
    assert.deepEqual(json(round), json({ ...e, importContext: context }), e.id);
    assert.deepEqual(recordOf(round, { importer: 'test', archive: 'export.zip' }), r);
    assert.deepEqual(json({ payload: round.payload }), json({ payload: e.payload }), 'lineage does not alter the original payload');
  }
});

test('two observed accounts retain distinct lineage without inventing ownership or changing native keys', () => {
  const e: LifeEvent = { id: 'native-post-1', type: 'import.item', source: 'x', kind: 'tweet', time: 1795755600000,
    actor: 'me', text: 'A sourced statement', payload: { url: 'https://x.com/example/status/1' } };
  const first = recordOf(e, { accountRef: 'accounts/one.source.json', archiveRef: 'exports/first.zip' });
  const second = recordOf(e, { accountRef: 'accounts/two.source.json', archiveRef: 'exports/second.zip' });
  assert.equal(first.key, second.key, 'observation context does not replace source-native identity');
  assert.notDeepEqual(first.data.importContext, second.data.importContext);
  assert.equal(first.data.actor, 'me');
  assert.equal(first.about, 'platform:x', 'account evidence does not establish a person or authentication');
  assert.deepEqual(first.terms, ['own-export']);
  assert.deepEqual(recordOf(e), recordOf(lifeEventOf(recordOf(e))), 'context-free mapping stays unchanged');
});

test('context refuses websites, secret files, bad byte pins and unknown credential fields', () => {
  const e: LifeEvent = { id: 'context-test', type: 'import.item', source: 'x', kind: 'tweet', time: 1795755600000, text: 'words' };
  for (const ref of ['https://x.com/alex', 'mailto:alex@example.com', '.env', '../.env.production', 'cloud://home/u/.keys/key.env', '../%2eenv', 'cloud://home/u/%2ekeys/key.env', '#local', 'accounts/source.json?token=secret', 'bad%ref'])
    assert.throws(() => recordOf(e, { accountRef: ref }), /ordinary file reference/, ref);
  assert.throws(() => recordOf(e, { inputSha256: 'not-a-hash' }), /SHA-256/);
  assert.throws(() => recordOf(e, { observedAt: 'yesterday' }), /observation timestamp/);
  assert.ok(importContextProblems({ accessToken: 'redacted' }).length);
  assert.throws(() => recordOf({ ...e, importContext: { accessToken: 'redacted' } as never }), /unknown field/);
  assert.deepEqual(importContextProblems({ accountRef: 'cloud://home/u/accounts/a.source.json', inputSha256: 'ab'.repeat(32) }), []);
});

test('truncation context is not silently turned into complete content during a round trip', () => {
  const e: LifeEvent = { id: 'cut-record', type: 'import.item', source: 'x', kind: 'tweet', time: 1795755600000,
    text: 'retained excerpt', importContext: { archiveRef: '../source.zip', completeness: { state: 'partial', reasons: ['text_excerpt'] } } };
  const r = recordOf(e);
  r.data.excerpt = true;
  assert.deepEqual(recordProblems(r, { source: true }), []);
  assert.deepEqual(lifeEventOf(r).importContext, e.importContext);
  assert.deepEqual(importContextProblems({ completeness: { state: 'complete', reasons: ['text_excerpt'] } }).length, 1);
  assert.deepEqual(importContextProblems({ completeness: { state: 'partial', reasons: [] } }).length, 1);
});

test('import progress is processing evidence rather than a claim of indexed or full upstream coverage', () => {
  const data = { inputRef: 'cloud://home/user_a/exports/export.zip', inputVersion: 'ab'.repeat(32), inputBytes: 1024,
    phase: 'finished', state: 'partial', unit: null, importer: null, totalUnits: 3, completedUnits: 3,
    accepted: 27, appended: null, duplicate: null, refused: 1, truncated: 2, reason: 'some retained records are excerpts' };
  assert.deepEqual(recordProblems({ class: 'import.progress', about: 'platform:imports', data }, { source: true }), []);
  assert.ok(recordProblems({ class: 'import.progress', about: 'platform:imports', data: { ...data, state: 'indexed' } }, { source: true }).length);
});
