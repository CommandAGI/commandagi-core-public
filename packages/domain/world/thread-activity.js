/**
 * A thread's column as a person reads it (pure, no dependencies): the wire's ChatMessages (T/MessageList.tsx
 * `ChatMessage`, which the local socket and the cloud both send) folded into prose, one-line summaries of an agent's
 * work, fan-out lines and the files and documents a turn made (docs/worlds-and-runs.md § a thread's column).
 *
 * `toolClass` names what a tool call did from the tool's name and its input JSON. Both are machine data (a CLI's or an
 * MCP server's tool name, the arguments the model passed), read by their grammar; nothing here reads a person's or an
 * agent's words.
 */

export const TOOL_CLASSES = Object.freeze(['read', 'list', 'search', 'edit', 'command', 'browse', 'device', 'message', 'connection', 'other']);

/** The MCP server whose tools are CommandAGI's own: classed by the tool, never a connection. */
const OWN_SERVER = 'commandagi';

/** The extensions a document app opens (code documents of kinds, and Markdown); a `.tsx` of no kind is code. */
export const DOCUMENT_EXTENSIONS = Object.freeze(['.3d.tsx', '.sch.tsx', '.pcb.tsx', '.page.tsx', '.sheet.tsx', '.deck.tsx', '.draw.tsx', '.paint.tsx', '.pdf.tsx', '.md']);

// ---- input JSON ----------------------------------------------------------------------------------------------------

/**
 * A tool's input as an object. A recorded input is a JSON string and may be clipped mid-value (the host clips long
 * inputs), so a string that does not parse is read as a JSON prefix: every top-level key whose value is complete, and
 * a string value cut short as far as it goes. Not JSON at all → {}.
 */
export function toolInput(input) {
    if (input && typeof input === 'object') return input;
    if (typeof input !== 'string' || !input.trim()) return {};
    try { const v = JSON.parse(input); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
    catch { return prefixObject(input); }
}

/** The complete leading members of a clipped JSON object (a JSON tokenizer over the prefix; pure). */
function prefixObject(s) {
    const out = {};
    let i = s.indexOf('{');
    if (i < 0) return out;
    i++;
    const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
    const str = () => { // at a quote → { value, done }
        let v = '';
        i++;
        while (i < s.length) {
            const c = s[i];
            if (c === '"') { i++; return { value: v, done: true }; }
            if (c === '\\') {
                const e = s[i + 1];
                if (e === undefined) break;
                if (e === 'u') { const h = s.slice(i + 2, i + 6); if (h.length < 4) break; v += String.fromCharCode(parseInt(h, 16)); i += 6; continue; }
                v += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' })[e] ?? e;
                i += 2;
                continue;
            }
            v += c;
            i++;
        }
        return { value: v, done: false };
    };
    const skipValue = () => { // a complete non-string value → its JSON text, or null when cut short
        const start = i;
        let depth = 0;
        while (i < s.length) {
            const c = s[i];
            if (c === '"') { if (!str().done) return null; continue; }
            if (c === '{' || c === '[') depth++;
            else if (c === '}' || c === ']') { if (depth === 0) break; depth--; if (depth === 0) { i++; break; } }
            else if (c === ',' && depth === 0) break;
            i++;
        }
        if (depth !== 0) return null;
        try { return { value: JSON.parse(s.slice(start, i).trim()) }; } catch { return null; }
    };
    for (;;) {
        ws();
        if (s[i] !== '"') return out;
        const key = str();
        if (!key.done) return out;
        ws();
        if (s[i] !== ':') return out;
        i++;
        ws();
        if (s[i] === '"') { const v = str(); out[key.value] = v.value; if (!v.done) return out; }
        else { const v = skipValue(); if (!v) return out; out[key.value] = v.value; }
        ws();
        if (s[i] !== ',') return out;
        i++;
    }
}

// ---- the tool table ------------------------------------------------------------------------------------------------

const firstString = (o, keys) => { for (const k of keys) if (typeof o[k] === 'string' && o[k]) return o[k]; return undefined; };
const PATH_KEYS = ['file_path', 'absolute_path', 'notebook_path', 'path', 'file', 'target_file', 'filename'];
const joinPath = (folder, p) => !p ? undefined : !folder || /^[a-z]+:\/\//.test(p) || p.startsWith('/') ? p : `${folder.replace(/\/+$/, '')}/${p}`;
/** The file a call names: an absolute path or address as given; a relative path under the call's folder. */
const filePath = i => joinPath(typeof i.folder === 'string' ? i.folder : undefined, firstString(i, PATH_KEYS));
const unitOf = i => firstString(i, ['unit', 'uid', 'embodiment', 'device', 'computer', 'host']);

/** Shell words of a command line (quotes honoured; a grammar, not a reading of prose). */
function shellWords(line) {
    const words = [];
    let w = '', q = null, any = false;
    for (let k = 0; k < line.length; k++) {
        const c = line[k];
        if (q) { if (c === q) q = null; else if (c === '\\' && q === '"' && k + 1 < line.length) w += line[++k]; else w += c; continue; }
        if (c === '"' || c === "'") { q = c; any = true; continue; }
        if (c === '\\' && k + 1 < line.length) { w += line[++k]; any = true; continue; }
        if (/\s/.test(c) || c === ';' || c === '|' || c === '&' || c === '(' || c === ')') {
            if (w || any) words.push(w);
            w = ''; any = false;
            if (!/\s/.test(c)) words.push(c);
            continue;
        }
        w += c; any = true;
    }
    if (w || any) words.push(w);
    return words;
}
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'fish']);
/** The program a command line runs first: `/bin/bash -lc "pwd; rg …"` → `pwd`; `FOO=1 npm test` → `npm`. */
export function commandHead(command) {
    return commandWords(command)?.[0];
}
/** A word that reads as a program's subcommand or plain argument (`test`, `status`, `firmware`), not a flag or a path. */
const PLAIN_WORD = /^[A-Za-z][A-Za-z0-9:._-]{0,23}$/;
/**
 * A command line said short: its program and the word after it when that word is plain: `npm test`, `git status`,
 * `ls firmware`; `ls -la` → `ls` (pure; a grammar of shell words, not a reading of prose).
 */
