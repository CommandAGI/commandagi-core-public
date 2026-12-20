/**
 * The agent CLIs on this computer (docs/agent-clis.md; the catalog and everything pure: domain/world/agent-clis.js):
 * Claude Code, Codex CLI and Gemini CLI, signed in with the person's own subscriptions, driven from CommandAGI as
 * agents. Old commandagi's `interactive-cli` kernel (a coding CLI supervised as a subprocess, turns piped in, output
 * read back) and jterm's sidebar agent (the MCP server told to each CLI for its own run only), on this host:
 *
 *   detect      which CLIs are installed (PATH and the usual install folders), their version, and whether they are
 *               signed in — by the CLI's own status command (`claude auth status`, `codex login status`) or, for
 *               Gemini, whether its sign-in files exist. No token, credential file or key is read, but the credential
 *               files of a sign-in kept in the account, restored before a turn and written back after
 *               (./agent-sign-ins.mjs).
 *   threads     a conversation with one is a thread: a run (kind thread, `agent: { route }` in run.json) of a file
 *               (`of`: a world, a 3D document, a script …; or of nothing). The run is written beside the file (its
 *               folder's runs/), or in the call's folder when this host cannot write there (docs/addresses.md); its CLI
 *               starts in the file's folder, and the thread is named by its run's address — the person's words and the agent's replies in streams/chat@<host>/,
 *               each turn in streams/agent-<cli>@<host>/ (format agent-turns): the prompt recorded with the principal that
 *               sent it BEFORE the CLI starts, then what the CLI reported (session, tool calls and results, usage, the
 *               plan's limits), then the outcome: done, failed, stopped or unknown (it ended without saying). A person's
 *               start of a physical thread of a physical world (`reality: physical`, said explicitly) grants the agent
 *               standing control of the world's units until it closes (threads.agentControl, as the page does for its
 *               threads); any other thread grants nothing.
 *   instances   the agents a host runs on a CLI: each CLI's base instance (agent:claude-code@<host>) and every fork of
 *               one along the search path of the thread's folder (`agents/<folder>/agent.tsx`: its parent, name, model
 *               and instructions), each its own principal agent:<folder>@<host> (instancePrincipal). Several instances
 *               of one CLI may run here, each on its own model and sign-in.
 *   sign-ins    an instance runs on the sign-in `agents.signIns` binds it to (user level: instance → name): the CLI's
 *               own config folder for that account under this host's state (./agent-sign-ins.mjs), passed as its home
 *               (CLAUDE_CONFIG_DIR, CODEX_HOME, Gemini's HOME); unbound, on the CLI's default home. The host asks the
 *               CLI's own status command with that home. A sign-in kept in the account (`agents.accountSignIns`) is
 *               leased for each turn: its credential files restored first, what the CLI refreshed written back after.
 *   members     a thread's agent members (members.jsonl) work its mounted tasks in parallel (./thread-tasks.mjs);
 *               `start({ members, mount })`, `join`, `leave`.
 *   principals  each instance acts as agent:<instance>@<host>. For each run of a CLI — a turn, or a terminal
 *               session — the host mints a credential held only in this process's memory (verify()), written for the
 *               relay to a file only this user can read (0600, in a 0700 folder) and removed, with the credential
 *               forgotten, when the run ends. It never goes on a command line, in a setting, a world or a record.
 *   mode        what the CLI's own tools (the agent's scripts) may do follows its principal's grants (permissionMode):
 *               a files grant on the folder's `.` lets it edit there, in the CLI's own sandbox; `agents.sandbox: "off"`
 *               (the account's levels only) or `--no-sandbox` at a thread's start turns that sandbox and its approvals
 *               off as well. Without a grant it reads. CommandAGI's tools act under their own grants regardless.
 *   API routes  an instance whose model names an API route (`openrouter/deepseek/deepseek-v4.1-flash-1017`;
 *               agent-clis.js apiRouteOf) runs its CLI on that provider's endpoint: no sign-in, its own CLI home under
 *               the user level (agent-routes/<instance>/), the key of one of the person's service accounts
 *               (`openrouter.API_KEY`, this host's secret store or environment) in the child's environment only. The
 *               usage policy and the plan windows do not hold for it; each turn's tokens are priced at the route's
 *               list prices (a public model list, or its table) at the moment they settled, and recorded with the
 *               usage, so GET /agents/cost counts its spend.
 *   routing     `auto` picks the instance for each turn by `agents.route` and `agents.routing` (prefer the sign-in
 *               with room left, by the limits each sign-in last reported; never another consumer sign-in of the same
 *               provider to get past a limit: chooseCli); an agent that takes over a thread is handed the conversation.
 *   usage       `agents.usagePolicy` caps each sign-in's use of its plan: before any turn (routed, asked by name, or a
 *               member's in the task loop) the host asks a capped sign-in's CLI for its usage when its reading is stale
 *               (no turn spent), and a sign-in at or over its cap gets no turn; the decision and its reading are a
 *               `policy` event of the instance's stream (usageVerdict, docs/agent-clis.md § the usage policy).
 *   programs    a thread's agent may also be a harness this process runs itself: a single-task model (the System One
 *               family, ./system-one.mjs, docs/system-one.md). Its turn is recorded in streams/agent-<harness>@<host>/ the same way
 *               (the prompt before it decides, each step, each tool call and model call before it is made, then the
 *               outcome).
 *   digest      a CLI that joins a thread too long to hand over whole gets a digest of its older messages from a
 *               summarize model, when the account's setting `agents.handoverDigest` names one (docs/system-one.md).
 *   home        a thread begun here is opened here (its effects stream says so); a turn is a model effect of the
 *               thread and runs at its home only: the message is recorded where it was said, the turn is asked for
 *               (an intent), and the home records the command before the CLI starts and the outcome after it
 *               (./home.mjs, docs/sync.md § rule 3). A turn asked here of a thread whose home is elsewhere is refused
 *               (409) with where the home is.
 *
 * Nothing here retries a turn: a turn that fails or ends unknown stays so; a new prompt is a new turn. stop() is
 * safing (SIGINT, then SIGTERM), recorded before it is sent.
 */
import { spawn } from 'node:child_process';
import { appendFile, readFile, writeFile, mkdir, rm, rename, readdir, chmod, stat, open as openFile } from 'node:fs/promises';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { lastRefusals, providerRefusal, refusalEvent, refusalLive, AGENT_CLIS, CLI_IDS, ROUTES, INSTANCE_ID, SANDBOXES, agentPrincipal, instancePrincipal, hostSlug, cliOf, cliOfHarness, cliModel, cliEffort, signInEnv, signInKind, signInKey, parseSignIn, permissionMode, launchPlan, contextPrompt, contextualPrompt, handoverPrompt, handoverSplit, streamReader, transcriptReader, codexSession, codexSessionFile, codexSessionTail, finalText, chooseCli, usageProbe, usageReading, usageCaps, READING_MAX_AGE_MS, usageAllows, policyName, policyEvent, agentStream, promptCommand, programPrompt, stopCommand, turnEvent, machineTarget, turnOutcome, signInEvent, expiredSession, foldTurns, lastSession, lastLimits, mergeLimit, shellLine, apiRouteOf, routeLaunch, routePriceRow, API_ROUTES } from '../../domain/world/agent-clis.js';
import { signInFolder, signInExists, listSignIns, createSignInSync, describeLockHolder, accountSignInsClient, accountSignInName, recoverFromHistory, runOnce, processLives } from './agent-sign-ins.mjs';
import { readOntology, ontologyText, declaredIn, importTextOn, ontologyFormatOf } from './ontology.mjs';
import { createGuard } from './outreach-guard.mjs';
import { createHostTaskLoops, hostMountedView, mountsOf, syncedCopy, taskFileById, taskLoopPrincipal } from './task-loop.mjs';
import { createAgentSupervisor } from './agent-supervisor.mjs';
import { createThreadTasks, mountOf } from './thread-tasks.mjs';
import { createRouting } from './agent-routing.mjs';
import { ratingRecord, ratingsOfAttempt, ownerRating, RATING_SOURCES } from '../../domain/world/agent-routing.js';
import { tasksStream, tasksEvent } from '../../domain/world/thread-tasks.js';
import { attemptsOf as costAttempts, turnsOf as costTurns, memberCosts, catalogCostUsd } from '../../domain/world/agent-cost.js';
import { REPORT_DAYS, reportRowsOf } from '../../domain/world/agent-cost-report.js';
import { repoOf, gateReader } from './task-gates.mjs';
import { createSystemOne, createSystemOneAgents, digestConversation } from './system-one.mjs';
import { createRealtimeHost } from './realtime.mjs';
import { secretsPath, accountsHeld, heldAccountField } from './secrets.mjs';
import { messagesChat } from './model-agent.mjs';
import { modelById, SystemOneError } from '../../domain/world/system-one.js';
import { timingChannelOf } from '../../domain/world/bytes.js';
import { SOUND_FORMAT } from '../../domain/world/realtime.js';
import { isWorld } from '../../domain/world/catalogs.js';
import { validateRunOf, validateRun, openStream, closeStream, rejoinStream, validateStream, streamPaths, membersPath, stamp, parseRecords, titleFromWords } from '../../domain/world/streams.js';
import { CHAT, message, messages, parseMembers, membersAt, membershipsOf, parseMemberRef, SEAT_ROLES, OBSERVER_PRIVILEGES } from '../../domain/world/runs.js';
import { readGrants, addGrant, revokeThreadGrants, threadsWithGrants, authorizeOutreach } from './grants.mjs';
import { loadConnectors } from './connectors.mjs';
import { CONNECTOR_KINDS } from '../../domain/world/connected-apps.js';
import { connectionRefOf, sourcesSection, sourcesRecord } from '../../domain/world/thread-sources.js';
import { questionsContext } from '../../domain/world/annotations.js';
import { withFileLock, versionAt } from './versions.mjs';
import { appendStrand, appendMemberLine, readStream } from './strands.mjs';
import { readRunQuestions } from './questions.mjs';
import { createQuestionTurnQueue } from './question-turns.mjs';
import { createHome, homeState } from './home.mjs';
import { which } from './drivers/exec.mjs';
import { agentConfinement, openNetwork, personStartup } from './agent-sandbox.mjs';
import { createStartupGuard } from './startup-guard.mjs';
import { runRecordWritten } from './run-records.mjs';
import { recordWrite, writeTarget, writeExpectedFile } from './write.mjs';
import { trashStamp, TRASH_DIR, intentFor, effectDecision } from '../../domain/world/sync.js';
import { doorFile } from './agent-door.mjs';
import { createAuthorityFiles } from './authority-files.mjs';
import { createAgentWrites, AGENT_WROTE } from './agent-writes.mjs';
import { folderOf, nameOf, within, resolveRef, parseAddress, isAddress, GLOBAL } from '../../domain/world/addresses.js';

const json = x => JSON.stringify(x, null, 2) + '\n';
const sha = text => createHash('sha256').update(text).digest('hex');
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const THREAD_GRANT_HOURS = 24;
const TERMINAL_HOURS = 12;
/** How often the host looks for the launchers of its terminals' sessions: one that was killed reports nothing. */
const LAUNCHER_POLL_MS = 5000;
const DETECT_TTL_MS = 60000;
/** How long a check of a sign-in waits for this host's turn on it before answering from the last reading. */
const DETECT_IDLE_MS = 2000;
/** How long a turn waits for another process's hold of its sign-in: a terminal may stay open for hours. */
const SIGN_IN_WAIT_MS = 10 * 60_000;
/** How long the platform's model catalog read for pricing is kept: prices change by migration, not by the minute. */
const CATALOG_MS = 10 * 60_000;
/** The host's own folder of each run's private files (a turn's MCP credential), under the user level: never listed, served or synced. */
export const AGENT_TURNS = 'agent-turns';
/**
 * The platform's own key never reaches a CLI (as pty-shell keeps it from a terminal). A CLI this host launches carries
 * COMMANDAGI_AGENT (its principal): a command names it as the principal that acted (`commandagi task approve`), and a
 * command that would use the person's host token refuses it.
 */
const WITHHELD_ENV = ['COMMANDAGI_API_KEY', 'COMMANDAGI_TOKEN', 'COMMANDAGI_CONTROL_URL', 'COMMANDAGI_CREDENTIAL'];
/** Where CLIs are installed that a GUI app's PATH often lacks (a desktop app does not read the shell's rc files). */
const extraBins = home => [path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.volta', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin'];

/**
 * `dirs`: { user } — the user level; `here` (./here.mjs) the folder a call is about; `files` (./catalog.mjs) worlds by
 * address and where a run goes; `settings()` → the merged settings (agents.*, threads.agentControl) from the levels
 * a folder may not set authority in; `localAccount()` → the account acting for the person at this computer (grants it
 * makes for a thread name it); `relayPath`: the stdio MCP relay a CLI starts (mcp-relay.mjs); `models`: the
 * single-task models this host can call (./system-one.mjs). `spawnImpl`, `find`, `env`, `now` and `home` are
 * injectable so tests run fake CLIs; `routeBases` ({ <route>: { anthropic?, responses?, prices? } }) puts an API
 * route's endpoints elsewhere (a test's stand-in of the provider).
 */
