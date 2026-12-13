// node --test plugins/withPlayManifest.test.mjs — the app manifest that expo's own config resolver writes, per build.
// The merged manifest of a built bundle is checked with bundletool (docs/releases.md § phone app).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const SERVICES = ['com.commandagi.a11y.CommandagiA11yService', 'com.commandagi.sensors.ScreenCaptureService'];
const PERMISSION = 'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION';

function manifest(distribution) {
    const env = { ...process.env, COMMANDAGI_DISTRIBUTION: distribution ?? '' };
    const out = execFileSync('npx', ['expo', 'config', '--type', 'introspect', '--json'], { cwd: app, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
    return JSON.parse(out)._internal.modResults.android.manifest.manifest;
}
const removed = (entries = []) => entries.filter(e => e.$['tools:node'] === 'remove').map(e => e.$['android:name']);

test('the Play build removes both reviewed services and the media-projection permission', () => {
    const m = manifest('play');
    assert.equal(m.$['xmlns:tools'], 'http://schemas.android.com/tools');
    assert.deepEqual(removed(m.application[0].service).sort(), [...SERVICES].sort());
    assert.deepEqual(removed(m['uses-permission']), [PERMISSION]);
});

test('a build that is not for Play keeps both services', () => {
    const m = manifest(null);
    assert.deepEqual(removed(m.application?.[0]?.service), []);
    assert.deepEqual(removed(m['uses-permission']), []);
});
