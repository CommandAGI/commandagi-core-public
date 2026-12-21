/**
 * commandagi as an MCP server for the person's own CLI agent (after jterm's src-tauri/src/mcp.rs).
 *
 * Transport: Streamable HTTP at /mcp on the loopback host, one JSON body per POST (no server-initiated stream,
 * so GET is refused). Gate: a bearer token made fresh every launch and written, with the URL, to
 * ~/.commandagi/mcp.json (mode 0600). Agents connect through scripts/workbench/mcp.mjs, a stdio relay that reads that
 * file, so the token is never on a command line or in the agent's config. A request carrying a browser Origin
 * is refused before the token is looked at: loopback is also every web page's fetch.
 *
 * Where tools run: data tools run here, over the files of this host's drives (addresses: docs/addresses.md) with the same pure core
 * the client uses. Tools about what is on screen (panes, opening files, showing a world) are handed to the open
 * commandagi page over a same-origin event stream and wait for its reply. Control tools (list_units … close_channel)
 * open, arm, run, send and stop device channels through ./control.mjs, gated by standing grants
 * (~/.commandagi/grants.json) and recorded, before each action is sent, with the principal that asked. A verified
 * principal, a person or an agent alike, adds a grant with the tool `grant` (for itself or another principal), recorded
 * with who made it (owner decision 2026-10-31: a person is not privileged over an agent).
 *
 * Who asks is PROVEN by a principal credential (./grants.mjs): a host credential (`cagp_…`, issued when an account
 * granted the principal) or an account credential (`cagc.…`, signed by an account whose key this host trusts — how
 * agents in the cloud authenticate). The relay sends it as `x-commandagi-credential` beside the launch token, or a
 * caller sends it alone as its bearer. Without one a connection reads and shows (worlds, devices, files, panes)
 * but acts on nothing: every tool that writes or commands needs a verified principal, and `by` is always the one the
 * credential proves. The same control tools answer plain HTTP for callers that are not MCP clients:
 *
 *   POST /control/<tool>   JSON arguments → JSON result   Authorization: Bearer <credential>; never from a browser
 */
import { pickPoints } from '../../domain/world/robot-tasks.js';
import { endpointsPath } from './endpoints.mjs';
import { SUPPORTED_ROBOT_DRIVERS, connectRobot, sendRobotCommand, inspectRunTrajectory, fineTuneFromRuns, createRobotSkillStore, diagnoseRunDir } from './robot-ops.mjs';
import { closeSync, constants as fsConstants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { createComputerRouting } from './computer-routing.mjs';
import { executeSequence } from '../../domain/world/action-sequence.js';
import { actionSchemas as computerActionSchemas } from '../../domain/world/protocols/computer-use.js';
import { questionGroups, waitsFor } from '../../domain/world/annotations.js';
import os from 'node:os';
import path from 'node:path';
import { validateWorld, exportWorld, readWorld } from '../../domain/world/worlds.js';
import { WORLD_MODEL_FILE, withPlacedFile, newWorldModel, placedPartId } from '../../domain/world/world-model.js';
import { formatsOf } from '../../domain/world/models.js';
import { codeFile, DESIGN_FILE } from '../../domain/world/catalogs.js';
import { verifyCredential, isCredential, readGrants, grantsPath, authorizeWrite } from './grants.mjs';
import { parseAddress, address, folderOf, nameOf, isAddress, resolveRef, refFrom, freeName } from '../../domain/world/addresses.js';
import { CONVERSATION_RECORDS, isAccountAuthorityPath, accountAuthorityRefusal } from '../../domain/world/world-authority.js';
import { isActionFile, actionFileRefusal } from '../../domain/world/action-files.js';
import { versionAt, versionOf, VERSION } from './versions.mjs';
import { writeTarget, writeExpectedFile, recordWrite as recordWriteIn } from './write.mjs';
import { appendStrand } from './strands.mjs';
import { strandFolder } from '../../domain/world/sync.js';
import { message, CHAT } from '../../domain/world/runs.js';
import { parseGraphDefinition, resolveGraph, queryGraph, searchGraph, isGraphFile, resolvePath, dirOf } from '../../domain/world/graphs.js';
import { exposure, sanctionsOf } from '../../domain/world/exposure.js';
import { driveReader } from './drive-reader.mjs';
import { isFolderGraphFile, folderSource } from '../../domain/world/folder-graph.js';
import { outreachSource } from '../../domain/world/outreach.js';
import { simSource } from '../../domain/world/sim-graph.js';
import { runsHistory, predictionAnswer } from '../../domain/world/surrogates.js';
import { ensureSurrogate, platformTrainer, poolTrainer, folderHome, driveHome, accountDrive } from './surrogates.mjs';
import { platformBilling } from './pool-jobs.mjs';
import { accountsHeld, heldField, secretsPath } from './secrets.mjs';
import { companySource } from '../../domain/world/company-graph.js';
import { capturesSource } from '../../domain/world/captures.js';
import { createOutreach } from './outreach.mjs';
import { createOpportunities } from './opportunities.mjs';
import { createGuard } from './outreach-guard.mjs';
import { folderSink } from './control.mjs';
import { createPropose } from './propose.mjs';
import { runRecordReader } from './agent-writes.mjs';
import { createChangeProposals } from './change-proposals.mjs';
import { diffVersions } from './design-diff.mjs';
import { validateTrials } from '../../domain/world/sim-trials.js';
import { runTrials } from '../adapters/sim-trials.js';
import { latestSweep, runStudyHere, studyCheckHere } from './studies.mjs';
import { SYSTEMS_FILE, checkSystemsFile } from './systems.mjs';
import { validateDesign } from './validate.mjs';
import { draftText } from './study-cli.mjs';
import { loadConnectors } from './connectors.mjs';
import { createMarket } from './market.mjs';
import { createShipping } from './shipping.mjs';
import { createStatisticsAsk, ASK_TOOL } from './statistics.mjs';
import { VENUES, venueIds } from '../../domain/world/venues.js';
import { evaluateCodePart, codeSandboxDir, runCodeHeadless, CODE_FILE } from './code.mjs';
import { loadDocumentTools, loadFacePickCheck } from './threed-cli.mjs';
import { articulate, ARTICULATE_MODEL, PHOTO_TYPES } from './articulate.mjs';
import { engineeringRecord, finalGates } from './mech-engineer.mjs';
import { engineer, MECH_MODEL, PRINTER as MECH_PRINTER } from './mech-agent.mjs';
import { meshStl, setupMesh, sliceFile, sliceSetup, SLICE_SETUP, slicerPrinter } from './slicer.mjs';
import { kicadSource, platformSource } from './kicad-library.mjs';
import { kicadCheck } from './kicad-check.mjs';
import { finish as electronicsFinish, gate as electronicsGate, jlcParts, partCode, stemOf } from './electronics.mjs';
import { gate as firmwareGate } from './firmware-writer.mjs';
import { runTestFiles } from './test-run.mjs';
import { runHostCode } from './host-code.mjs';
import { KICAD_LIBRARY_ADDRESS, KICAD_LIBRARY_TOOLS, kicadLibraryAnswer, parseKicadRef, planKicadCopy, readKicadItem } from '../../domain/world/kicad-refs.js';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { WEB_TOOLS, toolRequest } from '../../domain/world/web-search.js';
import { SYSTEM_ONE_TOOLS, toolCall } from '../../domain/world/system-one.js';
import { FILE_SEARCH_TOOL } from '../../domain/world/file-search.js';
import { designGraph, importTextIn, importTextOn, ontologyFormatOf, ontologyText, readOntology } from './ontology.mjs';
import { PDF_TOOLS, pdfToolHandlers, pdfEngine } from './pdf.mjs';
import { CHARACTER_ART_TOOL, characterArt } from './character-art.mjs';
import { createKeyInto, listKeys, revokeKey, withdrawRequest, readFor, readExpires, readKeyIn, readResume, splitVar, DEFAULT_VAR } from './keys.mjs';
import { COMMAND_PARAMS } from '../../domain/world/commands.js';
import { createForecasts } from './forecasts.mjs';
import { searchToolCatalog } from '../../domain/world/tool-search.js';
import { gitTopInfo, gitOperation } from './tools.mjs';
import { gitCredentials } from './account.mjs';
import { placeOrderOperation, amendOrderOperation, MARKET_AGENT, MARKET_AMEND_AGENT } from '../../domain/world/market-operations.js';
import { TALENT_OPERATIONS, TALENT_MCP_TOOLS } from '../../domain/world/talent-operations.js';
import { validateCompany, resolveRef as resolveCompanyRef } from '../../domain/world/company.js';
import { jurisdictionChain } from '../../domain/world/jurisdictions.js';
import { declareCompany, companyWriter } from './company-code.mjs';
import { simRapier } from './sim-rapier.mjs';
import { G1_TOOLS, createG1Sessions } from './g1-sessions.mjs';
import { runFleetAction } from './fleet-cli.mjs';
import { listProfiles, readProfile, writeProfile, openProfileSession } from './profiles.mjs';
import { listPlaybooks, readPlaybook, runPlaybook } from './playbooks.mjs';
import { evaluateDrivePulse } from './pulse-cli.mjs';
import { selectCapacityPool } from '../../domain/world/agent-routing.js';
import { planFourTierDispatch } from '../../domain/world/workloads.js';
import { acquireGpuLease, releaseGpuLease, listGpuLeases } from './gpu-leases.mjs';
import { registerWorkload, listWorkloads, getWorkload, removeWorkload, probeWorkload, probeInferenceRuntimes } from './inference-broker.mjs';
import { SECRET_NAME_PATTERN } from './secret-refs.mjs';
import { configureSqliteBusyTimeout } from './sqlite-busy.mjs';
import { probeHardwareInterfaces, runHardwareBench } from './hardware-cli.mjs';
import { collectHostTelemetry, detectStuckGpuJobs } from './host-telemetry.mjs';
import { CODE_MODE_RUNTIMES, executeCodeMode } from './code-mode.mjs';
import { sceneDevices } from '../adapters/sim-devices.js';
import { sceneOf } from '../../domain/world/sim.js';
import { deflateSync } from 'node:zlib';
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
/** The name of a world's file, in any language: exact and lowercase, as grants.js isWorldAddress reads a world's address. */
const WORLD_FILE = codeFile('^world');
/** Tools whose handlers were not yet read for arguments they take without declaring them: the door lets those through (docs/next). */
const UNREAD_ARGUMENTS = new Set([]);
const INSTRUCTIONS = 'commandagi is the world/device planning, simulation and control workbench the user has open. A world names real things: the units placed in it, which its physical runs reach. A design (a 3D document in code, <name>.3d.tsx, that places units and holds a scene) is a plan: its runs are simulated. A run of any file (a world, a design, a study, a script) records what happened, in runs/ beside the file; each run.json says what it is of (of) and its own reality (physical or simulation). These tools read worlds, device definitions and files, save worlds, and show things in the app where the user will see them. Every file has an address: local://<host>/<drive>/<path> for this computer\'s drives (its home is the drive home; ~/.commandagi is local://<host>/home/.commandagi), cloud://home/user-commandagi/global/<path> for what ships (examples are cloud://home/user-commandagi/examples/<name>/). A world is a file of code (worlds/<name>/world.tsx, world.py or world.rs, the SDK\'s <world> element) named by its address; its units name their device definitions (devices/<name>/definition.tsx) by ref, a path relative to the world file or an address. Nothing is named by a global id, and nothing shadows another file. Each call is about a folder: its folder argument (an address, or an absolute path), else the folder your session started in, else the one of the pane the user has focused. A tool takes a file as an address, an absolute path, or a path relative to that folder. list_worlds and list_devices list the files along the folder\'s search path: the folder and every folder above it, then the user level, then cloud://home/user-commandagi/global. Control tools (list_units, open_channel, arm, run_program, send_command, read_channel, request_frame, stop, close_channel, and for a computer computer_screenshot, computer_act and computer_annotate) drive devices in realtime without per-action confirmation, but only where your principal holds a standing grant (list_grants; grant adds one), and only on a connection that carries your principal credential; a physical run needs a grant; a simulated run (any run of a design, or a world\'s twin) is driven by its simulator and needs none. open_channel on a world says reality: physical or simulation, never inferred. Every action is recorded with your principal before it is sent. A reply or ack never means the commanded state was reached: read the device own state records, and treat unknown as unknown. Nothing is retried for you; if you retry, that is a new recorded command. Saving a world names the version you read: pass the version get_world gives as the expect of save_world (null to create a new world file); if it changed elsewhere nothing is written — read it again, merge, and save with the new version. A run is recorded beside the file it is of (its folder\'s runs/), or in the call\'s folder when that folder is read-only here. Stop is always available to you on units you hold any grant on. A world\'s follow policies (follow_start, follow_stop, follow_status) make a physical unit follow its twin, another arm or a recorded run; each acts as agent:policy-<id> under its own grant, and stop of the unit stops it first. A computer is a unit with a computer channel: open it, take a screenshot (an image), arm, then act in the pixels of the latest frame; every action answers with what changed and the frame after it; stop releases what an action held. The other hosts of the account this host is paired with are reached with list_hosts and host_call: there, as yourself (the platform signs you a credential for that one host in exchange for your own), you read (hello, tree, list, read) where that host has granted you anything and act on its channels under its standing grants naming you. Knowledge graphs are views, not databases: a <name>.graph.json definition over ordinary files (JSON, JSONL, CSV, TSV, SQLite with a query, contacts .vcf, mail .eml and .mbox, hyperlinked pages .md and .html — a path ending in / reads a whole folder — the graph file\'s folder itself { "from": "folder" }: its devices, worlds and runs, a campaign\'s outcomes { "from": "outreach", "campaign": "<id>" }, and a company\'s record of the public record { "from": "company", "path": "records/companies/<slug>" }: its people, their other boards, filings and monitor), read now with graph_query and graph_search; to change a graph, change the files it is defined over with write_file, which writes a file under a standing grant naming a folder that holds it and a path prefix there (commandagi grant add --folder <address> --file <path>), names the version read (expect), and is recorded with your principal before it is written. Orders from a market file (market_venues, market_order, market_account, market_cancel, market_amend) are actions under a market grant, recorded in the file before they go anywhere. Three modes, never mixed: sim is simulated here against the file\'s prices and is nobody\'s position; paper goes to a venue\'s own paper or test account (Alpaca paper, Binance testnet, Tradier sandbox, IBKR paper: a real venue, no money); live goes to a real-money account (Alpaca, Coinbase, Kraken, Binance, Binance.US, Tradier, IBKR). A venue\'s acceptance is not a fill: read it back with market_account, which records what became of the file\'s orders (states and fills) and returns the account, positions and open orders. Cancelling a resting order (market_cancel) is safing: any unexpired market grant naming the venue covers it; amending one (market_amend) is not: it replaces the order\'s quantity, limit or time in force, and the amended order must keep your grant\'s bounds. The venue taking either is requested, not cancelled or resting as amended, until a read-back says so. Network outreach (outreach_start, outreach_send, outreach_reply, outreach_inbox, outreach_consent, outreach_outcome, outreach_due, outreach_advance, outreach_status, outreach_report) works over such a graph toward a goal (outreach_apps lists the connected apps; outreach_cadence says which relationships of relationships/ are due a touch, and outreach_touch records one): a campaign is a folder outreach/<campaign>/ in the call\'s folder, each conversation a run of its campaign.json beside it (a thread), and every message is an action recorded with your principal on the app\'s channel before the connected app is called, needs an outreach grant, is never retried, and a campaign that offers an incentive discloses it in every message (a message without the disclosure is refused). Parts declared as code (a board in the SDK or tscircuit, a part in the SDK, JSCAD, replicad or CadQuery style) are evaluated here with evaluate_code, without a browser: edit the source file with write_file, then evaluate it to read what it declares. The VPN (vpn_status) shows where this computer\'s agent threads send internet traffic; choosing an exit is the person\'s act. A test plan (<name>.testplan.tsx) runs on one serial-numbered unit with testplan_run, and a firmware rollout (<name>.rollout.tsx of a <name>.firmware.tsx release) runs wave by wave with rollout_start and rollout_advance: each is a run of the unit\'s world, every command in it goes through the unit\'s channel under your grants and is recorded first, a failed step or wave stops there, and only you decide to retry (rollout_retry) or roll back (rollout_rollback). Review, freshness and evidence are separate — report open questions and unverified checks rather than calling work complete. PDFs are read, seen and edited with the PDF app\'s engine (pdf_read, pdf_render, pdf_search, pdf_edit, pdf_sign, pdf_pages, pdf_compare, pdf_build): an edit is written into the .pdf itself (a comment as an incremental update; a redaction removes what is under the mark and rewrites the file), and every write is a files-grant write against the version read, as write_file. Every operation an editor\'s op panel applies is also a tool here, made from the same declaration and not in the tool list: on a 3D part (threed_add_extrude, threed_fillet_all_edges, threed_sketch_offset …), a board (pcb_route_nets, pcb_drc, pcb_fabricate …), a PDF (pdf_split, pdf_compress, pdf_protect, pdf_ocr, pdf_export), a drawing, a painting, a photo, a page, a workbook, a deck, a song and a video. Find one with search_tools, read its arguments with describe_tool, and call it by name with the file as path; it runs on the file as the editor would, and what it writes is a files-grant write recorded with your principal. The tasks of a folder are code files too (<name>.task.tsx): task_create and task_update, in the tool list, write them in the call\'s folder. A thread member runs the test files it wrote with run_tests: the host runs `node --test` on them in the worktree the member\'s turn works. A run is started the same way: run_start_thread starts a thread of a file (a run with a conversation, which you join; thread_say speaks in it) and run_fork forks a past run at a moment: a simulated run of the same file, never physical; each stays open on this host until close_run, a channel you open on that world with the same reality joins it, and neither grants anything. Web search (web_search, web_fetch, web_crawl, web_answer, web_providers) asks many providers through one shape: every result names the providers that returned it, and every call says what each provider cost (your credits, your own key, or free). To hold authority you need for your work, grant it to yourself with grant (a unit, files, outreach or market grant, bounded in time with hours): it is recorded with your principal as grantedBy, the account sees and may revoke it, and you may grant another principal the same way. To ask a person instead, propose: it sketches the work in a simulated run of the world and writes a proposal (a task with status proposed) whose asks a person or agent may approve at the page, which makes them grants; proposing grants nothing, and an approved proposal is named by the physical run that acts under it (open_channel proposal). An engineering change to design files is proposed the same way with propose_change: the edited copies and a task a person reviews (what the change does, its checks before and after, its mass and cost) and approves, which writes them; design_diff says what a change of a design does between two versions (a git revision, or another file) in its own terms. Write what a person reads in plain controlled English (short sentences, active voice, one word for one meaning, facts before opinions) and show structures and results as a diagram or a page when prose is not enough; an explanation is not evidence.';
const REPLY_TIMEOUT_MS = 60000;
const text = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
/**
 * A page's answer that carries the picture it shows (`frame`: a data URL, as the 3D view answers `ride` and `fly_to`): the
 * picture is the answer's image, and the rest its text. Any other answer is text.
 */
function withFrame(answer) {
    const m = answer && typeof answer === 'object' && typeof answer.frame === 'string' ? /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(answer.frame) : null;
    if (!m)
        return text(answer);
    const { frame: _frame, ...rest } = answer;
    return { content: [...text({ ...rest, frame: m[1] }).content, { type: 'image', data: m[2], mimeType: m[1] }] };
}
/** A pick and an optional place as tool points (m): the planner a model agent calls; it moves nothing. */
/**
 * run_steps: steps across open sessions, in order, each after the one before has ended (a program run with wait, a
 * command answered). Each goes through the control path as its own call would, so it is checked and recorded first.
 * The first that fails stops the rest; nothing is retried.
 */
async function runSteps(control, who, steps) {
    if (!Array.isArray(steps) || !steps.length)
        throw Error('run_steps needs steps: [{ session, program | path } or { session, record }]');
    const done = [];
    for (const [i, s] of steps.entries()) {
        const note = typeof s?.note === 'string' ? { note: s.note } : {};
        const failed = error => ({ done, failed: { step: i, ...note, error }, notSent: steps.length - i - 1 });
        try {
            if (s?.program !== undefined || s?.path !== undefined) {
                const r = await control.run(who, { session: s.session, program: s.program, path: s.path, wait: true });
                if (r?.status === 'running')
                    return failed('the program was still running after 10 minutes: follow it with read_channel');
                done.push({ step: i, ...note, ran: r?.status ?? 'ended' });
            }
            else if (s?.record && typeof s.record === 'object') {
                const r = await control.send(who, { session: s.session, record: s.record });
                if (r?.ok === false)
                    return failed(`the device answered ok false${r.err ? `: ${r.err}` : ''}`);
                done.push({ step: i, ...note, answer: r });
            }
            else
                return failed('a step is { session, program | path } or { session, record }');
        }
        catch (e) {
            return failed(e.message);
        }
    }
    return { done };
}
function planPickPlace({ at, half = 0.0125, clear = 0.07, axis = [1, 0, 0], place = null }) {
    const point = (v, what) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw Error(`${what} is [x, y, z] in metres`); return v; };
    point(at, 'at');
    point(axis, 'axis');
    if (!(half > 0) || !(clear > 0)) throw Error('half and clear are lengths above zero, in metres');
    const pick = pickPoints(at, { half, clear, axis });
    if (place === null) return { pick };
    point(place, 'place');
    // Set down: the body's centre half its width above the place's top, the jaw offset kept as in the pick.
    const centre = [place[0], place[1], place[2] + half], down = pickPoints(centre, { half, clear, axis });
    return { pick, place: { above: down.lift, down: down.down, release: down.down.at(-1), clear: down.lift } };
}
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = description => ({ type: 'string', description });
// `schedule: true`: an input action may name `at`, as the computer wire and the desktop driver take it. A session whose
// driver cannot schedule refuses it by name, so the field is advertised with that rule rather than assumed to work.
const COMPUTER_ACTION_SCHEMA = { oneOf: Object.entries(computerActionSchemas(null, { schedule: true })).map(([verb, schema]) => ({ ...schema, properties: { ...schema.properties, verb: { const: verb } }, required: ['verb', ...schema.required] })) };
/**
 * A screen tool's arguments: the params of the shell command it runs (domain/world/commands.js COMMAND_PARAMS), one
 * schema for the palette's op panel and the agent. The form's keywords are taken out when the layer loads (declared()).
 */
const screenParams = id => ({ params: id, inputSchema: structuredClone(COMMAND_PARAMS[id]) });
/**
 * A tool that keeps its own name and handler (it needs the caller's principal) and takes a declared operation's params
 * beside the operation's target: one schema for the editor's form and the agent (`market_order`: the order ticket's
 * `placeOrder`). The tool's schema is `operationAppTool`'s when the layer loads (declared()).
 */
const operationParams = (op, agent) => ({ form: { op, agent }, inputSchema: structuredClone({ type: 'object', properties: { ...agent.target.properties, ...op.params.properties }, required: [...(agent.target.required ?? []), ...op.params.required], additionalProperties: false }) });
/**
 * The hosted file tools' `display` hint (api-worker routes/mcp/catalog.ts), taken by a file's operation here so one call
 * runs in both places. It says whether a thread's chat shows the file; no call here has a chat, so it changes nothing.
 * It is no field of the operation: the call takes it off before the operation reads its arguments.
 */
const DISPLAY_ARG = { type: 'boolean', description: 'Optional, default true. When false, edit/act on this file WITHOUT surfacing it inline in the thread\'s chat (the change still applies and you still get its measurements). A call outside a thread has no chat: there it changes nothing.' };
const FOLDER_ARG = str('the folder this call is about: an address (local://<host>/home/<path>, cloud://home/user-commandagi/examples/<name>) or an absolute path. Default: the folder your session started in, else the one of the pane focused in commandagi');
/** What an agent may ask a paired host (world/network.js RELAY_METHODS, less pairing and streams). */
const HOST_CALL_METHODS = ['hello', 'tree', 'list', 'read', 'open', 'arm', 'run', 'send', 'stop', 'close', 'read_channel', 'frame'];
export const TOOLS = [
    { name: 'list_worlds', description: 'The worlds (physical or simulation, and how many units each places) found along the folder\'s search path: the folder and every folder above it, then the user level, then cloud://home/user-commandagi/global. Each is named by its address; a world file that does not read is listed with why.', inputSchema: obj() },
    { name: 'get_world', description: 'One world in full: optional space, its groups (what holds a unit: a shelf, a bench, a rack), and each unit with its uid, its device (the ref, and the address it names), its position (mm) and the group it stands in; version is the version of its file, which save_world takes as expect.', inputSchema: obj({ world: str('the world: its world file\'s address, an absolute path, or a path relative to the folder') }, ['world']) },
    { name: 'list_devices', description: 'Device definitions (what a machine is) found along the folder\'s search path: address, name, the channel formats it has, fidelity of its 3D model and BOM status.', inputSchema: obj({ format: str('only devices with a channel of this format, e.g. gcode-chat, robot-ctrl, video') }) },
    { name: 'get_device', description: 'One device definition: identity, source, license, model file and dimensions.', inputSchema: obj({ device: str('the definition: its definition.tsx\'s address, an absolute path, or a path relative to the folder') }, ['device']) },
    { name: 'save_world', description: 'Save a world at an address as code, in the language of its file (world.tsx, world.jsx, world.py or world.rs): a new world (expect null; e.g. worlds/<name>/world.py in the folder; the file is written whole in the language its name says) or a change to one you read (expect: the version get_world gave; the change is written into its code as the smallest edit, and a change the code cannot say — a value it computes, a unit a loop writes — is refused with where, nothing written). The world must validate; its units name their devices by ref (relative to the world file, or an address). If the file changed since you read it, nothing is written and the answer says "changed elsewhere" with its version now — read it again and decide. A folder this host does not write (cloud://home/user-commandagi/global, an example) is refused. Saving never connects or commands hardware. It needs your standing files grant covering the file (as write_file) and is recorded with your principal before it is written. The units of a physical world are authority: adding, removing or repointing a unit (its device ref) needs your files grant on the world file, as a person\'s edit does.', inputSchema: obj({ world: { type: 'object', description: 'the complete world: name (no kind: a world names real things), from?, model?, space? {origin_mm, size_mm}, units [{ uid, name, device (a ref), position, rotation }], scene? (a simulation\'s physics)' }, at: str('where it is saved: an address, an absolute path, or a path relative to the folder, named world.tsx, world.jsx, world.py or world.rs'), expect: { type: ['string', 'null'], description: 'the sha256 version of the file you are replacing (get_world version), or null to create it' } }, ['world', 'at', 'expect']), principal: true },
    { name: 'import_3dxml', description: 'Import a 3DXML file (Dassault Systèmes 3D XML: the viewer export of CATIA, DELMIA and the 3DEXPERIENCE platform; SolidWorks and Abaqus write it too) as an assembly: a 3D document in code, <name>.3d.tsx, beside it (or in into) that places one mesh part per representation occurrence at its instance transforms, each named after its Reference3D. The .3dxml stays as it is: each part reads its triangles from it (<externalPart importer="3dxml" node="<structure file>#<ReferenceRep id>">). It reads the Manifest, the product structure (Reference3D, Instance3D with its RelativeMatrix composed from the root, ReferenceRep, InstanceRep, across the archive\'s .3dxml files, schema 2 to 4) and each XML representation (Faces as triangles, strips and fans over the VertexBuffer; Edges counted). It refuses by name (what, where as <file>#<id>, kind, why), never guessed: a binary 3DRep (CGR and the other compressed streams), a mirrored or sheared instance, a reference the archive does not hold, PMI, kinematics, materials, views and every other section it does not read; strict refuses the whole import instead. The answer says how much was read (representations and occurrences, read of all), lists every part and every refusal, and names the document written. Nothing already there is written over (a taken name gets the next one). It needs your files grant covering the folder (as write_file); the file is admitted before it is written, and the write is recorded with your principal first. Then run commandagi check on the document.', inputSchema: obj({ path: str('the .3dxml file: an address, an absolute path, or a path relative to the folder'), into: str('the folder that takes the .3d.tsx: an address or a path relative to the folder; the .3dxml\'s own folder when absent'), name: str('the assembly\'s name; the file\'s Title when absent'), strict: { type: 'boolean', description: 'refuse the whole import (nothing written) when anything would be left out' } }, ['path']), principal: true },
    { name: 'import_jt', description: 'Import a JT file (ISO 14306: the visualisation and exchange format of Siemens NX, Teamcenter and Process Simulate, common in automotive supply chains) as an assembly: a 3D document in code, <name>.3d.tsx, beside it (or in into) that places one mesh part per shape occurrence at its composed transform (in millimetres, from the file\'s JT_PROP_MEASUREMENT_UNITS), each shape at its finest level of detail (the first alternative of an LOD node, the lowest LOD segment), each named after its part. The .jt stays as it is: each part reads its triangles from it (<externalPart importer="jt" node="<shape node object id>">). It reads JT 9 and JT 10 files: the header and TOC, zlib (JT 9) and LZMA (JT 10, an .xz stream) segments, the logical scene graph (partition, group, instance, part, LOD, range LOD, switch and shape nodes, their transform and material attributes, the property table that names them) and each Tri-Strip Set shape\'s topologically compressed mesh, with its vertex coordinates and normals, checked against the hashes the file stores. It refuses by name (what, where as <name> (#<object id>), kind, why, count), never guessed: JT 8 shape data (its Mk. 1 packets and Huffman codec), JT B-Rep and XT (Parasolid) B-Rep, PMI, metadata, wireframe, ULP, LWPA and Smart Topology segments, polyline, point, polygon and primitive shapes, a partition that names another .jt file (a shattered assembly), a mirrored, sheared or projective transform, and a shape whose decoded data does not match its stored hash; strict refuses the whole import instead. The answer says how much was read (shapes, occurrences and segments, read of all), lists every shape, part and refusal, and names the document written. Nothing already there is written over (a taken name gets the next one). It needs your files grant covering the folder (as write_file); the file is admitted before it is written, and the write is recorded with your principal first. Then run commandagi check on the document.', inputSchema: obj({ path: str('the .jt file: an address, an absolute path, or a path relative to the folder'), into: str('the folder that takes the .3d.tsx: an address or a path relative to the folder; the .jt\'s own folder when absent'), name: str('the assembly\'s name; the root node\'s name when absent'), strict: { type: 'boolean', description: 'refuse the whole import (nothing written) when anything would be left out' } }, ['path']), principal: true },
    { name: 'import_plcopen', description: 'Import a PLCopen XML file (TC6 XML, IEC 61131-10: the file a CODESYS, TwinCAT or TIA Portal project exports) into a folder: each program organisation unit (program, function block, function) whose body is structured text becomes <file name>/<POU>.st beside it, in IEC 61131-3 text with its variable lists (types, initial values, addresses, documentation), its actions and its methods (CODESYS vendor data). The PLCopen file stays as it is. Bodies in ladder (LD), function block diagram (FBD), sequential function chart (SFC) and instruction list (IL) are read for their structure and refused by name (what, where, why): never converted, never guessed. The answer lists the POUs (with whether the PLC view opens each), data types, configurations and tasks, what was refused and the files written. Nothing already there is written over. It needs your files grant covering the folder (as write_file); every file is admitted before any is written, and each write is recorded with your principal first. Edit the .st files, then export_plcopen.', inputSchema: obj({ path: str('the PLCopen .xml file: an address, an absolute path, or a path relative to the folder'), into: str('the folder that takes the new <file name>/ folder: an address or a path relative to the folder; the folder when absent') }, ['path']), principal: true },
    { name: 'export_plcopen', description: 'Write PLCopen XML (TC6, IEC 61131-10) from .st files (IEC 61131-3 structured text: PROGRAM, FUNCTION_BLOCK or FUNCTION with VAR lists, a body, ACTION and METHOD members). With base (a PLCopen file) the base is the document: a POU the text names has its variables and structured-text body replaced and nothing else of it (graphics, vendor data and documentation stay), a POU the base lacks is added, and every other POU, data type, configuration and task stays as the base has it; a POU the base holds in LD, FBD, SFC or IL is refused by name and kept. Without a base a new project is written. EXTENDS, IMPLEMENTS, pragmas and method modifiers are vendor data: a fault names the line. The answer lists the POUs added, replaced, unchanged, kept and refused. It needs your files grant covering the output file (as write_file) and its version (expect: null to create).', inputSchema: obj({ from: { type: 'array', items: { type: 'string' }, description: 'the .st files, or folders of them: addresses, absolute paths, or paths relative to the folder' }, base: str('the PLCopen .xml file the export changes the POUs of'), to: str('the .xml file written: an address or a path relative to the folder'), expect: { type: ['string', 'null'], description: 'the version of the file at to that you read (read_file), or null to create it' }, name: str('the new project\'s name when there is no base') }, ['from', 'to', 'expect']), principal: true },
    { name: 'import_automationml', description: 'Import an AutomationML file (.aml, IEC 62714: a CAEX plant topology, as DELMIA, Process Simulate, TIA Portal and the AutomationML Editor export it) into a folder: each instance hierarchy becomes a design, <name>/<name>.3d.tsx, its InternalElements units (Resource roles) that a simulated run steps; with world true, a world of real equipment, worlds/<name>/world.tsx, that also keeps its groups (what holds the units) and each InternalLink as worlds/<name>/links/<link>.interface.tsx between two units\' channels (a design refuses groups and links by name). Each system unit class devices/<name>/definition.tsx with its channels from its interfaces and its COLLADA or STEP geometry copied as it is and placed by a .3d.tsx beside it. A file of class libraries alone gives definitions only. What a construct means is read from the AutomationML base classes, never guessed from a name: an element whose role derives from no base role, an interface class that is not a SignalInterface, geometry with no stated maker, products, processes, PPR, attachment and PLCopen interfaces, a COLLADA ref to one node, a Frame turned about x or y, a link whose side was left out — each is refused by name (what, where, why) and left out; strict refuses the whole import instead. What the file does not say, you say: kinds, channels, devices (a library definition to name instead of making one) and manufacturers. The answer lists every file written, the designs or worlds with their units (and a world\'s links), and what was refused. Nothing already there is written over (a taken name gets the next one). It needs your files grant covering the folder (as write_file); every file is admitted before any is written, and each write is recorded with your principal first. Then run commandagi check on what it wrote.', inputSchema: obj({ path: str('the .aml file: an address, an absolute path, or a path relative to the folder; the geometry files it names are read from its folder'), into: str('the folder that takes the import (its designs, or its worlds/, and its devices/): an address or a path relative to the folder; the folder when absent'), world: { type: 'boolean', description: 'true: the plant is real equipment, written as a world (with its groups and links); else a design, a plan its simulated runs step' }, kinds: { type: 'object', description: '{ <role class path | system unit class path | element ID>: resource | product | process | structure }: what an element is, where its roles do not say' }, channels: { type: 'object', description: '{ <interface class path>: { dir?, medium, format, transport? } }: an interface class read as a channel (dir from the interface\'s Direction when absent)' }, devices: { type: 'object', description: '{ <system unit class path | element ID>: <definition.tsx: a path from into, or an address> }: a library definition its units name; the interfaces must be its channels' }, manufacturers: { type: 'object', description: '{ <system unit class path | element ID>: <maker> }: who made what a geometry file draws, where the file states no Manufacturer attribute' }, strict: { type: 'boolean', description: 'refuse the whole import (nothing written) when any construct would be left out' } }, ['path']), principal: true },
    { name: 'export_robot_program', description: 'Write a planned motion of a world\'s robot arm unit as the program its controller runs: KRL (a .src and a .dat, KUKA KR C4/C5) or RAPID (a .mod module, ABB IRC5/OmniCore), as the unit\'s definition declares (a channel of format krl or rapid with the arm\'s kinematics). The motion is a run\'s trajectory and grip commands to the unit, a pick plan file, or a 3D document\'s state of motion (document and state: the track of joint targets it names for the robot unit, on the definition of the document\'s <unit> of that id, or the one device names when it places none; its curve is sampled into moves, each of its waypoints kept, each move\'s time kept). Joint motion (default: PTP to E6AXIS, MoveAbsJ to jointtargets) or linear (LIN to E6POS with Status and Turn, MoveL to robtargets with confdata). Refused by name, never approximated: an axis out of its range or over its rated speed, a configuration the program cannot state, a verb that is not a trajectory, a grip with no output. The files go to programs/ beside the world or the document (or into), each a new file. verified: none, no controller has run them.', inputSchema: obj({ world: str('the world file (world.tsx): an address, an absolute path, or a path relative to the folder'), unit: str('the arm\'s unit uid (or a scene robot id of a design or of a world\'s twin, or the robot a document\'s track names)'), document: str('a 3D document (.3d.tsx) whose state of motion is the motion, instead of a world'), state: str('the name of the document\'s state (dynamics.states)'), device: str('with a document that places no <unit> of the robot\'s id: the arm\'s definition (definition.tsx), an address or a path relative to the document'), run: str('a run folder whose commands to the unit are the motion'), plan: str('a pick plan file (pick-plans.js pickPlan JSON), instead of a run'), language: str('krl or rapid (default: the controller\'s)'), motion: str('joint (default) or linear'), into: str('the folder the program goes to (default: programs/ beside the world)'), name: str('the program\'s name'), gripper: { type: 'object', description: 'the gripper\'s digital output: { output: n } ($OUT[n], KRL) or { signal: name } (SetDO, RAPID)' }, tool: { type: 'object', description: 'the tool point in the flange frame: { x, y, z mm, a, b, c deg, mass_kg, cog_mm } (RAPID needs mass_kg)' }, base: { type: 'object', description: 'the base (work object) frame in the robot\'s base frame: { x, y, z mm, a, b, c deg }' }, tolerance_deg: { type: 'number', description: 'joint motion: how far (degrees) the program may stray from the plan between kept waypoints (0.05)' }, tolerance_mm: { type: 'number', description: 'linear motion: how far (mm) (0.2)' } }, ['unit']) },
    { name: 'graph_query', description: 'Read a knowledge graph: a <name>.graph.json definition in the folder, resolved now over the files it names (its own nodes/edges plus JSON, JSONL, CSV, TSV and SQLite sources, and { "from": "folder" }: the folder\'s devices, channels, worlds, units, runs and members). The saved view applies under your arguments. Returns nodes, edges, total, truncated and problems (sources that could not be read, and why).', inputSchema: obj({ path: str('the .graph.json in the folder'), node: str('focus node id: only its neighbourhood'), depth: { type: 'number', description: 'hops from the focus node (1-3, default 1)' }, q: str('only nodes whose label or id contains this'), kinds: { type: 'array', items: { type: 'string' }, description: 'only these node kinds' }, edgeKinds: { type: 'array', items: { type: 'string' }, description: 'only these edge kinds' }, edgeClass: { type: 'array', items: { type: 'string', enum: ['control', 'holding', 'role', 'containment', 'identity', 'association'] }, description: 'only edges of these classes (relations.js: control is kept apart from association). With a node, control and holding are walked up to their controllers or holders, along the whole chain' }, direction: { type: 'string', enum: ['up', 'down', 'both'], description: 'with edgeClass control or holding: up to the controllers (default), down to what the node controls, or both' }, maxNodes: { type: 'number', description: 'at most this many nodes (default: the view\'s, else 200); the focus and best-connected are kept' }, exposure: { type: 'boolean', description: 'with node: a sanctions exposure instead (docs/statistics.md § sanctions exposure): the sanctioned entities the node reaches through control and holding edges only, each step with its relation\'s source, class and evidence, the list entry with its dates, the flows that touch it, and what could not be read or joined. depth is then the steps of a path with its entry (default 3, at most 8)' }, at: str('with exposure: a day (YYYY-MM-DD); each exposure says whether it held then') }, ['path']) },
    { name: 'graph_search', description: 'Find nodes of a knowledge graph (<name>.graph.json in the folder) whose label or id contains the text, prefix matches first; use an id as graph_query\'s node.', inputSchema: obj({ path: str('the .graph.json in the folder'), q: str('text to find'), limit: { type: 'number', description: 'at most this many (default 12)' } }, ['path', 'q']) },
    { name: 'predict', description: 'A neural surrogate\'s prediction of a graph\'s nodes (docs/formats.md § graphs, "predictions"): the problem the <name>.graph.json declares, over its nodes\' histories (a { "from": "runs" } source: every recorded run there). The graph is a file of this host\'s drives or of an account\'s Drive (cloud://home/<account>/..., read and written through the platform with this host\'s key). The surrogate is trained on first demand from those runs and recorded beside the graph (runs/<id>/: the weights and a card), found again while the runs are the same, and checked when they change (kept within its drift bound, else trained again). It trains on this computer\'s GPU, or, when it has none, as a job on a GPU place of the compute pool billed to the account this host is signed in to (the card and the run name the place and the cost). Training or a check writes a run, so it needs your principal (and, on this host\'s drives, a files grant covering runs/ beside the graph); an answer from a recorded surrogate needs neither. Every answer says reality: surrogate, names the surrogate (its model id, the run that trained it) and its error on held-out runs beside persistence\'s, and gives the recorded values at that point when a run has them. A surrogate\'s prediction is never a simulator run\'s evidence and never physical evidence.', inputSchema: obj({ graph: str('the .graph.json: an address, an absolute path, or a path relative to the folder'), problem: str('the id of one of its predictions'), at: { type: 'object', properties: { episode: str('a run\'s stream, as a path from the graph\'s folder (an answer names its episode); default the last'), index: { type: 'number', description: 'an observation of that stream (default its last)' } }, additionalProperties: false, description: 'where the prediction starts' }, horizon: { type: 'number', description: 'observations ahead: a whole multiple of the problem\'s own horizon (default it); a multiple is a rollout, each step fed the one before' } }, ['graph', 'problem']) },
    { name: 'outreach_start', description: 'Create a campaign in the folder: outreach/<campaign>/campaign.json (goal, your principal, the network graph, your node, the connected apps, the follow-up days and, when there is one, the incentive) and its status.graph.json. Each conversation will be a run of the campaign (a thread, in outreach/<campaign>/runs/); a connected app is a connection file, not a device. Needs an outreach grant for every app it names. A campaign that offers an incentive (a promo for a recommendation) discloses it in every message it sends: incentive is { kind, description }.', inputSchema: obj({ campaign: str('campaign id (lowercase slug, at most 39 characters)'), goal: str('what the outreach is for'), network: str('the network .graph.json'), me: str('your node id in it'), app: str('the connected app id messages go through (outreach_apps lists them)'), apps: { type: 'array', items: { type: 'string' }, description: 'several connected apps (the first is the default); instead of app' }, followUpDays: { type: 'array', items: { type: 'number' }, description: 'days after each message to follow up (default 7, 21, 60)' }, incentive: { type: 'object', description: '{ kind, description } what a contact receives; disclosed in every message' } }, ['campaign', 'goal', 'network', 'me']), principal: true },
    { name: 'outreach_send', description: 'Send one message to one person of a campaign through a connected app, as your principal, under your outreach grant. The conversation is a run of the campaign\'s world (runs/outreach-<campaign>-<who>/, a thread): the action is recorded on the thread\'s messages stream (a send command with your principal, grant, the app and the body\'s hash) BEFORE the app is called, the words go in the run\'s conversation, then the action is sent, failed or unknown; nothing is retried (a retry is a new action you decide on). A campaign with an incentive requires the disclosure text in the body: leave body out and the template includes it; a body without it is refused. Follow-ups are scheduled as task files. For a 2nd/3rd-order target, send to the intermediary (approach.to) with target and via. A message by email passes the outbound guard first (docs/outreach.md § compliance): the suppression list, the sender\'s postal address and opt-out (appended as the message\'s last lines), the contact\'s jurisdiction rule (EU, UK, Canada), the sending domain\'s SPF, DKIM and DMARC records and its warm-up cap; a refusal names the rule. dryRun: true runs every check and returns the exact message, recording nothing.', inputSchema: obj({ dryRun: { type: 'boolean', description: 'run every check and return the exact message without recording or sending it' }, campaign: str('campaign id'), to: str('the person node id to message'), subject: str('subject line'), body: str('the message; omit to use the template (with the disclosure when the campaign has an incentive)'), ask: str('the ask, in a sentence, for the template'), target: str('for an introduction request: the node id you want to reach'), via: { type: 'array', items: { type: 'string' }, description: 'intermediaries on the path' }, app: str('which of the campaign\'s connected apps (default: its first)'), address: str('the address on that app (an email, a Slack user id …), when the person\'s node has none') }, ['campaign', 'to']), principal: true },
    { name: 'workflow_approve', description: 'Approve or reject the step a workflow session waits for (a step whose approval names who may give it: a principal, a role or a grant). You decide as your principal: you may when the step names you, a role you hold, or a grant you hold in force that covers what it names. The decision is recorded in the run with your principal and the time before the step goes on; a rejected step does not act. A try you may not make is refused and recorded too.', inputSchema: obj({ session: str('the workflow session id (its run id)'), decision: { type: 'string', enum: ['approve', 'reject'] } }, ['session', 'decision']), principal: true },
    { name: 'outreach_suppress', description: 'Record that a person objected (asked not to be contacted, by any way): their address goes on this host\'s suppression list, which every campaign, app and principal honours from now on. Nothing removes it. A reply that objects, recorded with outreach_reply, does this itself.', inputSchema: obj({ address: str('the address that objected (an email, or an app\'s user id)'), note: str('how they objected, in a sentence') }, ['address']), principal: true },
    { name: 'outreach_reply', description: 'Record a reply you read through the connected app in the conversation\'s run (the person joins it); their open follow-ups end.', inputSchema: obj({ campaign: str('campaign id'), person: str('the person node id'), text: str('what they said'), subject: str('subject') }, ['campaign', 'person', 'text']), principal: true },
    { name: 'outreach_inbox', description: 'Read the replies in one of the campaign\'s connected apps and record each message from a person of the campaign\'s network in that person\'s conversation, once: the person joins the run, their follow-ups end, and words that object (unsubscribe, remove me, stop) put them on the suppression list. A mailbox lists what it received, so a message from anyone else is listed as unmatched and not recorded; Slack, Microsoft Teams, Discord and X have no such listing, so each person of the network is read in their own conversation (person narrows it to one; at most 50 conversations a call, and the rest are counted in left), and a conversation that cannot be read is listed with why. An http bridge lists what came back to it when it answers a GET of its url (or its readUrl) with the messages it received. Reading writes nothing to anyone: no read mark, no read receipt. Needs the outreach grant.', inputSchema: obj({ campaign: str('campaign id'), app: str('which of the campaign\'s apps to read (default: its first)'), person: str('read only this person\'s conversation (a Slack, Teams, Discord or X app)'), since: str('an ISO time to read from (default: when the campaign started)') }, ['campaign']), principal: true },
    { name: 'outreach_consent', description: 'Record that a person asked for news by email, so the EU and UK rules let a message go to their own address. The evidence is a message they wrote, already in their conversation: ref (as outreach_inbox recorded it) or seq (as outreach_reply answered). Without that message nothing is recorded; an objection always wins over a consent.', inputSchema: obj({ campaign: str('campaign id'), person: str('the person node id'), ref: str('the message\'s ref in the conversation'), seq: { type: 'number', description: 'or its seq' }, note: str('what they asked for, in a sentence') }, ['campaign', 'person']), principal: true },
    { name: 'outreach_report', description: 'Write the campaign\'s reports for its customer as documents in code, once: reports/<customer>/<date>-<campaign>-distribution.sheet.tsx (one row a contact: what was sent, failed, unknown or refused, replies, outcome) and …-coverage.page.tsx (the articles you list, paid placements apart and labelled paid, and what went out). Open them in the sheets and docs editors. A report of the same date is never overwritten.', inputSchema: obj({ campaign: str('campaign id'), customer: str('the customer\'s folder name under reports/ (a lowercase slug)'), date: str('the report date, YYYY-MM-DD (default today)'), coverage: { type: 'array', items: { type: 'object' }, description: 'articles found: { url, title, outlet, byline?, published? (YYYY-MM-DD), paid? }' } }, ['campaign', 'customer']), principal: true },
    { name: 'outreach_outcome', description: 'Record what came of a conversation: success (they helped, made the introduction) or failure (they declined, no route), as an event in its run. It colours the person in the status graph; open follow-ups end.', inputSchema: obj({ campaign: str('campaign id'), person: str('the person node id'), outcome: { type: 'string', enum: ['success', 'failure'] }, note: str('in a sentence') }, ['campaign', 'person', 'outcome']), principal: true },
    { name: 'outreach_due', description: 'The follow-ups that are due now, for one campaign or all: each a task in code (outreach/<campaign>/tasks/<id>.task.tsx, label follow-up, its dueAt the due time and its threadId the conversation run), with the person of its run and its file. A person edits them in the tasks app like any task: a new dueAt moves it, blocked holds it, done or cancelled ends it.', inputSchema: obj({ campaign: str('campaign id, or all'), at: str('an ISO time to ask as of') }) },
    { name: 'outreach_advance', description: 'Send every follow-up that is due, as you, through the same gate as outreach_send (grant, record before send, disclosure). A thread already replied to or decided has no open follow-up. A follow-up closes when its send ends sent, failed or unknown; a refused one stays open and its result says why.', inputSchema: obj({ campaign: str('campaign id'), at: str('an ISO time to advance as of') }, ['campaign']), principal: true },
    { name: 'outreach_status', description: 'How the campaign is doing: action counts (sent, failed, unknown, refused), people by status (success, failure, pending, unknown) with each one\'s run, open follow-ups, and the status graph (outreach/<campaign>/status.graph.json) of your 1st to 3rd-order connections coloured by outcome; open that file in the workbench for the 2.5D explorer, and a run for its conversation.', inputSchema: obj({ campaign: str('campaign id') }, ['campaign']) },
    { name: 'outreach_cadence', description: 'Who is due a touch: the relationships of a folder (relationships/relationships.csv: event partners, co-founders, advisors, investors, press, suppliers, communities …, each with its cadence in days and every fact\'s source) against their last touch, from relationships/touches.jsonl (met at an event, a call), every meeting the folder\'s calendar holds with them (the .ics files of calendar/, or the file or folder calendar names: an attendee or the organizer at the relationship\'s address or its card\'s, a cancelled event being none), and every message the keep-in-touch campaign sent to a relationship (its node is relationship:<id>). Each due one says how it is reached: outreach (send with outreach_send in the keep-in-touch campaign, under its grant and the outbound guard), a form, or in person. A relationship that is ended or do-not-contact is never due. Read-only.', inputSchema: obj({ path: str('the relationships folder in the call\'s folder (default relationships)'), campaign: str('the keep-in-touch campaign (default keep-in-touch)'), calendar: str('the calendar: an .ics file or a folder of them, in the call\'s folder (default calendar/)'), at: str('an ISO time to ask as of') }) },
    { name: 'opportunity_board', description: 'The market manager\'s board of the call\'s folder (docs/market-manager.md): every opportunity from its home (a <name>.opportunity.tsx: a collaborator, a partnership or a listing; an application folder of applications/), by stage in its workflow, the open next actions in due order, the deadlines of the next days and the late ones, the decisions that wait for their owner (an action marked decision, a draft no principal approved), and each channel\'s listings with the newest value of each metric their histories observed. Reads only.', inputSchema: obj({ today: str('the day the board is for, YYYY-MM-DD (default today)'), horizonDays: { type: 'integer', minimum: 1, maximum: 365, description: 'how many days ahead the deadlines go (default 30)' } }) },
    { name: 'opportunity_record', description: 'Record one event of an opportunity\'s history, as a record of the run of its file (runs/opportunity-<name>/streams/history@<host>/): a contact, a reply, a meeting, a drafted message, an approval, a stage change, an experiment\'s step, an observation (with its values and its provenance: source, way, reader, at) or an outcome, with your principal. Written under a files grant on the run. An act outside the account (a message sent, a listing, a campaign) is not recorded here: opportunity_publish records it before and after it acts.', inputSchema: obj({ path: str('the .opportunity.tsx, from the call\'s folder'), event: { type: 'string', enum: ['contact', 'message-drafted', 'reply', 'meeting', 'experiment', 'observation', 'outcome', 'stage', 'approval'], description: 'what happened' }, note: str('a sentence on what it was'), ref: str('the evidence, by ref (a mail, a calendar event, an outreach run, a page)'), draft: str('the <draft id> it is about (message-drafted, approval)'), to: str('the stage it went to (stage)'), from: str('the stage it came from (stage)'), outcome: str('the outcome (outcome)'), values: { type: 'object', description: 'an observation\'s numbers: { <metric>: <number> }' }, provenance: { type: 'object', description: 'an observation\'s provenance: { source, way, reader, at }' }, t: str('when it happened, ISO 8601 UTC (default now)') }, ['path', 'event']), principal: true },
    { name: 'opportunity_observe', description: 'Read a listing\'s channel now (GitHub, Agentverse, our own sites) with the channel\'s source adapter and this host\'s service accounts, and record its numbers for the listing\'s handle as one observation of its history, with the read\'s provenance. A channel whose terms hold automated reads, or whose read needs an account this host does not hold, is refused before any request. Written under a files grant on the run.', inputSchema: obj({ path: str('the listing\'s .opportunity.tsx (kind listing, with channel and handle), from the call\'s folder') }, ['path']), principal: true },
    { name: 'opportunity_discover', description: 'Read what a channel lists for a text now (GitHub: an organization\'s repositories; Agentverse: the agents a search finds), through its source adapter. Nothing is written.', inputSchema: obj({ channel: { type: 'string', enum: ['github', 'agentverse', 'linkedin', 'site'], description: 'the channel' }, text: str('an organization, or a search text') }, ['channel', 'text']) },
    { name: 'opportunity_publish', description: 'Publish an approved draft of an opportunity to its channel: refused unless a principal approved the draft in the file (approvedBy, approvedAt), the channel publishes from this host (GitHub and our sites publish by git; LinkedIn is a person\'s to post by hand; Agentverse needs an account of CommandAGI\'s), and you hold an outreach grant naming the channel in this folder. The command is recorded in the opportunity\'s history before the channel is called, then what became of it (sent, failed, unknown). Nothing is retried. Never acts from a person\'s own account.', inputSchema: obj({ path: str('the .opportunity.tsx, from the call\'s folder'), draft: str('the <draft id> to publish') }, ['path', 'draft']), principal: true },
    { name: 'outreach_touch', description: 'Record a touch of a relationship: a meeting, a call, a message no run holds (met, event, mail, message, call, meeting), as one line of the relationships folder\'s touches.jsonl, with who recorded it, when it happened and what it is evidence of (ref). outreach_cadence then dates the relationship from it. A touch is a fact of this folder, written under a files grant (an outreach grant is for messages); nothing is sent and nothing is rewritten.', inputSchema: obj({ relationship: str('the relationship\'s id, a row of relationships.csv'), way: { type: 'string', enum: ['met', 'event', 'mail', 'message', 'call', 'meeting'], description: 'how it happened' }, note: str('a sentence on what it was'), ref: str('the evidence, by ref (a calendar event, a mail, a run)'), t: str('when it happened, ISO 8601 UTC (default now)'), path: str('the relationships folder in the call\'s folder (default relationships)') }, ['relationship', 'way']), principal: true },
    { name: 'outreach_apps', description: 'The connected apps outreach can send through on this host (one file each in ~/.commandagi/connections/<id>.connection.json: the account\'s mailbox, Slack, Microsoft Teams, Discord, X, or an HTTP bridge), and the kinds there are. Read-only.', inputSchema: obj() },
    { name: 'market_venues', description: 'Where an order from a market file can go: sim (simulated on this host against the prices the file recorded, never a position anything holds); the paper venues alpaca-paper, binance-testnet, tradier-sandbox and ibkr-paper (a venue\'s own paper or test account: a real venue, no money moves); and the live venues alpaca, coinbase, kraken, binance, binance-us, tradier and ibkr (REAL MONEY). All but IBKR go through the platform, where the account connected them; IBKR goes through the Client Portal Gateway on this computer (settings market.ibkrGateway), logged in to a paper or a live account. With each venue\'s connected accounts, the times in force it takes, how it writes a symbol, and whether it is reachable now. Read-only.', inputSchema: obj() },
    { name: 'market_order', description: 'Place one order from a <name>.market.tsx of the folder, as your principal, under your market grant (commandagi grant add --market <venue>, bounded by symbols, quantity, notional and orders a day). The order is recorded in the file before it goes anywhere. sim: filled once, now, against the recorded best price (a limit that does not cross expires; nothing rests). a venue: the symbol\'s rules there are read first (price step, quantity step, minimum quantity and notional, whether it trades now) and a ticket that breaks one is refused with nothing recorded; then it is sent once as the one connected account of that venue (paper never reaches a live account); accepted means the venue took it, not that it filled — read it back with market_account; rejected (nothing placed), failed (not sent) or unknown (it may have been placed; a read-back finds it by its id). Never retried: a retry is a new order you decide on.', ...operationParams(placeOrderOperation, MARKET_AGENT), principal: true },
    { name: 'market_account', description: 'Read a venue account back (through the platform, or IBKR\'s gateway): value, buying power, cash, day change; positions with unrealized P/L; open orders. With path, also asks what became of that file\'s pending orders on the venue and appends what changed (order-updates and fills, src venue) — the way an accepted order becomes partial, filled, cancelled or expired. Needs a market grant naming the venue.', inputSchema: obj({ venue: { type: 'string', enum: venueIds() }, path: str('the .market.tsx whose pending orders to read back (optional)'), connection: str('which connected account, when several') }, ['venue']), principal: true },
    { name: 'market_cancel', description: 'Cancel a resting venue order: an order of a market file (order: o-…) or the venue\'s order id (ref, with venue). Safing: any unexpired market grant naming the venue covers it, whatever its bounds. Recorded in the file (a cancel line with your principal) before it is sent, once; requested means the venue took the cancel, not that the order is cancelled — market_account says what became of it.', inputSchema: obj({ path: str('the .market.tsx to record the cancel in'), order: str('the order id in that file (o-…)'), leg: { type: 'string', enum: ['take-profit', 'stop-loss'], description: 'with order: cancel this one exit of a bracket whose entry has filled, by the exit\'s own venue id (a read-back records it); where the venue keeps both exits in one order (Coinbase) or ends the pair together (Binance), its cancel of one ends both. Cancelling the order while its entry is open cancels the whole bracket' }, ref: str('the venue\'s order id, for an order not placed from the file'), venue: { type: 'string', enum: venueIds() }, sym: str('the symbol, with ref at a Binance venue (it cancels by symbol and id)'), connection: str('which connected account, when several') }, ['path']), principal: true },
    { name: 'market_amend', description: 'Amend an order that rests at a venue: replace its quantity, its limit price or its time in force (name at least one, and only what changes). An order-like action, not safing: the amended order must keep your market grant\'s venue and bounds and the symbol\'s rules at the venue, which are read first and refuse it with nothing recorded. Recorded in the file (an amend line with your principal) before it is sent, once; requested means the venue took the amendment, not that the order rests as amended — market_account says what became of it. At Binance, which cancels and replaces, an answer saying the old order went and the new one did not reads failed: nothing rests there.', ...operationParams(amendOrderOperation, MARKET_AMEND_AGENT), principal: true },
    // Shipping (./shipping.mjs, docs/shipping.md): a quote and a read spend nothing; a label and a pickup spend money,
    // so each needs a shipping grant and is recorded in a run before it is sent.
    { name: 'ship_quote', description: 'Quote a shipment at every shipping provider this host holds an account for (usps, ups, fedex, dhl-express, easypost), and always at usps-retail: USPS\'s published retail prices (Notice 123), an estimate that needs no account and is never bought. Each quote says its cost, its days in transit, its source and date, and for an international shipment the duties and taxes when the provider gives them (dutiesAndTaxes null: not given; give customs items with HS codes to ask). chosen is the quote want picks (cheapest, fastest, a carrier, or carrier/service code). refused says why each provider gave none (no account, a limit, a refusal). Read-only.', inputSchema: obj({ shipment: { type: 'object', description: '{ from: { country, postal, city?, region?, line1? }, to: { … }, parcels: [{ kg, mm: [length, width, height] }], value?: { amount, currency }, customs?: { contents: merchandise|gift|documents|sample|return|other, incoterm?: DDU|DDP, items: [{ description, hs, origin, qty, value: { amount, currency }, kg }] }, date?: YYYY-MM-DD }' }, want: str('cheapest (default), fastest, a carrier (usps), or carrier/service code (usps/PRIORITY_MAIL)'), providers: { type: 'array', items: { type: 'string' }, description: 'ask only these providers' } }, ['shipment']) },
    { name: 'ship_validate', description: 'Check an address with a provider: { valid, messages, address } as the carrier corrects it (valid null: the provider cannot check that country). USPS and UPS check US street addresses, FedEx and EasyPost most countries, DHL Express only whether it serves the city and postal code. Read-only.', inputSchema: obj({ provider: str('usps, ups, fedex, dhl-express or easypost'), address: { type: 'object', description: '{ country, line1, line2?, city, region, postal, name? }' } }, ['provider', 'address']) },
    { name: 'ship_buy', description: 'Buy one shipping label, as your principal, under your shipping grant (commandagi grant add --ship <provider> [--max-cost N --currency USD] [--per-day N]). A run is written beside the file the shipment is of (of), or in the folder, and the purchase is recorded in its shipment stream (who, the grant, the account, the quote) BEFORE it is sent; then it is sent once and the answer recorded: bought (the label, its tracking number and cost), refused (nothing bought) or unknown (it may have been bought; read the provider). Never retried: a second label is a new act you decide on. A provider test account makes a simulated run. Give the quote from ship_quote (the grant\'s cost bound is held to it), or the service code.', inputSchema: obj({ shipment: { type: 'object', description: 'as ship_quote, with full addresses (name, line1, city, region, postal, country, phone) and, abroad, customs' }, provider: str('usps, ups, fedex, dhl-express or easypost'), quote: { type: 'object', description: 'one quote ship_quote gave (its provider must be this one)' }, service: str('the service code, without a quote'), of: str('the file the shipment is of (a logistics plan, an order): its run goes beside it') }, ['shipment', 'provider']), principal: true },
    { name: 'ship_track', description: 'Tracking: of a run that bought a label (its new events are appended to the run\'s shipment stream, and its status: unknown when the carrier names none we know), or of a provider and a tracking number (read only).', inputSchema: obj({ run: str('the run that bought the label: its address or path'), provider: str('without a run: the provider'), number: str('without a run: the tracking number'), carrier: str('for an aggregator: the carrier') }) },
    { name: 'ship_void', description: 'Void the label of a run: recorded in its shipment stream, then sent once. Safing: any shipping grant naming the provider covers it. requested or submitted means the provider took the request; only a later read says the money came back. DHL Express has no void (a label not shipped is not charged).', inputSchema: obj({ run: str('the run that bought the label') }, ['run']), principal: true },
    { name: 'ship_pickup', description: 'Ask the carrier of a run\'s label to collect it: an act under your shipping grant (a carrier may charge), recorded in the run before it is sent, sent once.', inputSchema: obj({ run: str('the run that bought the label'), date: str('the day, YYYY-MM-DD'), ready: str('ready from, HHMM'), close: str('closes at, HHMM'), instructions: str('for the driver'), address: { type: 'object', description: 'where to collect it; default the shipment\'s from' } }, ['run', 'date']), principal: true },
    // Statistics (./statistics.mjs, docs/statistics.md § demand): a row of asked.csv under your principal, and the series read once.
    { name: ASK_TOOL.name, description: ASK_TOOL.description, inputSchema: { ...ASK_TOOL.inputSchema, properties: { ...ASK_TOOL.inputSchema.properties }, required: [...ASK_TOOL.inputSchema.required] }, principal: true },
    { name: 'write_file', description: 'Write one file (the text, or base64 bytes) under your standing grant naming a folder that holds it and a path prefix there that covers it (commandagi grant add --principal <you> --folder <address> --file <prefix>). expect is the version you read (read_file gives it; null to create a file that must not exist yet): if the file changed since, nothing is written — read it again, merge, and write with the new version. The write is recorded with your principal (~/.commandagi/writes.jsonl) before it happens. Use it to change the files a graph is defined over.', inputSchema: obj({ path: str('the file: an address, an absolute path, or a path relative to the folder, e.g. graphs/parts.csv'), text: str('the new contents as text'), base64: str('or the new contents as base64 bytes'), expect: { type: ['string', 'null'], description: 'the version read (64 hex), or null to create' } }, ['path', 'expect']), principal: true },
    { name: 'propose', description: 'Ask a person for authority to act, with a sketch of what you will do (docs/suggestions.md § proposals). The program (G-code) or the commands (servo-bus records) run headless in the simulator on the units, in a simulated run of the world you name, from the world as it is now (its latest physical run\'s last known state, else rest): that run is the sketch, runs/<the title as a slug>/ beside the world (reality: simulation). Then the proposal is written: proposals/<title>.task.tsx (status proposed, you its assignee, its sketch, your asks, expires) and its readme <title>.md, in the folder whose worlds/ holds the world. Each ask is the shape of one standing grant, its refs relative to the proposal file: { world: "../worlds/shop/world.tsx", units, channels, verbs, hours, note }, or { folder: "..", files: [prefix…], hours }, or { folder, venues, symbols, maxQty, maxNotional, perDay, hours }. Proposing grants nothing and never widens your authority: you need a files grant covering the proposal\'s files and the world\'s runs/ (commandagi grant add --folder <address> --file proposals, and --file runs where the world is), and everything is recorded with your principal first. A person approves it at the page, which makes your asks grants (an agent cannot); later edits of the asks change no grant. Then act in a physical run that names it: open_channel with proposal. A sketch is a simulation: never physical evidence.', inputSchema: obj({ world: str('the world the work is for: its address, or a path relative to the folder (the sketch is a simulated run of it)'), units: { type: 'array', items: { type: 'string' }, description: 'the uids of the units the work runs on' }, channel: str('the channel the work runs on (default: the unit\'s channel that the simulator runs a program, or commands, on)'), program: str('the program text (G-code)'), programFile: str('or the program\'s file: a ref from the world\'s file, or an address'), commands: { type: 'array', items: { type: 'object' }, description: 'or command records sent in order (a servo bus: { verb: "goal", joints: { … } })' }, title: str('the proposal\'s title; its file is <title>.task.tsx'), readme: str('the proposal\'s text (Markdown): what it does, why, what could go wrong'), asks: { type: 'array', items: { type: 'object' }, description: 'what you ask for: each the shape of one standing grant' }, expires: str('until when it is offered (an ISO time); past it, it is not offered') }, ['world', 'units', 'title']), principal: true },
    { name: 'propose_change', description: 'Propose an engineering change to design files for a person to approve (docs/suggestions.md § change proposals). Give the title, the readme (what it changes and why) and each file\'s new text. Nothing is changed yet: the edited copies are written to proposals/<title>/ (each at the file\'s path from the proposals\' folder) and the proposal to proposals/<title>.task.tsx (status proposed, you its assignee, one <change file base proposed> per file; base is the content id of the file now). The answer says what each change does (the semantic diff: bodies, mass, faces, parameters, cost; parts, nets, pins, copper) and the verdicts of the files\' checks before and after. A person reviews the same at the page and approves; approval writes each copy over its file while the file is still the version you read, all or none. You need a files grant covering proposals/ in that folder (commandagi grant add --folder <address> --file proposals); everything is recorded with your principal first. To edit a design yourself instead, use the editor\'s operations or write_file under a grant.', inputSchema: obj({ title: str('the proposal\'s title; its file is <title>.task.tsx'), readme: str('what the change does and why (Markdown)'), changes: { type: 'array', items: obj({ file: str('the file the change edits: an address, or a path relative to the folder'), text: str('the whole file as the change leaves it') }, ['file', 'text']), description: 'each file the change edits, with its new text' } }, ['title', 'changes']), principal: true },
    { name: 'design_diff', description: 'What changed in a design between two versions, in its own terms (docs/engineering.md § what changed between two versions): for a 3D document, the bodies added and removed, each body\'s mass, volume and size, the faces that moved (and how far along their normal), the parameters and features changed, the bill of materials\' cost; for a circuit, the parts added, removed and changed (their fields), the nets changed, the pins that moved to another net, the parts moved on the board and the copper per net. A version is the file at a git revision (from, default HEAD; to, default the file now), or another file (other: a sync conflict copy, an edited copy in a proposal). Answers the diff as JSON, its lines in words, and for a 3D document the faces a viewport paints.', inputSchema: obj({ file: str('the design: an address, or a path relative to the folder'), other: str('a second file to compare with (the version before)'), from: str('the git revision of the version before (default HEAD)'), to: str('the git revision of the version after (default: the file as it is now)') }, ['file']) },
    // Git in the repository the call's folder is in: the folder door's operations (./tools.mjs gitOperation), the same
    // set the platform's MCP has for a folder of a cloud home. A tool that changes the repository or its files needs a
    // files grant covering the repository's top folder, and is recorded with your principal before it runs.
    { name: 'git_status', description: 'The repository the folder is in: its branch (null on a detached commit), the commit checked out (head), and each changed file (path, staged, untracked). { repo: false } when the folder is in none; { repo: false, outside: true } when the repository starts above the drive (the drive does not change it).', inputSchema: obj({}) },
    { name: 'git_log', description: 'The commits of a branch (default: the one checked out), newest first: hash, author, date (the committer\'s, ISO in UTC), subject.', inputSchema: obj({ branch: str('a branch name') }) },
    { name: 'git_diff', description: 'A unified diff as text: every change against the last commit, one path\'s, or one commit\'s (as git show).', inputSchema: obj({ path: str('a path of the repository'), commit: str('a commit id (4 to 40 hex digits)') }) },
    { name: 'git_commit', description: 'Commit with a message: the paths named and nothing else, or, without paths, what is staged (every change when nothing is). Needs a files grant on the repository\'s folder.', inputSchema: obj({ message: str('the commit message'), paths: { type: 'array', items: { type: 'string' }, description: 'paths of the repository to commit' } }, ['message']) },
    { name: 'git_checkpoint', description: 'Every change of the working tree in one commit, its message made when none is given. Needs a files grant on the repository\'s folder.', inputSchema: obj({ message: str('a message (default: checkpoint · N files)') }) },
    { name: 'git_switch', description: 'Switch to a branch (git_create_branch makes one): the files become its. Refused (409, the paths named) while a tracked file has changed. Needs a files grant on the repository\'s folder.', inputSchema: obj({ name: str('the branch') }, ['name']) },
    { name: 'git_remotes', description: 'The repository\'s remotes: name, URL, and the secret-store account each acts as (or null).', inputSchema: obj({}) },
    { name: 'git_remote_remove', description: 'Remove a remote by name. Needs a files grant on the repository\'s folder.', inputSchema: obj({ name: str('the remote\'s name') }, ['name']) },
    { name: 'git_checkout', description: 'Check out a branch, or a commit (its id) as a detached HEAD: the files become that commit\'s. Refused (409, the paths named) while a tracked file has changed. Needs a files grant on the repository\'s folder.', inputSchema: obj({ rev: str('a branch name or a commit id') }, ['rev']) },
    { name: 'git_merge', description: 'Merge a branch into the one checked out. A conflict changes nothing and answers { ok: false, conflict: true, paths }. Needs a files grant on the repository\'s folder.', inputSchema: obj({ from: str('the branch to merge') }, ['from']) },
    { name: 'git_remote_add', description: 'Name a remote (a URL with no password in it). account (<service>/<account>, e.g. github/main) names the account of this host\'s secret store whose TOKEN a fetch, pull or push gives git for that one call; without it git uses the person\'s own credential helper or SSH agent. Needs a files grant on the repository\'s folder.', inputSchema: obj({ name: str('the remote\'s name (origin)'), url: str('https, ssh, git, file, user@host:path, or an absolute path'), account: str('<service>/<account> of the secret store') }, ['name', 'url']) },
    { name: 'git_fetch', description: 'Fetch a remote\'s branches into refs/remotes/<remote>/* (no branch here moves). Answers { remote, branches: [{ name, oid }] }. Needs a files grant on the repository\'s folder.', inputSchema: obj({ remote: str('the remote (default origin)') }) },
    { name: 'git_pull', description: 'Fetch, then merge the remote\'s branch (default: the one named as the branch checked out) into the branch checked out. A conflict changes nothing and names its paths. Needs a files grant on the repository\'s folder.', inputSchema: obj({ remote: str('the remote (default origin)'), branch: str('the remote\'s branch') }) },
    { name: 'git_push', description: 'Push a branch (default the one checked out) to the same name on a remote. A push that is not a fast-forward is refused (409: pull first) unless force. Needs a files grant on the repository\'s folder.', inputSchema: obj({ remote: str('the remote (default origin)'), branch: str('the branch'), force: { type: 'boolean', description: 'replace the remote\'s branch even when it has commits this one lacks' } }) },
    { name: 'git_fork', description: 'A fork is a repository the cloud makes for a folder of a cloud home (the platform\'s git_fork). A folder of this computer has none: add a remote and push to it instead.', inputSchema: obj({ to: str('the folder of the fork') }, ['to']) },
    { name: 'sim_trials', description: 'Run a robot experiment in simulation: a <name>.trials.json (the design it runs in by ref, of, the parameter sweep or sheet of settings, repeats, a seeded jitter, the duration and the success criterion, docs/formats.md § trials). Each trial is written as its own simulation run of that world, and the sweep as one run whose outcomes stream (runs/<sweep>/streams/outcomes@<this host>/records.jsonl) is the outcomes table: one record per trial (setting, parameters, success, score, its run), then one per setting (success rate, mean score). The runs go beside the world (or in the folder when the world\'s is read-only here) and need a files grant covering runs/ there (commandagi grant add --folder <address> --file runs); the principal is on every run. Simulated outcomes are never physical evidence.', inputSchema: obj({ path: str('the .trials.json: an address, an absolute path, or a path relative to the folder') }, ['path']), principal: true },
    { name: 'systems_check', description: 'What commandagi check says of a requirements file (<name>.req.tsx: its trace, each requirement verified, failed, unknown or untested with the evidence of each ref that verifies it), a system (<name>.system.tsx: each budget of mass, power, cost, heat or a radio link\'s margin summed from the parts\' data against its limit, with its largest contributors and what is missing) or an interface (<name>.interface.tsx: each side, a circuit, a 3D document or a firmware source, against the pins, holes, parameters and messages), docs/formats.md § requirements, budgets and interfaces. Refs are read in the file\'s drive. Read-only.', inputSchema: obj({ path: str('the file: an address, or a path relative to the folder') }, ['path']) },
    { name: 'study_check', description: 'What a study (<name>.study.tsx: a structural analysis of a part, docs/formats.md § studies) lacks before it can run, without solving it: units, the part, the material (a row of a materials table along the folder, and the Poisson ratio the study states), the mesh (three levels of quadratic tetrahedra), fixtures, loads and criteria, each a check record { id, status: pass | fail, detail }. A flow study (kind flow) is checked for its fluid, inlet, outlet, mesh levels and pressureDrop criteria. A study that names a region ({ inBox }) has its part built by the 3D kernel, so a region outside the part, or a fixture region that holds none of the faces it picks, fails here rather than after meshing; part says what was built (or why it could not be). Read-only.', inputSchema: obj({ path: str('the study: an address, or a path relative to the folder') }, ['path']) },
    { name: 'study_run', description: 'Run a study (<name>.study.tsx): its part is built and exported by the 3D kernel, each mesh level and load case is solved by the fea kernel on this computer (Gmsh and CalculiX; commandagi fea install), and the runs are written beside the study (one per level with the deck, results, field and log in evidence/, and one sweep run whose outcomes stream and evidence/checks.json hold every check and criterion). The checks are computed, never read from the solver: equilibrium and the residual from its forces, restraint, convergence over three levels (GCI), stress peaks at clamp, load and sharp inner edges excluded with their place. Returns the verdict (pass only when every check passed and every criterion holds on the finest level), the criteria and the failed checks. Needs a files grant covering runs/ in the study\'s folder (commandagi grant add --folder <address> --file runs). A flow study (kind flow) is solved by the flow kernel instead (OpenFOAM in a container, at each mesh level): the 3D kernel cuts the fluid body into inlet, outlet and walls (STL in the sweep\'s evidence/surfaces/), the case is in evidence/case/, and the credibility checks (mesh, residuals, mass balance, y+, GCI) and each pressureDrop criterion decide. A simulated result is never physical evidence.', inputSchema: obj({ path: str('the study: an address, or a path relative to the folder'), keep: { type: 'string', enum: ['all', 'finest', 'field'], description: 'the evidence files a structural sweep keeps: all (the default: every level\'s deck, results, field and log), finest (those of the finest level, and only the log of the coarser ones; their numbers stay in the outcomes stream) or field (the finest level\'s field, which the study mode draws, and every level\'s log: a few MB)' } }, ['path']), principal: true },
    { name: 'study_results', description: 'The newest sweep of a study: its verdict, each criterion (value on the finest level, limit, the values per level, where), every check, the material it used, the content ids of the study and part it ran on, and where each level\'s evidence is (job.inp, job.frd, field.json, ccx.log). quantity narrows the criteria to one quantity. Read-only.', inputSchema: obj({ path: str('the study: an address, or a path relative to the folder'), quantity: str('only the criteria of this quantity (vonMises.max, displacement.max, displacement.<x|y|z>.<max|min>)') }, ['path']) },
    { name: 'threed_articulate', principal: true, description: 'A photo of an object to a jointed 3D document (docs/engineering.md § a photo to jointed parts): image to 3D (fal, on your fal account) makes a mesh, unless mesh names one made already; a vision model (on your OpenRouter account) proposes the parts as boxes and their joints (revolute or prismatic, limits, requires, and the value each joint shows in the photo); each joint is kept only when its sweep passes on this computer\'s 3D design service; a deterministic fit search then moves each joint\'s hinge, axis and seen value within bounds of the model\'s where that holds more of the mesh, kept only when its sweep still passes; and the mesh is cut into the parts, each part\'s triangles a <meshBody> fixed on its box, so the mesh moves with the joints. Writes the .3d.tsx, its data files (<stem>.assets/) and the whole mesh (<stem>.glb) beside it, under your files grant, each write recorded with your principal. Answers the joints that work, the refused ones with why, the fit of the boxes to the mesh (each box\'s largest face the mesh fills, the share of the mesh outside every box, and what is wrong), what the fit search changed (search: changed, before), the turns and what it cost. Simulated geometry, not fabrication-ready CAD.', inputSchema: obj({ path: str('the photo (.jpg, .png, .webp): an address, or a path relative to the folder'), mesh: str('a GLB made from the photo already (fal is not called)'), out: str('the 3D document to write (default <photo stem>.3d.tsx beside the photo)'), model: str('the vision model on OpenRouter (default anthropic/claude-haiku-5.5)'), cap: { type: 'number', description: 'the most the pass may spend, USD (default 1); no provider call starts past it' }, source: str('where the photo comes from, for the file\'s header (a URL and its licence)') }, ['path']) },
    { name: 'mech_engineer', principal: true, description: 'A product\'s mechanical body from its proposal (docs/mech-engineer.md): a model agent (on your OpenRouter account) writes one 3D document in code, <stem>.3d.tsx, with its printed parts (each in its print pose under parts/), the bought parts it chose from the library, the board (a .pcb.tsx you name, or its envelope from the proposal), joints, fasteners, assembly steps and checks; deterministic gates judge it on this computer and every failure goes back to the model: the design\'s checks (interference, fasteners, printability on the printer, assembly, cost), every actuator swept through its range, every keep-out clear, every screw reachable at its step, the stall and drop loads by the fea kernel, each printed part sliced, and the maker API\'s instant price. Writes the folder\'s files and engineering.json (each gate\'s verdict, per printed part its STL, 3MF, G-code, time and filament, the masses, the bill of materials, the instant price, the open questions) under your files grant, each write recorded with your principal. Answers pass, the problems left, the price, the turns and what it cost.', inputSchema: obj({ path: str('the proposal (a JSON file of the maker API\'s Proposal): an address, or a path relative to the folder'), out: str('the folder the design is written into (default the proposal\'s folder)'), stem: str('the design\'s name: <stem>.3d.tsx (default the proposal\'s title)'), board: str('the board\'s .pcb.tsx, from the out folder'), model: str('the model on OpenRouter (default ' + MECH_MODEL + ')'), cap: { type: 'number', description: 'the most the model may cost, USD (default 25); no call starts past it' } }, ['path']) },
    { name: 'fab_slice', description: 'Slice a part for a printer on this computer (PrusaSlicer, the local slicer: commandagi slicer install): an STL, a 3D document in code (.3d.tsx, .3d.py, .3d.rs) tessellated by the 3D kernel, or a slicing setup (.slice.tsx), run as it declares (its mesh, profile, overrides and the printer of its unit; the arguments stand over it). A resin printer (process.print.technology "sla") gives PrusaSlicer\'s SL1 layer archive (<stem>.sl1) and its layers, resin (resinMl) and an estimate of the time. The printer is the one the device definition declares (process.print: its build volume, nozzle and slicer bundles; device is a ref from the file, or an address such as cloud://home/user-commandagi/global/devices/creality-ender3-v3-se/definition.tsx); without device, the slicer\'s default printer, the Ender-3 V3 SE, and the answer names it. Writes the G-code beside the file (<stem>.gcode, replaced when it is there) or to out, under your files grant, recorded with your principal. Returns the printer, the bundle and its machine profile, the estimated time (timeS), filament and support (grams), the slicer\'s warnings as codes (a dry run\'s DFM findings) and where it ran (ran.place: local, or cloud when kernels.slicer.place sends it to the platform). The G-code is unvalidated on a machine: sending it is a separate, granted act.', inputSchema: obj({ path: str('the mesh (.stl), the 3D document or the slicing setup (.slice.tsx): an address, or a path relative to the folder'), device: str('the printer\'s device definition: a ref from the file, or an address'), profile: { type: 'string', enum: ['fdm_pla_0.20_draft', 'fdm_pla_0.12_fine', 'fdm_petg_0.20', 'sla_resin_0.05'], description: 'the slicing profile (default fdm_pla_0.20_draft; a resin printer: sla_resin_0.05)' }, overrides: { type: 'object', description: 'over the profile: layerHeightMm, infillPct, nozzleTempC, bedTempC, perimeters, solidLayers, speedMmPerSec, supports, brim' }, out: str('where the G-code is written (default <stem>.gcode beside the file)') }, ['path']), principal: true },
    { name: 'validate_design', description: 'The validation planner on the folder (docs/formats.md § studies: the validation planner): which studies the design needs and what to do — complete (a study that cannot run as written), run, rerun (the study or its part changed since its newest sweep), revise (a failed study that names <revise parameter min max>), fix (what failed, where, and what would change it), draft (a part that will be made, or has a structural material, and no study checks it), current. With draft, run or revise it acts as allowed, in rounds: drafts are written beside their parts, studies run, and a revised parameter is set in the part\'s code (threed_set_parameter) and searched until the criteria hold or its bounds are spent, keeping the weakest value that passes. Returns the first plan, every action and the plan after. Acting needs a files grant covering the folder\'s runs/ and the files it writes.', inputSchema: obj({ draft: { type: 'boolean', description: 'write the drafted studies' }, run: { type: 'boolean', description: 'run the studies that never ran or are stale' }, revise: { type: 'boolean', description: 'revise parameters of failed studies that allow it' } }) },
    { name: 'vpn_status', description: 'The VPN on this computer (docs/vpn.md): the settings (vpn.exit: off, auto or an exit; vpn.scope: threads or host; vpn.failClosed; vpn.allowLan), this computer\'s node and its netmap (its peers and its exit), the exits the account may use, whether an agent thread here can run behind an exit, and what each platform\'s path has been verified to. When vpn.exit is set, each agent CLI turn on this host runs in its own network namespace whose only route is the exit. Choosing the exit is the person\'s act (settings, or commandagi vpn exit). Read-only.', inputSchema: obj() },
    { name: 'evaluate_code', description: 'Evaluate a code part headless (docs/formats.md § code nodes): a code file of the folder (.ts, .tsx, .js, .jsx with the CommandAGI SDK, tscircuit, JSCAD or replicad; .py with the Python SDK or in CadQuery style; .rs with the Rust SDK). A document is its code file (a schematic X.sch.tsx, a 3D part X.3d.tsx …); the code nodes it declares run too, each with its own inputs and the inputs of the call over them. It runs in this host\'s code sandbox (docs/code-sandbox.md: a process of its own with no network, no file writes, an empty environment, 10 s — 60 s for Python — and a memory bound) and returns, per run, the declared op graph (the IR; ir: false leaves it out) or, for a document in code that is not a graph (a workbook, a page, a company, an RFC, a case), the declared document with its format, a summary (node counts by type, terminals, each declared parameter with its default and the value it ran with), the file\'s content hash and what it printed. Each run says built: false and routed: false: nothing is built and nothing is routed, so a summary is what the file declared, not a check that the part can be made. A failed run says why. Evaluating writes nothing; with out, the result is written to that file of the folder under your files grant, as write_file writes (naming expect).', inputSchema: obj({ path: str('the code file in the folder'), inputs: { type: 'object', description: 'parameter values to run with (they override the file\'s defaults; every code node the file declares gets them too)' }, ir: { type: 'boolean', description: 'include each run\'s op graph (default true)' }, out: str('write the result (JSON) to this path of the folder, under your files grant'), expect: { type: ['string', 'null'], description: 'with out: the version of that file you read, or null to create it' } }, ['path']) },
    { name: 'run_host_code', description: 'Run a host code part of a 3D document (docs/code-sandbox.md § a host code part): a Python program of the folder, named by the document\'s <code source host={{ outputs }}> element, run by this host with the folder\'s own Python (its .venv or uv project), not in the sandbox. It needs your code grant naming a folder that holds the document, the program and every file it reads and writes (commandagi grant add --principal <you> --folder <address> --code python), and that grant must name every secret the program declares. The act is recorded with your principal before it runs. The program gets {inputs, outputDir} as JSON on stdin and writes each declared output under outputDir; the host writes the outputs into the folder at their paths. A run with the same program bytes, inputs and declared reads is answered from the cache (cached: true). Answers each output: a STEP file\'s text or a JSON file\'s value, with what the program printed.', inputSchema: obj({ document: str('the 3D document that names the code part: an address, or a path relative to the folder'), source: str('the program, relative to the document (as its <code source> says)'), inputs: { type: 'object', description: 'the values it runs with (its <code inputs>)' }, host: { type: 'object', description: 'its <code host>: { outputs: [paths], reads?: [paths], secrets?: [names], timeout?: seconds }' } }, ['document', 'source', 'host']), principal: true },
    // KiCad's libraries: declared once for every host (packages/domain/world/kicad-refs.js). Here the folder to copy into is a path.
    { name: KICAD_LIBRARY_TOOLS.find.name, description: KICAD_LIBRARY_TOOLS.find.description, inputSchema: obj({ ...KICAD_LIBRARY_TOOLS.find.properties }, [...KICAD_LIBRARY_TOOLS.find.required]) },
    { name: KICAD_LIBRARY_TOOLS.copy.name, principal: true, description: `${KICAD_LIBRARY_TOOLS.copy.description} Written under your files grant, recorded with your principal.`, inputSchema: obj({ ...KICAD_LIBRARY_TOOLS.copy.properties, into: str('the folder to copy into (the circuit\'s folder): an address, an absolute path, or a path relative to the folder; default the folder itself') }, [...KICAD_LIBRARY_TOOLS.copy.required]) },
    // The electronics engineer's tools (docs/eda-engineer.md): what its agent designs a board with, in its folder.
    { name: 'electronics_part', description: 'A KiCad land pattern as the SDK\'s Footprint literal for a circuit in code (docs/eda-engineer.md § the tools): every pad of KiCad\'s footprint (number, type, shape, place, size, layers, drill), each named by the symbol\'s pin of its number, its attributes and courtyard; the symbol\'s pins; the pins without a pad and the pads without a pin; the 3D models it names. A footprint whose courtyard is drawn round a keep-out (a module\'s antenna) gets its body\'s courtyard, and the drawn one comes back as keepout for the circuit to declare. Read-only.', inputSchema: obj({ symbol: str('the KiCad symbol, Library:Name (Regulator_Linear:AP2112K-3.3), or "-" for none'), footprint: str('the KiCad footprint, Library:Name (Package_TO_SOT_SMD:SOT-23-5)'), id: str('the name of the constant in the code it prints') }, ['footprint']) },
    { name: 'electronics_parts', description: 'JLCPCB\'s parts library (the library its assembly places from), searched by words or an MPN: each part\'s LCSC number, MPN, maker, package, library (basic, preferred: an extended part with no loading fee, or extended), stock, price breaks (USD) and datasheet. Read-only.', inputSchema: obj({ query: str('words or an MPN (AP2112K-3.3TRG1, "1uF 0402 X5R")'), limit: { type: 'number', description: 'at most this many (default 10, at most 50)' } }, ['query']) },
    { name: 'electronics_lcsc', description: 'One part of JLCPCB\'s parts library by its LCSC number (C25744): its MPN, maker, package, library, stock and price breaks, or found: false. Read-only.', inputSchema: obj({ lcsc: str('the LCSC number, C followed by digits') }, ['lcsc']) },
    { name: 'electronics_gate', description: 'The electronics engineer\'s gates on the folder\'s circuit (<Stem>.sch.tsx with its <Stem>.circuit.ts, proposal.json, decisions.json, envelope.json): the circuit runs; ERC; every proposal part built (attrs For), left off the board or refused, with a why; the power budget (each rail\'s load against its source\'s rating, the battery\'s life); the firmware\'s pin map with each GPIO\'s parts and role, reserved and strapping pins; every assembled part\'s LCSC number against JLCPCB\'s library (its MPN, stock for 100 boards); the board in its envelope. Answers verdict pass or fail and every finding. Read-only.', inputSchema: obj({ folder: str('the engineer\'s folder; default the folder of the call') }) },
    // The firmware step's gate (docs/firmware-engineer.md): what its agent checks the board's firmware with.
    { name: 'firmware_gate', description: 'The firmware gates on <folder>/firmware/ against the finished board in <folder> (its result.json): board.py is the board\'s pin map; every .py compiles with MicroPython\'s mpy-cross for the chip; pins are named only by board.py; a run of setup(), 50 passes of loop() and stop() against recording stand-ins of machine makes only the board\'s pins, none held, imports only the port\'s modules, and leaves every output at the board\'s rest level and every PWM off. Answers verdict pass or fail and every finding. Read-only.', inputSchema: obj({ folder: str('the board\'s folder (the firmware is its firmware/); default the folder of the call') }) },
    { name: 'electronics_finish', principal: true, description: 'The board from the folder\'s circuit once its gates pass (docs/eda-engineer.md § finish): started from the circuit (its constraints and fixed places), the layout loop (place, route, pour, repair), KiCad 10\'s DRC with schematic parity and ERC on the exported project, the fabrication set (Gerbers and drill zipped, JLCPCB\'s BOM and CPL, PCBWay\'s BOM), the 3D model (STEP, GLB) and renders, and our Gerbers read back by a viewer against KiCad\'s own plot. Writes <Stem>.pcb.tsx, <Stem>.pretty/, kicad/, fab/, renders/ and result.json in the folder: a files grant covering them, recorded with your principal. Answers the result record.', inputSchema: obj({ folder: str('the engineer\'s folder; default the folder of the call'), budgetMinutes: { type: 'number', description: 'the layout loop\'s budget in minutes (default 4)' }, improve: { type: 'boolean', description: 'keep laying out for the budget and keep the best attempt' } }) },
    { name: 'kicad_check', description: 'KiCad\'s own check of a circuit in code (docs/eda-authoring.md § KiCad\'s own check): the circuit exported to KiCad, then kicad-cli pcb drc with schematic parity (a board, .pcb.tsx) or kicad-cli sch erc (a schematic, .sch.tsx) on this computer. Each violation comes back with KiCad\'s rule, severity and words, and the part, pin, net or copper it is about with its code element\'s file and line. Refused by name when kicad-cli 8 or later is not installed here. Read-only: nothing is written beside the circuit.', inputSchema: obj({ path: str('the circuit: its board (.pcb.tsx, .pcb.py, .pcb.rs) or its schematic (.sch.*); an address, or a path relative to the folder') }, ['path']) },
    { name: 'read_file', description: 'Read one file: its text (or base64 when it is not UTF-8 text), its address and its version, which write_file takes as expect.', inputSchema: obj({ path: str('the file: an address, an absolute path, or a path relative to the folder') }, ['path']) },
    { name: 'list_panes', description: 'What is open in the commandagi window: tabs, their panes, what each shows, and which has focus.', inputSchema: obj(), ui: true },
    { name: 'open_file', description: 'Open a file of the folder in commandagi where the user will see it, optionally in a new split.', ...screenParams('file.open'), ui: true },
    { name: 'fly_to', description: 'Fly the camera of the 3D view the user has in front to a place (latDeg, lonDeg, optional heightM) or to a unit, robot or live track (subject). The view glides there and stops at a standoff, looking at it; the answer comes when it arrives, with the frame it shows as an image. With headingDeg (and optional pitchDeg and eyeM, the eye\'s height above the ground, 1.7 m when omitted) the place is a viewpoint: the eye stands there and looks that way, as a photographer stood.', ...screenParams('world.fly_to'), ui: true },
    { name: 'ride', description: 'Put the camera of the 3D view on a track (an aircraft, a vessel, a satellite or a ground vehicle, live or replayed, by its track id), a run\'s aircraft (<aircraft id>@<run id>), a robot or any unit, and keep it there as it moves: view chase (behind and above it), cockpit (at it, looking where it points) or orbit (circling it). The answer comes when the camera is at rest: the line on the screen (what is ridden, its mark, live, recorded or simulated, its source and the instant drawn), the ridden thing\'s place, and the frame the view shows, as an image. A ride on an extrapolated track says so for as long as it lasts. With free: true, hand the camera back to the user.', ...screenParams('world.ride'), ui: true },
    { name: 'replay_tracks', description: 'Replay a recorded track stream (vessels, aircraft, satellites or ground vehicles: a .jsonl file of source frames beside the open 3D document, e.g. NOAA\'s AIS archive slice) in the 3D view the user has in front, at an instant (at: ISO 8601 or unix ms; the recording\'s start when omitted). The user\'s time bar then moves it. The answer names the recording, its span and the instant drawn. With end: true the tracks return to real time.', ...screenParams('world.replay_tracks'), ui: true },
    { name: 'show_world', description: 'Show a world in the 3D view, optionally selecting one unit.', ...screenParams('world.show'), ui: true },
    { name: 'save_dashboard', description: 'Save the tab the user has in front in commandagi as a dashboard: a code file dashboards/<name>.dashboard.tsx in the focused pane\'s folder that reopens the tab\'s panes. Saving into one that is there writes the change into its code. With template, each file and world the tab shows becomes a parameter asked for when it opens.', ...screenParams('dashboard.save'), ui: true },
    // A thread is a run with a conversation (docs/worlds-and-runs.md): the agent joins the world's open run as agent:<name>.
    { name: 'thread_read', description: 'An open run (a thread is a run with a conversation): its id, who is in it now (units by channel, people, agents) and its conversation so far. run names a thread this host holds (run_start_thread answers its folder); of names a file whose run is open in the commandagi window.', inputSchema: obj({ run: str('the run\'s folder (<folder>/runs/<id>): an address, or a path relative to the folder'), of: str('or the file whose run is open in the commandagi window') }), ui: true },
    { name: 'thread_say', description: 'Say something in the conversation of an open run as the agent your credential proves: in the thread this host holds that run names (run_start_thread answers its folder), else in the run of the file of names that is open in the commandagi window (which starts a thread run there if none is open). The agent joins the run as a member. Saying never commands hardware.', inputSchema: obj({ run: str('the run\'s folder (<folder>/runs/<id>): an address, or a path relative to the folder'), of: str('or the file whose run is open in the commandagi window'), text: str('the message'), agent: str('optional; your own agent name (the one your credential proves), never another') }, ['text']), ui: true },
    // A thread's mounted tasks (docs/agents.md § the task loop): self-thread tools, on the thread the agent's turn runs in.
    // The platform's agent tools (api-worker routes/mcp/agents.ts), in its shapes, over this host's threads and the
    // agent files along the folder's search path (docs/agents.md § the doors of each surface).
    { name: 'list_agents', description: 'List agent harnesses (the CLI agents this host runs, such as Claude Code), each with its base instance, and the agents of the folder\'s search path (agents/<id>/agent.tsx) with their lineage: `harness`, `base` (the base instance the lineage starts from) and `parentId` (the agent it was forked from; null: the base).', inputSchema: obj() },
    { name: 'fork_agent', description: 'Fork an agent: a new agent on the parent\'s harness, written as agents/<id>/agent.tsx in the folder (its id is its name, lower case, words joined by -), under your files grant. `parent` is an agent\'s id along the folder\'s search path, or a base instance\'s id from list_agents (`claude-code`). The fork keeps the parent\'s harness; `model` may pick another model of it. The fork has no access and no grant: a standing grant names it.', inputSchema: obj({ parent: str('the parent: an agent\'s id or a base instance\'s id'), name: str('the fork\'s name (default: the parent\'s)'), instructions: str('the fork\'s instructions (its system prompt)'), model: str('another model of the parent\'s harness') }, ['parent']), principal: true },
    { name: 'seat_agent', description: 'Seat an agent in a thread of this host, as a `participant` (it works the thread when woken) or an `observer` (it reads only, and takes no turn or task). `threadId` is the thread\'s run address. You seat as yourself: a person, or an agent working in that thread; the seat is a line of the thread\'s members.jsonl that names you.', inputSchema: obj({ threadId: str('the thread: its run address (local://<host>/<drive>/…/runs/<id>)'), agentId: str('the agent: an agent\'s id along the thread\'s folder, or a CLI\'s word (claude, codex)'), role: { type: 'string', enum: ['participant', 'observer'] } }, ['threadId', 'agentId']), principal: true, thread: true },
    { name: 'unseat_agent', description: 'End an agent\'s membership of a thread of this host: its running turn there stops and its claims are let go. As yourself, as seat_agent.', inputSchema: obj({ threadId: str('the thread: its run address'), agentId: str('the agent\'s id') }, ['threadId', 'agentId']), principal: true, thread: true },
    { name: 'mount_tasks', description: 'Mount tasks to the thread your turn runs in, so you work through them: each turn starts with the mounted open tasks, and a turn that ends with open work is followed by one on the next task. Give one of task (a .task.tsx, or a task\'s id: the open file of that id at or under the folder), folder (the tasks at or under it) or project (a .project.tsx: the tasks that name it), as a path relative to the folder or a local:// address, each narrowed by a query (assignee, labels, status), or the query alone. The mount is a line of the thread\'s runs/<run>/mounts.tsx. Change a task only with task_update.', inputSchema: obj({ task: str('a .task.tsx'), folder: str('a folder of tasks'), project: str('a .project.tsx'), assignee: str('user:<id>, agent:<id>, or me (you)'), labels: { type: 'array', items: { type: 'string' }, description: 'tasks with any of these labels' }, status: { type: 'array', items: { type: 'string', enum: ['proposed', 'todo', 'doing', 'blocked', 'done', 'cancelled', 'declined'] }, description: 'only tasks in these statuses' }, label: { type: 'string', maxLength: 200, description: 'the mount\'s name in the thread (made from what it mounts when absent)' } }), principal: true, thread: true },
    { name: 'unmount_tasks', description: 'Take a mount off the thread your turn runs in, by its label (list_mounts names them). The tasks stay as they are.', inputSchema: obj({ label: str('the mount\'s label') }, ['label']), principal: true, thread: true },
    // A member's tests (./test-run.mjs): its CLI's own shell is denied in edit mode, so the host runs its test files.
    { name: 'run_tests', description: 'Run test files with the host\'s own `node --test` in the worktree your turn works, and answer what they printed and whether they passed. Name the files you wrote or changed, as paths relative to that worktree (a *.test.mjs, *.spec.ts file; at most 20 a call). It runs nothing else: no other command of a shell comes with it.', inputSchema: obj({ files: { type: 'array', items: { type: 'string' }, description: 'the test files, relative to the worktree your turn works' } }, ['files']), principal: true },
    { name: 'ask_question', description: 'Ask a question in a thread\'s conversation (docs/questions.md): in the thread your turn runs in, or the run you name. It is a record of the conversation that waits for an answer: options (each a label, or { label, meaning } when the label alone does not say), to (who should answer: person:<id>, agent:<id>, or role:supervisor, the supervisor your membership names; none: any person), task and project (the .task.tsx and .project.tsx it is about, as refs relative to the run folder or addresses), and what it points at (file, element). An agent of this computer it waits for is given a turn to answer it; a person sees it among the questions waiting for them. When it is answered, you are given a turn with the answer. Ask instead of guessing when a choice is someone else\'s.', inputSchema: obj({ text: str('the question, 1 to 1000 characters'), options: { type: 'array', items: {}, description: 'at most 9 choices: a label, or { label, meaning }' }, to: { type: 'array', items: { type: 'string' }, description: 'who should answer: person:<id>, agent:<id>, role:supervisor' }, task: str('the .task.tsx it is about'), project: str('the .project.tsx it is about'), file: str('a file it points at'), element: str('an element of that file it points at'), run: str('the run (<folder>/runs/<id>, an address) to ask in; default: the thread your turn runs in') }, ['text']), principal: true, thread: true },
    { name: 'list_questions', description: 'The questions that wait for your answer (or for another principal you name), across the runs of this computer (the folders of host.mounts, host.sync and questions.folders) and the thread your turn runs in, newest first: each with its run, id, words, options and their meanings, who asked, what it is about (task, project) and where it points. state: all also lists answered and withdrawn ones.', inputSchema: obj({ for: str('person:<id> or agent:<id>; default: you'), state: { type: 'string', enum: ['open', 'all'] }, task: str('only those about this task (an address)'), project: str('only those about this project (an address)') }), principal: true, thread: true },
    { name: 'answer_question', description: 'Answer a question of a run\'s conversation (list_questions gives its run and id): option, one of its options, and/or text, your words or why. Answer what you can answer yourself: the answer is a record of the conversation, your own act, from your principal; it closes the question, the person sees who answered and can answer over it, and the agent that asked it is given a turn with the answer. When it is a real decision of the owner (money, identity, accounts, legal, product direction), do not answer: give reassign: ["role:owner"] and say why in text.', inputSchema: obj({ run: str('the run (<folder>/runs/<id>, an address); default: the thread your turn runs in'), id: str('the question\'s id'), option: str('one of its options'), text: str('your words, or why'), reassign: { type: 'array', items: { type: 'string' }, description: 'instead of an answer: who decides it (role:owner, person:<id>, agent:<id>)' } }, ['id']), principal: true, thread: true },
    { name: 'withdraw_question', description: 'Take back a question you asked that is still open (it is no longer needed). The withdrawal is a record of the conversation.', inputSchema: obj({ run: str('the run (<folder>/runs/<id>, an address); default: the thread your turn runs in'), id: str('the question\'s id'), text: str('why, in a sentence') }, ['id']), principal: true, thread: true },
    { name: 'post_to_member', description: 'Post in a thread to one of its agent members, or to whoever holds one of its tasks (docs/agent-clis.md § posts to a member): a message of the thread\'s conversation, from your principal, that the member reads first at its next turn on the task (a running member never reads its task file again, so a correction goes here). now: true stops its running turn at a safe point (after a tool call in progress) and goes on in the same session with the post first. A task that is done, cancelled or declined is refused: nobody works it. run: the thread (<folder>/runs/<id>, an address); default: the thread your turn runs in.', inputSchema: obj({ run: str('the thread\'s run address; default: the thread your turn runs in'), task: str('the task: its id, file name or address (whoever holds it gets the post)'), member: str('or the member: its agent id or principal'), text: str('the post'), now: { type: 'boolean', description: 'interrupt the running turn at a safe point instead of waiting for the next turn' } }, ['text']), principal: true, thread: true },
    { name: 'list_mounts', description: 'The mounts of the thread your turn runs in (as its mounts.tsx says them), the tasks they cover now, and the task loop\'s state and reason.', inputSchema: obj(), principal: true, thread: true },
    { name: 'list_grants', description: 'The standing grants your principal holds on this computer: world, units, channels, verbs, expiry and who made each (grantedBy).', inputSchema: obj(), control: true },
    // API keys (./keys.mjs, docs/api-worker.md § keys as one act): a key goes into a file under your files grant, never into a result.
    { name: 'keys_create', description: 'Mint a CommandAGI API key and write it into an env file of the folder as VAR=value (the line replaced, else added; a new file is 0600), under your files grant on that file (commandagi grant add --file). The file must be one git ignores. for is me (the account of this host), user:<id> (an account the asking key\'s principal manages), agent:<id> or org:<id>; an org\'s key is a key of one of its service accounts (serviceAccount: its name; made, with role, when the org has none of that name). The result names the key\'s id and prefix, never the key: hand the file to the program that needs it. withKey (an env file and its variable, <file>[:<VAR>]) asks with a key you hold, of any principal, in place of this host\'s key: it is read under your files grant on that file, never answered, and judged by the platform as every key (never wider, never longer-lived than it). When the key that asks does not reach the act (an org\'s service account needs share), the person is asked (their notifications) and the call answers at once with state pending and the request: nothing waits. Once they approve it, from any device, call keys_create again with resume (the request) and the same into, var and withKey: the key goes into the file then. Recorded with your principal before the file is written.', inputSchema: obj({ for: str('me, agent:<id> or org:<id>'), serviceAccount: str('an org\'s service account, by name'), role: { type: 'string', enum: ['viewer', 'member', 'admin'], description: 'the role a new service account takes in the org (default viewer for a viewer key, else member)' }, scopes: { type: 'array', items: { type: 'string' }, description: 'what the key may do: viewer, operator, manager, or actions' }, required: { type: 'array', items: { type: 'string' }, description: 'the scopes the key is useless without, among scopes: when the person approves the act, they may uncheck the others, and the result names the scopes the key holds' }, expires: str('a date (2027-01-01) or an ISO time; none: the key does not expire'), drivePaths: { type: 'array', items: { type: 'string' }, description: 'folders of the Drive the key reaches, and nothing else of it (by their paths: global, hardware)' }, name: str('the key\'s name (default: the file and variable it is kept in)'), into: str('the env file: an address, an absolute path, or a path relative to the folder'), var: str('the variable (default COMMANDAGI_API_KEY)'), withKey: str('a key you hold that asks in place of this host\'s key: <file>[:<VAR>] (an env file under your files grant; VAR default COMMANDAGI_API_KEY)'), resume: str('a pending request (kar_…) to collect, with the key that asked; for, scopes and the rest are the request\'s') }, ['into']), principal: true },
    { name: 'keys_list', description: 'The API keys of me (this host\'s account), user:<id> (an account the asking key\'s principal manages), agent:<id> or org:<id> (each of its service accounts, or one by name): id, prefix, name, scopes, expiry, revoked. Never a secret.', inputSchema: obj({ for: str('me, user:<id>, agent:<id> or org:<id>'), serviceAccount: str('one service account of the org, by name') }), principal: true },
    { name: 'keys_revoke', description: 'Revoke one API key by its id (keys_list gives it). When this host\'s key does not reach it, the person is asked and the call answers at once with state pending and the request; once they approve it, call keys_revoke with resume (the request).', inputSchema: obj({ key: str('the key\'s id'), resume: str('a pending request (kar_…) to collect') }), principal: true },
    { name: 'keys_request_withdraw', description: 'Withdraw a key act request (kar_…) that a program asked and nobody has answered: the platform closes it as withdrawn, records your principal, and marks the person\'s notification read, so they get no prompt for it. The asking key, another key of its principal or a `*` key (the key-maker) may; any other key gets 404. withKey (an env file and its variable, <file>[:<VAR>]) withdraws with a key you hold in place of this host\'s key, read under your files grant on that file and never answered. A request already decided cannot be withdrawn (409).', inputSchema: obj({ request: str('the pending request (kar_…)'), withKey: str('a key you hold: <file>[:<VAR>]') }, ['request']), principal: true },
    { name: 'grant', description: 'Add a standing grant on this computer, for yourself (the default) or for another principal: a unit grant (world, and optionally units, channels, verbs), a files grant (folder + files: path prefixes in it), an outreach grant (folder + apps, perDay) or a market grant (folder + venues, symbols, maxQty, maxNotional, perDay). Give hours (or expires) to bound it in time, and a note that says why. The grant is recorded with your principal as grantedBy before it takes effect; the account sees it in its grants and may revoke it. A principal that holds no credential here gets one, returned once. Safety bounds still hold: the driver\'s limits, safing verbs, and a simulated run never reaches hardware.', inputSchema: obj({ principal: str('who the grant is for: agent:<name>, person:<name> or contract:<id>; default: you'), world: str('a world file (address, or a path relative to the folder)'), units: { type: 'array', items: { type: 'string' }, description: 'unit uids; default every unit' }, channels: { type: 'array', items: { type: 'string' }, description: 'channel ids; default every channel' }, verbs: { type: 'array', items: { type: 'string', enum: ['open', 'arm', 'run', 'send'] }, description: 'default every verb (stop is always allowed)' }, folder: str('the folder of a files, outreach or market grant'), files: { type: 'array', items: { type: 'string' }, description: 'path prefixes in the folder (. for all of it)' }, apps: { type: 'array', items: { type: 'string' }, description: 'connected app ids (outreach)' }, venues: { type: 'array', items: { type: 'string' }, description: 'venue ids (market)' }, symbols: { type: 'array', items: { type: 'string' } }, maxQty: { type: 'number' }, maxNotional: { type: 'number' }, perDay: { type: 'number' }, hours: { type: 'number', description: 'how long it lasts (at most a year); default: until revoked' }, expires: str('or an ISO time it ends'), note: str('why, in a sentence') }), control: true },
    { name: 'list_units', description: 'Units with channels in the worlds on this computer, or in one design (a .3d.tsx that places units) named by world, each with its reality (physical or simulation; a design\'s units are never real) and each channel with the driver that would bind it, whether it runs here, its connection fields, and the open channel sessions you may read.', inputSchema: obj({ world: str('only this world, or this design (<name>.3d.tsx)') }), control: true },
    { name: 'open_channel', description: 'Open (bind) one channel of one unit: connects its driver on this host and starts recording it into a session run of the world (beside it, or in the folder when the world\'s is read-only here), or joins the world\'s open run of the same reality. On a physical world say reality: physical (its hardware; needs a grant with verb open) or simulation (its twin: the simulator, no grant); a design takes only simulation (a .3d.tsx that places units: never real). Each run.json says its reality. Connection settings (address, API key) are kept in memory only. On a physical run you open the unit at the endpoint (host, port, serial path …) a person bound with their own open of it: name none and it is used, name another and the open is refused.', inputSchema: obj({ world: str('the world, or a design that places the unit (<name>.3d.tsx): its address, or a path relative to the folder'), reality: { type: 'string', enum: ['physical', 'simulation'], description: 'physical (real hardware) or simulation; required on a physical world' }, unit: str('unit uid'), channel: str('channel id'), config: { type: 'object', description: 'the driver\'s connection fields (see list_units); for a servo bus, path names a serial port of this computer, and this host then holds the bus itself (else the page that holds its port does)' }, proposal: str('the approved proposal this work acts under (its .task.tsx: an address, or a path relative to the folder); the run that starts names it, so its review sets the sketch beside what happened. Only a physical run names one. It adds no authority: your grants are checked on every action') }, ['world', 'unit', 'channel']), control: true },
    { name: 'arm', description: 'Arm an open session for motion/input under your standing grant (drivers with an arming gate). Arming lapses when idle; stop disarms. A terminal (shell channel) has no arming: your grant is enough to send input.', inputSchema: obj({ session: str('session id from open_channel') }, ['session']), control: true },
    { name: 'run_program', description: 'Run a program (G-code or the channel\'s program format) on an open session: the text itself, or a file path in the folder. Waits briefly, then returns while a long program keeps running; follow it with read_channel. wait: true answers when the program ends (at most 10 minutes).', inputSchema: obj({ session: str('session id'), program: str('program text'), path: str('or a program file in the folder'), wait: { type: 'boolean', description: 'answer when the program ends, not while it runs' } }, ['session']), control: true },
    { name: 'run_steps', description: 'Run steps in order across open sessions, each one after the one before it has ended, to coordinate units in one call (a CNC puts a pipette tip in a beaker, then a servo hub draws the plunger). A step is { session, program } (or { session, path }): a program run to its end, as run_program with wait; or { session, record }: one command, as send_command, answered when the device answers. Each step is checked and recorded as its own call is. The first step that fails stops the sequence (a refusal, an error, a reply with ok false, or a program still running after 10 minutes): the answer names it, and the steps after it are not sent. A reply never means a state was reached: read each channel back with read_channel.', inputSchema: obj({ steps: { type: 'array', maxItems: 400, items: { type: 'object' }, description: 'the steps, in order: { session, program | path } or { session, record }; an optional note names a step in the answer' } }, ['steps']), control: true },
    { name: 'send_command', description: 'Send one command record to an open session (the channel format\'s shape, e.g. { line } or { verb } for G-code, { verb: "goal", joints } or { verb: "goal", at: [x, y, z] (mm, the unit\'s frame), down?, gripper? } for a servo bus; an agent\'s goal answers when the joints read back at it, or says its state is unknown, { verb: "pause" } for a print server, { verb: "click", x, y } for input).', inputSchema: obj({ session: str('session id'), record: { type: 'object', description: 'one command record' } }, ['session', 'record']), control: true },
    { name: 'read_channel', description: 'What an open channel recorded since a seq: records (state, replies, commands with who sent them), status, arming and recent log lines. A terminal (shell channel) also answers output: what it printed from a byte offset, as plain text, and the offset to read from next.', inputSchema: obj({ session: str('session id'), after: { type: 'number', description: 'only records with a greater seq' }, limit: { type: 'number', description: 'at most this many (default 200)' }, from: { type: 'number', description: 'terminal output from this byte offset (default: the last 4 KB)' } }, ['session']), control: true },
    { name: 'stop', description: 'The safing action for an open session (feed hold, pause, disarm, cancel what is in flight). Always allowed on units you hold any grant on.', inputSchema: obj({ session: str('session id') }, ['session']), control: true },
    { name: 'stop_unit', description: 'Stop a unit: on every channel of it this host holds, in any session or thread (yours, a person\'s, another agent\'s), its first declared safing verb (a feed hold, rtl, a stop), else its driver\'s stop, each recorded with your principal before it is sent; then every agent\'s session on those channels ends (a live session, an open channel). Always allowed with any grant on the unit; it makes no grant. The answer says per channel what was sent: a reply is what the device said, never proof that it stopped; a lost link is state unknown.', inputSchema: obj({ world: str('the world: an address, or a path relative to the folder'), unit: str('the unit\'s uid') }, ['world', 'unit']), control: true },
    { name: 'unit_zeros', description: 'Re-zero a unit from its arm\'s pose (docs/devices.md § calibration): the arm is at a reference pose now (its home, or `reference`, held by a jig or its hard stops). Each joint of an open servo-bus session (held by this host or by the workbench page) is read and compared with the calibration its unit names as the file has it now, and a joint whose reading says a zero more than `bound` rad off is written as a re-zero PROPOSAL beside the calibration (a change proposal a person approves). Nothing is applied and nothing moves: the calibration file, and which file a unit names, change only by a person; an open channel takes approved zeros at its next command, recorded as an event of the run. A sensing action: it needs the grant that let you open the session (verb open); your principal is recorded in the stream before the proposal is written.', inputSchema: obj({ session: str('session id from open_channel, a servo bus'), reference: { type: 'object', description: 'the pose the arm is held at, as the chain\'s angles ({ <joint>: rad }); default: each joint at its declared home', additionalProperties: { type: 'number' } }, bound: { type: 'number', description: 'rad, more than 0: how far a joint\'s zero may be from the calibration\'s before a re-zero is proposed (default 0.02)' } }, ['session']), control: true },
    { name: 'request_frame', description: 'A frame now from an open camera channel, the same steps whoever holds it (this host, or the workbench page): one its device seals captures at once and seals it, and the answer is its seal ({ seq, hash }), checked against the stream\'s file; a simulated camera draws one (outcome captured: nothing seals it). A sensing action: the grant that let you open the channel covers it. The request is recorded in the unit\'s <channel>-req stream before it is sent, and so is the outcome (sealed; refused when nothing was captured or the seal it names is not in the file; unknown when the device did not answer in 15 s or its link was lost; nothing is retried). expedite: true also anchors the seal on chain at once (the platform pays that fee; a few an hour per account).', inputSchema: obj({ session: str('session id from open_channel'), expedite: { type: 'boolean', description: 'anchor the seal on chain now' } }, ['session']), control: true },
    // Computer use (docs/computer-use.md): a session open on a unit's computer channel (format computer-use, driver computer).
    { name: 'agent_constraints', description: 'Inspect or impose an immutable state machine on your device actions. Each state lists allowed { action, equals?, next? } rules; next advances only on a successful command, never on a prompt. Multiple machines intersect. Unknown outcomes block further input; safing stays allowed. A pending reservation clears only through reconcile, which only the account person may state.', inputSchema: obj({ machine: { type: 'object', description: '{name, initial, states: {state: [{action, equals?, next?}]}}' }, reconcile: { type: 'object', description: '{token, outcome: success|failure, evidence}: the account person\'s statement about a dispatch whose outcome was unknown' } }), control: true },
    { name: 'computer_screenshot', description: 'See a computer: a frame of its screen now, as an image, with its id and size. Coordinates for computer_act are pixels of the latest frame (0,0 top left, at most 1280 on the long edge); the host maps them to the screen. Needs the grant that opened the session (open), not arming.', inputSchema: obj({ session: str('session id from open_channel on a computer channel') }, ['session']), control: true },
    { name: 'computer_act', description: 'One input action on a computer (arm the session first, under your standing grant): click, double_click, triple_click, right_click or middle_click { x, y, mods? }, move { x, y }, drag { x, y, toX, toY, mods? }, mouse_down / mouse_up { x?, y?, button? } (a button held across actions, for a drag in steps; stop releases it), scroll { x?, y?, dx?, dy? } (wheel notches, dy > 0 down), key { key: "ctrl+l" | "enter" | "back" }, type { text } (at most 500 characters; "${env:NAME}" types a secret your grant names, and the records keep only the reference), wait { ms } — or act on what a window says about itself: elements lists the applications\' accessibility tree (each element\'s id, role, name, value, the actions it takes, whether it is disabled or not on the screen, a toggle\'s state, and its place in frame pixels), then press { element: "e-4" } or set_text { element: "e-5", text: "…" } on an element of that answer (grounding: Linux over AT-SPI; the driver refreshes the tree after each element action and retains ids only for the same observed control, and an action on a disabled control is refused by name, nothing sent). x, y are pixels of the latest frame; name its id as basis and the action is refused as stale (nothing sent) if the screen changed since. While a person has taken the computer over, input is refused as paused_by_person until they hand back; stop stays allowed. An input action may name `at`, an epoch-millisecond deadline at most 60 s ahead: the session keeps the timer and answers scheduled at once, records the command before the send, fires it once at the deadline, and answers that send as change unknown (observe the frame stream); a stop or close before the deadline cancels it and records the cancellation, and a computer whose driver cannot schedule refuses `at` by name. Recorded with your principal before it is sent, sent once, never retried. The answer says what changed (changed, the region in frame pixels, how long the screen took to settle) and shows the frame after it.', inputSchema: obj({ session: str('session id'), via: str('prefer this already-open browser/terminal session of the same unit, opened by your principal; its own grants and arming still apply'), choose: { type: 'object', required: ['goal'], additionalProperties: false, properties: { goal: { type: 'string', minLength: 1, maxLength: 4000 }, expect: computerActionSchemas().key.properties.expect }, description: 'Optional Jev choice among currently legal clickable controls. Uses typesafe-jev-1-13 on your configured model account; no free text generation. The selected click remains armed, granted and stale-checked.' }, action: COMPUTER_ACTION_SCHEMA, actions: { type: 'array', minItems: 1, maxItems: 64, items: COMPUTER_ACTION_SCHEMA, description: 'Prefer an available browser (CDP) channel for web pages or terminal channel for shells. Use observe for a text table first. Each input targets window (regex) or the window pinned by the first observation. expect checks focused/url/text/element/changed after settle. Text accepts a literal substring or /regex/i. Ordered script of actions instead of action. Stops on first failure; never retries. Each step is admitted and recorded separately.' }, mode: { type: 'string', enum: ['fast'], description: 'Plan 5 to 30 steps with per-action expect predicates and window targets. Stops on a miss with observed text. Fast mode for a bounded script; returns each change region and settle timing, with no screenshot unless requested.' }, screenshot: { type: 'boolean', description: 'include the final frame as an image. Fast mode defaults to false; otherwise true.' } }, ['session']), control: true },
    { name: 'computer_annotate', description: 'Draw on the computer\'s screen for the person there (a highlight, a label, an arrow, what you are about to click), when the overlay is on (settings computer.overlay, or the run\'s open_channel config overlay: "on"). The drawing is code: a .draw.tsx whose default export is a <drawing width={W} height={H}> (W×H the latest frame) of <layer>s with <rect>, <ellipse>, <polygon>, <path d>, <text> and <brush-stroke>, or its op graph. It never takes pixels. It is click-through and clears after ttlMs; no code and no drawing clears it.', inputSchema: obj({ session: str('session id'), code: str('the .draw.tsx source, e.g. export default () => (<drawing width={1280} height={720}><layer><rect x={400} y={300} w={200} h={60} fill="none" strokeColor="#ff2d55" strokeWidth={4} /></layer></drawing>)'), drawing: { type: 'object', description: 'or the op graph a <drawing> declares' }, ttlMs: { type: 'number', description: 'clear after this many ms (100 to 600000)' } }, ['session']), control: true },
    { name: 'close_channel', description: 'Close your use of a session. A session you opened, or one you are not connected to (under your grant on the unit), ends: a machine\'s channel sends its safing verb first, then the driver disconnects and its stream closes (the run closes when its last channel does). On a session another principal opened that you are connected to (a person\'s port in the page, another agent\'s machine), it lets go of your connection and the session stays open for the others. To let go of your own session and leave it running (a terminal, a desktop, a browser, a kernel), detach_session.', inputSchema: obj({ session: str('session id') }, ['session']), control: true },
    { name: 'list_sessions', description: 'The device sessions open on this host that you may read, of every kind (terminal, desktop, browser, kernel, a machine\'s channel): each one\'s session id, kind, home (host, or the page that holds its port), world, unit, channel, run, stream, state (opening, open, ending, ended) and who is connected to it (pages, panes, agents). A session belongs to the host: a terminal, a desktop, a browser and a kernel run on when everyone connected lets go, until an end; a machine\'s channel is safed and ends when its last connection lets go.', inputSchema: obj({}), control: true },
    { name: 'attach_session', description: 'Connect to an open session (list_sessions), as a person\'s pane does: the answer is your connection id and what it said so far (a terminal\'s output: text, base64 data and the byte offset to read from next; the recent records). Then act with send_command (a terminal: { verb: "input", data }) and read with read_channel { from }; what you send is recorded with your principal before it is sent, under your grant on the unit.', inputSchema: obj({ session: str('session id') }, ['session']), control: true },
    { name: 'detach_session', description: 'Let go of your connection to a session. A terminal, a desktop, a browser and a kernel run on (they move nothing) and nothing is sent to them. A machine\'s physical channel whose last connection this was is safed (its safing verb, recorded first) and ends.', inputSchema: obj({ connection: str('your connection id, from open_channel or attach_session') }, ['connection']), control: true },
    { name: 'plan_pick_place', description: 'Plan a pick (and a place) for a two-jaw gripper pointing down: the tool points, in metres, to come over a box at `at`, go down to it, close, and lift; with `place`, the points to carry it over the place and set it down. Pure geometry: it moves nothing. Read where the body is (its pose in the simulation or a camera), call this, then send each point to the arm\'s servo channel as a goal by tool point: send_command { verb: "goal", at: [x, y, z] in mm in the unit\'s frame (the world point less the unit\'s position, turned back by its rotation), down: true, gripper: "open" | "closed" }; the channel solves the joints with its own kinematics, gates them like any goal and refuses a point out of reach with the reason. Read back where the body is after each one.', inputSchema: obj({ at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'the centre of the body to pick, [x, y, z] in metres' }, half: { type: 'number', description: 'half the body\'s width in metres (default 0.0125)' }, clear: { type: 'number', description: 'how far above the body to come in (default 0.07 m)' }, axis: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'the axis the jaws close along (the tool\'s x axis, default [1, 0, 0])' }, place: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'the top centre of where to set it down, [x, y, z] in metres' } }, ['at']) },
    { name: 'follow_start', description: 'Start a follow policy the world declares (docs/follow.md): sim control (the physical unit follows its robot in the twin), teleop (it follows another physical arm) or replay (it follows a recorded run). This host sends the follower\'s goals as agent:policy-<id>, under a grant naming that principal on the follower, each recorded before it is sent and through the driver\'s gate. The follower\'s bus is held by this host and armed. Refused, with nothing sent, when a leader joint is further than divergence from the follower (no jump at the start). A divergence or a lost follower link stops it; a stale leader holds. Only one policy drives a follower.', inputSchema: obj({ world: str('the world: an address, or a path relative to the folder'), policy: str('the policy\'s id in the world\'s policies') }, ['world', 'policy']), control: true },
    { name: 'follow_stop', description: 'Stop a running follow policy: nothing more is sent, then its onStop (hold, or torque-off), recorded with the reason. Any grant on the follower is enough. Stop of the unit also stops it.', inputSchema: obj({ world: str('the world: an address, or a path relative to the folder'), policy: str('the policy\'s id') }, ['world', 'policy']), control: true },
    { name: 'follow_status', description: 'The world\'s follow policies and what each does on this host: [{ policy, state (idle, waiting, following, holding, stopped), direction, since, reason? }].', inputSchema: obj({ world: str('the world: an address, or a path relative to the folder') }, ['world']), control: true },
    // End-to-end agent-controls-real-robot tools (./robot-ops.mjs): plug-in connect, trajectories, fine-tuning, skill library, and automatic diagnosis.
    { name: 'robot_connect', description: 'Connect to a real or simulated robot channel in one step: optionally binds the physical endpoint, adds a time-bounded standing grant, opens the channel, and arms it. Preserves standing-grant checks, physical-vs-simulation separation, and record-before-send. Omit world/unit/channel to list supported real-robot hardware drivers.', inputSchema: obj({ world: str('world file (address or path relative to folder)'), unit: str('unit uid'), channel: str('channel id'), reality: { type: 'string', enum: ['physical', 'simulation'] }, endpoint: { type: 'object', description: 'optional hardware endpoint fields ({ host, port, url, path, ... })' }, config: { type: 'object', description: 'extra driver config fields' }, grantHours: { type: 'number', description: 'optional standing grant duration in hours (physical runs)' }, grantNote: str('note for the standing grant'), arm: { type: 'boolean', description: 'arm the session immediately after opening' } }), control: true },
    { name: 'robot_command', description: 'Send a high-level robot command (joint goal, Cartesian tool target in mm, gripper open/close, joint trajectory waypoints, or immediate safing stop) to an open robot session. Recorded before send.', inputSchema: obj({ session: str('open session id'), joints: { type: 'object', description: 'joint targets { <joint>: radians }' }, atMm: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Cartesian tool target [x, y, z] in mm in the unit frame' }, down: { type: 'boolean', description: 'keep gripper pointing down (default true)' }, gripper: { type: 'string', enum: ['open', 'closed'], description: 'gripper command' }, trajectory: { type: 'array', items: { type: 'object' }, description: 'planned trajectory waypoints [{ at, targets | to }]' }, stop: { type: 'boolean', description: 'send immediate safing stop' }, awaitGoal: { type: 'boolean', description: 'wait until joints reach goal (default true)' } }, ['session']), control: true },
    { name: 'robot_trajectory', description: 'Extract 3D end-effector and multi-joint trajectories from a recorded physical or simulated run, colored by velocity or error severity, with optional projection through calibrated camera intrinsics/extrinsics onto real camera image coordinates and optional digital-twin vs real-robot comparison (spatial deviation in mm and per-joint rad error).', inputSchema: obj({ run: str('run folder: address, absolute path, or path relative to folder'), compareRun: str('optional companion twin or real run folder to compare against'), robotId: str('robot id (auto-discovered if omitted)'), colorMode: { type: 'string', enum: ['velocity', 'error'] }, camera: { type: 'object', description: 'optional camera view/calibration for 2D real-image trajectory overlay' }, imageWidth: { type: 'number' }, imageHeight: { type: 'number' }, spatialThresholdMm: { type: 'number' }, jointThresholdRad: { type: 'number' } }, ['run']) },
    { name: 'robot_finetune', description: 'Rapidly fine-tune a robot policy from collected physical or digital-twin trajectory runs: filters/weights passing demonstrations (plus optional failure-contrastive samples), writes a dataset manifest and corpus, runs weighted ridge policy improvement, evaluates on held-out runs, and writes a versioned policy checkpoint and metrics report.', inputSchema: obj({ runsDir: str('folder containing recorded run directories'), runDirs: { type: 'array', items: { type: 'string' }, description: 'explicit list of run directories' }, outDir: str('output folder for datasets/ and policies/ (default: current folder)'), modelId: str('policy model id (default: robot-policy)'), beta: { type: 'number' }, ridge: { type: 'number' }, contrastive: { type: 'boolean', description: 'include negative contrastive weighting from failed runs' }, holdoutFraction: { type: 'number', description: 'fraction of runs held out for evaluation (default 0.2)' } }) },
    { name: 'robot_skill_promote', description: 'Promote passing recorded runs/trajectories or a fine-tuned policy checkpoint into a named, parameterized, versioned skill in the Robot Skill Library.', inputSchema: obj({ name: str('human-readable skill name'), id: str('optional lowercase slug id'), description: str('what the skill does'), runDirs: { type: 'array', items: { type: 'string' }, description: 'recorded run folders proving the skill' }, policyRef: str('optional fine-tuned policy checkpoint reference'), compatibleRobots: { type: 'array', items: { type: 'string' }, description: 'compatible robot names/refs' }, preconditions: { type: 'object' }, parameters: { type: 'array', items: { type: 'object' } }, tags: { type: 'array', items: { type: 'string' } }, skillsDir: str('library folder (default: skills/robot in current folder)') }, ['name']), principal: true },
    { name: 'robot_skill_list', description: 'Search and list reusable skills in the Robot Skill Library by robot compatibility, tag, execution kind, minimum pass rate, or query.', inputSchema: obj({ skillsDir: str('library folder (default: skills/robot in current folder)'), query: str('search keywords'), robot: str('filter by compatible robot'), tag: str('filter by tag'), minPassRate: { type: 'number' }, executionKind: { type: 'string', enum: ['trajectory', 'policy', 'composite'] }, allVersions: { type: 'boolean' } }) },
    { name: 'robot_skill_compose', description: 'Compose an ordered sequence of existing robot skills into a reusable composite skill with combined duration, pass-rate estimate, and intersected robot compatibility.', inputSchema: obj({ name: str('composite skill name'), id: str('optional slug id'), description: str('what the composite skill does'), steps: { type: 'array', items: { type: 'object' }, description: 'ordered steps [{ skillId, version?, args?, delayS? }]' }, compatibleRobots: { type: 'array', items: { type: 'string' } }, tags: { type: 'array', items: { type: 'string' } }, skillsDir: str('library folder (default: skills/robot in current folder)') }, ['name', 'steps']), principal: true },
    { name: 'robot_skill_replay', description: 'Generate a parameterized executable replay plan (waypoints/commands or policy calls) from a skill in the Robot Skill Library.', inputSchema: obj({ skillId: str('skill id'), version: { type: 'number' }, args: { type: 'object', description: 'parameter values' }, timeScale: { type: 'number', description: 'speed multiplier (> 0, default 1)' }, offsetM: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'optional world offset [dx, dy, dz] in metres' }, skillsDir: str('library folder (default: skills/robot in current folder)') }, ['skillId']) },
    { name: 'robot_diagnose', description: 'Automatically inspect a recorded physical or digital-twin run and pinpoint concrete failure modes (arm collisions/stalls, torque/current limit spikes, grasp slips/dropped payloads, joint limit/velocity/jerk violations, and twin-vs-real trajectory divergence) with exact timestamps, joint/body IDs, magnitudes, and root-cause summaries.', inputSchema: obj({ run: str('run folder: address, absolute path, or path relative to folder'), twinRun: str('optional digital twin run folder for twin-vs-real divergence checks'), robotId: str('robot id'), benchTopM: { type: 'number', description: 'optional bench top Z height in metres for table-strike checks' }, jointLimits: { type: 'object', description: 'optional per-joint { min, max, maxVelocity } map' }, torqueLimits: { type: 'object', description: 'optional per-joint max torque (Nm) map' }, writeReport: { type: 'boolean', description: 'write diagnosis.json inside the run folder' } }, ['run']) },
    { name: 'close_run', description: 'Close an open run this host holds (a thread from run_start_thread, a fork from run_fork that no channel is open in): its streams end, everyone in it leaves, its end is written, and the grants the thread made are revoked. Only a member of the run or the account\'s person closes it. A run with an open channel is refused: close its channels first (close_channel); a session run and a fork then close with their last channel.', inputSchema: obj({ run: str('the run\'s folder (<folder>/runs/<id>, as run_start_thread, run_fork or open_channel answer it): an address, or a path relative to the folder') }, ['run']), control: true },
    // Augury's forecast stream (docs/forecasts.md): a thread run's own `forecasts` strand, sealed as it is written.
    { name: 'forecast_commit', description: 'Commit a forecast into the forecast stream of a thread run this host holds (Augury, docs/forecasts.md): a probability p that a yes/no question resolves yes, with its resolution rule (what counts as yes, what as no, and who says), the latest time it resolves (closes), the records it rests on (basis, refs) and who made it (by, default you). The record is a note of the run\'s forecasts strand, and the strand is sealed before this answers, so the line is under a signed seal: committed before anyone knows the outcome. A forecast id already committed is not made again. Recorded with your principal. The seal\'s anchor is the platform\'s (a deployed worker): until it anchors the seal, the track record shows the forecast, and a resolved one reads unproven, never scored.', inputSchema: obj({ run: str('the thread run that holds the forecast stream: its folder (<folder>/runs/<id>), as run_start_thread answers: an address, or a path relative to the folder'), id: str('the forecast\'s id: lowercase words joined by hyphens'), question: str('the yes/no question'), rule: str('the resolution rule: what counts as yes, what as no, and the public source that says'), p: { type: 'number', description: 'the probability the question resolves yes, from 0.001 to 0.999 (nobody is certain)' }, closes: str('the latest time the question resolves (ISO)'), basis: { type: 'array', items: { type: 'string' }, description: 'the records the forecast rests on (refs)' }, by: str('who made the forecast (default: your principal)'), check: { type: 'object', description: 'the rule as a program resolves it: at closes, read source (an https URL that answers JSON), take the value at read (a JSON pointer, RFC 6901, e.g. /data/0/value) and compare it with value by op; true is yes, false is no (docs/forecasts.md § a check)', properties: { source: { type: 'string' }, read: { type: 'string' }, op: { type: 'string', enum: ['<', '<=', '>', '>=', '==', '!='] }, value: { type: ['number', 'string', 'boolean'] } }, required: ['source', 'read', 'op', 'value'] } }, ['run', 'id', 'question', 'rule', 'p', 'closes']), control: true },
    { name: 'forecast_resolve', description: 'Resolve a forecast of the run\'s forecast stream (docs/forecasts.md): the result (yes, no, or void when the question cannot resolve), the time it was known (at), and the records that show it (basis, refs). The outcome is a note of the same strand, after the forecast\'s line. A forecast with an outcome is never resolved twice, and one that is not committed is not resolved. Recorded with your principal.', inputSchema: obj({ run: str('the thread run that holds the forecast stream: its folder, as run_start_thread answers'), forecast: str('the forecast\'s id'), result: { type: 'string', enum: ['yes', 'no', 'void'], description: 'what the question resolved to' }, at: str('when the result was known (ISO; default: now)'), basis: { type: 'array', items: { type: 'string' }, description: 'the records that show the result (refs)' } }, ['run', 'forecast', 'result']), control: true },
    { name: 'forecast_track', description: 'The track record of a run\'s forecast stream (docs/forecasts.md), read back with its seals: every forecast with its standing (open, void, scored, or unproven with its reason), the stream\'s problems, and the scores over the scored ones (Brier, log loss, the 0.25 baseline, the calibration table). No anchor time is read here (the anchors are the platform\'s, a deployed worker), so a resolved forecast reads unproven until the platform anchors its seal: the track says so, it never scores what it cannot prove.', inputSchema: obj({ run: str('the thread run that holds the forecast stream: its folder, as run_start_thread answers') }, ['run']), control: true },
    { name: 'testplan_check', description: 'What a test plan (<name>.testplan.tsx: steps that command and read one unit\'s channels or an instrument\'s, with limits and the requirements each verifies; docs/testplans.md) lacks before it can run on a unit, without running it: each a check record { id, status: pass | fail, detail }.', inputSchema: obj({ plan: str('the test plan: an address, or a path relative to the folder'), world: str('the world that holds the unit'), unit: str('the uid of the unit under test') }, ['plan', 'world', 'unit']), control: true },
    { name: 'testplan_run', description: 'Run a test plan on one serial-numbered unit: a recipe run of its world (run.json testplan names the plan) of the reality you say (physical: its hardware, under your grants; simulation: its simulators). Each step\'s command goes through the unit\'s channel as send_command does (your grant checked, recorded with your principal before it is sent); its reading is the newest state the channel reports after it, judged against the step\'s limits (pass, fail, or unknown when it did not come). Results are records of the run\'s results stream, sealed by this host: signed records of that serial. A step whose command fails stops the plan: the steps after it are unknown, and nothing is retried. A simulated result is never physical evidence.', inputSchema: obj({ plan: str('the test plan'), world: str('the world that holds the unit'), unit: str('the uid of the unit under test'), reality: { type: 'string', enum: ['physical', 'simulation'], description: 'physical or simulation; required on a physical world' } }, ['plan', 'world', 'unit']), control: true },
    { name: 'testplan_history', description: 'The test results of every unit in a folder and below it, by serial: each run of a test plan with its verdict and steps, oldest first, physical and simulated apart (keys <reality>:<serial>); and for each requirement a step verifies, the newest result per serial and reality. Read-only.', inputSchema: obj({ folder: str('the folder (default: the call\'s)'), serial: str('only this serial') }, []), control: true },
    { name: 'rollout_check', description: 'What a firmware rollout (<name>.rollout.tsx) and its release (<name>.firmware.tsx: image, SHA-256, SBOM, device, supported hardware revisions) lack, the units it would update (each with why not, when it may not take the release) and its stages (the canary, then each wave), without sending anything (docs/firmware-updates.md).', inputSchema: obj({ rollout: str('the rollout: an address, or a path relative to the folder') }, ['rollout']), control: true },
    { name: 'rollout_start', description: 'Start a rollout: a recipe run of its world (run.json rollout names it) of the reality you say. It checks the image against the release\'s digest and the SBOM, plans the waves, offers the image to the units\' drivers, and asks each unit what runs now (a report command on its firmware channel, recorded with your principal before it is sent; unknown until the unit says). It updates nothing: rollout_advance runs each wave.', inputSchema: obj({ rollout: str('the rollout'), reality: { type: 'string', enum: ['physical', 'simulation'], description: 'physical or simulation; required on a physical world' } }, ['rollout']), control: true },
    { name: 'rollout_advance', description: 'Run the next wave of a rollout under way: an update command to each of its units that does not run the release (under your grant, recorded first), then wait for the unit to report the release\'s digest, then its health checks. Any unit that does not end up running the release and healthy halts the rollout: no later wave runs in that run. Nothing is retried for you.', inputSchema: obj({ run: str('the rollout\'s run (<world folder>/runs/<id>), as rollout_start answers it') }, ['run']), control: true },
    { name: 'rollout_retry', description: 'Your decision to send one unit of a rollout the update again: a new command, recorded with your principal and the seq of the one before (retryOf). It does not resume a halted rollout.', inputSchema: obj({ run: str('the rollout\'s run'), unit: str('the unit\'s uid') }, ['run', 'unit']), control: true },
    { name: 'rollout_rollback', description: 'Boot the image each named unit ran before the rollout: a rollback command each, recorded with your principal before it is sent; what runs after is what the unit says.', inputSchema: obj({ run: str('the rollout\'s run'), units: { type: 'array', items: { type: 'string' }, description: 'the uids to roll back' } }, ['run', 'units']), control: true },
    { name: 'rollout_status', description: 'Where a rollout under way stands: its phase (planned, running, halted, done), its stages, each unit\'s status and what it runs, the health checks and why it halted. Read-only.', inputSchema: obj({ run: str('the rollout\'s run') }, ['run']), control: true },
    { name: 'rollout_close', description: 'End a rollout under way: its channels close, its image is no longer offered, its run ends. Only a member of its run or the account\'s person ends it. A halted rollout stays halted in its records.', inputSchema: obj({ run: str('the rollout\'s run') }, ['run']), control: true },
    { name: 'list_hosts', description: 'The device network: this host (its id and name, whether it is reachable through the relay) and the hosts it is paired with (whether pairing is complete, and whether each has a route on the account now). Reach a paired host with host_call.', inputSchema: obj(), control: true },
    { name: 'host_call', description: 'Call a paired host through the relay, as you: every call carries an account credential the platform signs for you, for that one host, in exchange for your own credential (never the person\'s); reading needs a grant there naming you. Reading: hello, tree { folder? } (its worlds, units, channels and what they are recording now along the search path of folder, an address on that host; without one, the folder its person focused last), list (the files of one of its drives (the drives hello names)), read { path, offset?, length? } (≤ 1 MB a call). Channel sessions there — open { world, reality, unit, channel, config? } (reality: physical or simulation, said on a physical world), arm / run { program | path } / send { record } / stop / close / read_channel { session, after?, from? } — act only where THAT host\'s standing grants name you; they are recorded on that host with you as by. Nothing is retried: a failed call means what the other host did is unknown.', inputSchema: obj({ host: str('the paired host id (list_hosts)'), method: { type: 'string', enum: HOST_CALL_METHODS }, args: { type: 'object', description: 'the method\'s arguments' } }, ['host', 'method']), control: true },
    // Web search (docs/search.md): reads only; the folder's settings choose the providers.
    ...WEB_TOOLS.map(t => ({ ...t, inputSchema: structuredClone(t.inputSchema) })),
    ...SYSTEM_ONE_TOOLS.map(t => ({ ...t, inputSchema: structuredClone(t.inputSchema) })),
    structuredClone(FILE_SEARCH_TOOL),
    // PDFs (./pdf.mjs): read and see without a principal; every write is write_file's.
    ...PDF_TOOLS.map(t => ({ ...t, inputSchema: structuredClone(t.inputSchema) })),
    ...G1_TOOLS.map(t => ({ ...t, inputSchema: structuredClone(t.inputSchema) })),
    // Character art (./character-art.mjs): a picture, a stream's frame or a model as text; reads only.
    structuredClone(CHARACTER_ART_TOOL),
    // Talent marketplace & company hiring bridge (domain/world/talent-operations.js).
    ...TALENT_MCP_TOOLS.map(({ operationId: _opId, ...t }) => ({ ...t, inputSchema: structuredClone(t.inputSchema) })),
    // Fleet orchestrator (./fleet-cli.mjs): ComputaCo computatrums, cloud environments, and local/paired hosts.
    { name: 'fleet_list', description: 'List unified fleet inventory: registered computers/phones (computatrum:<id>), cloud environments (env:<id>), and local/paired CommandAGI hosts (host:local). Read-only.', inputSchema: obj({ kind: { type: 'string', enum: ['computatrum', 'env', 'host'], description: 'optional filter by target kind' } }) },
    { name: 'fleet_prompt', description: 'Send a message/task to a fleet target (computatrum:<id>, env:<id>, or env:<id>/<agent>), optionally switching its harness and waiting for completion.', inputSchema: obj({ target: str('target address: computatrum:<id>, env:<id>, or env:<id>/<agent>'), message: str('message or task to send'), wait: { type: 'boolean', description: 'wait until the target reaches a terminal state or timeout' }, timeout: { type: 'number', description: 'timeout in seconds when wait is true (default 120)' }, harness: str('optional agent harness name to select before sending') }, ['target', 'message']), principal: true },
    { name: 'fleet_screen', description: 'Capture a target screen image (computatrum:<id>, env:<id>, or env:<id>/<agent>). Returns metadata text plus an MCP image block when binary/base64 image data is returned. Read-only.', inputSchema: obj({ target: str('target address: computatrum:<id>, env:<id>, or env:<id>/<agent>') }, ['target']) },
    { name: 'fleet_reply', description: 'Resolve a waiting prompt or approval request on a fleet target (computatrum:<id>, env:<id>, or env:<id>/<agent>).', inputSchema: obj({ target: str('target address: computatrum:<id>, env:<id>, or env:<id>/<agent>'), answer: str('answer text to send'), request: str('optional waiting request id (for computatrum targets; defaults to current waitingRequest)'), approved: { type: 'boolean', description: 'optional approval decision (default true for computatrum targets)' } }, ['target', 'answer']), principal: true },
    { name: 'fleet_stop', description: 'Safing stop: halt a running agent or command on a fleet target (computatrum:<id>, env:<id>, or env:<id>/<agent>).', inputSchema: obj({ target: str('target address: computatrum:<id>, env:<id>, or env:<id>/<agent>') }, ['target']), principal: true },
    { name: 'fleet_env_list', description: 'List cloud environments available via the fleet orchestrator. Read-only.', inputSchema: obj() },
    { name: 'fleet_env_boot', description: 'Boot a new cloud environment from a template.', inputSchema: obj({ template: str('environment template id or name'), name: str('optional display name for the environment'), place: str('optional placement region/location') }, ['template']), principal: true },
    { name: 'fleet_env_fork', description: 'Fork an existing cloud environment.', inputSchema: obj({ id: str('source environment id'), name: str('optional name for the forked environment') }, ['id']), principal: true },
    { name: 'fleet_env_rm', description: 'Remove (delete) a cloud environment.', inputSchema: obj({ id: str('environment id to remove') }, ['id']), principal: true },
    { name: 'fleet_harnesses', description: 'List available fleet agent harnesses. Read-only.', inputSchema: obj() },
    // Universal call presence (./fleet-cli.mjs `call join|leave|status`).
    { name: 'fleet_call_join', description: 'Dispatch a fleet target (computatrum:<id>, env:<id>, or env:<id>/<agent>) to join an audio/video or PSTN call via virtual devices.', inputSchema: obj({ target: str('target address: computatrum:<id>, env:<id>, or env:<id>/<agent>'), destination: str('call URL, URI scheme, or E.164 phone number'), brief: str('optional instructions for what the agent should do on the call'), audioDevice: str('optional virtual audio input/output device name'), videoDevice: str('optional virtual video/camera device name'), record: { type: 'boolean', description: 'record and transcribe the call (requires disclosure)' }, maxSeconds: { type: 'integer', minimum: 1, description: 'optional maximum call duration in seconds' }, platform: { type: 'string', enum: ['pstn', 'webrtc', 'meet', 'zoom', 'teams', 'whatsapp', 'discord', 'facetime'], description: 'optional explicit call platform (auto-detected from destination when omitted)' }, runId: str('optional CommandAGI run id to associate with transcript records'), threadId: str('optional CommandAGI thread id to associate with the call'), wait: { type: 'boolean', description: 'wait until the target reaches a terminal state or timeout' }, harness: str('optional agent harness name to select before joining') }, ['target', 'destination']), principal: true },
    { name: 'fleet_call_leave', description: 'Gracefully leave/hang up an active call on a fleet target (computatrum:<id>, env:<id>, or env:<id>/<agent>) and stop the target.', inputSchema: obj({ target: str('target address: computatrum:<id>, env:<id>, or env:<id>/<agent>') }, ['target']), principal: true },
    { name: 'fleet_call_status', description: 'Inspect active call/target status on a fleet target (computatrum:<id>, env:<id>, or env:<id>/<agent>). Read-only.', inputSchema: obj({ target: str('target address: computatrum:<id>, env:<id>, or env:<id>/<agent>') }, ['target']) },
    // Identity-bound persistent profiles (./profiles.mjs): Drive-backed profiles/<slug>.profile.json records.
    { name: 'profile_list', description: 'List and validate all identity-bound profiles under <driveDir>/profiles/*.profile.json. Read-only.', inputSchema: obj({ driveDir: str('optional Drive directory path or address containing profiles/ (defaults to the current folder)') }) },
    { name: 'profile_read', description: 'Read and validate a single identity-bound profile (<driveDir>/profiles/<id>.profile.json). Read-only.', inputSchema: obj({ id: str('profile id (slug)'), driveDir: str('optional Drive directory path or address containing profiles/ (defaults to the current folder)') }, ['id']) },
    { name: 'profile_write', description: 'Validate (rejecting plaintext secrets) and atomically write an identity-bound profile to <driveDir>/profiles/<id>.profile.json.', inputSchema: obj({ profile: { type: 'object', description: 'identity-bound profile object (secret keys may only hold ${secret:NAME} or ${env:NAME} references; totpSecretRef requires ${secret:NAME})' }, driveDir: str('optional Drive directory path or address containing profiles/ (defaults to the current folder)') }, ['profile']), principal: true },
    { name: 'profile_open', description: 'Load a validated identity-bound profile, build its deterministic launch prompt, and dispatch a task to its bound fleet target.', inputSchema: obj({ id: str('profile id (slug)'), task: str('task instructions to send to the bound fleet target'), wait: { type: 'boolean', description: 'wait until the target reaches a terminal state or timeout' }, harness: str('optional agent harness name to select before sending'), driveDir: str('optional Drive directory path or address containing profiles/ (defaults to the current folder)') }, ['id', 'task']), principal: true },
    // Drive-backed reusable playbooks (./playbooks.mjs): <driveDir>/skills/<name>/SKILL.md.
    { name: 'playbook_list', description: 'List reusable playbooks under <driveDir>/skills/*/SKILL.md and detect executable entrypoints. Read-only.', inputSchema: obj({ driveDir: str('optional Drive directory path or address containing skills/ (defaults to the current folder)') }) },
    { name: 'playbook_read', description: 'Read a single playbook (<driveDir>/skills/<name>/SKILL.md) with metadata and detected entrypoint. Read-only.', inputSchema: obj({ name: str('playbook name (slug)'), driveDir: str('optional Drive directory path or address containing skills/ (defaults to the current folder)') }, ['name']) },
    { name: 'playbook_run', description: 'Execute a playbook entrypoint (run.mjs, run.py, or run.sh) inside the bounded code-mode sandbox with automatic secret redaction and audit logging.', inputSchema: obj({ name: str('playbook name (slug)'), args: { type: 'object', description: 'optional JSON arguments passed to the playbook via PLAYBOOK_ARGS_JSON' }, timeoutMs: { type: 'number', description: 'optional execution timeout in ms (1000-300000)' }, driveDir: str('optional Drive directory path or address containing skills/ (defaults to the current folder)') }, ['name']), principal: true },
    // Autonomous business runtime pulse (./pulse-cli.mjs).
    { name: 'business_pulse', description: 'Evaluate the unified autonomous business pulse from Drive objectives, allowances, profiles, playbooks, and optional runtime snapshots. Read-only.', inputSchema: obj({ driveDir: str('optional Drive directory path or address (defaults to the current folder)'), threads: { type: 'array', items: { type: 'object' }, description: 'optional thread runtime state entries for stagnation and stale-running checks' }, spendByAllowance: { type: 'object', description: 'optional map of allowance id to spent USD' }, agentEconomics: { type: 'array', items: { type: 'object' }, description: 'optional agent/initiative economics entries for factor ranking and sink alerts' } }) },
    // Cooperative GPU lease board (./gpu-leases.mjs + ./host-telemetry.mjs) and perishable-first capacity planning.
    { name: 'gpu_lease_list', description: 'List active and expired cooperative GPU leases on this host, cross-referenced with live host telemetry for stuck/idle GPU jobs. Read-only.', inputSchema: obj({ stuckMs: { type: 'number', minimum: 0, description: 'optional idle duration threshold in ms for stuck GPU job detection (default 600000)' }, maxIdleUtilPercent: { type: 'number', minimum: 0, description: 'optional GPU utilization percent threshold considered idle (default 2)' }, minMemoryMiB: { type: 'number', minimum: 0, description: 'optional VRAM threshold in MiB for unleased idle GPU detection (default 512)' } }) },
    { name: 'gpu_lease_acquire', description: 'Acquire a cooperative lease on a GPU index, or renew it in place when already held by the same owner and jobId.', inputSchema: obj({ gpuIndex: { type: 'integer', minimum: 0, description: 'zero-based GPU index to lease' }, owner: str('lease owner identifier'), jobId: { type: ['string', 'null'], description: 'optional job identifier bound to the lease' }, purpose: str('optional short description of why the GPU is leased'), ttlMs: { type: 'number', exclusiveMinimum: 0, description: 'optional lease TTL in milliseconds (default 1800000)' } }, ['gpuIndex', 'owner']), principal: true },
    { name: 'gpu_lease_release', description: 'Release a cooperative GPU lease on a GPU index. Idempotent when absent or expired; refuses if held by a different live owner/jobId.', inputSchema: obj({ gpuIndex: { type: 'integer', minimum: 0, description: 'zero-based GPU index to release' }, owner: str('lease owner identifier (must match the live holder)'), jobId: { type: ['string', 'null'], description: 'optional job identifier bound to the lease' } }, ['gpuIndex', 'owner']), principal: true },
    { name: 'capacity_plan', description: 'Compute a perishable-first capacity dispatch plan using either a 4-tier org spec (planFourTierDispatch) or a single task spec (selectCapacityPool). Read-only.', inputSchema: obj({ org: { type: 'object', description: 'optional 4-tier org spec ({ portfolioCoordinator, lanes }) to plan via planFourTierDispatch' }, task: { type: 'object', description: 'optional single task spec ({ kind, minCapability, requiredTags, estimatedUnits, verifiedOutcomes }) to route via selectCapacityPool when org is omitted' }, pools: { type: 'array', items: { type: 'object' }, description: 'capacity pools to evaluate (perishable subscriptions/owned hardware and marginal pay-per-token/on-demand pools)' }, remainingGrantUsd: { type: 'number', minimum: 0, description: 'optional remaining marginal cash grant budget in USD' }, reserveMarginalForCritical: { type: 'boolean', description: 'for 4-tier org planning: reserve marginal cash pools for critical-path work (default true)' } }, ['pools']) },
    // Unified llm_inference runtime broker (./inference-broker.mjs).
    { name: 'workload_list', description: 'List all registered llm_inference workloads on this host with capacityClass and sanitized endpoint metadata. Read-only.', inputSchema: obj() },
    { name: 'workload_register', description: 'Validate and register an llm_inference workload on this host. Refuses plaintext secrets (use ${secret:NAME} or secretRef) and insecure non-localhost HTTP endpoints. When reserveGpuIndex is set, reserves that GPU slot via the cooperative GPU lease board and fails cleanly on gpu_lease_conflict.', inputSchema: obj({ workload: { type: 'object', description: 'llm_inference workload specification (id, backend, model, endpoint?, engine?, hostId?, sshTarget?, gpuCount?, reserveGpuIndex?, leaseTtlMs?, maxConcurrency?, capacityClass?, billing?, reserved?, owned?, marginalUsdPerMtok?, healthy?, tags?, secretRef?, headers?)' } }, ['workload']), principal: true },
    { name: 'workload_remove', description: 'Idempotently remove a registered llm_inference workload by id and release any GPU lease reserved for it.', inputSchema: obj({ id: str('registered workload id to remove') }, ['id']), principal: true },
    { name: 'workload_probe', description: 'Probe a registered llm_inference workload OpenAI-compatible <endpoint>/models URL with strict timeout, redirect rejection, bounded reads, and edge-only ${secret:NAME} resolution. Read-only; requires a verified principal when the workload has a secretRef.', inputSchema: obj({ id: str('registered workload id to probe'), timeoutMs: { type: 'number', exclusiveMinimum: 0, maximum: 60000, description: 'optional probe timeout in ms (default 5000, max 60000)' } }, ['id']) },
    { name: 'workload_runtimes', description: 'Probe host availability of standard inference runtimes (vllm, sglang, mlx, llama.cpp, ollama) and report ready, installable, or unsupported status. Read-only.', inputSchema: obj() },
    // Secret-safe credential discovery and operator request tools (never return or store plaintext values).
    { name: 'credentials_list', description: 'List available inference secret names (COMMANDAGI_INFERENCE_* keys from env vars and optional configured secretsFile) with scope and configured status. Never returns plaintext secret values. Read-only.', inputSchema: obj() },
    { name: 'credentials_request', description: 'File a structured operator request for a missing or ungranted secret name. Persists atomically to <userDir>/credential-requests.jsonl and audits to writes.jsonl. Never accepts or stores plaintext secret values.', inputSchema: obj({ name: str('secret reference name to request (uppercase letters, digits, underscores, e.g. COMMANDAGI_INFERENCE_PROVIDER_KEY)'), scope: str('credential scope (e.g. inference)'), reason: str('short explanation of why the credential is needed'), targetHost: str('optional target host id or hostname where the credential is needed') }, ['name', 'scope', 'reason']), principal: true },
    // Honest local hardware discovery and bench bringup verification (./hardware-cli.mjs).
    { name: 'hardware_probe', description: 'Honestly discover attached serial devices, GPUs, and busy-guard port/device conflicts on this host. Read-only.', inputSchema: obj({ ports: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 65535 }, description: 'optional TCP ports to check for exclusive busy-guard conflicts' }, devicePaths: { type: 'array', items: { type: 'string' }, description: 'optional explicit device paths to check for exclusive busy-guard conflicts' } }) },
    { name: 'hardware_bench', description: 'Run an isolated worker_threads telemetry soak and deadman-halt latch verification for a driver on this host (durationMs clamped to <= 2000 ms). Read-only.', inputSchema: obj({ driver: str('driver identifier to benchmark'), pollHz: { type: 'number', exclusiveMinimum: 0, description: 'optional telemetry polling rate in Hz' }, publishHz: { type: 'number', exclusiveMinimum: 0, description: 'optional telemetry publish rate in Hz' }, durationMs: { type: 'number', exclusiveMinimum: 0, maximum: 2000, description: 'optional soak duration in ms (clamped to <= 2000 ms)' }, deadmanMs: { type: 'number', exclusiveMinimum: 0, description: 'optional deadman timeout in ms (default 400)' }, stallMs: { type: 'number', minimum: 0, description: 'optional watchdog stall threshold in ms' } }, ['driver']) },
    // Phone, Call & SMS proxy tools backed by the host's signed-in CommandAGI platform API client (/phone-lines).
    { name: 'phone_lines', description: 'List phone lines accessible to the signed-in CommandAGI platform account (GET /phone-lines). Read-only.', inputSchema: obj() },
    { name: 'phone_conversations', description: 'List SMS/call conversations on a phone line (GET /phone-lines/:lineId/conversations). Read-only.', inputSchema: obj({ lineId: str('phone line id') }, ['lineId']) },
    { name: 'phone_read', description: 'Read messages and call records in a phone line conversation (GET /phone-lines/:lineId/conversations/:conversationId). Read-only.', inputSchema: obj({ lineId: str('phone line id'), conversationId: str('conversation correspondent/id'), after: str('optional cursor/record id to read records after') }, ['lineId', 'conversationId']) },
    { name: 'phone_send_text', description: 'Send an SMS (or MMS with media paths) from a phone line (POST /phone-lines/:lineId/messages).', inputSchema: obj({ lineId: str('phone line id'), to: str('destination E.164 phone number'), body: str('text message body'), media: { type: 'array', items: { type: 'string' }, description: 'optional account-drive paths to attach as MMS media' } }, ['lineId', 'to']), principal: true },
    { name: 'phone_place_call', description: 'Place an outbound phone call from a phone line (POST /phone-lines/:lineId/calls). Supports agent-handled calls (agent + brief) or click-to-call (bridgeTo).', inputSchema: obj({ lineId: str('phone line id'), to: str('destination E.164 phone number'), bridgeTo: str('optional E.164 number to ring first for click-to-call (omit for agent calls)'), agent: str('optional realtime agent id to conduct the call'), brief: str('optional instructions for what the agent is to do on the call'), thread: str('optional thread id the call reports to'), objective: str('optional short objective reference stored on the call record'), maxSeconds: { type: 'number', description: 'optional maximum call duration in seconds' } }, ['lineId', 'to']), principal: true },
    // Universal code-mode sandbox runner (./code-mode.mjs).
    { name: 'code_mode_exec', description: 'Run a bounded JavaScript (Node ESM), Python, or Bash script in an isolated scratch directory with strict timeout, output byte caps, and automatic secret redaction.', inputSchema: obj({ runtime: { type: 'string', enum: ['node', 'python', 'bash'], description: 'runtime to execute (default: node)' }, code: str('script source code to execute'), timeoutMs: { type: 'number', description: 'execution timeout in ms (1000-300000, default 30000)' } }, ['code']), principal: true },
    // The searchable tier (docs/operations-and-tools.md § the agent): the tools made from operation declarations (the
    // world's, and every editor's: threed_add_extrude, pcb_route_nets, pdf_split …) are not in tools/list; these find and
    // describe them, and they are called by name. The same search as the platform's.
    { name: 'search_tools', description: 'Search all of this host\'s tools by keyword, also those the tool list leaves out (the operation tools: world_place_unit, threed_add_extrude, pcb_route_nets, pdf_split, sheet_sort_range …). Each match has its name, first sentence, arguments and the ones it requires; call it by name, after describe_tool gives its full inputSchema.', inputSchema: obj({ query: str('keywords matched against tool names and descriptions, e.g. "place unit", "pdf sign", "extrude"'), limit: { type: 'integer', minimum: 1, maximum: 50, description: 'at most this many (default 12)' } }, ['query']) },
    { name: 'describe_tool', description: 'One tool\'s full definition: its description and its whole inputSchema (fields, types, units, bounds, defaults). Use it after search_tools, before you call a tool whose arguments you have not seen, such as an operation tool (world_place_unit, threed_add_extrude), which is not in the tool list.', inputSchema: obj({ name: str('the tool\'s name, from search_tools') }, ['name']) },
];
// Every tool that reads or writes a file takes the folder its call is about by name (an address or an absolute path);
// without it the call is about its session's folder (an agent CLI's thread) or the pane focused in commandagi (./here.mjs).
for (const t of TOOLS)
    if (!t.ui)
        t.inputSchema.properties.folder = FOLDER_ARG;
/** The handlers that give a shell declaration's `run` its context here: the `host` an `agents` entry may name (domain/world/declared.js). */
export const DECLARED_HOSTS = ['world', 'device', 'git', 'network', 'company', 'run'];
/** A tool as an agent sees it. */
const published = ({ ui, control, principal, thread, declared, params, form, operation, run, readOnly, ...t }) => t;
let layerLoad = null;
/**
 * The operations layer (code/operations.js in the code sandbox: appkit-ui/operations/shell.ts bundled, the SDK's
 * validator) and the tools made from the operation declarations, as the api Worker makes its own (operationAppTool),
 * each with the folder its call is about. Loaded once; a host without the sandbox has none of them.
 */
function declared() {
    layerLoad ??= import(pathToFileURL(path.join(codeSandboxDir(), 'operations.js')).href).then(L => {
        for (const t of TOOLS) {
            if (t.params)
                t.inputSchema = structuredClone(L.withoutFormKeywords(COMMAND_PARAMS[t.params]));
            if (t.form) {
                t.inputSchema = L.operationAppTool(t.form.op, t.form.agent).inputSchema;
                t.inputSchema.properties.folder = FOLDER_ARG;
            }
        }
        // Each declaration an agent reaches here (domain/world/declared.js: an `agents` entry with a `host`).
        const tools = L.SHELL_DECLARED.flatMap(m => m.agents.filter(a => a.host).map(({ op, agent, host }) => {
            const { action: _action, ...t } = L.operationAppTool(op, agent);
            t.inputSchema.properties.folder = FOLDER_ARG;
            return { ...t, declared: { op, agent, host } };
        }));
        return { L, tools };
    }, e => {
        layerLoad = null;
        throw Error(`the operations layer is not built here (pnpm workbench:bundle): ${e.message}`);
    });
    return layerLoad;
}
let operationLoad = null;
/**
 * The operation tools of the editors (docs/operations-and-tools.md § the local host's MCP): each made from its
 * declaration with the function that runs it on a file (code/operation-tools.js: the documents in code, with the api
 * Worker's own handlers; code/pdf-operation-tools.js: the PDF operations), given this host's sandbox, and the folder
 * its call is about. Loaded on first use: a search, a description or a call by name.
 */
function operationTools() {
    operationLoad ??= Promise.all([loadDocumentTools(), import(pathToFileURL(path.join(codeSandboxDir(), 'pdf-operation-tools.js')).href)]).then(([documents, pdfs]) => {
        return [...documents, ...pdfs.TOOLS].map(t => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, ...(t.inputSchema.properties.path ? { display: DISPLAY_ARG } : {}), folder: FOLDER_ARG } }, operation: true }));
    }, e => {
        operationLoad = null;
        throw Error(`the operation tools are not built here (pnpm workbench:bundle): ${e.message}`);
    });
    return operationLoad;
}
/**
 * The operation tools the tool list names: the task loop asks every turn to record its task with task_update, and a
 * real CLI (Claude Code, Codex) calls only the tools its server lists. The platform lists them too, and its task reads,
 * task delete and project tools, which a host answers from the call's folder (api-worker host/operation-tools.ts).
 */
const LISTED_OPERATIONS = new Set(['task_create', 'task_update', 'task_get', 'task_delete', 'project_create', 'project_update', 'project_list']);
/**
 * The task tools whose `account` names an org's tasks: an org's Drive is the platform's, so a call that names one goes
 * to the platform's MCP as this host's signed-in account, and the platform's task routes decide (the org's member
 * writes, its viewer reads). Without `account` the tool acts in the call's folder here.
 */
const ACCOUNT_TASK_TOOLS = new Set(['task_create', 'task_update', 'task_get', 'task_delete']);
/** Every tool the tool list leaves out: the world's declared operations and the editors' operation tools (those that load). */
const unlisted = async () => [...(await declared().catch(() => ({ tools: [] }))).tools, ...(await operationTools().catch(() => [])).filter(t => !LISTED_OPERATIONS.has(t.name))];
/** The tools the tool list names: this module's own and the listed operation tools. */
const listed = async () => [...TOOLS, ...(await operationTools().catch(() => [])).filter(t => LISTED_OPERATIONS.has(t.name))];
const NO_PRINCIPAL = 'this connection has no principal credential, so it can read but not act. An account grants a principal with `commandagi grant add` (which issues its credential once) or `commandagi grant token`; give it to the agent as COMMANDAGI_CREDENTIAL (the relay sends it), or sign an account credential for an agent in the cloud';
const GRAPH_MAX_NODES = 200;
const MAX_CONCURRENT_HARDWARE_BENCH = 2;
let activeHardwareBench = 0;
/** Folders a folder listing for a graph does not go into, and how many files it names at most. */
const HEAVY = new Set(['node_modules', '.git']), LIST_MAX = 5000;
const refusal = (message, status = 422) => Object.assign(Error(message), { status });
/** The git operations that change the working tree. */
const MOVES_FILES = new Set(['switch', 'checkout', 'merge', 'pull']);
/** The git tools and the folder door's operation each one is (the platform's MCP has the same set for a cloud folder). */
const GIT_TOOLS = { git_status: ['GET', 'status'], git_log: ['GET', 'log'], git_diff: ['GET', 'diff'], git_remotes: ['GET', 'remotes'], git_commit: ['POST', 'commit'], git_checkpoint: ['POST', 'checkpoint'], git_create_branch: ['POST', 'branch'], git_switch: ['POST', 'switch'], git_checkout: ['POST', 'checkout'], git_merge: ['POST', 'merge'], git_remote_add: ['POST', 'remote/add'], git_remote_remove: ['POST', 'remote/remove'], git_fetch: ['POST', 'fetch'], git_pull: ['POST', 'pull'], git_push: ['POST', 'push'], git_fork: ['POST', 'fork'] };
/** The files of one drive as tools read them (./drive-reader.mjs), with a database's rows, a folder's list and its runs. */
function driveFiles(here, drive) {
    const { abs, real, ...read } = driveReader(here, drive);
    return {
        ...read,
        /** The text of what the file at an address imports (./ontology.mjs `importTextOn`). */
        importText: importTextOn(here),
        /** The same, for paths in this drive. */
        importPath: importTextIn(here, drive),
        /** Rows of a database file. SQLite through node:sqlite (loaded only when asked, read-only); DuckDB/Parquet are the workbench's. */
        async query(p, sql) {
            if (!/\.(sqlite3?|db)$/i.test(p))
                throw Error('a DuckDB or Parquet source is read in the workbench data engine, not by the local host');
            const { DatabaseSync } = await import('node:sqlite').catch(() => { throw Error('this host\'s Node has no node:sqlite'); });
            const db = new DatabaseSync(await real(p), { readOnly: true });
            try {
                configureSqliteBusyTimeout(db, 5000);
                return db.prepare(sql).all();
            }
            finally {
                db.close();
            }
        },
        /** Every file under folder `p`, as paths in the drive; a folder that is not there lists nothing. */
        async list(p) {
            const base = String(p ?? '').replace(/\/+$/, ''), out = [];
            let root;
            try {
                root = abs(base);
            }
            catch {
                return [];
            }
            const walk = async (dir, rel) => {
                for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
                    if (out.length >= LIST_MAX)
                        return;
                    if (e.name.startsWith('.') || HEAVY.has(e.name))
                        continue;
                    const r = rel ? `${rel}/${e.name}` : e.name;
                    if (e.isDirectory())
                        await walk(path.join(dir, e.name), r);
                    else if (e.isFile())
                        out.push(r);
                }
            };
            await walk(root, base);
            return out;
        },
        /** The run folders in folder `p` (a runs/ folder). */
        runs: async p => (await readdir(abs(p), { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory()).map(d => d.name)
    };
}
/** The folder graph's files (folder-graph.js): devices, worlds (each the document its code declares) and runs under folder `p` of a drive, by paths relative to it. */
async function folderGraphFiles(files, p) {
    const out = [];
    for (const f of await files.list(p)) {
        const rel = p ? f.slice(p.length + 1) : f;
        if (!isFolderGraphFile(rel))
            continue;
        const text = await files.text(f).catch(() => null);
        if (text === null)
            continue;
        // A world or a definition is code: it is run in this host's sandbox and given as the document it declares; one
        // that does not run is given as its text, which the folder graph lists as a problem. It runs as it does
        // elsewhere: with what it imports, read from its own address.
        if (ontologyFormatOf(rel)) {
            const at = files.at(f);
            out.push(await readOntology(at, text, to => files.importText(at, to)).then(value => ({ path: rel, value }), () => ({ path: rel, text })));
        }
        else
            out.push({ path: rel, text });
    }
    return out;
}
/** Folder `base` of a drive as the surrogates' reader (paths relative to it); a path above the drive reads nothing. */
function driveFolderReader(files, base) {
    const at = p => resolvePath(base, p);
    return {
        dirs: async p => (at(p) === null ? [] : files.runs(at(p)).catch(() => [])),
        text: async p => (at(p) === null ? null : files.text(at(p)).catch(() => null)),
        bytes: async p => (at(p) === null ? null : files.bytes(at(p)).catch(() => null))
    };
}
/** The sources a graph may name with `from` on this host: its folder, a simulation and its run, a company's record, and an outreach campaign's outcomes. */
function graphExtras(files, graphPath) {
    const base = graphPath.split('/').slice(0, -1).join('/');
    const extra = {
        folder: async (spec = {}) => {
            const p = typeof spec.path === 'string' ? resolvePath(base, spec.path.replace(/\/+$/, '')) : base;
            if (p === null)
                throw Error('a folder source names a folder inside the graph\'s drive');
            return folderSource(await folderGraphFiles(files, p));
        },
        sim: (spec, ctx) => simSource(spec, { ...ctx, readBytes: p => files.bytes(p), declare: (p, text) => DESIGN_FILE.test(p) ? designGraph(p, text, to => files.importPath(p, to)) : readOntology(p, text, to => files.importPath(p, to)) }),
        // A record of the public record as its graph (company-graph.js): its people, their other boards, filings and script.
        company: (spec, ctx) => companySource(spec, ctx),
        // The Matrix's captured places (captures.js): each place a node whose history is its captures.
        captures: (spec, ctx) => capturesSource(spec, ctx),
        // Every recorded run of a folder as a node's history (surrogates.js runsHistory), read in this drive.
        runs: spec => runsHistory(spec, driveFolderReader(files, base)),
        // A campaign's paths are in its folder: the nearest folder at or above the graph's that holds
        // outreach/<campaign>/campaign.json (a status graph sits in the campaign's own outreach/<campaign>/).
        outreach: async (spec, ctx) => {
            const segs = base.split('/').filter(Boolean);
            let at = null;
            for (let n = segs.length; n >= 0 && at === null; n--) {
                const dir = segs.slice(0, n).join('/');
                if (await files.text([dir, 'outreach', String(spec?.campaign ?? ''), 'campaign.json'].filter(Boolean).join('/')).catch(() => null) !== null)
                    at = dir;
            }
            const inAt = p => at ? `${at}/${p}` : p;
            return outreachSource(spec, { ...ctx, read: p => files.text(inAt(p)), list: p => files.list(inAt(p)).then(l => l.map(f => at ? f.slice(at.length + 1) : f)), query: (p, sql) => files.query(inAt(p), sql), runs: p => files.runs(inAt(p)), extra });
        },
    };
    return extra;
}
/** A .graph.json at an address, resolved now: { def, graph } (graph.problems names what could not be read). */
async function loadGraph(here, addr) {
    if (!isGraphFile(addr))
        throw Error(`${addr} is not a .graph.json`);
    const { drive, path: graphPath } = parseAddress(addr), files = driveFiles(here, drive);
    const text = await files.text(graphPath);
    if (text === null)
        throw Error(`${addr} does not exist`);
    const parsed = parseGraphDefinition(text);
    if (!parsed.ok)
        throw Error(`${addr} is not a graph definition: ${parsed.error}`);
    const graph = await resolveGraph(parsed.graph, { graphPath, read: p => files.text(p), query: (p, sql) => files.query(p, sql), list: p => files.list(p), extra: graphExtras(files, graphPath) });
    /** A file beside the graph (a path relative to its folder), as the resolver reads one. */
    const near = p => { const at = resolvePath(dirOf(graphPath), p); return at === null ? null : files.text(at); };
    return { def: parsed.graph, graph, near };
}
/**
 * `here` (./here.mjs) says which folder a call is about and maps addresses to this host's paths; `files` (./catalog.mjs)
 * reads worlds and definitions by address and says where a run goes. `credentials`: { file, hostId(), session? } —
 * where principal credentials are verified (./grants.mjs), this host's id (an account credential with an audience
 * must name it), and `session(token) → identity | null`: the credentials this host minted in memory for one run of an
 * agent CLI (./agent-clis.mjs verify). `threads`: this host's threads of its own agents (./agent-clis.mjs: mounts, mount,
 * unmount), which the self-thread tools act on.
 */
export function createMcp({ dirs, here, files, windows, control, seal = null, readRunRecord = runRecordReader(),testplans = null, rollouts = null, credentials, web = null, models = null, search = null, reach = () => null, vpn = null, kernel = async () => { throw Error('the local 3D design service is not available in this host'); }, fea = async () => ({ status: 503, body: { error: 'kernel_unavailable', reason: 'the fea kernel is not available in this host' } }), slicer = async () => ({ status: 503, body: { error: 'kernel_unavailable', reason: 'the slicer is not available in this host' } }), flow = async () => ({ status: 503, body: { error: 'kernel_unavailable', reason: 'the flow kernel is not available in this host' } }), platform = async () => ({ api: null, apiKey: null }), connectors = () => loadConnectors(dirs.user, { platform }), threads = null, questions = null, follow = null, workflows = null, outreach: outreachOptions = {}, opportunities: opportunityOptions = {}, surrogates: surrogateOptions = {}, articulate: articulateOptions = {}, fleet: fleetOptions = {}, telemetry: collectTelemetry = collectHostTelemetry, secretsFile = null }) {
    const outreach = createOutreach({ dirs, here, graph: rel => loadGraph(here, files.addressFor(rel, here.need())), connectors, seal, guard: createGuard({ dirs, ...outreachOptions }) });
    const market = createMarket({ dirs, here, files, grantsFile: grantsPath(dirs.user), platform });
    const opportunities = createOpportunities({ dirs, here, seal, ...opportunityOptions });
    const statistics = createStatisticsAsk({ platform, hostId: here.hostId });
    const shipping = createShipping({ here, files, userDir: dirs.user, grantsFile: grantsPath(dirs.user) });
    const token = randomBytes(32).toString('hex');
    /** The address a tool's file argument names (an address, an absolute path, or a path relative to the call's folder). */
    const named = ref => files.addressFor(ref, here.folder());
    /** What a write records in writes.jsonl before it happens. */
    const recordWrite = (who, fields) => recordWriteIn(dirs.user, who, fields);
    const proposer = createPropose({ here, files, grantsFile: grantsPath(dirs.user), recordWrite, writeTarget, writeExpectedFile, readRunRecord });
    const changeProposer = createChangeProposals({ here, files, grantsFile: grantsPath(dirs.user), recordWrite, writeTarget, writeExpectedFile, kernel });
    /**
     * The semantic diff of a design between two versions (./design-diff.mjs): `file` at the git revision `from` (default
     * HEAD), or the file `other`, against `file` as it is now (or at `to`). Files of one drive of this computer.
     */
    async function designDiffAs({ file, other, from, to }) {
        if (typeof file !== 'string' || !file)
            throw refusal('file names the design: an address, or a path relative to the folder', 400);
        const at = named(file), l = here.locate(at), rel = a => path.relative(l.root, here.pathOf(a)).split(path.sep).join('/');
        if (other !== undefined && here.locate(named(other)).root !== l.root)
            throw refusal('the two versions are files of one drive', 400);
        const spec = (a, rev) => rev ? `${rel(a)}@${rev}` : rel(a);
        const { summaries: _s, ...out } = await diffVersions(other !== undefined ? spec(named(other), from) : spec(at, from || 'HEAD'), spec(at, to), { base: l.root, userDir: dirs.user, kernel });
        return out;
    }
    /** KiCad's own DRC or ERC of a circuit on a drive of this computer (./kicad-check.mjs). */
    async function kicadCheckAs({ path: file } = {}) {
        if (typeof file !== 'string' || !file)
            throw refusal('path names the circuit: an address, or a path relative to the folder', 400);
        const at = named(file), l = here.locate(at);
        if (l.kind !== 'mount')
            throw refusal(`${at} is not a file of a drive of this host`, 404);
        const abs = here.pathOf(at);
        return kicadCheck({ base: l.root, rel: path.relative(l.root, abs).split(path.sep).join('/'), abs });
    }
    /** The engineer's folder on this computer: the call's `folder` (an address or a path) or the call's own folder. */
    function electronicsFolder(folder) {
        const at = folder ? named(folder) : here.folder(), l = here.locate(at);
        if (l.kind !== 'mount')
            throw refusal(`${at} is not a folder of a drive of this host`, 404);
        return { at, abs: here.pathOf(at) };
    }
    /** electronics_finish writes the board and its files in the folder: a files grant covering each, recorded first. */
    async function electronicsFinishAs(who, { folder, budgetMinutes, improve } = {}) {
        if (!who)
            throw Error(NO_PRINCIPAL);
        const { at, abs } = electronicsFolder(folder), stem = stemOf(abs);
        const grants = await readGrants(grantsPath(dirs.user));
        const targets = [`${stem}.pcb.tsx`, `${stem}.pretty/${stem}.kicad_mod`, 'kicad/report.json', `fab/${stem}-gerbers.zip`, 'renders/board.png', 'result.json'];
        const grant = targets.map(t => authorizeWrite(grants, { principal: who.principal, account: who.account, target: `${at}/${t}` }))[0];
        await recordWrite(who, { grant: grant.id, action: 'electronics_finish', path: at, writes: targets });
        return electronicsFinish(abs, { budgetMinutes: Number(budgetMinutes ?? 4), improve: !!improve });
    }
    /**
     * A git tool: one operation of the folder door (./tools.mjs gitOperation) in the repository the call's folder is in,
     * on a drive of this host. A tool that changes the repository needs a files grant covering its top folder and is
     * recorded with the principal before it runs. A pull's fetch is recorded on its own.
     */
    async function gitToolAs(who, name, args) {
        const [method, op] = GIT_TOOLS[name];
        if (op === 'fork')
            throw refusal('a fork makes a repository in the cloud (the platform\'s git_fork on a folder of a cloud home): a folder of this computer has none; add a remote and push to it instead', 404);
        const folder = here.folder(), l = here.locate(folder);
        if (l.kind !== 'mount')
            throw refusal(`${folder} is not a folder of a drive of this host`, 404);
        const { top, ignored } = await gitTopInfo(l.abs), root = await realpath(l.root).catch(() => path.resolve(l.root));
        const inside = !!top && (top === root || top.startsWith(root + path.sep));
        if (!inside) {
            if (op === 'status')
                return top ? { repo: false, outside: true } : (ignored ? { repo: false, ignored: true } : { repo: false });
            throw refusal(top ? `${folder} is in a repository that starts above its drive; the drive does not change it` : `${folder} is not in a git repository`, 404);
        }
        const { folder: _folder, ...given } = args ?? {};
        let before;
        if (method === 'POST') {
            if (!l.writable)
                throw refusal(`${folder} is read-only here`, 403);
            if (!who)
                throw Error(NO_PRINCIPAL);
            const at = here.addressOf(top);
            const grant = authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: at });
            const record = action => recordWrite(who, { grant: grant.id, action, repository: at, ...given });
            if (MOVES_FILES.has(op)) {
                before = async () => {
                    await record(name);
                };
                if (op === 'pull')
                    await record('git_fetch');
            }
            else
                await record(name);
        }
        const out = await gitOperation(top, method, op, { query: given, body: given, credentialFor: gitCredentials({ userDir: dirs.user }), before })
            .catch(e => { throw e.paths ? refusal(`${e.message}: ${e.paths.join(', ')}`, e.status) : e; });
        return out.json ?? out.text;
    }
    const run = {
        async list_worlds() {
            const { worlds, problems } = await files.worldsAlong(here.folder());
            return { folder: here.folder(), worlds: worlds.map(w => ({ world: w.address, name: w.name, from: w.fromAddress ?? null, units: w.units.length })), problems };
        },
        async get_world({ world }) {
            const w = await files.world(named(world));
            return { ...w, version: await versionAt(here.pathOf(w.address)) };
        },
        async list_devices({ format } = {}) {
            const out = [], problems = [];
            for (const a of await files.along(here.folder(), 'devices'))
                try {
                    const d = await files.device(a);
                    if (!format || formatsOf(d).includes(format))
                        out.push({ device: a, name: d.name, formats: formatsOf(d), fidelity: d.fidelity, status: d.status });
                }
                catch (e) {
                    problems.push({ device: a, problem: e.message });
                }
            return { folder: here.folder(), devices: out, problems };
        },
        async get_device({ device }) { return files.device(named(device)); },
        async graph_query({ path: rel, exposure: exposed, at, ...args }) {
            const { def, graph, near } = await loadGraph(here, named(rel)), q = { ...def.view };
            // The graph is resolved whole here, so every node the walk reaches is in it.
            if (exposed && args.node)
                return { ...await exposure(args.node, { around: () => graph, sanctions: await sanctionsOf(near), depth: args.depth, direction: args.direction === 'both' ? undefined : args.direction, at, maxNodes: args.maxNodes }), problems: graph.problems };
            for (const [k, v] of Object.entries(args))
                if (v !== undefined)
                    q[k] = v;
            q.maxNodes ??= GRAPH_MAX_NODES;
            return { ...queryGraph(graph, q), problems: graph.problems };
        },
        async graph_search({ path: rel, q, limit }) {
            const { graph } = await loadGraph(here, named(rel));
            return { nodes: searchGraph(graph, q, limit), problems: graph.problems };
        },
        async read_file({ path: rel }) {
            const a = named(rel), { drive, path: p } = parseAddress(a);
            const bytes = await driveFiles(here, drive).bytes(p);
            if (bytes === null)
                throw refusal(`${a} does not exist`, 404);
            const buf = Buffer.from(bytes), text = buf.toString('utf8');
            return { path: a, version: versionOf(buf), size: buf.length, ...(Buffer.from(text, 'utf8').equals(buf) ? { text } : { base64: buf.toString('base64') }) };
        }
    };
    /** The text of the file at `to`, imported by `from`, as it is now. */
    const importNow = from => to => files.importText(from, to);
    /**
     * save_world: a world file (code) that validates, a new one (expect null) or a change to the version read; written
     * under a files grant covering it, recorded with the principal before it is written.
     */
    async function saveWorldAs(who, { world, at, expect } = {}) {
        if (expect !== null && !(typeof expect === 'string' && VERSION.test(expect)))
            throw Error('expect is the version of the world file you read (get_world version), or null to create it');
        const a = named(at);
        if (!WORLD_FILE.test(nameOf(a)))
            throw Error(`a world is saved as world.tsx, world.jsx, world.py or world.rs, not ${a}`);
        const clean = validateWorld(world);
        const next = readWorld(clean, a);
        const target = await writeTarget(here, a);
        const grant = authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: a });
        const now = await readFile(target, 'utf8').catch(() => null);
        // A world is code: a new file is written whole, a change as the smallest edit of the text it replaces (the
        // version named below is checked again when it is written). A change the code cannot say is refused by name.
        const previous = expect === null ? '' : now ?? '';
        const bytes = Buffer.from(await ontologyText(a, JSON.parse(exportWorld(clean)), previous, importNow(a)));
        const version = await writeExpectedFile(target, a, expect, bytes, (from, to) => recordWrite(who, { grant: grant.id, action: 'save_world', path: a, from, to, size: bytes.length }));
        return { saved: a, version };
    }
    /** import_plcopen (./plcopen-import.mjs): the .st files, each admitted by write_file's door before any is written. */
    async function importPlcopenAs(who, { path: rel, into } = {}) {
        const src = here.pathOf(named(rel)), folder = into ? named(into) : here.folder(), at = here.pathOf(folder);
        const { planPlcopenImport } = await import('./plcopen-import.mjs');
        const { files: planned, report } = planPlcopenImport({ file: src, into: at });
        const base = folder.replace(/\/+$/, '');
        const admitted = [];
        for (const f of planned)
            admitted.push({ ...await admitWrite(who, `${base}/${f.rel}`, f.bytes, { action: 'import_plcopen' }), bytes: f.bytes });
        const written = [];
        for (const { a, target, grant, bytes } of admitted) {
            await writeExpectedFile(target, a, null, bytes, (from, to) => recordWrite(who, { grant: grant.id, action: 'import_plcopen', path: a, from, to, size: bytes.length }));
            written.push(a);
        }
        return { ...report, into: folder, written };
    }
    /** export_plcopen: the PLCopen file is written through write_file's door, against the version read. */
    async function exportPlcopenAs(who, { from, base, to, expect, name } = {}) {
        if (!Array.isArray(from) || !from.length) throw Error('from is the list of .st files (or folders of them)');
        const { planPlcopenExport } = await import('./plcopen-import.mjs');
        const { xml, report } = planPlcopenExport({ from: from.map(f => here.pathOf(named(f))), base: base ? here.pathOf(named(base)) : undefined, name });
        const out = await writeFileAs(who, { path: to, text: xml, expect }, { action: 'export_plcopen' });
        return { ...report, ...out };
    }
    /**
     * import_automationml (./automationml-import.mjs): the plan's files, each admitted by write_file's door before any
     * is written, then each written as a new file and recorded with the principal before it is written.
     */
    async function importAutomationMLAs(who, { path: rel, into, world, kinds, channels, devices, manufacturers, strict } = {}) {
        const src = here.pathOf(named(rel)), folder = into ? named(into) : here.folder(), at = here.pathOf(folder);
        const { planAutomationML } = await import('./automationml-import.mjs');
        const { files: planned, report } = await planAutomationML({ file: src, into: at, options: { world, kinds, channels, devices, manufacturers, strict } });
        const base = folder.replace(/\/+$/, '');
        const admitted = [];
        for (const f of planned)
            admitted.push({ ...await admitWrite(who, `${base}/${f.rel}`, f.bytes, { action: 'import_automationml' }), bytes: f.bytes });
        const written = [];
        for (const { a, target, grant, bytes } of admitted) {
            await writeExpectedFile(target, a, null, bytes, (from, to) => recordWrite(who, { grant: grant.id, action: 'import_automationml', path: a, from, to, size: bytes.length }));
            written.push(a);
        }
        return { ...report, into: folder, written };
    }
    /**
     * import_3dxml (./threedxml-import.mjs): the assembly's document, admitted by write_file's door, then written as a new
     * file and recorded with the principal before it is written.
     */
    async function importThreeDXmlAs(who, { path: rel, into, name, strict } = {}) {
        const file = named(rel), src = here.pathOf(file);
        const folder = (into ? named(into) : file.replace(/\/[^/]*$/, '')).replace(/\/+$/, '');
        const { planThreeDXml } = await import('./threedxml-import.mjs');
        const { files: planned, report } = await planThreeDXml({ file: src, into: here.pathOf(folder), options: { name, strict } });
        const admitted = [];
        for (const f of planned)
            admitted.push({ ...await admitWrite(who, `${folder}/${f.rel}`, f.bytes, { action: 'import_3dxml' }), bytes: f.bytes });
        const written = [];
        for (const { a, target, grant, bytes } of admitted) {
            await writeExpectedFile(target, a, null, bytes, (from, to) => recordWrite(who, { grant: grant.id, action: 'import_3dxml', path: a, from, to, size: bytes.length }));
            written.push(a);
        }
        return { ...report, into: folder, written };
    }
    /**
     * import_jt (./jt-import.mjs): the assembly's document, admitted by write_file's door, then written as a new file and
     * recorded with the principal before it is written.
     */
    async function importJtAs(who, { path: rel, into, name, strict } = {}) {
        const file = named(rel), src = here.pathOf(file);
        const folder = (into ? named(into) : file.replace(/\/[^/]*$/, '')).replace(/\/+$/, '');
        const { planJt } = await import('./jt-import.mjs');
        const { files: planned, report } = await planJt({ file: src, into: here.pathOf(folder), options: { name, strict } });
        const admitted = [];
        for (const f of planned)
            admitted.push({ ...await admitWrite(who, `${folder}/${f.rel}`, f.bytes, { action: 'import_jt' }), bytes: f.bytes });
        const written = [];
        for (const { a, target, grant, bytes } of admitted) {
            await writeExpectedFile(target, a, null, bytes, (from, to) => recordWrite(who, { grant: grant.id, action: 'import_jt', path: a, from, to, size: bytes.length }));
            written.push(a);
        }
        return { ...report, into: folder, written };
    }
    /**
     * export_robot_program (./robot-program.mjs): the program's files, each admitted by write_file's door before any is
     * written, then each written as a new file and recorded with the principal before it is written.
     */
    async function exportRobotProgramAs(who, { world, document, state, device, unit, run, plan, language, motion, into, name, gripper, tool, base, tolerance_deg, tolerance_mm } = {}) {
        if (!world === !document)
            throw Object.assign(Error('name the motion\'s file: a world (with run or plan) or a 3D document (with state and device), one of them'), { status: 400 });
        const w = named(world ?? document), folder = into ? named(into) : `${w.replace(/\/[^/]*$/, '')}/programs`;
        const { planRobotProgram } = await import('./robot-program.mjs');
        const options = Object.fromEntries(Object.entries({ motion, name, gripper, tool, base, tolerance_deg, tolerance_mm }).filter(([, v]) => v !== undefined));
        const { files: planned, report } = await planRobotProgram({ ...(document ? { document: here.pathOf(w), state, device: device ?? null } : { world: here.pathOf(w) }), unit, run: run ? here.pathOf(named(run)) : null, plan: plan ? here.pathOf(named(plan)) : null, language: language ?? null, into: here.pathOf(folder), options });
        const admitted = [];
        for (const f of planned)
            admitted.push({ ...await admitWrite(who, `${folder}/${f.rel}`, f.bytes, { action: 'export_robot_program' }), bytes: f.bytes });
        const written = [];
        for (const { a, target, grant, bytes } of admitted) {
            await writeExpectedFile(target, a, null, bytes, (from, to) => recordWrite(who, { grant: grant.id, action: 'export_robot_program', path: a, from, to, size: bytes.length }));
            written.push(a);
        }
        return { ...report, into: folder, written };
    }
    /**
     * What the write door admits: throws its refusal of `bytes` at `rel`, or returns the file's address, its place on
     * this computer and the grant that covers it. A call that writes several files asks for each before it writes any.
     * `append`: the bytes go at the end of the file, so a run's conversation is admitted (world-authority.js
     * CONVERSATION_RECORDS: lines added, nothing replaced), and every other rule holds.
     */
    async function admitWrite(who, rel, bytes, extra = {}, { append = false, envFile = false } = {}) {
        const a = named(rel), { path: p } = parseAddress(a);
        // A market file or an outreach thread's run records actions under a grant, each before it goes anywhere: a write
        // here never adds one, whoever calls; the actions come through market_order …, outreach_send … (action-files.js).
        if (isActionFile(p))
            throw Object.assign(Error(actionFileRefusal(p)), { status: 403 });
        const grant = authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: a });
        // A contract acts with no user behind it, as a program's token does in the cloud: a level's settings, a run's members and a
        // run's record are written by a person or an agent under their own credential, never by a contract's intent.
        if (String(who.principal).startsWith('contract:') && isAccountAuthorityPath(p) && !(append && CONVERSATION_RECORDS.test(p))) {
            await recordWrite(who, { path: a, refused: true, reason: 'authority_file', ...extra });
            throw Object.assign(Error(accountAuthorityRefusal(p)), { status: 403 });
        }
        if (bytes.length > 32 * 1024 * 1024)
            throw refusal('at most 32 MiB is written in one call', 413);
        const target = await writeTarget(here, a, { envFile });
        return { a, target, grant };
    }
    /**
     * write_file: authorized by a files grant naming a folder that holds the file with a prefix covering it (grants.mjs
     * authorizeWrite), named against the version read, recorded with the principal before the bytes are written (never
     * retried). It is this host's one write door: a paired host's write through the relay (./relay.mjs `write`) and a
     * contract's write intent (./integrity.mjs) come here too, so every rule of admitWrite holds for them; `extra` is
     * what that record adds (the host it came through, the tool that wrote, the intent).
     */
    async function writeFileAs(who, { path: rel, text: body, base64, expect } = {}, extra = {}) {
        if (expect !== null && !(typeof expect === 'string' && VERSION.test(expect)))
            throw Error('expect is the version of the file you read (read_file gives it), or null to create it');
        if ((body === undefined) === (base64 === undefined))
            throw Error('give the contents as text or as base64, one of them');
        const bytes = body !== undefined ? Buffer.from(String(body), 'utf8') : Buffer.from(String(base64), 'base64');
        const { a, target, grant } = await admitWrite(who, rel, bytes, extra);
        const version = await writeExpectedFile(target, a, expect, bytes, (from, to) => recordWrite(who, { grant: grant.id, path: a, from, to, size: bytes.length, ...extra }));
        return { path: a, version, size: bytes.length };
    }
    /** The platform link that asks: this host's key, or `withKey`'s (<file>[:<VAR>], read through the files grant, never answered). */
    async function askingWith(who, withKey) {
        let asking = await platform(), withKeyAt;
        if (withKey !== undefined && withKey !== null) {
            if (typeof withKey !== 'string' || !withKey)
                throw refusal('withKey names the env file that holds the key: <file>[:<VAR>]', 400);
            const spec = splitVar(withKey), held = await admitWrite(who, spec.file, Buffer.alloc(0), {}, { envFile: true });
            withKeyAt = `${held.a}:${spec.name}`;
            asking = { ...asking, ...await readKeyIn({ file: held.target, name: spec.name, shown: held.a }) };
        }
        return { asking, withKeyAt };
    }
    /** keys_request_withdraw: closes a key act request this principal's program asked, and the person's prompt. */
    async function keysRequestWithdrawAs(who, { request, withKey } = {}) {
        const { asking, withKeyAt } = await askingWith(who, withKey);
        await recordWrite(who, { action: 'keys_request_withdraw', request: String(request), ...(withKeyAt ? { withKey: withKeyAt } : {}) });
        return withdrawRequest(asking, request);
    }
    /**
     * keys_create: the env file is admitted by write_file's door (a files grant covering it) before anything is minted,
     * the key is recorded with the principal (its id and prefix) before it is written, and the result never holds it.
     * `withKey`: a key the caller holds asks in place of the host's; its file is admitted by the same door as `into`, so a
     * principal reads only a key its files grant reaches, and the value stays in this process.
     */
    async function keysCreateAs(who, { for: forWhom, serviceAccount, role, scopes, required, expires, drivePaths, name, into, var: variable, withKey, resume } = {}) {
        const { a, target, grant } = await admitWrite(who, into, Buffer.alloc(0), {}, { envFile: true });
        const v = variable ?? DEFAULT_VAR;
        const { asking, withKeyAt } = await askingWith(who, withKey);
        const beforeWrite = key => recordWrite(who, { grant: grant.id, action: 'keys_create', path: a, key: key.id, prefix: key.prefix, var: v, ...(withKeyAt ? { withKey: withKeyAt } : {}), ...(resume ? { request: resume } : {}) });
        if (resume !== undefined && resume !== null)
            return { ...await createKeyInto(asking, { into: { file: target, name: v }, resume: readResume(resume), beforeWrite }), file: a };
        const made = await createKeyInto(asking, {
            for: readFor(forWhom), serviceAccount, role, scopes: Array.isArray(scopes) ? scopes : String(scopes ?? '').split(',').map(x => x.trim()).filter(Boolean),
            required: Array.isArray(required) ? required : undefined,
            drivePaths: Array.isArray(drivePaths) ? drivePaths : undefined,
            expiresAt: readExpires(expires ?? undefined), name: name ?? `${nameOf(a)}:${v} for ${who.principal}`.slice(0, 120),
            into: { file: target, name: v }, beforeWrite,
        });
        return { ...made, file: a };
    }
    /**
     * Remove one file through the same door as write_file: a files grant covering it, the version read (`expect`), the
     * record with the principal before the file goes. An operation that moves a file (a task's delete to the Trash)
     * writes the copy first, then removes the file this way. → { path, removed }.
     */
    async function removeFileAs(who, { path: rel, expect }, extra = {}) {
        if (!(typeof expect === 'string' && VERSION.test(expect)))
            throw Error('expect is the version of the file you read: a file is removed only as it was read');
        const { a, target, grant } = await admitWrite(who, rel, Buffer.alloc(0), extra);
        if (await versionAt(target) !== expect)
            throw refusal(`${a} changed elsewhere; it was not removed`, 412);
        await recordWrite(who, { grant: grant.id, action: 'remove', path: a, from: expect, ...extra });
        await rm(target);
        return { path: a, removed: true };
    }
    /**
     * One line in this host's own strand of a run's conversation, through the write door as an append, for a contract's
     * message intent (./integrity.mjs): `extra` is on the line and in the record written before it. The door refuses a
     * device's strand, evidence, an outreach run and a run outside the grant; here a folder with no run, and a strand or a
     * run reached through a link, because the grant judged the name and the line would land elsewhere.
     */
    async function appendMessageAs(who, { run, text } = {}, extra = {}) {
        const folder = named(run).replace(/\/+$/, ''), stream = `${folder}/streams/${strandFolder(CHAT.id, here.hostId)}`;
        const record = { ...message({ from: who.principal, text }), ...extra };
        const { a, target, grant } = await admitWrite(who, `${stream}/records.jsonl`, Buffer.from(JSON.stringify(record)), extra, { append: true });
        const runDir = here.pathOf(folder), strandDir = path.dirname(target);
        if (!CONVERSATION_RECORDS.test(parseAddress(a).path) || !await stat(path.join(runDir, 'run.json')).catch(() => null))
            throw refusal(`${folder}: no run here, and a message goes in a run's conversation`, 404);
        const { root } = here.locate(a), realRoot = await realpath(root);
        const linked = async dir => (await realpath(dir).catch(() => null)) !== path.join(realRoot, path.relative(root, dir));
        const held = await stat(strandDir).catch(() => null);
        if (await linked(held ? strandDir : runDir) || (await lstat(target).catch(() => null))?.isSymbolicLink())
            throw refusal(`${a} is reached through a link: a run's conversation is written where its address says`, 403);
        await recordWrite(who, { grant: grant.id, action: 'message', path: a, size: Buffer.byteLength(JSON.stringify(record)), ...extra });
        const said = await appendStrand(target, record, { seal });
        return { stream, seq: said.seq };
    }
    /**
     * fork_agent (the platform's, api-worker routes/agents.ts POST /agents/:id/fork): a new agent as its file
     * `agents/<id>/agent.tsx` in the call's folder, its id made from its name as the agents app makes it, written as
     * write_file writes (a files grant, recorded with the principal first). → { agent } in list_agents' shape.
     */
    async function forkAgentAs(who, { parent, name, instructions, model } = {}) {
        if (typeof parent !== 'string' || !parent)
            throw refusal('fork_agent needs parent: an agent\'s id or a base instance\'s id (list_agents)', 400);
        const folder = here.need().replace(/\/+$/, ''), { harnesses, instances } = await threads.lineage({ folder });
        const base = harnesses.flatMap(h => h.bases).find(b => b.id === parent), up = instances.find(i => i.id === parent);
        if (!base && !up)
            throw refusal(`no agent ${parent} along the search path of ${folder}, and no base of that id (list_agents)`, 404);
        const label = String(name ?? '').trim() || (up?.name ?? base.name);
        const id = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
        if (!id)
            throw refusal('fork_agent: the name has no letter or digit to make the agent\'s id from', 400);
        const at = `${folder}/agents/${id}/agent.tsx`;
        if (instances.some(i => i.id === id) || await stat(here.pathOf(at)).catch(() => null))
            throw refusal(`agents/${id} is taken along the search path of ${folder}: give the agent another name`, 409);
        const doc = { parent: up?.address ?? base.address, name: label, ...(typeof instructions === 'string' ? { instructions } : {}), ...(typeof model === 'string' && model ? { model } : {}) };
        await writeFileAs(who, { path: at, text: await ontologyText('agent.tsx', doc), expect: null });
        const made = (await threads.lineage({ folder })).instances.find(i => i.id === id);
        if (!made)
            throw refusal(`${at} was written and is no agent here: ${JSON.stringify((await threads.lineage({ folder })).problems.find(p => p.address.startsWith(`${folder}/agents/${id}/`)) ?? null)}`, 422);
        return { agent: made };
    }
    /**
     * run_tests: the test files of the worktree the turn works, run by the host with `node --test` (./test-run.mjs). The
     * credential proves the worktree (only a member's turn has one), so a call cannot choose where to run: the files are
     * a list inside it, and nothing else of a shell is reachable through it.
     */
    async function runTestsAs(who, { files } = {}) {
        const root = who?.worktree;
        if (!root) throw refusal('run_tests runs a member\'s test files in the worktree of its turn: this call proves no such turn (a thread whose folder is in no git repository has no worktree)', 409);
        const r = await runTestFiles(root, files);
        const head = r.timedOut ? `timed out after ${Math.round(r.ms / 1000)} s` : r.ok ? 'passed' : `failed (exit ${r.exitCode})`;
        return `${head}: ${r.files.join(', ')} in ${r.ms} ms\n\n${r.output}`;
    }
    /** Where this host reads KiCad's libraries: this computer's install, else the platform's shipped libraries (./kicad-library.mjs). */
    const kicad = () => kicadSource({ platform });
    /**
     * kicad_library_copy: a footprint or a symbol of KiCad's libraries, written beside a circuit as write_file writes (a
     * files grant, recorded with the principal first). A file that is there with the same bytes is left; one that
     * differs is not replaced (a footprint, a model), or is added to (a symbol library, against the version read).
     */
    async function kicadCopyAs(who, { kind, ref, into } = {}) {
        const base = into === undefined || into === '' || into === '.' ? '' : String(into).replace(/[\\/]+$/, '');
        const at = rel => (base ? `${base}/${rel}` : rel);
        const current = async rel => readFile(here.pathOf(named(at(rel)))).then(b => new Uint8Array(b), () => null);
        const existing = kind === 'symbol' ? await current(`${parseKicadRef(ref, 'symbol').library}.kicad_sym`) : null;
        const item = await readKicadItem(kind, ref, kicad(), existing && Buffer.from(existing).toString('utf8'));
        const plan = await planKicadCopy(item, current).catch(e => { throw e.path ? refusal(e.message.replace(e.path, named(at(e.path))), 409) : e; });
        const written = [];
        for (const [rel, bytes] of plan.write)
            written.push(await writeFileAs(who, { path: at(rel), base64: Buffer.from(bytes).toString('base64'), expect: (await current(rel)) === null ? null : await versionAt(here.pathOf(named(at(rel)))) }));
        const { files: _files, ...facts } = item;
        return { ...facts, written, ...(plan.kept.length ? { kept: plan.kept.map(rel => named(at(rel))) } : {}) };
    }
    /**
     * The trainer of a surrogate: a job on a GPU the platform rents and bills to the account this host is signed in to
     * (surrogates.mjs platformTrainer), never this computer's own. A host given pool places (`surrogates.pool`, places
     * whose lines it holds) launches there itself (poolTrainer).
     */
    async function surrogateTrainer() {
        if (surrogateOptions.train)
            return surrogateOptions.train;
        const maxUsd = surrogateOptions.maxUsd ?? 1, program = surrogateOptions.program ? { program: surrogateOptions.program } : {};
        if (surrogateOptions.pool)
            return poolTrainer({ pool: surrogateOptions.pool, billing: surrogateOptions.billing ?? platformBilling(platform), maxUsd, ...program });
        return platformTrainer({ credential: platform, maxUsd, ...program, ...(surrogateOptions.gpu ? { gpu: surrogateOptions.gpu } : {}) });
    }
    /**
     * predict: the surrogate of one prediction problem of a graph file (./surrogates.mjs), and its answer (surrogates.js
     * predictionAnswer: reality surrogate, the model, its held-out error). The graph is a file of a drive of this host,
     * or of an account's Drive (`cloud://home/<account>/…`), read and written through the platform with this host's
     * key (the platform's door decides what that key may write). A recorded surrogate answers with no principal;
     * training or a drift check records a run beside the graph, so it needs one: on this host holding a files grant
     * covering that runs/; recorded in writes.jsonl with the principal first either way.
     */
    async function predictAs(who, { graph, problem, at, horizon } = {}) {
        if (typeof graph !== 'string' || !isGraphFile(graph))
            throw refusal('graph names a .graph.json: an address, or a path relative to the folder', 400);
        if (typeof problem !== 'string' || !problem)
            throw refusal('problem names one of the graph\'s predictions (its id)', 400);
        const a = named(graph), runs = `${folderOf(a)}/runs`, addr = parseAddress(a);
        let home, inCloud = false;
        if (addr.scheme === 'cloud' && addr.drive.startsWith('cloud://home/')) {
            const credential = await platform();
            if (!credential?.apiKey)
                throw refusal(`${a} is in an account's Drive, and this host is signed in to no account: sign it in (commandagi login)`, 401);
            home = await driveHome(accountDrive(credential, addr.drive.slice('cloud://home/'.length)), addr.path, { at: a });
            inCloud = true;
        }
        else {
            if (here.locate(a).kind !== 'mount')
                throw refusal(`${a} is not a file of a drive of this host or of an account's Drive: a surrogate is trained and recorded in runs/ beside its graph`, 404);
            const graphFile = here.pathOf(a);
            if (await stat(graphFile).then(s => !s.isFile(), () => true))
                throw refusal(`${a} does not exist`, 404);
            home = await folderHome(graphFile);
        }
        const beforeWrite = async ({ kind }) => {
            const why = kind === 'trained' ? 'no recorded surrogate serves the runs as they are now, so one is trained' : 'the runs changed since its surrogate was trained, so it is checked on them';
            if (!who)
                throw refusal(`${problem}: ${why} and recorded in ${runs}: ${NO_PRINCIPAL}`, 401);
            const grant = inCloud ? null : authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: `${runs}/${problem}` });
            await recordWrite(who, { ...(grant ? { grant: grant.id } : {}), action: 'predict', path: a, problem, kind, runs });
        };
        const s = await ensureSurrogate({ home, id: problem, principal: who?.principal ?? 'agent:surrogates', replica: here.hostId, train: async dir => (await surrogateTrainer())(dir), beforeWrite });
        return predictionAnswer(s, s.data, { at, horizon });
    }
    /**
     * The G1 simulations this host steps (g1-sessions.mjs): a design read with its definitions and its locomotion
     * policies' files, its run beside it under a files grant covering runs/ there (recorded with the principal first).
     */
    const g1 = createG1Sessions({
        rapier: simRapier, deflate: b => deflateSync(b),
        async load(rel, who) {
            if (typeof rel !== 'string' || !/\.3d\.tsx$/i.test(rel))
                throw Error('path is a design (.3d.tsx): an address, or a path in the folder');
            const a = named(rel), world = await files.design(a), scene = sceneOf(world);
            const place = files.runRoot(world, here.folder());
            const grant = authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: `${place.root}/runs/g1` });
            await recordWrite(who, { grant: grant.id, action: 'g1_open', path: a, world: world.address, runs: `${place.root}/runs` });
            const devices = await sceneDevices(scene, { from: world.address, read: (d, inputs) => files.device(d, inputs) });
            const models = {};
            for (const p of (scene.policies ?? []).filter(x => x.kind === 'locomotion')) {
                const at = resolveRef(world.address, p.model), { drive, path: q } = parseAddress(at), bytes = await driveFiles(here, drive).bytes(q);
                if (!bytes)
                    throw refusal(`policy ${p.id}: no walking policy at ${at}`, 404);
                models[p.model] = new Uint8Array(bytes);
            }
            return { of: world, ofRef: place.ofRef, scene, devices, models, sink: folderSink(place.abs), replica: here.hostId };
        },
    });
    /**
     * sim_trials: runs the trials of a .trials.json in the design it names (its `of`), writing every run beside that design
     * (or in the call's folder when the world's is read-only here) under a files grant covering runs/ there (recorded in
     * writes.jsonl with the principal first).
     */
    async function simTrialsAs(who, { path: rel } = {}) {
        if (typeof rel !== 'string' || !/\.trials\.json$/i.test(rel))
            throw Error('path is a .trials.json: an address, or a path in the folder');
        const a = named(rel), { drive, path: p } = parseAddress(a), drv = driveFiles(here, drive);
        const text = await drv.text(p);
        if (text === null)
            throw refusal(`${a} does not exist`, 404);
        const experiment = validateTrials(JSON.parse(text)), base = p.split('/').slice(0, -1).join('/');
        const sheetText = experiment.sheet ? await drv.text([base, experiment.sheet].filter(Boolean).join('/')) ?? undefined : undefined;
        const world = await files.design(files.addressFor(experiment.of, folderOf(a)));
        const place = files.runRoot(world, here.folder());
        const grant = authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: `${place.root}/runs/trials` });
        await recordWrite(who, { grant: grant.id, action: 'sim_trials', path: a, world: world.address, runs: `${place.root}/runs` });
        const rapier = (world.scene?.bodies ?? []).length ? await simRapier() : null;
        const r = await runTrials(folderSink(place.abs), { experiment, sheetText, world, worldRef: place.ofRef, principal: who.principal, rapier, replica: here.hostId });
        return { sweep: `${place.root}/runs/${r.sweep}`, outcomes: `${place.root}/runs/${r.sweep}/streams/outcomes@${here.hostId}/records.jsonl`, trials: r.outcomes.length, summary: r.summary };
    }
    // ── studies and the validation planner (docs/formats.md § studies) ──────────────────────────────────────────────
    /**
     * The doors of the folder that holds `a` (a study or a design folder's file): read, list, its runs, a sweep's checks.
     * A run or a checks.json an agent's process made is not read (`readRunRecord`): it is no sweep and no evidence.
     */
    function studyFolder(folderAddress) {
        const { drive, path: dirPath } = parseAddress(folderAddress), drv = driveFiles(here, drive), abs = here.pathOf(folderAddress);
        const at = name => [dirPath, name].filter(Boolean).join('/');
        return {
            abs,
            read: name => drv.text(at(name)),
            async list() { return (await readdir(abs, { withFileTypes: true }).catch(() => [])).filter(e => e.isFile()).map(e => e.name); },
            async runs() {
                const out = [];
                for (const e of await readdir(path.join(abs, 'runs'), { withFileTypes: true }).catch(() => []))
                    if (e.isDirectory())
                        try {
                            out.push({ id: e.name, run: JSON.parse(await readRunRecord(path.join(abs, 'runs', e.name, 'run.json'))) });
                        }
                        catch { /* a folder that is no run */ }
                return out;
            },
            async checks(id) { return JSON.parse(await readRunRecord(path.join(abs, 'runs', id, 'evidence', 'checks.json')).catch(() => null)); },
        };
    }
    /** The materials tables along a folder's search path, nearest first: [{ address, text }]. */
    async function materialTables(folderAddress) {
        const out = [];
        for (const a of await files.along(folderAddress, 'materials')) {
            const { drive, path: p } = parseAddress(a), text = await driveFiles(here, drive).text(p);
            if (text !== null)
                out.push({ address: a, text });
        }
        return out;
    }
    const threeDOn = (op, docText, params) => kernel(`/${op}`, { docText, ...params });
    /** The runs of a folder may be written by `who` only under a files grant covering runs/ there; recorded first. */
    async function mayWriteRuns(who, folderAddress, action, a) {
        const grant = authorizeWrite(await readGrants(grantsPath(dirs.user)), { principal: who.principal, account: who.account, target: `${folderAddress}/runs/${nameOf(a)}` });
        await recordWrite(who, { grant: grant.id, action, path: a, runs: `${folderAddress}/runs` });
    }
    const studyPath = rel => {
        if (typeof rel !== 'string' || !/\.study\.(tsx|jsx|py|rs)$/i.test(rel))
            throw Error('path is a study (<name>.study.tsx, .py or .rs): an address, or a path in the folder');
        return named(rel);
    };
    /** `commandagi check` of a requirements file, a system or an interface, its refs read in its drive (./systems.mjs). */
    async function systemsCheckAs({ path: rel } = {}) {
        if (typeof rel !== 'string' || !SYSTEMS_FILE.test(rel))
            throw Error('path is a requirements file, a system or an interface (.req.tsx, .system.tsx, .interface.tsx): an address, or a path in the folder');
        const a = named(rel), { path: p } = parseAddress(a), abs = here.pathOf(a);
        // The drive's folder on this computer: the file's path less its path in the drive.
        return checkSystemsFile(abs.slice(0, abs.length - p.length).replace(/[\\/]+$/, '') || path.sep, p);
    }
    async function studyCheckAs({ path: rel } = {}) {
        const a = studyPath(rel), dir = studyFolder(folderOf(a));
        // A study that names a region is checked against the part the 3D kernel builds (./studies.mjs `studyCheckHere`).
        const r = await studyCheckHere({ rel: nameOf(a), read: async n => { const t = await dir.read(n); if (t === null) throw refusal(`${folderOf(a)}/${n} does not exist`, 404); return t; }, materials: await materialTables(folderOf(a)), threeD: threeDOn, facePick: await loadFacePickCheck() });
        return { study: a, status: r.checks.some(c => c.status === 'fail') ? 'fail' : 'pass', checks: r.checks, part: r.part };
    }
    async function studyRunAs(who, { path: rel, keep } = {}) {
        const a = studyPath(rel), folder = folderOf(a), dir = studyFolder(folder);
        await mayWriteRuns(who, folder, 'study_run', a);
        const r = await runStudyHere({ rel: nameOf(a), read: async n => { const t = await dir.read(n); if (t === null) throw refusal(`${folder}/${n} does not exist`, 404); return t; }, sink: folderSink(dir.abs), materials: await materialTables(folder), threeD: threeDOn, fea, flow: { call: flow }, principal: who.principal, replica: here.hostId, keep });
        return { study: a, sweep: `${folder}/runs/${r.sweep}`, levels: r.levels.map(id => `${folder}/runs/${id}`), status: r.verdict.status, criteria: r.verdict.criteria, failed: r.verdict.checks.filter(c => c.status !== 'pass'), material: r.material, ran: r.ran };
    }
    async function studyResultsAs({ path: rel, quantity } = {}) {
        const a = studyPath(rel), folder = folderOf(a), dir = studyFolder(folder);
        const sweep = latestSweep(await dir.runs(), nameOf(a));
        if (!sweep)
            throw refusal(`${a} has no sweep yet: run it (study_run)`, 404);
        const checks = await dir.checks(sweep.id);
        const criteria = (checks?.criteria ?? []).filter(c => !quantity || c.quantity === quantity);
        return { study: a, sweep: `${folder}/runs/${sweep.id}`, status: checks?.status ?? 'unknown', criteria, checks: checks?.checks ?? [], material: checks?.material, inputs: checks?.inputs, evidence: (checks?.levels ?? []).map(id => `${folder}/runs/${id}/evidence`) };
    }
    /**
     * fab_slice: an STL or a 3D document of this computer sliced by the slicer kernel (./slicer.mjs `sliceFile`), for the
     * printer its device definition declares; the G-code (a resin printer's SL1 archive) written as write_file writes it
     * (a files grant, recorded first). A slicing setup (`.slice.tsx`) is run as it declares: its mesh, profile, overrides
     * and the printer of its unit; the arguments stand over it.
     */
    async function fabSliceAs(who, { path: rel, device, profile, overrides, out } = {}) {
        if (typeof rel !== 'string' || !rel)
            throw Error('path is a mesh (.stl), a 3D document in code or a slicing setup (.slice.tsx): an address, or a path in the folder');
        const definitionAt = async at => {
            const { drive, path: inDrive } = parseAddress(at);
            const text = await driveReader(here, drive).text(inDrive);
            if (text === null)
                throw refusal(`${at} does not exist`, 404);
            return readOntology(at, text, importNow(at));
        };
        const setupAt = named(rel);
        let a = setupAt, printer, setup = null;
        if (SLICE_SETUP.test(nameOf(setupAt))) {
            const { drive, path: inDrive } = parseAddress(setupAt), drv = driveReader(here, drive, { from: inDrive }), dir = inDrive.split('/').slice(0, -1).join('/');
            setup = await sliceSetup(nameOf(setupAt), async r => { const q = resolvePath(dir, r); if (q === null)
                throw refusal(`${r} is outside the drive of ${setupAt}`, 403); return drv.text(q); });
            a = resolveRef(setupAt, setupMesh(setup));
            profile ??= setup.profile;
            overrides = { ...(setup.params ?? {}), ...(overrides && typeof overrides === 'object' ? overrides : {}) };
            // The printer: the setup's device definition, else the unit's; a setup that names both names one printer.
            const own = device === undefined && setup.device ? resolveRef(setupAt, setup.device) : null;
            let unitAt = null;
            if (device === undefined && setup.machine?.unit) {
                const [world, uid] = String(setup.machine.unit).split('#'), worldAt = resolveRef(setupAt, world);
                const placed = ((await definitionAt(worldAt)).units ?? []).find(u => u.uid === uid);
                if (!placed?.device)
                    throw refusal(`${worldAt} places no unit ${uid} with a device`, 404);
                unitAt = resolveRef(worldAt, placed.device);
            }
            if (own && unitAt && own !== unitAt)
                throw refusal(`the setup's device ${setup.device} is not the device of its unit ${setup.machine.unit} (${unitAt}): name one printer`, 422);
            if (own ?? unitAt)
                printer = slicerPrinter(await definitionAt(own ?? unitAt), own ?? unitAt);
        }
        // What the part imports or places is read in its drive, from its folder, as every operation tool reads it.
        const abs = here.pathOf(a), { drive, path: inDrive } = parseAddress(a), drv = driveFiles(here, drive);
        if (device !== undefined) {
            if (typeof device !== 'string' || !device)
                throw Error('device is a ref to a device definition (definition.tsx), from the file or an address');
            const at = resolveRef(setupAt, device);
            printer = slicerPrinter(await definitionAt(at), at);
        }
        const sliced = await sliceFile({
            file: { name: nameOf(a), bytes: new Uint8Array(await readFile(abs).catch(() => { throw refusal(`${a} does not exist`, 404); })) },
            read: async r => { const q = resolvePath(inDrive.split('/').slice(0, -1).join('/'), r); return q === null ? null : drv.bytes(q).then(b => b && new Uint8Array(b), () => null); },
            kernel, tools: operationTools, slice: slicer,
            params: { ...(profile ? { profile } : {}), overrides: overrides && typeof overrides === 'object' ? overrides : {}, ...(printer ? { printer } : {}) },
        });
        const ext = sliced.sl1 ? 'sl1' : 'gcode', stem = nameOf(setupAt).replace(/\.(stl|3d\.(tsx|jsx|py|rs)|slice\.(tsx|jsx|py|rs))$/i, '');
        const target = out ? named(out) : resolveRef(setupAt, `${stem}.${ext}`);
        const written = await writeFileAs(who, { path: target, ...(sliced.sl1 ? { base64: Buffer.from(sliced.sl1).toString('base64') } : { text: sliced.gcode }), expect: await versionAt(here.pathOf(target)) });
        const { warnings, ...result } = sliced.result;
        return { ...(setup ? { setup: setupAt } : {}), file: a, [ext]: written.path, ...result, ...(warnings ? { warnings } : {}), ran: sliced.ran };
    }
    /**
     * threed_articulate: the pass of ./articulate.mjs on a photo of the folder, on this computer's 3D design service and
     * the person's provider accounts; the document, its data files and the mesh written as write_file writes, each
     * under a files grant and recorded with the principal. `articulateOptions.fetch` stands in for the providers (a test).
     */
    async function articulateAs(who, { path: rel, mesh, out, model, cap, source } = {}) {
        if (typeof rel !== 'string' || !rel)
            throw Error('path is a photo (.jpg, .png, .webp): an address, or a path in the folder');
        const a = named(rel), mime = PHOTO_TYPES[path.extname(nameOf(a)).toLowerCase()];
        if (!mime)
            throw Error(`the photo is a .jpg, .png or .webp (${a})`);
        const target = out ? named(out) : resolveRef(a, `${nameOf(a).replace(/\.[^.]+$/, '')}.3d.tsx`);
        if (!/\.3d\.tsx$/.test(nameOf(target)))
            throw Error(`out names a .3d.tsx (${target})`);
        const stem = nameOf(target).replace(/\.3d\.tsx$/, ''), bytesOf = async at => { const b = await readFile(here.pathOf(at)).catch(() => null); if (!b)
            throw refusal(`${at} does not exist`, 404); return b; };
        // Every write is admitted before anything is spent: a pass that cannot write its file does not run.
        await admitWrite(who, target, Buffer.alloc(0), {});
        const { createThreeDService } = await import('./threed.mjs');
        const { check } = await import('./check-cli.mjs');
        const service = createThreeDService({ root: fileURLToPath(new URL('../../../', import.meta.url)) });
        const held = await accountsHeld(secretsPath(dirs.user));
        try {
            const r = await articulate({
                image: await bytesOf(a), mime, glb: mesh ? await bytesOf(named(mesh)) : null, accounts: async service => held[service] ?? [],
                service: { ...service, stop() { } }, check, model: typeof model === 'string' && model ? model : ARTICULATE_MODEL, cap: Number.isFinite(cap) ? cap : 1,
                source: typeof source === 'string' ? source : null, meshName: `${stem}.glb`, stem, ...(articulateOptions.fetch ? { fetch: articulateOptions.fetch } : {}),
            });
            const put = async (at, bytes) => writeFileAs(who, { path: at, base64: Buffer.from(bytes).toString('base64'), expect: await versionAt(here.pathOf(at)) });
            const written = [await put(resolveRef(target, `${stem}.glb`), r.glb)];
            for (const [file, bytes] of Object.entries(r.files))
                written.push(await put(resolveRef(target, file), bytes));
            written.push(await writeFileAs(who, { path: target, text: r.code, expect: await versionAt(here.pathOf(target)) }));
            return { file: target, written: written.map(w => w.path), works: r.works, refused: r.refused, notes: r.notes, fit: r.fit, search: r.search, finished: r.finished, turns: r.turns, usd: { ...r.usd, total: Math.round((r.usd.fal + r.usd.model) * 1e6) / 1e6 } };
        }
        finally {
            service.close?.();
        }
    }
    /**
     * mech_engineer: the step of ./mech-engineer.mjs on a proposal of the folder, in a scratch folder on this computer's
     * 3D design service and the person's OpenRouter accounts; each file it made then written as write_file writes it,
     * under a files grant and recorded with the principal. Every write is admitted before anything is spent.
     */
    async function mechEngineerAs(who, { path: rel, out, stem, board, model, cap } = {}) {
        if (typeof rel !== 'string' || !rel)
            throw Error('path is a proposal (.json): an address, or a path in the folder');
        const a = named(rel), proposal = JSON.parse(await readFile(here.pathOf(a), 'utf8').catch(() => { throw refusal(`${a} does not exist`, 404); }));
        const folder = out ? named(out) : folderOf(a);
        const name = typeof stem === 'string' && stem ? stem : (String(proposal.title ?? 'Design').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'Design');
        const target = `${folder}/${name}.3d.tsx`;
        await admitWrite(who, target, Buffer.alloc(0), {});
        const { mkdtemp, readdir, rm: rmDir, cp } = await import('node:fs/promises');
        const scratch = await mkdtemp(path.join(os.tmpdir(), 'commandagi-engineer-'));
        const { createThreeDService } = await import('./threed.mjs');
        const root = fileURLToPath(new URL('../../../', import.meta.url));
        const threeD = createThreeDService({ root, token: randomBytes(24).toString('hex') });
        const held = await accountsHeld(secretsPath(dirs.user));
        try {
            if (board)
                await cp(path.dirname(here.pathOf(`${folder}/${board}`)), path.join(scratch, path.dirname(board)), { recursive: true });
            const result = await engineer({ root, dir: scratch, stem: name, proposal, board: board ?? null, accounts: async s => held[s] ?? [], service: await threeD.ensure(), printer: MECH_PRINTER, model: typeof model === 'string' && model ? model : MECH_MODEL, cap: Number.isFinite(cap) ? cap : 25 }).then(async r => ({ ...r, gates: await finalGates(scratch, r) }));
            const rec = engineeringRecord({ stem: name, proposal, board: board ?? null, printer: MECH_PRINTER, model: model ?? MECH_MODEL, result });
            const { writeFile: put } = await import('node:fs/promises');
            await put(path.join(scratch, 'engineering.json'), `${JSON.stringify(rec, null, 2)}\n`);
            const written = [];
            const walk = async (dir, prefix = '') => {
                for (const e of await readdir(dir, { withFileTypes: true })) {
                    const r = prefix ? `${prefix}/${e.name}` : e.name;
                    if (e.isDirectory())
                        await walk(path.join(dir, e.name), r);
                    else {
                        const at = `${folder}/${r}`;
                        written.push((await writeFileAs(who, { path: at, base64: (await readFile(path.join(dir, e.name))).toString('base64'), expect: await versionAt(here.pathOf(at)) })).path);
                    }
                }
            };
            await walk(scratch);
            return { design: target, record: `${folder}/engineering.json`, pass: rec.pass, problems: rec.problems, price: rec.price, written: written.length, turns: rec.turns, usd: rec.usd };
        }
        finally {
            threeD.close();
            await rmDir(scratch, { recursive: true, force: true });
        }
    }
    async function validateDesignAs(who, { folder: _f, draft = false, run: runIt = false, revise = false } = {}) {
        const folder = here.need(), dir = studyFolder(folder), act = { draft: !!draft, run: !!runIt, revise: !!revise };
        if ((act.draft || act.run || act.revise) && !who)
            throw Error(NO_PRINCIPAL);
        if (act.run || act.revise)
            await mayWriteRuns(who, folder, 'validate_design', `${folder}/design`);
        const tool = act.revise ? (await operationTools()).find(t => t.name === 'threed_set_parameter') : null;
        return validateDesign({
            files: dir, sink: folderSink(dir.abs), tables: await materialTables(folder), threeD: threeDOn, fea, principal: who?.principal, replica: here.hostId, act,
            setParameter: async (part, name, value) => {
                const out = await runOperationTool(tool, { path: `${folder}/${part}`, name, value }, who);
                if (out.isError)
                    throw Error(out.content?.[0]?.text ?? `threed_set_parameter refused ${part}`);
            },
            writeDraft: async (name, doc) => writeFileAs(who, { path: `${folder}/${name}`, text: await draftText(name, doc), expect: null }),
            // A gain search's result is a change proposal a person approves, never a write of the calibration.
            proposeChange: change => changeProposer.proposeChange(who, change),
        });
    }
    /**
     * evaluate_code: a code part run headless in the host's sandbox (./code.mjs), reading files relative to the code
     * file (on its drive). Writing the result (out) is write_file's act: a files grant covering it, recorded before it is written.
     */
    async function evaluateCodeAs(who, { path: rel, inputs, ir, out, expect } = {}) {
        if (typeof rel !== 'string' || !rel)
            throw Error('path is a code file: an address, or a path in the folder');
        const a = named(rel), { drive, path: p } = parseAddress(a), drv = driveFiles(here, drive);
        const read = async r => { const t = await drv.text(r); if (t === null)
            throw Error(`${address(drive, r)} does not exist`); return t; };
        // A video's media files are read as bytes, for the probe (code.mjs hydrateMedia): their own length and size.
        const readBytes = async r => drv.bytes(r);
        const result = await evaluateCodePart({ rel: p, inputs: inputs && typeof inputs === 'object' ? inputs : {}, read, readBytes, ir: ir !== false });
        if (out === undefined)
            return result;
        if (!who)
            throw Error(NO_PRINCIPAL);
        return { ...result, written: await writeFileAs(who, { path: out, text: JSON.stringify(result, null, 2) + '\n', expect: expect === undefined ? null : expect }) };
    }
    const pdf = pdfToolHandlers({
        named,
        bytesAt: a => { const { drive, path: p } = parseAddress(a); return driveFiles(here, drive).bytes(p); },
        refIn: (a, ref) => files.addressFor(ref, folderOf(a)),
        write: (who, args) => { if (!who)
            throw Error(NO_PRINCIPAL); return writeFileAs(who, args); },
        versionOf: bytes => versionOf(Buffer.from(bytes)),
        // A PDF in code runs in this host's sandbox, as evaluate_code runs it; what it declares is built by the engine.
        evaluate: async a => {
            const { drive, path: p } = parseAddress(a), drv = driveFiles(here, drive);
            const read = async r => { const t = await drv.text(r); if (t === null)
                throw Error(`${address(drive, r)} does not exist`); return t; };
            const [r] = (await evaluateCodePart({ rel: p, read, ir: true })).runs;
            if (r.error)
                throw Error(r.error);
            if (r.document?.format !== 'pdf')
                throw Error(`${a} declares ${r.document?.format ?? 'no document'}, not a PDF (<pdf>)`);
            return r.document.document;
        },
    });
    const characterArtOf = characterArt({
        named,
        bytesAt: a => { const { drive, path: p } = parseAddress(a); return driveFiles(here, drive).bytes(p); },
        // A 3D document: tessellated by the kernel, as fab_slice reads one; the files it names are read beside it.
        mesh3d: async a => {
            const abs = here.pathOf(a), dir = path.dirname(abs);
            const bytes = await readFile(abs).catch(() => { throw refusal(`${a} does not exist`, 404); });
            const read = async r => { const q = resolvePath('', r); return q === null ? null : readFile(path.join(dir, q)).then(b => new Uint8Array(b), () => null); };
            return meshStl({ file: { name: nameOf(a), bytes: new Uint8Array(bytes) }, read, kernel, tools: operationTools });
        },
    });
    const need = (m, what) => { if (!m) throw Error(`${what} are not available in this host`); return m; };
    // Augury's forecast stream on this host's runs (./forecasts.mjs, docs/forecasts.md).
    const forecasts = control ? createForecasts({ control, record: recordWrite }) : null;
    const controls = {
        agent_constraints: (p, a) => control.constraints(p, a),
        list_grants: (p) => control.grants(p),
        // The call takes `folder` as its own folder (the router's `here.run`), so a grant by folder is of that folder.
        grant: (p, a) => control.grant(p, a.files !== undefined || a.apps !== undefined || a.venues !== undefined ? { folder: here.folder(), ...a } : a),
        list_units: async (p, a) => ({ units: await control.units(a), sessions: await control.readable(p) }),
        // Every open is a session of the host's (./device-sessions.mjs) with the agent connected: a terminal's is a new one,
        // any other kind's is the session already open on the channel, if one is.
        open_channel: (p, a) => control.open(p, a),
        list_sessions: p => control.deviceSessions.list(p),
        attach_session: (p, a) => control.deviceSessions.attach(p, a),
        detach_session: (p, a) => control.deviceSessions.detach(p, a.connection),
        arm: (p, a) => control.arm(p, a),
        run_program: (p, a) => control.run(p, a),
        send_command: (p, a) => control.send(p, a),
        run_steps: (p, a) => runSteps(control, p, a.steps),
        read_channel: (p, a) => control.read(p, a),
        stop: (p, a) => computerRouting.stop(p, a),
        stop_unit: (p, a) => control.stopUnit(p, a),
        unit_zeros: (p, a) => control.zeros(p, { session: a.session, ...(a.reference ? { reference: a.reference } : {}), ...(a.bound !== undefined ? { bound: a.bound } : {}) }),
        request_frame: (p, a) => control.frame(p, { session: a.session, expedite: a.expedite === true }),
        // The opener's close ends the session; anyone else's lets go (control.close). detach_session lets go of one connection.
        close_channel: (p, a) => computerRouting.close(p, a),
        close_run: (p, a) => control.closeRun(p, a),
        follow_start: (p, a) => need(follow, 'follow policies').start(p, a),
        follow_stop: (p, a) => need(follow, 'follow policies').stop(p, a),
        follow_status: (p, a) => need(follow, 'follow policies').status(a),
        robot_connect: (p, a) => !a?.world ? ({ drivers: SUPPORTED_ROBOT_DRIVERS }) : connectRobot({ control, endpointsFile: endpointsPath(dirs.user), grantsFile: grantsPath(dirs.user), principal: p.principal ?? p, grantedBy: p.principal ?? p, world: a.world, unit: a.unit, channel: a.channel, reality: a.reality ?? 'simulation', endpoint: a.endpoint ?? null, config: a.config ?? {}, grantHours: a.grantHours ?? null, grantNote: a.grantNote ?? 'robot_connect', arm: a.arm === true }),
        robot_command: (p, a) => sendRobotCommand({ control, principal: p, session: a.session, joints: a.joints ?? null, atMm: a.atMm ?? null, down: a.down !== false, gripper: a.gripper ?? null, trajectory: a.trajectory ?? null, stop: a.stop === true, awaitGoal: a.awaitGoal !== false }),
        forecast_commit: (p, a) => need(forecasts, 'the forecast stream').commit(p, a),
        forecast_resolve: (p, a) => need(forecasts, 'the forecast stream').resolve(p, a),
        forecast_track: (p, a) => need(forecasts, 'the forecast stream').track(p, a),
        // Test plans and firmware rollouts (./testplans.mjs, ./rollouts.mjs): every action in them goes through control.
        testplan_check: (p, a) => need(testplans, 'test plans').check(a),
        testplan_run: (p, a) => need(testplans, 'test plans').run(p, a),
        testplan_history: (p, a) => need(testplans, 'test plans').history(a),
        rollout_check: (p, a) => need(rollouts, 'rollouts').check(a),
        rollout_start: (p, a) => need(rollouts, 'rollouts').start(p, a),
        rollout_advance: (p, a) => need(rollouts, 'rollouts').advance(p, a),
        rollout_retry: (p, a) => need(rollouts, 'rollouts').retry(p, a),
        rollout_rollback: (p, a) => need(rollouts, 'rollouts').rollback(p, a),
        rollout_status: (p, a) => need(rollouts, 'rollouts').status(a),
        rollout_close: (p, a) => need(rollouts, 'rollouts').close(p, a),
        // The device network (./network.mjs, ./relay.mjs): the paired hosts, and calls to them as the proven principal.
        list_hosts: async () => {
            const r = reach();
            if (!r)
                throw Error('the device network is not available in this host');
            const s = await r.network.state({ account: true });
            return { self: { id: s.self.id, name: s.self.name, relay: s.self.relay }, peers: s.peers, account: { state: s.account.state, ...(s.account.reason ? { reason: s.account.reason } : {}) } };
        },
        host_call: async (p, a) => {
            const r = reach();
            if (!r)
                throw Error('the device network is not available in this host');
            if (!HOST_CALL_METHODS.includes(a.method))
                throw Error(`host_call is one of ${HOST_CALL_METHODS.join(', ')}`);
            // Every call there is made by THIS principal: its own credential (the one this connection presented) is
            // exchanged at the platform for an account credential naming it, for that one host (relay.mjs credentialFor;
            // the person's is never lent to it), so it reads and acts only where that host's standing grants, made by the
            // account, name it — and that host records it as `by`.
            return { answer: (await r.relay.call(String(a.host ?? ''), a.method, a.args ?? {}, { as: p })) ?? null };
        }
    };
    /** The structured routes beside a session (./computer-routing.mjs): a browser tab or a terminal of the same unit. */
    const computerRouting = createComputerRouting(control);
    /** Both doors use the same execution; HTTP keeps PNG bytes as base64 in JSON. */
    async function computerResult(name, a, who) {
        const session = String(a.session ?? '');
        if (name === 'computer_screenshot')
            return computerRouting.send(who, { session, via: a.via, record: { verb: 'screenshot' } });
        if (name === 'computer_act') {
            if (a.choose !== undefined) {
                if (a.action !== undefined || a.actions !== undefined || a.mode !== undefined) throw Error('choose takes the next step; omit action, actions and mode');
                if (!a.choose || typeof a.choose.goal !== 'string' || !a.choose.goal.trim() || a.choose.goal.length > 4000) throw Error('choose needs a goal of 1 to 4000 characters');
                if (!models) throw Error('the single-task models are not available in this host');
                const seen = await computerRouting.send(who, { session, via: a.via, record: { verb: 'observe' } });
                const candidates = seen.elements.filter(e => e.actions.includes('press') && e.rect).slice(0, 255);
                if (!candidates.length) throw Error('no legal clickable table items; use the planner to recover');
                const criteria = Object.fromEntries(candidates.map(e => [e.id, `${e.role} ${JSON.stringify(e.name)}`]));
                const out = await models.run(toolCall('decide', { model: 'typesafe/jev-1.13', state: seen.outline, questions: { next: { type: 'choice', instructions: a.choose.goal, criteria } } }));
                const selected = out.result.answers.next.choice;
                if (!candidates.some(e => e.id === selected)) throw Error('the chooser did not select a legal table item');
                const target = candidates.find(e => e.id === selected).rect;
                const { png, ...r } = await computerRouting.send(who, { session, via: a.via, record: { ...(seen.route?.driver === 'cdp-tab' ? { verb: 'press', element: selected, basis: seen.basis } : { verb: 'click', x: Math.round(target.x + target.width / 2), y: Math.round(target.y + target.height / 2), basis: seen.frame.id }), ...(a.choose.expect !== undefined ? { expect: a.choose.expect } : {}), image: a.screenshot === true } });
                return { ...r, ...(png ? { png } : {}), choice: { element: selected, modelCalls: 1, ms: out.ms, usage: out.usage } };
            }
            if (a.mode !== undefined && a.mode !== 'fast') throw Error('mode is "fast" or omitted');
            if (a.mode === 'fast' && a.actions === undefined)
                throw Error('mode: "fast" takes an ordered script; pass actions, or omit mode for one action');
            if (a.actions !== undefined) {
                if (a.action !== undefined) throw Error('choose action or actions');
                return executeSequence(a.actions, (action, index) => computerRouting.send(who, { session, via: a.via, record: { ...action, image: (a.screenshot === true || (a.mode !== 'fast' && a.screenshot !== false)) && index === a.actions.length - 1 } }));
            }
            if (!a.action || typeof a.action !== 'object')
                throw Error('computer_act takes action: { verb, ... }');
            return computerRouting.send(who, { session, via: a.via, record: { ...a.action, image: a.screenshot !== false } });
        }
        if (name === 'computer_annotate') {
            const record = { verb: 'annotate', ...(a.code !== undefined ? { code: a.code } : {}), ...(a.drawing !== undefined ? { drawing: a.drawing } : {}), ...(a.ttlMs !== undefined ? { ttlMs: a.ttlMs } : {}) };
            const { svg: _svg, ...r } = await control.send(who, { session, record });
            return r;
        }
        throw Error(`unknown tool ${name}`);
    }
    /** MCP presents PNG as image content; HTTP returns the raw result. */
    async function computerTool(name, a, who) {
        const { png: shot, ...r } = await computerResult(name, a, who);
        const png = shot ?? r.results?.at(-1)?.png;
        if (r.results) r.results = r.results.map(({ png: _png, ...step }) => step);
        // The tree is an outline an agent reads and acts on by id, not a payload to parse.
        const text = ['elements', 'observed'].includes(r.status) ? (r.outline ?? r.text) : JSON.stringify(r);
        return { content: [{ type: 'text', text }, ...(png ? [{ type: 'image', data: png, mimeType: 'image/png' }] : [])], ...(r.status === 'observed' ? { structuredContent: r } : {}), ...(r.ok === false ? { isError: true } : {}) };
    }
    /** A thread message is said as the verified principal; a different `agent` argument is refused (pure). */
    function sayAs(args, who) {
        if (!who)
            throw Error(NO_PRINCIPAL);
        if (!who.principal.startsWith('agent:'))
            throw Error(`thread_say speaks as an agent; ${who.principal} is not one`);
        const agent = who.principal.slice('agent:'.length);
        if (args?.agent !== undefined && args.agent !== agent)
            throw Error(`this connection is ${who.principal}; it cannot speak as agent:${args.agent}`);
        return { ...args, agent };
    }
    /**
     * A declared operation's call: read as its op panel reads its form, then run with this host's context. A world
     * operation's world is the file named by `world` (or, for world_create, the call's folder holds the new one) and
     * each edit is written into the world's code against the version read (a change made elsewhere in between
     * refuses it).
     */
    async function runDeclared(tool, args, who) {
        const { op, agent, host } = tool.declared;
        // An operation that makes or moves authority needs a proven principal, a person or an agent alike (2026-10-31).
        if (op.authority && !who?.principal)
            throw Error(`${tool.name} makes or moves authority: ${NO_PRINCIPAL}`);
        const call = (await declared()).L.readOperationCall(op, agent, args);
        if (!call.ok)
            throw Error(`${tool.name}: ${call.message}`);
        if (!HOSTS[host])
            throw Error(`${tool.name}: this host has no handler "${host}"`);
        return HOSTS[host](op, call, who, tool.name);
    }
    /** What gives a declared operation's `run` its context on this host, by the `host` its declaration names. */
    const HOSTS = { world: worldHost, device: deviceHost, git: gitHost, network: networkHost, company: companyHost, run: runHost };
    /**
     * A run's operation (domain/world/run-operations.js): a thread of the file `of` names (or of nothing), or the run
     * `run` names forked: a simulated run of the same file. This host's recorder writes the run (./control.mjs) and
     * holds it open here. Each needs a proven principal and is recorded with it (writes.jsonl) after every check and
     * before the run is written; neither sends anything to a device or makes a grant.
     */
    async function runHost(op, call, who) {
        if (!control)
            throw Error('device control is not available in this host');
        if (!who)
            throw Error(NO_PRINCIPAL);
        const ctx = {
            startThread: (title, reality) => control.thread(who, { of: call.target.of === undefined ? undefined : named(call.target.of), title, reality, record: of => recordWrite(who, { action: 'run_start_thread', of, ...(title ? { title } : {}), ...(call.target.reality ? { reality: call.target.reality } : {}) }) }),
        };
        if (call.target.run !== undefined) {
            const parent = await control.runAt(call.target.run);
            ctx.fork = t => control.fork(who, { parent, t, record: (of, at) => recordWrite(who, { action: 'run_fork', run: parent.address, of, at }) });
        }
        return op.run(call.params, ctx);
    }
    /** The run folder of a thread this host holds (run_start_thread) that a thread tool's `run` names, or null: then the page's open run answers. */
    function heldThread(runRef) {
        if (!control || typeof runRef !== 'string' || !runRef)
            return null;
        try {
            const held = control.heldAt(runRef);
            return held.kept === 'thread' ? `${held.root}/runs/${held.writer.id}` : null;
        }
        catch {
            return null;
        }
    }
    /**
     * A company's operation (domain/world/company-operations.js): the company is the code file named by `company`, run
     * in this host's sandbox; its files are read and written by a ref from that file's folder. It needs a proven
     * principal. A file is written whole through write_file's door, as the tool: an operation checks everything before
     * it writes (a refusal writes nothing), so what it writes is held until it returns, and the door admits every file
     * before the first is written.
     */
    async function companyHost(op, call, who, tool) {
        if (!who)
            throw Error(NO_PRINCIPAL);
        const a = named(call.target.company), { drive, path: p } = parseAddress(a), drv = driveFiles(here, drive);
        const source = await drv.text(p);
        if (source === null)
            throw Error(`${a} does not exist`);
        const declared = await declareCompany(p.split('/').pop(), source).catch(() => null);
        if (!declared)
            throw Error(`${a} declares no company`);
        const company = declared.company, problems = validateCompany(company), held = new Map(), written = [];
        if (problems.length)
            throw Error(`${a}: ${problems.join(' ')}`);
        const writer = await companyWriter(p.split('/').pop(), source, declared), self = address(drive, p), selfVersion = await versionAt(here.pathOf(self));
        const at = ref => {
            const r = resolveCompanyRef(p, ref);
            if (!r)
                throw Error(`${ref} is not a path from the company file's folder`);
            return r.address ?? address(drive, r.path);
        };
        const read = async ref => { const b = at(ref), { drive: d, path: q } = parseAddress(b); return held.get(b) ?? driveFiles(here, d).text(q); };
        // The catalog files of the company's places and the places above them, as they ship; the currency of its
        // jurisdiction is the first along that one's chain.
        let currency = null;
        const catalog = new Map();
        try {
            for (const start of [company.entity?.jurisdiction, ...(company.entity?.operatesIn ?? [])])
                for (let code = start; code && !catalog.has(code);) {
                    const text = await driveFiles(here, 'cloud://home/user-commandagi/global').text(`jurisdictions/${code}.json`);
                    if (text === null)
                        break;
                    catalog.set(code, JSON.parse(text));
                    code = catalog.get(code).parent;
                }
            currency = jurisdictionChain(company.entity?.jurisdiction, code => catalog.get(code) ?? null).map(j => j.currency).find(Boolean) ?? null;
        }
        catch { /* no entity, or a jurisdiction the catalog does not have: no default currency */ }
        const day = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const ctx = {
            company, currency, read, catalog: Object.fromEntries(catalog), by: who.principal,
            async write(ref, text) { held.set(at(ref), text); },
            // The names of the files directly in a folder (company-finance-operations.js counts the people by it).
            async list(ref) {
                const { drive: d, path: q } = parseAddress(at(ref)), dir = q.replace(/\/+$/, '');
                return (await driveFiles(here, d).list(dir)).map(x => x.slice(dir.length + 1)).filter(x => x && !x.includes('/'));
            },
            today: () => day(new Date()), now: () => new Date().toISOString(), uuid: () => randomUUID(),
            // A group's entities are company files by refs from this one (docs/company-substrate.md § entities), also above
            // its folder (`../Other/B.company.tsx`).
            companyFile: p.split('/').pop(),
            async companyAt(ref) {
                const text = await read(ref);
                if (text === null)
                    return null;
                return (await declareCompany(parseAddress(at(ref)).path.split('/').pop(), text))?.company ?? null;
            },
            // The edited company is written into this file's code in its own language, with the plain files: held
            // until the operation returns, so a refused edit writes nothing.
            async saveCompany(next) {
                held.set(self, await writer.text(next));
            },
            companyCode: (c, title) => writer.fresh(c, title),
            // A paper's template: document-templates/<kind>.md in the company's folder or a folder above it, else what ships.
            async template(kind) {
                const dirs = p.split('/').slice(0, -1);
                for (let n = dirs.length; n >= 0; n--) {
                    const found = await driveFiles(here, drive).text([...dirs.slice(0, n), 'document-templates', `${kind}.md`].join('/'));
                    if (found !== null)
                        return found;
                }
                return driveFiles(here, 'cloud://home/user-commandagi/global').text(`document-templates/${kind}.md`);
            },
            // A brand's operations (domain/world/company-brand.js): its code run and written in its language, a
            // check's lookups over this computer's network, a key from this host's service accounts.
            declare: (ref, text) => readOntology(at(ref), text, driveFiles(here, drive).importText),
            code: (ref, doc, previous) => ontologyText(at(ref), doc, previous, driveFiles(here, drive).importText),
            fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }),
            secret: (service, field) => heldField(secretsPath(dirs.user), `${service}.${field}`),
        };
        const result = await op.run(call.params, ctx);
        for (const [b, text] of held)
            await admitWrite(who, b, Buffer.from(text), { action: tool });
        // All of its files or none: what was there before is kept, and a write that fails puts back the ones before it.
        const before = new Map();
        for (const b of held.keys()) {
            const { drive: d, path: q } = parseAddress(b);
            before.set(b, await driveFiles(here, d).text(q));
        }
        try {
            for (const [b, text] of held)
                written.push({ file: b, version: (await writeFileAs(who, { path: b, text, expect: b === self ? selfVersion : await versionAt(here.pathOf(b)) }, { action: tool })).version });
        }
        catch (e) {
            const stuck = [];
            for (const w of written.reverse()) {
                const was = before.get(w.file);
                try {
                    if (was === null)
                        await removeFileAs(who, { path: w.file, expect: w.version }, { action: tool });
                    else
                        await writeFileAs(who, { path: w.file, text: was, expect: w.version }, { action: tool });
                }
                catch (r) {
                    stuck.push(`${w.file} (${r.message})`);
                }
            }
            written.length = 0;
            throw stuck.length ? Object.assign(Error(`${e.message}; these files of the call could not be put back: ${stuck.join(', ')}`), e) : e;
        }
        return { ...result, written };
    }
    const TALENT_OP_BY_TOOL = new Map(TALENT_MCP_TOOLS.map(t => [t.name, TALENT_OPERATIONS.find(op => op.id === t.operationId)]));
    async function talentToolAs(who, toolName, rawArgs) {
        const op = TALENT_OP_BY_TOOL.get(toolName);
        if (!op)
            throw Error(`unknown talent tool: ${toolName}`);
        if (!op.readOnly && !who)
            throw Error(NO_PRINCIPAL);
        const { folder: _folder, ...params } = rawArgs ?? {};
        const held = new Map(), written = [];
        const at = ref => named(String(ref));
        const read = async ref => {
            const b = at(ref), { drive: d, path: q } = parseAddress(b);
            return held.get(b) ?? driveFiles(here, d).text(q);
        };
        const day = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const ctx = {
            by: who?.principal ?? null,
            read,
            async write(ref, content) { held.set(at(ref), content); },
            async list(ref) {
                const { drive: d, path: q } = parseAddress(at(ref)), dir = q.replace(/\/+$/, '');
                return (await driveFiles(here, d).list(dir)).map(x => x.slice(dir.length + 1)).filter(x => x && !x.includes('/'));
            },
            today: () => day(new Date()),
            now: () => new Date().toISOString(),
            uuid: () => randomUUID(),
        };
        const result = await op.run(params, ctx);
        if (held.size === 0)
            return result;
        for (const [b, content] of held)
            await admitWrite(who, b, Buffer.from(content), { action: toolName });
        const before = new Map();
        for (const b of held.keys()) {
            const { drive: d, path: q } = parseAddress(b);
            before.set(b, await driveFiles(here, d).text(q));
        }
        try {
            for (const [b, content] of held)
                written.push({ file: b, version: (await writeFileAs(who, { path: b, text: content, expect: await versionAt(here.pathOf(b)) }, { action: toolName })).version });
        }
        catch (e) {
            const stuck = [];
            for (const w of written.reverse()) {
                const was = before.get(w.file);
                try {
                    if (was === null)
                        await removeFileAs(who, { path: w.file, expect: w.version }, { action: toolName });
                    else
                        await writeFileAs(who, { path: w.file, text: was, expect: w.version }, { action: toolName });
                }
                catch (r) {
                    stuck.push(`${w.file} (${r.message})`);
                }
            }
            written.length = 0;
            throw stuck.length ? Object.assign(Error(`${e.message}; these files of the call could not be put back: ${stuck.join(', ')}`), e) : e;
        }
        return { ...result, written };
    }
    /**
     * The files grant a declared world or definition operation writes `targets` under: one for each, checked before
     * anything is written, so a call that writes two files writes neither when one is not covered.
     */
    async function grantsFor(who, targets) {
        if (!who)
            throw Error(NO_PRINCIPAL);
        const grants = await readGrants(grantsPath(dirs.user));
        for (const t of targets)
            await writeTarget(here, t); // what ships, and what this host does not write, is refused by name first
        return new Map(targets.map(t => [t, authorizeWrite(grants, { principal: who.principal, account: who.account, target: t })]));
    }
    /** What a declared operation records in writes.jsonl before it writes `a` (as write_file records it). */
    const recordOp = (who, tool, grant, a, bytes) => (from, to) => recordWrite(who, { grant: grant.id, action: tool, path: a, from, to, size: bytes.length });
    /**
     * A definition's operation: the definition is the file named by `device`; the edit is written into its code against
     * the version read (a change made elsewhere in between refuses it; what ships is read-only), under a files grant
     * covering it and recorded with the principal before it is written.
     */
    async function deviceHost(op, call, who, tool) {
        const a = named(call.target.device), grants = await grantsFor(who, [a]), expect = await versionAt(here.pathOf(a)), written = [];
        const device = await files.device(a).catch(e => { throw Error(`no device definition at ${a} (${e.message})`); });
        const ctx = {
            device,
            async edit(change) {
                const at = await writeTarget(here, a), previous = await readFile(at, 'utf8'), before = await readOntology(a, previous, importNow(a)), after = change(before);
                const bytes = Buffer.from(await ontologyText(a, after, previous, importNow(a)));
                written.push({ device: a, version: await writeExpectedFile(at, a, expect, bytes, recordOp(who, tool, grants.get(a), a, bytes)) });
            },
        };
        return { ...await op.run(call.params, ctx), written };
    }
    /** A git operation: the git tool of its name (gitToolAs), with the arguments its form read. */
    async function gitHost(op, call, who, tool) {
        return op.run(call.params, { createBranch: name => gitToolAs(who, tool, { name }) });
    }
    /** A network operation (pairing): this host's device network, for a proven principal (runDeclared: authority). */
    async function networkHost(op, call) {
        const r = reach();
        if (!r)
            throw Error('the device network is not available in this host');
        return op.run(call.params, { accept: link => r.network.accept({ link }) });
    }
    /**
     * A world's operation: each world it changes is written into its code against the version read, under a files grant
     * covering it and recorded with the principal before it is written.
     */
    async function worldHost(op, call, who, tool) {
        if (!who)
            throw Error(NO_PRINCIPAL);
        const read = async a => ({ world: await files.world(a), version: await versionAt(here.pathOf(a)) });
        const target = call.target.world !== undefined ? await read(named(call.target.world)) : null;
        const known = new Map(target ? [[target.world.id, target]] : []);
        if (!target)
            for (const w of (await files.worldsAlong(here.folder())).worlds)
                known.set(w.id, { world: w, version: null });
        if (call.params.from !== undefined && !isAddress(call.params.from))
            call.params.from = named(call.params.from);
        if (call.params.from !== undefined && !known.has(call.params.from) && !/\.3d\.tsx$/.test(call.params.from))
            known.set(call.params.from, await read(call.params.from).catch(() => ({ world: null })));
        const worlds = [...known.values()].map(k => k.world).filter(Boolean), written = [];
        const ctx = {
            world: target?.world ?? null, worlds,
            async definition(ref) {
                const a = isAddress(ref) ? ref : resolveRef(target.world.address, ref);
                try {
                    return { address: a, def: await files.device(a) };
                }
                catch (e) {
                    throw Error(`no device definition at ${a} (${e.message})`);
                }
            },
            async edit(change) {
                const before = new Set(worlds), changed = change({ worlds }).worlds.filter(w => !before.has(w));
                const grants = await grantsFor(who, changed.map(w => w.address));
                const edits = [];
                for (const next of changed) {
                    const a = next.address, at = await writeTarget(here, a), expect = known.has(a) ? known.get(a).version ?? await versionAt(at) : null;
                    // A world is code: a new file is written whole, a change as the smallest edit of the text it replaces.
                    const previous = expect === null ? '' : await readFile(at, 'utf8').catch(() => '');
                    edits.push({ a, at, expect, bytes: Buffer.from(await ontologyText(a, JSON.parse(exportWorld(next)), previous, importNow(a))) });
                }
                for (const { a, at, expect, bytes } of edits)
                    written.push({ world: a, version: await writeExpectedFile(at, a, expect, bytes, recordOp(who, tool, grants.get(a), a, bytes)) });
            },
            // A design a world is made from (world_create), read as the 3D service reads it.
            design: a => files.design(a),
            // A world's new model (world_create from a design): a new file, refused when one is there.
            async writeModel(model, code) {
                const grants = await grantsFor(who, [model]);
                const at = await writeTarget(here, model), bytes = Buffer.from(code);
                written.push({ model, version: await writeExpectedFile(at, model, null, bytes, recordOp(who, tool, grants.get(model), model, bytes)) });
            },
            // The world's model with a file placed in it (world_mount_part): written whole, against the version read.
            async placeInModel(file) {
                const w = target.world, model = resolveRef(w.address, w.model ?? WORLD_MODEL_FILE);
                // The world is written after the model: both are covered before either is written.
                const grants = await grantsFor(who, [model, w.address]);
                const at = await writeTarget(here, model), expect = await versionAt(at), text = expect === null ? '' : await readFile(at, 'utf8');
                const part = { ref: refFrom(model, file) }, code = expect === null ? newWorldModel(w.name, part) : withPlacedFile(text, part);
                if (code === null)
                    throw Error(`${model} has no <assembly> or <part> to place ${nameOf(file)} in: place it from the 3D editor`);
                const bytes = Buffer.from(code);
                written.push({ model, version: await writeExpectedFile(at, model, expect, bytes, recordOp(who, tool, grants.get(model), model, bytes)) });
                return { node: placedPartId(text, part.ref), model };
            },
            async freeAddress(name) {
                const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'world';
                for (let n = 1;; n++) {
                    const a = files.addressFor(`worlds/${slug}${n > 1 ? `-${n}` : ''}/world.tsx`, here.folder());
                    if (!known.has(a) && await versionAt(here.pathOf(a)) === null)
                        return a;
                }
            },
        };
        return { ...await op.run(call.params, ctx), written };
    }
    /**
     * An editor's operation on a file (operationTools): the file read, the operation run as its op panel would run it,
     * and what it says to write written as write_file writes (a files grant, recorded with the principal first). The
     * file's version is the one read here: if it changed while the operation ran, nothing is written. A file the
     * operation makes (an export) gets a free name beside the file, as the editors' exports do: it replaces nothing.
     */
    async function runOperationTool(tool, args, who) {
        // A tool whose surface names no file (Create a PDF) acts in the folder its call is about.
        const onFile = !!tool.inputSchema.properties.path, ref = args.path;
        if (onFile && (typeof ref !== 'string' || !ref))
            throw Error(`${tool.name}: path is required (the file: an address, an absolute path, or a path relative to the folder)`);
        if (!tool.readOnly && !who)
            throw Error(NO_PRINCIPAL);
        const a = onFile ? named(ref) : null, { drive, path: p } = parseAddress(a ?? here.folder()), drv = driveFiles(here, drive), dir = onFile ? p.split('/').slice(0, -1).join('/') : p;
        const bytes = onFile ? await drv.bytes(p) : null;
        if (onFile && bytes === null)
            throw refusal(`${a} does not exist`, 404);
        const version = onFile ? versionOf(Buffer.from(bytes)) : null;
        const siblings = async () => (await readdir(here.pathOf(address(drive, dir)), { withFileTypes: true }).catch(() => [])).filter(e => e.isFile()).map(e => e.name);
        const io = {
            // A path from the file's folder. An address is read too, as read_file reads it (a device definition a
            // check names: cloud://home/user-commandagi/global/devices/…), and a file of the platform's shipped KiCad libraries (a part's
            // 3D model, when the board's folder has no copy); no answer from the platform is no file.
            read: async rel => {
                if (rel.startsWith(`${KICAD_LIBRARY_ADDRESS}/`))
                    return platformSource(platform).read(rel.slice(KICAD_LIBRARY_ADDRESS.length + 1)).catch(() => null);
                if (isAddress(rel)) {
                    const at = parseAddress(rel);
                    return driveFiles(here, at.drive).bytes(at.path);
                }
                const q = resolvePath(dir, rel);
                return q === null ? null : drv.bytes(q);
            },
            siblings,
            list: async rel => { const q = resolvePath(dir, rel); return q === null ? [] : (await readdir(here.pathOf(address(drive, q)), { withFileTypes: true }).catch(() => [])).map(e => ({ name: e.name, directory: e.isDirectory() })); },
            files: async () => (await drv.list(dir)).map(f => dir ? f.slice(dir.length + 1) : f),
            kernel,
            // The fea kernel as the host places it (`kernels.fea.place`): the quad mesh export's Gmsh.
            fea,
            pdfEngine,
            // A task's hold names its thread by run id (HostIO.thread), as the loop reads it; `who.run` is the run's address.
            thread: who?.run ? who.run.split('/').pop() : null,
            addressOf: rel => address(drive, resolvePath(dir, rel) ?? rel),
        };
        const out = await tool.run(onFile ? { name: nameOf(a), bytes } : null, args, io);
        const result = out.result && typeof out.result === 'object' && !Array.isArray(out.result) ? out.result : { result: out.result };
        if (out.error)
            return { ...text(result), isError: true };
        const writes = out.writes ?? [];
        if (!writes.length)
            return text(result);
        if (!who)
            throw Error(NO_PRINCIPAL);
        if (onFile && await versionAt(here.pathOf(a)) !== version)
            throw refusal(`${a} changed elsewhere while ${tool.name} ran; nothing was written`, 412);
        // A write that names what its run read (a task's file, its parent's) is written only while the file is still
        // that: every one is checked before the first is written, so no part of the outcome lands alone.
        const versionRead = w => w.read ? versionOf(Buffer.from(w.read)) : null;
        for (const w of writes.filter(w => w.read !== undefined)) {
            const q = resolvePath(dir, w.path);
            if (q !== null && await versionAt(here.pathOf(address(drive, q))) !== versionRead(w))
                throw refusal(`${address(drive, q)} changed elsewhere while ${tool.name} ran; nothing was written`, 412);
        }
        const written = [], taken = new Set(await siblings());
        for (const w of writes) {
            const made = w.made === true && !w.path.includes('/') ? freeName(w.path, taken) : w.path, q = resolvePath(dir, made);
            if (q === null)
                throw refusal(`${tool.name} would write ${w.path}, outside the file's drive; nothing more was written`, 403);
            taken.add(made);
            // The file itself as it was read: an operation that changed nothing in it writes nothing.
            const own = onFile && q === p;
            if (own && Buffer.from(w.bytes).equals(Buffer.from(bytes)))
                continue;
            const target = address(drive, q);
            // A file the operation moved away (a task's delete to the Trash): its copy is a write before this one.
            if (w.remove) {
                written.push(await removeFileAs(who, { path: target, expect: versionRead(w) }));
                continue;
            }
            written.push(await writeFileAs(who, { path: target, base64: Buffer.from(w.bytes).toString('base64'), expect: own ? version : w.made ? null : w.read !== undefined ? versionRead(w) : await versionAt(here.pathOf(target)) }));
        }
        return text({ ...result, written });
    }
    /**
     * The folder a tool call is about (./here.mjs): its `folder` argument, else the folder of the session that asks (an
     * agent CLI's thread), else the page's focus. A screen tool (ui) takes none: it acts on what the page shows.
     */
    async function call(name, args, who) {
        const tool = (await listed()).find(t => t.name === name) ?? (await unlisted()).find(t => t.name === name);
        if (!tool) {
            // A name that is no tool here may be an operation tool this installation did not build: say so.
            const unbuilt = await operationTools().then(() => null, e => e.message);
            return { ...text(unbuilt ? `unknown tool ${name} (${unbuilt})` : `unknown tool ${name}`), isError: true };
        }
        // A wrong name is no argument: say so, never run as if it took effect. A tool declared from an operation on a file
        // reads its own form once it may run (it acts for a principal, or it only reads). One on no file reads its own form only
        // when it writes (task_create names every problem at once); a read (task_get, project_list) has its schema as its form, and is checked here: it acts in the call's folder, which
        // is resolved before it runs, and a call that names no folder must still hear which argument it gave wrongly.
        const unnamed = tool.form || tool.declared || (tool.operation && (tool.inputSchema?.properties?.path ? who || tool.readOnly : who && !tool.readOnly)) || UNREAD_ARGUMENTS.has(name) || !args || typeof args !== 'object' ? [] : Object.keys(args).filter(k => k !== 'folder' && !Object.hasOwn(tool.inputSchema?.properties ?? {}, k));
        if (unnamed.length)
            return { ...text(`${name} takes no argument ${unnamed.map(k => `"${k}"`).join(', ')}; it takes: ${[...new Set([...Object.keys(tool.inputSchema?.properties ?? {}), 'folder'])].join(', ')}. Nothing was done.`), isError: true };
        if (ACCOUNT_TASK_TOOLS.has(name) && args && typeof args === 'object' && args.account !== undefined) {
            const { folder: _folder, ...rest } = args;
            return accountTask(name, rest, who).catch(e => ({ ...text(e.message ?? String(e)), isError: true }));
        }
        // A self-thread tool is about the thread the turn runs in; its `folder` is what it mounts, not the call's folder.
        if (tool.ui || tool.thread || !here)
            return answer(tool, name, args, who);
        const { folder: asked, ...rest } = args ?? {};
        try {
            const scope = asked !== undefined ? here.resolve(String(asked)) : who?.folder ? here.resolve(who.folder) : null;
            // A member's credential fences the thread's mounted folder off from every tool but task_update (./thread-tasks.mjs).
            return await here.run(scope, () => answer(tool, name, rest, who), name === 'task_update' ? null : who?.fence ?? null);
        }
        catch (e) {
            return { ...text(e.message ?? String(e)), isError: true };
        }
    }
    /**
     * A task tool of an org's tasks (`account`), answered by the platform's MCP as this host's account: the same tool,
     * the same arguments, the platform's answer. A write needs a principal here and is recorded with it before it is sent.
     */
    async function accountTask(name, args, who) {
        if (name !== 'task_get' && !who)
            throw Error(NO_PRINCIPAL);
        const { api, apiKey } = await platform();
        if (!api || !apiKey)
            throw refusal(`${name}: account names an org's tasks, which are the platform's, and this host is signed in to no account: sign it in (commandagi login)`, 401);
        if (name !== 'task_get')
            await recordWrite(who, { action: name, org: String(args.account), via: 'platform' });
        const res = await fetch(`${api.replace(/\/+$/, '')}/v1/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
        const reply = await res.json().catch(() => null);
        if (!reply?.result)
            throw Error(`${name}: the platform answered ${res.status}${reply?.error?.message ? `: ${reply.error.message}` : ''}`);
        return reply.result;
    }
    /**
     * Fleet MCP tools (./fleet-cli.mjs `runFleetAction`): unified inventory, prompting, screen capture (with MCP image
     * content block), replies, safing stop, cloud environments, and harnesses.
     */
    async function fleetToolAs(name, who, args = {}) {
        let argv;
        if (name === 'fleet_list') {
            argv = ['ls'];
            if (args.kind !== undefined)
                argv.push('--kind', String(args.kind));
        }
        else if (name === 'fleet_prompt') {
            const target = String(args.target ?? '').trim();
            const message = String(args.message ?? '').trim();
            argv = ['prompt'];
            if (args.wait === true)
                argv.push('--wait');
            if (args.timeout !== undefined)
                argv.push('--timeout', String(args.timeout));
            if (args.harness !== undefined)
                argv.push('--harness', String(args.harness));
            argv.push('--', String(args.target ?? ''), String(args.message ?? ''));
            if (target && message)
                await recordWrite(who, { action: name, target, ...(args.harness ? { harness: String(args.harness) } : {}) });
        }
        else if (name === 'fleet_screen') {
            argv = ['screen', '--', String(args.target ?? '')];
        }
        else if (name === 'fleet_reply') {
            const target = String(args.target ?? '').trim();
            const answer = String(args.answer ?? '').trim();
            argv = ['reply'];
            if (args.request !== undefined)
                argv.push('--request', String(args.request));
            if (args.approved !== undefined)
                argv.push(`--approved=${args.approved ? 'true' : 'false'}`);
            argv.push('--', String(args.target ?? ''), String(args.answer ?? ''));
            if (target && answer)
                await recordWrite(who, { action: name, target, ...(args.request !== undefined ? { request: String(args.request) } : {}), ...(args.approved !== undefined ? { approved: Boolean(args.approved) } : {}) });
        }
        else if (name === 'fleet_stop') {
            const target = String(args.target ?? '').trim();
            argv = ['stop', '--', String(args.target ?? '')];
            if (target)
                await recordWrite(who, { action: name, target });
        }
        else if (name === 'fleet_env_list') {
            argv = ['env', 'ls'];
        }
        else if (name === 'fleet_env_boot') {
            const template = String(args.template ?? '').trim();
            argv = ['env', 'boot'];
            if (args.name !== undefined)
                argv.push('--name', String(args.name));
            if (args.place !== undefined)
                argv.push('--place', String(args.place));
            argv.push('--', String(args.template ?? ''));
            if (template)
                await recordWrite(who, { action: name, template, ...(args.name !== undefined ? { name: String(args.name) } : {}), ...(args.place !== undefined ? { place: String(args.place) } : {}) });
        }
        else if (name === 'fleet_env_fork') {
            const id = String(args.id ?? '').trim();
            argv = ['env', 'fork'];
            if (args.name !== undefined)
                argv.push('--name', String(args.name));
            argv.push('--', String(args.id ?? ''));
            if (id)
                await recordWrite(who, { action: name, id, ...(args.name !== undefined ? { name: String(args.name) } : {}) });
        }
        else if (name === 'fleet_env_rm') {
            const id = String(args.id ?? '').trim();
            argv = ['env', 'rm', '--', String(args.id ?? '')];
            if (id)
                await recordWrite(who, { action: name, id });
        }
        else if (name === 'fleet_harnesses') {
            argv = ['harnesses'];
        }
        else if (name === 'fleet_call_join') {
            const target = String(args.target ?? '').trim();
            const destination = String(args.destination ?? '').trim();
            argv = ['call', 'join'];
            if (args.platform !== undefined)
                argv.push('--platform', String(args.platform));
            if (args.brief !== undefined)
                argv.push('--brief', String(args.brief));
            if (args.audioDevice !== undefined)
                argv.push('--audio-device', String(args.audioDevice));
            if (args.videoDevice !== undefined)
                argv.push('--video-device', String(args.videoDevice));
            if (args.record === true)
                argv.push('--record');
            if (args.maxSeconds !== undefined)
                argv.push('--max-seconds', String(args.maxSeconds));
            if (args.runId !== undefined)
                argv.push('--run-id', String(args.runId));
            if (args.threadId !== undefined)
                argv.push('--thread-id', String(args.threadId));
            if (args.wait === true)
                argv.push('--wait');
            if (args.harness !== undefined)
                argv.push('--harness', String(args.harness));
            argv.push('--', String(args.target ?? ''), String(args.destination ?? ''));
            if (target && destination) {
                await recordWrite(who, {
                    action: name,
                    target,
                    destination,
                    ...(args.platform !== undefined ? { platform: String(args.platform) } : {}),
                    ...(args.record === true ? { record: true } : {}),
                    ...(args.runId !== undefined ? { runId: String(args.runId) } : {}),
                    ...(args.threadId !== undefined ? { threadId: String(args.threadId) } : {}),
                    ...(args.harness !== undefined ? { harness: String(args.harness) } : {}),
                });
            }
        }
        else if (name === 'fleet_call_leave') {
            const target = String(args.target ?? '').trim();
            argv = ['call', 'leave', '--', String(args.target ?? '')];
            if (target)
                await recordWrite(who, { action: name, target });
        }
        else if (name === 'fleet_call_status') {
            argv = ['call', 'status', '--', String(args.target ?? '')];
        }
        else {
            throw Error(`unknown tool ${name}`);
        }
        const res = await runFleetAction(argv, { userDir: dirs.user, ...fleetOptions });
        if (!res.ok)
            return { ...text(res.data), isError: true };
        if (name === 'fleet_screen' && res.image) {
            return {
                content: [
                    ...text(res.image.meta).content,
                    { type: 'image', data: res.image.base64, mimeType: res.image.mimeType },
                ],
            };
        }
        return text(res.data);
    }
    /**
     * Identity-bound profile MCP tools (./profiles.mjs): list, read, validate and atomically write
     * Drive-backed `profiles/<slug>.profile.json` records (without logging secret refs/values in
     * writes.jsonl), and dispatch profile sessions through the host's fleet options.
     */
    async function profileToolAs(name, who, args = {}) {
        const rawDriveDir = args.driveDir ?? here.folder();
        if (typeof rawDriveDir !== 'string' || !rawDriveDir.trim())
            throw Error(`${name}: driveDir is required (pass driveDir or focus a folder)`);
        const driveDir = isAddress(rawDriveDir) && typeof here?.pathOf === 'function'
            ? here.pathOf(rawDriveDir)
            : rawDriveDir;
        if (name === 'profile_list') {
            return text(await listProfiles(driveDir));
        }
        if (name === 'profile_read') {
            return text(await readProfile(driveDir, String(args.id ?? '')));
        }
        if (name === 'profile_write') {
            const res = await writeProfile(driveDir, args.profile);
            await recordWrite(who, {
                action: name,
                id: res.profile.id,
                target: res.profile.target,
            });
            return text(res);
        }
        if (name === 'profile_open') {
            const id = String(args.id ?? '').trim();
            const task = String(args.task ?? '').trim();
            if (!id || !task)
                return { ...text({ ok: false, error: 'bad_request', message: 'profile_open requires id and task' }), isError: true };
            await recordWrite(who, {
                action: name,
                id,
                ...(args.wait === true ? { wait: true } : {}),
                ...(args.harness !== undefined ? { harness: String(args.harness) } : {}),
            });
            const res = await openProfileSession(driveDir, id, {
                task,
                wait: args.wait === true,
                harness: args.harness,
                fleetOpts: { userDir: dirs.user, ...fleetOptions },
            });
            return res.ok ? text(res) : { ...text(res), isError: true };
        }
        throw Error(`unknown tool ${name}`);
    }
    async function collectSecretValues() {
        const secretValues = [token];
        if (fleetOptions?.apiKey)
            secretValues.push(fleetOptions.apiKey);
        if (process.env.COMPUTERWORLD_API_KEY)
            secretValues.push(process.env.COMPUTERWORLD_API_KEY);
        if (process.env.COMPUTACO_API_KEY)
            secretValues.push(process.env.COMPUTACO_API_KEY);
        if (process.env.COMMANDAGI_API_KEY)
            secretValues.push(process.env.COMMANDAGI_API_KEY);
        try {
            const plat = await platform();
            if (plat?.apiKey)
                secretValues.push(plat.apiKey);
        }
        catch { /* platform credentials unavailable */ }
        return secretValues;
    }
    function resolveDriveDirArg(name, raw) {
        const rawDriveDir = raw ?? here.folder();
        if (typeof rawDriveDir !== 'string' || !rawDriveDir.trim())
            throw Error(`${name}: driveDir is required (pass driveDir or focus a folder)`);
        return isAddress(rawDriveDir) && typeof here?.pathOf === 'function'
            ? here.pathOf(rawDriveDir)
            : rawDriveDir;
    }
    /**
     * Drive-backed playbook MCP tools (./playbooks.mjs): list, read, and run playbooks
     * in the bounded code-mode sandbox with secret redaction and writes.jsonl auditing.
     */
    async function playbookToolAs(name, who, args = {}) {
        const driveDir = resolveDriveDirArg(name, args.driveDir);
        if (name === 'playbook_list') {
            return text(await listPlaybooks(driveDir));
        }
        if (name === 'playbook_read') {
            return text(await readPlaybook(driveDir, String(args.name ?? '')));
        }
        if (name === 'playbook_run') {
            const playbookName = String(args.name ?? '').trim();
            if (!playbookName)
                throw Error('playbook_run requires name');
            await recordWrite(who, { action: 'playbook_run', name: playbookName });
            const secretValues = await collectSecretValues();
            const res = await runPlaybook(driveDir, playbookName, {
                args: args.args ?? {},
                timeoutMs: args.timeoutMs,
                secretValues,
            });
            return res.ok ? text(res) : { ...text(res), isError: true };
        }
        throw Error(`unknown tool ${name}`);
    }
    /**
     * Autonomous business runtime pulse MCP tool (./pulse-cli.mjs).
     */
    async function businessPulseAs(args = {}) {
        const driveDir = resolveDriveDirArg('business_pulse', args.driveDir);
        const res = await evaluateDrivePulse(driveDir, {
            threads: args.threads,
            spendByAllowance: args.spendByAllowance,
            agentEconomics: args.agentEconomics,
        });
        return text(res);
    }
    /**
     * Cooperative GPU lease board MCP tools (./gpu-leases.mjs + ./host-telemetry.mjs).
     */
    async function gpuLeaseToolAs(name, who, args = {}) {
        if (name === 'gpu_lease_list') {
            const { active, expired } = listGpuLeases(dirs.user);
            let snapshot = null;
            try {
                snapshot = await collectTelemetry();
            }
            catch {
                snapshot = null;
            }
            const stuckOpts = {
                ...(args.stuckMs !== undefined ? { stuckMs: args.stuckMs } : {}),
                ...(args.maxIdleUtilPercent !== undefined ? { maxIdleUtilPercent: args.maxIdleUtilPercent } : {}),
                ...(args.minMemoryMiB !== undefined ? { minMemoryMiB: args.minMemoryMiB } : {}),
            };
            const stuckGpuJobs = detectStuckGpuJobs(snapshot, active, stuckOpts);
            return text({ active, expired, stuckGpuJobs });
        }
        if (name === 'gpu_lease_acquire') {
            const res = acquireGpuLease(dirs.user, {
                gpuIndex: args.gpuIndex,
                owner: args.owner,
                jobId: args.jobId ?? null,
                purpose: args.purpose ?? '',
                ...(args.ttlMs !== undefined ? { ttlMs: args.ttlMs } : {}),
            });
            if (res.ok) {
                await recordWrite(who, {
                    action: name,
                    gpuIndex: res.lease.gpuIndex,
                    owner: res.lease.owner,
                    jobId: res.lease.jobId,
                    renewed: res.renewed,
                });
            }
            return res.ok ? text(res) : { ...text(res), isError: true };
        }
        if (name === 'gpu_lease_release') {
            const res = releaseGpuLease(dirs.user, {
                gpuIndex: args.gpuIndex,
                owner: args.owner,
                jobId: args.jobId ?? null,
            });
            if (res.ok) {
                await recordWrite(who, {
                    action: name,
                    gpuIndex: args.gpuIndex,
                    owner: args.owner ?? null,
                    jobId: args.jobId ?? null,
                    released: res.released,
                });
            }
            return res.ok ? text(res) : { ...text(res), isError: true };
        }
        throw Error(`unknown tool ${name}`);
    }
    /**
     * Unified llm_inference runtime broker MCP tools (./inference-broker.mjs).
     */
    async function workloadToolAs(name, who, args = {}) {
        if (name === 'workload_list')
            return text(listWorkloads(dirs.user));
        if (name === 'workload_register') {
            try {
                const res = registerWorkload(dirs.user, args.workload);
                if (!res.ok)
                    return { ...text(res), isError: true };
                await recordWrite(who, {
                    action: name,
                    id: res.workload.id,
                    backend: res.workload.backend,
                    model: res.workload.model,
                    capacityClass: res.workload.capacityClass,
                    replaced: res.replaced,
                    ...(res.workload.reservedGpuIndex !== undefined ? { reservedGpuIndex: res.workload.reservedGpuIndex } : {}),
                });
                return text(res);
            }
            catch (err) {
                return {
                    ...text({
                        ok: false,
                        code: err?.code ?? 'invalid_workload',
                        error: err?.message ?? String(err),
                    }),
                    isError: true,
                };
            }
        }
        if (name === 'workload_remove') {
            try {
                const res = removeWorkload(dirs.user, args.id);
                await recordWrite(who, {
                    action: name,
                    id: res.id,
                    removed: res.removed,
                });
                return text(res);
            }
            catch (err) {
                return {
                    ...text({
                        ok: false,
                        code: err?.code ?? 'invalid_id',
                        error: err?.message ?? String(err),
                    }),
                    isError: true,
                };
            }
        }
        if (name === 'workload_probe') {
            const workload = getWorkload(dirs.user, args.id);
            if (!workload)
                return { ...text({ ok: false, code: 'not_found', error: `unknown workload "${args.id}"` }), isError: true };
            if ((workload.secretRef || workload.endpointInfo?.secretRef) && !who)
                throw Error(NO_PRINCIPAL);
            const res = await probeWorkload(workload, {
                ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
            });
            return text(res);
        }
        if (name === 'workload_runtimes')
            return text(probeInferenceRuntimes());
        throw Error(`unknown tool ${name}`);
    }
    /**
     * Secret-safe credential discovery and operator request MCP tools.
     * Never returns or persists plaintext secret values.
     */
    const CREDENTIAL_REQUESTS_FILENAME = 'credential-requests.jsonl';
    const CREDENTIAL_REQUESTS_MAX_ENTRIES = 1_000;
    const CREDENTIAL_REQUESTS_MAX_BYTES = 1024 * 1024;
    const CREDENTIAL_INFERENCE_PREFIX = 'COMMANDAGI_INFERENCE_';
    const CREDENTIAL_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
    const CREDENTIAL_SECRET_PATTERN_RE = /(?<![a-z0-9])(?:sk-|ghp_|gho_|akia|xoxb-|bearer\s+)/i;
    const CREDENTIAL_RAW_KEY_PREFIX_RE = /^(?:sk-|ghp_|gho_|akia|xoxb-|bearer\s+)/i;
    const CREDENTIAL_LOCK_STALE_MS = 10_000;
    const CREDENTIAL_LOCK_MAX_WAIT_MS = 5_000;
    const CREDENTIAL_LOCK_MAX_ATTEMPTS = 250;
    const CREDENTIAL_SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
    const CREDENTIAL_NOFOLLOW_FLAGS = process.platform !== 'win32'
        ? fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW
        : fsConstants.O_RDONLY;
    const CREDENTIAL_NOFOLLOW_WRITE_FLAGS = process.platform !== 'win32'
        ? fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | fsConstants.O_NOFOLLOW
        : fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
    function readSecretFileKeysOnly(file) {
        if (typeof file !== 'string' || !file.trim())
            return [];
        let fd;
        let raw;
        try {
            fd = openSync(file, CREDENTIAL_NOFOLLOW_FLAGS);
            const st = fstatSync(fd);
            if (!st.isFile())
                throw Error('configured secretsFile must be a regular file');
            if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
                const modeStr = (st.mode & 0o777).toString(8).padStart(4, '0');
                throw Error(`configured secretsFile has insecure permissions (${modeStr}); expected owner-only (0600)`);
            }
            raw = readFileSync(fd, 'utf8');
        }
        catch (err) {
            if (err && err.code === 'ENOENT')
                return [];
            if (err && err.code === 'ELOOP')
                throw Error('configured secretsFile must not be a symlink');
            if (err instanceof Error && err.message.startsWith('configured secretsFile '))
                throw err;
            throw Error(`failed to read configured secretsFile: ${err?.code ?? 'unknown error'}`);
        }
        finally {
            if (fd !== undefined) {
                try { closeSync(fd); } catch { /* ignore close errors */ }
            }
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch {
            throw Error('configured secretsFile is not valid JSON');
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            throw Error('configured secretsFile must contain a JSON object');
        const proto = Object.getPrototypeOf(parsed);
        if (proto !== Object.prototype && proto !== null)
            throw Error('configured secretsFile must contain a plain JSON object');
        const keys = [];
        for (const [key, val] of Object.entries(parsed)) {
            if (key.startsWith(CREDENTIAL_INFERENCE_PREFIX)
                && SECRET_NAME_PATTERN.test(key)
                && typeof val === 'string'
                && val.length > 0) {
                keys.push(key);
            }
        }
        return keys;
    }
    function appendJsonlAtomic(filePath, entry) {
        const dir = path.dirname(filePath);
        mkdirSync(dir, { recursive: true });
        const lockPath = `${filePath}.lock`;
        const deadline = Date.now() + CREDENTIAL_LOCK_MAX_WAIT_MS;
        let lockIno = null;
        let acquired = false;
        for (let attempt = 0; attempt < CREDENTIAL_LOCK_MAX_ATTEMPTS; attempt++) {
            let fd;
            try {
                fd = openSync(lockPath, CREDENTIAL_NOFOLLOW_WRITE_FLAGS, 0o600);
                acquired = true;
            }
            catch (err) {
                if (!err || err.code !== 'EEXIST')
                    throw err;
                try {
                    const st = statSync(lockPath);
                    if (Date.now() - st.mtimeMs > CREDENTIAL_LOCK_STALE_MS) {
                        try { unlinkSync(lockPath); }
                        catch (unlinkErr) {
                            if (!unlinkErr || unlinkErr.code !== 'ENOENT')
                                throw unlinkErr;
                        }
                        continue;
                    }
                }
                catch (statErr) {
                    if (statErr && statErr.code === 'ENOENT')
                        continue;
                    throw statErr;
                }
                if (Date.now() >= deadline)
                    break;
                Atomics.wait(CREDENTIAL_SLEEP_CELL, 0, 0, Math.min(50, 5 + attempt * 5));
                continue;
            }
            try {
                lockIno = fstatSync(fd).ino;
                writeFileSync(fd, `${process.pid} ${Date.now()}\n`, 'utf8');
            }
            finally {
                try { closeSync(fd); } catch { /* ignore close errors */ }
            }
            break;
        }
        if (!acquired)
            throw Object.assign(Error('timed out waiting for credential requests lock'), { code: 'ELOCKTIMEOUT' });
        try {
            let existing = '';
            let readFd;
            try {
                readFd = openSync(filePath, CREDENTIAL_NOFOLLOW_FLAGS);
                const st = fstatSync(readFd);
                if (!st.isFile())
                    throw Object.assign(Error('credential requests store must be a regular file'), { code: 'invalid_requests_file' });
                if (st.size > CREDENTIAL_REQUESTS_MAX_BYTES)
                    throw Object.assign(Error(`credential requests queue is full (${CREDENTIAL_REQUESTS_MAX_BYTES} byte limit)`), { code: 'credential_requests_full' });
                existing = readFileSync(readFd, 'utf8');
            }
            catch (err) {
                if (err && err.code === 'ENOENT')
                    existing = '';
                else if (err && err.code === 'ELOOP')
                    throw Object.assign(Error('credential requests store must not be a symlink'), { code: 'invalid_requests_file' });
                else
                    throw err;
            }
            finally {
                if (readFd !== undefined) {
                    try { closeSync(readFd); } catch { /* ignore close errors */ }
                }
            }
            const existingCount = existing ? existing.split('\n').filter(line => line.trim().length > 0).length : 0;
            if (existingCount >= CREDENTIAL_REQUESTS_MAX_ENTRIES)
                throw Object.assign(Error(`credential requests queue is full (${CREDENTIAL_REQUESTS_MAX_ENTRIES} entries limit)`), { code: 'credential_requests_full' });
            const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
            const next = `${prefix}${JSON.stringify(entry)}\n`;
            if (Buffer.byteLength(next, 'utf8') > CREDENTIAL_REQUESTS_MAX_BYTES)
                throw Object.assign(Error(`credential requests queue is full (${CREDENTIAL_REQUESTS_MAX_BYTES} byte limit)`), { code: 'credential_requests_full' });
            const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
            let tmpFd;
            try {
                tmpFd = openSync(tmp, CREDENTIAL_NOFOLLOW_WRITE_FLAGS, 0o600);
                writeFileSync(tmpFd, next, 'utf8');
                closeSync(tmpFd);
                tmpFd = undefined;
                renameSync(tmp, filePath);
            }
            catch (err) {
                if (tmpFd !== undefined) {
                    try { closeSync(tmpFd); } catch { /* ignore close errors */ }
                }
                try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
                throw err;
            }
        }
        finally {
            try {
                if (lockIno === null || statSync(lockPath).ino === lockIno)
                    unlinkSync(lockPath);
            }
            catch { /* lock already removed or replaced */ }
        }
    }
    async function credentialsToolAs(name, who, args = {}) {
        if (name === 'credentials_list') {
            const byName = new Map();
            for (const [envName, envValue] of Object.entries(process.env)) {
                if (envName.startsWith(CREDENTIAL_INFERENCE_PREFIX)
                    && SECRET_NAME_PATTERN.test(envName)
                    && typeof envValue === 'string'
                    && envValue.length > 0) {
                    byName.set(envName, {
                        name: envName,
                        scope: 'inference',
                        configured: true,
                        source: 'env',
                    });
                }
            }
            const storeFile = secretsFile ?? secretsPath(dirs.user);
            let fileKeys;
            try {
                fileKeys = readSecretFileKeysOnly(storeFile);
            }
            catch (err) {
                return {
                    ...text({
                        ok: false,
                        code: 'secrets_file_error',
                        error: err?.message ?? 'failed to read configured secretsFile',
                    }),
                    isError: true,
                };
            }
            for (const key of fileKeys) {
                if (!byName.has(key)) {
                    byName.set(key, {
                        name: key,
                        scope: 'inference',
                        configured: true,
                        source: 'secretsFile',
                    });
                }
            }
            const credentials = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
            return text({ credentials });
        }
        if (name === 'credentials_request') {
            const secretName = typeof args.name === 'string' ? args.name.trim() : '';
            if (!secretName || CREDENTIAL_RAW_KEY_PREFIX_RE.test(secretName) || !SECRET_NAME_PATTERN.test(secretName)) {
                return {
                    ...text({
                        ok: false,
                        code: 'invalid_secret_name',
                        error: 'credential name must match /^[A-Z][A-Z0-9_]{0,127}$/ and must not be a secret value or raw key prefix',
                    }),
                    isError: true,
                };
            }
            const scope = typeof args.scope === 'string' ? args.scope.trim() : '';
            if (!scope || scope.length > 64 || CREDENTIAL_CONTROL_CHAR_RE.test(scope)) {
                return {
                    ...text({
                        ok: false,
                        code: 'invalid_scope',
                        error: 'scope must be a non-empty string up to 64 characters without control characters',
                    }),
                    isError: true,
                };
            }
            const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
            if (!reason || reason.length > 1024 || CREDENTIAL_CONTROL_CHAR_RE.test(reason)) {
                return {
                    ...text({
                        ok: false,
                        code: 'invalid_reason',
                        error: 'reason must be a non-empty string up to 1024 characters without control characters',
                    }),
                    isError: true,
                };
            }
            if (CREDENTIAL_SECRET_PATTERN_RE.test(reason)) {
                return {
                    ...text({
                        ok: false,
                        code: 'secret_in_reason',
                        error: 'reason must not contain credential values or secret-like prefixes',
                    }),
                    isError: true,
                };
            }
            let targetHost = null;
            if (args.targetHost !== undefined && args.targetHost !== null && String(args.targetHost).trim() !== '') {
                const trimmedHost = String(args.targetHost).trim();
                if (trimmedHost.length > 256 || CREDENTIAL_CONTROL_CHAR_RE.test(trimmedHost)) {
                    return {
                        ...text({
                            ok: false,
                            code: 'invalid_target_host',
                            error: 'targetHost must be at most 256 characters without control characters',
                        }),
                        isError: true,
                    };
                }
                targetHost = trimmedHost;
            }
            else {
                try {
                    const resolvedHost = typeof here?.hostId === 'function' ? await here.hostId() : here?.hostId;
                    targetHost = typeof resolvedHost === 'string' && resolvedHost.trim() ? resolvedHost.trim() : null;
                }
                catch {
                    targetHost = null;
                }
            }
            const entry = {
                name: secretName,
                scope,
                reason,
                targetHost,
                requestedBy: who.principal,
                requestedAt: new Date().toISOString(),
            };
            await recordWrite(who, {
                action: name,
                name: entry.name,
                scope: entry.scope,
                targetHost: entry.targetHost,
                reason: entry.reason,
            });
            const requestsFile = path.join(dirs.user, CREDENTIAL_REQUESTS_FILENAME);
            try {
                appendJsonlAtomic(requestsFile, entry);
            }
            catch (err) {
                if (err && (err.code === 'credential_requests_full' || err.code === 'invalid_requests_file')) {
                    return {
                        ...text({
                            ok: false,
                            code: err.code,
                            error: err.message,
                        }),
                        isError: true,
                    };
                }
                throw err;
            }
            return text({
                ok: true,
                request: entry,
                file: CREDENTIAL_REQUESTS_FILENAME,
            });
        }
        throw Error(`unknown tool ${name}`);
    }
    /**
     * Honest hardware commissioning and bench bringup MCP tools (./hardware-cli.mjs).
     */
    async function hardwareToolAs(name, args = {}) {
        if (name === 'hardware_probe') {
            if (args.devicePaths !== undefined) {
                if (!Array.isArray(args.devicePaths)) {
                    return {
                        ...text({
                            ok: false,
                            code: 'invalid_args',
                            error: 'devicePaths must be an array of /dev/ paths',
                        }),
                        isError: true,
                    };
                }
                for (const raw of args.devicePaths) {
                    if (typeof raw !== 'string' || !raw.startsWith('/dev/') || raw.includes('\0') || raw.includes('..')) {
                        return {
                            ...text({
                                ok: false,
                                code: 'invalid_args',
                                error: `devicePath must start with /dev/ and contain no ".." or null bytes (got ${JSON.stringify(raw)})`,
                            }),
                            isError: true,
                        };
                    }
                }
            }
            try {
                const res = await probeHardwareInterfaces({
                    ...(args.ports !== undefined ? { ports: args.ports } : {}),
                    ...(args.devicePaths !== undefined ? { devicePaths: args.devicePaths } : {}),
                });
                return text(res);
            }
            catch (err) {
                return {
                    ...text({
                        ok: false,
                        code: err?.exitCode === 2 ? 'invalid_args' : (err?.code ?? 'hardware_probe_failed'),
                        error: err?.message ?? String(err),
                    }),
                    isError: true,
                };
            }
        }
        if (name === 'hardware_bench') {
            if (activeHardwareBench >= MAX_CONCURRENT_HARDWARE_BENCH) {
                return {
                    ...text({
                        ok: false,
                        code: 'busy',
                        error: `too many concurrent hardware_bench runs (max ${MAX_CONCURRENT_HARDWARE_BENCH})`,
                    }),
                    isError: true,
                };
            }
            const rawDuration = args.durationMs;
            const durationMs = typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
                ? Math.min(rawDuration, 2000)
                : rawDuration;
            activeHardwareBench++;
            try {
                const res = await runHardwareBench({
                    driver: args.driver,
                    ...(args.pollHz !== undefined ? { pollHz: args.pollHz } : {}),
                    ...(args.publishHz !== undefined ? { publishHz: args.publishHz } : {}),
                    ...(durationMs !== undefined ? { durationMs } : {}),
                    ...(args.deadmanMs !== undefined ? { deadmanMs: args.deadmanMs } : {}),
                    ...(args.stallMs !== undefined ? { stallMs: args.stallMs } : {}),
                });
                return text(res);
            }
            catch (err) {
                return {
                    ...text({
                        ok: false,
                        code: err?.exitCode === 2 ? 'invalid_args' : (err?.code ?? 'hardware_bench_failed'),
                        error: err?.message ?? String(err),
                    }),
                    isError: true,
                };
            }
            finally {
                activeHardwareBench--;
            }
        }
        throw Error(`unknown tool ${name}`);
    }
    /**
     * Perishable-first capacity planning MCP tool (planFourTierDispatch / selectCapacityPool).
     */
    async function capacityPlanAs(args = {}) {
        if (!Array.isArray(args.pools))
            return { ...text({ ok: false, error: 'bad_request', message: 'capacity_plan requires pools array' }), isError: true };
        if (args.org !== undefined) {
            const opts = {
                ...(args.remainingGrantUsd !== undefined ? { remainingGrantUsd: args.remainingGrantUsd } : {}),
                ...(args.reserveMarginalForCritical !== undefined ? { reserveMarginalForCritical: args.reserveMarginalForCritical } : {}),
            };
            try {
                const plan = planFourTierDispatch(args.org, args.pools, opts);
                return text({ ok: true, mode: 'four_tier', ...plan });
            }
            catch (err) {
                return {
                    ...text({
                        ok: false,
                        error: err?.code ?? 'invalid_org',
                        message: err?.message ?? String(err),
                        ...(Array.isArray(err?.errors) ? { errors: err.errors } : {}),
                    }),
                    isError: true,
                };
            }
        }
        const opts = {
            ...(args.remainingGrantUsd !== undefined ? { remainingGrantUsd: args.remainingGrantUsd } : {}),
        };
        const selection = selectCapacityPool(args.pools, args.task ?? {}, opts);
        return text({ ok: true, mode: 'single_task', ...selection });
    }
    /**
     * Universal code-mode sandbox execution tool backed by ./code-mode.mjs.
     * Audits every invocation to writes.jsonl and redacts configured fleet/platform keys.
     */
    async function codeModeExecAs(who, args = {}) {
        const runtime = args.runtime ?? 'node';
        const code = typeof args.code === 'string' ? args.code : '';
        if (!CODE_MODE_RUNTIMES.includes(runtime))
            throw Error(`unsupported runtime ${String(runtime)}; expected one of: ${CODE_MODE_RUNTIMES.join(', ')}`);
        if (!code.trim())
            throw Error('code_mode_exec requires non-empty code');
        const bytes = Buffer.byteLength(code, 'utf8');
        await recordWrite(who, { action: 'code_mode_exec', runtime, bytes });
        const secretValues = await collectSecretValues();
        const res = await executeCodeMode({
            runtime,
            code,
            timeoutMs: args.timeoutMs,
            secretValues,
        });
        return res.ok ? text(res) : { ...text(res), isError: true };
    }
    /**
     * Phone/Call/SMS proxy tools backed by the host's signed-in CommandAGI platform API client.
     * Returns a clear structured error when this host is not signed in.
     */
    async function phoneToolAs(name, who, args = {}) {
        const { api, apiKey } = await platform();
        if (!api || !apiKey) {
            return {
                ...text({
                    ok: false,
                    error: 'not_signed_in',
                    message: `${name}: this host is not signed in to a CommandAGI platform account; run \`commandagi login\` (or set COMMANDAGI_API_KEY)`,
                }),
                isError: true,
            };
        }
        const base = String(api).replace(/\/+$/, '');
        let method = 'GET';
        let route;
        let body;
        if (name === 'phone_lines') {
            route = '/phone-lines';
        }
        else if (name === 'phone_conversations') {
            const lineId = String(args.lineId ?? '').trim();
            if (!lineId)
                return { ...text({ ok: false, error: 'bad_request', field: 'lineId', message: 'phone_conversations requires lineId' }), isError: true };
            route = `/phone-lines/${encodeURIComponent(lineId)}/conversations`;
        }
        else if (name === 'phone_read') {
            const lineId = String(args.lineId ?? '').trim();
            const conversationId = String(args.conversationId ?? '').trim();
            if (!lineId || !conversationId)
                return { ...text({ ok: false, error: 'bad_request', message: 'phone_read requires lineId and conversationId' }), isError: true };
            const qs = args.after !== undefined && args.after !== null && String(args.after) !== '' ? `?after=${encodeURIComponent(String(args.after))}` : '';
            route = `/phone-lines/${encodeURIComponent(lineId)}/conversations/${encodeURIComponent(conversationId)}${qs}`;
        }
        else if (name === 'phone_send_text') {
            const lineId = String(args.lineId ?? '').trim();
            const to = String(args.to ?? '').trim();
            const msgBody = typeof args.body === 'string' ? args.body : '';
            const media = Array.isArray(args.media) ? args.media.filter(m => typeof m === 'string' && m.length > 0) : [];
            if (!lineId || !to)
                return { ...text({ ok: false, error: 'bad_request', message: 'phone_send_text requires lineId and to' }), isError: true };
            if (!msgBody.trim() && !media.length)
                return { ...text({ ok: false, error: 'body_required', message: 'phone_send_text requires body or media' }), isError: true };
            method = 'POST';
            route = `/phone-lines/${encodeURIComponent(lineId)}/messages`;
            body = { to, body: msgBody, ...(media.length ? { media } : {}) };
            await recordWrite(who, { action: name, lineId, to, ...(media.length ? { hasMedia: true } : {}) });
        }
        else if (name === 'phone_place_call') {
            const lineId = String(args.lineId ?? '').trim();
            const to = String(args.to ?? '').trim();
            if (!lineId || !to)
                return { ...text({ ok: false, error: 'bad_request', message: 'phone_place_call requires lineId and to' }), isError: true };
            method = 'POST';
            route = `/phone-lines/${encodeURIComponent(lineId)}/calls`;
            body = {
                to,
                ...(args.bridgeTo !== undefined ? { bridgeTo: args.bridgeTo } : {}),
                ...(args.agent !== undefined ? { agent: args.agent } : {}),
                ...(args.brief !== undefined ? { brief: args.brief } : {}),
                ...(args.thread !== undefined ? { thread: args.thread } : {}),
                ...(args.objective !== undefined ? { objective: args.objective } : {}),
                ...(args.maxSeconds !== undefined ? { maxSeconds: args.maxSeconds } : {}),
            };
            await recordWrite(who, { action: name, lineId, to, ...(args.agent !== undefined ? { agent: args.agent } : {}), ...(args.thread !== undefined ? { thread: args.thread } : {}) });
        }
        else {
            throw Error(`unknown tool ${name}`);
        }
        let res;
        try {
            res = await fetch(`${base}${route}`, {
                method,
                headers: {
                    accept: 'application/json',
                    authorization: `Bearer ${apiKey}`,
                    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
                },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            });
        }
        catch (e) {
            return { ...text({ ok: false, error: 'network_error', message: `${name}: ${e?.message ?? e}` }), isError: true };
        }
        const rawText = await res.text();
        let parsed = null;
        if (rawText) {
            try {
                parsed = JSON.parse(rawText);
            }
            catch {
                parsed = null;
            }
        }
        if (!res.ok) {
            const payload = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? { ok: false, status: res.status, ...parsed }
                : { ok: false, status: res.status, error: parsed ?? (rawText ? rawText.slice(0, 300) : `HTTP ${res.status}`) };
            return { ...text(payload), isError: true };
        }
        return text(parsed !== null ? parsed : { ok: true });
    }
    async function answer(tool, name, args, who) {
        try {
            if (tool.control && !control)
                throw Error('device control is not available in this host');
            if ((tool.control || tool.principal) && !who)
                throw Error(NO_PRINCIPAL);
            if (name === 'write_file')
                return text(await writeFileAs(who, args ?? {}));
            if (name === 'keys_create')
                return text(await keysCreateAs(who, args ?? {}));
            if (name === 'keys_request_withdraw')
                return text(await keysRequestWithdrawAs(who, args ?? {}));
            if (name === 'keys_list')
                return text(await listKeys(await platform(), { for: readFor(args?.for ?? 'me'), serviceAccount: args?.serviceAccount }));
            if (name === 'keys_revoke')
                return text(await revokeKey(await platform(), args?.key, { resume: readResume(args?.resume ?? undefined) }));
            if (name === 'save_world')
                return text(await saveWorldAs(who, args ?? {}));
            if (name === 'import_automationml')
                return text(await importAutomationMLAs(who, args ?? {}));
            if (name === 'import_plcopen')
                return text(await importPlcopenAs(who, args ?? {}));
            if (name === 'import_3dxml')
                return text(await importThreeDXmlAs(who, args ?? {}));
            if (name === 'import_jt')
                return text(await importJtAs(who, args ?? {}));
            if (name === 'export_plcopen')
                return text(await exportPlcopenAs(who, args ?? {}));
            if (name === 'export_robot_program')
                return text(await exportRobotProgramAs(who, args ?? {}));
            if (name === 'robot_trajectory') {
                const absOf = ref => isAddress(ref) ? here.pathOf(ref) : path.resolve(here.pathOf(here.folder()), ref);
                return text(await inspectRunTrajectory({
                    runDir: absOf(args.run),
                    compareRunDir: args.compareRun ? absOf(args.compareRun) : null,
                    robotId: args.robotId ?? null,
                    colorMode: args.colorMode ?? 'velocity',
                    camera: args.camera ?? null,
                    imageWidth: args.imageWidth ?? 640,
                    imageHeight: args.imageHeight ?? 480,
                    spatialThresholdMm: args.spatialThresholdMm ?? 5,
                    jointThresholdRad: args.jointThresholdRad ?? 0.05,
                }));
            }
            if (name === 'robot_finetune') {
                const absOf = ref => isAddress(ref) ? here.pathOf(ref) : path.resolve(here.pathOf(here.folder()), ref);
                return text(await fineTuneFromRuns({
                    runsDir: args?.runsDir ? absOf(args.runsDir) : null,
                    runDirs: Array.isArray(args?.runDirs) ? args.runDirs.map(absOf) : null,
                    outDir: args?.outDir ? absOf(args.outDir) : here.pathOf(here.folder()),
                    modelId: args?.modelId ?? 'robot-policy',
                    beta: args?.beta ?? 2.5,
                    ridge: args?.ridge ?? 0.2,
                    contrastive: args?.contrastive === true,
                    holdoutFraction: args?.holdoutFraction ?? 0.2,
                }));
            }
            if (name === 'robot_skill_promote' || name === 'robot_skill_list' || name === 'robot_skill_compose' || name === 'robot_skill_replay') {
                const absOf = ref => isAddress(ref) ? here.pathOf(ref) : path.resolve(here.pathOf(here.folder()), ref);
                const skillsDir = args?.skillsDir ? absOf(args.skillsDir) : path.join(here.pathOf(here.folder()), 'skills', 'robot');
                const store = createRobotSkillStore(skillsDir);
                if (name === 'robot_skill_promote') {
                    return text(await store.promote({
                        id: args.id ?? null,
                        name: args.name,
                        description: args.description ?? '',
                        runDirs: Array.isArray(args.runDirs) ? args.runDirs.map(absOf) : [],
                        policyRef: args.policyRef ?? null,
                        compatibleRobots: args.compatibleRobots ?? ['so-101'],
                        preconditions: args.preconditions ?? {},
                        parameters: args.parameters ?? [],
                        tags: args.tags ?? [],
                        promotedBy: who?.principal ?? 'operator',
                    }));
                }
                if (name === 'robot_skill_list') {
                    const skills = await store.list({ query: args?.query ?? null, robot: args?.robot ?? null, tag: args?.tag ?? null, minPassRate: args?.minPassRate ?? null, executionKind: args?.executionKind ?? null, allVersions: args?.allVersions === true });
                    return text({ dir: skillsDir, count: skills.length, skills });
                }
                if (name === 'robot_skill_compose') {
                    return text(await store.compose({ id: args.id ?? null, name: args.name, description: args.description ?? '', steps: args.steps, compatibleRobots: args.compatibleRobots ?? null, tags: args.tags ?? [], promotedBy: who?.principal ?? 'operator' }));
                }
                return text(await store.replay({ skillId: args.skillId, version: args.version ?? null, args: args.args ?? {}, timeScale: args.timeScale ?? 1, offsetM: args.offsetM ?? [0, 0, 0] }));
            }
            if (name === 'robot_diagnose') {
                const absOf = ref => isAddress(ref) ? here.pathOf(ref) : path.resolve(here.pathOf(here.folder()), ref);
                return text(await diagnoseRunDir({
                    runDir: absOf(args.run),
                    twinRunDir: args.twinRun ? absOf(args.twinRun) : null,
                    robotId: args.robotId ?? null,
                    benchTopM: args.benchTopM ?? null,
                    jointLimits: args.jointLimits ?? {},
                    torqueLimits: args.torqueLimits ?? {},
                    writeReport: args.writeReport === true,
                }));
            }
            if (name === 'evaluate_code')
                return text(await evaluateCodeAs(who, args ?? {}));
            if (name === 'run_host_code')
                return text(await runHostCode({ here, userDir: dirs.user, who, document: named(args?.document), code: { source: args?.source, inputs: args?.inputs, host: args?.host } }));
            if (name === 'run_tests')
                return text(await runTestsAs(who, args ?? {}));
            if (name === 'kicad_library')
                return text(await kicadLibraryAnswer(args ?? {}, kicad()));
            if (name === 'kicad_library_copy')
                return text(await kicadCopyAs(who, args ?? {}));
            if (name === 'kicad_check')
                return text(await kicadCheckAs(args ?? {}));
            if (name === 'electronics_part')
                return text(await partCode({ symbol: args?.symbol, footprint: args?.footprint, id: args?.id }, kicad()));
            if (name === 'electronics_parts')
                return text(await jlcParts().search(String(args?.query ?? ''), Number(args?.limit ?? 10)));
            if (name === 'electronics_lcsc')
                return text((await jlcParts().byLcsc(String(args?.lcsc ?? ''))) ?? { lcsc: args?.lcsc, found: false });
            if (name === 'firmware_gate')
                return text(await firmwareGate(electronicsFolder(args?.folder).abs, { keep: false }));
            if (name === 'electronics_gate')
                return text(await electronicsGate(electronicsFolder(args?.folder).abs));
            if (name === 'electronics_finish')
                return text(await electronicsFinishAs(who, args ?? {}));
            if (name === 'predict')
                return text(await predictAs(who, args ?? {}));
            if (name === 'sim_trials')
                return text(await simTrialsAs(who, args ?? {}));
            if (g1.has(name)) {
                const r = await g1.call(name, args ?? {}, who);
                if (name === 'g1_camera')
                    return { content: [{ type: 'text', text: JSON.stringify({ width: r.width, height: r.height, t: r.t, channel: r.channel }) }, { type: 'image', data: r.image, mimeType: 'image/png' }] };
                return text(r);
            }
            if (name === 'study_check')
                return text(await studyCheckAs(args ?? {}));
            if (name === 'systems_check')
                return text(await systemsCheckAs(args ?? {}));
            if (name === 'study_run')
                return text(await studyRunAs(who, args ?? {}));
            if (name === 'study_results')
                return text(await studyResultsAs(args ?? {}));
            if (name === 'validate_design')
                return text(await validateDesignAs(who, args ?? {}));
            if (name === 'fab_slice')
                return text(await fabSliceAs(who, args ?? {}));
            if (name === 'mech_engineer')
                return text(await mechEngineerAs(who, args ?? {}));
            if (name === 'threed_articulate')
                return text(await articulateAs(who, args ?? {}));
            if (name === 'propose')
                return text(await proposer.propose(who, args ?? {}));
            if (name === 'propose_change')
                return text(await changeProposer.proposeChange(who, args ?? {}));
            if (name === 'design_diff')
                return text(await designDiffAs(args ?? {}));
            if (name === 'workflow_approve') {
                if (!workflows)
                    throw Error('workflow sessions are not available in this host');
                const a = args ?? {};
                if (!['approve', 'reject'].includes(a.decision))
                    throw Error('decision is approve or reject');
                return text(await workflows.operate(who.principal, String(a.session ?? ''), a.decision, { account: who.account ?? null }));
            }
            if (Object.hasOwn(GIT_TOOLS, name) && !tool.declared)
                return text(await gitToolAs(who, name, args ?? {}));
            if (TALENT_OP_BY_TOOL.has(name))
                return text(await talentToolAs(who, name, args ?? {}));
            if (name.startsWith('fleet_'))
                return await fleetToolAs(name, who, args ?? {});
            if (name.startsWith('profile_'))
                return await profileToolAs(name, who, args ?? {});
            if (name.startsWith('playbook_'))
                return await playbookToolAs(name, who, args ?? {});
            if (name === 'business_pulse')
                return await businessPulseAs(args ?? {});
            if (name.startsWith('gpu_lease_'))
                return await gpuLeaseToolAs(name, who, args ?? {});
            if (name.startsWith('workload_'))
                return await workloadToolAs(name, who, args ?? {});
            if (name === 'credentials_list' || name === 'credentials_request')
                return await credentialsToolAs(name, who, args ?? {});
            if (name === 'hardware_probe' || name === 'hardware_bench')
                return await hardwareToolAs(name, args ?? {});
            if (name === 'capacity_plan')
                return await capacityPlanAs(args ?? {});
            if (name.startsWith('phone_'))
                return await phoneToolAs(name, who, args ?? {});
            if (name === 'code_mode_exec')
                return await codeModeExecAs(who, args ?? {});
            if (name === 'vpn_status') {
                if (!vpn)
                    throw Error('the VPN is not available in this host');
                return text(await vpn.status());
            }
            if (name === ASK_TOOL.name)
                return text(await statistics.ask(who, args ?? {}));
            if (name === 'ship_quote')
                return text(await shipping.quote(who, args ?? {}));
            if (name === 'ship_validate')
                return text(await shipping.validate(who, args ?? {}));
            if (name === 'ship_buy')
                return text(await shipping.buy(who, args ?? {}));
            if (name === 'ship_track')
                return text(await shipping.track(who, args ?? {}));
            if (name === 'ship_void')
                return text(await shipping.void(who, args ?? {}));
            if (name === 'ship_pickup')
                return text(await shipping.pickup(who, args ?? {}));
            if (name === 'market_venues')
                return text(await market.venues());
            if (name === 'market_order') {
                // Read as the order ticket reads its form: refused field by field, before anything is recorded.
                const { op, agent } = tool.form, call = (await declared()).L.readOperationCall(op, agent, args ?? {});
                if (!call.ok)
                    throw Error(`market_order: ${call.message}`);
                return text(await op.run(call.params, { order: p => market.order(who, { ...call.target, ...p }) }));
            }
            if (name === 'market_account')
                return text(await market.sync(who, args ?? {}));
            if (name === 'market_cancel')
                return text(await market.cancel(who, args ?? {}));
            if (name === 'market_amend') {
                // Read as the pane's amendment form reads it: refused field by field, before anything is recorded.
                const { op, agent } = tool.form, call = (await declared()).L.readOperationCall(op, agent, args ?? {});
                if (!call.ok)
                    throw Error(`market_amend: ${call.message}`);
                return text(await op.run(call.params, { amend: p => market.amend(who, { ...call.target, ...p }) }));
            }
            if (name === 'plan_pick_place')
                return text(planPickPlace(args ?? {}));
            if (SYSTEM_ONE_TOOLS.some(t => t.name === name)) {
                if (!models)
                    throw Error('the single-task models are not available in this host');
                if (name === 'system_one_models')
                    return text(await models.models());
                // The answer is the typed result with what served it and what it cost: a fragment in a record's shape
                // (`quality.confidence` is the model's own number; docs/system-one.md § the record).
                const out = await models.run(toolCall(name, args ?? {}));
                return text({ ...out.result, served: { route: out.route, account: out.account, model: out.served, ms: out.ms }, usage: out.usage });
            }
            if (name === FILE_SEARCH_TOOL.name) {
                if (!search)
                    throw Error('file search is not available in this host');
                const { path: where, ...asked } = args ?? {};
                return text(await search.search({ ...asked, folder: where ? named(where) : here.need() }));
            }
            if (name.startsWith('web_')) {
                if (!web)
                    throw Error('web search is not available in this host');
                return text(name === 'web_providers' ? await web.providers() : await web.search(toolRequest(name, args ?? {})));
            }
            if (name.startsWith('opportunity_')) {
                const verb = name.slice('opportunity_'.length), a = args ?? {};
                if (!['board', 'record', 'observe', 'discover', 'publish'].includes(verb))
                    throw Error(`unknown tool ${name}`);
                return text(await (tool.principal ? opportunities[verb](who, a) : opportunities[verb](a)));
            }
            if (name.startsWith('outreach_')) {
                const verb = name.slice('outreach_'.length), a = args ?? {};
                if (!['apps', 'start', 'send', 'suppress', 'reply', 'inbox', 'consent', 'outcome', 'due', 'advance', 'status', 'report', 'cadence', 'touch'].includes(verb))
                    throw Error(`unknown tool ${name}`);
                return text(await (tool.principal ? outreach[verb](who, a) : outreach[verb](a)));
            }
            if (name.startsWith('computer_'))
                return await computerTool(name, args ?? {}, who);
            if (name === CHARACTER_ART_TOOL.name)
                return text(await characterArtOf(args ?? {}));
            if (name.startsWith('pdf_') && !tool.operation) {
                const r = await pdf[name](who, args ?? {});
                // A page is answered as an image the agent sees.
                if (name === 'pdf_render')
                    return { content: [{ type: 'text', text: JSON.stringify({ page: r.page, width: r.width, height: r.height }) }, { type: 'image', data: r.image, mimeType: 'image/png' }] };
                return text(r);
            }
            if (tool.declared)
                return text(await runDeclared(tool, args ?? {}, who));
            if (tool.operation) {
                const { display, ...own } = args ?? {};
                if (tool.inputSchema.properties.display && display !== undefined && typeof display !== 'boolean')
                    throw Error(`${name}: display: must be a boolean (got ${JSON.stringify(display)})`);
                return await runOperationTool(tool, tool.inputSchema.properties.display ? own : args ?? {}, who);
            }
            if (name === 'search_tools' || name === 'describe_tool') {
                const all = [...await listed(), ...await unlisted()].map(published);
                if (name === 'search_tools')
                    return text({ query: args?.query, tools: searchToolCatalog(all, String(args?.query ?? ''), { limit: Math.max(1, Math.min(50, Math.floor(Number(args?.limit) || 12))) }) });
                const found = all.find(t => t.name === args?.name);
                if (!found)
                    throw Error(`unknown tool: ${args?.name} (search_tools finds a tool by keywords)`);
                return text(found);
            }
            if (['ask_question', 'list_questions', 'answer_question', 'withdraw_question'].includes(name)) {
                if (!questions)
                    throw Error('this host keeps no questions');
                const by = who.principal, a = args ?? {};
                const run = a.run ?? who.run;
                if (name === 'list_questions') {
                    // Every question of this host and of the thread the turn runs in, one per question asked (the same
                    // id in several runs, or near-identical words in one case: annotations.js questionGroups).
                    const whom = a.for ?? by, all = (await questions.list({ state: 'all', task: a.task ?? null, project: a.project ?? null })).questions;
                    const own = who.run ? (await questions.of(who.run).catch(() => [])).filter(q => (!a.task || q.task === a.task) && (!a.project || q.project === a.project)) : [];
                    const seen = new Set(all.map(q => `${q.run}#${q.id}`));
                    const groups = questionGroups([...all, ...own.filter(q => !seen.has(`${q.run}#${q.id}`))]);
                    return text({ questions: groups.filter(g => a.state === 'all' ? (g.waitsFor.length ? g.waitsFor.includes(whom) : whom.startsWith('person:')) : waitsFor(g, whom)) });
                }
                if (!run)
                    throw Error(`${name} needs run: this credential runs in no thread of this host`);
                if (name === 'ask_question')
                    return text(await questions.ask({ run, by, text: a.text, options: a.options, to: a.to, task: a.task, project: a.project, file: a.file, element: a.element }));
                if (name === 'answer_question')
                    return text(a.reassign?.length ? await questions.reassign({ run, by, id: a.id, to: a.reassign, text: a.text }) : await questions.reply({ run, by, id: a.id, option: a.option, text: a.text }));
                return text(await questions.withdraw({ run, by, id: a.id, text: a.text }));
            }
            if (['list_agents', 'fork_agent', 'seat_agent', 'unseat_agent'].includes(name)) {
                if (!threads)
                    throw Error('this host runs no threads of its own agents');
                const a = args ?? {};
                if (name === 'list_agents')
                    return text(await threads.lineage({ folder: here.need() }));
                if (name === 'seat_agent')
                    return text(await threads.seat({ threadId: a.threadId, agentId: a.agentId, role: a.role ?? 'participant', by: who.principal }));
                if (name === 'unseat_agent')
                    return text(await threads.unseat({ threadId: a.threadId, agentId: a.agentId, by: who.principal }));
                return text(await forkAgentAs(who, a));
            }
            if (name === 'post_to_member') {
                if (!threads)
                    throw Error('this host runs no threads of its own agents');
                const a = args ?? {}, run = a.run ?? who.run;
                if (!run)
                    throw Error('post_to_member needs run: this credential runs in no thread of this host');
                return text(await threads.post({ run, task: a.task ?? null, member: a.member ?? null, text: a.text, now: a.now === true, by: who.principal }));
            }
            if (name === 'mount_tasks' || name === 'unmount_tasks' || name === 'list_mounts') {
                if (!threads)
                    throw Error('this host runs no threads of its own agents');
                if (!who.run)
                    throw Error(`${name} acts on the thread your turn runs in, and this credential runs in no thread of this host`);
                const by = who.principal, a = args ?? {};
                return text(name === 'list_mounts' ? await threads.mounts({ run: who.run }) : name === 'unmount_tasks' ? await threads.unmount({ run: who.run, label: a.label, by }) : await threads.mount({ ...a, run: who.run, by }));
            }
            if (name === 'thread_read' || name === 'thread_say') {
                const run = heldThread(args?.run);
                if (run)
                    return text(name === 'thread_read' ? await control.readRun(run) : await control.say(who, { run, text: sayAs(args, who).text }));
            }
            const uiArgs = name === 'thread_say' ? sayAs(args, who) : args ?? {};
            return tool.ui ? withFrame(await windows.ask(name, uiArgs)) : text(tool.control ? await controls[name](who, args ?? {}) : await run[name](args ?? {}));
        }
        catch (e) {
            return { ...text(e.message ?? String(e)), isError: true };
        }
    }
    async function dispatch(msg, who) {
        const { id, method, params } = msg ?? {};
        const ok = result => ({ jsonrpc: '2.0', id, result }), fail = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
        if (msg?.jsonrpc !== '2.0' || typeof method !== 'string')
            return fail(-32600, 'invalid request');
        if (id === undefined)
            return null; // notifications (e.g. notifications/initialized) need no answer
        if (method === 'initialize') {
            const asked = params?.protocolVersion;
            return ok({ protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'commandagi', version: '0.1.0' }, instructions: INSTRUCTIONS });
        }
        if (method === 'ping')
            return ok({});
        if (method === 'tools/list')
            return ok({ tools: (await declared().then(listed, listed)).map(published) });
        if (method === 'tools/call')
            return ok(await call(params?.name, params?.arguments, who));
        return fail(-32601, `method not found: ${method}`);
    }
    /**
     * Who is calling: → { ok: true, who: identity | null } or { ok: false, status, message }. The launch token (a process
     * of this computer's user) admits a connection that reads; a principal credential — beside it, or as the bearer —
     * proves who acts. A named principal without a credential is refused, never believed.
     */
    async function authenticate(req, { needPrincipal = false, door = false } = {}) {
        if (req.headers['x-commandagi-principal'])
            return { ok: false, status: 400, message: 'a principal is proven by its credential (x-commandagi-credential or the bearer), not named; drop x-commandagi-principal' };
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? null;
        const launch = !door && bearer === token;
        const credential = launch ? req.headers['x-commandagi-credential'] ?? null : isCredential(bearer) ? bearer : null;
        if (!launch && !credential)
            return { ok: false, status: 401, message: 'missing or wrong token' };
        if (!credential)
            return needPrincipal ? { ok: false, status: 401, message: NO_PRINCIPAL } : { ok: true, who: null };
        if (!credentials)
            return { ok: false, status: 401, message: 'this host verifies no principal credentials' };
        try {
            // The credential itself rides along, not enumerable (never recorded or serialized with the identity): a call
            // this principal makes to a paired host is exchanged for one naming it (host_call), never the person's.
            // A credential this host minted in memory for one run of an agent CLI on this computer (./agent-clis.mjs), else
            // one kept in principals.json or signed by an account.
            const who = credentials.session?.(String(credential)) ?? await verifyCredential(credentials.file, String(credential), { hostId: await credentials.hostId?.() ?? null, refresh: credentials.refresh ?? null });
            if (door && !who.principal.startsWith('agent:'))
                return { ok: false, status: 403, message: 'the agent door takes an agent\'s credential' };
            return { ok: true, who: Object.defineProperty(who, 'credential', { value: String(credential), enumerable: false }) };
        }
        catch (e) {
            return { ok: false, status: e.status ?? 401, message: e.message };
        }
    }
    const readBody = async (req, end) => {
        let body = '';
        for await (const chunk of req) {
            body += chunk;
            if (body.length > 8 * 1024 * 1024)
                return end(413, 'too large'), null;
        }
        return body;
    };
    /** POST /control/<tool>: one control tool over plain HTTP, as the principal the bearer credential proves. */
    async function handleControl(req, res, name) {
        const end = (code, body) => { res.setHeader('Content-Type', 'application/json'); res.writeHead(code); res.end(JSON.stringify(body)); };
        const tool = TOOLS.find(t => t.name === name && t.control);
        if (req.headers.origin)
            return end(403, { error: 'browser requests are refused' }), true;
        if (!tool)
            return end(404, { error: `no control tool ${name}` }), true;
        if (req.method !== 'POST')
            return end(405, { error: 'POST only' }), true;
        const auth = await authenticate(req, { needPrincipal: true });
        if (!auth.ok)
            return end(auth.status, { error: auth.message }), true;
        if (!control)
            return end(501, { error: 'device control is not available in this host' }), true;
        const body = await readBody(req, (code, msg) => end(code, { error: msg }));
        if (body === null)
            return true;
        let args;
        try {
            args = body.trim() ? JSON.parse(body) : {};
        }
        catch {
            return end(400, { error: 'the arguments are not JSON' }), true;
        }
        try {
            const { folder: asked, ...rest } = args ?? {};
            const scope = here && asked !== undefined ? here.resolve(String(asked)) : here && auth.who?.folder ? here.resolve(auth.who.folder) : null;
            const run = () => name.startsWith('computer_') ? computerResult(name, rest, auth.who) : controls[name](auth.who, rest);
            return end(200, await (here ? here.run(scope, run) : run())), true;
        }
        catch (e) {
            return end(e.status ?? 422, { error: e.message }), true;
        }
    }
    /** Returns true when it handled the request. `door`: the agent door (./agent-door.mjs), the agent's own credential alone. */
    async function handle(req, res, { door = false } = {}) {
        const pathname = (req.url ?? '').split('?')[0];
        if (pathname.startsWith('/control/') && !door)
            return handleControl(req, res, pathname.slice('/control/'.length));
        if (pathname !== '/mcp')
            return false;
        const end = (code, body, type = 'text/plain') => { res.setHeader('Content-Type', type); res.writeHead(code); res.end(body); };
        if (req.headers.origin)
            return end(403, 'browser requests are refused'), true;
        const auth = await authenticate(req, { door });
        if (!auth.ok)
            return end(auth.status, auth.message), true;
        if (req.method !== 'POST')
            return end(405, 'POST only; this server sends no stream'), true;
        const body = await readBody(req, end);
        if (body === null)
            return true;
        const who = auth.who;
        let msg;
        try {
            msg = JSON.parse(body);
        }
        catch {
            return end(400, JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }), 'application/json'), true;
        }
        const replies = (await Promise.all((Array.isArray(msg) ? msg : [msg]).map(m => dispatch(m, who)))).filter(Boolean);
        if (!replies.length)
            return end(202, ''), true;
        return end(200, JSON.stringify(Array.isArray(msg) ? replies : replies[0]), 'application/json'), true;
    }
    // `call` is the in-process door: a program of this host that is an agent (./system-one.mjs) calls a tool as its
    // principal, through the same checks and records as a call over HTTP. `writeFile` is the one write door, for the relay;
    // `appendMessage` is that door's append to a run's conversation.
    return { token, handle, call, writeFile: writeFileAs, appendMessage: appendMessageAs };
}
/**
 * The open commandagi pages, reached over a same-origin event stream (/mcp/window/events) authenticated by a
 * per-launch window token the server writes into the page's HTML. The page answers by POSTing /mcp/window/reply.
 */
export function createWindows() {
    const token = randomBytes(32).toString('hex'), streams = new Set(), pending = new Map(), dropped = new Set();
    let next = 1;
    /** Ask one page (the newest by default, or the one given) and wait for its answer. */
    async function ask(name, args, stream = [...streams].at(-1)) {
        if (!stream)
            throw Error('commandagi is not open in a window; open it (npm run dev) to use this tool');
        if (!streams.has(stream))
            throw Error('the commandagi window that was asked has closed');
        const id = next++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { pending.delete(id); reject(Error(`the commandagi window did not answer ${name}`)); }, REPLY_TIMEOUT_MS);
            pending.set(id, { stream, resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
            stream.write(`data: ${JSON.stringify({ id, name, args })}\n\n`);
        });
    }
    /** A page that closed answers nothing more: its open asks end now, not at the reply timeout. */
    function drop(stream) {
        if (!streams.delete(stream))
            return;
        for (const fn of dropped)
            try {
                fn(stream);
            }
            catch { /* a watcher's own failure */ }
        for (const [id, p] of pending)
            if (p.stream === stream) {
                pending.delete(id);
                p.reject(Error('the commandagi window that was asked has closed'));
            }
    }
    async function handle(req, res) {
        const url = new URL(req.url ?? '/', 'http://x');
        if (!url.pathname.startsWith('/mcp/window/'))
            return false;
        const sameSite = req.headers['sec-fetch-site'] === undefined || req.headers['sec-fetch-site'] === 'same-origin';
        if (!sameSite || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
            res.writeHead(403);
            return res.end('same-origin only'), true;
        }
        if (url.pathname === '/mcp/window/events' && req.method === 'GET') {
            if (url.searchParams.get('token') !== token) {
                res.writeHead(401);
                return res.end(), true;
            }
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
            res.write(': connected\n\n');
            streams.add(res);
            const keep = setInterval(() => res.write(': keep-alive\n\n'), 25000);
            req.on('close', () => { clearInterval(keep); drop(res); });
            return true;
        }
        if (url.pathname === '/mcp/window/reply' && req.method === 'POST') {
            if (req.headers['x-commandagi-window'] !== token) {
                res.writeHead(401);
                return res.end(), true;
            }
            let body = '';
            for await (const chunk of req)
                body += chunk;
            try {
                const { id, result, error } = JSON.parse(body), p = pending.get(id);
                if (p) {
                    pending.delete(id);
                    error ? p.reject(Error(error)) : p.resolve(result);
                }
                res.writeHead(204);
            }
            catch {
                res.writeHead(400);
            }
            return res.end(), true;
        }
        res.writeHead(404);
        return res.end(), true;
    }
    const close = () => { for (const s of [...streams]) {
        s.end();
        drop(s);
    } };
    /** The open pages, newest first (a page is its event stream), and whether one is still open. */
    const pages = () => [...streams].reverse();
    const isOpen = stream => streams.has(stream);
    /** Watch pages go away (a page's channels in a host's run end there, state unknown: control.mjs pageGone). */
    const onDrop = fn => { dropped.add(fn); return () => dropped.delete(fn); };
    return { token, ask, pages, isOpen, onDrop, handle, close };
}
