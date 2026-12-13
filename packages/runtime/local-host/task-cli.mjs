/**
 * `commandagi task propose | approve | decline`: a change proposal (docs/suggestions.md § change proposals) on this
 * computer, offline, with no host and no account.
 *
 *   task propose --title T [--readme FILE] <file> <edited copy> [<file> <edited copy>]… [--folder F] [--by P]
 *       writes `proposals/<T>.task.tsx` (status `proposed`, one `<change file base proposed>` per file, `base` the
 *       file's SHA-256 now) and each edited copy at `proposals/<T>/<the file's path>`, as the MCP `propose_change`
 *       does; then checks it (`commandagi check <task>`: each change's semantic diff, the checks before and after).
 *       Nothing else is touched. `--by` names who proposes (`agent:<id>` or `person:<id>`; default the person here).
 *   task update <id | address> [--status S] [--priority P] [--title T] [--folder F]
 *       the host's MCP `task_update`, as the principal COMMANDAGI_CREDENTIAL proves (a thread's hold is its credential's
 *       thread). Name the task file by its address: an id that two files declare is refused with every address.
 *   task approve <proposal.task.tsx> [--folder F]
 *       writes each edited copy over its file while every file is still its `base` (all of them or none), then writes
 *       `status: done`, `approvedBy`, `approvedAt` and `closedAt` on the task.
 *   task decline <proposal.task.tsx> [--folder F]
 *       writes `status: declined`; no file is touched.
 *
 * WHO APPROVES. Any proven principal, a person or an agent alike (owner decision 2026-10-31: a person is not
 * privileged over an agent). The record names it: the principal COMMANDAGI_CREDENTIAL proves, else the agent whose
 * shell this is (COMMANDAGI_AGENT, or the mark an agent harness puts on its shell: Claude Code CLAUDECODE, Codex
 * CODEX_SANDBOX*, Gemini CLI GEMINI_CLI), else `person:<the operating-system user>`, the same principal as the
 * workbench page at this host. At a terminal it asks them to type `approve` (or `decline`) first. A proposal that asks
 * for grants (`asks`) is approved at the page, where each grant is made; this command refuses it.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { credentialsPath, verifyCredential } from './grants.mjs';
import { importTextAt, ontologyText, readOntology } from './ontology.mjs';
import { resolveWithin } from './paths.mjs';
import { isAddress } from '../../domain/world/addresses.js';
import { PROPOSED, DECLINED, isExpired } from '../../domain/world/proposals.js';

const USAGE = 'commandagi task update <id | address> [--status S] [--priority P] [--title T] [--folder F] | task propose --title T [--readme FILE] <file> <edited copy> [<file> <edited copy>]… [--folder F] [--by P] | task approve <proposal.task.tsx> [--folder F] | task decline <proposal.task.tsx> [--folder F]';
const VALUE_FLAGS = ['--title', '--readme', '--folder', '--by', '--status', '--priority'];
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const posix = p => p.split(path.sep).join('/');
const fileName = title => String(title).replace(/[/\\]/g, '-').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 120).trim();
const slug = title => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'change';

/** The marks agent harnesses put on the shells they run commands in: [variable, the agent it names]. */
const AGENT_SHELLS = [['CLAUDECODE', 'agent:claude-code'], ['CODEX_SANDBOX', 'agent:codex'], ['CODEX_SANDBOX_NETWORK_DISABLED', 'agent:codex'], ['GEMINI_CLI', 'agent:gemini-cli']];
/** The agent whose shell this is, by its mark (`[principal, variable]`), or null. */
export function agentShell(env) {
    if (env.COMMANDAGI_AGENT)
        return [env.COMMANDAGI_AGENT, 'COMMANDAGI_AGENT'];
    const hit = AGENT_SHELLS.find(([name]) => env[name]);
    return hit ? [hit[1], hit[0]] : null;
}
const osPerson = () => {
    let name = 'local';
    try {
        name = os.userInfo().username.replace(/[^A-Za-z0-9._@-]/g, '') || 'local';
    }
    catch { /* no user name: `person:local`, as the page */ }
    return `person:${name}`;
};
/** Who proposes when `--by` names no one: the agent whose shell this is, else the person here. */
const proposer = env => agentShell(env)?.[0] ?? osPerson();

