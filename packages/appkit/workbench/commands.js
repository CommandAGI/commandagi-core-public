/**
 * The shell's commands (core/commands.js registry): what the palette lists, and what the MCP screen tools run.
 * app.js owns the state and passes plain functions in `api`. This module only names, describes and gates them, so
 * a palette pick and an agent's tool call go through one handler. No command here controls physical equipment.
 * Each command's `keys` are its default keybindings (core/keybindings.js); the person remaps them in settings
 * (`workbench.keybindings`, the keyboard shortcuts app) and app.js dispatches keydowns through that keymap.
 *
 * api: { context() → { panes, file, phone }, newTab(), split(axis), closePane(), closeTab(), cycleTab(±1), goToTab(n),
 *        focusPane('left'|'right'|'up'|'down'), toggleZoom(), toggleCinema(), toggleRegion('left'|'right'), search(),
 *        openEvents() (today's events file at the user level),
 *        addWorld() (real hardware from a world or a design), simulateHere() (a simulated run of the focused world), importWorld(),
 *        openKeybindings(),
 *        openSettings(), themes?, currentTheme?(), setTheme?(t), show(kind), worlds() → [{ id, name, kind }],
 *        showWorld({ id, unit }) → string, openFile({ path, split }) → string, listPanes() → [...],
 *        editorsFor(path) → [{ id, name }], openWith(editorId), quickOpen(), palette(),
 *        appCommands?() → [{ id, title, category?, keywords?, run }],
 *        declaredOperations?() → [{ id, title, category, params, open, run }] (the focused pane's declared operations:
 *        its world's, its definition's, its repository's), newDashboard({ template }), saveDashboard({ name }),
 *        dashboardDefaults?() → { name },
 *        checkArgs?(schema, args) (a test's check; default: the bundled layer's) }
 */
import { createCommandRegistry, commandLabel, worldCommandIds, COMMAND_PARAMS } from '../../domain/world/commands.js';
import { commandTitle, categoryLabel, capital } from './i18n.js';
/** A command as the palette shows and searches it: its title and category through the one label resolver (i18n.js). */
export const shownLabel = c => commandLabel({ ...c, title: commandTitle(c), category: c.category && categoryLabel(c.category) });
/**
 * A command's arguments checked as its op panel checks them (the layer, dist-apps/code/operations.js: the SDK's
 * validator): hidden optional fields dropped, every issue in English for an agent.
 */
