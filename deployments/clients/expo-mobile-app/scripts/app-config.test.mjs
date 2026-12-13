// node --test scripts/app-config.test.mjs — what the app's configuration amounts to after expo's prebuild plugins run.
// `expo config --type introspect` runs the same resolver `expo prebuild` uses (and the one withLocales.test.mjs reads),
// so a claim made here is a claim about the built app, not about the words in app.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { APP_LINK_HOSTS } from '../src/workbench/deeplink.ts';

const app = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(execFileSync('npx', ['expo', 'config', '--type', 'introspect', '--json'], { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }));
const mods = config._internal.modResults;
const androidStrings = mods.android.strings.resources.string;

test('the phone follows the system appearance, because expo-system-ui writes the setting Android reads', () => {
    // SDK 52 ignores `userInterfaceStyle` on Android without expo-system-ui: the package's prebuild plugin is the one
    // that writes `expo_system_ui_user_interface_style`, and a project without it only gets prebuild's warning. So
    // dropping the dependency would silently pin the app to one appearance — this reads the string back.
    assert.equal(config.userInterfaceStyle, 'automatic');
    const written = androidStrings.filter(s => s.$.name === 'expo_system_ui_user_interface_style').map(s => s._);
    assert.deepEqual(written, ['automatic']);
    // The key names a package the app must declare: without it prebuild warns and the string above is never written.
    assert.ok(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).dependencies['expo-system-ui'], 'app.json sets userInterfaceStyle: automatic, so expo-system-ui is a dependency');
    // iOS takes the appearance from the root view's background, whose colour the same package writes.
    assert.equal(typeof mods.ios.infoPlist.RCTRootViewBackgroundColor, 'number');
});

test('the app claims https links on the hosts whose association files the sites serve, and only there', () => {
    const siteFiles = ['commandagi.site.json', 'app.site.json'].map(f => JSON.parse(readFileSync(new URL(`../../../../sites/${f}`, import.meta.url), 'utf8')));
    const eas = JSON.parse(readFileSync(new URL('../eas.json', import.meta.url), 'utf8'));
    const hosts = siteFiles.flatMap(s => s.hosts.production);
    assert.deepEqual([...APP_LINK_HOSTS], hosts, 'the shell claims what the sites serve and nothing else');

    // iOS: expo writes app.json's associatedDomains into the entitlement the app is built with.
    assert.deepEqual(mods.ios.entitlements['com.apple.developer.associated-domains'], hosts.map(h => `applinks:${h}`));

    // Android: one verified VIEW filter over https on those hosts. Without autoVerify Android never reads
    // assetlinks.json, and the link opens the browser.
    const filters = mods.android.manifest.manifest.application[0].activity[0]['intent-filter'].filter(f => JSON.stringify(f.data ?? []).includes('https'));
    assert.equal(filters.length, 1);
    const [filter] = filters;
    assert.equal(filter.$['android:autoVerify'], 'true');
    assert.deepEqual(filter.data.map(d => [d.$['android:scheme'], d.$['android:host'], d.$['android:path']]), hosts.map(h => ['https', h, '/']), 'the workbench address only: a marketing page stays a web page');
    assert.deepEqual(filter.category.map(c => c.$['android:name']).sort(), ['android.intent.category.BROWSABLE', 'android.intent.category.DEFAULT']);

    // Both the marketing and app sites write the two association files (sites/build/build.mjs) for this app: same bundle ids.
    for (const site of siteFiles) {
        assert.equal(site.appLinks.ios.appId, `${eas.submit.production.ios.appleTeamId}.${config.ios.bundleIdentifier}`, site.id);
        assert.equal(site.appLinks.android.package, config.android.package, site.id);
    }
});
