/**
 * A tool call an agent made, in the words a person uses: a pill with a short phrase and a few chips of its parameters
 * ("move gripper" · "gripper 30°"), never the programmer name the model calls (`mcp__commandagi__send_command`). One
 * table holds every known tool: this host's MCP tools (packages/runtime/local-host/mcp.mjs) and the agent CLIs' own
 * (Claude Code's Bash, Read …; Codex's shell, read …). An unknown tool reads as its name split into words.
 */
import { h } from './dom.js';
import { l10n } from './i18n.js';

const base = p => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
const words = (s, n = 4) => { const w = String(s ?? '').trim().split(/\s+/).filter(Boolean); return w.slice(0, n).join(' ') + (w.length > n ? ' …' : ''); };
const deg = v => typeof v === 'number' ? `${Math.round(Math.abs(v) <= 2 * Math.PI ? v * 180 / Math.PI : v)}°` : String(v);
const short = (v, n = 32) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const unitOf = i => i?.unit ? String(i.unit).split('#').pop() : null;
const lines = s => String(s ?? '').split('\n').filter(l => l.trim() && !/^\s*;/.test(l)).length;

/** A command record of send_command as words: a goal names its joints, a G-code line is itself, a verb is its verb. */
function command(i) {
    const r = i?.record ?? {};
    const angles = r.angles ?? r.targets ?? r.joints;
    if (angles && typeof angles === 'object') {
        const names = Object.keys(angles);
        return { phrase: l10n('workbench.ui.tool-move-joints', 'Move {joints}', { joints: names.slice(0, 2).join(', ') + (names.length > 2 ? ' …' : '') }), chips: names.slice(0, 3).map(n => `${n.replace(/_/g, ' ')} ${deg(angles[n])}`) };
    }
    if (r.line)
        return { phrase: l10n('workbench.ui.tool-send-line', 'Send a line'), chips: [short(r.line)] };
    if (r.verb)
        return { phrase: l10n('workbench.ui.tool-send-verb', 'Send {verb}', { verb: String(r.verb).replace(/_/g, ' ') }), chips: [] };
    return { phrase: l10n('workbench.ui.tool-send-command', 'Send a command'), chips: [] };
}