/** A terminal a person types at: stdin and stderr are a TTY. */
export const processTerminal = () => ({
    isTTY: !!(process.stdin.isTTY && process.stderr.isTTY),
    async ask(question) {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        try {
            return await rl.question(question);
        }
        finally {
            rl.close();
        }
    },
});

/**
 * Who approves or declines (the module's comment, WHO APPROVES): the principal COMMANDAGI_CREDENTIAL proves, else the
 * agent whose shell this is, else the person here. At a terminal it asks them to type `verb` first; elsewhere the act
 * stands on the principal it records.
 */
export async function approver({ verb, title, env = process.env, userDir, terminal = processTerminal() }) {
    let who = agentShell(env)?.[0] ?? osPerson();
    if (env.COMMANDAGI_CREDENTIAL)
        who = (await verifyCredential(credentialsPath(userDir), env.COMMANDAGI_CREDENTIAL.trim()).catch(e => { throw Error(`${verb}: COMMANDAGI_CREDENTIAL proves no one here (${e.message})`); })).principal;
    if (!terminal?.isTTY)
        return who;
    const typed = String(await terminal.ask(`${verb} "${title}" as ${who}? type ${verb} to ${verb} it: `) ?? '').trim();
    if (typed !== verb)
        throw Error(`not ${verb === 'approve' ? 'approved' : 'declined'}: "${verb}" was not typed`);
    return who;
}

/** A path the command line names, inside the folder → its path relative to the folder (`/`). */
async function inFolder(folder, given) {
    const rel = posix(path.relative(folder, path.resolve(folder, given)));
    if (rel.startsWith('../') || rel === '..' || path.isAbsolute(rel))
        throw Error(`${given} is outside the folder ${folder} (--folder names a folder that holds it)`);
    await resolveWithin(folder, rel);
    return rel;
}

/** A task's change refs as paths of the folder. */
function changePaths(doc, taskRel) {
    const dir = path.posix.dirname(taskRel);
    const at = ref => {
        const p = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, ref));
        if (p.startsWith('../') || /^[a-z]+:\/\//.test(ref))
            throw Error(`${ref} is not in this folder: a change of another drive is approved at the page`);
        return p;
    };
    return (doc.changes ?? []).map((c, i) => ({ n: i + 1, file: at(c.file), proposed: at(c.proposed), base: c.base }));
}

/**
 * `task update`: one `task_update` call on this computer's host, through the endpoint its `mcp.json` names, as the
 * principal `COMMANDAGI_CREDENTIAL` proves. The host's refusal (an id of several files, a task another thread holds) is
 * the error, with its words.
 */
async function update(argv, { folder, env, userDir }) {
    const id = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !VALUE_FLAGS.includes(all[i - 1]))[0];
    if (!id)
        throw Error(`name the task by its id or its file's address: ${USAGE}`);
    if (!env.COMMANDAGI_CREDENTIAL)
        throw Error('task update acts as a principal: set COMMANDAGI_CREDENTIAL (an agent turn has it)');
    const connection = JSON.parse(await readFile(path.join(userDir, 'mcp.json'), 'utf8').catch(() => { throw Error('nothing is hosting this machine: run `commandagi daemon start`'); }));
    const given = flag(argv, 'folder'), args = { id, folder: given && isAddress(given) ? given : folder };
    for (const k of ['status', 'priority', 'title'])
        if (flag(argv, k) !== undefined) args[k] = flag(argv, k);
    const res = await fetch(connection.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.COMMANDAGI_CREDENTIAL.trim()}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'task_update', arguments: args } }) });
    const body = await res.json().catch(() => ({}));
    const answer = body.result?.content?.[0]?.text ?? body.error?.message ?? `HTTP ${res.status}`;
    if (!res.ok || body.error || body.result?.isError)
        throw Error(answer);
    return JSON.parse(answer);
}