export function commandShort(command) {
    const words = commandWords(command);
    if (!words?.length) return undefined;
    return PLAIN_WORD.test(words[1] ?? '') ? `${words[0]} ${words[1]}` : words[0];
}
/** The words of the first command a line runs, from its program (basename) to the first separator. */
function commandWords(command) {
    if (Array.isArray(command)) command = command.map(String).join(' ');
    if (typeof command !== 'string') return undefined;
    let words = shellWords(command.trim());
    for (let guard = 0; guard < 4; guard++) {
        while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
        if (words[0] === 'cd' || words[0] === 'sudo' || words[0] === 'env' || words[0] === 'exec' || words[0] === 'time') {
            if (words[0] === 'cd') { const sep = words.findIndex(w => w === ';' || w === '&'); words = sep < 0 ? words : words.slice(sep + 1).filter((w, k, a) => !(k === 0 && w === '&')); }
            else words = words.slice(1);
            continue;
        }
        const base = words[0]?.split('/').pop();
        if (base && SHELLS.has(base)) {
            const c = words.findIndex((w, k) => k > 0 && /^-[a-z]*c[a-z]*$/.test(w));
            if (c > 0 && typeof words[c + 1] === 'string') { words = shellWords(words[c + 1].trim()); continue; }
        }
        break;
    }
    const from = words.findIndex(w => !/^[;|&()]$/.test(w));
    if (from < 0) return undefined;
    const rest = words.slice(from);
    const end = rest.findIndex(w => /^[;|&()]$/.test(w));
    const first = end < 0 ? rest : rest.slice(0, end);
    return [first[0].split('/').pop() || first[0], ...first.slice(1)];
}

const step = (cls, verb, extra = {}) => {
    const o = { class: cls, verb };
    for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') o[k] = v;
    return o;
};
const read = i => step('read', 'read', { object: filePath(i), path: filePath(i) });
const list = i => { const p = filePath(i) ?? firstString(i, ['dir_path', 'directory', 'folder']); return step('list', 'list', { object: firstString(i, ['pattern', 'glob']) ?? p, path: p }); };
const search = i => step('search', 'search', { object: firstString(i, ['pattern', 'query', 'q', 'regex']), path: filePath(i) });
const edit = (verb = 'edit') => i => step('edit', verb, { object: filePath(i), path: filePath(i) });
/**
 * A command: said short (`npm test`), with the description its agent gave it when it gave one (Claude Code's Bash
 * `description`: the agent's own words for the step) and the whole command line, which an opened step shows.
 */
