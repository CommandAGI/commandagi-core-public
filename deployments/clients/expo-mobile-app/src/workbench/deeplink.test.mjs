// node --test deeplink.test.mjs (Node >= 22.18 strips the TypeScript types in deeplink.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { systemPathToHome, NATIVE_SCREENS } from './deeplink.ts';
import { openTarget } from '../../../../../packages/appkit/workbench/page-links.js';
import { openLinkUrl } from './bridge.ts';

const home = route => `/?to=${encodeURIComponent(route)}`;

test('a link that names a workbench route opens the home screen with that route, as a URL or a path', () => {
  assert.equal(systemPathToHome('commandagi://run/abc'), home('/run/abc'));
  assert.equal(systemPathToHome('commandagi://open/app/marketplace'), home('/app/marketplace'));
  assert.equal(systemPathToHome('commandagi://open/run/abc?prompt=hi%20there#x'), home('/run/abc?prompt=hi%20there#x'));
  assert.equal(systemPathToHome('/run/abc'), home('/run/abc'), 'expo-router may give the path without the scheme');
  assert.equal(systemPathToHome('run/abc'), home('/run/abc'));
  assert.equal(systemPathToHome('COMMANDAGI://Open/app/agents'), home('/app/agents'));
});

test('the workbench reads back what the phone forwarded (one meaning of a link on every client)', () => {
  for (const link of ['commandagi://run/abc', 'commandagi://open/app/marketplace/orders/9', 'commandagi://open/run/r1?tab=x', '/file?path=cloud%3A%2F%2Fhome%2Fa%2Fagents%2Fa1%2Fagent.tsx']) {
    const to = new URL(systemPathToHome(link), 'x://h').searchParams.get('to');
    assert.equal(to, openTarget(link), link);
    assert.equal(openTarget(openLinkUrl('https://app.example/', to)), to, 'and through the WebView\'s ?open=');
  }
});

test('an https link the site claims opens the page it names; any other page of the site stays a web page', () => {
  for (const host of ['commandagi.com', 'www.commandagi.com', 'app.commandagi.com']) {
    assert.equal(systemPathToHome(`https://${host}/?open=%2Frun%2Fabc`), home('/run/abc'), host);
    assert.equal(systemPathToHome(`https://${host}/?open=%2Fapp%2Fmarketplace%2Forders%2F9`), home('/app/marketplace/orders/9'), host);
    assert.equal(systemPathToHome(`https://${host}/`), '/', `${host}: the home page opens the app at its home`);
    for (const page of ['/about', '/ja', '/legal/terms', '/docs/foundations/quickstart', '/docs/getting-started'])
      assert.equal(systemPathToHome(`https://${host}${page}`), '/', `${host}${page} is a page of the site, not the app`);
    assert.equal(systemPathToHome(`https://${host}/?open=%2F%2E%2E%2Fetc%2Fpasswd`), '/', 'a link cannot name a path out of the workbench');
  }
  // Another host is another site: only the associated hosts open the app.
  for (const other of ['https://evil.example/?open=%2Frun%2Fabc', 'https://commandagi.com.evil.example/?open=%2Frun%2Fabc', 'http://localhost:4173/?open=%2Frun%2Fabc'])
    assert.equal(systemPathToHome(other), '/', other);
});

test('the phone\'s own screens stay native; a sign-in callback is left to the auth session', () => {
  for (const s of NATIVE_SCREENS) {
    assert.equal(systemPathToHome(`commandagi://${s}`), `/${s}`);
    assert.equal(systemPathToHome(`/${s}?x=1`), `/${s}?x=1`);
  }
  // Fumbl's own screens (the charter: mobile-app first) keep their path, conversation and all.
  assert.equal(systemPathToHome('commandagi://fumbl/chat/member-1'), '/fumbl/chat/member-1');
  assert.equal(systemPathToHome('/fumbl'), '/fumbl');
  assert.equal(systemPathToHome('commandagi://oauth?code=a&state=b'), 'commandagi://oauth?code=a&state=b');
  assert.equal(systemPathToHome('/oauth'), '/oauth');
});

test('nothing a link can carry escapes the workbench: the result is the home screen or a workbench route, never another origin', () => {
  for (const bad of ['', '/', 'commandagi://', 'commandagi:///', 'commandagi://open', 'commandagi://open/', 'javascript:alert(1)', 'commandagi://../etc/passwd', 'commandagi://open/%2e%2e/x', `commandagi://open/${'a'.repeat(3000)}`, 'commandagi://open//evil.example', 'https://evil.example/x']) {
    const out = systemPathToHome(bad);
    assert.ok(out === '/' || out.startsWith('/?to=%2F'), `${JSON.stringify(bad).slice(0, 50)} → ${out.slice(0, 50)}`);
    if (out !== '/') assert.ok(openTarget(decodeURIComponent(out.slice('/?to='.length))), 'the workbench accepts what the phone forwards');
  }
  for (const gone of ['commandagi://../etc/passwd', `commandagi://open/${'a'.repeat(3000)}`, 'javascript:alert(1)'])
    assert.equal(systemPathToHome(gone), '/', gone.slice(0, 40));
});