async function propose(argv, { folder, check, say, env }) {
    const title = flag(argv, 'title');
    if (!title || !fileName(title))
        throw Error(`--title names the proposal (its file is proposals/<title>.task.tsx): ${USAGE}`);
    const by = flag(argv, 'by') ?? proposer(env);
    if (!/^(agent|person):[A-Za-z0-9._@:-]+$/.test(by))
        throw Error('--by is agent:<id> or person:<id>');
    const words = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !VALUE_FLAGS.includes(all[i - 1]));
    if (!words.length || words.length % 2)
        throw Error(`name each file and its edited copy: ${USAGE}`);
    const changes = [];
    for (let i = 0; i < words.length; i += 2) {
        const file = await inFolder(folder, words[i]), copy = path.resolve(folder, words[i + 1]);
        if (!existsSync(path.join(folder, file)))
            throw Error(`${file} does not exist: a change proposal edits files that are there`);
        if (!existsSync(copy))
            throw Error(`${words[i + 1]} does not exist`);
        const base = sha256(await readFile(path.join(folder, file))), text = await readFile(copy);
        if (sha256(text) === base)
            throw Error(`${file}: ${words[i + 1]} is the file as it is; nothing would change`);
        if (changes.some(c => c.file === file))
            throw Error(`${file} is changed twice`);
        changes.push({ file, base, text });
    }
    const names = await readdir(path.join(folder, 'proposals')).catch(() => []);
    let stem = fileName(title);
    for (let i = 2; ['.task.tsx', '.md', ''].some(x => names.includes(`${stem}${x}`)); i++)
        stem = `${fileName(title)} ${i}`;
    const task = `proposals/${stem}.task.tsx`;
    const readmeText = flag(argv, 'readme') ? await readFile(path.resolve(folder, flag(argv, 'readme')), 'utf8') : null;
    for (const c of changes) {
        const to = path.join(folder, 'proposals', stem, c.file);
        await mkdir(path.dirname(to), { recursive: true });
        await writeFile(to, c.text, { flag: 'wx' });
    }
    if (readmeText !== null)
        await writeFile(path.join(folder, 'proposals', `${stem}.md`), readmeText.endsWith('\n') ? readmeText : `${readmeText}\n`, { flag: 'wx' });
    const at = Date.now();
    const doc = {
        id: `${slug(stem)}-${sha256(task).slice(0, 6)}`,
        title: String(title).trim(),
        status: PROPOSED,
        assignees: [by],
        createdBy: by.startsWith('agent:') ? 'agent' : 'person',
        ...(readmeText !== null ? { readme: `${stem}.md` } : {}),
        createdAt: at,
        updatedAt: at,
        changes: changes.map(c => ({ file: `../${c.file}`, base: c.base, proposed: `${stem}/${c.file}` })),
    };
    await writeFile(path.join(folder, task), await ontologyText(task, doc, ''), { flag: 'wx' });
    say(`task propose: ${task} (${changes.length} change(s)); nothing else is touched until a person approves`);
    // What it does and its checks before and after, as the review shows them (`commandagi check <task>`).
    const report = await check([task, '--folder', folder]);
    return { proposal: task, copies: changes.map(c => `proposals/${stem}/${c.file}`), by, report };
}