const command = i => {
    const line = i.command ?? i.cmd ?? i.argv;
    return step('command', 'run', { object: commandShort(line), description: typeof i.description === 'string' ? i.description.trim().slice(0, 200) : undefined, command: Array.isArray(line) ? line.map(String).join(' ') : typeof line === 'string' ? line : undefined });
};
const fetch = i => step('browse', 'open', { object: firstString(i, ['url', 'uri']) });
const message = i => step('message', 'send', { object: firstString(i, ['to', 'recipient', 'subagent_type', 'agent', 'thread', 'threadId', 'channel', 'description']) });
const nothing = () => step('other', 'use');

/** Codex's file change: one call, many files; the verb is the first change's kind. */
const fileChange = i => {
    const changes = Array.isArray(i.changes) ? i.changes.filter(c => c && typeof c.path === 'string') : [];
    const verbOf = k => k === 'add' ? 'create' : k === 'delete' ? 'delete' : 'edit';
    const files = changes.map(c => ({ path: c.path, op: verbOf(c.kind) }));
    return step('edit', changes.length ? verbOf(changes[0].kind) : 'edit', { object: files[0]?.path, path: files[0]?.path, files: files.length > 1 ? files : undefined });
};
/** CommandAGI's write_file names `expect: null` to create a file that must not exist yet; a version to change one. */
const writeFile = i => {
    if (typeof i.file_path === 'string') return edit('create')(i); // Gemini CLI's write_file: { file_path, content }
    return edit(i.expect === null ? 'create' : 'edit')(i);
};

/**
 * The platform's write_drive_file: `{ name, path? (its folder), content }` makes a file of that name. The step names it;
 * it gives no path to open (a Drive's folder is the thread's, and the line's result names the file by its id).
 */
const driveWrite = i => typeof i.name === 'string' && i.name ? step('edit', 'create', { object: joinPath(typeof i.path === 'string' && i.path ? i.path : undefined, i.name) }) : edit()(i);
/** A browser's verbs: the Chrome extension's tools and their `action` (machine names). */
const BROWSER_ACTIONS = {
    left_click: 'click', right_click: 'click', double_click: 'click', triple_click: 'click', middle_click: 'click', click: 'click',
    left_click_drag: 'click', drag: 'click', hover: 'click', scroll: 'click', scroll_to: 'click',
    type: 'type', key: 'type', screenshot: 'read', zoom: 'read', wait: 'use'
};
const browser = (verb) => i => step('browse', verb, { object: firstString(i, ['url', 'query', 'text']) });
const browserComputer = i => step('browse', BROWSER_ACTIONS[i.action] ?? 'use', { object: i.action === 'type' ? undefined : firstString(i, ['url']) });

/** A computer of ours (computer_act): its action's verb; the unit is named by the session's channel, or by `tool.unit`. */
const COMPUTER_VERBS = {
    click: 'click', double_click: 'click', triple_click: 'click', right_click: 'click', middle_click: 'click', move: 'click', drag: 'click',
    mouse_down: 'click', mouse_up: 'click', scroll: 'click', press: 'click', key: 'type', type: 'type', set_text: 'type', elements: 'read', wait: 'use'
};
const computerAct = i => {
    const actions = Array.isArray(i.actions) ? i.actions : i.action ? [i.action] : [];
    // The host's actions are records ({ verb } or { type }); the platform's are a name ({ action: 'click' }, or steps
    // [{ action, payload }]).
    const first = actions[0];
    const verb = actions.length ? COMPUTER_VERBS[typeof first === 'string' ? first : first?.verb ?? first?.type ?? first?.action] ?? 'use' : 'use';
    return step('device', verb, { unit: unitOf(i), object: unitOf(i) });
};
const device = verb => i => step('device', verb, { unit: unitOf(i), object: unitOf(i) ?? firstString(i, ['channel', 'session', 'world']) });
const connection = i => step('connection', 'call', { server: firstString(i, ['integration', 'app', 'provider', 'service']), object: firstString(i, ['tool', 'action', 'method', 'operation']) });