export function createAgentClis({ dirs, here, files, hostName = os.hostname(), grantsFile, relayPath, nodePath = process.execPath, settings = async () => ({ get: () => undefined }), localAccount = () => 'account:local', egress = async () => null, tools = async () => ({ isError: true, content: [{ type: 'text', text: 'this host gave its agents no tools' }] }), spawnImpl = spawn, find = which, env = process.env, home = os.homedir(), now = () => Date.now(), log = () => { }, models = createSystemOne({ userDir: dirs.user, env }) , seal = null, homeWriter = null, control = null, watches = null, realtime: realtimeOptions = {}, threadTasks: threadTasksOptions = {}, accountCredential = async () => ({ api: null, apiKey: null }), outboundGuard = createGuard({ dirs, now }), fetch: doFetch = globalThis.fetch, routeBases = {}, pushPost = null, confinement = agentConfinement({ userDir: dirs.user }), lookup = undefined, hostPort = () => null, signInWaitMs = SIGN_IN_WAIT_MS, authority = createAuthorityFiles({ files, here, grantsFile, home }), agentWrites = createAgentWrites({ userDir: dirs.user }), recordFolders = async () => [] }) {
    const iso = () => new Date(now()).toISOString();
    const files_ = files;
    // The harnesses this process runs itself as agents (no subprocess): the System One family (one single-task model each).
    const families = [createSystemOneAgents({ files, hostName, tools, models })];
    const programs = {
        ids: families.flatMap(f => f.ids), list: () => families.flatMap(f => f.list()),
        listed: async () => (await Promise.all(families.map(f => (f.listed ? f.listed() : f.list())))).flat(),
        // The harnesses along a folder's search path, as `GET /agents` lists them.
        listedAt: async folder => (await Promise.all(families.map(async f => (f.listedAt ? await f.listedAt(folder) : f.listed ? await f.listed() : f.list())))).flat(),
        of: id => families.find(f => f.ids.includes(id)), principal: id => families.find(f => f.ids.includes(id)).principal(id),
    };
    const isProgram = id => programs.ids.includes(id);
    // Realtime agents (./realtime.mjs, docs/realtime-agents.md): a session engine per thread, live media and typed turns.
    const realtime = createRealtimeHost({ hostName, tools, voiceOf: async () => { const s = await settings(); return s.origin('agent.voice') === 'default' ? null : s.get('agent.voice'); }, control, secretsFile: secretsPath(dirs.user), env, now, log, ...realtimeOptions, thread: { readRun: ref => readRun(ref), say: (run, from, text) => say(run, from, text), bind: (run, channel, opts) => bind(run, channel, opts), unbind: (run, channel) => unbind(run, channel), sound: (run, channel, bytes, t) => sound(run, channel, bytes, t), record: (run, channel, r) => record(run, channel, r), chatOf: run => chatOf(run), workFolder: run => workFolder(run), ofAddress: run => { try { return run.of === undefined ? null : files.addressFor(run.of, run.address); } catch { return null; } } } });
    const isRealtime = id => realtime.has(id);
    const routes = [...ROUTES, ...programs.ids, ...realtime.ids];
    // A thread's turns are model effects: they run at the thread's home, once (./home.mjs, docs/sync.md § rule 3).
    const threadHome = homeWriter ?? createHome({ hostId: here.hostId, seal, now });
    const runtime = path.join(dirs.user, AGENT_TURNS);
    // Sign-ins kept in the account (./agent-sign-ins.mjs): a turn on one takes its lease and restores its files first.
    /**
     * The usage probes run one at a time, all sign-ins and CLIs in one queue (2026-11-04: three `claude -p /usage` of
     * 258 MB each ran at once on a dev host). A probe is a whole CLI process for a reading that is fresh for 15 minutes,
     * so waiting for the one before costs seconds and holds one process's memory, not one per sign-in.
     */
    let probes = Promise.resolve();
    const oneProbe = run => { const p = probes.then(run, run); probes = p.catch(() => { }); return p; };
    const signInSync = createSignInSync({
        userDir: dirs.user, log, holder: `host:${here.hostId}`,
        client: accountSignInsClient({ credential: accountCredential, fetch: doFetch }),
        kept: async (cli, name) => ((await settings()).get('agents.accountSignIns') ?? []).includes(accountSignInName(cli, name)),
        // A kept copy is proven the way a turn proves one: the CLI's cheapest call that spends its refresh token.
        works: (cli, name) => signInWorks(cli, name),
    });
    /**
     * Whether a sign-in's credential still works: a call that spends its refresh token as a turn does (Claude Code's
     * usage probe answers and exits on one call; Codex's is a JSON-RPC server, so its status command is the cheaper
     * read). The call must succeed and must not say the session expired. This is what a copy from the token history
     * passes before it stands in for an emptied credential.
     */
    async function signInWorks(cli, name) {
        const c = AGENT_CLIS[cli], folder = signInFolder(dirs.user, cli, name);
        const env = childEnv({ PATH: searchPath(), ...signInEnv(cli, folder) });
        const bin = (await find(c.bin, { ...env, PATH: searchPath() })) ?? c.bin;
        const probe = usageProbe(cli);
        if (cliOf(cli).id === 'claude' && probe) {
            const r = await oneProbe(() => runOnce(spawnImpl, bin, probe.argv, { env, timeout: probe.timeoutMs ?? 30_000 }));
            return r.code === 0 && !expiredSession(`${r.stderr ?? ''}\n${r.stdout ?? ''}`);
        }
        if (c.status) return parseSignIn(cli, await runOnce(spawnImpl, bin, c.status, { env, timeout: 20_000 })).signedIn === true;
        return false;
    }
    // ── credentials held in memory ──
    const minted = new Map(); // sha256(token) → { principal, expires, folder, run }
    const hashOf = token => sha(String(token));
    /**
     * A credential for one run of a CLI; its tools default to `folder` (the folder of the file the thread is of, the
     * terminal's pane's: ./here.mjs). `run`: the thread the turn runs in, the one its self-thread tools (mount_tasks) act on.
     * `fence`: a folder its tools but task_update write nothing in (a member's turn in a worktree: here.mjs run).
     * `worktree`: the folder the turn's CLI runs in, where the host runs the test files it names (run_tests).
     */
    function mint(principal, ttlMs, folder = null, run = null, fence = null, worktree = null, ran = null) {
        const token = `cagp_${randomBytes(32).toString('base64url')}`;
        minted.set(hashOf(token), { principal, expires: now() + ttlMs, folder, run, fence, worktree, ran: { model: ran?.model ?? null, effort: ran?.effort ?? null } });
        return token;
    }
    /**
     * What the run of a credential runs, as this host knows it (a connected account's model floor reads it:
     * packages/domain/world/model-floor.js): the model and effort the host launched, then the model the CLI itself
     * reports it runs, which replaces the launched one. Never what the agent says: no tool sets it.
     */
    const noteRan = (token, model) => { const m = minted.get(hashOf(token)); if (m && typeof model === 'string' && model) m.ran = { ...m.ran, model }; };
    const forget = token => minted.delete(hashOf(token));
    /** The identity a credential minted here proves, or null (not one of ours, or expired). */
    function verify(token) {
        if (typeof token !== 'string' || !token.startsWith('cagp_')) return null;
        const want = Buffer.from(hashOf(token));
        for (const [h, m] of minted) {
            const have = Buffer.from(h);
            if (have.length === want.length && timingSafeEqual(have, want)) {
                if (m.expires <= now()) { minted.delete(h); return null; }
                return { principal: m.principal, account: null, via: 'host', ran: { ...m.ran }, ...(m.folder ? { folder: m.folder } : {}), ...(m.run ? { run: m.run } : {}), ...(m.fence ? { fence: m.fence } : {}), ...(m.worktree ? { worktree: m.worktree } : {}) };
            }
        }
        return null;
    }
    /** A private folder for one run of a CLI: the credential file the relay reads (and Gemini's settings copy). */
    async function privateDir(name) {
        await mkdir(runtime, { recursive: true, mode: 0o700 });
        await chmod(runtime, 0o700).catch(() => { });
        const dir = path.join(runtime, name);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await chmod(dir, 0o700).catch(() => { });
        return dir;
    }
    const writePrivate = async (file, text) => { await writeFile(file, text, { mode: 0o600 }); await chmod(file, 0o600).catch(() => { }); };
    /** The relay as a CLI starts it: node (Electron as node in the desktop app) and the credential file. */
    /**
     * An agent's process runs in the host's confinement (./agent-sandbox.mjs): the user level is not there but for what
     * this run needs. `dir` its private folder (credential, settings), `cwd` its working folder, `signDir` its sign-in,
     * `routeHome` a routed CLI's home. The door's connection file, its socket's folder and the relay are read; nothing
     * else of the user level. The main port is refused where the OS can (./agent-door.mjs); `home` is where a CLI keeps
     * its state on Windows. `netns`: false when the launch is a VPN thread's, which has a network namespace of its own.
     */
    const confine = (launch, { dir, cwd, signDir = null, routeHome = null, interactive = false, hold = null, netns = true, network = null }) => confinement.wrap(...launch, { read: [dir, doorFile(dirs.user), confinement.socket && path.dirname(confinement.socket), relayPath], write: [cwd, signDir, routeHome], interactive, hostPort: hostPort(), home, hold, netns, allow: network?.opened ?? [], names: network?.names ?? [] });
    /** The machines of the local network a person opens to agents' processes (docs/agent-clis.md § an agent's process has its own network). */
    const networkAllow = async () => openNetwork((await settings()).get('agents.network.allow') ?? [], { lookup });
    /** What GET /agents says of it: `opened` (each address and range), `names` (what each name resolved to), `notOpened` (each entry and why not). */
    const networkReport = async () => {
        if (!confinement.blocked) return { opened: null, names: null, notOpened: null };
        const { opened, names, notOpened } = await networkAllow();
        return { opened, names, notOpened };
    };
    /**
     * Where an undone startup file goes: the Trash of the drive that holds it, at its path in the drive (a link's own
     * folder decides, not its target's); outside every drive, the user level's Trash at its absolute path.
     */
    const startupTrash = (p, t) => {
        let root = dirs.user, rel = path.relative('/', p);
        try {
            const a = here.addressOf(path.dirname(p));
            if (a) { const r = here.pathOf(parseAddress(a).drive); rel = path.join(path.relative(realpathSync(r), realpathSync(path.dirname(p))), path.basename(p)); root = r; }
        }
        catch { }
        const taken = to => { try { lstatSync(to); return true; } catch { return false; } };
        for (let i = 1; ; i++) {
            const to = path.join(root, TRASH_DIR, i === 1 ? trashStamp(t) : `${trashStamp(t)} ${i}`, rel);
            if (!taken(to)) return to;
        }
    };
    /** A startup file a turn makes or repoints is undone (./startup-guard.mjs): Linux's binds cannot hold it. */
    const startupGuard = confinement.kind === 'bwrap' ? createStartupGuard({ home: path.resolve(home), paths: () => personStartup(path.resolve(home), 'linux'), trashOf: startupTrash, record: (who, fields) => recordWrite(dirs.user, who, fields), log, now }) : null;
    /**
     * What a turn or a terminal in `cwd` could change of authority (./authority-files.mjs), found afresh for each: the
     * files the confinement holds (none where there is no confinement), and the version of
     * each authority file before the CLI starts, which the turn's end compares (settleAuthority). Those with no file do
     * not read while the turn is live, unless the host wrote them (`unborn`, ./agent-writes.mjs): `unwatch` ends that.
     */
    const unbornIn = versions => [...versions].filter(([, version]) => version === null).map(([p]) => here.addressOf(p) ?? p);
    const authorityAt = async cwd => {
        const since = Date.now(), h = await authority.held(cwd);
        if (h.truncated) log(`[agents] ${cwd}: too many folders to read whole; authority files past the first 100000 folders are not held read-only`);
        const before = new Map();
        for (const p of h.authority) before.set(p, await versionAt(p).catch(() => null));
        const unborn = new Set(unbornIn(before));
        return { hold: confinement.holds ? h : null, before, since, unborn, unwatch: agentWrites.watch(unborn, since) };
    };
    /**
     * At a turn's end: each authority file whose bytes changed during the turn with no write of the host's that left
     * them is recorded under the agent's principal, and not read as authority (./agent-writes.mjs). A file that became
     * authority during the turn has no version from before it: it counts as changed when its status changed after the
     * turn began (its ctime, which a process cannot set back). Answers the versions now, from which the next turn of a
     * terminal's session is judged: a turn records what changed in it, once.
     */
    async function settleAuthority({ before, since, unborn }, cwd, who, fields) {
        const next = new Map(), began = Date.now(), after = await authority.held(cwd), authorityNow = new Set(after.authority);
        for (const p of new Set([...before.keys(), ...authorityNow])) {
            const known = before.has(p), from = before.get(p);
            let to;
            try { to = await versionAt(p); }
            catch { if (known && authorityNow.has(p)) next.set(p, from); continue; }
            if (authorityNow.has(p)) next.set(p, to);
            if (known ? from === to : to === null || !((await stat(p).catch(() => null))?.ctimeMs >= since)) continue;
            const at = here.addressOf(p) ?? p;
            if (await agentWrites.hostWrote(at, to)) continue;
            await agentWrites.record(who, { path: at, ...(known ? { from } : {}), to, ...fields });
        }
        unborn.clear();
        for (const a of unbornIn(next)) unborn.add(a);
        return { before: next, since: began };
    }
    // GET /agents: how many files the focused folder's agents are held off, found again after HELD_MS.
    const HELD_MS = 60_000;
    let heldCount = null; // { folder, at, count }
    const heldIn = async folder => {
        if (!confinement.holds) return 0;
        if (heldCount?.folder !== folder || now() - heldCount.at > HELD_MS)
            heldCount = { folder, at: now(), count: (await authority.held(folder ? cwdOf(folder, null) : null)).count };
        return heldCount.count;
    };
    const relayFor = credentialFile => ({ command: nodePath, args: [relayPath, '--door', '--credential-file', credentialFile], env: { COMMANDAGI_USER_DIR: dirs.user, ...(process.versions.electron && nodePath === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}) } });
    // A service account's lines (SVC__…) in this process's environment are the person's keys: no CLI gets them; a
    // routed turn gets its one key in `extra`, under the name its CLI reads.
    const childEnv = extra => { const e = { ...env }; for (const k of Object.keys(e)) if (k.startsWith('SVC__')) delete e[k]; Object.assign(e, extra); for (const k of WITHHELD_ENV) delete e[k]; return e; };
    /** Where a CLI starts: the folder's path on this computer when it is a folder there, else the run root. */
    const cwdOf = (folder, fallback) => { try { const p = here.pathOf(folder); return p; } catch { return fallback; } };
    const searchPath = () => [env.PATH ?? env.Path ?? '', ...extraBins(home)].filter(Boolean).join(path.delimiter);

    // ── detection: each CLI on its default home, and on each named sign-in ──
    const detected = new Map(); // signInKey → { at, value }
    const detectionBase = (cli, signIn) => { const c = AGENT_CLIS[cli]; return { id: cli, label: c.label, vendor: c.vendor, plans: c.plans, login: c.login, principal: agentPrincipal(cli, hostName), ...(signIn ? { signIn } : {}) }; };
    /** What the CLI says of one home: its default (`signIn` null) or a named sign-in's folder. The host reads no file in it. */
    async function detectOne(cli, signIn = null) {
        const c = AGENT_CLIS[cli];
        const found = await find(c.bin, { ...env, PATH: searchPath() });
        const base = detectionBase(cli, signIn);
        if (!found) return { ...base, installed: false, signedIn: null };
        const folder = signIn ? signInFolder(dirs.user, cli, signIn) : null;
        if (folder && !(await signInExists(dirs.user, cli, signIn))) return { ...base, installed: true, path: found, signedIn: false, missing: true };
        // A named sign-in kept in the account is checked under its lease, so a status/probe never races a turn that is
        // restoring or writing back its credential files. A sign-in not kept in the account, or the CLI's default home,
        // needs no lease.
        // A check never runs its CLI beside a turn that holds the sign-in: a turn in progress answers 'busy', and the
        // check says it cannot tell (detectHome answers the reading it last had).
        let synced = false;
        if (signIn) {
            synced = await signInSync.begin(cli, signIn, { wait: false }).catch(e => { log(`[agents] detect ${cli} ${signIn}: ${e.message}`); return null; });
            if (synced === null) return { ...base, installed: true, path: found, signedIn: false, refusal: 'the sign-in could not be leased' };
            if (synced === 'busy') return { ...base, installed: true, path: found, signedIn: null };
        }
        try {
            const e = childEnv({ PATH: searchPath(), ...(folder ? signInEnv(cli, folder) : {}) });
            const v = await runOnce(spawnImpl, found, ['--version'], { env: e, timeout: 10000 });
            const version = (v.stdout || v.stderr).trim().split('\n')[0]?.slice(0, 80) || null;
            let sign;
            const statusOf = async () => parseSignIn(cli, await runOnce(spawnImpl, found, c.status, { env: e, timeout: 20000 }));
            if (c.status) {
                sign = await statusOf();
                // The CLI says this sign-in is not signed in (its file emptied, or its refresh refused): before that is
                // believed, the kept credentials are tried, newest first, and one must spend a refresh token to count
                // (docs/agent-clis.md § the token history).
                if (folder && !sign.signedIn) {
                    const won = await recoverFromHistory({ userDir: dirs.user, cli, name: signIn, signedIn: () => signInWorks(cli, signIn) });
                    if (won) { log(`[agents] ${cli} ${signIn}: signed in again from a kept credential`); sign = await statusOf(); }
                }
            }
            else {
                // A sign-in's folder is what its home variable names; the default is the folder the CLI keeps under the
                // home (`c.home`: Qwen Code's `.qwen`), or the home itself where its files carry the subfolder.
                const files = [], at = folder ?? (c.home ? path.join(home, c.home) : home);
                for (const f of c.signInFiles) if (await stat(path.join(at, f)).then(() => true, () => false)) files.push(f);
                // An API key in the environment is the default home's; a named sign-in is its folder alone.
                sign = parseSignIn(cli, { files, env: folder ? {} : Object.fromEntries((c.keyNames ?? []).filter(k => env[k]).map(k => [k, true])) });
                // No sign-in of its own: the service account a turn would give it (serviceKeyOf), by its id, never its key.
                const held = !folder && !sign.signedIn ? await serviceKeyOf(cli) : null;
                if (held) sign = { signedIn: true, method: 'api-key', account: held.account };
            }
            return { ...base, installed: true, path: found, version, ...sign, kind: signInKind(sign) };
        }
        finally {
            if (synced === true) await signInSync.end(cli, signIn).catch(e => log(`[agents] detect ${cli} ${signIn}: ${e.message}`));
        }
    }
    async function detectHome(cli, signIn = null, { fresh = false, wait = false } = {}) {
        const key = signInKey(cli, signIn), hit = detected.get(key);
        if (!fresh && hit && now() - hit.at < DETECT_TTL_MS) return hit.value;
        // A turn on this host rewrites a kept sign-in's credential files as its CLI refreshes them, and a status call in
        // that window reads a file mid-rewrite: it would report a sign-in that is there as gone. The check answers what
        // it last read (or that it cannot tell) and keeps no reading; a person's own listing (`wait`) first waits for
        // the turn to end, so it shows the truth the CLI left, and a polled status (`agents/tasks`) is never held.
        if (signIn && !(await signInSync.whenIdle(cli, signIn, wait ? DETECT_IDLE_MS : 0)))
            return hit?.value ?? { ...detectionBase(cli, signIn), installed: true, signedIn: null };
        const value = await detectOne(cli, signIn);
        detected.set(key, { at: now(), value });
        return value;
    }
    /** Each CLI on its default home. */
    const detect = ({ fresh = false } = {}) => Promise.all(CLI_IDS.map(cli => detectHome(cli, null, { fresh })));

    // ── the instances of the CLI harnesses: each CLI's base, and the forks along a folder's search path ──
    /**
     * The CLI instances a thread in `folder` (an address) may run: [{ id, route, cli, label, model, effort, instructions,
     * principal, address (its folder), file (its agent.tsx: what opening the agent opens) }] and the agent files that are not such an instance, with why ({ address, problem }). A
     * base's id is its harness's (`claude-code`) and its route the CLI's word (`claude`); a fork's id and route are its
     * folder's name. An instance nearer the folder hides a farther one of the same name (one principal per name).
     */
    async function instancesAt(folder) {
        const out = CLI_IDS.map(cli => ({ id: AGENT_CLIS[cli].principal, route: cli, cli, label: AGENT_CLIS[cli].label, model: null, effort: null, instructions: null, supervisor: null, principal: agentPrincipal(cli, hostName), address: `cloud://home/user-commandagi/global/agents/${AGENT_CLIS[cli].principal}`, file: `cloud://home/user-commandagi/global/agents/${AGENT_CLIS[cli].principal}/agent.tsx` }));
        const problems = [];
        const taken = new Set([...ROUTES, ...programs.ids, ...realtime.ids, ...out.map(i => i.id)]);
        const read = new Map();
        async function readAgent(file) {
            if (!read.has(file)) read.set(file, (async () => readOntology(file, await readFile(here.pathOf(file), 'utf8')))());
            return read.get(file);
        }
        /**
         * The instructions a base's shipped file names, or null (docs/agents.md § fork): a fork of it that names none of
         * its own starts with them. Read here, and not through `lineage`, because a base names a harness and no parent.
         */
        async function baseInstructions(folder) {
            try {
                const out = await readOntology(`${folder}/agent.tsx`, await readFile(here.pathOf(`${folder}/agent.tsx`), 'utf8'));
                return out.instructions ?? null;
            } catch { return null; }
        }
        /** An agent file's harness and what it inherits: { cli, model, effort, instructions }, walking its parents (at most 8). */
        async function lineage(file, depth = 0) {
            if (depth > 8) throw Error('its lineage is longer than 8 or has a cycle');
            const doc = await readAgent(file);
            if (doc.harness !== undefined) throw Error('a base instance ships in cloud://home/user-commandagi/global/agents/');
            const parent = resolveRef(file, doc.parent);
            if (within(parent, GLOBAL)) {
                const cli = cliOfHarness(nameOf(parent));
                if (!cli || parent !== `${GLOBAL}/agents/${nameOf(parent)}`) throw Error(`its parent ${parent} is not the base of a CLI harness this host runs (${CLI_IDS.map(c => AGENT_CLIS[c].principal).join(', ')})`);
                return { cli, model: doc.model ?? null, effort: doc.effort ?? null, instructions: doc.instructions ?? (await baseInstructions(parent)), supervisor: doc.supervisor ?? null, name: doc.name ?? null };
            }
            const up = await lineage(`${parent}/agent.tsx`, depth + 1);
            return { cli: up.cli, model: doc.model ?? up.model, effort: doc.effort ?? up.effort, instructions: doc.instructions ?? up.instructions, supervisor: doc.supervisor ?? up.supervisor, name: doc.name ?? null };
        }
        let files = [];
        try { files = (await files_.along(folder, 'agents')).filter(a => !within(a, GLOBAL)); }
        catch (e) { problems.push({ address: folder, problem: e.message }); }
        for (const file of files) {
            const id = nameOf(folderOf(file));
            try {
                if (!INSTANCE_ID.test(id)) throw Error(`its folder's name is not an agent's id (${INSTANCE_ID})`);
                if (taken.has(id)) throw Error(out.some(i => i.id === id) ? `an agent named ${id} is nearer, or ${id} is a base's name` : `${id} is a word the host's routes use`);
                const l = await lineage(file);
                cliEffort(l.cli, l.effort);
                const api = apiRouteOf(l.cli, l.model);
                taken.add(id);
                // The agent it was forked from, by id: null when its parent is the base (the platform's `parentId`).
                const parent = resolveRef(file, (await readAgent(file)).parent);
                const parentId = within(parent, GLOBAL) ? null : nameOf(parent);
                out.push({ id, route: id, cli: l.cli, label: l.name ?? id, model: l.model, effort: l.effort, instructions: l.instructions, supervisor: l.supervisor, principal: instancePrincipal(id, hostName), address: folderOf(file), file, parentId, ...(api ? { via: api.route } : {}) });
            }
            catch (e) { problems.push({ address: file, problem: e.message }); }
        }
        return { instances: out, problems };
    }
    /** An instance model's API route (agent-clis.js apiRouteOf) with this host's endpoints for it (`routeBases`), or null. */
    function routeAt(cli, model) {
        const a = apiRouteOf(cli, model), b = a ? routeBases[a.route] : null;
        return a && b ? { ...a, base: b[a.wire] ?? a.base, prices: b.prices ?? null } : a;
    }
    /**
     * The service account a routed instance's key comes from: the one `agents.routeAccounts` binds it to (a user-level
     * setting, `{ "<instance>": "openrouter/work" }`), which must be an account of the route's service, or the first
     * enabled account of that service that holds its key (`openrouter.API_KEY`). → { account (its id), key } — key null
     * when this computer holds none — or { account, problem } when the binding names another service's account. A turn
     * is a call that cannot be repeated, so it never moves from the bound account to another.
     */
    async function routeKeyOf(api, bound = null) {
        const [service, field] = api.need.split('.');
        if (bound) {
            const of = String(bound).split('/')[0];
            if (of !== service) return { account: bound, problem: `agents.routeAccounts binds ${bound}, an account of ${of}, to ${API_ROUTES[api.route].label}'s route, whose key is ${api.need}: bind an account of ${service}` };
            return { account: bound, key: await heldAccountField(secretsPath(dirs.user), bound, field, env) };
        }
        const accounts = (await accountsHeld(secretsPath(dirs.user), env).catch(() => ({})))[service] ?? [];
        const a = accounts.find(a => a.enabled !== false && a.fields?.[field]);
        return { account: a?.id ?? null, key: a?.fields?.[field] ?? null };
    }
    /**
     * The accounts of a route's service this computer holds that carry its key, by id: the ones `agents.routeAccounts`
     * may bind an instance to (the settings page offers them, and a name is not a secret).
     */
    async function routeAccountsOf(api) {
        const [service, field] = api.need.split('.');
        return ((await accountsHeld(secretsPath(dirs.user), env).catch(() => ({})))[service] ?? [])
            .filter(a => a.enabled !== false && a.fields?.[field]).map(a => a.id);
    }
    /**
     * The service account a CLI's default home runs on when it has no sign-in of its own (AGENT_CLIS[cli].serviceKey:
     * Gemini CLI's `gemini.API_KEY`): its sign-in files under the home and its key variables in this process's
     * environment come first. → { account, var, key } of the first enabled account that holds the field, or null.
     */
    async function serviceKeyOf(cli) {
        const c = AGENT_CLIS[cli], need = c?.serviceKey;
        if (!need) return null;
        if ((c.keyNames ?? []).some(k => env[k])) return null;
        const at = c.home ? path.join(home, c.home) : home;
        for (const f of c.signInFiles ?? []) if (await stat(path.join(at, f)).then(() => true, () => false)) return null;
        const [service, field] = need.need.split('.');
        const a = ((await accountsHeld(secretsPath(dirs.user), env).catch(() => ({})))[service] ?? []).find(a => a.enabled !== false && a.fields?.[field]);
        return a ? { account: a.id, var: need.var, key: a.fields[field] } : null;
    }
    /** What to run when a routed instance has no key: the account's own line, or the setting that binds another service's. */
    function noRouteKey(c) {
        if (c.keyProblem) return `${c.id} runs on ${API_ROUTES[c.via].label}, but ${c.keyProblem}`;
        const account = c.account ? c.account.split('/').at(-1) : null;
        return `${c.id} runs on ${API_ROUTES[c.via].label}, and this computer holds no ${c.need}${account ? ` in the account ${c.account}` : ''}: run \`commandagi secret set ${c.need}${account ? ` --account ${account}` : ''}\` (the key on standard input)`;
    }
    /** The account `agents.routeAccounts` binds an instance's route to, or null (the first enabled account that holds its key). */
    const boundRouteAccount = (s, id) => (s.get('agents.routeAccounts') ?? {})[id] ?? null;
    /** What `agents.routeBudgets` lets an instance's key spend in a day, or null (no bound; its key's own readings are). */
    const boundRouteBudget = (s, id) => {
        const v = (s.get('agents.routeBudgets') ?? {})[id];
        return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
    };
    /** Local midnight, the start of the day `agents.routeBudgets` counts from. */
    const midnight = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
    /** What each agent's turns have been priced at since `from`, from the same usage records `GET /agents/cost` sums. */
    async function routeSpentBy(from) {
        const spent = new Map();
        for (const dir of await runDirsHere()) {
            for (const id of await agentIdsOf(dir)) {
                const { records } = await readStream(dir, agentStream(id).id, { grown: true }).catch(() => ({ records: [] }));
                for (const t of costTurns(records)) if (typeof t.costUsd === 'number' && t.to >= from) spent.set(id, (spent.get(id) ?? 0) + t.costUsd);
            }
        }
        return spent;
    }
    /**
     * A routed agent has no plan window, so no plan limit bounds it (docs/agent-clis.md § an agent on an API route);
     * `agents.routeBudgets` bounds what its key spends between local midnight and now, and a turn at or over it is
     * refused before anything is sent. A person's own terminal is their act, and the bound is the agent's turns'.
     */
    async function assertRouteBudget(c) {
        const s = await settings(), budget = boundRouteBudget(s, c.id);
        if (budget === null) return;
        const spent = (await routeSpentBy(midnight())).get(c.id) ?? 0;
        if (spent < budget) return;
        throw Object.assign(refuse(`${c.id} has spent $${spent.toFixed(4)} today on ${API_ROUTES[c.via]?.label ?? 'its API key'}, of the $${budget} a day agents.routeBudgets gives it: a person raises it in Settings › agent or in the user level's settings.json`, 409), { code: 'route_budget' });
    }
    const routePrices = new Map(); // the source (a URL) → { at, list }
    const keyReadings = new Map(); // the route → { at, url, reading } (what its key itself has spent, API_ROUTES[*].usage)
    /**
     * What the provider says the route's own key has spent (`GET /agents/usage`, agent-clis.js API_ROUTES[*].usage): the
     * invoice beside the host's priced calls, read with the key as its bearer at most every CATALOG_MS. Never the key
     * itself. Null when the route answers no such call or this host holds no key for it.
     */
    async function keyReadingOf(route) {
        const def = API_ROUTES[route]?.usage;
        if (!def) return null;
        const { key } = await routeKeyOf(API_ROUTES[route]);
        if (!key) return null;
        const url = routeBases[route]?.usage ?? def.url, sig = sha(key);
        const hit = keyReadings.get(route);
        if (hit && hit.url === url && hit.sig === sig && now() - hit.at < CATALOG_MS) return hit.reading;
        const at = new Date(now()).toISOString(), label = API_ROUTES[route].label;
        let reading;
        try {
            const body = await doFetch(url, { headers: { accept: 'application/json', authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) }).then(r => (r.ok ? r.json() : null));
            reading = { route, label, at, ...(def.read(body) ?? { unread: true }) };
        }
        catch (e) {
            log(`[agents] the usage of ${route}'s key: ${e.message}`);
            reading = { route, label, at, error: e.message };
        }
        keyReadings.set(route, { at: now(), url, sig, reading });
        return reading;
    }
    /** Each route whose key this computer holds, with the provider's own reading of it (none for a route that answers none). */
    async function keyReadingsHeld() {
        return (await Promise.all(Object.keys(API_ROUTES).map(keyReadingOf))).filter(Boolean);
    }
    /**
     * A route's price row for one model (agent-clis.js routePriceRow), read from its public list at most every
     * CATALOG_MS; a route whose prices are a table (a provider that publishes none) reads it as it is; null: no price.
     */
    async function routePrice(api) {
        const src = api.prices ?? API_ROUTES[api.route].prices;
        if (!src) return null;
        if (Array.isArray(src)) return routePriceRow(src, api.route, api.model);
        let hit = routePrices.get(src);
        if (!hit || now() - hit.at >= CATALOG_MS) {
            const list = await doFetch(src, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) }).then(r => (r.ok ? r.json() : null)).catch(e => { log(`[agents] the prices of ${api.route}: ${e.message}`); return null; });
            if (list) routePrices.set(src, hit = { at: now(), list });
        }
        return hit ? routePriceRow(hit.list, api.route, api.model) : null;
    }
    /** The sign-in `agents.signIns` binds an instance to on this host, or null (the CLI's default home). */
    const boundSignIn = (s, instance) => (s.get('agents.signIns') ?? {})[instance.id] ?? null;
    /** Instances with their sign-in and what the CLI says of it: the routing's candidates. */
    async function candidatesAt(folder, { fresh = false, wait = false } = {}) {
        const { instances, problems } = await instancesAt(folder);
        const s = await settings();
        const candidates = await Promise.all(instances.map(async i => {
            if (i.via) {
                // An API route: the CLI installed, and a key of the route's service held here, is all it needs.
                const d = await detectHome(i.cli, null);
                const api = routeAt(i.cli, i.model);
                const r = await routeKeyOf(api, boundRouteAccount(s, i.id)), budget = boundRouteBudget(s, i.id);
                return { ...i, harnessLabel: AGENT_CLIS[i.cli].label, signIn: null, installed: d.installed, signedIn: !!r.key && !r.problem, kind: 'api-key', need: api.need, ...(r.account ? { account: r.account } : {}), accounts: await routeAccountsOf(api), ...(budget !== null ? { budget } : {}), ...(r.problem ? { keyProblem: r.problem } : {}), path: d.path ?? null };
            }
            const signIn = boundSignIn(s, i);
            const d = await detectHome(i.cli, signIn, { fresh, wait });
            const refused = await refusalOf(i.cli, signIn);
            return { ...i, harnessLabel: AGENT_CLIS[i.cli].label, signIn, installed: d.installed, signedIn: d.signedIn, ...(d.method ? { method: d.method } : {}), ...(d.plan ? { plan: d.plan } : {}), kind: d.kind ?? null, ...(d.missing ? { missing: true } : {}), ...(refused ? { refused } : {}), path: d.path ?? null };
        }));
        return { candidates, problems };
    }

    // ── limits the CLIs reported (kept as they come, and read back once from the runs beside each thread's file) ──
    const limits = {}; // signInKey → the last limit that sign-in reported
    const refusals = {}; // signInKey → the provider's refusal a turn said: { why, at } (docs/agent-clis.md § named sign-ins)
    const limitsRead = new Set();
    const noteLimit = (key, l) => { limits[key] = mergeLimit(limits[key], { ...l, at: l.at ?? iso() }); };
    /** When a sign-in's own credential files were last written (ms; their stat only, never read), or null when none is there. */
    async function credentialAt(cli, signIn = null) {
        const base = signIn ? signInFolder(dirs.user, cli, signIn) : cli === 'gemini' ? home : path.join(home, `.${cli}`);
        const written = await Promise.all(AGENT_CLIS[cli].stateFiles.map(rel => stat(path.join(base, rel)).then(s => s.mtimeMs, () => null)));
        return written.reduce((newest, t) => t !== null && (newest === null || t > newest) ? t : newest, null);
    }
    /** The refusal that still stands against a sign-in: null when there is none, or the sign-in was made again since. */
    async function refusalOf(cli, signIn = null) {
        const key = signInKey(cli, signIn), r = refusals[key];
        if (!r) return null;
        if (refusalLive(r, await credentialAt(cli, signIn))) return r;
        delete refusals[key];
        return null;
    }

    // ── the usage policy (agents.usagePolicy; agent-clis.js usageVerdict): readings asked of the CLIs, no turn spent ──
    const asking = new Map(); // signInKey → the probe running now
    const unanswered = new Map(); // signInKey → when its CLI last could not say its usage
    /** Ask one sign-in's CLI for its usage now; the reading is kept as a limit. A sign-in kept in the account is asked under its lease (the CLI may refresh its token). */
    function askUsage(cli, signIn = null) {
        const key = signInKey(cli, signIn);
        if (!asking.has(key)) asking.set(key, (async () => {
            const d = await detectHome(cli, signIn);
            if (!d.installed || d.signedIn !== true) return null;
            const synced = await signInSync.begin(cli, signIn, { wait: false }).catch(e => { log(`[agents] usage of ${key}: ${e.message}`); return null; });
            if (synced === null || synced === 'busy') return null;
            try {
                const folder = signIn ? signInFolder(dirs.user, cli, signIn) : null;
                const l = await oneProbe(() => readUsage(cli, { bin: d.path ?? AGENT_CLIS[cli].bin, env: childEnv({ PATH: searchPath(), ...(folder ? signInEnv(cli, folder) : {}) }), spawnImpl }));
                if (l) noteLimit(key, { ...l, at: iso() });
                return l ? limits[key] : null;
            }
            finally { if (synced === true) await signInSync.end(cli, signIn).catch(e => log(`[agents] usage of ${key}: ${e.message}`)); }
        })().finally(() => asking.delete(key)));
        return asking.get(key);
    }
    const policyOf = async () => (await settings()).get('agents.usagePolicy') ?? {};
    /**
     * Read again each sign-in of `list` ({ cli, signIn }) that the policy caps and whose reading is not fresh; with
     * `unread`, also each one with no reading at all, so routing knows a plan's limits before its first turn.
     */
    async function freshen(list, policy, { unread = false } = {}) {
        await Promise.all(list.filter(c => c.installed !== false && c.signedIn !== false && !c.via).map(c => {
            const v = usageAllows({ cli: c.cli, signIn: c.signIn ?? null, policy, limits, now: now() });
            const key = signInKey(c.cli, c.signIn ?? null);
            // A sign-in that could not say is asked again only once its answer would be stale anyway. This holds for a
            // capped sign-in too: each task loop's tick asks, and a CLI that never says was started again every tick
            // (2026-11-04: two `claude -p /usage` of about 200 MB each every 15 to 25 s on a dev host).
            if (now() - (unanswered.get(key) ?? -Infinity) < READING_MAX_AGE_MS) return null;
            const unknown = unread && !limits[key] && usageProbe(c.cli);
            if (!(v.pattern && v.reading !== 'fresh') && !unknown) return null;
            return askUsage(c.cli, c.signIn ?? null).then(l => { if (!l) unanswered.set(key, now()); });
        }));
    }
    /** Record the usage policy's decision on one instance in its own stream of the thread (a turn it refuses has no prompt). */
    async function recordPolicy(run, c, turnId, verdict, { refused = false } = {}) {
        if (!verdict?.pattern) return;
        const stream = agentStream(c.route);
        if (refused) await bind(run, stream);
        await record(run, stream, policyEvent(turnId, { cli: c.cli, signIn: c.signIn ?? null, verdict, limit: limits[signInKey(c.cli, c.signIn ?? null)] ?? null }));
        if (refused) await unbind(run, stream);
    }
    /**
     * Each sign-in of this computer (and each CLI's default home that is signed in): its usage asked now, and whether
     * the usage policy lets it take a turn (`commandagi agents usage`). `keys`: each API route whose key this computer
     * holds, with what the provider itself says the key has spent (the invoice beside the host's priced calls, § an
     * agent on an API route).
     */
    async function usage() {
        const policy = await policyOf();
        const homes = [...(await detect()).filter(c => c.installed && c.signedIn === true).map(c => ({ cli: c.id, signIn: null })), ...(await listSignIns(dirs.user)).map(s => ({ cli: s.cli, signIn: s.name }))];
        const rows = await Promise.all(homes.map(async h => {
            const reading = await askUsage(h.cli, h.signIn);
            const limit = reading ?? limits[signInKey(h.cli, h.signIn)] ?? null;
            const caps = usageCaps(policy, policyName(h.cli, h.signIn));
            const v = usageAllows({ cli: h.cli, signIn: h.signIn, policy, limits, now: now() });
            const refused = await refusalOf(h.cli, h.signIn);
            return { cli: h.cli, signIn: h.signIn, name: policyName(h.cli, h.signIn), reported: !!reading, ...(limit ? { at: limit.at, status: limit.status, ...(limit.plan ? { plan: limit.plan } : {}), windows: limit.windows } : { windows: [] }), caps: caps?.caps ?? null, pattern: caps?.pattern ?? null, allowed: v.allowed && !refused, why: refused ? `its provider refuses this sign-in: sign in again (${refused.why})` : v.why };
        }));
        return { policy, rows, keys: await keyReadingsHeld() };
    }

    // ── a thread's files: paths in its RUN ROOT (the folder holding runs/: the folder of the file it is of, or the call's) ──
    const abs = (dir, rel) => { const root = path.resolve(dir), t = path.resolve(root, rel); if (!t.startsWith(root + path.sep)) throw refuse('path outside the run root'); return t; };
    const readText = (dir, rel) => readFile(abs(dir, rel), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    // Whole or not at all: a reader (this host's, or sync uploading it to the other replicas) never sees a file mid-write.
    const writeText = async (dir, rel, text) => {
        const file = abs(dir, rel), tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.part`;
        await mkdir(path.dirname(file), { recursive: true });
        await runRecordWritten(file, rel, text);
        try { await writeFile(tmp, text); await rename(tmp, file); }
        catch (e) { await rm(tmp, { force: true }); throw e; }
    };
    /** This host's own strand of one of a run's own streams: `streams/<channel>@<hostId>/` (docs/sync.md § rule 2). */
    const strand = (run, channel) => streamPaths(run.id, null, channel.id, here.hostId);
    /** One more record of this host's strand, with its seq and its clock (./strands.mjs appendStrand); the file only grows. */
    const record = (run, channel, r) => {
        const s = writerOf(run)?.streams.get(channel.id);
        if (s) { const full = s.append(r); return s.flush().then(() => full); }
        return appendStrand(abs(run.dir, strand(run, channel).records), r, { now, seal });
    };
    /** A run's own stream as a reader sees it: every replica's strand of it, in the one order. */
    const stream = (run, channel) => readStream(abs(run.dir, `runs/${run.id}`), channel.id);
    /** A run of this host, as its run root holds it: the run.json, with `dir` (its run root's path here) and `address`. */
    const placed = (run, root, dir) => Object.defineProperties(run, { dir: { value: dir, enumerable: false }, root: { value: root, enumerable: false }, address: { value: `${root}/runs/${run.id}`, enumerable: false } });
    /**
     * A thread by its run's address (`<run root>/runs/<id>`). `thread: false` reads any run here — a world's session
     * run a terminal's shell recorded in, which names no agent of its own.
     */
    async function readRun(ref, { thread = true } = {}) {
        let root, id;
        try {
            const runs = folderOf(String(ref));
            if (nameOf(runs) !== 'runs') throw Error('not a run');
            root = folderOf(runs);
            id = nameOf(String(ref));
        }
        catch { throw refuse(`a ${thread ? 'thread' : 'run'} is named by its run's address (<folder>/runs/<id>), not ${String(ref).slice(0, 160)}`, 400); }
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw refuse(`invalid run id ${id}`, 400);
        const dir = here.pathOf(root);
        const text = await readText(dir, `runs/${id}/run.json`);
        if (text === null) throw refuse(`no run ${ref}`, 404);
        const run = validateRun(JSON.parse(text));
        if (thread && (!run.agent || !(routes.includes(run.agent.route) || INSTANCE_ID.test(run.agent.route ?? '')))) throw refuse(`run ${ref} is not a thread with an agent of this host`, 409);
        const out = placed(run, root, dir);
        // A realtime agent's thread is the control path's to hold (start): after this host started again, it holds it
        // again at its first use, so a unit given to its agent joins this run, not another.
        if (control && run.agent && isRealtime(run.agent.route) && !run.ended && !writerOf(out))
            await control.hold(out.address).catch(e => log(`[agents] thread ${out.address} was not held again: ${e.message}`));
        return out;
    }
    /** The folder a thread's CLI works in: the folder of the file it is of, when this host has it; else its run root. */
    const workFolder = run => { try { return run.of === undefined ? run.root : folderOf(files.addressFor(run.of, run.address)); } catch { return run.root; } };
    /**
     * A mount names a task file, a folder or a project file that is there on this computer: one naming nothing is
     * refused with 404 before a mounts file is written, as the platform refuses the same mount (a mount of nothing used
     * to be written here and answered nothing on the read). A project is a file of the format the mounted view reads, in
     * any language; whether it declares a project is that view's to say, as for a mount written in the file.
     */
    async function assertMountNames(m) {
        for (const [field, at] of [['task', m.task], ['folder', m.folder], ['project', m.project]]) {
            if (!at) continue;
            const there = await stat(here.pathOf(at)).catch(() => null);
            if (!there) throw refuse(`${field}: ${at} names nothing on this computer`, 404);
            if (field === 'folder' && !there.isDirectory()) throw refuse(`folder: ${at} is not a folder`, 404);
            if (field === 'task' && !there.isFile()) throw refuse(`task: ${at} is not a task file`, 404);
            if (field === 'project' && !(there.isFile() && ontologyFormatOf(at) === 'project')) throw refuse(`project: ${at} is not a project file (a .project.tsx, .jsx, .py or .rs)`, 404);
        }
    }
    /** The recorder of a run the control path holds (a realtime agent's thread), or null: then this file writes it. */
    const writerOf = run => { try { return control?.heldAt(run.address)?.writer ?? null; } catch { return null; } };
    /** Open (or open again: a new span) a run's own stream; the conversation, once open, stays open. */
    async function bind(run, channel, { format } = {}) {
        const w = writerOf(run);
        if (w) return (await w.open(null, channel, format ? { format } : {})).meta;
        const p = strand(run, channel);
        return withFileLock(abs(run.dir, p.meta), async () => {
            const text = await readText(run.dir, p.meta);
            let meta;
            if (text === null) meta = openStream(run, null, channel, iso(), format ? { format } : {});
            else {
                meta = validateStream(JSON.parse(text), run);
                if (meta.ended === undefined && channel.id === CHAT.id) return meta;
                const last = parseRecords(await readText(run.dir, p.records) ?? '').records.at(-1)?.t;
                meta = rejoinStream(meta, iso(), { knownUntil: last });
            }
            await writeText(run.dir, p.meta, json(meta));
            return meta;
        });
    }
    /**
     * One clip of a realtime session's sound (a WAV file) appended whole to the sound stream's one file, and its place
     * and time in the `-at` stream beside it (docs/formats.md § audio clips). The files only grow.
     */
    async function sound(run, channel, bytes, t) {
        const timing = timingChannelOf(channel), w = writerOf(run);
        let offset;
        if (w) {
            const s = await w.open(null, channel, { format: SOUND_FORMAT });
            offset = s.mediaSize;
            await s.appendMedia(bytes);
        } else {
            const file = abs(run.dir, streamPaths(run.id, null, channel.id, here.hostId, 'audio', SOUND_FORMAT).media);
            offset = (await stat(file).catch(() => null))?.size ?? 0;
            await appendFile(file, bytes);
        }
        if (w) await w.open(null, timing);
        await record(run, timing, { src: 'operator', kind: 'event', t, data: { offset, length: bytes.length } });
    }
    async function unbind(run, channel) {
        const w = writerOf(run);
        if (w) { if (channel.id !== CHAT.id) await w.streams.get(channel.id)?.close(); return; }
        const p = strand(run, channel);
        await withFileLock(abs(run.dir, p.meta), async () => {
            const text = await readText(run.dir, p.meta);
            if (text === null) return;
            const meta = validateStream(JSON.parse(text), run);
            if (meta.ended === undefined) await writeText(run.dir, p.meta, json(closeStream(meta, iso())));
        });
    }
    /** `by`, `turn`: who made the line and, when an agent's turn made it, that turn (§ members: who added whom). */
    const recordMember = (run, event, who, reason, fields, made = {}) => appendMemberLine(abs(run.dir, membersPath(run.id)), { event, who, reason, fields, by: /^(?:person|agent|contract):[A-Za-z0-9._@:+-]{1,128}$/.test(made.by ?? '') ? made.by : undefined, turn: made.turn }, { now });
    /** The turn `by` runs in this thread now (an agent's headless turn), or undefined. */
    const turnOfRunning = (run, by) => { for (const [key, slot] of running) if ((key === run.address || key.startsWith(`${run.address}#`)) && slot.agent === by && slot.turn) return slot.turn; return undefined; };
    /**
     * A tool call on a unit names the unit (§ tools on a unit): CommandAGI's own tools that act on an open channel
     * session (`session`, or `via` for computer_act) resolve it to the session's unit through this host's control, with
     * the unit's name and, for a browser tab, the tab; a tool that names a world and a unit (open_channel, stop_unit, a
     * paired host's open) resolves the world's ref in the turn's folder; and the platform's tools that name a machine
     * (`embodimentId`: act, observe, computer_act, perceive_embodiment, a Chrome host's tabs) take its placement from
     * the account (`GET /embodiments/:id`'s `unit`). A paired host's session takes the unit that host's answers named.
     * A tool-result names what its answer settled (`settled`). Tool names and their input JSON are the machine's data,
     * read by their schema. Anything else is left as it was.
     */
    async function withUnit(e, folder) {
        if (e.type === 'tool-result') return settled(e);
        if (e.type !== 'tool' || e.unit || !/^mcp__commandagi__/.test(String(e.name ?? ''))) return e;
        let input = e.input;
        if (typeof input === 'string') try { input = JSON.parse(input); } catch { return e; }
        if (!input || typeof input !== 'object') return e;
        const tool = String(e.name).slice('mcp__commandagi__'.length);
        let target = null, placed = null;
        for (const id of [input.session, input.via]) if (!target && typeof id === 'string' && id) target = control?.targetOf?.(id) ?? null;
        const uid = u => typeof u === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(u);
        if (!target && typeof input.world === 'string' && uid(input.unit)) try { target = { unit: `${files.addressFor(input.world, folder)}#${input.unit}` }; } catch { /* a world ref that does not resolve names no unit */ }
        // A paired host's world is an address on that host: only an absolute one names its unit. A session there names the
        // unit its host said when it answered a call on it (`target`, relay.mjs), kept here by host and session.
        const args = input.args && typeof input.args === 'object' ? input.args : null;
        if (!target && tool === 'host_call' && typeof args?.world === 'string' && /^[a-z]+:\/\//.test(args.world) && uid(args.unit)) target = { unit: `${args.world}#${args.unit}` };
        if (!target && tool === 'host_call' && typeof args?.session === 'string') target = sessionsThere.get(thereKey(input.host, args.session)) ?? null;
        if (!target && typeof input.embodimentId === 'string' && input.embodimentId) {
            placed = await placementOf(input.embodimentId);
            if (placed) placed = { ...placed, id: input.embodimentId, channels: [...(tabsSeen.get(input.embodimentId) ?? []), ...placed.channels] };
            target = placed ? machineTarget(placed, tool, input) : null;
        }
        // Its answer may settle what the call could not say: a paired host's session, the tab open_tab opened.
        if (e.id && (tool === 'host_call' || placed)) {
            if (calls.size >= 500) calls.delete(calls.keys().next().value);
            calls.set(e.id, { tool, input, placed, said: target });
        }
        return target ? { ...e, ...machineOf(target) } : e;
    }
    const machineOf = t => ({ unit: t.unit, ...(t.name ? { unitName: t.name } : {}), ...(t.tab ? { tab: t.tab } : {}) });
    /** The calls whose answer may name their machine, by call id, until it comes (at most 500). */
    const calls = new Map();
    /** A paired host's sessions, by host and session: the unit, its name and tab, as that host's answers said them. */
    const sessionsThere = new Map();
    const thereKey = (host, session) => `${String(host ?? '')}\u0000${session}`;
    /**
     * The tabs a machine's answers named, by machine (at most 50 machines): `[{ channelId, label }]`, newest first. The
     * account's placement lists the channels a machine declared when it was set up; a Chrome host's `tab:<id>` channels
     * come and go, and its answers (list_tabs, stream_tab, open_tab) say each one's title.
     */
    const tabsSeen = new Map();
    function learnTabs(embodimentId, answer) {
        const said = [];
        const r = answer ?? {}, inner = r.result && typeof r.result === 'object' ? r.result : {};
        for (const o of [r, r.answer, inner, inner.answer]) {
            if (!o || typeof o !== 'object') continue;
            if (typeof o.channelId === 'string' && /^tab:/.test(o.channelId) && typeof o.title === 'string' && o.title) said.push({ channelId: o.channelId, label: o.title });
            if (Array.isArray(o.tabs)) for (const t of o.tabs) if (typeof t?.id === 'string' && typeof t.title === 'string' && t.title) said.push({ channelId: typeof t.channelId === 'string' ? t.channelId : `tab:${t.id}`, label: t.title });
        }
        if (!said.length) return;
        const known = new Set(said.map(c => c.channelId));
        tabsSeen.delete(embodimentId);
        tabsSeen.set(embodimentId, [...said, ...(tabsSeen.get(embodimentId) ?? []).filter(c => !known.has(c.channelId))].slice(0, 100));
        if (tabsSeen.size > 50) tabsSeen.delete(tabsSeen.keys().next().value);
    }
    /** A tool's answer as JSON: its text, or the text of its content blocks. */
    function answerOf(output) {
        const text = typeof output === 'string' ? output : Array.isArray(output) ? output.map(b => b?.text ?? '').join('') : '';
        if (!text.trimStart().startsWith('{') || text.length > 200_000) return null;
        try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
    }
    /**
     * A tool-result names the machine its answer settled (§ tools on a unit): a paired host's channel call names the unit
     * that host said (`answer.target`), and a platform call on a machine names the tab its answer opened or streamed, with
     * the tab's title. It names nothing the call already said, and nothing against it.
     */
    function settled(e) {
        const call = e.id ? calls.get(e.id) : undefined;
        if (!call) return e;
        calls.delete(e.id);
        if (!e.ok) return e;
        const answer = answerOf(e.output);
        let target = null;
        if (call.tool === 'host_call') {
            const there = answer?.answer && typeof answer.answer === 'object' ? answer.answer : null;
            const t = there?.target;
            const session = typeof there?.session === 'string' ? there.session : typeof call.input.args?.session === 'string' ? call.input.args.session : null;
            if (t && typeof t.unit === 'string') {
                target = { unit: t.unit, ...(typeof t.name === 'string' ? { name: t.name } : {}), ...(t.tab && typeof t.tab === 'object' ? { tab: t.tab } : {}) };
                if (session) sessionsThere.set(thereKey(call.input.host, session), target);
            }
            if (session && call.input.method === 'close') sessionsThere.delete(thereKey(call.input.host, session));
        } else if (call.placed) {
            learnTabs(call.placed.id, answer);
            target = machineTarget(call.placed, call.tool, call.input, answer);
        }
        if (!target || (call.said && call.said.unit !== target.unit)) return e;
        if (call.said && JSON.stringify(machineOf(call.said)) === JSON.stringify(machineOf(target))) return e;
        return { ...e, ...machineOf(target) };
    }
    /**
     * A machine's placement as the account says it (`GET /embodiments/:id` answers `{ embodiment: { unit, name, displays } }`),
     * kept a minute per id: { unit, name, channels } or null (not placed, not signed in, not answered).
     */
    const placements = new Map();
    async function placementOf(embodimentId) {
        const kept = placements.get(embodimentId);
        if (kept && now() - kept.at < 60_000) return kept.value;
        const { api, apiKey } = await accountCredential().catch(() => ({ api: null, apiKey: null }));
        if (!api || !apiKey) return null;
        const body = await doFetch(`${api.replace(/\/+$/, '')}/v1/embodiments/${encodeURIComponent(embodimentId)}`, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(5000) })
            .then(r => (r.ok ? r.json() : null)).catch(() => null);
        const view = body?.embodiment && typeof body.embodiment === 'object' ? body.embodiment : null;
        const value = typeof view?.unit === 'string' && view.unit ? { unit: view.unit, name: typeof view.name === 'string' ? view.name : undefined, channels: Array.isArray(view.displays) ? view.displays : [] } : null;
        placements.set(embodimentId, { at: now(), value });
        return value;
    }
    async function present(run, who, made = {}) {
        const w = writerOf(run);
        if (w) { if (!w.present(who)) { const { kind, id } = parseMemberRef(who); w.join({ [kind]: id }); await w.memberChain; } return; }
        const m = membersAt(parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records);
        const { kind, id } = parseMemberRef(who);
        if (!(kind === 'agent' ? m.agents : m.people).includes(id)) await recordMember(run, 'join', who, undefined, undefined, made);
    }
    /** `result`: the typed result a single-task model's reply stands for, with its `quality` (docs/system-one.md § the record). */
    /** `post`: { to, now } of a post to the thread's members (§ posts to a member). */
    async function say(run, from, text, result, { to, now: urgent, turn } = {}) {
        if (writerOf(run) && to) throw refuse(`${run.address} is a realtime agent's thread: it has no agent members to post to`, 409);
        if (writerOf(run) && result === undefined) return control.say(from, { run: run.address, text });
        await bind(run, CHAT);
        await present(run, from);
        return record(run, CHAT, message({ from, text, result, to, now: urgent, turn }));
    }
    /** The conversation: every replica's strand of it, merged. A message's identity is its strand and seq (`ref`). */
    async function chatOf(run) {
        const s = await stream(run, CHAT), ref = new Map(s.order.map(e => [e.record, e.ref]));
        const notes = s.records.filter(r => r.kind === 'note' && typeof r.text === 'string');
        return messages(notes).map((m, k) => ({ ...m, ref: ref.get(notes[k]) }));
    }
    async function turnsOf(run, id) { return foldTurns((await stream(run, agentStream(id))).records); }
    /**
     * The thread's sources for a member's turn (docs/agent-clis.md § a thread's sources in the prompt): its run folder's
     * `attachments.tsx`, each `<file ref>` resolved to an address against the run folder, each `<connection ref>` to the
     * connected apps of this host (`~/.commandagi/connections/<id>.connection.json`) whose integration (or kind) it names,
     * usable when `principal` holds an outreach grant for one of them in `folder`. A ref with no such app, or no grant,
     * is refused by name with why. → null when the thread attaches neither, else { files, connections, refused }.
     */
    async function sourcesOf(run, principal, folder) {
        const name = ['attachments.tsx', 'attachments.jsx'].find(n => existsSync(path.join(runDirOf(run), n)));
        if (!name) return null;
        const file = `${run.address}/${name}`;
        let doc;
        try { doc = (await declaredIn(file, await readFile(path.join(runDirOf(run), name), 'utf8'), importTextOn(here))).doc; }
        catch (e) { log(`[agents] ${run.address}: ${name} does not read: ${e.message}`); return null; }
        if (!doc?.files?.length && !doc?.connections?.length && !doc?.machines?.length) return null;
        const filesOut = (doc.files ?? []).map(f => { try { return { ref: f.ref, address: files.addressFor(f.ref, run.address) }; } catch { return { ref: f.ref, address: f.ref }; } });
        // A unit's world resolves against the run folder as a file does; its uid stays.
        const machinesOut = (doc.machines ?? []).map(m => {
            if (!m.ref) return { id: m.id };
            const at = m.ref.lastIndexOf('#');
            try { return { address: `${files.addressFor(m.ref.slice(0, at), run.address)}${m.ref.slice(at)}` }; } catch { return { address: m.ref }; }
        });
        const connections = [], refused = [];
        let apps = null, appsWhy = null;
        if (doc.connections?.length) {
            try { apps = [...(await loadConnectors(dirs.user)).values()]; } catch (e) { appsWhy = e.message; }
        }
        const grants = doc.connections?.length ? await readGrants(grantsFile).catch(() => []) : [];
        for (const { ref } of doc.connections ?? []) {
            const { integration, connection } = connectionRefOf(ref);
            if (!apps) { refused.push({ ref, why: `this host's connected apps do not read (${appsWhy})` }); continue; }
            const matching = apps.filter(a => (CONNECTOR_KINDS[a.kind]?.integration ?? a.kind) === integration && (!connection || a.id === connection));
            if (!matching.length) { refused.push({ ref, why: `this host has no connected app of ${integration}${connection ? ` named ${connection}` : ''} (~/.commandagi/connections/<id>.connection.json)` }); continue; }
            const usable = [], whys = [];
            for (const a of matching) {
                try { authorizeOutreach(grants, { principal, at: folder, app: a.id, now: now() }); usable.push(a); }
                catch (e) { whys.push(e.message); }
            }
            if (!usable.length) { refused.push({ ref, why: whys.join('; ') }); continue; }
            connections.push({ ref, account: usable.map(a => a.id).join(', '), offers: `${usable.map(a => `${a.label} through the connected app ${a.id}`).join('; ')}, with the outreach tools (outreach_send, outreach_inbox, outreach_reply)` });
        }
        return { files: filesOut, connections, refused, machines: machinesOut };
    }
    /** The agents whose turns a run holds: the ids of its `streams/agent-<id>@<replica>/` folders. */
    async function agentIdsOf(runDir) {
        const ids = new Set();
        for (const d of await readdir(path.join(runDir, 'streams'), { withFileTypes: true }).catch(() => [])) {
            const m = /^agent-([a-z0-9][a-z0-9-]*)@/.exec(d.name);
            if (d.isDirectory() && m) ids.add(m[1]);
        }
        return [...ids];
    }
    /** The run's folder on this disk. */
    const runDirOf = run => abs(run.dir, `runs/${run.id}`);
    /**
     * The turn on a message (`said`: its record) runs here only when this host is the thread's home: → its command. A
     * member's task turn (`lane`) runs on the member's own host, the one whose loop claimed the task.
     */
    async function decideTurn(run, said, principal, lane = null) {
        const message = said.ref ?? `${here.hostId}#${said.seq}`;
        const d = await threadHome.effect(runDirOf(run), lane ? 'member' : 'model', lane ? { message, host: here.hostId } : { message }, principal);
        if (d.decision !== 'run')
            throw refuse(`the turn on this message runs at the thread's home${d.at ? ` (${d.at})` : ''}: ${d.decision}${d.why ? `, ${d.why}` : ''}`, 409);
        return d.command;
    }
    /** Single turn commit boundary (CLI, program, and realtime): check shutdown, drop any persisted wake, then write chat+effects. */
    async function commitTurn(run, { on, by, text, turn: id, principal, lane = null, wakeId = null }) {
        if (closed) throw refuse('this host has closed: it starts no turn', 503);
        if (wakeId) await questionQueue.drop(wakeId);
        // The note names the turn it is the prompt of (`turn`): the thread reads the two together, and without `to` it is no post.
        return decideTurn(run, on ?? await say(run, by, text, undefined, { turn: id }), principal, lane);
    }
    /** What each sign-in last reported, its limits and a provider's refusal, read back once from the runs of a run root (each root the first time a thread there turns). */
    async function readSignInReadings(dir) {
        if (!dir || limitsRead.has(dir)) return;
        limitsRead.add(dir);
        const ids = (await readdir(abs(dir, 'runs'), { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory()).map(d => d.name);
        for (const id of ids.slice(-200)) for (const agent of await agentIdsOf(abs(dir, `runs/${id}`))) {
            const { records } = await readStream(abs(dir, `runs/${id}`), agentStream(agent).id);
            const turns = foldTurns(records);
            for (const [key, l] of Object.entries(lastLimits(turns))) noteLimit(key, l);
            for (const [key, r] of Object.entries(lastRefusals(turns))) refusals[key] = r;
        }
    }

    // ── what a principal may do with its own tools, in a folder (an address) ──
    /**
     * The sandbox of the agent's scripts: `off` for a thread started with --no-sandbox (its run.json's `agent.sandbox`,
     * so a host that starts again keeps it), else `agents.sandbox`.
     */
    async function sandboxOf(runAddress = null) {
        if (runAddress && (await readRun(runAddress).catch(() => null))?.agent?.sandbox === 'off') return 'off';
        return (await settings()).get('agents.sandbox') ?? 'os';
    }
    // A files grant on a folder's `.`: what lets a principal's own tools edit there.
    const filesGrantsOn = (grants, principal, folder) => grants.filter(g => g.principal === principal && Array.isArray(g.files) && g.files.includes('.') && typeof g.folder === 'string' && within(folder, g.folder));
    const liveAt = t => g => !g.expires || Date.parse(g.expires) > t;
    async function modeOf(principal, folder, runAddress = null) {
        if (!folder || !here.writable(folder)) return 'read';
        const projectFiles = filesGrantsOn(await readGrants(grantsFile).catch(() => []), principal, folder).some(liveAt(now()));
        return permissionMode({ projectFiles, sandbox: await sandboxOf(runAddress) });
    }
    /**
     * Each of `folders` where `principal` holds no live files grant: [{ folder, ended }] (`ended`: when its last grant
     * there ended; null when it never held one or it was revoked), in the order given. Only read: no grant is made.
     */
    async function filesGrantGaps(principal, folders) {
        const grants = await readGrants(grantsFile).catch(() => []), t = now(), gaps = [];
        for (const folder of folders) {
            const on = filesGrantsOn(grants, principal, folder);
            if (on.some(liveAt(t))) continue;
            gaps.push({ folder, ended: on.map(g => g.expires).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null });
        }
        return gaps;
    }
    async function routeSettings() {
        const s = await settings();
        const route = (s.get('agents.route') ?? CLI_IDS).filter(id => CLI_IDS.includes(id));
        return { route: route.length ? route : CLI_IDS, strategy: s.get('agents.routing') ?? 'order' };
    }

    // ── threads ──
    const running = new Map(); // run address → { turn, child, by, stopped }
    let closed = false;
    /**
     * Start a thread of a file (`of`: an address, an absolute path, or a path relative to the call's folder; absent: a
     * thread of nothing, in the call's folder). Its run goes beside the file, or in the call's folder (files.runRoot).
     * `reality: 'physical'` (a physical world only) makes it a physical run whose agent is granted the world's units;
     * otherwise it says no reality and grants nothing. `cli`: the thread's agent: `auto`, a CLI's word (its base
     * instance), an instance's id (a fork along the search path of the thread's folder) or a program's id.
     * `sandbox: 'off'` (`commandagi agents start --no-sandbox`, a person's act) runs the agent's scripts unsandboxed
     * in this thread (its run.json says so). `members`: agents (instance ids or CLI words along the search path of the
     * thread's folder) that join the thread as its agent members; `mount`: a folder, a task file or a query the thread
     * mounts (its mounts.tsx). A thread with both works its tasks with its members in parallel (./thread-tasks.mjs).
     * → { run, address, grants, members }.
     */
    async function start({ of: ofRef, reality, cli = 'auto', title, by, sandbox, members: memberIds = [], mount }) {
        if (!routes.includes(cli) && !INSTANCE_ID.test(cli ?? '')) throw refuse(`agent must be one of ${routes.join(', ')}, or an agent instance's id`, 400);
        const asked = (Array.isArray(memberIds) ? memberIds : [memberIds]).map(a => String(a).trim()).filter(Boolean);
        if (new Set(asked).size !== asked.length) throw refuse('an agent is named once among a thread\'s members', 400);
        if (sandbox !== undefined && !SANDBOXES.includes(sandbox)) throw refuse(`sandbox is ${SANDBOXES.join(' or ')}`, 400);
        parseMemberRef(by);
        if (reality !== undefined && reality !== 'physical' && reality !== 'simulation') throw refuse('reality is physical or simulation', 400);
        const file = ofRef ? await files.file(files.addressFor(ofRef, here.folder())) : null, started = iso();
        if (reality === 'physical' && !isWorld(file)) throw refuse(`a physical thread is of a physical world, not ${file?.address ?? 'nothing'}`, 422);
        const place = files.runRoot(file, here.folder());
        const label = file ? file.name ?? nameOf(file.address) : nameOf(place.root);
        // An instance is one along the search path of the folder its agent will work in: a CLI's.
        const at = file ? folderOf(file.address) : place.root;
        const instance = routes.includes(cli) ? null : await instanceOf(at, cli);
        // A thread is named by its person (`title`), or by the first words they say in it (oneTurn): never by its agent,
        // which the thread shows beside its name. A realtime agent's thread is named for the control path, which needs one.
        const named = title ? String(title).slice(0, 200) : null;
        const realtimeName = () => named ?? `${realtime.list().find(p => p.id === cli).label} · ${label}`.slice(0, 200);
        // The members and the mount are checked before anything is written: a thread an unknown member or a mount of
        // nothing refuses leaves no run.json behind (docs/next.md § agents on a host, the first live trial).
        const workDir = file ? folderOf(file.address) : place.root;
        const joining = [];
        for (const a of asked) joining.push(await memberOf(workDir, a));
        const mounted = mount === undefined || mount === null || mount === '' ? null : mountOf(mount, workDir, (ref, base) => files.addressFor(ref, base));
        if (mounted) await assertMountNames(mounted);
        let run;
        if (isRealtime(cli) && control) {
            // A realtime agent's thread is held by the control path (./control.mjs thread): a unit the agent is given
            // joins this run, so its streams land beside the conversation, written by the one recorder of the run.
            const t = await control.thread(by, { of: file?.address ?? null, title: realtimeName(), agent: { route: cli }, ...(reality ? { reality } : {}) });
            run = await readRun(t.run);
        }
        else {
            run = placed(validateRunOf({ id: `${stamp(started).toLowerCase()}-${randomBytes(2).toString('hex')}`, ...(place.ofRef ? { of: place.ofRef } : {}), ...(reality ? { reality } : {}), kind: 'thread', started, ...(named ? { title: named } : {}), agent: { route: cli, ...(sandbox === 'off' ? { sandbox } : {}) } }, file), place.root, place.abs);
            await writeText(run.dir, `runs/${run.id}/run.json`, json(run));
        }
        if (mounted) await writeFile(path.join(run.dir, 'runs', run.id, 'mounts.tsx'), await ontologyText('mounts.tsx', { mounts: [mounted] }));
        await bind(run, CHAT);
        await threadHome.open(runDirOf(run));
        await keepThread(runDirOf(run));
        const s = await settings();
        const granted = [];
        if (reality === 'physical' && s.get('threads.agentControl') !== false) {
            const principals = cli === 'auto' ? (await candidatesAt(workFolder(run))).candidates.filter(c => c.installed && c.signedIn === true).map(c => c.principal) : [instance ? instance.principal : isProgram(cli) ? programs.principal(cli) : isRealtime(cli) ? realtime.principal(cli) : agentPrincipal(cli, hostName)];
            for (const principal of principals) {
                try {
                    const g = await addGrant(grantsFile, { principal, grantedBy: await localAccount(), world: file.address, expires: new Date(now() + THREAD_GRANT_HOURS * 3600000).toISOString(), thread: run.address, note: `thread ${run.id}: its agent, until the thread closes`, issue: false });
                    granted.push({ id: g.id, principal });
                }
                catch (e) { log(`[agents] thread ${run.id}: ${principal} was not granted control: ${e.message}`); }
            }
        }
        for (const m of joining) await addMember(run, m.principal, by);
        if (joining.length && mounted) await threadTasks.open(run, by);
        // A mount given at the start waits for the first turn (members may join first); a mount written later wakes it.
        taskLoops.watchRun(run);
        return { run, address: run.address, grants: granted, members: joining.map(m => m.principal) };
    }

    // ── a thread's mounts (its run folder's mounts file; docs/formats.md § a thread's mounted tasks) ──
    const mountsDirOf = run => path.join(run.dir, 'runs', run.id);
    /** A thread's mounts, what they cover on this computer now, and its loop's state. → { mounts, path, view, loop }. */
    async function mounts({ run: runRef }) {
        const run = await readRun(runRef);
        const read = await mountsOf(mountsDirOf(run), run.address, here).catch(e => { throw refuse(`the thread's mounts file does not read: ${e.message}`, 422); });
        const view = read ? await hostMountedView({ runDir: mountsDirOf(run), runAddress: run.address, runRoot: run.root, here, synced: (await settings()).get('host.sync') ?? [] }) : null;
        return { mounts: read?.mounts ?? [], path: read?.file ?? `${run.address}/mounts.tsx`, view: view ?? { tasks: [], unreadable: [], truncated: 0 }, loop: threadTasks.active(run.address) ? { state: 'members' } : await taskLoops.status(run) };
    }
    /** Write a thread's mounts file with `change(mounts)` (→ the mounts to keep), then wake what works them. */
    async function writeMounts(run, by, change) {
        if (run.ended) throw refuse(`thread ${run.address} has ended`, 409);
        const dir = mountsDirOf(run);
        const read = await mountsOf(dir, run.address, here).catch(e => { throw refuse(`the thread's mounts file does not read: ${e.message}`, 422); });
        const name = read ? nameOf(read.file) : 'mounts.tsx';
        if (!/\.[jt]sx$/.test(name)) throw refuse(`${name} is written by hand: this host writes a mounts.tsx or mounts.jsx only`, 409);
        const before = read ? await readFile(path.join(dir, name), 'utf8') : '';
        const next = change(read?.mounts ?? []);
        // A file that imports is edited where it is, beside what it imports (./ontology.mjs `ontologyText`).
        const file = `${run.address}/${name}`, importText = importTextOn(here), imports = to => importText(file, to);
        const text = await ontologyText(file, { mounts: next }, before, imports);
        // The file runs before it is written: a mount the vocabulary refuses is refused here, by name.
        await declaredIn(file, text, imports).catch(e => { throw refuse(e.message, 400); });
        await writeFile(path.join(dir, name), text);
        // Agents added as members (start --members, join) work the mounts in their own loop; an agent that only spoke in
        // the thread is not one of them.
        if (threadTasks.active(run.address) || (await addedMembers(run)).length) await threadTasks.open(run, by);
        else await taskLoops.changed(run);
        taskLoops.watchRun(run);
        return name;
    }
    /**
     * Mount tasks to a thread, with the platform's fields (POST /threads/:id/mounts): one of `task`, `folder` or `project`
     * (a path relative to the thread's folder, or a `local://` address), each narrowed by a query (`assignee`, `labels`,
     * `status`), or the query alone; `label` names it. The mount is a line of the thread's mounts file, and an idle thread
     * with work it can take starts.
     */
    // A task given as a path or an address (else an id), and a mount label's length: the platform's (data/task-mounts.ts, routes/mcp/mounts.ts).
    const PATHLIKE = /^(?:local|cloud):\/\/|\/|\.(?:task|project)\.(?:[jt]sx|py|rs)$/i, MOUNT_LABEL_MAX = 200;
    async function mount({ run: runRef, task, folder, project, assignee, labels, status, label, by }) {
        parseMemberRef(by);
        const run = await readRun(runRef);
        const ref = (field, v) => {
            const at = files.addressFor(String(v), workFolder(run));
            if (!at.startsWith('local://')) throw refuse(`${field}: a thread of this host mounts this computer's tasks (local://…), not ${at}`, 400);
            return at;
        };
        const list = (field, v) => {
            if (v === undefined || v === null) return undefined;
            if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x)) throw refuse(`${field} is a list of words`, 400);
            return v.length ? v : undefined;
        };
        if (task && (folder || project)) throw refuse('a mount names a task, or a list (a folder, a project, a query), not both', 400);
        // A task is a path or an address, or its id: the file that id names at or under the call's folder (else the
        // thread's), the open pass, as the platform names it in its drive. `assignee: "me"` is the caller, as the platform reads it.
        const taskAt = async t => {
            if (PATHLIKE.test(String(t))) return ref('task', t);
            const within = here.folder() ?? run.root, file = await taskFileById(here.pathOf(within), String(t), here);
            if (!file) throw refuse(`no task ${t} at or under ${within}`, 404);
            return here.addressOf(file);
        };
        const me = by.startsWith('person:') ? `user:${by.slice('person:'.length)}` : by;
        const m = {
            ...(task ? { task: await taskAt(task) } : {}),
            ...(folder ? { folder: ref('folder', folder) } : {}),
            ...(project ? { project: ref('project', project) } : {}),
            ...(assignee ? { assignee: assignee === 'me' ? me : String(assignee) } : {}),
            ...(list('labels', labels) ? { labels } : {}),
            ...(list('status', status) ? { status } : {}),
        };
        if (!Object.keys(m).length) throw refuse('a mount names a task, a folder, a project or a query (assignee, labels, status)', 400);
        await assertMountNames(m);
        // A label made from what it mounts reads as the platform's (data/task-mounts.ts mountOfRequest).
        const at = m.task ?? m.folder ?? m.project;
        const made = (at ? nameOf(at) : '').replace(/\.(?:task|project)\.(?:[jt]sx|py|rs)$/i, '')
            || (m.assignee ? `assigned to ${assignee === 'me' ? 'me' : m.assignee}` : m.labels ? `labelled ${m.labels.join(', ')}` : (m.status ?? []).join(', '));
        m.label = String(label ?? '').trim().slice(0, MOUNT_LABEL_MAX) || made;
        await writeMounts(run, by, list => {
            const taken = new Set(list.map(x => x.label));
            // A label the caller gave is refused when taken; one made from what it mounts gets the next free number, as on the platform.
            if (taken.has(m.label) && String(label ?? '').trim()) throw refuse(`this thread has a mount named ${m.label}: give another label`, 409);
            for (let n = 2, base = m.label; taken.has(m.label); n++) m.label = `${base} (${n})`;
            return [...list, m];
        });
        await keepThread(runDirOf(run));
        return { mount: m, ...(await mounts({ run: run.address })) };
    }
    /** Take a mount out of a thread's mounts file by its label. → { removed }. */
    async function unmount({ run: runRef, label, by }) {
        parseMemberRef(by);
        const run = await readRun(runRef);
        let removed = false;
        const read = await mountsOf(mountsDirOf(run), run.address, here).catch(() => null);
        if (!read?.mounts.some(x => x.label === label)) return { removed, run: run.address };
        await writeMounts(run, by, list => { removed = true; return list.filter(x => x.label !== label); });
        return { removed, run: run.address };
    }
    // ── the threads this host has worked, in its own state (not a Drive file) ──
    /**
     * The run folders of the threads this host works, kept in the user level (`agent-threads.json`, readable by this
     * user only). A thread in a repository below a drive's root is not under a `runs/` this host looks in, so without
     * this record a host that starts again needs a person's `agents join` to find it (docs/agent-clis.md § a thread's
     * agent members). It is this machine's memory of work in progress, like its leases and its worktrees, not a second
     * list of the namespace: an entry whose run is gone or ended is dropped as it is read.
     */
    const threadsKeptFile = path.join(dirs.user, 'agent-threads.json');
    // The folders the host's minute tick reads for threads (what the supervisor looks under too).
    let mountingFolders = [];
    async function storedThreads() {
        try {
            const read = JSON.parse(await readFile(threadsKeptFile, 'utf8'));
            return Array.isArray(read?.runs) ? read.runs.filter(d => typeof d === 'string') : [];
        }
        catch { return []; }
    }
    /** Keep the run folder `dir`: the next start of this host looks there. A failed write is logged, never thrown. */
    async function keepThread(dir) {
        await withFileLock(threadsKeptFile, async () => {
            const runs = await storedThreads();
            if (runs.includes(dir)) return;
            await writeFile(threadsKeptFile, json({ runs: [...runs, dir] }), { mode: 0o600 });
        }).catch(e => log(`[agents] the thread at ${dir} was not kept for the host's next start: ${e.message}`));
    }
    /** The kept run folders whose thread is still here and has not ended; the rest are dropped as they are read. */
    async function keptThreads() {
        const kept = await storedThreads();
        const live = [];
        for (const dir of kept) {
            const at = here.addressOf(dir);
            const run = at ? await readRun(at).catch(() => null) : null;
            if (run && !run.ended) live.push(dir);
        }
        const dead = kept.filter(dir => !live.includes(dir));
        // Dropped under the same lock a keep takes, and only the entries read as dead: a thread kept while the check ran
        // stays.
        if (dead.length) await withFileLock(threadsKeptFile, async () => {
            const runs = (await storedThreads()).filter(dir => !dead.includes(dir));
            await writeFile(threadsKeptFile, json({ runs }), { mode: 0o600 });
        }).catch(e => log(`[agents] agent-threads.json was not pruned: ${e.message}`));
        return live;
    }
    /**
     * The threads under `folders` (`<folder>/runs/<run>/`, or a folder that is itself a synced run folder) and the run
     * folders this host has worked that mount tasks and that this host is the home of, or that have agent members of
     * this host: their run folders are watched, so a mount written while the host was stopped, or while the thread is
     * idle, wakes it. A thread with agent members of this host whose loop is not running here starts it again (the host
     * started again), unless a person stopped it (the last command of its `tasks` stream is `stop`). A host that is not
     * the thread's home works only its own members' turns: the loop takes only this host's members (§ members on other
     * hosts). Called once at the host's start and by its minute tick, as the triggers are.
     */
    async function watchMountingThreads(folders) {
        // A tick on its way when the host closes goes on after the close: a closed host takes no thread's work.
        if (closed) return;
        mountingFolders = folders;
        const ours = `@${hostSlug(hostName)}`;
        for (const runDir of await runDirsUnder(folders)) {
            if (closed) return;
            // A loop this host already holds the folder under names the thread: a second address for one folder
            // (its home, and a mounted folder that holds it) would open a second loop for the same thread.
            const at = threadTasks.loopAddress(runDir) ?? here.addressOf(runDir);
            if (!(await mountsOf(runDir, at, here).catch(() => null))) continue;
            const run = await readRun(at).catch(() => null);
            if (!run || run.ended) continue;
            const own = (await addedMembers(run)).filter(a => a.endsWith(ours));
            if ((await homeState(runDir)).home !== here.hostId && !own.length) continue;
            // A loop this process does not hold yet is a thread the host started again for: like a change from elsewhere,
            // the mounts are read once, so the work it held while the host was stopped goes on instead of waiting for a
            // write that may never come. The minute tick finds the loop held and reads nothing again — unless a mount did
            // not read, because a folder that was not there (a sync copy on its way, a folder made after the thread's
            // start) is in no watch, so its arrival has nothing else to announce it.
            const startedAgain = !taskLoops.knows(run);
            taskLoops.watchRun(run);
            if (threadTasks.active(run.address) || !own.length) {
                if ((startedAgain || taskLoops.unreadable(run)) && !threadTasks.active(run.address)) await taskLoops.changed(run).catch(e => log(`[task-loop] ${run.address}: ${e.message}`));
                continue;
            }
            const { records } = await readStream(runDir, tasksStream.id).catch(() => ({ records: [] }));
            if (records.findLast(r => r.kind === 'command' && (r.verb === 'start' || r.verb === 'stop'))?.verb === 'stop') continue;
            await threadTasks.open(run, loopPrincipal, { resumed: true }).catch(e => log(`[thread-tasks] ${run.address}: not started again: ${e.message}`));
        }
    }
    /** The run folders under `folders` and the run folders this host has worked (keptThreads). */
    async function runDirsUnder(folders) {
        const runDirs = await keptThreads();
        for (const folder of folders ?? []) {
            if (path.basename(path.dirname(folder)) === 'runs') runDirs.push(folder);
            for (const e of await readdir(path.join(folder, 'runs'), { withFileTypes: true }).catch(() => []))
                if (e.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(e.name)) runDirs.push(path.join(folder, 'runs', e.name));
        }
        return new Set(runDirs);
    }
    /**
     * The threads the host's supervisor looks at (./agent-supervisor.mjs § the supervisor a host runs): each thread the
     * host works that mounts tasks, with the folders its mounts name (where a refilled task is written and where the
     * mount reads it).
     */
    async function supervisionThreads() {
        const ours = `@${hostSlug(hostName)}`, out = [];
        const synced = (await settings()).get('host.sync') ?? [];
        for (const runDir of await runDirsUnder(mountingFolders)) {
            const at = threadTasks.loopAddress(runDir) ?? here.addressOf(runDir);
            const read = await mountsOf(runDir, at, here).catch(() => null);
            if (!read?.mounts?.length) continue;
            const run = await readRun(at).catch(() => null);
            if (!run || run.ended) continue;
            const own = (await addedMembers(run)).filter(a => a.endsWith(ours));
            if ((await homeState(runDir)).home !== here.hostId && !own.length) continue;
            const folders = [];
            for (const m of read.mounts) {
                if (!m.folder) continue;
                const at = syncedCopy(resolveRef(read.file, m.folder), synced);
                if (at.startsWith('local://')) folders.push({ address: at, path: here.pathOf(at) });
            }
            out.push({ run, folders, members: own.length });
        }
        return out;
    }

    /**
     * The threads this host holds for the trace judge's follower (./trace-judge.mjs createTraceJudgeFollower): each
     * thread that has not ended, has agent members, and is homed here or has a member of this host.
     * -> [{ address, runDir, members: [agent principal] }]
     */
    async function heldThreads() {
        const ours = `@${hostSlug(hostName)}`, out = [];
        for (const runDir of await runDirsUnder(mountingFolders)) {
            const at = threadTasks.loopAddress(runDir) ?? here.addressOf(runDir);
            const run = at ? await readRun(at).catch(() => null) : null;
            if (!run || run.ended) continue;
            const members = await membersNow(run);
            if (!members.length) continue;
            if ((await homeState(runDir)).home !== here.hostId && !members.some(a => a.endsWith(ours))) continue;
            out.push({ address: run.address, runDir, members });
        }
        return out;
    }

    // ── a thread's agent members (members.jsonl): an agent may be a member of several threads ──
    /** The CLI agent `id` (an instance's id or a CLI's word) along the search path of `folder`, as a member. */
    async function memberOf(folder, id) {
        const c = (await candidatesAt(folder)).candidates.find(x => x.id === id || x.route === id);
        if (!c) throw refuse(`${id} is not an agent CLI along the search path of ${folder}`, 400);
        return c;
    }
    async function membersNow(run) {
        return membersAt(parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records).agents.map(a => `agent:${a}`);
    }
    const addedLine = r => r.event !== 'join' || r.reason?.startsWith('added by ');
    /**
     * The agents seated in a thread (addMember's `join`, not yet left), each with whether it observes: an observer's
     * privileges, as the platform records them, give it no turn (`submit`). → [{ id, observer }], in join order.
     */
    async function seatedMembers(run) {
        const records = parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records.filter(addedLine);
        const observes = new Set(membershipsOf(records).filter(m => m.kind === 'agent' && Array.isArray(m.privileges) && !m.privileges.includes('submit')).map(m => m.id));
        return membersAt(records).agents.map(id => ({ id, observer: observes.has(id) }));
    }
    /** The agents added to a thread as working members: not those that only spoke in it, nor its observers. */
    async function addedMembers(run) {
        return (await seatedMembers(run)).filter(m => !m.observer).map(m => m.id);
    }
    /** The clock of each added member's join: a member that left and joined again, its last join. → Map<principal, hlc>. */
    async function joinTimes(run) {
        const records = parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records.filter(addedLine);
        return new Map(membershipsOf(records).filter(m => m.kind === 'agent' && m.left === null).map(m => [m.key, m.joinClock]));
    }
    /** An agent in the thread only by speaking is not a member yet: its `join` here is a line after that one. */
    async function addMember(run, principal, by, fields) {
        if ((await seatedMembers(run)).some(m => m.id === principal.slice('agent:'.length))) return false;
        await recordMember(run, 'join', principal, `added by ${by}`, fields, { by, turn: turnOfRunning(run, by) });
        return true;
    }
    /**
     * An agent joins a thread as a member (`commandagi agents join --run R --member A`): a `join` in its members.jsonl.
     * An agent file that declares its `supervisor` gives that as the join's default; supervise overrides it later.
     * A thread that mounts tasks gives it tasks from the next round. An agent that only spoke in the thread becomes a
     * working member the same way, and a supervisor already named for it stands. `joined` is false for a working
     * member. `role` is the platform's seat role: a `participant` (the default) works the thread; an `observer` reads it
     * and gets no turn and no task (its join carries the platform's view privileges). → { run, member, role, joined }.
     */
    async function join({ run: runRef, member, role = 'participant', by }) {
        parseMemberRef(by);
        if (!SEAT_ROLES.includes(role)) throw refuse(`role is ${SEAT_ROLES.join(' or ')}`, 400);
        const run = await readRun(runRef);
        if (run.ended) throw refuse(`thread ${run.address} has ended`, 409);
        const m = await memberOf(workFolder(run), String(member ?? '').trim());
        const records = parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records;
        const named = membershipsOf(records).find(x => x.key === m.principal && x.left === null)?.supervisor;
        const instance = (await instancesAt(workFolder(run))).instances.find(i => i.principal === m.principal);
        const declared = named ? null : instance?.supervisor;
        // The join names the agent's own file, so the run opens it wherever the run is read (runs.js MEMBERSHIP_FIELDS).
        const file = isAddress(instance?.file) && /\/agent\.(tsx|jsx|py|rs)$/.test(instance.file) ? instance.file : null;
        const fields = { ...(declared ? { supervisor: declared } : {}), ...(file ? { file } : {}), ...(role === 'observer' ? { privileges: [...OBSERVER_PRIVILEGES] } : {}) };
        const joined = await addMember(run, m.principal, by, Object.keys(fields).length ? fields : undefined);
        await keepThread(runDirOf(run));
        if (role === 'participant') await threadTasks.open(run, by);
        return { run: run.address, member: m.principal, role, joined };
    }
    /**
     * A seat by the platform's request ({ threadId, agentId, role }: `seat_agent`, POST /threads/:id/members), here a
     * thread of this host (`threadId` its run address), with the platform's answer: { ok, agentId, role, granted } (a
     * seat on a host grants nothing: its grants are their own acts), or { ok, alreadyMember } for an agent seated now.
     * The caller is a person, or an agent working in the thread: it seats as itself, recorded with its principal.
     */
    async function seat({ threadId, agentId, role = 'participant', by }) {
        await assertSeats(threadId, by);
        const out = await join({ run: threadId, member: agentId, role, by });
        return out.joined ? { ok: true, agentId, role, granted: [] } : { ok: true, alreadyMember: true };
    }
    /**
     * The platform's unseat (`unseat_agent`, DELETE /threads/:id/members/agent/:agentId) of a host's thread: → { ok },
     * or a 404 for an agent that is no member, as the platform answers.
     */
    async function unseat({ threadId, agentId, by }) {
        await assertSeats(threadId, by);
        const out = await leave({ run: threadId, member: agentId, by });
        if (!out.left) throw refuse(`not_a_member: ${agentId} is no member of ${out.run}`, 404);
        return { ok: true };
    }
    /**
     * The lineage along a folder's search path, in the platform's shape (`list_agents`, GET /agents/lineage): the CLI
     * harnesses this host runs, each with its base, and the agents of the folder's `agents/<id>/agent.tsx` files with
     * `harness`, `base` and `parentId` (null: forked from the base). `problems`: the agent files that are no agent.
     */
    async function agentLineage({ folder }) {
        const { instances, problems } = await instancesAt(folder);
        const harnessOfCli = cli => AGENT_CLIS[cli].principal;
        const harnesses = CLI_IDS.map(cli => ({ id: harnessOfCli(cli), label: AGENT_CLIS[cli].label, kind: 'cli', bases: [{ id: harnessOfCli(cli), address: `cloud://home/user-commandagi/global/agents/${harnessOfCli(cli)}`, harness: harnessOfCli(cli), name: AGENT_CLIS[cli].label, model: null }] }));
        const forks = instances.filter(i => !within(i.address, GLOBAL));
        return { harnesses, instances: forks.map(i => ({ id: i.id, name: i.label, harness: harnessOfCli(i.cli), base: harnessOfCli(i.cli), parentId: i.parentId, model: i.model, address: i.address, principal: i.principal })), problems };
    }
    /**
     * A new agent as one act (the agents app's "new agent"): its file `agents/<id>/agent.tsx` in the call's folder, and,
     * when this host is signed in, its fork in the account (`POST /agents/:id/fork`, which gets the file's address as
     * `ref`). The act is recorded once with its principal before the file is written. If the account refuses the fork,
     * the file is removed again; there is never a file with no account agent, nor the reverse. -> { agent, path, account }.
     */
    async function newAgent({ parent, name, instructions, model, by }) {
        if (typeof parent !== 'string' || !parent) throw refuse('a new agent needs parent: a base\'s id', 400);
        const folder = here.need().replace(/\/+$/, ''), { harnesses, instances } = await agentLineage({ folder });
        const base = harnesses.flatMap(h => h.bases).find(b => b.id === parent), up = instances.find(i => i.id === parent);
        if (!base && !up) throw refuse(`no agent ${parent} along the search path of ${folder}, and no base of that id`, 404);
        const label = String(name ?? '').trim() || (up?.name ?? base.name);
        const id = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
        if (!id) throw refuse('the name has no letter or digit to make the agent\'s id from', 400);
        const at = `${folder}/agents/${id}/agent.tsx`, target = await writeTarget(here, at);
        if (instances.some(i => i.id === id) || await stat(target).catch(() => null))
            throw Object.assign(refuse(`agents/${id} is taken along the search path of ${folder}: give the agent another name`, 409), { code: 'name_taken' });
        const doc = { parent: up?.address ?? base.address, name: label, ...(typeof instructions === 'string' ? { instructions } : {}), ...(typeof model === 'string' && model ? { model } : {}) };
        const bytes = Buffer.from(await ontologyText('agent.tsx', doc), 'utf8');
        const { api, apiKey } = await accountCredential().catch(() => ({ api: null, apiKey: null }));
        await writeExpectedFile(target, at, null, bytes, (from, to) => recordWrite(dirs.user, { principal: by }, { action: 'new_agent', path: at, from, to, size: bytes.length, parent, account: !!apiKey }));
        if (!apiKey) return { agent: (await agentLineage({ folder })).instances.find(i => i.id === id) ?? null, path: at, account: null };
        let fork;
        try {
            const r = await doFetch(`${api}/v1/agents/${encodeURIComponent(up?.base ?? base.id)}/fork`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: label, ref: at, ...(typeof instructions === 'string' ? { instructions } : {}), ...(typeof model === 'string' && model ? { model } : {}) }) });
            const body = await r.json().catch(() => ({}));
            if (!r.ok) throw Object.assign(new Error(`the account refused the fork (${r.status}${body.error ? ` ${body.error}` : ''}${body.detail ? `: ${body.detail}` : ''})`), { status: 422, code: 'account_refused' });
            fork = body.agent;
        }
        catch (e) {
            await rm(target, { force: true });
            await recordWrite(dirs.user, { principal: by }, { action: 'new_agent_undone', path: at, reason: e.message });
            throw e.code ? e : Object.assign(new Error(`the account did not answer the fork (${e.message})`), { status: 502, code: 'account_unreachable' });
        }
        return { agent: (await agentLineage({ folder })).instances.find(i => i.id === id) ?? null, path: at, account: fork?.id ?? null };
    }
    /** Who may seat and unseat in a thread: a person, or an agent seated in it as a participant (the platform's manager). */
    async function assertSeats(threadId, by) {
        const { kind, id } = parseMemberRef(by);
        if (kind === 'person') return;
        const run = await readRun(threadId);
        if (kind !== 'agent' || !(await addedMembers(run)).includes(id)) throw refuse(`${by} is not a working member of ${run.address}: a seat is the act of a person or of an agent working in the thread`, 403);
    }
    /**
     * Name the supervisor of an agent in a thread (docs/questions.md): who answers the questions it assigns to
     * role:supervisor. Any member's act; `supervisor` is agent:<id> or person:<id>. A `change` of the agent's membership
     * in members.jsonl (a `join` when it is not in the thread yet). → { run, member, supervisor }.
     */
    async function supervise({ run: runRef, member, supervisor, by }) {
        if (!parseMemberRef(by)) throw refuse('a supervisor is named by a proven principal', 403);
        const run = await readRun(runRef);
        const id = String(member ?? '').trim();
        const candidate = await memberOf(workFolder(run), id).catch(() => null);
        const principal = candidate?.principal ?? (id.startsWith('agent:') ? id : null);
        if (!principal) throw refuse(`${id} is not an agent of this thread`, 400);
        try { if (parseMemberRef(supervisor).kind === 'contract') throw Error(); }
        catch { throw refuse('a supervisor is agent:<id> or person:<id>', 400); }
        const present = (await membersNow(run)).includes(principal);
        await appendMemberLine(abs(run.dir, membersPath(run.id)), { event: present ? 'change' : 'join', who: principal, reason: `supervisor named by ${by}`, fields: { supervisor } }, { now });
        return { run: run.address, member: principal, supervisor };
    }
    /** An agent leaves a thread: a `leave` in members.jsonl; its running turn there is stopped and its claims let go. */
    async function leave({ run: runRef, member, by }) {
        parseMemberRef(by);
        const run = await readRun(runRef);
        const id = String(member ?? '').trim();
        const principal = (await membersNow(run)).find(p => p === id || p === `agent:${id}` || p.startsWith(`agent:${id}@`));
        if (!principal) return { run: run.address, member: id, left: false };
        await recordMember(run, 'leave', principal, `removed by ${by}`);
        await threadTasks.left(run, principal.slice('agent:'.length).split('@')[0], by);
        return { run: run.address, member: principal, left: true };
    }

    // ── the task loop (./task-loop.mjs): a thread that mounts tasks works through them, as a thread on the platform ──
    const loopPrincipal = taskLoopPrincipal(hostName);
    const settling = new Set(); // run addresses whose turn ended and whose loop is deciding what comes next
    const startingCounts = new Map(); // run address → non-lane turns currently entering oneTurn before running.set
    const startingContinuations = new Set(); // run addresses with a task-loop continuation scheduled via setImmediate
    const questionTurnsFile = path.join(dirs.user, 'agent-question-turns.json');
    const isThreadTurnBusy = address => running.has(address) || settling.has(address) || startingCounts.has(address) || startingContinuations.has(address);
    const questionQueue = createQuestionTurnQueue({
        file: questionTurnsFile,
        now,
        log,
        isBusy: isThreadTurnBusy,
        runTurn: entry => turn({ run: entry.run, text: entry.goal, by: entry.by ?? loopPrincipal, cli: entry.cli, on: entry.on ?? null, wakeId: entry.id })
            .catch(e => log(`[questions] ${entry.run}: ${entry.cli} was not given its turn: ${e.message}`)),
    });
    const taskLoops = createHostTaskLoops({
        here, watches, log,
        // A cloud mount reads the copy this host syncs with it; without the pairs it reads as unreachable.
        synced: async () => (await settings()).get('host.sync') ?? [],
        // The machine's rule (packages/domain/world/task-loop.js): a turn that ends with the agent's question open in
        // the thread pauses the loop. The answer's own turn (questionAnswered) ends with it answered, and the loop goes on.
        waitingForHuman: async run => (await readRunQuestions(runDirOf(run)).catch(() => null))?.questions
            .some(q => q.state === 'open' && q.from.startsWith('agent:')) ?? false,
        thread: {
            say: (run, text) => say(run, loopPrincipal, text),
            turn: (run, goal) => turn({ run: run.address, text: goal, by: loopPrincipal }),
            // A thread whose agent members work its tasks runs their loop (./thread-tasks.mjs), never this one.
            running: run => isThreadTurnBusy(run.address) || questionQueue.busy(run.address) || threadTasks.active(run.address),
            ended: run => !!run.ended,
        },
    });

    // ── questions (docs/questions.md): records of the thread's conversation that wait for an answer ──
    /** The section of a turn's context about the thread's questions (annotations.js questionsContext). */
    async function questionsSection(run, principal) {
        const got = await readRunQuestions(runDirOf(run)).catch(() => null);
        const open = (got?.questions ?? []).filter(q => q.state === 'open');
        return questionsContext({ waiting: open.filter(q => q.waitsFor.includes(principal)), asked: open.filter(q => q.from === principal) });
    }
    /** The agent of this host along a thread's folder whose principal is `ref` (an instance or a CLI's base), or null. */
    async function agentNamed(run, ref) {
        if (!ref?.startsWith('agent:')) return null;
        const { candidates } = await candidatesAt(workFolder(run)).catch(() => ({ candidates: [] }));
        return candidates.find(c => c.principal === ref) ?? null;
    }
    /**
     * One turn of `agent` (a candidate) in the thread: now, or when the turn there ends. Persisted before scheduling
     * (`./question-turns.mjs`) so crashes or concurrent `waitsFor` notifications never drop or collide on 409. A
     * question's turn is asked by the loop's principal; an answer's turn (`by`, `on`) is the answerer's, prompted by
     * the answer already in the conversation, so the asking agent carries on: no note of the loop's, no member that
     * only relayed it.
     */
    function questionTurn(run, agent, goal, { kind, questionId, by, on } = {}) {
        return questionQueue.enqueue({ run: run.address, kind, questionId, cli: agent.route, principal: agent.principal, goal, ...(by ? { by, on } : {}) });
    }
    async function validatePendingQuestionTurn(entry) {
        if (closed) return false;
        const run = await readRun(entry.run).catch(() => null);
        if (!run || run.ended) return false;
        const runDir = runDirOf(run);
        const hs = await homeState(runDir).catch(() => null);
        if (hs?.home && hs.home !== here.hostId) return false;
        const got = await readRunQuestions(runDir).catch(() => null);
        const q = got?.questions?.find(x => x.id === entry.questionId);
        if (!q) return false;
        const { candidates } = await candidatesAt(workFolder(run)).catch(() => ({ candidates: [] }));
        const candidate = (entry.principal ? candidates.find(c => c.principal === entry.principal) : null)
            ?? candidates.find(c => c.route === entry.cli);
        if (!candidate) return false;
        if (entry.kind === 'asked') return q.state === 'open' && q.waitsFor.includes(candidate.principal);
        if (entry.kind === 'answered') {
            if (q.state !== 'answered' || q.from !== candidate.principal) return false;
            if (entry.on?.ref && hs?.order) {
                const intent = intentFor(hs.order, 'model', { message: entry.on.ref });
                if (intent && effectDecision(hs.order, { self: here.hostId }, intent.ref).decision !== 'run') return false;
            }
            return true;
        }
        return false;
    }
    let resuming = null;
    function resumeQuestionTurns() {
        resuming ??= questionQueue.restore(validatePendingQuestionTurn).finally(() => { resuming = null; });
        return resuming;
    }
    /** The answer to `q` as a message of the conversation (its strand's ref), which an answer's turn is the turn on. */
    async function answerNote(run, q) {
        const s = await stream(run, CHAT), ref = new Map(s.order.map(e => [e.record, e.ref]));
        const r = s.records.filter(x => x.kind === 'note' && x.re === q.id && x.from === q.answer.from).at(-1);
        return r && ref.get(r) ? { ref: ref.get(r) } : null;
    }
    /**
     * A question was asked in a thread of this host: each agent of this host it waits for (an assignee, or the asker's
     * supervisor) gets a turn to answer it. → the agents woken.
     */
    async function questionAsked({ address, question: q }) {
        const run = await readRun(address).catch(() => null);
        if (!run || run.ended) return [];
        const woke = [];
        for (const ref of q.waitsFor) {
            const agent = await agentNamed(run, ref);
            if (agent && await questionTurn(run, agent, `${q.from} asks you, in this thread (question ${q.id}): "${q.text}"${q.options.length ? ` Options: ${q.options.map(o => q.meanings[o] ? `${o} (${q.meanings[o]})` : o).join(' | ')}.` : ''} Answer it with answer_question.`, { kind: 'asked', questionId: q.id })) woke.push(ref);
        }
        return woke;
    }
    /** A question of a thread of this host was answered: the agent of this host that asked it gets a turn with the answer. */
    async function questionAnswered({ address, question: q }) {
        const run = await readRun(address).catch(() => null);
        if (!run || run.ended || !q.answer || q.answer.from === q.from) return null;
        const agent = await agentNamed(run, q.from);
        if (!agent) return null;
        const on = await answerNote(run, q);
        return (await questionTurn(run, agent, `${q.answer.from} answered your question ${q.id} ("${q.text}"): ${q.answer.option ?? q.answer.text}${q.answer.option && q.answer.text !== q.answer.option ? ` — ${q.answer.text}` : ''}. Go on with your work.`, { kind: 'answered', questionId: q.id, ...(on ? { by: q.answer.from, on } : {}) })) ? q.from : null;
    }
    /** The writer of a thread of this host for a note of its conversation (./questions.mjs), or null for any other run. */
    async function noteWriter(address) {
        const run = await readRun(address).catch(() => null);
        if (!run) return null;
        const w = writerOf(run);
        if (w) return w;
        return { note: async r => { await bind(run, CHAT); await present(run, r.from); return record(run, CHAT, r); } };
    }

    /**
     * One turn: `text` said in the thread by `by`, handed to the thread's CLI (or the one routing picks), recorded as it
     * goes. `onEvent(e)` sees every normalized event as it comes. → { turn, cli, state, text, reason }. A thread that
     * mounts tasks starts each turn with its mounted work in the agent's context, and when the turn ends its task loop
     * may ask the next one (a continuation, by the loop's principal).
     */
    async function turn(args) {
        const startKey = !args.lane && typeof args.run === 'string' && args.run.startsWith('local://')
            ? args.run.replace(/\/run\.json$/, '')
            : null;
        if (startKey) startingCounts.set(startKey, (startingCounts.get(startKey) ?? 0) + 1);
        const clearStarting = () => {
            if (!startKey) return;
            const n = (startingCounts.get(startKey) ?? 0) - 1;
            if (n > 0) startingCounts.set(startKey, n);
            else startingCounts.delete(startKey);
        };
        let end, failed = false, hitConflict = false, isShutdown = false;
        try {
            end = await oneTurn(args);
        }
        catch (e) {
            failed = true;
            isShutdown = closed || e?.status === 503;
            hitConflict = e?.status === 409 && /already has a turn running/.test(e.message ?? '');
            throw e;
        }
        finally {
            const addr = startKey ?? (await readRun(args.run).catch(() => null))?.address ?? null;
            if (closed || isShutdown || hitConflict) {
                clearStarting();
                // Shutting down preserves unstarted wakes on disk; a 409 conflict requeues ahead of other waiting wakes
                // so the active turn drains it on completion.
                if (addr && !args.lane) {
                    await questionQueue.finish(addr, args.wakeId ?? null, { dropOnDisk: false, hitConflict })
                        .catch(e => log(`[questions] ${addr}: ${e.message}`));
                }
            }
            else if (args.lane) {
                clearStarting();
            }
            else {
                const run = await readRun(args.run).catch(() => null);
                const runAddr = run?.address ?? addr;
                let goal = null;
                if (!failed && run && !run.ended) {
                    settling.add(run.address);
                    clearStarting();
                    // A thread whose members work its tasks continues through its own loop (./thread-tasks.mjs), not this one.
                    try { goal = threadTasks.active(run.address) ? null : await taskLoops.afterTurn(run, args.by); }
                    finally { settling.delete(run.address); }
                }
                else {
                    clearStarting();
                }
                if (runAddr) {
                    // A question asked or answered during the turn gives its agent the next turn; the loop goes on after that one.
                    const drained = await questionQueue.finish(runAddr, args.wakeId ?? null, { dropOnDisk: true, purgeThread: !!run?.ended })
                        .catch(e => { log(`[questions] ${runAddr}: ${e.message}`); return false; });
                    if (!drained && !closed && goal && run && !run.ended) {
                        startingContinuations.add(run.address);
                        setImmediate(() => {
                            startingContinuations.delete(run.address);
                            if (!closed) void turn({ run: run.address, text: goal, by: loopPrincipal }).catch(e => log(`[task-loop] ${run.address}: the next turn was not started: ${e.message}`));
                        });
                    }
                }
            }
        }
        return end;
    }

    /**
     * `lane` (a member's turn on its task, ./thread-tasks.mjs): { agent (the member: one turn of each in a thread at
     * once), context (the members' section of the system prompt, in place of the mounted work), folder (the task's
     * folder: the tools' default), cwd (the task's worktree), fence (with a worktree: the repository the thread mounts,
     * which the member's tools but task_update do not write), session (the member's session on that task, or null) }.
     */
    async function oneTurn({ run: runRef, text, by, cli: asked = null, on = null, onEvent = () => { }, lane = null, wakeId = null }) {
        parseMemberRef(by);
        if (closed) throw refuse('this host has closed: it starts no turn', 503);
        if (typeof text !== 'string' || !text.trim()) throw refuse('a turn needs text', 400);
        const run = await readRun(runRef);
        if (run.ended) throw refuse(`thread ${run.address} has ended`, 409);
        const key = lane ? `${run.address}#${lane.agent}` : run.address;
        if (running.has(key) || (!lane && questionQueue.isStartingOther(key, wakeId)))
            throw refuse(`thread ${run.address} already has a turn running${lane ? ` of ${lane.agent}` : ''}; stop it or wait`, 409);
        // `open`: the tool calls the CLI started and has not had an answer to; an interrupt waits until there is none.
        const slot = { by, stopped: false, child: null, turn: null, open: new Set(), interrupt: null, waits: new AbortController(), ended: null, end: null };
        slot.ended = new Promise(r => { slot.end = r; });
        running.set(key, slot);
        const folder = lane?.folder ?? workFolder(run);
        try {
            // A thread its person did not name is named by the first words they say in it (its first line, cut short), as
            // the cloud names a thread by its first message; an agent's or the loop's words never name it.
            if (!run.title && !writerOf(run) && by.startsWith('person:')) {
                const title = titleFromWords(text);
                const was = title ? await readText(run.dir, `runs/${run.id}/run.json`) : null;
                if (was !== null) await writeText(run.dir, `runs/${run.id}/run.json`, json({ ...JSON.parse(was), title })).catch(e => log(`[agents] ${run.address}: the thread was not named: ${e.message}`));
            }
            const mounted = lane ? lane.context : await taskLoops.contextForTurn(run);
            const program = asked ?? run.agent.route;
            if (lane && (isProgram(program) || isRealtime(program))) throw refuse('a member that works a thread\'s tasks is an agent CLI', 400);
            if (isProgram(program)) return await programTurn({ run, harness: program, text, by, on, slot, folder, onEvent, wakeId });
            if (isRealtime(program)) return await realtimeTurn({ run, harness: program, text, by, on, slot, onEvent, wakeId });
            // Before the candidates, so a host that started again routes on what its runs say of each sign-in.
            await readSignInReadings(run.dir);
            const { candidates } = await candidatesAt(folder);
            const { route, strategy } = await routeSettings();
            const policy = await policyOf();
            // A program's turns are not the previous turns of a CLI: they ask no model and route none.
            const previous = [];
            for (const a of await agentIdsOf(runDirOf(run))) if (!isProgram(a) && !isRealtime(a)) previous.push(...(await turnsOf(run, a)));
            previous.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
            let chosen, reason, verdict;
            const wanted = asked ?? (run.agent.route === 'auto' ? null : run.agent.route);
            if (wanted) {
                const c = candidates.find(x => x.route === wanted);
                if (!c) throw refuse(asked && !INSTANCE_ID.test(asked) ? `agent must be one of ${[...CLI_IDS, ...programs.ids].join(', ')}, or an agent instance's id` : `${wanted} is not an agent along the search path of ${folder}: no agents/${wanted}/agent.tsx whose lineage reaches a CLI harness or a program harness it runs`, asked ? 400 : 409);
                const label = `${c.label}${c.signIn ? ` (sign-in ${c.signIn})` : ''}`;
                if (!c.installed) throw refuse(`${AGENT_CLIS[c.cli].label} is not installed on this computer`, 409);
                if (c.missing) throw refuse(`${c.id} runs on the sign-in ${c.signIn}, which this computer does not have: run \`commandagi agents signin ${c.signIn} --cli ${AGENT_CLIS[c.cli].principal}\` in a terminal`, 409);
                if (c.via && c.signedIn === false) throw refuse(noRouteKey(c), 409);
                if (c.via) await assertRouteBudget(c);
                if (c.signedIn === false) throw refuse(c.signIn ? `${label} is not signed in: run \`commandagi agents signin ${c.signIn} --cli ${AGENT_CLIS[c.cli].principal}\` in a terminal` : `${label} is not signed in: run \`${AGENT_CLIS[c.cli].login}\` in a terminal`, 409);
                // Cursor reads its MCP servers only from `.cursor/mcp.json` in its config folder, and the host writes
                // none of the person's: its agent runs on a sign-in, which is the host's folder.
                if (c.cli === 'cursor-agent' && !c.signIn) throw refuse(`${label} runs on a sign-in of its own: Cursor reads CommandAGI's tools only from \`.cursor/mcp.json\` in its config folder, and this host does not write yours. Run \`commandagi agents signin cursor-agent-<your email> --cli cursor-agent\`, then bind ${c.id} to it in \`agents.signIns\``, 409);
                if (c.refused) throw Object.assign(refuse(`${label}: ${c.refused.why} Sign in again with an account the provider accepts, or route to another provider`, 409), { code: 'refused' });
                // A turn asked of one instance by name is not routed, but the usage policy holds for it as for any.
                await freshen([c], policy);
                verdict = c.via ? { allowed: true } : usageAllows({ cli: c.cli, signIn: c.signIn, policy, limits, now: now() });
                if (!verdict.allowed) {
                    await recordPolicy(run, c, `t-${randomBytes(6).toString('hex')}`, verdict, { refused: true });
                    throw Object.assign(refuse(`${label}: the usage policy gives it no turn now: ${verdict.why}`, 409), { code: 'usage_policy' });
                }
                chosen = c; reason = 'the thread\'s agent';
            }
            else {
                const lastAgent = previous.at(-1)?.agent ?? null;
                await freshen(candidates.filter(c => c.installed && c.signedIn === true && !c.refused), policy, { unread: true });
                // `auto` routes among sign-ins by their plans' windows; an agent on an API route is asked by name or as a member.
                const pick = chooseCli({ candidates: candidates.filter(c => !c.via), route, strategy, limits, policy, prefer: candidates.find(c => c.principal === lastAgent)?.id ?? null, now: now() });
                if (!pick.agent) {
                    const turnId = `t-${randomBytes(6).toString('hex')}`;
                    for (const c of candidates) if (pick.verdicts[c.id] && !pick.verdicts[c.id].allowed) await recordPolicy(run, c, turnId, pick.verdicts[c.id], { refused: true });
                    throw Object.assign(refuse(pick.reason, 409), Object.values(pick.verdicts).some(v => !v.allowed) ? { code: 'usage_policy' } : {});
                }
                chosen = candidates.find(c => c.id === pick.agent);
                reason = pick.reason;
                verdict = pick.verdicts[pick.agent];
            }
            const cli = chosen.cli, principal = chosen.principal, mode = await modeOf(principal, folder, run.address);
            const signDir = chosen.signIn ? signInFolder(dirs.user, cli, chosen.signIn) : null;
            const history = await chatOf(run);
            const id = `t-${randomBytes(6).toString('hex')}`;
            const command = await commitTurn(run, { on, by, text, turn: id, principal, lane, wakeId });
            // A member starts each task afresh (its worktree is another folder) and resumes its own session on it.
            const session = lane ? lane.session ?? null : lastSession(previous, principal, chosen.signIn);
            const handover = !lane && !session && history.length > 0;
            const sources = await sourcesOf(run, principal, folder);
            const system = contextPrompt({ principal, run: run.address, of: run.of === undefined ? null : files.addressFor(run.of, run.address), project: folder, mode, instructions: chosen.instructions });
            const turnContext = [sources ? sourcesSection(sources) : '', mounted, await questionsSection(run, principal)].filter(Boolean).join('\n\n');
            slot.turn = id;
            slot.agent = principal;
            slot.stream = chosen.route;
            const turns = agentStream(chosen.route);
            await bind(run, turns);
            // The agent that a prompt brings into the thread joins by that prompt's sender and turn (§ members).
            await present(run, principal, { by, turn: id });
            // The usage policy's decision and the reading it was based on, before anything is sent.
            await recordPolicy(run, chosen, id, verdict);
            // What the prompt names of the thread's sources, and each connection refused to the member, before it is sent.
            if (sources) await record(run, turns, turnEvent(id, { type: 'sources', ...sourcesRecord(sources) }));
            const digest = handover ? await handoverDigest({ run, turns, turn: id, history, onEvent }) : null;
            const promptText = handover ? handoverPrompt(history, text, { digest }) : text;
            const turnText = turnContext ? `${turnContext}\n\n${promptText}` : promptText;
            const stdin = contextualPrompt(cli, turnText, { system, session });
            const model = cliModel(cli, chosen.model), effort = cliEffort(cli, chosen.effort);
            const api = chosen.via ? routeAt(cli, chosen.model) : null;
            // The account a routed turn bills is read before the prompt is recorded, so the record names it: reading a
            // key file sends nothing, and a turn cannot move to another account after this.
            // A CLI with no sign-in of its own runs on its service account's key (serviceKeyOf), named in the record the same way.
            const own = !api && !signDir ? await serviceKeyOf(cli) : null;
            const billing = api ? await routeKeyOf(api, chosen.account ?? null) : own;
            // The thread's VPN exit (docs/vpn.md § agent threads): null when vpn.exit is off; a refusal (fail-closed) ends
            // the turn before anything is sent.
            const net = await egress({ principal, run: run.address });
            // The prompt is recorded before the CLI starts.
            await record(run, turns, promptCommand({ turn: id, by, agent: principal, cli, mode, session, model, effort, signIn: chosen.signIn, via: api?.route, account: billing?.account, stdinSha256: sha(stdin), handover, digest: digest ? { model: digest.model, inputSha256: digest.inputSha256 } : undefined, route: run.agent.route === 'auto' ? reason : undefined, exit: net?.exit?.name }));
            onEvent({ type: 'turn', turn: id, cli, agent: chosen.id, principal, mode, reason, ...(chosen.signIn ? { signIn: chosen.signIn } : {}) });
            const dir = await privateDir(id), token = mint(principal, 24 * 3600000, folder, run.address, lane?.fence ?? null, lane?.tree ?? lane?.cwd ?? null, { model: chosen.model ?? null, effort: effort ?? null });
            const credentialFile = path.join(dir, 'credential');
            let outcome;
            const events = [], reader = streamReader(cli);
            // A sign-in kept in the account is this host's for the turn: its lease taken, its files restored.
            const synced = await signInSync.begin(cli, chosen.signIn, { signal: slot.waits.signal, waitMs: signInWaitMs, onWait: h => onEvent({ type: 'waiting', for: describeLockHolder(h) }) }).catch(e => ({ error: e.message, code: e.code, stopped: e.name === 'AbortError' }));
            if (synced?.stopped) outcome = { state: 'stopped' };
            else if (synced?.code === 'sign-in-wait') outcome = { state: 'failed', error: `${synced.error}: the turn gave up after ${Math.round(signInWaitMs / 1000)} s` };
            else if (synced?.error) outcome = { state: 'failed', error: `the sign-in ${chosen.signIn} kept in the account: ${synced.error}` };
            // The authority files the turn could change, and where it ran: its end judges what changed (settleAuthority).
            let before = null, turnCwd = null, startup = null;
            try {
                await writePrivate(credentialFile, token + '\n');
                const baseSettings = cli === 'gemini' ? await readGeminiSystemSettings(env) : cli === 'cursor-agent' ? await readCursorMcp(signDir) : null;
                // An API route: its key in the child's environment only, its own CLI home, its price for the turn's usage.
                let routed = null, price = null;
                if (api && !outcome) {
                    const key = billing?.key;
                    if (!key) outcome = { state: 'failed', error: noRouteKey({ ...chosen, ...(billing?.account ? { account: billing.account } : {}) }) };
                    else {
                        const routeHome = path.join(dirs.user, 'agent-routes', chosen.id);
                        await mkdir(routeHome, { recursive: true, mode: 0o700 });
                        const move = routeLaunch(cli, api, { home: routeHome });
                        routed = { args: move.args, env: { ...move.env, [move.key.var]: key } };
                        price = await routePrice(api);
                    }
                }
                const plan = launchPlan(cli, { mode, model, effort, session, mcp: relayFor(credentialFile), system: cli === 'gemini' ? null : system, mcpFile: cli === 'cursor-agent' ? cursorMcpFile(signDir) : null, settingsFile: path.join(dir, 'gemini-settings.json'), baseSettings, overrides: routed?.args ?? [] });
                for (const f of plan.files) { await mkdir(path.dirname(f.path), { recursive: true, mode: 0o700 }); await writePrivate(f.path, json(f.json)); }
                const found = chosen.path ?? AGENT_CLIS[cli].bin;
                const cwd = lane?.cwd ?? cwdOf(folder, run.dir);
                turnCwd = cwd;
                before = outcome ? null : await authorityAt(cwd);
                // Kept before the CLI starts: a CLI never runs on versions a crash would lose.
                if (before) await keepVersions({ dir, principal, cwd, ...before, recorded: { run: run.address, turn: id } }).catch(e => { outcome = { state: 'failed', error: `its versions were not kept: ${e.message}` }; });
                startup = outcome || !startupGuard ? null : await startupGuard.begin({ principal }, { run: run.address, turn: id });
                const held = before?.hold ?? null;
                // Resolved for each start; a VPN turn's namespace has its own rules, and a shared network opens nothing.
                const network = !outcome && !net && confinement.blocked ? await networkAllow() : null;
                if (network?.names.length) await record(run, turns, turnEvent(id, { type: 'network', names: network.names }));
                if (!outcome) outcome = await new Promise(resolve => {
                    let child;
                    // A stop or the host's close that came before the CLI started: the CLI is not started at all.
                    if (slot.stopped || closed) return resolve({ state: 'stopped' });
                    // The sign-in's home last: nothing of the plan or this host's environment moves it.
                    const launch = [found, plan.argv.slice(1), { cwd, env: childEnv({ ...plan.env, COMMANDAGI_AGENT: principal, PATH: searchPath(), ...(signDir ? signInEnv(cli, signDir) : {}), ...(own ? { [own.var]: own.key } : {}), ...(routed?.env ?? {}) }), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' }];
                    try { child = spawnImpl(...confine(net ? net.wrap(...launch) : launch, { dir, cwd: launch[2].cwd, signDir, routeHome: api ? path.join(dirs.user, 'agent-routes', chosen.id) : null, hold: held, netns: !net, network })); }
                    catch (e) { return resolve({ state: 'failed', error: e.message }); }
                    slot.child = child;
                    let err = '', chain = Promise.resolve(), settled = false;
                    const finish = r => { if (!settled) { settled = true; resolve(r); } };
                    child.on('error', e => { chain = chain.then(() => tail?.stop()).then(() => finish({ state: 'failed', error: `${AGENT_CLIS[cli].label} did not start: ${e.message}` })); });
                    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
                    // Codex's subagents are only in its session file: it is read while the turn runs (codexSessionTail).
                    const tail = cli === 'codex' ? codexSessionTail({
                        root: path.join(launch[2].env.CODEX_HOME ?? path.join(home, '.codex'), 'sessions'), fs: { readdir, open: openFile },
                        onEvents: got => { for (const a of reader.take(got)) { events.push(a); onEvent(a); chain = chain.then(() => record(run, turns, turnEvent(id, a))).catch(x => log(`[agents] ${run.id}: ${x.message}`)); } },
                    }) : null;
                    if (session) tail?.follow(session, { resumed: true });
                    const lines = createInterface({ input: child.stdout });
                    lines.on('line', line => {
                        for (let e of reader.push(line)) {
                            if (e.type === 'session') tail?.follow(e.session);
                            // A routed turn's cost is its tokens at the route's prices: what the CLI computes is for its own provider's models.
                            if (api && e.type === 'usage') { const { costUsd: _cli, ...u } = e; const usd = price ? catalogCostUsd(u, price, { cachedOutsideInput: cli === 'claude', at: new Date(now()) }) : null; e = usd === null ? u : { ...u, costUsd: usd }; }
                            events.push(e);
                            onEvent(e);
                            if (e.type === 'session') noteRan(token, e.model);
                            if (e.type === 'limit') noteLimit(signInKey(cli, chosen.signIn), { ...e, at: iso() });
                            if (e.type === 'tool') slot.open.add(e.id ?? `tool-${events.length}`);
                            if (e.type === 'tool-result') slot.open.delete(e.id ?? [...slot.open][0]);
                            // A tool's unit may be the account's answer: it is asked in the chain, so the records keep their order.
                            const seen = e;
                            chain = chain.then(async () => { const r = turnEvent(id, await withUnit(seen, folder)); if (r) await record(run, turns, r); }).catch(x => log(`[agents] ${run.id}: ${x.message}`));
                        }
                        // An interrupt that waited for a tool call's answer: that answer is recorded first, then the stop.
                        if (slot.interrupt && !slot.stopped && !slot.open.size) chain = chain.then(() => interruptChild(run, slot)).catch(x => log(`[agents] ${run.id}: ${x.message}`));
                    });
                    child.on('close', (code, signal) => {
                        // What Codex wrote to its session file last is read before the turn ends.
                        if (tail) chain = chain.then(() => tail.stop());
                        chain = chain.then(() => {
                            const done = events.findLast(e => e.type === 'done');
                            if (slot.stopped) return finish({ state: 'stopped', exit: code ?? undefined });
                            if (done) return finish(done.ok ? { state: 'done', exit: code ?? undefined } : { state: 'failed', error: done.error, exit: code ?? undefined });
                            return finish({ state: code === 0 ? 'unknown' : 'failed', error: (err.trim() || (signal ? `ended by ${signal}` : `exited ${code}`)).slice(-1000), exit: code ?? undefined });
                        });
                    });
                    child.stdin.on('error', () => { });
                    child.stdin.end(stdin);
                });
                if (cli === 'codex' && !api) {
                    const s = events.find(e => e.type === 'session')?.session ?? session;
                    const said = s ? await readCodexSession(s, { home, env: signDir ? { ...env, ...signInEnv(cli, signDir) } : env }) : null;
                    // A turn whose prompt named no model: Codex's stream names none either, and its own session file
                    // says which model it ran, so the turn is priced instead of left unknown.
                    if (said?.model && !model) { const m = { type: 'session', session: s, model: said.model }; events.push(m); onEvent(m); noteRan(token, said.model); await record(run, turns, turnEvent(id, m)); }
                    if (said?.limit) { const l = said.limit; events.push(l); onEvent(l); noteLimit(signInKey(cli, chosen.signIn), { ...l, at: iso() }); await record(run, turns, turnEvent(id, l)); }
                }
                // The CLI is gone: a subagent it said nothing more of (one left in the background) is unknown, never done.
                for (const a of reader.close()) { events.push(a); onEvent(a); await record(run, turns, turnEvent(id, a)); }
            }
            finally {
                // What the CLI refreshed goes back to the account, which lets the lease go; a credential the CLI spent
                // or emptied is brought back from the kept copies, and which copy worked is a record of this turn.
                if (synced === true) {
                    const closed = await signInSync.end(cli, chosen.signIn, { said: outcome?.error ?? '' })
                        .catch(e => { log(`[agents] ${run.id}: the sign-in ${chosen.signIn} was not written back to the account: ${e.message}`); return null; });
                    if (closed?.recovered) await record(run, turns, signInEvent(id, { signIn: chosen.signIn, ...closed.recovered }))
                        .catch(e => log(`[agents] ${run.id}: ${e.message}`));
                }
                if (before) await settleAuthority(before, turnCwd, { principal }, { run: run.address, turn: id }).catch(e => log(`[agents] ${run.id}: authority files after the turn: ${e.message}`));
                before?.unwatch();
                if (startup) {
                    const undone = await startupGuard.end(startup);
                    if (undone.length) await record(run, turns, turnEvent(id, { type: 'undone', paths: undone })).catch(e => log(`[agents] ${run.id}: ${e.message}`));
                }
                forget(token);
                await net?.close().catch(e => log(`[agents] ${run.id}: ${e.message}`));
                await rm(dir, { recursive: true, force: true }).catch(() => { });
            }
            await record(run, turns, turnOutcome({ turn: id, ...outcome }));
            // A failed turn may carry the provider's refusal of the account, in its stderr or its own stream: no other turn
            // is spent on that sign-in. A turn that works is the provider's answer, and clears it.
            const signInOfTurn = signInKey(cli, chosen.signIn);
            const refusal = outcome.state === 'failed' ? providerRefusal(cli, [outcome.error, ...events.flatMap(e => [e.type === 'done' ? e.error : null, e.type === 'text' ? e.text : null])].filter(Boolean).join('\n')) : null;
            if (refusal) {
                refusals[signInOfTurn] = { ...refusal, at: iso() };
                await record(run, turns, refusalEvent({ turn: id, cli, signIn: chosen.signIn, why: refusal.why }));
            }
            else if (outcome.state === 'done') delete refusals[signInOfTurn];
            await threadHome.done(runDirOf(run), command, { ok: outcome.state === 'done', detail: outcome.state === 'done' ? undefined : `${outcome.state}${outcome.error ? `: ${outcome.error}` : ''}` });
            const reply = finalText(events).trim();
            if (reply) await say(run, principal, reply.slice(0, 20000));
            await unbind(run, turns);
            const reported = events.findLast(e => e.type === 'session')?.session ?? session;
            // A metered route's turn cost is its own dollars (docs/agent-routing.md § ratings): what the route charged for
            // this turn's tokens. A plan's is not its turns' (a plan is charged by the day), so it carries none.
            const usage = api ? events.filter(e => e.type === 'usage') : [];
            const costUsd = usage.length && usage.every(u => typeof u.costUsd === 'number') ? Math.round(usage.reduce((s, u) => s + u.costUsd, 0) * 1e6) / 1e6 : undefined;
            const end = { turn: id, cli, agent: chosen.id, principal, ...(chosen.signIn ? { signIn: chosen.signIn } : {}), ...(reported ? { session: reported } : {}), state: outcome.state, text: reply, reason, ...(costUsd === undefined ? {} : { costUsd }), ...(outcome.error ? { error: outcome.error } : {}), ...(slot.interrupt && outcome.state === 'stopped' ? { interrupted: slot.interrupt } : {}) };
            onEvent({ type: 'end', ...end });
            return end;
        }
        finally {
            running.delete(key);
            slot.end();
        }
    }

    /**
     * The digest that stands for the older messages of a conversation too long to hand over whole (handoverSplit), or
     * null: the setting names no model, the conversation fits, or the call failed (the hand-over then cuts, as it does
     * with no digest). The call and its answer are events of the turn's stream, written before the prompt. The
     * setting is the account's (`agents.handoverDigest`): it sends the conversation to the model's publisher.
     */
    async function handoverDigest({ run, turns, turn: id, history, onEvent }) {
        const model = (await settings()).get('agents.handoverDigest') ?? null;
        if (!model) return null;
        const { older } = handoverSplit(history);
        if (!older.length) return null;
        const note = async e => { onEvent(e); const r = turnEvent(id, e); if (r) await record(run, turns, r); };
        const call = `e-${randomBytes(4).toString('hex')}`;
        await note({ type: 'model', id: call, model, task: 'summarize', route: await models.routeFor(model), input: { messages: older.length, characters: older.join('\n').length } });
        try {
            if (!modelById(model)?.tasks.includes('summarize')) throw new SystemOneError('model_cannot', `agents.handoverDigest names ${model}, which is not a summarize model`);
            // The latest 2 000 000 characters of the older part: a summarize model reads about a million tokens.
            const d = await digestConversation(models, model, older.join('\n').slice(-2_000_000).split('\n'));
            await note({ type: 'model-result', id: call, ok: true, route: d.route, account: d.account, served: d.served, ms: d.ms, usage: d.usage, output: d.digest });
            return { model, text: d.digest, inputSha256: d.inputSha256 };
        }
        catch (e) {
            if (!(e instanceof SystemOneError)) throw e;
            await note({ type: 'model-result', id: call, ok: false, output: e.message });
            log(`[agents] ${run.id}: no hand-over digest (${e.message})`);
            return null;
        }
    }

    /**
     * One turn of a harness this process runs (the System One family): the prompt is recorded before the program
     * decides anything, with its model; then each step it took, each tool call and model call before it is made and its
     * answer; then the outcome. It runs in this process, so it is stopped between two actions.
     */
    async function programTurn({ run, harness, text, by, on = null, slot, folder, onEvent, wakeId = null }) {
        const principal = programs.principal(harness);
        const id = `t-${randomBytes(6).toString('hex')}`;
        const command = await commitTurn(run, { on, by, text, turn: id, principal, wakeId });
        slot.turn = id;
        slot.agent = principal;
        slot.program = harness;
        const turns = agentStream(slot.program);
        await bind(run, turns);
        await present(run, principal, { by, turn: id });
        // The percept's world: the file the thread is of when it is a world; else a place with no units.
        const of = run.of === undefined ? null : await files.file(files.addressFor(run.of, run.address));
        const world = of?.units ? of : { address: of?.address ?? run.root, name: nameOf(of?.address ?? run.root), units: [] };
        const family = programs.of(harness);
        await record(run, turns, programPrompt({ turn: id, by, agent: principal, harness, textSha256: sha(text), model: family.list().find(p => p.id === harness).model }));
        onEvent({ type: 'turn', turn: id, harness, principal });
        const m = membersAt(parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records);
        let out;
        try {
            out = await family.turn({
                harness, text, folder, world, reality: run.reality ?? null, run: run.address, chat: await chatOf(run), members: [...m.people.map(p => `person:${p}`), ...m.agents.map(a => `agent:${a}`)],
                record: async e => { onEvent(e); const r = turnEvent(id, await withUnit(e, folder)); if (r) await record(run, turns, r); },
                stopped: () => slot.stopped,
            });
        }
        catch (e) { out = { reply: `I stopped: ${e.message}`, failed: e.message }; }
        const state = slot.stopped ? 'stopped' : out.failed ? 'failed' : 'done';
        if (out.usage?.calls) await record(run, turns, turnEvent(id, { type: 'usage', input: out.usage.input, output: out.usage.output, costUsd: out.usage.costUsd }));
        await record(run, turns, turnOutcome({ turn: id, state, error: out.failed }));
        await threadHome.done(runDirOf(run), command, { ok: state === 'done', detail: state === 'done' ? undefined : `${state}${out.failed ? `: ${out.failed}` : ''}` });
        const reply = (out.reply ?? '').trim();
        if (reply) await say(run, principal, reply.slice(0, 20000), out.result);
        await unbind(run, turns);
        const end = { turn: id, harness, principal, state, text: reply, ...(out.abstained ? { abstained: true } : {}), ...(out.failed ? { error: out.failed } : {}) };
        onEvent({ type: 'end', ...end });
        return end;
    }

    /**
     * A typed message in a thread whose agent is a realtime model: a text turn of its session (./realtime.mjs). The
     * message is said and its turn decided at the thread's home; what the agent says is the session's, as it says it.
     */
    async function realtimeTurn({ run, harness, text, by, on = null, slot, onEvent, wakeId = null }) {
        const principal = realtime.principal(harness);
        const id = `t-${randomBytes(6).toString('hex')}`;
        const command = await commitTurn(run, { on, by, text, turn: id, principal, wakeId });
        slot.turn = id;
        slot.agent = principal;
        slot.realtime = harness;
        await present(run, principal, { by, turn: id });
        onEvent({ type: 'turn', turn: id, harness, principal });
        let out;
        try { out = await realtime.textTurn({ run: run.address, text, by }); }
        catch (e) { out = { state: 'failed', said: [], error: e.message }; }
        await threadHome.done(runDirOf(run), command, { ok: out.state === 'done', detail: out.state === 'done' ? undefined : `${out.state}${out.error ? `: ${out.error}` : ''}` });
        const end = { turn: id, harness, principal, state: out.state, text: out.said.join('\n'), ...(out.error ? { error: out.error } : {}) };
        onEvent({ type: 'end', ...end });
        return end;
    }

    /** Stop a running turn (safing): recorded with who asked before the signal is sent; SIGTERM if it does not end. */
    async function stop({ run: runRef, by }) {
        parseMemberRef(by);
        const run = await readRun(runRef);
        // A live session of a realtime agent ends (safing): its end is recorded with who stopped it.
        if (realtime.of(run.address)) return realtime.stop({ run: run.address, by });
        // A thread whose members work its tasks: their turns stop and their claims are let go (`agents join` resumes).
        const members = threadTasks.active(run.address) ? await threadTasks.stop({ run: run.address, by }) : null;
        const slot = running.get(run.address);
        if (members && !slot) return members;
        if (slot?.program && slot.turn) {
            await record(run, agentStream(slot.program), stopCommand({ turn: slot.turn, by }));
            slot.stopped = true;
            return { stopped: true, turn: slot.turn };
        }
        // A turn with no CLI yet (it may wait for its sign-in): the stop is recorded and its CLI is not started.
        if (slot?.turn && !slot.child) {
            await record(run, agentStream(slot.stream), stopCommand({ turn: slot.turn, by }));
            halt(slot);
            return { stopped: true, turn: slot.turn };
        }
        if (!slot?.child || !slot.turn) return { stopped: false, reason: 'no turn is running in this thread' };
        return stopChild(run, slot, by);
    }
    const halt = slot => { slot.stopped = true; slot.waits.abort(); };
    async function stopChild(run, slot, by, reason) {
        await record(run, agentStream(slot.stream), stopCommand({ turn: slot.turn, by, reason }));
        // Recording can wait behind the CLI's output; its exit still decides the outcome if it ended meanwhile.
        const child = slot.child;
        if (child.exitCode !== null || child.signalCode !== null)
            return { stopped: false, turn: slot.turn, reason: 'the CLI has already exited' };
        slot.stopped = true;
        signalTurn(child, 'SIGINT');
        setTimeout(() => { if (child.exitCode === null && child.signalCode === null) signalTurn(child, 'SIGTERM'); }, 3000).unref?.();
        return { stopped: true, turn: slot.turn };
    }
    /** Stop the running turn of one member of a thread (safing, recorded before the signal). */
    async function stopLane(run, lane, by) {
        const slot = running.get(`${run.address}#${lane}`);
        if (!slot) return { stopped: false, reason: `no turn of ${lane} is running in this thread` };
        // A turn that has not reached its CLI yet is marked: it ends stopped and its CLI is not started.
        if (!slot.child || !slot.turn) { halt(slot); return { stopped: true }; }
        return stopChild(run, slot, by);
    }

    /**
     * Interrupt a member's running turn for a post that says `now` (§ posts to a member): at a safe point, when no tool
     * call it started waits for its answer. The stop is recorded with the post's author and why before the signal; the
     * turn ends `stopped` with `interrupted`, and the task loop goes on in the same session with the post first.
     * → { interrupted, turn?, waits? } (`waits`: a tool call is open, the stop follows its answer).
     */
    async function interruptLane(run, lane, by, why) {
        const slot = running.get(`${run.address}#${lane}`);
        if (!slot || slot.stopped) return { interrupted: false, reason: `no turn of ${lane} is running in this thread` };
        slot.interrupt = { by, why };
        // A turn that has not reached its CLI yet ends stopped before it starts; the loop starts it again with the post.
        if (!slot.child || !slot.turn) { halt(slot); return { interrupted: true }; }
        if (slot.open.size) return { interrupted: true, turn: slot.turn, waits: true };
        await interruptChild(run, slot);
        return { interrupted: true, turn: slot.turn };
    }
    async function interruptChild(run, slot) {
        if (slot.stopped || slot.interrupting) return;
        slot.interrupting = true;
        await stopChild(run, slot, slot.interrupt.by, `interrupted: ${slot.interrupt.why}`);
    }
    /**
     * A member reference of a post → the member's principal. An id (or principal) names one member. A name names the
     * member whose agent file calls itself that, when exactly one does; two members of one name are refused with the
     * candidates (id, name, harness), never guessed (docs/agent-clis.md § posts to a member).
     */
    async function resolveMember(run, ref) {
        const all = (await addedMembers(run)).map(a => `agent:${a}`), m = String(ref);
        const byId = all.filter(x => x === m || x === `agent:${m}` || x.startsWith(`agent:${m}@`));
        if (byId.length === 1) return byId[0];
        const { instances } = await instancesAt(here.folder()).catch(() => ({ instances: [] }));
        const info = x => { const id = x.slice(6).split('@')[0], c = instances.find(i => i.id === id); return { member: x, id, name: c?.label ?? id, harness: c?.cli ?? null }; };
        const found = byId.length ? byId.map(info) : all.map(info).filter(i => i.name === m);
        if (found.length === 1) return found[0].member;
        if (!found.length) throw refuse(`${ref} is not an agent member of ${run.address} (its members: ${all.map(info).map(i => `${i.id} "${i.name}"`).join(', ') || 'none'})`, 404);
        throw refuse(`${ref} names ${found.length} members of ${run.address}: post to one by its id (${found.map(i => `${i.id}, named "${i.name}", harness ${i.harness ?? 'unknown'}`).join('; ')})`, 409);
    }
    /**
     * A post to a thread's agent member, or to whoever holds one of its tasks (docs/agent-clis.md § posts to a member):
     * an ordinary message of the thread's conversation, said by `by` (a person, the integrator, another agent), with
     * `to` naming the task (`task:<address>`), the member or `members`, and `now` when it interrupts the running turn. The run
     * folder carries it to every host; the host whose member holds the task delivers it. A task no member works
     * (done, cancelled, declined) is refused with the reason.
     */
    async function post({ run: runRef, task = null, member = null, members = false, text, now: urgent = false, by }) {
        parseMemberRef(by);
        const run = await readRun(runRef);
        if (run.ended) throw refuse(`thread ${run.address} has ended: a post to its members reaches nobody`, 409);
        if (!task && !member && !members) throw refuse('a post to a member names a task (whoever holds it), a member, or every member', 400);
        if (typeof text !== 'string' || !text.trim()) throw refuse('a post needs text', 400);
        const to = [];
        let held = null;
        if (task) {
            const t = await threadTasks.taskOf(run, String(task));
            if (!t) throw refuse(`${task} is not a task this thread mounts`, 404);
            if (['done', 'cancelled', 'declined'].includes(t.status)) throw refuse(`task ${t.id ?? task} is ${t.status}: no member works it, so a post to it reaches nobody. Reopen it (status todo) to have it worked again, or post to a member`, 409);
            to.push(`task:${t.address}`);
            held = t.status === 'doing' ? t.assignees ?? [] : [];
        }
        if (member) {
            to.push(await resolveMember(run, member));
        }
        if (members) to.push('members');
        const r = await say(run, by, text, undefined, { to, now: urgent ? true : undefined });
        // This host's loop takes it at once. Another host's takes it when the run folder reaches it: its next round, or,
        // for a post that says now, this push of the folder and the word to its hosts.
        void threadTasks.tick(run.address);
        if (urgent && pushPost) void Promise.resolve(pushPost(run)).catch(e => log(`[agents] ${run.address}: the push of a post: ${e.message}`));
        return {
            run: run.address, post: `${here.hostId}#${r.seq}`, to, now: !!urgent, ...(held ? { heldBy: held } : {}),
            delivery: urgent ? 'the running turn stops at its next safe point and goes on in the same session with this post first; with no turn running, the next turn starts with it' : 'the next turn on the task starts with it',
        };
    }

    /**
     * Whether a member's turns spend money by the token (an API route, an API-key sign-in), and whether the allowance
     * covers them: `agents.routeBudgets` names the member and its key has not spent that today. A sign-in on a plan
     * spends none, and `agents.usagePolicy` caps it at each turn. A member this host cannot read is refused too.
     */
    async function assertAllowance(run, principal) {
        const id = principal.slice('agent:'.length).split('@')[0];
        const { candidates } = await candidatesAt(workFolder(run));
        const c = candidates.find(x => x.id === id);
        if (!c) throw refuse(`${id} is not an agent this host finds along ${workFolder(run)}: what its turns would spend is not known`, 409);
        if (!c.via && c.kind !== 'api-key') return;
        if (boundRouteBudget(await settings(), c.id) === null)
            throw refuse(`${c.id} is metered, and agents.routeBudgets gives it no allowance: a person sets one in Settings › agent or in the user level's settings.json`, 409);
        await assertRouteBudget(c);
    }
    /**
     * What a workflow step does in a thread (docs/workflows.md § what is built). A post is an ordinary message of the
     * conversation, to the thread or to a person in it; a person who objected gets none (the outbound guard: a list that
     * does not read refuses). A task is a file in the thread's run folder, assigned to one member and mounted on the
     * thread, so the host's task loop gives it to that member as any other task, and its status is the file's.
     */
    const stepDoor = {
        /** The thread a run names, read before the run starts; an ended thread takes no step. */
        async open({ run: runRef, by }) {
            const run = await readRun(runRef);
            if (run.ended) throw refuse(`thread ${run.address} has ended: a workflow step reaches nobody`, 409);
            return { address: run.address, by };
        },
        async post({ run: runRef, person = null, text, by }) {
            parseMemberRef(by);
            const run = await readRun(runRef);
            if (run.ended) throw refuse(`thread ${run.address} has ended: a post reaches nobody`, 409);
            if (person) {
                const { kind, id } = parseMemberRef(person);
                if (kind !== 'person') throw refuse(`${person} is not a person`, 400);
                if (!membersAt(parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records).people.includes(id))
                    throw refuse(`${person} is no member of ${run.address}: a post there reaches nobody`, 409);
                if ((await outboundGuard.suppressed()).has(id.toLowerCase()))
                    throw refuse(`${id} objected (the suppression list): no sender writes to them again`, 409);
            }
            const r = await say(run, by, text, undefined, person ? { to: [person] } : {});
            return { address: run.address, post: `${here.hostId}#${r.seq}`, seq: r.seq };
        },
        /** The first message after the post at `seq` by someone else (by `from` when named, never the task loop's), or null. */
        async reply({ run: runRef, seq, by, from = null }) {
            const run = await readRun(runRef), said = await chatOf(run);
            const at = said.findLastIndex(m => m.from === by && m.seq === seq);
            return said.slice(at + 1).find(m => m.from !== by && !m.from.startsWith('agent:task-loop@') && (!from || m.from === from)) ?? null;
        },
        async hand({ run: runRef, member, name, title, text, by }) {
            parseMemberRef(by);
            if (!/^[A-Za-z0-9_-]+$/.test(String(name))) throw refuse(`${name} is not a task name: letters, digits, - and _`, 400);
            const run = await readRun(runRef);
            if (run.ended) throw refuse(`thread ${run.address} has ended: no member works a task there`, 409);
            const principal = await resolveMember(run, member);
            await assertAllowance(run, principal);
            const dir = path.join(runDirOf(run), 'tasks'), file = `${name}.task.tsx`, readme = `${name}.md`;
            await mkdir(dir, { recursive: true });
            await writeFile(path.join(dir, readme), `${text}\n`);
            await writeFile(path.join(dir, file), await ontologyText(file, { id: name, title, status: 'todo', priority: 'high', assignees: [principal], readme }, ''));
            const task = here.addressOf(path.join(dir, file));
            await mount({ run: run.address, task, label: name, by });
            return { address: run.address, member: principal, task };
        },
        /** The task's status and text: its file says, whoever wrote it. */
        async outcome({ task }) {
            if (ontologyFormatOf(String(task)) !== 'task') throw refuse(`${task} is not a task file`, 400);
            const file = here.pathOf(task), doc = await readOntology(task, await readFile(file, 'utf8'), to => importTextOn(here)(task, to));
            const text = doc.readme ? await readFile(path.join(path.dirname(file), doc.readme), 'utf8').catch(() => '') : '';
            return { status: doc.status ?? 'todo', text: text.trim() };
        },
    };

    /**
     * At host start: revoke the grants of every thread whose run has ended or is gone (it was closed while this host was
     * down, or by a path that did not revoke). A thread still open keeps its grant. A run this host cannot read now
     * (its drive is not mounted) keeps it too: the grant expires on its own.
     */
    async function revokeEndedThreadGrants() {
        const revoked = [];
        for (const address of await threadsWithGrants(grantsFile)) {
            let ended = false;
            try {
                const runs = folderOf(address);
                const text = await readText(here.pathOf(folderOf(runs)), `runs/${nameOf(address)}/run.json`);
                ended = text === null || !!JSON.parse(text).ended;
            }
            catch { continue; }
            if (ended && await revokeThreadGrants(grantsFile, address, 'program:local-host')) revoked.push(address);
        }
        return revoked;
    }

    /** Close a thread: a running turn is stopped, the conversation and the run end, its thread grants are revoked. */
    async function close({ run: runRef, by }) {
        const run = await readRun(runRef);
        if (threadTasks.active(run.address)) await threadTasks.stop({ run: run.address, by }).catch(e => log(`[thread-tasks] ${run.address}: ${e.message}`));
        if (running.has(run.address) || realtime.of(run.address)) await stop({ run: run.address, by });
        taskLoops.forget(run);
        if (run.ended) return { run, address: run.address };
        if (writerOf(run)) {
            // This door is the person at this computer: an agent's process is refused at it (server.mjs gateCaller).
            await control.closeRun({ principal: by, account: null, page: true }, { run: run.address });
            await revokeThreadGrants(grantsFile, run.address, by);
            return { run: await readRun(run.address), address: run.address };
        }
        await unbind(run, CHAT);
        const m = membersAt(parseMembers(await readText(run.dir, membersPath(run.id)) ?? '').records);
        for (const [kind, list] of [['person', m.people], ['agent', m.agents]]) for (const id of list) await recordMember(run, 'leave', `${kind}:${id}`, 'thread closed');
        const ended = { ...run, ended: iso() };
        await writeText(run.dir, `runs/${run.id}/run.json`, json(ended));
        await revokeThreadGrants(grantsFile, run.address, by);
        return { run: ended, address: run.address };
    }

    /**
     * A CLI for a person in a terminal pane: the command line that starts it with CommandAGI's MCP server, acting as its
     * principal, in the mode its grants give. The credential behind it lives TERMINAL_HOURS (or until the launcher goes or the host stops).
     * The command is typed into a shell channel, where it is recorded as that channel's input like anything typed: an
     * agent on an API route is started by a private script in the terminal's own folder, so its key is in that script's
     * environment and never in the line the person sees and the channel records. Only the plan makes a session: the
     * line the host prints starts the launcher, which asks for it.
     */
    const terminals = new Map(); // dir → { expires, token, session, launcher }
    let sweeping = null; // the timer that sweeps while a session has a launcher to watch
    const TERMINAL_PREFIX = 'term-', VERSIONS_KEPT = 'session.json';
    /**
     * `agent`: a CLI's word (its base instance) or an instance's id along the search path of the call's folder.
     * `launch`: the plan itself ({ argv, env }, and `key` for a routed agent) instead of a command line: what
     * `commandagi agents launch` starts, after it has read the key as the person.
     *
     * A terminal's command line is shown to the person and recorded by the channel it is typed into, so a routed
     * agent's key never goes on it: that command starts `commandagi agents launch`, which reads the key from this
     * computer's secret store into the child's environment alone (docs/agent-clis.md § an agent on an API route). The
     * host itself never hands the key to anyone who asks: the plan names the account it comes from, not its value. The
     * launcher reports the CLI's exit (terminalEnded), and the plan names the session it reports.
     * `launcher`: { pid, start } of that process on this computer, which a sweep watches (sweep): a launcher that is
     * killed reports nothing. A plan with none is judged at its report, its expiry or the host's stop.
     */
    async function terminal({ agent, launch = false, run = null, launcher = null, by = null }) {
        if (launcher && !(Number.isInteger(launcher.pid) && launcher.pid > 0 && (launcher.start === null || typeof launcher.start === 'string'))) throw refuse('launcher must be { pid, start } of the process that asks', 400);
        const folder = here.folder();
        const { candidates } = await candidatesAt(folder);
        const c = candidates.find(x => x.route === agent);
        if (!c) throw refuse(`agent must be one of ${CLI_IDS.join(', ')}, or an agent instance's id along this folder's search path`, 400);
        if (!c.installed) throw refuse(`${AGENT_CLIS[c.cli].label} is not installed on this computer`, 409);
        if (c.missing) throw refuse(`${c.id} runs on the sign-in ${c.signIn}, which this computer does not have: run \`commandagi agents signin ${c.signIn} --cli ${AGENT_CLIS[c.cli].principal}\``, 409);
        // A routed agent's key never goes on the typed line (the shell channel records what is typed): a key not held is
        // refused here, with what to hold.
        if (c.via && c.signedIn === false) throw refuse(noRouteKey(c), 409);
        if (c.refused) throw refuse(`${c.id}: ${c.refused.why} Sign in again with an account the provider accepts`, 409);
        if (c.cli === 'cursor-agent' && !c.signIn) throw refuse(`${c.id} runs on a sign-in of its own: Cursor reads CommandAGI's tools only from \`.cursor/mcp.json\` in its config folder. Run \`commandagi agents signin cursor-agent-<your email> --cli cursor-agent\`, then bind ${c.id} to it in \`agents.signIns\``, 409);
        // The run this terminal's session records in (the shell's run), read before anything is minted: a run this host
        // cannot write is refused, not recorded around.
        const into = run === null ? null : await readRun(run, { thread: false });
        const cli = c.cli, principal = c.principal, mode = await modeOf(principal, folder);
        const api = c.via ? routeAt(cli, c.model) : null;
        const expires = now() + TERMINAL_HOURS * 3600000;
        const answer = { cli, agent: c.id, principal, mode, ...(c.signIn ? { signIn: c.signIn } : {}), ...(api ? { route: api.route } : {}), ...(into ? { records: into.address } : {}), expires: new Date(expires).toISOString() };
        // The line is always the launcher: the confinement's arguments grow with every held path, and a terminal takes
        // a line of at most 4095 bytes. The launcher takes the plan from the host, and records the CLI's turns in `--run`.
        if (!launch) return { ...answer, command: shellLine(['commandagi', 'agents', 'launch', c.route, ...(folder ? ['--folder', folder] : []), ...(into ? ['--run', into.address] : [])]) };
        let routed = null;
        if (api) {
            const routeHome = path.join(dirs.user, 'agent-routes', c.id);
            await mkdir(routeHome, { recursive: true, mode: 0o700 });
            routed = routeLaunch(cli, api, { home: routeHome });
        }
        const id = `${TERMINAL_PREFIX}${randomBytes(6).toString('hex')}`, dir = await privateDir(id), token = mint(principal, TERMINAL_HOURS * 3600000, folder, null, null, null, { model: c.model ?? null, effort: c.effort ?? null });
        const credentialFile = path.join(dir, 'credential');
        await writePrivate(credentialFile, token + '\n');
        const system = contextPrompt({ principal, run: null, of: null, project: folder ?? home, mode, instructions: c.instructions });
        const signDir = c.signIn ? signInFolder(dirs.user, cli, c.signIn) : null;
        const plan = launchPlan(cli, { mode, interactive: true, model: cliModel(cli, c.model), effort: c.effort, mcp: relayFor(credentialFile), system: cli === 'gemini' ? null : system, mcpFile: cli === 'cursor-agent' ? cursorMcpFile(signDir) : path.join(dir, 'mcp.json'), settingsFile: path.join(dir, 'gemini-settings.json'), baseSettings: cli === 'gemini' ? await readGeminiSystemSettings(env) : cli === 'cursor-agent' ? await readCursorMcp(signDir) : null, overrides: routed?.args ?? [] });
        for (const f of plan.files) { await mkdir(path.dirname(f.path), { recursive: true, mode: 0o700 }); await writePrivate(f.path, json(f.json)); }
        // The authority files the session could change, and where it runs: each end of a turn judges what changed.
        const cwd = folder ? cwdOf(folder, null) : null;
        const { hold: held, before, since, unborn, unwatch } = await authorityAt(cwd);
        const session = { id, dir, principal, cwd, recorded: { terminal: id, ...(into ? { run: into.address } : {}) }, before, since, unborn, unwatch, startup: null, settling: Promise.resolve() };
        // Kept before the plan is answered: a CLI never runs on versions a crash would lose.
        await keepVersions(session).catch(async e => { unwatch(); forget(token); await rm(dir, { recursive: true, force: true }); throw e; });
        session.startup = startupGuard ? await startupGuard.begin({ principal }, { terminal: id, ...(into ? { run: into.address } : {}) }) : null;
        terminals.set(dir, { expires, token, session, launcher });
        if (launcher) (sweeping ??= setInterval(() => { sweep().catch(e => log(`[agents] the sweep of terminals: ${e.message}`)); }, LAUNCHER_POLL_MS)).unref();
        const envOf = { ...plan.env, ...(routed?.env ?? {}), COMMANDAGI_AGENT: principal, ...(signDir ? signInEnv(cli, signDir) : {}) };
        const rec = into ? await watchTerminal({ run: into, c, mode, signDir, by, key: dir, session }).catch(e => { log(`[agents] ${c.id}: its terminal's turns are not recorded: ${e.message}`); return null; }) : null;
        // A named sign-in is held by the launcher for the CLI's whole session (docs/agent-clis.md § one writer per
        // sign-in): its lock file, and the account's lease under its own holder when the account keeps the sign-in.
        const hold = c.signIn && !api ? { signIn: c.signIn, holder: `host:${here.hostId}:terminal`, kept: ((await settings()).get('agents.accountSignIns') ?? []).includes(accountSignInName(cli, c.signIn)) } : null;
        const network = confinement.blocked ? await networkAllow() : null;
        // A session is no turn yet: its own id under the stream's turn grammar, which no prompt folds it into.
        if (network?.names.length && rec) await record(into, rec.channel, turnEvent(`t-${id.slice(TERMINAL_PREFIX.length)}`, { type: 'network', names: network.names }));
        const [file, args] = confine([c.path ?? plan.argv[0], plan.argv.slice(1), {}], { dir, cwd, signDir, routeHome: api ? path.join(dirs.user, 'agent-routes', c.id) : null, interactive: true, hold: held, network });
        return { ...answer, launch: { argv: [file, ...args], env: envOf, terminal: id, ...(hold ? { hold } : {}), ...(routed?.key ? { key: { ...routed.key, ...(c.account ? { account: c.account } : {}) } } : {}) } };
    }
    /**
     * What the judgement of a turn or a session starts from, in its private folder: an agent's process reads that folder
     * and cannot write it. `recorded`: what each record of the judgement carries. Whole or not at all: a rename, so a
     * crash leaves the last judgement's versions.
     */
    async function keepVersions({ dir, principal, cwd, since, before, recorded }) {
        const file = path.join(dir, VERSIONS_KEPT);
        await writePrivate(`${file}.tmp`, json({ principal, cwd, recorded, since, before: [...before] }));
        await rename(`${file}.tmp`, file);
    }
    /**
     * At host start, before the host answers anyone: a closed host ends its turns and sessions, so a folder left here is
     * one a crash cut off. It is judged as an end is, up to now, and its folder goes. A folder with no versions never had
     * a CLI: a CLI starts after they are kept. A judgement that fails keeps the folder for the next start.
     */
    async function settleCrashed() {
        for (const e of await readdir(runtime, { withFileTypes: true }).catch(() => [])) {
            if (!e.isDirectory()) continue;
            const dir = path.join(runtime, e.name);
            const kept = await readFile(path.join(dir, VERSIONS_KEPT), 'utf8').then(JSON.parse).catch(x => { if (x.code !== 'ENOENT') log(`[agents] ${e.name}: its versions do not read, so it is not judged: ${x.message}`); return null; });
            if (kept) {
                const before = new Map(kept.before), unborn = new Set(unbornIn(before)), unwatch = agentWrites.watch(unborn, kept.since);
                try { await settleAuthority({ before, since: kept.since, unborn }, kept.cwd, { principal: kept.principal }, kept.recorded); }
                catch (x) { log(`[agents] ${e.name}: authority files after a crash: ${x.message}`); continue; }
                finally { unwatch(); }
            }
            await rm(dir, { recursive: true, force: true }).catch(() => { });
        }
    }
    /**
     * A terminal's session judged up to now (settleAuthority), under its principal, at a turn the recorder marks and at
     * the session's end: the next judgement compares from here. A session with no recorder (no run, or a CLI whose
     * transcript the host does not read) has no turns the host sees, and is judged at its end.
     */
    function judgeTerminal(session, turn = null, rec = null, end = false) {
        const { id, principal, cwd, recorded } = session;
        session.settling = session.settling
            .then(() => settleAuthority(session, cwd, { principal }, { ...recorded, ...(turn ? { turn } : {}) }))
            .then(next => { Object.assign(session, next); return end ? null : keepVersions(session); })
            .catch(e => log(`[agents] ${id}: authority files after the turn: ${e.message}`))
            // The startup files the session made or repointed, undone: the turn that ends says so.
            .then(async () => {
                if (!session.startup) return;
                const undone = end ? await startupGuard.end(session.startup) : await startupGuard.take(session.startup);
                if (undone.length && rec && turn) await record(rec.run, rec.channel, turnEvent(turn, { type: 'undone', paths: undone }));
            })
            .catch(e => log(`[agents] ${id}: startup files after the turn: ${e.message}`));
        return session.settling;
    }
    /** A session is over: what its CLI wrote last is read, the session judged, and its credential and private folder go. */
    async function endTerminal(dir, t) {
        terminals.delete(dir);
        forget(t.token);
        const rec = recorders.get(dir);
        if (rec) {
            clearInterval(rec.timer);
            await rec.reading;
            await readTerminal(rec).catch(e => log(`[agents] ${rec.route}: its terminal's turns were not read: ${e.message}`));
        }
        await judgeTerminal(t.session, rec && [...rec.files.values()].find(f => f.turn)?.turn, rec, true);
        t.session.unwatch();
        await stopRecorder(rec);
        await rm(dir, { recursive: true, force: true }).catch(() => { });
    }
    /** The launcher's report that the CLI of `terminal` exited. A session the host no longer has was judged already. */
    async function terminalEnded({ terminal: id }) {
        const found = [...terminals].find(([, t]) => t.session.id === id);
        if (found) await endTerminal(...found);
        return { ended: !!found };
    }
    /** A session past its expiry ends, and so does one whose launcher is gone: its CLI loses the credential if it lives on. */
    async function sweep() {
        for (const [dir, t] of [...terminals]) {
            const over = t.expires <= now() || (t.launcher && !await processLives(t.launcher));
            if (over && terminals.get(dir) === t) await endTerminal(dir, t); // a sweep or a report may have ended it meanwhile
        }
        if (![...terminals.values()].some(t => t.launcher)) { clearInterval(sweeping); sweeping = null; }
    }
    /**
     * A terminal session's turns (docs/agent-clis.md § a terminal session's turns): an interactive CLI has no streaming
     * machine format, but it writes its own session transcript — Claude Code's `projects/<slug>/<session>.jsonl`, Codex's
     * `sessions/YYYY/MM/DD/rollout-…-<session>.jsonl` — and the host tails the file a session writes, recording its turns
     * as the run's own `agent-turns` stream: the prompt before what the CLI reported, its tools, usage and limits, and
     * how it ended (docs/agent-clis.md § what is recorded). Only the CLIs whose transcript the host reads do: a
     * transcript another terminal here claimed is never read twice, and a file written before this terminal started is
     * not its session. A CLI with no reader (Gemini CLI's chat file, Cursor's) records nothing: its screen is all it
     * writes.
     */
    const recorders = new Map(); // the terminal's private folder → its recorder
    const claimedTranscripts = new Map(); // a transcript file → the recorder that reads it
    const TRANSCRIPT_DIRS = { claude: ['projects'], codex: ['sessions'] };
    const RECORD_POLL_MS = 2500;
    /** The home a CLI keeps its own files in here: its named sign-in's folder, else the default folder of the home its process runs with. */
    const cliHomeOf = (cli, signDir) => signDir ?? (cli === 'codex' ? env.CODEX_HOME || path.join(env.HOME ?? home, '.codex') : env.CLAUDE_CONFIG_DIR || path.join(env.HOME ?? home, '.claude'));

    async function watchTerminal({ run, c, mode, signDir, by, key, session }) {
        const dirs = TRANSCRIPT_DIRS[c.cli];
        if (!dirs || !by) return null;
        const channel = agentStream(c.route);
        await bind(run, channel);
        const root = cliHomeOf(c.cli, signDir);
        const rec = { run, channel, cli: c.cli, principal: c.principal, signIn: c.signIn ?? null, mode, by, route: c.id, dirs: dirs.map(d => path.join(root, d)), since: now(), expires: now() + TERMINAL_HOURS * 3600000, session, files: new Map(), reading: null, timer: null };
        recorders.set(key, rec);
        rec.timer = setInterval(() => { readTerminal(rec).catch(e => log(`[agents] ${c.id}: its terminal's turns were not read: ${e.message}`)); }, RECORD_POLL_MS);
        rec.timer.unref?.();
        return rec;
    }
    async function stopRecorder(rec) {
        if (!rec) return;
        clearInterval(rec.timer);
        for (const [key, r] of recorders) if (r === rec) recorders.delete(key);
        for (const [file, owner] of claimedTranscripts) if (owner === rec) claimedTranscripts.delete(file);
        // The session's stream ends with the session, unless another terminal here records in the same one: a stream
        // left open by a session that is over reads as interrupted, and nothing interrupted the CLI's screen.
        const shared = [...recorders.values()].some(r => r.run.address === rec.run.address && r.channel.id === rec.channel.id);
        if (!shared) await unbind(rec.run, rec.channel).catch(e => log(`[agents] ${rec.route}: its terminal's stream was not ended: ${e.message}`));
    }
    /** One read of a terminal's transcripts: claim the session files written since it started, then tail each new line. */
    function readTerminal(rec) {
        rec.reading ??= readTranscripts(rec).finally(() => { rec.reading = null; });
        return rec.reading;
    }
    async function readTranscripts(rec) {
        if (rec.expires <= now()) { await stopRecorder(rec); return; }
        for (const dir of rec.dirs)
            for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) {
                if (!e.isFile?.() || !e.name.endsWith('.jsonl')) continue;
                const file = path.join(e.parentPath ?? e.path, e.name);
                if (rec.files.has(file)) continue;
                if (claimedTranscripts.has(file)) continue; // another terminal's session, or one this host already read
                const st = await stat(file).catch(() => null);
                if (!st || st.mtimeMs < rec.since) continue; // written before this terminal started: not its session
                claimedTranscripts.set(file, rec);
                rec.files.set(file, { file, off: 0, reader: transcriptReader(rec.cli), turn: null, n: 0, session: null });
            }
        for (const f of [...rec.files.values()]) await tailTranscript(rec, f);
    }
    /** The lines appended to one transcript since the last read (a line the CLI is still writing waits for its newline). */
    async function tailTranscript(rec, f) {
        const st = await stat(f.file).catch(() => null);
        if (!st) return;
        if (st.size < f.off) f.off = 0; // the CLI rewrote the file: read it from the start
        const length = st.size - f.off;
        if (length <= 0) return;
        const fh = await openFile(f.file, 'r');
        let text;
        try {
            const buf = Buffer.alloc(length);
            await fh.read(buf, 0, length, f.off);
            text = buf.toString('utf8');
        }
        finally { await fh.close().catch(() => { }); }
        const end = text.lastIndexOf('\n');
        if (end < 0) return;
        const whole = text.slice(0, end);
        f.off += Buffer.byteLength(text.slice(0, end + 1), 'utf8');
        for (const line of whole.split('\n'))
            for (const e of f.reader.push(line)) await recordTerminalEvent(rec, f, e);
    }
    /**
     * One event of a transcript as a record of the run's agent stream. A `prompt` opens the turn (the words themselves are
     * the terminal's own recording of what was typed; a prompt record carries their SHA-256, as a headless turn's does);
     * a `done` closes it, and a prompt while one is open leaves the earlier turn `unknown`, as a turn whose CLI said
     * nothing of its end is left.
     */
    async function recordTerminalEvent(rec, f, e) {
        if (e.type === 'session') {
            f.session = e.session;
            if (f.turn) await record(rec.run, rec.channel, turnEvent(f.turn, e));
            return;
        }
        if (e.type === 'prompt') {
            if (f.turn) {
                await record(rec.run, rec.channel, turnOutcome({ turn: f.turn, state: 'unknown' }));
                await judgeTerminal(rec.session, f.turn, rec);
            }
            f.turn = `t-${sha(`${f.session ?? path.basename(f.file)}:${++f.n}`).slice(0, 12)}`;
            await record(rec.run, rec.channel, promptCommand({ turn: f.turn, by: rec.by, agent: rec.principal, cli: rec.cli, mode: rec.mode, session: f.session ?? undefined, signIn: rec.signIn ?? undefined, stdinSha256: sha(e.text) }));
            return;
        }
        if (!f.turn) return;
        if (e.type === 'done') {
            await record(rec.run, rec.channel, turnOutcome({ turn: f.turn, state: e.ok ? 'done' : 'failed', error: e.error }));
            await judgeTerminal(rec.session, f.turn, rec);
            f.turn = null;
            return;
        }
        const r = turnEvent(f.turn, e.type === 'tool' || e.type === 'tool-result' ? await withUnit(e, workFolder(rec.run)) : e);
        if (r) await record(rec.run, rec.channel, r);
    }

    async function list({ fresh = false } = {}) {
        await sweep();
        const clis = await detect({ fresh });
        const folder = here.folder();
        await readSignInReadings(folder && here.writable(folder) ? here.pathOf(folder) : null);
        const { route, strategy } = await routeSettings();
        const { candidates, problems } = await candidatesAt(folder, { fresh, wait: true });
        // What each routed agent's key has been priced at today (`agents.routeBudgets` counts from local midnight): the
        // settings page shows it beside the bound, so a person reads the bound against what the day has used.
        const spentToday = candidates.some(c => c.via) ? await routeSpentBy(midnight()) : null;
        return {
            host: hostName, route, strategy, sandbox: await sandboxOf(),
            // How this host keeps its agents' processes from the person's tokens (./agent-sandbox.mjs).
            // `protected`: how many authority files and folders an agent's process here cannot write (./authority-files.mjs).
            confinement: { kind: confinement.kind, reason: confinement.reason, abstractSockets: confinement.abstractSockets, pathSockets: confinement.pathSockets, network: confinement.network, networkReason: confinement.networkReason, launchReason: confinement.launchReason, blocked: confinement.blocked, ...await networkReport(), protected: await heldIn(folder) },
            clis: await Promise.all(clis.map(async c => {
                const refused = await refusalOf(c.id, null);
                return { ...c, ...(refused ? { refused } : {}), mode: await modeOf(c.principal, folder), limit: limits[signInKey(c.id)] ?? null };
            })),
            // Each instance a thread here may run, with its sign-in (a name of this computer) and what the CLI says of it.
            instances: await Promise.all(candidates.map(async ({ instructions: _i, path: _p, ...c }) => ({ ...c, ...(c.via ? { spentToday: spentToday.get(c.id) ?? 0 } : {}), mode: await modeOf(c.principal, folder), limit: limits[signInKey(c.cli, c.signIn)] ?? null }))),
            signIns: await listSignIns(dirs.user),
            problems,
            programs: [...await programs.listedAt(folder), ...await realtime.listed()],
        };
    }
    // ── what each agent costs and did (packages/domain/world/agent-cost.js; docs/agents.md § an agent's cost and work) ──
    let catalogRead = null; // { at, rows }: the platform's model rows, read again after CATALOG_MS
    /**
     * The platform's model catalog (`GET /v1/models`, public: no key is sent), which prices the turns of a CLI that
     * reports no cost (Codex). Null when it cannot be read; the cost of those turns is then unknown, with that reason.
     */
    async function catalog() {
        if (catalogRead && now() - catalogRead.at < CATALOG_MS) return catalogRead.rows;
        const { api } = await accountCredential().catch(() => ({ api: null }));
        if (!api) return null;
        const rows = await doFetch(`${api}/v1/models`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
            .then(r => (r.ok ? r.json() : null)).then(j => (Array.isArray(j?.models) ? j.models : null), e => { log(`[agents] the model catalog at ${api}: ${e.message}`); return null; });
        if (rows) catalogRead = { at: now(), rows };
        return rows;
    }
    /** The run folders of the call's folder and of the folders below it, three deep (a thread's run is beside the file it is of). */
    async function runDirsHere() {
        const folder = here.folder();
        return runDirsBelow(folder && here.writable(folder) ? [here.pathOf(folder)] : []);
    }
    /** The run folders of each folder (absolute paths) and of the folders below it, three deep, each once. */
    async function runDirsBelow(roots) {
        const runsDirs = [], out = [];
        const walk = async (dir, depth) => {
            for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
                if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'node_modules') continue;
                if (d.name === 'runs') runsDirs.push(path.join(dir, d.name));
                else if (depth < 3) await walk(path.join(dir, d.name), depth + 1);
            }
        };
        for (const root of roots) await walk(root, 0);
        for (const r of new Set(runsDirs)) out.push(...(await readdir(r, { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory()).map(d => path.join(r, d.name)));
        return out;
    }
    /**
     * Each CLI agent's plan or price, spend, work and window use, from the records of threads: `run` (one thread, over
     * its whole span), else every thread of the call's folder (its runs/ and those of the folders below it) over the last
     * `days` days. Every agent on a sign-in is read, since they share it; `agent` keeps that one's row, and reads the
     * threads of every folder this host records in (`recordFolders`: its drives and synced folders) with the call's:
     * an agent's cost is the agent's, not a folder's, and its own page is opened in its own folder, where no thread
     * ran. → { from, to, members }.
     */
    async function cost({ run: runRef = null, agent = null, days = 30 } = {}) {
        const s = await settings(), to = now();
        let runDirs = [], from = null;
        if (runRef) runDirs = [runDirOf(await readRun(runRef))];
        else {
            if (!Number.isFinite(days) || days <= 0 || days > 366) throw refuse('days is a number of days from 1 to 366', 400);
            from = to - days * 86400000;
            runDirs = agent ? [...new Set([...(await runDirsHere()), ...(await runDirsBelow(await recordFolders()))])] : await runDirsHere();
        }
        const list = await costMembers(runDirs);
        // The catalog is read only when a turn needs it: one with tokens and a model, whose CLI reported no cost.
        const unreported = list.some(m => m.turns.some(t => t.costUsd === null && t.model && (t.input || t.output || t.cached)));
        const rows = memberCosts({ members: list, plans: s.get('agents.plans') ?? {}, policy: s.get('agents.usagePolicy') ?? {}, catalog: unreported ? await catalog() : null, from, to })
            .filter(r => !agent || r.member === agent)
            // The sign-in's windows as last read (a turn or the usage policy's reading): the account's, its own use included.
            .map(r => ({ ...r, limit: limits[signInKey(r.cli, r.signIn)] ?? null }));
        return { from: from === null ? null : new Date(from).toISOString(), to: new Date(to).toISOString(), members: rows };
    }
    /**
     * What this host reports of its agents' cost to the platform (agent-cost-report.js; docs/agent-clis.md § a host's
     * cost report): one row per agent per UTC day over the last REPORT_DAYS days, today included, from the threads of
     * `folders` (absolute paths) and the folders below them. Each day is priced alone, as `cost` prices a span: a plan
     * is charged by the UTC day, so the days add up to the month. → { from, to, rows }; a row holds no turn's text.
     */
    async function costReport({ folders = [], days = REPORT_DAYS } = {}) {
        const s = await settings(), to = now();
        const today = Date.UTC(new Date(to).getUTCFullYear(), new Date(to).getUTCMonth(), new Date(to).getUTCDate());
        const from = today - (days - 1) * 86400000;
        const list = await costMembers(await runDirsBelow(folders));
        const unreported = list.some(m => m.turns.some(t => t.from >= from && t.costUsd === null && t.model && (t.input || t.output || t.cached)));
        const rows = unreported ? await catalog() : null, plans = s.get('agents.plans') ?? {}, policy = s.get('agents.usagePolicy') ?? {};
        const perDay = [];
        for (let d = from; d <= today; d += 86400000)
            perDay.push({ day: new Date(d).toISOString().slice(0, 10), members: memberCosts({ members: list, plans, policy, catalog: rows, from: d, to: Math.min(d + 86400000, to + 1) }) });
        return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), rows: reportRowsOf(perDay) };
    }
    /**
     * The CLI agents of the threads in `runDirs` with their sign-in, plan word, turns and task attempts: what
     * `memberCosts` prices. Every agent on a sign-in is read, since they share it.
     */
    async function costMembers(runDirs) {
        const members = new Map(), readers = new Map();
        // The gates of the checkout a thread works in (./task-gates.mjs), read once a repository: the branch its tasks
        // land on is the checkout's HEAD. A task done whose merge broke a gate is a suspect and counts half.
        const gatesAt = async dir => {
            const repo = await repoOf(dir);
            if (!repo) return null;
            if (!readers.has(repo)) readers.set(repo, await gateReader(repo, { branch: 'HEAD' }).catch(e => { log(`[agents] the gates of ${repo}: ${e.message}`); return null; }));
            return readers.get(repo);
        };
        for (const dir of runDirs) {
            const ids = await agentIdsOf(dir);
            if (!ids.length) continue;
            const attempts = costAttempts((await readStream(dir, tasksStream.id, { grown: true }).catch(() => ({ records: [] }))).records);
            if (attempts.some(a => a.commit)) await (await gatesAt(dir))?.judge(attempts);
            for (const id of ids) {
                const { records } = await readStream(dir, agentStream(id).id, { grown: true }).catch(() => ({ records: [] }));
                const prompt = records.findLast(r => r.verb === 'prompt' && CLI_IDS.includes(r.cli));
                if (!prompt) continue;
                const m = members.get(id) ?? { id, at: -Infinity, attempts: [], turns: [] };
                // The agent's sign-in is the one its newest prompt ran on.
                if (Date.parse(prompt.t) > m.at) Object.assign(m, { at: Date.parse(prompt.t), cli: prompt.cli, signIn: prompt.signIn ?? null, via: prompt.via ?? null });
                m.word = records.findLast(r => r.event === 'limit' && r.plan)?.plan ?? m.word ?? null;
                m.turns.push(...costTurns(records));
                m.attempts.push(...attempts.filter(a => a.member === id));
                members.set(id, m);
            }
        }
        return Promise.all([...members.values()].map(async m => {
            if (m.via) return { ...m, kind: 'api-key' };
            const d = await detectHome(m.cli, m.signIn);
            return { ...m, word: d.plan ?? m.word, kind: d.kind ?? null };
        }));
    }
    /** One instance of a CLI harness along the search path of `folder`, by its id (or route), or a refusal. */
    async function instanceOf(folder, id) {
        const { instances, problems } = await instancesAt(folder);
        const i = instances.find(x => x.route === id);
        if (i) return i;
        const why = problems.find(p => nameOf(folderOf(p.address)) === id)?.problem;
        throw refuse(`${id} is not an agent along the search path of ${folder}${why ? `: ${why}` : ': no agents/' + id + '/agent.tsx whose lineage reaches a CLI harness or a program harness it runs'}`, 400);
    }
    async function closeAll() {
        closed = true;
        questionQueue.cancelPending();
        await Promise.all([threadTasks.closeAll(), taskLoops.closeAll()]);
        await realtime.closeAll();
        const turnsEnding = [...running.values()];
        for (const slot of turnsEnding) { halt(slot); signalTurn(slot.child, 'SIGTERM'); }
        // A turn's tail writes the run, the sign-in's home and the user folder: the host is closed when they are written.
        await Promise.all(turnsEnding.map(slot => slot.ended));
        await Promise.all([questionQueue.close(), resuming]);
        clearInterval(sweeping);
        sweeping = null;
        for (const [dir, t] of [...terminals]) await endTerminal(dir, t);
        for (const rec of [...recorders.values()]) await stopRecorder(rec);
        confinement.close?.();
        minted.clear();
    }
    // ── rating agents' work and routing by it (./agent-routing.mjs, docs/agent-routing.md) ──
    /**
     * The folders a thread's knowledge is read from, its drive's root first and its own folder last: each folder's
     * level folder is the `.commandagi/` in it (docs/agent-routing.md § knowledge and its layers). The user level,
     * `cloud://home/user-commandagi/global` and the examples are not folder levels and are read as levels of their own.
     */
    function foldersAlong(folder) {
        if (!folder) return [];
        let a, l;
        try { a = here.resolve(folder); l = here.locate(a); }
        catch { return []; }
        if (l.kind !== 'mount') return [];
        const { drive } = parseAddress(a);
        const rel = (l.rel ?? '').split('/').filter(Boolean);
        return [drive, ...rel.map((_, i) => `${drive}/${rel.slice(0, i + 1).join('/')}`)]
            .map((address, i) => ({ dir: path.join(l.root, ...rel.slice(0, i)), address }))
            // The home drive's own `.commandagi/` is the user level, never a folder level (docs/namespace.md).
            .filter((f, i) => !(i === 0 && l.mount === 'home'));
    }
    const routing = createRouting({
        dirs, now, log,
        // routing.tsx at a level's `agents/routing/` (docs/agent-routing.md § knowledge and its layers): the global and
        // user levels every task inherits, then each folder from the thread's drive root down to its own folder, whose
        // level folder is its `.commandagi/`. A document that does not read is left out with a log line, never silently:
        // one broken file must not stop the routing, and a person must know their rule is not in force. So is one whose
        // bytes an agent's own process wrote (./agent-writes.mjs): it steers no turn until a person writes it.
        knowledge: async folder => {
            const read = async (base, address) => {
                const filename = path.join(base, 'agents', 'routing', 'routing.tsx');
                const source = await readFile(filename, 'utf8').catch(e => e.code === 'ENOENT' ? null : Promise.reject(e));
                if (source === null) return null;
                if (await agentWrites.refused(here.addressOf(filename) ?? filename, source)) { log(`[agents] ${address}: ${AGENT_WROTE}`); return null; }
                return readOntology('routing.tsx', source).catch(e => { log(`[agents] ${address}: ${e.message}`); return null; });
            };
            const inherited = [];
            for (const [base, address] of [[dirs.global, 'cloud://home/user-commandagi/global'], [dirs.user, 'the user level']]) {
                const layer = await read(base, `${address}/agents/routing/routing.tsx`).catch(e => { log(`[agents] ${address}: ${e.message}`); return null; });
                if (layer) inherited.push(layer);
            }
            const local = [];
            for (const { dir, address } of foldersAlong(folder)) {
                const layer = await read(path.join(dir, '.commandagi'), `${address}/.commandagi/agents/routing/routing.tsx`);
                if (layer) local.push(layer);
            }
            return { inherited, local };
        },
        costs: async () => Object.fromEntries((await cost({ days: 30 })).members.map(r => [r.member, r.usdPerTask])),
    });
    /** The `tasks` stream of a run: its records, and the task's address by an address, an id or a file's name. */
    async function taskRecords(run, task) {
        const dir = runDirOf(run);
        const { records } = await readStream(dir, tasksStream.id).catch(() => ({ records: [] }));
        const addr = records.map(r => r.task).find(a => a && (a === task || nameOf(a) === task || nameOf(a).replace(/\.task\.[a-z]+$/i, '') === task || a.endsWith(`/${task}`)));
        if (!addr) throw refuse(`${task} is no task of ${run.address}: its tasks stream has no claim of it`, 404);
        return { dir, records, task: addr };
    }
    /** A rating of a task's work, from the outcome rating the loop recorded (its configuration, its text, its importance). */
    async function recordRating(run, dir, records, rating) {
        await bind(run, tasksStream);
        await record(run, tasksStream, tasksEvent('rated', { ...rating, agent: records.findLast(r => r.task === rating.task && r.event === 'done')?.agent }));
        await routing.observe(rating);
        return rating;
    }
    /**
     * Rate a task's finished work (docs/agent-routing.md § ratings). `source`: owner (`reaction`: up | down, or a
     * `score`; a person only), review (a model's or a person's), person, revert. `by` is the rater: a person's principal
     * rates as a person, an agent's as a model. → the rating.
     */
    async function rate({ run: runRef, task, source = 'review', reaction = null, score = null, precision = null, confidence = null, importance = null, note = null, by }) {
        parseMemberRef(by);
        if (!RATING_SOURCES.includes(source) || source === 'outcome' || source === 'merge' || source === 'gate') throw refuse('a rating by hand has the source owner, review, person or revert (the outcome, merge and gate ratings come from `agents.syncRatings`)', 400);
        const person = by.startsWith('person:');
        if (source === 'owner' && !person) throw refuse('the owner\'s reaction is a person\'s: an agent cannot rate as the owner', 403);
        const run = await readRun(runRef);
        const t = await taskRecords(run, task);
        const first = t.records.find(r => r.event === 'rated' && r.task === t.task && r.source === 'outcome');
        if (!first) throw refuse(`${task} has no finished work to rate yet: its member has not ended it`, 409);
        const base = { task: t.task, config: first.config, importance: importance ?? first.importance, about: first.about };
        const rater = { kind: person ? 'person' : 'model', id: by };
        const rating = source === 'owner' ? ownerRating(reaction ?? score, base, by)
            : ratingRecord({ ...base, source, rater, score: score ?? (reaction === 'up' ? 1 : reaction === 'down' ? 0 : reaction), precision: precision ?? (person ? 0.9 : 0.7), confidence: confidence ?? (person ? 0.8 : 0.7), note });
        return recordRating(run, t.dir, t.records, rating);
    }
    /**
     * Rate a thread's done tasks by what the repository says (the merge, the gate's verdict on it, a revert of it): the
     * system's ratings, each source once per task. → the new ratings.
     */
    async function syncRatings({ run: runRef }) {
        const run = await readRun(runRef);
        const dir = runDirOf(run);
        const { records } = await readStream(dir, tasksStream.id).catch(() => ({ records: [] }));
        const attempts = costAttempts(records).filter(a => a.outcome === 'done' && a.commit);
        const repo = await repoOf(dir);
        if (!repo || !attempts.length) return { ratings: [] };
        await (await gateReader(repo, { branch: 'HEAD' })).judge(attempts);
        const out = [];
        for (const a of attempts) {
            const first = records.find(r => r.event === 'rated' && r.task === a.task && r.source === 'outcome');
            if (!first) continue;
            const base = { task: a.task, config: first.config, importance: first.importance, about: first.about };
            for (const rating of ratingsOfAttempt(a, base, { reverted: a.reverted })) {
                if (rating.source === 'outcome' || records.some(r => r.event === 'rated' && r.task === a.task && r.source === rating.source && r.rater?.kind === 'system')) continue;
                out.push(await recordRating(run, dir, records, rating));
            }
        }
        return { ratings: out };
    }
    /** The pool again from every rating in the threads of the call's folder (the pool file is derived from them). */
    async function rebuildRouting() {
        const ratings = [];
        for (const dir of await runDirsHere()) {
            const { records } = await readStream(dir, tasksStream.id).catch(() => ({ records: [] }));
            for (const r of records) if (r.event === 'rated') ratings.push({ ...r });
        }
        ratings.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
        return routing.rebuild(ratings.map(({ t, ...r }) => ({ ...r, at: t })));
    }

    // ── a thread's agent members over its mounted tasks, in parallel (./thread-tasks.mjs) ──
    const threadTasks = createThreadTasks({
        here, dirs, log, now, routing, principal: loopPrincipal, ...threadTasksOptions,
        thread: {
            readRun, workFolder, record, bind,
            say: (run, text) => say(run, loopPrincipal, text),
            // The agents added as members (start --member, join): the thread's own agent, which only speaks in it, works no task.
            members: async run => (await addedMembers(run)).map(a => `agent:${a}`),
            joined: joinTimes,
            candidates: async (folder, run = null) => { if (run) await readSignInReadings(run.dir); return (await candidatesAt(folder)).candidates; },
            limits: async (run, members = null) => { await readSignInReadings(run.dir); if (members) await freshen(members, await policyOf()); return limits; },
            settings,
            filesGrantGaps,
            turn: args => oneTurn(args),
            stopLane,
            posts: run => chatOf(run),
            interruptLane,
        },
    });
    // ── the supervisor this host runs over those loops (./agent-supervisor.mjs): revive, refill, reap ──
    const supervisor = createAgentSupervisor({
        here, log, now, settings, principal: loopPrincipal,
        tasks: {
            active: ref => threadTasks.active(ref),
            status: args => threadTasks.status(args),
            open: (run, by, opts) => threadTasks.open(run, by, opts),
            stop: args => threadTasks.stop(args),
            refillView: async run => hostMountedView({ runDir: mountsDirOf(run), runAddress: run.address, runRoot: run.root, here, synced: (await settings()).get('host.sync') ?? [] }),
        },
        record: (run, stream, r) => record(run, stream, r),
        threads: () => supervisionThreads(),
    });

    /**
     * One model call of a scene's agent (docs/agent-clis.md § an agent in a scene): the page runs the agent's loop beside
     * its simulation, and each call comes here, where the person's account for the route is held. `model` names its
     * route as an instance's does (`deepinfra/zai-org/GLM-5.3`), and the route is chosen as for an instance
     * (`routeAt`: the owner's rule on OpenAI and Anthropic models holds), on its Anthropic Messages endpoint, the one every
     * route serves. The account is the first of the route's service that holds its key; the call is priced at the
     * route's list prices, as a routed turn is. → the answer (OpenAI's chat shape), its `usage` { input, output, cached,
     * costUsd? } and what `served` it { via, model, account }. The key never leaves the host but to the provider.
     */
    async function sceneModel({ model, messages, tools, maxTokens }) {
        const refuse = (status, message, code) => Object.assign(Error(message), { status, ...(code ? { code } : {}) });
        if (typeof model !== 'string' || !model)
            throw refuse(422, `a scene's agent names its model on a route: <route>/<model>, a route of ${Object.keys(API_ROUTES).join(', ')}`, 'route');
        let api;
        try {
            api = routeAt('claude', model);
        }
        catch (e) {
            throw refuse(422, e.message, 'route');
        }
        if (!api)
            throw refuse(422, `${model} names no API route: a scene's agent runs on ${Object.keys(API_ROUTES).join(', ')} (a CLI's sign-in runs only its CLI)`, 'route');
        if (!Array.isArray(messages) || !messages.length || (tools !== undefined && !Array.isArray(tools)))
            throw refuse(400, 'a model call needs messages and, if any, a list of tools');
        const { account, key } = await routeKeyOf(api);
        if (!key)
            throw refuse(503, `no ${API_ROUTES[api.route].label} account here: \`commandagi secret set ${api.need}\``, 'no_account');
        const answer = await messagesChat({ base: api.base, key, model: api.model, fetchImpl: doFetch })({ messages, tools, maxTokens: Math.min(8000, Number(maxTokens) || 2000) });
        const price = await routePrice(api).catch(() => null), costUsd = price ? catalogCostUsd(answer.usage, price, { cachedOutsideInput: true, at: new Date(now()) }) : null;
        return { ...answer, usage: { ...answer.usage, ...(costUsd === null ? {} : { costUsd }) }, served: { via: api.route, model: api.model, account } };
    }
    return { confinement, detect, list, usage, cost, costReport, verify, start, model: sceneModel, join, leave, seat, unseat, lineage: agentLineage, newAgent, turn, post, stepDoor, stop, close, terminal, terminalEnded, settleCrashed, closeAll, revokeEndedThreadGrants, realtime, tasks: threadTasks, supervisor, routing: { describe: routing.describe, rate, syncRatings, rebuild: rebuildRouting, pool: routing }, mounts, mount, unmount, watchMountingThreads, heldThreads, supervise, questionAsked, questionAnswered, resumeQuestionTurns, noteWriter, running: () => [...running.keys()] };
}