async function decide(argv, { folder, say, now = Date.now(), approve, env, userDir, terminal }) {
    const given = argv[1];
    if (!given || given.startsWith('--'))
        throw Error(USAGE);
    const rel = await inFolder(folder, given);
    // A command with no host names no address: the path is the name, and what the file imports stays in the folder.
    const file = path.join(folder, rel), imports = importTextAt(file, folder);
    const text = await readFile(file, 'utf8').catch(() => { throw Error(`${given} does not exist`); });
    const doc = await readOntology(file, text, imports);
    if (doc.status !== PROPOSED)
        throw Error(`${rel} is ${doc.status ?? 'not a proposal'}: only a proposed change is ${approve ? 'approved' : 'declined'}`);
    const by = await approver({ verb: approve ? 'approve' : 'decline', title: doc.title ?? rel, env, userDir, terminal });
    if (!approve) {
        await writeFile(file, await ontologyText(file, { ...doc, status: DECLINED, updatedAt: now }, text, imports));
        say(`task decline: ${rel} declined by ${by}; no file changed`);
        return { proposal: rel, status: DECLINED, by };
    }
    if (isExpired(doc, now))
        throw Error(`${rel} expired: it is not approved`);
    if (Array.isArray(doc.asks) && doc.asks.length)
        throw Error(`${rel} asks for grants: a person approves it at the page (the tasks app), where each grant is made`);
    const changes = changePaths(doc, rel);
    if (!changes.length)
        throw Error(`${rel} changes no file`);
    // A compare-and-set on every file before any is written: each must still be the version the edit was made from.
    const plan = [];
    for (const c of changes) {
        const now = await readFile(path.join(folder, c.file)).catch(() => null);
        const copy = await readFile(path.join(folder, c.proposed)).catch(() => null);
        plan.push({ ...c, before: now, copy, stale: !now || sha256(now) !== c.base });
    }
    const stale = plan.filter(c => c.stale), missing = plan.filter(c => !c.copy);
    if (stale.length || missing.length)
        throw Error(`${rel} is not approved: ${[...stale.map(c => `${c.file} changed since the proposal was made (it is no longer its base)`), ...missing.map(c => `the edited copy ${c.proposed} is not there`)].join('; ')}`);
    const written = [];
    try {
        for (const c of plan) {
            await writeFile(path.join(folder, c.file), c.copy);
            written.push(c);
        }
        await writeFile(file, await ontologyText(file, { ...doc, status: 'done', approvedBy: by, approvedAt: now, closedAt: now, updatedAt: now }, text, imports));
    }
    catch (e) {
        // All or nothing: a file written for an approval that was not recorded is put back.
        for (const c of written)
            await writeFile(path.join(folder, c.file), c.before).catch(() => { });
        throw e;
    }
    say(`task approve: ${rel} approved by ${by}; ${plan.length} file(s) changed (${plan.map(c => c.file).join(', ')})`);
    return { proposal: rel, status: 'done', approvedBy: by, approvedAt: now, files: plan.map(c => c.file) };
}

/** The command. `check(argv)` is `commandagi check` (./check-cli.mjs) → its report. */
export async function taskCli(argv, { write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), say = l => process.stderr.write(l + '\n'), check, env = process.env, userDir = env.COMMANDAGI_USER_DIR ?? path.join(os.homedir(), '.commandagi'), terminal = processTerminal() } = {}) {
    const folder = path.resolve(flag(argv, 'folder') ?? process.cwd());
    const sub = argv[0];
    if (argv.includes('--help') || argv.includes('-h') || !sub || sub === 'help') {
        process.stdout.write(`${USAGE}\n`);
        return null;
    }
    let out;
    if (sub === 'propose') {
        // From the terminal, the check prints its own compact report; a caller in code gets the whole report.
        const terminal = !check;
        const run = check ?? (async a => { const { check: c } = await import('./check-cli.mjs'); return c(a, null, { say }); });
        out = await propose(argv, { folder, say, check: run, env });
        if (terminal)
            return out;
    }
    else if (sub === 'update')
        out = await update(argv, { folder, env, userDir });
    else if (sub === 'approve' || sub === 'decline')
        out = await decide(argv, { folder, say, approve: sub === 'approve', env, userDir, terminal });
    else
        throw Error(`unknown command: task ${sub} (task update | propose | approve | decline)\n${USAGE}`);
    write(out);
    return out;
}