/**
 * Tools by exact name (lower case): Claude Code, Codex, Gemini CLI, Cursor, and CommandAGI's own (the MCP server
 * `commandagi`, a thread's platform tools in the cloud, the realtime and mech agents' tools).
 */
const TOOLS = {
    // files
    read: read, read_file: read, read_many_files: read, notebookread: read, read_drive_file: read, read_repo_file: read,
    read_recording_file: read, view: read, cat: read, get_file_contents: read,
    ls: list, list: list, glob: list, list_directory: list, list_drive: list, list_repo_files: list, list_recording_files: list,
    grep: search, search_file_content: search, codebase_search: search, websearch: search, web_search: search,
    graph_search: search, memory_search: search, email_search: search, files_like_this: search, search_tools: search,
    edit: edit(), multiedit: edit(), replace: edit(), str_replace: edit(), str_replace_based_edit_tool: edit(),
    apply_patch: edit(), notebookedit: edit(), file_change: fileChange, write: edit('create'), write_file: writeFile,
    write_drive_file: driveWrite, update_drive_file: edit(), move_drive_file: edit(), delete_drive_file: edit('delete'),
    delete: edit('delete'), task_create: edit('create'), task_update: edit(), task_delete: edit('delete'),
    save_world: i => step('edit', i.expect === null ? 'create' : 'edit', { object: filePath({ ...i, path: i.at }), path: filePath({ ...i, path: i.at }) }),
    // commands
    bash: command, shell: command, run_shell_command: command, local_shell: command, exec_command: command,
    bashoutput: command, killshell: command, killbash: command, run_code: command, run_tests: command,
    evaluate_code: i => step('command', 'run', { object: filePath(i), path: filePath(i) }),
    firmware_gate: i => step('command', 'run', { object: 'firmware_gate', path: typeof i.folder === 'string' ? i.folder : undefined }),
    // the web and browsers
    webfetch: fetch, web_fetch: fetch, web_crawl: fetch, web_answer: i => step('search', 'search', { object: firstString(i, ['query', 'q']) }),
    vpn_fetch: fetch,
    navigate: browser('open'), tabs_create_mcp: browser('open'), tabs_context_mcp: browser('read'), tabs_close_mcp: browser('use'),
    read_page: browser('read'), get_page_text: browser('read'), find: browser('search'), read_console_messages: browser('read'),
    read_network_requests: browser('read'), form_input: browser('type'), file_upload: browser('type'), upload_image: browser('type'),
    javascript_tool: browser('run'), resize_window: browser('use'), gif_creator: browser('use'), computer: browserComputer,
    browser_batch: browser('use'), list_connected_browsers: browser('read'), select_browser: browser('use'), switch_browser: browser('use'),
    // devices and computers
    computer_act: computerAct, computer_screenshot: device('read'), computer_annotate: device('use'),
    act: device('use'), agent_act: device('use'), send_command: device('send'), run_program: device('run'), arm: device('use'),
    stop: device('use'), open_channel: device('open'), close_channel: device('use'), read_channel: device('read'),
    request_frame: device('read'), sample_frame: device('read'), observe: device('read'), perceive_embodiment: device('read'),
    agent_perceive: device('read'), launch_embodiment: device('run'), fab_run_job: device('run'), fab_pause: device('use'),
    fab_resume: device('use'), fab_cancel: device('use'), fab_status: device('read'), list_units: device('list'),
    // messages to people and agents
    task: message, agent: message, sendmessage: message, send_message: message, say: message, post: message, inject_prompt: message,
    email_send: message, send_text: message, place_call: message, send_contact_card: message, ask_question: message,
    answer_question: message, thread_say: message, postal_send: message,
    // connections
    integration_call: connection, edge_integration_call: connection, call_app_tool: connection,
    // plumbing a person does not read as work
    toolsearch: nothing, todowrite: nothing, todoread: nothing, exitplanmode: nothing, enterplanmode: nothing, describe_tool: nothing
};