/**
 * The `.cursor/mcp.json` of the sign-in's folder, as the CLI would read it (CommandAGI's server is merged into a copy),
 * or null. A Cursor agent runs on a sign-in only: its config folder is the host's, so the file is its own state.
 */
const cursorMcpFile = signDir => {
    if (!signDir) throw Error('a Cursor agent runs on a sign-in of its own: it has no .cursor/mcp.json in the default home');
    return path.join(signDir, '.cursor', 'mcp.json');
};
async function readCursorMcp(signDir) {
    try { const j = JSON.parse(await readFile(cursorMcpFile(signDir), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; }
}
/** The Gemini system settings the CLI would have read (to add CommandAGI's server to a copy of them), or null. */
async function readGeminiSystemSettings(env) {
    const file = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ?? (process.platform === 'darwin' ? '/Library/Application Support/GeminiCli/settings.json' : process.platform === 'win32' ? 'C:\\ProgramData\\gemini-cli\\settings.json' : '/etc/gemini-cli/settings.json');
    try { const j = JSON.parse(await readFile(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; }
}
/**
 * Signal a turn's CLI and everything it started. The turn has a process group of its own: pasta's parent exits on a
 * signal and leaves the namespace's processes holding the turn's pipes, so a signal to the child alone never ends the
 * turn ('close' waits for the pipes). A child that is no group leader (a stand-in in a test) gets the plain signal.
 */
function signalTurn(child, signal) {
    if (!child) return;
    try {
        if (child.spawnargs && child.pid && process.platform !== 'win32') { process.kill(-child.pid, signal); return; }
    }
    catch { }
    try { child.kill(signal); } catch { }
}
/**
 * Ask a CLI for its plan's usage with no turn spent (agent-clis.js usageProbe), its home in `env`: → a limit event
 * (usageReading) or null when it could not say. The CLI runs once, no shell; stdin stays open until it has answered.
 */
export function readUsage(cli, { bin, env, spawnImpl = spawn }) {
    const probe = usageProbe(cli);
    if (!probe) return Promise.resolve(null);
    return new Promise(resolve => {
        let out = '', done = false, reading = null, child;
        // The reading is settled when the process has exited (or 5 s after it was told to stop), so the host's one
        // queue of probes holds one process at a time.
        const exited = () => { clearTimeout(timer); resolve(done ? reading : usageReading(cli, out)); };
        const finish = () => { if (done) return; done = true; clearTimeout(timer); reading = usageReading(cli, out); try { child?.stdin?.end(); child?.kill('SIGTERM'); } catch { } if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return resolve(reading); setTimeout(exited, 5_000).unref?.(); };
        const timer = setTimeout(finish, probe.timeoutMs);
        try { child = spawnImpl(bin, probe.argv, { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); }
        catch { return finish(); }
        child.on('error', () => { finish(); resolve(reading); });
        child.on('close', () => { finish(); exited(); });
        child.stdin.on('error', () => { });
        createInterface({ input: child.stdout }).on('line', line => { if (out.length < 1 << 20) out += line + '\n'; if (probe.done(line)) finish(); });
        if (probe.input) child.stdin.write(probe.input.map(l => l + '\n').join(''));
        else child.stdin.end();
    });
}
/** What Codex's own session file says about a turn (codexSession: its model and limits), or null. */
export async function readCodexSession(session, { home = os.homedir(), env = process.env } = {}) {
    const file = await codexSessionFile(path.join(env.CODEX_HOME ?? path.join(home, '.codex'), 'sessions'), session, { readdir });
    return file ? codexSession(await readFile(file, 'utf8').catch(() => '')) : null;
}
