// One message is one event however it arrives: the .mbox import and a live mailbox (mailEvent, which Exocortex's IMAP
// connector calls) give the same event for the same message; a message from the Sent mailbox is the owner's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MemoryArchive, runImport, mboxMessages, parseMessage, mailEvent, decodeRaw, type NewEv } from '../src/index.ts';
import { FX } from './helpers.ts';

test('an .mbox and mailEvent make the same events; a Sent message is the owner\'s', async () => {
  const bytes = new Uint8Array(readFileSync(FX + 'mail/alex.mbox'));
  const fromImport: NewEv[] = [];
  await runImport(new MemoryArchive('mail.zip', { 'alex.mbox': bytes }), async () => { throw new Error('no zip'); }, (e) => { fromImport.push(...e); return e.length; }, () => {}, ['email']);
  assert.ok(fromImport.length > 1);
  const msgs = [...mboxMessages(bytes)].map(parseMessage).filter((m) => m !== null);
  const owner = String((fromImport.find((e) => e.kind === 'email.sent')?.payload as { from?: string } | undefined)?.from ?? '');
  const live = msgs.map((m) => mailEvent(m, (addr) => addr === owner));
  assert.deepEqual(live.map((e) => e.id).sort(), fromImport.map((e) => e.id).sort());
  assert.deepEqual(live.sort((a, b) => a.id.localeCompare(b.id)), [...fromImport].sort((a, b) => a.id!.localeCompare(b.id!)));
  const received = msgs.find((m) => !m.from.some((a) => a.addr === owner))!;
  const sent = mailEvent(received, (addr) => addr === owner, true);
  assert.deepEqual([sent.kind, sent.actor], ['email.sent', 'me']);
  assert.equal(decodeRaw(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), 'café');
});