/** An editor's op tool by its parts (`threed_set_parameter`, `sch_place_symbol`, `pcb_route_nets` …): its action word. */
const OP_PREFIXES = ['threed', 'sch', 'pcb', 'draw', 'paint', 'photo', 'pdf', 'sheet', 'deck', 'page', 'doc', 'video', 'song', 'eda', 'fab'];
const OP_CREATE = new Set(['export', 'render3d', 'render', 'drawing', 'build', 'fabricate', 'create', 'new']);
const OP_READ = new Set(['list', 'describe', 'get', 'read', 'measure', 'check', 'netlist', 'status', 'bom', 'histogram', 'search', 'pages', 'compare', 'dfm', 'interference', 'drc', 'erc', 'solver', 'layout', 'scene', 'optics']);
const OP_RUN = new Set(['simulate', 'optimize', 'run', 'gate', 'slice', 'cam', 'nest', 'feeds', 'mill']);
function opTool(lower, i) {
    const parts = lower.split('_');
    if (parts.length < 2 || !OP_PREFIXES.includes(parts[0])) return null;
    const word = parts[1];
    const path = filePath(i) ?? firstString(i, ['document', 'doc', 'design']);
    if (OP_READ.has(word)) return step('read', 'read', { object: path, path });
    if (OP_RUN.has(word)) return step('command', 'run', { object: lower, path });
    if (OP_CREATE.has(word)) return step('edit', 'create', { object: firstString(i, ['out', 'to', 'output']) ?? path, path: firstString(i, ['out', 'to', 'output']) ?? path });
    return step('edit', 'edit', { object: path, path });
}

/**
 * What a tool call did (pure). `name` is the tool's machine name (`Read`, `shell`, `write_file`,
 * `mcp__<server>__<tool>`); `input` its arguments (an object, or the recorded JSON string, possibly clipped).
 * → { class, verb, object?, path?, unit?, server? } — `files` too when one call touched several files.
 * An MCP tool of another server is classed by its tool when the table knows it, and is a connection otherwise; its
 * server is named either way. An unknown tool is 'other'.
 */
export function toolClass(name, input) {
    const i = toolInput(input);
    let tool = String(name ?? '');
    let server;
    const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
    if (mcp) { server = mcp[1]; tool = mcp[2]; }
    const lower = tool.toLowerCase();
    const known = TOOLS[lower]?.(i) ?? opTool(lower, i);
    if (server && server !== OWN_SERVER) {
        // Another server's files are not this host's: the step names its object, never a path to open.
        const { path, files, ...s } = known && known.class !== 'other' ? known : step('connection', 'call', { object: tool });
        return { ...s, server: s.server ?? server };
    }
    if (known) return known;
    return step('other', 'use', { object: tool || undefined });
}

// ---- the fold ------------------------------------------------------------------------------------------------------

const baseName = p => String(p).replace(/\/+$/, '').split('/').pop();
/** The document extension of a path (`.3d.tsx`, `.md`), else its last extension, else ''. */
export function documentExt(path) {
    const name = baseName(path).toLowerCase();
    const kind = DOCUMENT_EXTENSIONS.find(e => name.endsWith(e) && name.length > e.length);
    if (kind) return kind;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot) : '';
}
const defaultIsDocument = path => DOCUMENT_EXTENSIONS.includes(documentExt(path));

const OP_RANK = { read: 0, edit: 1, create: 2 };
/** One op per path: a file made in the span reads `create`, written `edit`, else `read`. */
function mergeFile(map, path, op) {
    const had = map.get(path);
    if (!had || OP_RANK[op] > OP_RANK[had]) map.set(path, op);
}
const fileOp = verb => verb === 'create' ? 'create' : verb === 'delete' ? null : 'edit';

/** An empty streaming draft (the slot a reply will fill) has said nothing yet: it neither ends work nor shows. */
const emptyDraft = m => !!m.pending && !String(m.text ?? '').trim();
const isProse = m => !m.tool && !m.fanout && !emptyDraft(m) && (m.role === 'user' || m.role === 'agent');
const agentKey = m => m.senderAgentId ?? m.fanout?.agent ?? '';
/** The member id of a principal ref (`agent:a1@host` → `a1@host`). */
const idOfRef = ref => String(ref ?? '').replace(/^(agent|person):/, '');

