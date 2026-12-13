/**
 * scripts/fpm/fpm builds the .deb on a host where electron-builder's own (i386) fpm cannot run: given the options
 * electron-builder passes, the package has fpm's control fields, the files at their destinations and the maintainer
 * scripts. Skipped where dpkg-deb is not installed.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fpm = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fpm', 'fpm');
const hasDpkg = spawnSync('dpkg-deb', ['--version']).status === 0;

test('fpm (dpkg-deb): a deb with the control fields, files and scripts electron-builder asks for', { skip: !hasDpkg && 'dpkg-deb is not installed' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fpm-test-'));
    try {
        mkdirSync(path.join(dir, 'app'));
        writeFileSync(path.join(dir, 'app', 'commandagi'), '#!/bin/sh\n');
        writeFileSync(path.join(dir, 'icon.png'), 'png');
        writeFileSync(path.join(dir, 'after-install'), '#!/bin/bash\nln -sf /opt/CommandAGI/commandagi /usr/bin/commandagi\n');
        writeFileSync(path.join(dir, 'after-remove'), '#!/bin/bash\nrm -f /usr/bin/commandagi\n');
        const out = path.join(dir, 'commandagi-0.1.0-linux-arm64.deb');
        const r = spawnSync(process.execPath, [fpm, '-s', 'dir', '--force', '-t', 'deb', '-d', 'libgtk-3-0', '-d', 'libnss3', '--deb-recommends', 'libappindicator3-1', '--deb-compression', 'xz', '--architecture', 'arm64',
            '--after-install', path.join(dir, 'after-install'), '--after-remove', path.join(dir, 'after-remove'), '--description', '\n CommandAGI desktop app.\n The workbench in a window.', '--version', '0.1.0',
            '--package', out, '--name', 'CommandAGI', '--maintainer', 'M <m@example.com>', '--url', 'https://commandagi.com', '--vendor', 'V', '--deb-priority', 'optional',
            `${path.join(dir, 'app')}/=/opt/CommandAGI`, `${path.join(dir, 'icon.png')}=/usr/share/icons/hicolor/1024x1024/apps/commandagi.png`], { encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        const field = f => spawnSync('dpkg-deb', ['-f', out, f], { encoding: 'utf8' }).stdout.trim();
        assert.equal(field('Package'), 'commandagi', 'lower-cased, as fpm does');
        assert.equal(field('Version'), '0.1.0');
        assert.equal(field('Architecture'), 'arm64');
        assert.equal(field('Depends'), 'libgtk-3-0, libnss3');
        assert.equal(field('Recommends'), 'libappindicator3-1');
        assert.match(field('Description'), /^CommandAGI desktop app\.\n The workbench in a window\.$/);
        const files = spawnSync('dpkg-deb', ['-c', out], { encoding: 'utf8' }).stdout;
        assert.match(files, /root\/root .* \.\/opt\/CommandAGI\/commandagi\n/);
        assert.match(files, /\.\/usr\/share\/icons\/hicolor\/1024x1024\/apps\/commandagi\.png/);
        const control = spawnSync('dpkg-deb', ['-I', out], { encoding: 'utf8' }).stdout;
        assert.match(control, /postinst/);
        assert.match(control, /postrm/);
        const bad = spawnSync(process.execPath, [fpm, '-s', 'dir', '-t', 'rpm', '--name', 'x', '--version', '1', '--package', out, '--architecture', 'arm64'], { encoding: 'utf8' });
        assert.notEqual(bad.status, 0);
        assert.match(bad.stderr, /only -s dir -t deb/);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
