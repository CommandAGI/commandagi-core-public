// node --test bridge.test.mjs (Node >= 22.18 strips the TypeScript types in bridge.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest, replyScript, sameOrigin, originOf, safeName, base64Size, MAX_BYTES, openLinkUrl, openLinkScript } from './bridge.ts';
import { openTarget } from '../../../../../packages/appkit/workbench/page-links.js';

test('save requests are validated and names made safe', () => {
  const r = parseRequest(JSON.stringify({ type: 'save', id: 'a1', name: '../../labs/cell.json', mime: 'application/json', base64: 'eyJ2IjoxfQ==' }));
  assert.deepEqual(r, { type: 'save', id: 'a1', name: 'cell.json', mime: 'application/json', base64: 'eyJ2IjoxfQ==' });
  assert.equal(parseRequest(JSON.stringify({ type: 'save', name: 'x.bin', mime: 'not a mime', base64: '' })).mime, undefined);
  assert.throws(() => parseRequest('{'), /not JSON/);
  assert.throws(() => parseRequest('null'), /not an object/);
  assert.throws(() => parseRequest(JSON.stringify({ type: 'save', name: 'x', base64: 'not base64!' })), /base64/);
  assert.throws(() => parseRequest(JSON.stringify({ type: 'save', name: 'x', base64: 'abc' })), /base64/);
  assert.throws(() => parseRequest(JSON.stringify({ type: 'save', name: '...', base64: '' })), /empty/);
  assert.throws(() => parseRequest(JSON.stringify({ type: 'save', name: 'x', base64: 'A'.repeat(Math.ceil(MAX_BYTES / 3) * 4 + 4) })), /32 MiB/);
  assert.throws(() => parseRequest(JSON.stringify({ type: 'run', name: 'x' })), /unknown bridge message type/);
  assert.equal(safeName('a<b>:c|d?.txt'), 'a_b__c_d_.txt');
  assert.equal(base64Size('eyJ2IjoxfQ=='), 7);
});

test('open requests keep only string accept types', () => {
  assert.deepEqual(parseRequest(JSON.stringify({ type: 'open', id: 'o', accept: ['application/json', 3] })), { type: 'open', id: 'o', accept: ['application/json'] });
});

test('only the configured origin may use the bridge', () => {
  const origin = 'https://commandagi.example.workers.dev';
  assert.equal(originOf('https://Commandagi.example.workers.dev/x?y#z'), origin);
  assert.ok(sameOrigin(origin + '/', origin));
  assert.ok(!sameOrigin('https://commandagi.example.workers.dev.evil.test/', origin));
  assert.ok(!sameOrigin('https://user@evil.test/', origin));
  assert.ok(!sameOrigin('http://commandagi.example.workers.dev/', origin));
  assert.ok(!sameOrigin('javascript:alert(1)', origin));
});

test('replies are delivered as a JSON literal event, never spliced strings', () => {
  const script = replyScript({ id: "x'); alert(1); ('", type: 'open', ok: false, error: '</script> ' });
  let detail;
  const window = { dispatchEvent: e => { detail = e.detail; } };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init.detail; } }
  new Function('window', 'CustomEvent', script)(window, CustomEvent);
  assert.equal(detail.id, "x'); alert(1); ('");
  assert.equal(detail.error, '</script> ');
});

test('a notification deep link opens its page through the shell\'s action: ?open= on a cold start, an event while it runs', () => {
  const url = openLinkUrl('https://app.example/', '/run/abc?prompt=hi there');
  assert.equal(url, 'https://app.example/?open=%2Frun%2Fabc%3Fprompt%3Dhi%20there', 'the address is /; the page rides in the one-shot ?open=');
  assert.equal(openTarget(url), '/run/abc?prompt=hi there', 'the workbench reads back the same route');
  const script = openLinkScript('/run/a"b');
  assert.equal(script, `window.dispatchEvent(new CustomEvent('commandagi:open', { detail: "/run/a\\"b" })); true;`);
  assert.equal(openTarget('commandagi://run/abc'), '/run/abc');
  assert.equal(openTarget('commandagi://oauth?code=x'), null, 'a sign-in callback is not a route');
  assert.equal(openTarget('javascript:alert(1)'), null);
  assert.equal(openTarget('https://app.example/run/abc'), null, 'a web address is not a page: the address never names one');
});
