// node --test plugins/withLocales.test.mjs — the languages the OS sees, as expo's own config resolver writes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SHELL_LOCALES } from '../../../../scripts/workbench/i18n.mjs';

const app = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(execFileSync('npx', ['expo', 'config', '--type', 'introspect', '--json'], { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }));

test('iOS and Android list the workbench locales', () => {
    const want = ['en', ...SHELL_LOCALES];
    assert.deepEqual(config._internal.modResults.ios.infoPlist.CFBundleLocalizations, want);
    const application = config._internal.modResults.android.manifest.manifest.application[0].$;
    assert.equal(application['android:localeConfig'], '@xml/locales_config');
    assert.equal(application['android:supportsRtl'], 'true');
});

test('every locale words every permission prompt the app asks, or iOS shows that prompt in English', () => {
    const prompts = Object.keys(config.ios.infoPlist).filter(k => /^NS\w+UsageDescription$/.test(k)).sort();
    assert.ok(prompts.length > 5);
    for (const locale of SHELL_LOCALES) {
        const strings = JSON.parse(fs.readFileSync(new URL(`../locales/${locale}.json`, import.meta.url), 'utf8'));
        assert.deepEqual(Object.keys(strings).filter(k => k.endsWith('UsageDescription')).sort(), prompts, locale);
        for (const k of prompts) assert.notEqual(strings[k], config.ios.infoPlist[k], `${locale} ${k} is English`);
    }
});