/** name → input → { phrase, chips }. A row per tool a person sees an agent use. */
const TOOLS = {
    send_command: command,
    read_channel: i => ({ phrase: l10n('workbench.ui.tool-read-channel', 'Read the channel'), chips: i?.after != null ? [l10n('workbench.ui.tool-after', 'After #{seq}', { seq: i.after })] : [] }),
    open_channel: i => ({ phrase: l10n('workbench.ui.tool-connect', 'Connect {channel}', { channel: i?.channel ?? l10n('workbench.ui.tool-a-channel', 'a channel') }), chips: [unitOf(i)].filter(Boolean) }),
    close_channel: () => ({ phrase: l10n('workbench.ui.tool-disconnect', 'Disconnect'), chips: [] }),
    close_run: () => ({ phrase: l10n('workbench.ui.tool-close-run', 'Close the run'), chips: [] }),
    run_program: i => {
        const p = i?.program ?? i?.gcode ?? i?.text ?? i?.lines;
        const all = Array.isArray(p) ? p.map(String) : String(p ?? '').split('\n');
        const moves = all.filter(l => /^\s*G0?[0-3](?!\d)/i.test(l)).length, n = moves || lines(all.join('\n'));
        return { phrase: l10n('workbench.ui.tool-run-program', 'Run program'), chips: [i?.name, n ? (moves ? l10n('workbench.ui.tool-moves', '{count} moves', { count: n }) : l10n('workbench.ui.tool-lines', '{count} lines', { count: n })) : null].filter(Boolean) };
    },
    run_steps: i => ({ phrase: l10n('workbench.ui.tool-run-steps', 'Run {count} steps across units', { count: Array.isArray(i?.steps) ? i.steps.length : 0 }), chips: [...new Set((Array.isArray(i?.steps) ? i.steps : []).map(s => s?.record?.verb ?? (s?.program !== undefined ? 'G-code' : null)).filter(Boolean))].slice(0, 3) }),
    arm: i => ({ phrase: l10n('workbench.ui.tool-arm', 'Arm'), chips: [unitOf(i)].filter(Boolean) }),
    stop: () => ({ phrase: l10n('workbench.ui.stop', 'Stop'), chips: [] }),
    stop_unit: i => ({ phrase: l10n('workbench.ui.tool-stop-unit', 'Stop the unit'), chips: [unitOf(i)].filter(Boolean) }),
    unit_zeros: () => ({ phrase: l10n('workbench.ui.tool-zeros', 'Check the zeros'), chips: [] }),
    request_frame: () => ({ phrase: l10n('workbench.ui.tool-frame', 'Take a frame'), chips: [] }),
    get_device: i => ({ phrase: l10n('workbench.ui.tool-get-device', 'Look up the device'), chips: [unitOf(i) ?? i?.device].filter(Boolean) }),
    list_devices: () => ({ phrase: l10n('workbench.ui.tool-list-devices', 'List the devices'), chips: [] }),
    list_units: () => ({ phrase: l10n('workbench.ui.tool-list-units', 'List the units'), chips: [] }),
    get_world: i => ({ phrase: l10n('workbench.ui.tool-get-world', 'Read the world'), chips: [base(i?.world)].filter(Boolean) }),
    fly_to: () => ({ phrase: l10n('workbench.ui.tool-fly-to', 'Fly the camera'), chips: [] }),
    ride: i => ({ phrase: l10n('workbench.ui.tool-ride', 'Ride with the camera'), chips: [i?.target].filter(Boolean) }),
    show_world: () => ({ phrase: l10n('workbench.ui.tool-show-world', 'Show the world'), chips: [] }),
    list_worlds: () => ({ phrase: l10n('workbench.ui.tool-list-worlds', 'List the worlds'), chips: [] }),
    save_world: i => ({ phrase: l10n('workbench.ui.tool-save-world', 'Save the world'), chips: [base(i?.world ?? i?.path)].filter(Boolean) }),
    list_grants: () => ({ phrase: l10n('workbench.ui.tool-list-grants', 'Read the grants'), chips: [] }),
    grant: () => ({ phrase: l10n('workbench.ui.tool-grant', 'Ask for a grant'), chips: [] }),
    plan_pick_place: () => ({ phrase: l10n('workbench.ui.tool-plan-pick', 'Plan a pick and place'), chips: [] }),
    follow_start: () => ({ phrase: l10n('workbench.ui.tool-follow-start', 'Start following'), chips: [] }),
    follow_stop: () => ({ phrase: l10n('workbench.ui.tool-follow-stop', 'Stop following'), chips: [] }),
    sim_trials: () => ({ phrase: l10n('workbench.ui.tool-sim-trials', 'Run simulated trials'), chips: [] }),
    read_file: i => ({ phrase: l10n('workbench.ui.tool-read-file', 'Read file'), chips: [base(i?.path ?? i?.file)].filter(Boolean) }),
    write_file: i => ({ phrase: l10n('workbench.ui.tool-write-file', 'Write file'), chips: [base(i?.path ?? i?.file)].filter(Boolean) }),
    open_file: i => ({ phrase: l10n('workbench.ui.tool-open-file', 'Open file'), chips: [base(i?.path ?? i?.file)].filter(Boolean) }),
    thread_say: () => ({ phrase: l10n('workbench.ui.tool-say', 'Post in the thread'), chips: [] }),
    thread_read: () => ({ phrase: l10n('workbench.ui.tool-thread-read', 'Read the thread'), chips: [] }),
    ask_question: i => ({ phrase: l10n('workbench.ui.tool-ask', 'Ask a question'), chips: [i?.question ? words(i.question, 5) : null].filter(Boolean) }),
    search_tools: i => ({ phrase: l10n('workbench.ui.tool-search-tools', 'Look for a tool'), chips: [i?.query].filter(Boolean) }),
    describe_tool: i => ({ phrase: l10n('workbench.ui.tool-describe-tool', 'Read a tool\'s use'), chips: [i?.name ? toolPhrase(i.name) : null].filter(Boolean) }),
    systems_check: () => ({ phrase: l10n('workbench.ui.tool-systems-check', 'Check the systems'), chips: [] }),
    // The agent CLIs' own tools (Claude Code; Codex and Cursor name theirs in lower case).
    Bash: i => ({ phrase: l10n('workbench.ui.tool-shell', 'Shell'), chips: [i?.command ? words(i.command) : null].filter(Boolean) }),
    shell: i => ({ phrase: l10n('workbench.ui.tool-shell', 'Shell'), chips: [i?.command ? words(Array.isArray(i.command) ? i.command.join(' ') : i.command) : null].filter(Boolean) }),
    Read: i => ({ phrase: l10n('workbench.ui.tool-read-file', 'Read file'), chips: [base(i?.file_path ?? i?.path)].filter(Boolean) }),
    read: i => ({ phrase: l10n('workbench.ui.tool-read-file', 'Read file'), chips: [base(i?.file_path ?? i?.path)].filter(Boolean) }),
    Write: i => ({ phrase: l10n('workbench.ui.tool-write-file', 'Write file'), chips: [base(i?.file_path ?? i?.path)].filter(Boolean) }),
    Edit: i => ({ phrase: l10n('workbench.ui.tool-edit-file', 'Edit file'), chips: [base(i?.file_path ?? i?.path)].filter(Boolean) }),
    MultiEdit: i => ({ phrase: l10n('workbench.ui.tool-edit-file', 'Edit file'), chips: [base(i?.file_path ?? i?.path)].filter(Boolean) }),
    edit: i => ({ phrase: l10n('workbench.ui.tool-edit-file', 'Edit file'), chips: [base(i?.file_path ?? i?.path)].filter(Boolean) }),
    file_change: () => ({ phrase: l10n('workbench.ui.tool-edit-files', 'Change files'), chips: [] }),
    delete: i => ({ phrase: l10n('workbench.ui.tool-delete-file', 'Delete file'), chips: [base(i?.path)].filter(Boolean) }),
    Grep: i => ({ phrase: l10n('workbench.ui.tool-search-files', 'Search files'), chips: [i?.pattern ? short(i.pattern, 24) : null].filter(Boolean) }),
    grep: i => ({ phrase: l10n('workbench.ui.tool-search-files', 'Search files'), chips: [i?.pattern ? short(i.pattern, 24) : null].filter(Boolean) }),
    Glob: i => ({ phrase: l10n('workbench.ui.tool-find-files', 'Find files'), chips: [i?.pattern].filter(Boolean) }),
    glob: i => ({ phrase: l10n('workbench.ui.tool-find-files', 'Find files'), chips: [i?.pattern].filter(Boolean) }),
    LS: i => ({ phrase: l10n('workbench.ui.tool-list-folder', 'List a folder'), chips: [base(i?.path)].filter(Boolean) }),
    list: i => ({ phrase: l10n('workbench.ui.tool-list-folder', 'List a folder'), chips: [base(i?.path)].filter(Boolean) }),
    WebFetch: i => ({ phrase: l10n('workbench.ui.tool-fetch-page', 'Fetch a page'), chips: [i?.url ? short(String(i.url).replace(/^https?:\/\//, ''), 28) : null].filter(Boolean) }),
    WebSearch: i => ({ phrase: l10n('workbench.ui.tool-search-web', 'Search the web'), chips: [i?.query ? words(i.query, 5) : null].filter(Boolean) }),
    web_search: i => ({ phrase: l10n('workbench.ui.tool-search-web', 'Search the web'), chips: [i?.query ? words(i.query, 5) : null].filter(Boolean) }),
    Task: i => ({ phrase: l10n('workbench.ui.tool-start-agent', 'Start an agent'), chips: [i?.description ? words(i.description, 5) : null].filter(Boolean) }),
    Agent: i => ({ phrase: l10n('workbench.ui.tool-start-agent', 'Start an agent'), chips: [i?.description ? words(i.description, 5) : null].filter(Boolean) }),
    TodoWrite: () => ({ phrase: l10n('workbench.ui.tool-todo', 'Update the to-do list'), chips: [] }),
    ToolSearch: i => ({ phrase: l10n('workbench.ui.tool-search-tools', 'Look for a tool'), chips: [i?.query ? short(i.query, 24) : null].filter(Boolean) }),
};

/** The tool's own name: `mcp__<server>__<tool>` is `<tool>`. */
const nameOf = id => String(id ?? '').split('__').pop();

/** A tool's phrase alone ("look up the device"); an unknown tool is its name in words ("plan route"). */
export function toolPhrase(id) {
    return toolPill(id).phrase;
}

/** { phrase, chips } for one call: from the table, else the name split into words with no chips. */
export function toolPill(id, input = null) {
    const name = nameOf(id), row = TOOLS[name];
    if (row) {
        try {
            const p = row(input ?? {});
            return { phrase: p.phrase, chips: (p.chips ?? []).filter(c => c != null && c !== '').map(String).slice(0, 3) };
        }
        catch { /* an input of an unexpected shape: the phrase without chips */ }
        return { phrase: row({}).phrase, chips: [] };
    }
    return { phrase: name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase(), chips: [] };
}

/** The pill: rounded, its phrase, then its chips; the tool's real name on hover, for whoever needs it. */
export function toolPillEl(id, input = null) {
    const p = toolPill(id, input);
    return h('span', { class: 'tool-pill', title: nameOf(id), 'data-tool': nameOf(id) },
        h('span', { class: 'tool-pill-words' }, p.phrase),
        ...p.chips.map(c => h('span', { class: 'tool-chip' }, c)));
}
