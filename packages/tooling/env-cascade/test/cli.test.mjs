// The command over a repository of its own: one env file per tier, a Worker addressed by name, world hosts that hold
// nothing, a GitHub repository's own secrets, a registry of accounts. wrangler and gh are stand-ins (the third-party
// edge): they answer the live names from the environment and log every other call. Every case also checks that no
// value is ever printed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// The built command when it exists (what npm ships), else the source: the same code either way.
const BIN = process.env.SECRETS_BIN ?? join(here, '../src/bin.mjs');

const ROUTING = `
export default {
    root: 'cloud',
    rootEnv: 'FIXTURE_ENV_ROOT',
    registry: 'infra/services/accounts.csv',
    store: 'computerworld',
    workers: {
        computerworld: {
            dir: 'cloud', target: 'name', declares: 'src/env.d.ts', localFile: 'cloud/.dev.vars', required: true,
            files: { local: ['.env.local'], dev: ['.env.dev'], prod: ['.env.prod'] },
            envs: { dev: { script: 'computerworld-dev' }, prod: { script: 'computerworld' } },
        },
        office: { dir: 'cloud', target: 'name', files: { local: [], dev: [], prod: [] }, envs: { dev: { script: 'office-dev' }, prod: { script: 'office' } } },
    },
    github: { envs: { repo: null }, files: { repo: ['../.env.gh'] } },
    check: (store, { env }) => Object.values(store.accounts.stripe ?? []).some((a) => env !== 'prod' && String(a.fields.SECRET_KEY).startsWith('sk_live_')) ? [env + ' has a live-mode Stripe key'] : [],
    rename: { examples: false },
};
`;

function fixture() {
    const repo = mkdtempSync(join(tmpdir(), 'secrets-cli-'));
    const files = {
        'secrets.routing.mjs': ROUTING,
        'cloud/src/env.d.ts': 'export interface Env {\n    ADMIN_TOKEN: string;\n    PENDING_ONE?: string;\n    [account: `SVC__STRIPE__${string}`]: string;\n    DB: D1Database;\n}\n',
        'cloud/.env.dev': 'ADMIN_TOKEN=admin-value-1\nSVC__STRIPE__MAIN__SECRET_KEY=sk_test_value-2\nNOBODY_READS=unread-value-3\nPENDING_ONE=\n',
        'cloud/.env.prod': 'ADMIN_TOKEN=admin-value-4\nSVC__STRIPE__MAIN__SECRET_KEY=sk_live_value-5\n',
        'cloud/.env.example': 'ADMIN_TOKEN=\n',
        '.env.gh': 'NPM_TOKEN=npm-value-6\nLEFT_EMPTY=\n',
        'infra/services/accounts.csv': 'service,account,priority,purposes,entity,limits,enabled,note\nstripe,main,0,,,,true,\n',
    };
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(repo, rel)), { recursive: true });
        writeFileSync(join(repo, rel), text);
    }
    // The stand-in wrangler is the Worker folder's own binary, as an install puts it there.
    const stand = (name, list) => `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('list')) { const at = args.indexOf('--name'); process.stdout.write(JSON.stringify((JSON.parse(process.env.${list})[at < 0 ? 'gh' : args[at + 1]] ?? []).map((name) => ({ name })))); return; }
const file = args.find((a) => a.endsWith('.json'));
fs.appendFileSync(process.env.FAKE_CALLS, '${name} ' + args.map((a) => a === file ? '<file:' + Object.keys(JSON.parse(fs.readFileSync(a, 'utf8'))).join(',') + '>' : a).join(' ') + '\\n');
`;
    mkdirSync(join(repo, 'cloud/node_modules/.bin'), { recursive: true });
    writeFileSync(join(repo, 'cloud/node_modules/.bin/wrangler'), stand('wrangler', 'FAKE_LIVE'));
    chmodSync(join(repo, 'cloud/node_modules/.bin/wrangler'), 0o755);
    const bin = join(repo, '.bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), stand('gh', 'FAKE_LIVE'));
    chmodSync(join(bin, 'gh'), 0o755);
    const calls = join(repo, 'calls.txt');
    const run = (args, live = {}, cwd = repo) => {
        writeFileSync(calls, '');
        const r = spawnSync(process.execPath, [BIN, ...args], {
            cwd, encoding: 'utf8',
            env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_CALLS: calls, FAKE_LIVE: JSON.stringify(live), FIXTURE_ENV_ROOT: '' },
        });
        const out = r.stdout + r.stderr;
        assert.doesNotMatch(out, /value-\d/, `a value was printed:\n${out}`);
        return { ...r, out, calls: readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) };
    };
    return { repo, run, done: () => rmSync(repo, { recursive: true, force: true }) };
}

test('push is a dry run unless --apply: names, accounts and what no code reads, and nothing sent', () => {
    const f = fixture();
    try {
        const dry = f.run(['push', 'dev']);
        assert.equal(dry.status, 0, dry.out);
        assert.match(dry.out, /computerworld\/dev {2}⟵ {2}\.env\.dev/);
        assert.match(dry.out, /2 value\(s\): ADMIN_TOKEN, SVC__STRIPE__MAIN/);
        assert.match(dry.out, /not sent \(no computerworld code declares them\): NOBODY_READS/);
        assert.match(dry.out, /service accounts: stripe \(main\)/);
        assert.match(dry.out, /dry run/);
        assert.deepEqual(dry.calls, []);
        // From a folder below the routing file, the same routing is found.
        assert.equal(f.run(['push', 'dev'], {}, join(f.repo, 'cloud/src')).status, 0);
    } finally {
        f.done();
    }
});