export async function checkArgs(schema, args) {
    const L = await (await import('./apps.js')).operationsLayer(), { params, issues } = L.checkParams({ params: schema }, args);
    return { params, issues, message: issues.map(L.describeIssue).join('; ') };
}
export function shellCommands(api) {
    const r = createCommandRegistry({ label: shownLabel, check: api.checkArgs ?? checkArgs }), add = c => r.register(c);
    // tabs and panes
    add({ id: 'tab.new', title: 'New tab', category: 'tab', keys: ['Mod+T'], run: () => api.newTab() });
    add({ id: 'tab.close', title: 'Close tab', category: 'tab', keys: ['Mod+W'], run: () => api.closeTab() });
    add({ id: 'tab.next', title: 'Next tab', category: 'tab', keys: ['Ctrl+Tab'], run: () => api.cycleTab(1) });
    add({ id: 'tab.previous', title: 'Previous tab', category: 'tab', keys: ['Ctrl+Shift+Tab'], run: () => api.cycleTab(-1) });
    for (let n = 1; n <= 9; n++)
        add({ id: `tab.go-${n}`, title: n === 9 ? 'Go to last tab' : `Go to tab ${n}`, titleKey: n === 9 ? 'tab.go-last' : 'tab.go', titlePattern: n === 9 ? 'Go to last tab' : 'Go to tab {n}', titleValues: n === 9 ? undefined : { n }, category: 'tab', keys: [`Mod+${n}`], palette: false, run: () => api.goToTab(n) });
    add({ id: 'pane.split-right', title: 'Split right', category: 'pane', keys: ['Mod+D'], run: () => api.split('x') });
    add({ id: 'pane.split-down', title: 'Split down', category: 'pane', keys: ['Mod+Shift+D'], run: () => api.split('y') });
    add({ id: 'pane.close', title: 'Close pane', category: 'pane', keys: ['Mod+Shift+W'], run: () => api.closePane() });
    for (const [dir, arrow] of [['left', 'ArrowLeft'], ['right', 'ArrowRight'], ['up', 'ArrowUp'], ['down', 'ArrowDown']])
        add({ id: `pane.focus-${dir}`, title: `Focus the pane ${dir === 'up' ? 'above' : dir === 'down' ? 'below' : `to the ${dir}`}`, category: 'pane', keys: [`Mod+Alt+${arrow}`], when: ctx => ctx.panes > 1, run: () => api.focusPane(dir) });
    add({ id: 'pane.zoom', title: 'Maximize or restore the pane', category: 'pane', keys: ['Mod+Enter'], editing: false, when: ctx => !ctx.phone, run: () => api.toggleZoom() });
    add({ id: 'view.cinema', title: 'Toggle cinema', category: 'view', keys: ['Mod+Shift+Enter'], editing: false, keywords: 'fullscreen theater', run: () => api.toggleCinema() });
    add({ id: 'view.annotate', title: 'Toggle annotation mode', category: 'view', keys: ['Alt+A'], keywords: 'annotate comment pin markup review feedback', run: () => api.annotate?.() });
    // regions: the shell owns their open state; these commands ask it to toggle one.
    // the sidebar's sheets (sheet.js): Search, Apps and Connections.
    add({ id: 'view.search', title: 'Search', category: 'view', keys: ['Mod+Shift+F'], keywords: 'find sidebar apps worlds devices files threads', run: () => api.search() });
    add({ id: 'view.graph', title: 'Graph', category: 'view', keys: ['Mod+Shift+G'], keywords: 'graph space embeddings agents floor modal', run: () => api.graph?.() });
    add({ id: 'view.apps', title: 'Apps', category: 'view', keywords: 'launcher open app editors', run: () => api.apps?.() });
    add({ id: 'view.connections', title: 'Connections', category: 'view', keywords: 'connections integrations accounts oauth keys', run: () => api.connections?.() });
    add({ id: 'view.toggle-left', title: 'Toggle left dock', category: 'view', keywords: 'sidebar explorer navigate', run: () => api.toggleRegion('left') });
    add({ id: 'view.toggle-right', title: 'Toggle details', category: 'view', keywords: 'right dock', run: () => api.toggleRegion('right') });
    add({ id: 'view.events', title: 'Open the events log', category: 'view', keywords: 'events log errors what happened', run: () => api.openEvents?.() });
    // views
    for (const [kind, title] of [['devices', 'Show devices'], ['simulator', 'Show simulator'], ['files', 'Show files']])
        add({ id: `view.show-${kind}`, title, category: 'view', keywords: kind === 'simulator' ? 'runs replay live timeline' : '', run: () => api.show(kind) });
    // dashboards (domain/world/dashboards.js): a tab of panes with its region tabs, as a file; templates ask for parameters.
    add({ id: 'dashboard.new', title: 'New dashboard from a template…', category: 'dashboard', keywords: 'template layout cockpit wall multi-view', params: COMMAND_PARAMS['dashboard.new'], run: args => api.newDashboard?.(args) });
    add({ id: 'dashboard.save', title: 'Save tab as dashboard…', category: 'dashboard', keywords: 'save layout panes template tsx jsx code source', params: COMMAND_PARAMS['dashboard.save'], defaults: () => api.dashboardDefaults?.() ?? {}, run: args => api.saveDashboard?.(args) });
    r.provide('dashboards', () => api.dashboardCommands?.() ?? []);
    // settings and appearance
    add({ id: 'app.settings', title: 'Open settings', category: 'app', keywords: 'preferences', run: () => api.openSettings() });
    add({ id: 'app.grants', title: 'Standing grants', category: 'app', keywords: 'authority agents permissions revoke', run: () => api.openSettings('grants') });
    for (const t of api.themes ?? [])
        add({ id: `view.theme-${t}`, title: `${capital(t)} theme`, category: 'view', keywords: 'appearance colour color', when: () => api.currentTheme?.() !== t, run: () => api.setTheme(t) });
    add({ id: 'go.file', title: 'Go to file…', category: 'go', keys: ['Mod+P'], keywords: 'quick open', run: () => api.quickOpen() });
    add({ id: 'go.command', title: 'Show all commands', category: 'go', keys: ['Mod+Shift+P'], keywords: 'command palette', palette: false, run: () => api.palette() });
    add({ id: 'app.keybindings', title: 'Open keyboard shortcuts', category: 'app', keywords: 'keybindings keys remap hotkeys', run: () => api.openKeybindings() });
    // worlds: a new one (real hardware, from a world or a design), a simulated run of the focused one, or one from a world file.
    add({ id: 'world.new', title: 'New world from a world or a design…', category: 'world', keywords: 'create physical real hardware copy duplicate', run: () => api.addWorld() });
    add({ id: 'world.simulate', title: 'Simulate the current world', category: 'world', keywords: 'twin sim run', run: () => api.simulateHere() });
    add({ id: 'world.import', title: 'Import a world file…', category: 'world', keywords: 'json load', run: () => api.importWorld() });
    // A photo selected in a files pane to a jointed 3D document beside it (the host's articulate pass).
    add({ id: 'file.articulate', title: 'Make jointed parts from this photo', category: 'file', keywords: 'photo image 3d mesh joints hinge door drawer articulate', when: ctx => !!ctx.file && /\.(jpe?g|png|webp)$/i.test(ctx.file), run: () => api.articulatePhoto?.() });
    // worlds: one command per world along the focused pane's search path, computed again each time the palette asks; its
    // id is a dotted slug of the world's folder name (domain worldCommandIds), its address the keyword and what it opens.
    r.provide('worlds', () => { const ws = api.worlds(), ids = worldCommandIds(ws.map(w => w.id)); return ws.map(w => ({ id: ids.get(w.id), title: `open world ${w.name}`, titleKey: 'world.open', titlePattern: 'Open world {name}', titleValues: { name: w.name }, category: 'world', keywords: `${w.id} ${w.real ? 'real physical' : 'design simulation sim'}`, run: () => api.showWorld({ id: w.id }) })); });
    // open with…: one command per editor that can show the focused pane's file.
    r.provide('open-with', () => { const file = api.context().file; return file ? api.editorsFor(file).map(e => ({ id: `file.open-with.${e.id}`, title: `open ${file.split('/').pop()} with ${e.name}`, titleKey: 'file.open-with', titlePattern: 'Open {file} with {editor}', titleValues: { file: file.split('/').pop(), editor: e.name }, category: 'file', keywords: 'open with editor', run: () => api.openWith(e.id) })) : []; });
    // apps: open a bundled app, start a new document in an editor, and the commands apps contribute (app.js appCommands).
    r.provide('apps', () => api.appCommands?.() ?? []);
    // The MCP screen tools (packages/runtime/local-host/mcp.mjs) run these too, with the same params (domain COMMAND_PARAMS):
    // the palette opens a command that takes arguments in its op panel (op-panel.js).
    add({ id: 'pane.list', title: 'List panes', palette: false, run: () => api.listPanes() });
    add({ id: 'file.open', title: 'Open file…', category: 'file', keywords: 'path split', params: COMMAND_PARAMS['file.open'], run: args => api.openFile(args) });
    add({ id: 'world.show', title: 'Show world…', category: 'world', keywords: 'unit select 3d', params: COMMAND_PARAMS['world.show'], run: args => api.showWorld(args) });
    // The viewer's camera: fly to a place or a thing, ride a track, robot or unit in chase or cockpit view, or free it.
    add({ id: 'world.fly_to', title: 'Fly the camera to…', category: 'world', keywords: 'camera view place track unit 3d', params: COMMAND_PARAMS['world.fly_to'], run: args => api.cameraCommand(args.subject ? { mode: 'fly_to', to: { kind: 'subject', id: args.subject } } : { mode: 'fly_to', to: { kind: 'place', latDeg: args.latDeg, lonDeg: args.lonDeg, ...Object.fromEntries(['heightM', 'headingDeg', 'pitchDeg', 'eyeM'].filter(k => args[k] !== undefined).map(k => [k, args[k]])) } }) });
    add({ id: 'world.ride', title: 'Ride with the camera…', category: 'world', keywords: 'camera chase cockpit track aircraft robot unit 3d', params: COMMAND_PARAMS['world.ride'], run: args => api.cameraCommand(args.free ? { mode: 'free' } : { mode: 'ride', target: args.target, view: args.view }) });
    // The viewer's track replay: a recorded track stream beside the open 3D document, drawn at an instant the time bar moves.
    add({ id: 'world.replay_tracks', title: 'Replay recorded tracks…', category: 'world', keywords: 'vessels aircraft satellites ais recording time 3d', params: COMMAND_PARAMS['world.replay_tracks'], run: args => api.replayTracks(args) });
    // The focused pane's declared operations (domain/world/declared.js): each opens its op panel.
    r.provide('declared-operations', () => api.declaredOperations?.() ?? []);
    return r;
}
