import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stamp, current } from './stamp-version.mjs';

const write = (dir, name, version) => { const f = join(dir, name); writeFileSync(f, `{\n  "name": "x",\n  "version": "${version}",\n  "description": "keeps its text — and \\"quotes\\""\n}\n`); return f; };

test('stamping sets one version in both package files and changes nothing else', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'));
  const files = [write(dir, 'a.json', '0.1.0'), write(dir, 'b.json', '0.1.0')];
  await stamp('v0.2.0-beta.3', files);
  assert.equal(await current(files), '0.2.0-beta.3');
  assert.equal(readFileSync(files[0], 'utf8'), `{\n  "name": "x",\n  "version": "0.2.0-beta.3",\n  "description": "keeps its text — and \\"quotes\\""\n}\n`);
});
test('a version that does not parse is refused before anything is written; disagreeing files are reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'));
  const files = [write(dir, 'a.json', '0.1.0'), write(dir, 'b.json', '0.3.0')];
  await assert.rejects(stamp('latest', files), /not a version/);
  assert.equal(JSON.parse(readFileSync(files[0], 'utf8')).version, '0.1.0');
  await assert.rejects(current(files), /disagree: 0\.1\.0 vs 0\.3\.0/);
});