/**
 * The column of a thread (pure). `messages` are the wire's ChatMessages in order; `members` the thread state's
 * members (an agent whose `execState` is not 'working' holds no running step); `isDocument(path)` says whether a
 * document app opens a file (default: the code documents of kinds and `.md`).
 *
 * Rules:
 * - Consecutive tool lines of one agent's turn are one `activity`, whatever their classes; it ends at that agent's
 *   prose, at a fan-out line it sends or that starts it, or at a person's line (unless a step still runs). Tool lines of
 *   two agents interleaved in time make two activities, each at the place of its first line.
 * - A CLI subagent's own steps (`tool.within`: its dispatcher) are activities of the subagent with `within` set: the
 *   column does not show them as lines, its fan-out row opens them; their files are the dispatcher's turn's.
 * - A step with no result is `running` only while its agent works and nothing of its turn came after it; otherwise it is
 *   `unknown` (an interrupted turn): never drawn as done.
 * - Fan-out lines from one dispatcher merge into one `fanout` until a line of someone outside it (a person, the
 *   dispatcher's own prose) or a send to a worker that already finished in it (the next round); the workers' own
 *   lines do not end it. A worker's end after its line closed is a row of that line, which then says it ended.
 * - After an agent's prose: a `files` item for the edits and creates of its span, and one `output` per document file
 *   the thread made or changed, once: at the end of the first turn that touched it; a later turn's edit is a chip.
 */