test('--apply sends one bulk by the script name, as a file of names; a withdrawal deletes only a name the store does not receive', () => {
    const f = fixture();
    try {
        const sent = f.run(['push', 'computerworld', 'dev', '--apply', '--withdraw', 'OLD_NAME'], { 'computerworld-dev': ['OLD_NAME', 'ADMIN_TOKEN'] });
        assert.equal(sent.status, 0, sent.out);
        assert.deepEqual(sent.calls, ['wrangler secret delete OLD_NAME --name computerworld-dev', 'wrangler secret bulk <file:ADMIN_TOKEN,SVC__STRIPE__MAIN> --name computerworld-dev']);
        const kept = f.run(['push', 'dev', '--apply', '--withdraw', 'ADMIN_TOKEN']);
        assert.equal(kept.status, 1);
        assert.match(kept.out, /refused: the cascade still names ADMIN_TOKEN/);
        assert.deepEqual(kept.calls, []);
    } finally {
        f.done();
    }
});

test('the routing refuses a store before anything is sent, and a checkout without the tier file is refused', () => {
    const f = fixture();
    try {
        writeFileSync(join(f.repo, 'cloud/.env.dev'), 'SVC__STRIPE__MAIN__SECRET_KEY=sk_live_value-7\n');
        const live = f.run(['push', 'dev', '--apply']);
        assert.equal(live.status, 1);
        assert.match(live.out, /refused: dev has a live-mode Stripe key/);
        assert.deepEqual(live.calls, []);
        rmSync(join(f.repo, 'cloud/.env.dev'));
        const missing = f.run(['push', 'dev']);
        assert.equal(missing.status, 1);
        assert.match(missing.out, /refused: \.env\.dev not in/);
    } finally {
        f.done();
    }
});

test('drift: by name per store; a world host holds nothing; --allow-unpushed and --withdrawing for a deploy', () => {
    const f = fixture();
    try {
        const clean = { 'computerworld-dev': ['ADMIN_TOKEN', 'SVC__STRIPE__MAIN', 'PENDING_ONE'], computerworld: ['ADMIN_TOKEN', 'SVC__STRIPE__MAIN'], 'office-dev': [], office: [], gh: ['NPM_TOKEN', 'LEFT_EMPTY'] };
        const ok = f.run(['drift'], clean);
        assert.equal(ok.status, 0, ok.out);
        assert.match(ok.out, /pending .*PENDING_ONE/);
        assert.match(ok.out, /no secret drift/);
        const bad = f.run(['drift', 'dev'], { ...clean, 'computerworld-dev': ['ADMIN_TOKEN', 'NOBODY_READS', 'LOST'], 'office-dev': ['STRAY'] });
        assert.equal(bad.status, 1);
        assert.match(bad.out, /computerworld-dev.*\n(.*\n)*? {4}UNTRACKED .*: LOST/);
        assert.match(bad.out, /UNREAD .*: NOBODY_READS/);
        assert.match(bad.out, /UNPUSHED .*: SVC__STRIPE__MAIN/);
        assert.match(bad.out, /office-dev.*\n {4}UNTRACKED .*: STRAY/);
        assert.doesNotMatch(bad.out, /computerworld {2,}/, 'dev only');
        const deploy = f.run(['drift', 'dev', '--allow-unpushed', '--withdrawing', 'LOST'], { ...clean, 'computerworld-dev': ['ADMIN_TOKEN', 'LOST'] });
        assert.equal(deploy.status, 0, deploy.out);
        assert.match(deploy.out, /withdrawing \(after the push\): LOST/);
    } finally {
        f.done();
    }
});

test("a repository's own GitHub secrets: no --env, empty lines left alone", () => {
    const f = fixture();
    try {
        const dry = f.run(['push', 'gh', 'repo']);
        assert.equal(dry.status, 0, dry.out);
        assert.match(dry.out, /gh secret set NPM_TOKEN$/m);
        assert.doesNotMatch(dry.out, /LEFT_EMPTY/);
        const sent = f.run(['push', 'gh', 'repo', '--apply']);
        assert.deepEqual(sent.calls, ['gh secret set NPM_TOKEN']);
    } finally {
        f.done();
    }
});

test('rename over the tier files: a dry run names the lines, --apply renames them byte for byte, an example file is code', () => {
    const f = fixture();
    try {
        writeFileSync(join(f.repo, 'map.txt'), 'ADMIN_TOKEN=OPERATOR_TOKEN\n');
        const dry = f.run(['rename', 'map.txt']);
        assert.equal(dry.status, 0, dry.out);
        assert.match(dry.out, /\.env\.dev\n {2}line 1: ADMIN_TOKEN → OPERATOR_TOKEN/);
        assert.match(dry.out, /2 line\(s\) would be renamed/);
        assert.equal(f.run(['rename', 'map.txt', '--apply']).status, 0);
        assert.match(readFileSync(join(f.repo, 'cloud/.env.prod'), 'utf8'), /^OPERATOR_TOKEN=admin-value-4$/m);
        assert.match(readFileSync(join(f.repo, 'cloud/.env.example'), 'utf8'), /^ADMIN_TOKEN=$/m);
    } finally {
        f.done();
    }
});