export function foldThread(messages, { members = [], isDocument = defaultIsDocument } = {}) {
    const items = [];
    const working = new Set((members ?? []).filter(m => m?.execState === 'working').map(m => idOfRef(m.principal?.id ?? m.id)));
    const knowsMembers = (members ?? []).length > 0;
    const allFiles = new Map(), connections = new Set(), machines = new Set();
    const outputs = new Map(); // path → { path, name, ext, at }
    const seenPaths = new Set();
    /** open activity per span key (agent + turn) */
    const open = new Map();
    /** per agent: the files of activities closed since its last prose → flushed after its next prose */
    const pending = new Map(); // agent key → { turn, files: Map, outputsInTurn: Set }
    const carded = new Set(); // documents that have their card: a later turn's edit of one is a chip
    let fan = null; // the open fan-out item

    const spanKey = m => `${agentKey(m)}\u0000${m.turn ?? ''}`;

    const settle = act => {
        const last = act.steps[act.steps.length - 1];
        const running = act.steps.some(s => s.running);
        act.state = running ? 'running' : act.steps.some(s => s.ok === undefined) ? 'unknown' : last?.ok === false ? 'failed' : 'ok';
        const cur = [...act.steps].reverse().find(s => s.running);
        if (cur) act.current = { class: cur.class, verb: cur.verb, ...(cur.object !== undefined ? { object: cur.object } : {}) };
        else delete act.current;
    };
    const close = (key, { stopRunning = false } = {}) => {
        const act = open.get(key);
        if (!act) return;
        if (stopRunning) for (const s of act.steps) if (s.running) { delete s.running; }
        settle(act);
        open.delete(key);
        // A subagent's files are its dispatcher's turn's: they show after its words.
        const agent = act.within ?? act.agent ?? '';
        // Chips belong to one turn: what a turn that never spoke left is shown before the next turn's.
        if (pending.has(agent) && act.turn !== undefined && pending.get(agent).turn !== undefined && pending.get(agent).turn !== act.turn) flush(agent);
        const p = pending.get(agent) ?? { turn: act.turn, files: new Map() };
        for (const f of act.files) if (f.op !== 'read') mergeFile(p.files, f.path, f.op);
        p.turn = act.turn ?? p.turn;
        pending.set(agent, p);
    };
    const closeAgent = (agent, opts) => { for (const [k, a] of [...open]) if ((a.agent ?? '') === agent) close(k, opts); };
    const flush = (agent, at) => {
        const p = pending.get(agent);
        pending.delete(agent);
        if (!p || !p.files.size) return;
        const chips = [], cards = [];
        for (const [path, op] of p.files) {
            if (isDocument(path) && !carded.has(path)) { carded.add(path); cards.push(path); } else chips.push({ path, op });
        }
        const base = items.length;
        if (chips.length) items.push({ type: 'files', id: `files:${base}`, ...(p.turn ? { turn: p.turn } : {}), files: chips });
        for (const path of cards) {
            const o = { type: 'output', id: `output:${items.length}`, path, name: baseName(path), ext: documentExt(path) };
            items.push(o);
            outputs.delete(path);
            outputs.set(path, { path, name: o.name, ext: o.ext, ...(at !== undefined ? { at } : {}) });
        }
    };

    messages = messages ?? [];
    // The call that dispatched a CLI's subagent is that subagent's fan-out line (its id is the fan-out's agent): not a
    // step too, and its prompt is the `sent` row's words when the row has none (a cloud thread's turn writes the call).
    const fanned = new Set(messages.filter(m => m?.fanout).map(m => m.fanout.agent));
    const dispatched = new Map();
    messages = messages.filter(m => {
        if (!m?.tool || typeof m.tool.id !== 'string' || !fanned.has(m.tool.id) || m.tool.within) return true;
        const prompt = toolInput(m.tool.input).prompt;
        if (typeof prompt === 'string') dispatched.set(m.tool.id, prompt);
        return false;
    });
    // A step is running only while nothing of its turn follows it; index the last line of each span to tell.
    const lastOfSpan = new Map();
    messages.forEach((m, k) => { if (m && !m.fanout && !emptyDraft(m)) lastOfSpan.set(spanKey(m), k); if (m && isProse(m) && m.role === 'agent') lastOfSpan.set(`${agentKey(m)}\u0000*prose`, k); });

    messages.forEach((m, k) => {
        if (!m) return;
        if (m.tool) {
            const key = spanKey(m);
            let act = open.get(key);
            if (!act) {
                // `within`: a CLI subagent's own steps (its dispatcher's member id): an activity of the subagent, opened
                // from its fan-out row, not a line of the column (thread-socket.js chatMessages).
                act = { type: 'activity', id: `activity:${m.id}`, ...(m.turn ? { turn: m.turn } : {}), ...(m.senderAgentId ? { agent: m.senderAgentId } : {}), ...(m.tool.within ? { within: m.tool.within } : {}), state: 'ok', counts: {}, failed: 0, connections: [], machines: [], steps: [], files: [] };
                open.set(key, act);
                items.push(act);
                const worker = fan?.agents.find(a => a.id === act.agent);
                if (worker) (worker.activities ??= []).push(act.id);
            }
            const t = m.tool;
            const c = toolClass(t.name, t.input);
            const unit = t.unit ?? c.unit;
            const agent = agentKey(m), member = t.within ?? agent;
            const laterProse = (lastOfSpan.get(`${member}\u0000*prose`) ?? -1) > k;
            const alive = !knowsMembers || working.has(idOfRef(member)) || (member === '' && working.size > 0);
            const running = t.running === true && alive && lastOfSpan.get(key) === k && !laterProse;
            const ok = t.running === true ? undefined : typeof t.ok === 'boolean' ? t.ok : undefined;
            const s = { id: m.id, class: c.class, verb: c.verb };
            for (const f of ['object', 'path', 'server', 'description', 'command']) if (c[f] !== undefined) s[f] = c[f];
            if (unit !== undefined) s.unit = unit;
            // The machine's name and the browser tab, as the tool line says them (§ tools on a unit): only beside its unit.
            if (t.unit !== undefined && typeof t.unitName === 'string' && t.unitName) s.unitName = t.unitName;
            if (t.unit !== undefined && t.tab && typeof t.tab === 'object') s.tab = t.tab;
            if (ok !== undefined) s.ok = ok;
            if (running) s.running = true;
            s.tool = { name: t.name, ...(t.input !== undefined ? { input: t.input } : {}), ...(t.output !== undefined ? { output: t.output } : {}) };
            act.steps.push(s);
            act.counts[c.class] = (act.counts[c.class] ?? 0) + 1;
            if (ok === false) act.failed++;
            if (s.server && !act.connections.includes(s.server)) act.connections.push(s.server);
            if (s.server) connections.add(s.server);
            if (unit !== undefined) { if (!act.machines.includes(unit)) act.machines.push(unit); machines.add(unit); }
            // A file counts when the call did it: a read or a write that answered ok (a cloud line's file names its file).
            const paths = c.files ?? (c.path ? [{ path: c.path, op: c.class === 'read' ? 'read' : c.class === 'edit' ? fileOp(c.verb) : null }] : []);
            if (t.fileId && t.fileName && c.class === 'edit' && !paths.length) paths.push({ path: t.fileName, op: fileOp(c.verb) });
            if (ok === true) for (const f of paths) {
                let op = f.op;
                if (!op || (c.class !== 'read' && c.class !== 'edit')) continue;
                if (op === 'create' && seenPaths.has(f.path)) op = 'edit';
                seenPaths.add(f.path);
                const had = act.files.find(x => x.path === f.path);
                if (!had) act.files.push({ path: f.path, op });
                else if (OP_RANK[op] > OP_RANK[had.op]) had.op = op;
                mergeFile(allFiles, f.path, op);
            }
            settle(act);
            return;
        }
        if (m.fanout) {
            const f = m.fanout;
            const dispatcher = m.senderAgentId ?? '';
            closeAgent(dispatcher, { stopRunning: false });
            closeAgent(f.agent);
            // A worker's end after the fan-out line closed (the dispatcher spoke, a person wrote) ends it on that line:
            // a second line would leave the first saying it is working.
            if ((f.kind === 'finished' || f.kind === 'failed') && !fan?.agents.some(a => a.id === f.agent)) {
                const earlier = items.findLast(it => it.type === 'fanout' && it.agents.some(a => a.id === f.agent && a.state === 'working'));
                if (earlier) {
                    earlier.rows.push({ kind: f.kind, agent: f.agent, ...(f.agentName ? { agentName: f.agentName } : {}), ...(f.text !== undefined ? { text: f.text } : {}), messageId: m.id });
                    earlier.agents.find(a => a.id === f.agent).state = f.kind === 'finished' ? 'done' : 'failed';
                    return;
                }
            }
            // Sending again to a worker that finished in this fan-out is the next round: a line of its own.
            const again = fan?.agents.find(a => a.id === f.agent && a.state !== 'working');
            if (again && (f.kind === 'sent' || f.kind === 'started')) fan = null;
            if (!fan) {
                fan = { type: 'fanout', id: `fanout:${m.id}`, ...(dispatcher ? { by: dispatcher } : {}), agents: [], rows: [] };
                items.push(fan);
            }
            const text = f.text ?? (f.kind === 'sent' ? dispatched.get(f.agent) : undefined);
            fan.rows.push({ kind: f.kind, agent: f.agent, ...(f.agentName ? { agentName: f.agentName } : {}), ...(text !== undefined ? { text } : {}), messageId: m.id });
            let a = fan.agents.find(x => x.id === f.agent);
            if (!a) { a = { id: f.agent, ...(f.agentName ? { name: f.agentName } : { name: idOfRef(f.agent).split('@')[0] }), state: 'working' }; fan.agents.push(a); }
            if (f.agentName) a.name = f.agentName;
            a.state = f.kind === 'finished' ? 'done' : f.kind === 'failed' ? 'failed' : 'working';
            return;
        }
        if (isProse(m)) {
            const agent = agentKey(m);
            if (fan && !(m.role === 'agent' && fan.agents.some(a => a.id === agent))) fan = null;
            if (m.role === 'user') {
                for (const [key, act] of [...open]) if (!act.steps.some(s => s.running)) close(key);
                items.push({ type: 'message', id: m.id, message: m });
                return;
            }
            closeAgent(agent);
            items.push({ type: 'message', id: m.id, message: m });
            if (!m.pending) flush(agent, m.at);
            return;
        }
        items.push({ type: 'message', id: m.id, message: m });
    });
    // What is left open at the end: still running, or a turn that never spoke (interrupted, or prose yet to come).
    for (const [key, act] of [...open]) {
        const running = act.steps.some(s => s.running);
        close(key);
        if (!running) flush(act.within ?? act.agent ?? '');
    }
    for (const agent of [...pending.keys()]) {
        const stillRunning = items.some(it => it.type === 'activity' && (it.agent ?? '') === agent && it.state === 'running');
        if (!stillRunning) flush(agent);
    }

    return {
        items,
        outputs: [...outputs.values()].reverse(),
        files: [...allFiles].map(([path, op]) => ({ path, op })),
        connections: [...connections],
        machines: [...machines]
    };
}
