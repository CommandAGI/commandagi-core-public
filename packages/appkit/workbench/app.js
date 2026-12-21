import { showDownloads } from './downloads.js';
import { clientKind, offersDesktopApp } from './client.js';
import { tabHome, backTo as stackBackTo, canGoBack, pageHref, tabOfPage } from './tab-home.js';
import { h, button, tool, toolSep, download, notice, markLoading, money, fileInput } from './dom.js';
import { topUpOf, topUpButton, purseWords, errorNotice, watchRefusals } from './top-up.js';
import { icon, appIcon } from './icons.js';
import { openMenu, justClosed } from './menu.js';
import { accountIdentityNote } from './account-identity.js';
import { noteOneClickReturn } from './mail-domains.js';
import { openSettings, updateButton, configureSettings, themes, currentTheme, setTheme, sectionOfRoute, accountSettingsAnswered } from './settings.js';
import { updateState, onUpdates } from './updates.js';
import { showSettingsModal, hideSettingsModal, settingsModalOpen, settingsModalSection, configureSettingsModal, settingsFromMenu } from './settings-modal.js';
import { configureEditors, holdFocus, openFile, openWith, paneEditor, viewAsGraph, paneShowsGraph, editorsFor, warmFile, openUntitled, mountEditor, createSurface, setNodeKinds, nodeKindOf, seatLive, parkLive, unparkLive, placeLive, registry as editorRegistry } from './editors/registry.js';
import { createBackendClient } from './backend.js';
import { createAppRegistry, newTabTarget, untitledExts, settingsFromJson, loadNodeKinds, loadCodeReaders, loadAppIndex, lastAppIndexError, preloadApp, preloadStyles, codeDocuments, importPreview, wasmBase } from './apps.js';
import { DEFAULT_PREWARM_COUNT, createHoverPrefetcher, getSharedSwrCache, isCacheableTopOfFoldUrl, normalizeAppId, prefetchAppData, prefetchThreadTail, readPrefetchedThreadTail, scheduleThreadTailPrewarm, threadTailTarget } from './prefetch.js';
import { catalogFile, codeFile, CODE_EXTENSIONS, DESIGN_FILE, WORLD_FILE, isDesign, realWorld, simulatedOnly } from '../../domain/world/catalogs.js';
import { ditherAvatar } from '../../domain/world/avatars.js';
import { registerBundled, setPageNavigator, mountPart } from './bundled.js';
import { APP_OWN_SETTINGS, APP_CORE_SETTINGS, appSettingKeys } from './app-settings.js';
import { createLive } from './live.js';
import { confirmDialog, promptDialog, fileDialog, keepFocus } from './dialogs.js';
import { keepScroll } from './scroll-keep.js';
import { signInDialog } from './sign-in.js';
import { guestWrite, promptedWriter } from './guest-writer.js';
import { failedModuleUrl } from './import-retry.js';
import { guestWriter } from '../../domain/world/guest-writers.js';
import { keepOffer, keepGuestWork, keptWords, repointPanes } from './keep-guest-work.js';
import { shellCommands } from './commands.js';
import { openPalette, refreshPalette, forgetFiles, projectFiles, paletteState, closePalette } from './palette.js';
import { configureKeybindings, currentKeymap, renderKeybindings, showKey } from './keybindings.js';
import { configureWebSearch } from './editors/web-search.js';
import { mountMailbox } from './editors/postal.js';
import { keyOfEvent } from '../../domain/world/keybindings.js';
import { SceneView } from './scene.js';
import { configurePreviews, preview, invalidate, meshesAt, tokenRGB, failureOf, simulatedAt, materialsAt } from './previews.js';
import './shell-previews.js';
import { worldSimControls, stillBodies, scenePeople, steppedScene } from './world-sim.js';
import { peopleMeshes, frameAt } from './sim-people.js';
import { onTwinFollow, twinFollows, twinFollowLabel } from './twin-follow.js';
import { loadSettings, setting, settingOrigin, onSettings, setFolderSettings, settingsOrder, updateSetting, personalLevel } from './prefs.js';
import { startGuides } from './guides.js';
import { createLibrary, deviceGroup } from './library.js';
import { loadCloudLevels, workingAccount, setWorkingAccount, manageableAccounts } from './cloud-levels.js';
import { defineSettings, SETTINGS } from '../../domain/world/settings.js';
import { configureNav, noteOpen, prune as prunePins, pinMenuItems, pinned as isPinnedRef, togglePin, navRow, splitClick } from './nav.js';
import { describeError } from '../../domain/world/errors.js';
import { opsEventsOf } from '../../domain/world/sim-ops.js';
import { appFlag, evaluateFlags, flagOn } from '../../domain/world/flags.js';
import { resolveView } from '../../domain/world/view.js';
import { createWorld, patchUnit, importWorld, setWorldModel } from '../../domain/world/world-sets.js';
import { openNewWorldModal, STARTER_WORLD_DESIGNS } from './new-world-modal.js';
import { WORLD_MODEL_ENDINGS, WORLD_MODEL_FILE, withPlacedFile, newWorldModel, placedPartId } from '../../domain/world/world-model.js';
import { placeUnitOperation, addSimulatedComputerOperation, setDeviceOperation, removeUnitOperation, addGroupOperation, patchGroupOperation, removeGroupOperation, setUnitGroupOperation, mountPartOperation, renameOperation, addFollowOperation, createOperation, WORLD_MESSAGES, WORLD_ROOT, WORLD_PALETTE, SIMULATED_COMPUTERS } from '../../domain/world/world-operations.js';
import { LIBRARY_DRAG_TYPE, deviceShelf } from '../../domain/world/library.js';
import { forkOperation, startThreadOperation, RUN_MESSAGES, RUN_ROOT } from '../../domain/world/run-operations.js';
import { createBranchOperation, addRemoteOperation, forkRepositoryOperation, GIT_MESSAGES } from '../../domain/world/git-operations.js';
import { makeReleaseOperation, RELEASE_MESSAGES } from '../../domain/world/release-operations.js';
import { addChannelOperation, editDefinitionOperation, editChannelOperation, removeChannelOperation, newDefinitionOperation, blankDefinition, DEVICE_MESSAGES, DEVICE_ROOT } from '../../domain/world/device-operations.js';
import { openOperation, openParams, attachOpPanels, keepOpPanels } from './op-panel.js';
import { cleanPath, joinPath, parentOf, within, relativeTo } from '../../domain/world/drives.js';
import { folderViewPath, parseFolderView } from '../../domain/world/folder-view.js';
import { addressOfFilesPage, browserPathOf, folderPageOf } from '../../domain/world/address-paths.js';
import { address, parseAddress, resolveRef, refFrom, refTo, folderOf, driveOf, pathOf as addressPath, isAddress, nameOf, within as inside, fileHref, isShipped, shippedPath, SHIPPED_DRIVE, SHIPPED_ACCOUNT, GLOBAL } from '../../domain/world/addresses.js';
import { createPlaces, catalogFolderOf } from './places.js';
import { fetchWithin } from './boot-deadline.js';
/** Settles once the page has its shipped drive (cloud://home/user-commandagi: global/ and examples/, GlobalDrive). */
let shippedRegistered;
const shippedReady = new Promise(resolve => { shippedRegistered = resolve; });
/** A boot read that a dropped request does not end: asked again after 0.4 and 1.6 s (files.js readRetrying). */
const bootFetch = readRetrying(fetchWithin);
import { clearNumberTraces } from './page-kernel.js';
import { validateWorld, exportWorld, worldBounds, worldModelAddress } from '../../domain/world/worlds.js';
import { placedModels, resolveDevice, candidates, formatsOf, modelAddress, makeModel, frameSize, isDocumentModel, hasModel, PROXY } from '../../domain/world/models.js';
import { splitDeviceKey } from '../../domain/world/factory.js';
import { encodeGLB, modelNodeNames, parseGLB } from '../../domain/world/geometry.js';
import { leaf, paneIds, splitPane, closePane, setRatio, neighbour, layout as paneLayout, movePane, graftTree, dropTarget, previewRect, fileOpenTarget, isBlank } from '../../domain/world/panes.js';
import { recommendedActions, templateActions, proposalActions, startsOf, findAction } from '../../domain/world/newtab.js';
import { RECENT_MAX } from '../../domain/world/awareness.js';
import { showsOf } from '../../domain/world/kind-samples.js';
import { startFromAction } from './start-action.js';
import { recentsIn } from '../../domain/world/recents.js';
import { walkDriveRoot } from './drive-walk.js';
import { openDataRooms as openDataRoomsOf, dataRoomChoices as dataRoomChoicesOf } from './data-rooms.js';
import { renderHome, homeMenu, ago } from './home.js';
import { renderEmbeddings } from './embeddings-view.js';
import { renderGraph } from './graph-view.js';
import { renderGraphSheet, GRAPH_SHEET_SECTIONS } from './graph-sheet.js';
import { normalizeGraphConfig } from '../../domain/world/graph-config.js';
import { isPairingHash, decodeUrlState } from '../../domain/world/url-state.js';
import { createUrlSync } from './url-sync.js';
import { createLiveGraph, graphNeighborhood } from './live-graph.js';
import { createSourceGraph } from './source-graph.js';
import { homeOf, homeSuggestions, fileRows, sortRows, bareName, projectTaskCounts, threadRows, agentRows, homeFolderSettings, homeFolderKey, newDocumentFolder, blankOf, blankPage } from '../../domain/world/home.js';
import { colourBy, mapQuery, fileView, viewHref, viewOfHref } from '../../domain/world/embedding-map.js';
import { HOSTS as CAPABILITY_HOSTS } from '../../domain/world/capabilities.js';
import { blankFile } from '../../domain/world/blank-files.js';
import { folderOfRealization } from '../../domain/world/scopes.js';
import { localAgents } from '../../domain/world/command-center.js';
import { diffHeadline, diffItems } from './design-diff-words.js';
import { configureRecents, noteRecent, nameRecent, forgetRecent, allRecents, recentLevels, recentsFailure, onRecents, sourceLevel } from './recents.js';
import { candidates as paramCandidates, liveItems } from './dashboards.js';
import { uploadShareFiles } from '../../runtime/adapters/share-copy.js';
import { shareTokenOf, shareWorldOf, shareAtOf, shareAtMs, shareKind, shareLayout, shareTargets, shareDashboardChoices, worldOfRun, runFolderOf } from '../../domain/world/shares.js';
import { reportDialog, blockFlow } from './moderation.js';
import { shareStrip, shareGone, createShareLink, shareOptionsDialog, shareLinkDialog, renderShareLinks, readShare, copyShareToMyFiles } from './shares.js';
import { opensAsWorld, opensAsDefinition } from '../../domain/world/document-kinds.js';
import { developerMode, readDeveloperModeFrom, kindIcon, kindLabel, renamedName, shownName, shownNameAmong } from './file-names.js';
readDeveloperModeFrom(key => setting(key));
import { isDashboardPath, dashboardId, dashboardPath, DASHBOARD_EXT, validateDashboard, resolveParams, paramsSchema, instantiate, resolveStrands, expandRepeats, toTab, capture } from '../../domain/world/dashboards.js';
import { GlobalDrive, readRetrying, UserSource, ScopedSource, folderHeader, SelectionSource, HostSource, BrowserSource, ShareSource, AccountSource, walk, openLocalSource, restoreLocalSource, changedElsewhere, movedTo, walkEntries } from '../../runtime/adapters/files.js';
import { moveToTrash, inTrash, TRASH_DIR } from './react/apps/task-files.js';
import { driveWrites, moveOn, writeFreeIn } from './drive-writes.js';
import { ensureEditorStyles, onMergedSave } from './editors/save.js';
import { keepIn } from '../../runtime/adapters/sync.js';
import { CameraPool } from '../../runtime/adapters/devices.js';
import { HIDDEN_RELEASE_MS } from '../../runtime/adapters/visibility.js';
import { agentsClient } from './agents.js';
import { askGrant, call as cloudCall, cloudTransport } from './grants.js';
import { designSimulationRecorder } from './design-sim-recorder.js';
import { recordMedia } from '../../runtime/adapters/streams.js';
import { configureTerminals, terminalMenu, mountTerminal } from './terminals.js';
import { configureDevices, channelLive, heldStreams, liveStreams, unitStreams, unitStatus, unitState, anyBusy, spanOf, openRunId, openRunsOf, ofOpenRun, openRunById, openRun, onRun, startThread, startConversation, startRun, say as sayInRun, note as noteInRun, readRun, closeRun, forkRun, closeAllNow, setPanePause, setPaneHold, relayAction, kernelTargets, kernelExecute, kernelInterrupt, kernelRestart, kernelGrant, twin, stopUnit, calibrationBus, gcodeCalibrationBus, unitArmWarning, disabledJoints } from './devices.js';
import { openCalibration } from './calibrate-modal.js';
import { guidedCalibration, appliedCalibration, gcodeCalibration, withJointDisabled } from '../../domain/world/calibration.js';
import { timebar } from './timeline.js';
import { windowClock } from './clock.js';
import { configureDevicesApp, renderDevicesApp, openPairing, offerThisHost, connectMenu, unitDetails, unitGrant } from './devices-app.js';
import { mountUnitAffordance, seatRealtimeAgent, cardAgentsOf, localUnitPrompt, tellSeated } from './unit-affordance.js';
import { wiringView } from './wiring.js';
import { configureFollow, followSection, followHost } from './follow-ui.js';
import { twinDragHandler, ghostOf } from './twin-drag.js';
import { followAgentRun } from './agent-run-follow.js';
import { FOLLOW_DEFAULTS } from '../../domain/world/follow.js';
import { mountComputer } from './computer.js';
import { acceptPairingOperation } from '../../domain/world/network-operations.js';
import { configureNetwork, peerSource, callPeer } from './network.js';
import { renderNavbar } from './navbar.js';
import { stateAt, channelsOf } from '../../domain/world/streams.js';
import { streamHeld } from '../../domain/world/streamview.js';
import { runSpan, runLabel, membersAt, joinsOf, messages as runMessages, runsOf, message as runMessage } from '../../domain/world/runs.js';
import { worldSuggestions, runSuggestions, leadLine } from '../../domain/world/suggestions.js';
import { appForPage, openTarget, sheetForPage } from './page-links.js';
import { openSheet, openSheetNow, onSheetChange } from './sheet.js';
import { editRequests, renderEditRequestsSheet, editRequestNotice, editRequestsWaitingNotice } from './edit-requests.js';
import { renderSearchSheet } from './search-sheet.js';
import { renderAppsTab } from './apps-tab.js';
import { renderConnectionsTab } from './connections-tab.js';
import { railPins, appFilter } from '../../domain/world/sidebar.js';
import { pickLocale, addressLocale, appLabel, currentLocale, l10n, label as resolveLabel, commandTitle, LOCALE_NAMES } from './i18n.js';
import { pageRunner } from './sync.js';
import { startQuestionsTab, questionsView, hostQuestions, cloudQuestions, contextOf, askedIn } from './questions.js';
import { focusQuestion } from './editors/run.js';
import { testRunsFolder, mountRunsFolder } from './editors/runs-folder.js';
import { replicaId } from './replica.js';
import { loadLocale } from './locale-load.js';
import { unitPose, bodyRoot, toolMarker, skeletonMarkers, segmentMarkers, checkLinks, checkInertials, checkModelLinks, modelPose, poseModel, unknownMarkers, glowLamps } from '../../domain/world/pose.js';
import { robotStates } from '../../domain/world/sim-robots.js';
import { unitTracks, stateTimes } from '../../domain/world/run-units.js';
import { lensOf, frustumSegments } from '../../domain/world/lens.js';
import { assumedRapids } from '../../domain/world/twin.js';
import { unitCameraMarks, unitCameras } from '../../domain/world/scene-cameras.js';
import { twinScene, modelWorld } from '../../domain/world/designs.js';
import { cameraHandles, patchedUnits } from './camera-handles.js';
import { pickedRun, pickRun, pickOf, liveRunOf, pickLiveRun, onRunPick, runsOfFile, loadRun, loadRunAnywhere, readyRun, listRuns, runFoldersBelow } from './runs.js';
import { appendNote } from './conversation.js';
import { liveThread, mountRefs, externalMountRefs, runParents, mountedTaskPaths } from '../../domain/world/thread-live.js';
import { runPicker, realityMark } from './run-picker.js';
import { fileMenuItems as fileMenu, graphEditorFor } from './file-menu.js';
import { deviceUnits, unitKey, parseUnitKey } from '../../domain/world/streams.js';
import { DOCKS, RAIL, clampDockSize, reveal as revealRegions, rehome } from '../../domain/world/regions.js';
import { createPanelRegistry, fileOwner, SHELL, panelKey, panelIcon } from './panels.js';
import { createLinkedSelection } from './linked-selection.js';
import { dockDrag, guard, panelRegion, panelHeader, setPanelHeader, createHeaderBreadcrumbs, disposePanelHeader, scrollEdges, createCinema } from './regions.js';
import { installCustomControls } from './controls.js';
// Every module of the shell loaded: the page's start guard stands down (boot-guard.js).
globalThis.commandagiBoot?.started();
installCustomControls();
const $ = document.querySelector.bind(document), app = $('#app');
const cameras = new CameraPool();
/** File editors get their host services here; they never import app.js (client/editors/registry.js). */
/** The panes' clocks and the time bar (clock.js, timeline.js): built once; the shell's renders re-attach the bar. */
const timeBar = timebar(windowClock);
// A handle for checks from outside the page (tests/workbench/browser_time.mjs): the bar's clock, and each pane's by id.
globalThis.commandagiClocks = windowClock;
onMergedSave(({ path, name }) => logEvent(l10n('workbench.ui.name-was-changed-by-someone-else-meanwhile', '{name} was changed by someone else meanwhile: your save was merged with their edit (different lines), and both are kept.', { name: name ?? path })));
configureEditors({ clock: windowClock, cameras, toast: (m, error, topUp) => toast(m, error, topUp), log: m => logEvent(m) });
/**
 * The events log: what happened, and raw error detail a toast only summarises. Each event is one line of the day's file
 * at the user level, `.commandagi/events/<yyyy-mm-dd>.jsonl` (docs/regions.md § events), which opens like any file. A
 * page with no user level yet (signed out, no host, no browser folder) records none: its toasts are all it says.
 */
let eventWrites = Promise.resolve();
function eventsFile(t = new Date()) {
    let loc = null;
    try {
        const at = userLevel();
        loc = at && locate(at);
    }
    catch {
        // Before the shell's drives are declared (an event while the module loads): no user level yet.
    }
    // This computer's user level grows only its logs (UserSource appendLog); a cloud or browser folder grows any file.
    const grow = loc && (loc.source.appendLog ?? loc.source.append);
    return typeof grow === 'function' ? { source: loc.source, path: joinPath(loc.path, `events/${t.toISOString().slice(0, 10)}.jsonl`), grow: (path, bytes) => grow.call(loc.source, path, bytes) } : null;
}
function logEvent(message, error = false, detail = null) {
    const t = new Date(), file = eventsFile(t);
    if (!file)
        return;
    const line = JSON.stringify({ t: t.toISOString(), message: String(message), ...(error ? { error: true } : {}), ...(detail ? { detail: String(detail) } : {}) }) + '\n';
    // One append after another: the lines keep their order.
    eventWrites = eventWrites.then(() => file.grow(file.path, new TextEncoder().encode(line))).catch(() => { });
}
/** Open today's events file (the palette's "open the events log"). */
function openEventsFile() {
    const file = eventsFile();
    if (!file)
        return void toast(l10n('workbench.ui.no-events-file-here', 'This page keeps no events file: sign in or open a folder'), true);
    void eventWrites.then(() => openFileAt(file.path, () => { }, { source: file.source }));
}
/** Dock tabs (client/panels.js); cinema claims (client/regions.js). */
const panels = createPanelRegistry(), cinema = createCinema();
/** Live surfaces (live.js): what a pane mounts once and keeps across renders — old commandagi's React editors. */
const live = createLive();
// An editor bringing forward one of its own tabs never slides a drawer over its work on a phone (revealState would).
configureEditors({ live, panels, reveal: (region, key) => { const was = drawer; revealState(region, key); if (isPhone())
        drawer = was; render(); }, rehome: (from, to) => { ({ left: dock, right } = rehome({ left: dock, right }, from, to)); persistUI(); }, confirm: confirmDialog, prompt: promptDialog, pickFile: fileDialog, launchSimulation: (...a) => launchSimulation(...a), designRuns: (...a) => designRuns(...a), me: () => me(), streamOpen: (meta, at) => streamOpen(meta, at), openRoute: href => openPage(href),
    // Why a file cannot be written here and the way forward, followed as the platform answers (an editor's read-only note).
    readOnlyOf: (source, path) => readOnlyOf(source, path), followReach: f => { reachFollowers.add(f); return () => reachFollowers.delete(f); },
    // A file of the focused pane's drive in the sidebar (nav.js): an agent's view pins its agent.tsx.
    pins: { pinned: path => isPinnedRef({ kind: 'file', path }), toggle: path => togglePin({ kind: 'file', path }) } });
/**
 * Notebook kernels (the notebook editor): a computer's `kernel` channel through the local host (devices.js, under a
 * standing grant), and the platform's serverless Python when an account is signed in — old commandagi's notebook
 * targets (a computer, or `serverless`: `POST /repl`, the client carrying the replayed session between cells).
 */
const CLOUD_KERNEL = 'cloud:python';
/** The digital twin's door (devices.js `twin`): the 3D app's CAM and slicing modes read a unit's streams and run programs through it. */
configureEditors({ twin });
configureEditors({ commandsChanged: () => refreshPalette() });
/**
 * Linked selection (linked-selection.js): one channel per tab, so a part picked in a pane lights its line in the BOM tab.
 */
const linkedSelection = createLinkedSelection();
configureEditors({ linked: paneId => linkedSelection.channel(tabs.find(t => paneId && t.panes[paneId])?.id ?? activeId) });
/**
 * Universal Annotations (annotations.js + annotations-ui.js, lazy-loaded so cold first-draw stays light).
 * Every editor (React via EditorAnnotationsScope, vanilla via surface.setAnnotator) publishes its handle here;
 * clicking the standard Annotate toggle in any pane header (or pressing Alt+A) opens the overlay & rail.
 */
const annotationAdapterMap = new Map(), annotationAdapterSubs = new Set();
const annotationAdapters = {
    set(paneId, handle) {
        if (!paneId) return;
        if (handle) annotationAdapterMap.set(paneId, handle);
        else annotationAdapterMap.delete(paneId);
        for (const fn of [...annotationAdapterSubs]) try { fn(paneId, annotationAdapterMap.get(paneId) ?? null); } catch { }
    },
    get: paneId => annotationAdapterMap.get(paneId) ?? null,
    clear(paneId, handle) {
        if (!paneId) return;
        if (handle && annotationAdapterMap.get(paneId) !== handle) return;
        if (annotationAdapterMap.delete(paneId))
            for (const fn of [...annotationAdapterSubs]) try { fn(paneId, null); } catch { }
    },
    subscribe(fn) { annotationAdapterSubs.add(fn); return () => annotationAdapterSubs.delete(fn); },
};
let annotationsMgr = null, annotationsMgrLoading = null;
const EMPTY_ANN_SNAP = { active: false, items: [], selectedId: null };
const pendingAnnSubs = new Map();
function ensureAnnotationsMgr() {
    if (annotationsMgr)
        return Promise.resolve(annotationsMgr);
    return annotationsMgrLoading ??= import('./annotations-ui.js').then(({ createPaneAnnotationManager }) => {
        annotationsMgr = createPaneAnnotationManager({
            adapters: annotationAdapters,
            me: () => me(),
            toast: (m, err) => toast(m, err),
            openAgent: paneId => {
                const owner = paneId ? `file:${paneId}` : null;
                if (owner)
                    reveal('right', panelKey(owner, 'agent'));
            },
            onOpenRail: () => {
                reveal('right', '#annotations');
            },
            onRailChange: () => {
                rightRegion?.paint();
            },
        });
        for (const [paneId, cbs] of pendingAnnSubs)
            for (const cb of cbs)
                annotationsMgr.subscribeState(paneId, cb);
        pendingAnnSubs.clear();
        return annotationsMgr;
    });
}
function paneAnnotationMeta(pane, paneId) {
    if (!pane || isBlank(pane))
        return null;
    const { drive } = placeOf(pane);
    if (pane.kind === 'files' && pane.selected) {
        const ed = paneEditor(pane, pane.selected) ?? editorsFor(pane.selected)[0]?.id ?? null;
        return { source: drive ?? null, path: pane.selected, editorId: ed, paneKind: 'files', title: shownName(pane.selected) };
    }
    if (pane.kind === 'untitled' && pane.untitled)
        return { source: drive ?? null, path: null, editorId: pane.untitled.editor ?? null, paneKind: 'untitled', title: pane.untitled.name ?? '', storageKey: `untitled:${paneId}:${pane.untitled.name ?? ''}` };
    if (pane.kind === 'world')
        return { source: drive ?? null, path: null, editorId: 'world', paneKind: 'world', title: pane.world ?? 'world', storageKey: `world:${pane.world ?? paneId}` };
    return { source: drive ?? null, path: null, appId: pane.kind, paneKind: pane.kind, title: pane.title ?? pane.kind, storageKey: `app:${pane.kind}:${pane.route ?? paneId}` };
}
function syncPaneAnnotations(paneId, paneEl, pane) {
    const meta = paneAnnotationMeta(pane, paneId);
    if (!meta || !paneEl)
        return;
    if (annotationsMgr) {
        annotationsMgr.syncPane({ paneId, paneEl, meta });
        return;
    }
    // Load sidecar badge counts quietly in the background for file panes without blocking first draw.
    if (meta.path || annotationAdapterMap.has(paneId))
        void ensureAnnotationsMgr().then(mgr => { if (paneEl.isConnected) mgr.syncPane({ paneId, paneEl, meta }); }).catch(() => { });
}
async function togglePaneAnnotations(paneId) {
    if (!paneId)
        return;
    const tab = activeTab(), pane = tab?.panes?.[paneId];
    const paneEl = document.querySelector(`[data-pane="${CSS.escape(paneId)}"]`);
    const meta = paneAnnotationMeta(pane, paneId);
    if (!meta || !paneEl)
        return;
    const mgr = await ensureAnnotationsMgr();
    mgr.syncPane({ paneId, paneEl, meta });
    mgr.toggle(paneId);
}
configureEditors({
    annotations: {
        publish: (paneId, handle) => annotationAdapters.set(paneId, handle),
        clear: (paneId, handle) => annotationAdapters.clear(paneId, handle),
        getState: paneId => annotationsMgr ? annotationsMgr.getSnapshot(paneId) : EMPTY_ANN_SNAP,
        subscribeState: (paneId, cb) => {
            if (annotationsMgr)
                return annotationsMgr.subscribeState(paneId, cb);
            let set = pendingAnnSubs.get(paneId);
            if (!set) pendingAnnSubs.set(paneId, set = new Set());
            set.add(cb);
            return () => set.delete(cb);
        },
        requestCreate: (paneId, draft) => void ensureAnnotationsMgr().then(mgr => mgr.requestCreate(paneId, draft)),
        selectAnnotation: (paneId, id) => void ensureAnnotationsMgr().then(mgr => mgr.selectAnnotation(paneId, id)),
    },
});
/** A device definition by address, read when asked (a simulation's robots name theirs by ref: sim-devices.js). */
configureEditors({ readDevice: (addr, inputs) => places.deviceAt(addr, inputs), readModel: (t, o) => modelMeshes(t, o) });
configureEditors({ kernels: {
        async list() {
            const cloudOk = !!account.signedIn;
            return [...kernelTargets(), { id: CLOUD_KERNEL, label: l10n('workbench.ui.commandagi-cloud-serverless-python', 'CommandAGI cloud (serverless Python)'), kind: 'cloud', available: cloudOk, ...(cloudOk ? {} : { reason: l10n('workbench.ui.sign-in-to-your-commandagi-account', 'Sign in to your CommandAGI account to run cells in the cloud') }) }];
        },
        async execute(id, code, { cell, session } = {}) {
            if (id !== CLOUD_KERNEL)
                return kernelExecute(id, code, { cell });
            const r = await fetch('/platform/v1/repl', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': pageToken ?? '' }, body: JSON.stringify({ lang: 'python', source: code, ...(session ? { session } : {}) }) });
            const data = await r.json().catch(() => ({}));
            if (!r.ok)
                throw Error(data.message || data.error || l10n('workbench.ui.the-cloud-kernel-answered-status', 'The cloud kernel answered {status}', { status: r.status }));
            const outputs = [...(data.stdout ? [{ kind: 'text', value: data.stdout }] : []), ...(data.stderr ? [{ kind: 'error', value: data.stderr }] : [])];
            return { status: data.stderr ? 'error' : 'ok', outputs, session: data.session };
        },
        interrupt: async id => { if (id !== CLOUD_KERNEL)
            await kernelInterrupt(id); },
        restart: async id => { if (id !== CLOUD_KERNEL)
            await kernelRestart(id); },
        grant: (id, hours) => kernelGrant(id, hours)
    } });
/**
 * Whether someone holds a stream open now, so a viewer says `open` rather than "interrupted: state unknown": this
 * page (its devices view), the local host's GET /devices/streams — its agents' channels (a caller through the device
 * network's relay included) and what every other open page of this host holds — or, for a stream that lives on a
 * paired host (`source` is that host's drive), that host's answer through the relay. Without a host, only this page.
 */
async function streamOpen(meta, { source = null } = {}) {
    if (!meta?.run || !meta.unit || !meta.channel || meta.ended)
        return false;
    // stream.json names no world: its run does. The run this page holds open is the one with this id.
    const held = ofOpenRun(meta.run);
    if (held && channelLive(held, meta.unit, meta.channel))
        return true;
    if (!pageToken)
        return false;
    const peer = peerHostOf(source);
    try {
        if (peer)
            return streamHeld(meta, (await callPeer(peer, 'streams', {}))?.streams ?? []);
        const r = await fetch('/devices/streams', { headers: { 'x-commandagi-window': pageToken } });
        return r.ok && streamHeld(meta, await r.json());
    }
    catch {
        return false;
    }
}
/** The paired host an open file's drive belongs to (`local://<host>/<mount>`), or null for this host's own drives. */
function peerHostOf(source) {
    const m = /^local:\/\/([^/]+)\/[^/]+$/.exec(source?.id ?? '');
    return m && m[1] !== hostInfo?.hostId ? m[1] : null;
}
/** The shell's own panel: the details the focused pane's view writes into. */
let detailsNode = null;
// Details says what is selected in the focused pane. With nothing selected it has nothing to say, and the right dock
// does not list it (`quiet`, regions.js): the tab comes and goes with the selection (owner 2026-11-18). A draw of the
// window empties the details and the panes write them again: while it runs, the tab stays as it was, so a redraw
// never takes it away for a frame.
let detailsHeld = false;
const detailsQuiet = () => {
    const has = !!detailsNode?.childElementCount;
    if (has || drawing !== renderSeq)
        detailsHeld = has;
    return !detailsHeld;
};
panels.contribute(SHELL, { id: 'details', region: 'right', label: () => l10n('workbench.ui.details-tab', 'Details'), order: 0, quiet: detailsQuiet, render: el => { el.append(detailsNode); } });
panels.contribute(SHELL, Object.defineProperties({
    id: 'annotations',
    region: 'right',
    icon: 'pin',
    label: () => l10n('workbench.ui.annotations-tab', 'Annotations'),
    order: 255,
    quiet: () => !paneAnnotationMeta(focusedPane(), activeTab()?.focus),
    render(el) {
        let alive = true;
        let unmount = null;
        const mountWith = mgr => {
            if (!alive || !el.isConnected)
                return;
            const pid = activeTab()?.focus;
            const pane = pid ? activeTab()?.panes?.[pid] : null;
            const paneEl = pid ? document.querySelector(`[data-pane="${CSS.escape(pid)}"]`) : null;
            const meta = pane && pid ? paneAnnotationMeta(pane, pid) : null;
            if (meta && paneEl)
                mgr.syncPane({ paneId: pid, paneEl, meta });
            unmount = mgr.mountDock(el, () => activeTab()?.focus ?? null);
        };
        if (annotationsMgr)
            mountWith(annotationsMgr);
        else
            void ensureAnnotationsMgr().then(mountWith).catch(() => { });
        return () => {
            alive = false;
            unmount?.();
            unmount = null;
        };
    },
}, {
    dot: {
        enumerable: true,
        get() { return (annotationsMgr?.openCount(activeTab()?.focus) ?? 0) > 0; },
    },
}));
let rightRegion = null;
const assets = new Map(), assetErrors = new Map(), assetLoads = new Map(), assetDeps = new Map(), placedCache = new Map();
/**
 * Each world's own model (`world.tsx → model`, a `.3d.tsx`) by its address, as the 3D app's preview builds it
 * (previews.js meshesAt): the world view draws what the world's picture draws (docs/worlds-and-runs.md).
 * { meshes, joints (its own `<joint>`s, by part name), error, deps, loading }; forgotten when a file it read changes.
 */
const worldModels = new Map();
function worldModel(addr) {
    if (!addr)
        return null;
    let m = worldModels.get(addr);
    if (!m) {
        m = { meshes: null, error: null, deps: [addr], loading: true };
        worldModels.set(addr, m);
        const kept = m;
        // A model mesh is no unit: it takes no picks (an id would select a unit of that name).
        void meshesAt(addr).then(async (r) => {
            Object.assign(kept, { ...r, meshes: r.meshes?.map(x => ({ ...x, id: null })) ?? null });
            kept.unwatched = new Map(await Promise.all(r.deps.filter(d => typeof locate(d)?.source.watch !== 'function').map(async (d) => [d, await versionNow(d)])));
        }, e => Object.assign(kept, { error: String(e?.message ?? e) })).finally(() => { kept.loading = false; if (worldModels.get(addr) === kept)
            drawWorldPanes(); });
    }
    return m;
}
/** How high some meshes stand (mm, rounded): the view says it, so a check sees the model as large as its file draws it. */
function heightOf(meshes) {
    let lo = Infinity, hi = -Infinity;
    for (const m of meshes)
        for (let i = 2; i < (m.positions?.length ?? 0); i += 3) {
            lo = Math.min(lo, m.positions[i]);
            hi = Math.max(hi, m.positions[i]);
        }
    return hi >= lo ? Math.round(hi - lo) : 0;
}
/** The version of the file at `addr` now (a drive's `versionAt`, else a read), or null when it does not read. */
async function versionNow(addr) {
    const loc = locate(addr);
    try {
        return loc ? typeof loc.source.versionAt === 'function' ? await loc.source.versionAt(loc.path) : (await loc.source.read(loc.path)).version ?? null : null;
    }
    catch {
        return null;
    }
}
/**
 * A model read files on a drive with no watch (`cloud://`): when the page is in view again, each such file is asked for
 * its version, and a file that changed builds the model again (and forgets the pictures drawn from it).
 */
async function recheckWorldModels() {
    for (const m of [...worldModels.values()])
        for (const [d, v] of m.unwatched ?? [])
            if (await versionNow(d) !== v) {
                invalidate(d);
                forgetWorldModels(d);
                break;
            }
}
addEventListener('focus', () => void recheckWorldModels());
scrollEdges(document);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible')
    void recheckWorldModels(); });
function forgetWorldModels(addr) {
    let any = false;
    for (const [at, m] of worldModels)
        if (m.deps.some(d => d === addr || inside(d, addr)))
            any = worldModels.delete(at);
    if (any)
        drawWorldPanes();
}
/** Draw again when a world pane is on screen (a world's model was built or forgotten). */
function drawWorldPanes() {
    if (shownPanes.some(({ paneId }) => activeTab().panes[paneId]?.kind === 'world'))
        void render();
}
/** site: the hosted site's /host.json ({ kind: 'hosted', … }) when this page is the hosted workbench, else null.
 *  account: the platform door's answer (/platform.json: the local host's key, or the hosted site's session), with
 *  `signedIn` and `me` (its account) spelled out. */
let site = null, account = { signedIn: false };
/** cloud: the signed-in account's levels (cloud-levels.js), or a signed-out state. */
let cloud = { signedIn: false, accounts: null, names: {}, levels: [] };
/** Settles once the page has read its account's levels at boot (a read of another home before then answers nothing). */
let cloudRead = () => { };
const cloudReady = new Promise(r => { cloudRead = r; });
let hostInfo = null, userSource = null, cleanups = [], renderSeq = 0, renderingPane = null, paneSeq = 1, focusFrom = null, paneDocks = null, booted = false, sources = {}, tabId = 1;
/**
 * What a pane can show: an app (apps.js). The shell's own views are apps that render with the shell; bundled apps
 * (old commandagi's) join at boot. `empty` is a fresh pane (new tab, new split) waiting for a file from the explorer.
 * A pane may also hold an untitled document: { kind: 'untitled', untitled: { editor, name } } until its first save.
 */
const appRegistry = createAppRegistry();
// The file viewer (`files`: a file, a folder, or with nothing chosen the new tab) is reached from a file, not the Apps picker.
// i18n-ignore: registry names are shown through appLabel (core.apps.<id>) at render
for (const [id, name, icon, render, showInAppPicker = true] of [['files', 'file viewer', 'file', renderFiles, false], ['world', 'World', 'world', renderWorld], ['simulator', 'Simulator', 'play', renderSimulator], ['settings', 'Settings', 'gear', renderSettingsPage], ['wiring', 'wiring', 'link', renderWiring, false], ['graph', 'Graph', 'graph', renderGraphPage, false]])
    appRegistry.register({ id, name, icon, render, showInAppPicker });
// The workflows app (docs/workflows.md § the app): a `.flow.*` file, its graph, and a supervised run of it.
// i18n-ignore: registry names are shown through appLabel (core.apps.<id>) at render
appRegistry.register({ id: 'workflows', name: 'Workflows', icon: 'branch', render: ({ detail }) => {
    const body = h('div', { class: 'detail-body stack' });
    detail.append(h('h1', {}, appLabel('workflows', 'Workflows')), body);
    body.append(notice(l10n('workbench.ui.workflow-intro', 'Design a graph in a flow code file. Run its steps and inspect what happened.')),
        button(l10n('workbench.ui.workflow-new', 'New workflow'), () => newTab('editor:flow', { at: placeFrom(focusedPane()) }), { 'data-app-action': 'new-workflow' }));
} });
const BUILT_IN = new Set([...appRegistry.list().map(a => a.id), 'devices']);
appRegistry.register({ id: 'computer', name: 'Computer', icon: 'laptop', pages: ['/computer'], mount: (node) => mountComputer(node, {
    token: () => pageToken,
    openScreen: async screen => {
        places.forget(screen.world);
        openWorld(screen.world);
        await places.ready(current());
        openChannel(`${screen.world}#${screen.unit}`, 'computer');
    }
}) });
/**
 * The devices app (devices-app.js): the one general devices app — every device, any world, any host, filtered by
 * channel format; per unit its channels' consoles, streams, twin, runs and grants. Pages link to it by the page
 * `/devices` (`/devices/machine/<id>`: one machine the account lists), the page every machine kind of old commandagi's
 * artifact registry now names. Its hosts card and a unit's details are where the device network (network.js) is shown.
 */
appRegistry.register({ id: 'devices', name: 'Devices', icon: 'cpu', pages: ['/devices'], render: context => renderDevicesApp(context), contributes: { commands: [
            { id: 'devices.connect', title: 'Devices: connect a device…', keywords: 'drivers channels serial camera', keys: [{ key: 'Mod+K Mod+C', when: 'paneKind == devices' }], run: () => { if (current().kind !== 'devices')
                    show('devices', { channel: null }); if (current().kind !== 'devices')
                    return; Object.assign(current(), { channel: null }); render(); const fab = document.querySelector('.detail.focused .fab.floating, .fab.floating'); if (fab)
                connectMenu(fab); } },
            // i18n-ignore: command titles are shown through commandTitle (workbench.command.<id>)
            { id: 'devices.pair', title: 'Devices: pair a host…', keywords: 'network link qr connect accept', params: acceptPairingOperation.params, open: () => openPairing(), run: args => openPairing(args.link) },
            // i18n-ignore: command titles are shown through commandTitle (workbench.command.<id>)
            { id: 'devices.offer', title: 'Devices: offer this host…', keywords: 'network link qr pair', run: () => offerThisHost() },
            // i18n-ignore: command titles are shown through commandTitle (workbench.command.<id>)
            { id: 'devices.new-definition', title: 'Devices: new device definition…', keywords: 'definition.tsx channels create', run: () => { if (current().kind !== 'devices')
                    show('devices', { channel: null, definitionFile: null }); if (current().kind !== 'devices')
                    return; Object.assign(current(), { channel: null, definitionFile: null }); render(); newDefinitionIn(focusedPane(), document.querySelector('.detail.focused [data-operation-open="newDefinition"]')); } },
            // i18n-ignore: command titles are shown through commandTitle (workbench.command.<id>)
            { id: 'terminal.show', title: 'Open a terminal', keywords: 'shell console pty command line', keys: ['Ctrl+`'], run: () => void terminalMenu(document.body).catch(e => toast(e, true)) }
        ] } });
/**
 * Postal mail's mailbox (editors/postal.js, docs/postal.md § the postal pane): the account's paper mail with no file
 * chosen. Its folders are its left-dock tab; a draft opens in the same pane. A `.letter.tsx` opened as a file is the
 * same view on that letter.
 */
appRegistry.register({ id: 'postal', name: 'Postal mail', icon: 'mailbox', settings: { app: 'postal' }, mount: (node, ctx) => mountMailbox(node, ctx) });
/**
 * Questions waiting for you (questions.js, docs/questions.md): the right region's tab, and this app in a pane (a
 * dashboard's "open questions" pane: `<pane kind="questions" />`). The page's sources are set at boot.
 */
let questionOptions = null;
appRegistry.register({ id: 'questions', name: 'Questions', icon: 'comment', fullHeader: true, mount: (node, ctx) => {
        const opts = questionOptions ?? { sources: [], me: () => me(), locate, open: q => openQuestion(q) };
        const view = questionsView({ ...opts, header: ctx?.surface?.header ?? null });
        node.append(view.el);
        return () => view.dispose();
    } });
/** Open a question's context: its run, on the question's moment (the run replay focuses it). */
function openQuestion(q) {
    const at = locate(contextOf(q));
    if (at)
        focusQuestion(at.path, q.id);
    openProjectFile(contextOf(q));
}
/** Share links (shares.js, docs/shares.md): every link this person made, with copy, open and revoke. */
appRegistry.register({ id: 'share-links', name: 'Share links', icon: 'link', render: context => renderShareLinks(context, { header, signedIn: () => !!cloud.signedIn || !!(site && account.signedIn), toast, openSettings, dataRoomChoices }) });
/** Whether an account is signed in here — an editor asks for an account's own services only then (host.jsx accountServices). */
configureEditors({ signedIn: () => !!cloud.signedIn || !!(site && account.signedIn) });
// A file opens only in an editor no feature flag hides from this account (docs/feature-flags.md).
configureEditors({ editorOn: id => appOn(id) });
/** Keyboard shortcuts (keybindings.js): every command with its keys; remapping writes `workbench.keybindings`. */
appRegistry.register({ id: 'keybindings', name: 'Keyboard shortcuts', icon: 'keyboard', render: context => renderKeybindings(context) });
/**
 * A terminal in a centre pane: one connection to a terminal session the local host holds (terminals.js; docs/devices.md
 * § device, session, connection). The pane's state names the session, so a reload connects it again.
 */
appRegistry.register({ id: 'terminal', name: 'Terminal', icon: 'terminal', showInAppPicker: false, mount: (node, ctx) => mountTerminal(node, ctx) });
/** A pane kind is an app id; saved layouts may name a bundled app registered only later at boot. */
const validKind = p => p?.kind === 'untitled' ? typeof p.untitled?.editor === 'string' && typeof p.untitled?.name === 'string' : typeof p?.kind === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(p.kind);
/** An app's name in the interface language (i18n.js: old commandagi's `core.apps.<id>`), else its registry name. */
// A registered app's name is read through the locale by the registry (apps.js): core.apps.<id>, else its English.
const appName = a => a.name;
// An editor whose new pane is not a document (the phone: an account's lines) names the pane itself (`paneTitle`).
const titleOf = pane => pane.kind === 'untitled' ? editorRegistry.get(pane.untitled.editor)?.paneTitle?.() ?? shownName(pane.untitled.name) : appRegistry.get(pane.kind) ? appName(appRegistry.get(pane.kind)) : pane.kind;
let untitledSeq = 1;
/** Layout classes. Phone: one column, docks as drawers, one pane at a time. Touch: bigger targets, long-press menus. */
const phoneQuery = matchMedia('(max-width: 640px)'), touchQuery = matchMedia('(pointer: coarse)');
const isPhone = () => phoneQuery.matches;
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
/** Phone-only transient state: which overlay covers the panes, if any: the drawer ('left') or the sheet ('right'). Never persisted. */
let drawer = null, relayout = () => { };
/** How long a phone's sheet waits with no tab before it shuts: longer than a view takes to mount again. */
const SHEET_EMPTY_MS = 600;
/** Set by each draw on a phone: open the drawer or the sheet without a redraw (the bar's ☰ and ◨). */
let phoneOverlay = null;
/** The shell's own history.back() that removes a closed overlay's entry is under way (popOverlay ignores its pop). */
let overlayBack = false;
/**
 * An open drawer or sheet is one entry of the history (docs/regions.md § the phone), so back (the browser's, Android's
 * key, iOS's swipe in the phone app's web view) closes it before it walks the stack. Opening pushes the entry; closing
 * it any other way (a pick, the scrim, a drag, Escape, ✕) takes the entry off with one history.back(), so the history
 * never grows. A tab placed while the entry is there takes the entry's place (placeTab).
 */
function syncOverlay() {
    if (overlayBack)
        return;
    const marked = history.state?.overlay ?? null;
    if (drawer && !marked)
        history.pushState({ ...history.state, overlay: drawer }, '');
    else if (drawer && marked !== drawer)
        history.replaceState({ ...history.state, overlay: drawer }, '');
    else if (!drawer && marked) {
        overlayBack = true;
        history.back();
    }
}
/** A history pop: true when all it did was close an overlay (or remove a closed one's entry), so the stack stays. */
function popOverlay(e) {
    if (overlayBack) {
        overlayBack = false;
        // Opened again while the entry went: it gets one again.
        syncOverlay();
        return true;
    }
    if (!drawer)
        return false;
    drawer = null;
    render();
    return e.state?.tab === undefined || e.state.tab === activeId;
}
/**
 * An arrival: what a link asked for when the page opened (`?make`, `?prompt`, `?open`), or the words kept through a
 * sign-in (docs/regions.md § the first minutes). No click asked for it, so a browser blocks a tab opened for it
 * (`window.open` needs a click): the first view it places takes the page's own view. A person's first click or key
 * ends it.
 */
let arriving = false;
function arrive() {
    arriving = true;
    const over = () => { arriving = false; removeEventListener('pointerdown', over, true); removeEventListener('keydown', over, true); };
    addEventListener('pointerdown', over, true);
    addEventListener('keydown', over, true);
}
/** A tab is a pane tree (core/panes.js) plus per-pane view state; `focus` is the pane the dock and keyboard act on. */
function makeTab(id, state) { const pid = 'p' + paneSeq++; return { id, root: leaf(pid), panes: { [pid]: state }, focus: pid }; }
/** Whether the page's one view is blank (a fresh tab's pane, nothing opened in it): what a browser page fills in place. */
const blankView = () => paneIds(activeTab().root).length === 1 && isBlank(activeTab().panes[activeTab().focus]);
/**
 * Whether placeTab sends what is opened to a browser tab of its own: only on a browser page whose one view is taken, and
 * only when the person asked for that (`files.openInNewTab`, off by default; owner, 2026-11-26). An arrival never does.
 */
const opensElsewhere = () => tabPlace === 'page' && !arriving && !!setting('files.openInNewTab') && !blankView();
/**
 * Show a tab made for something just opened, where this client keeps tabs (tab-home.js). The desktop app puts it in
 * front in its title bar. A phone, and a browser page, push it on the navigation stack, and back pops it (the OS's back
 * and the browser's come as popstate: backToTab). A browser page fills its view in place while that view is blank or an
 * arrival takes it, and opens a browser tab of its own at the tab's address (pageHref) only when `files.openInNewTab`
 * asks for it (opensElsewhere). Returns the tab when this page shows it, else null.
 */
function placeTab(tab) {
    if (tabPlace === 'page') {
        const here = activeTab(), elsewhere = opensElsewhere(), take = arriving || blankView();
        arriving = false;
        if (elsewhere) {
            window.open(pageHref(tab, paneFileAddress, location.pathname), '_blank', 'noopener');
            return null;
        }
        // In place, under the view's own id: the history's entry for it stays the entry of what took it.
        if (take) {
            forgetTab(here);
            tab.id = here.id;
            tabs[tabs.indexOf(here)] = tab;
            activeId = tab.id;
            return tab;
        }
    }
    tabs.push(tab);
    activeId = tab.id;
    // An open drawer's entry (syncOverlay) or a newly pushed browser hash entry (`!history.state?.tab`) becomes the tab's.
    if (tabPlace !== 'titlebar')
        history[history.state?.overlay || !history.state?.tab ? 'replaceState' : 'pushState']({ tab: tab.id }, '', urlSync ? urlSync.currentUrl() : '');
    return tab;
}
/**
 * The tabs a "bring it to the front" may choose: only the desktop app's title bar keeps tabs behind the one in front. A
 * stack and a browser page show their top (an older entry is reached by back).
 */
const openTabs = () => tabPlace === 'titlebar' ? tabs : [activeTab()];
/** The address of the one file a pane shows and nothing more (a page's own link: tab-home.js pageHref), else null. */
const paneFileAddress = pane => pane.kind === 'files' && typeof pane.selected === 'string' && !pane.selected.endsWith('/') && Object.keys(pane).every(k => ['kind', 'source', 'cwd', 'selected'].includes(k)) ? address(pane.source ?? homeDrive(), pane.selected) : null;
/** The browser's back (or the OS's, through the phone app's web view) on the stack: every tab above the entry's goes. */
function backToTab(id) {
    const kept = stackBackTo(tabs, id);
    if (kept === tabs) {
        history.replaceState({ tab: activeId }, '', id !== undefined ? (urlSync ? urlSync.currentUrl() : '') : location.pathname + location.search + location.hash);
        return;
    }
    for (const t of tabs.slice(kept.length))
        forgetTab(t);
    tabs = kept;
    activeId = tabs.at(-1).id;
    render();
}
/** What the page holds for a tab that goes: its panes' clocks and its linked selection. */
function forgetTab(tab) {
    for (const pid of Object.keys(tab.panes))
        windowClock.forget(pid);
    linkedSelection.drop(tab.id);
}
/**
 * A shared file's address (`?share=<token>`, docs/shares.md): the shell opens that one file or folder, read-only (the
 * project is a ShareSource: no write), in the dashboard for its kind, under a thin strip instead of the tabs, without
 * the left dock (unless the share is a folder of several things: its files are listed there) and without anything of
 * this browser's own layout read or written. `manifest`: the API's answer for the link; `explorer`: list its files.
 */
const share = { token: shareTokenOf(location.search), worldToken: shareWorldOf(location.search), manifest: null, kind: null, explorer: false };
/**
 * Presentation (`?present`): a world's 3D view fills the window with nothing over it — no shell, captions, tools,
 * selection or markers — for pictures of what a world shows (scripts/workbench/capture-stills.mjs). Nothing else changes.
 */
const present = new URLSearchParams(location.search).has('present');
/** Whether the shell is showing a share link (the thin strip, no layout of this browser's). */
const sharing = () => !!(share.token && share.manifest);
/** Where this client keeps what it opens (tab-home.js): the desktop app's title bar, a browser page, a phone's stack. */
const tabPlace = tabHome(clientKind());
/**
 * The layout (the tabs and the one in front) is kept where its client keeps it: the desktop app's window in this
 * browser's storage, a browser page and a phone's stack in that page's session (each browser tab is its own page, and
 * a reload keeps it). The docks' state is the person's, in this browser's storage, for every page.
 */
const layoutStore = () => tabPlace === 'titlebar' ? localStorage : sessionStorage;
const validTab = t => Number.isFinite(t.id) && t.root && t.panes && paneIds(t.root).every(id => validKind(t.panes[id])) && t.panes[t.focus];
/** A page opened to show something (`?open=`, `?tab=`, or a `#view` hash): its start flow leaves the view to what it was opened for. */
const initialHashState = !share.token && location.hash && !isPairingHash(location.hash) ? decodeUrlState(location.hash) : null;
const handed = ['open', 'tab'].some(k => new URLSearchParams(location.search).has(k)) || Boolean(initialHashState?.view);
/** Whether the tabs came from a saved layout or the page's address (else the start flow picks the first pane). */
let restoredUI = handed;
/** The left dock's tabs the shell always offers (renderShell): the navigation, Apps and Files. Connections opens in the floating modal. */
const SHELL_LEFT_TABS = ['nav', 'apps', 'files'];
// A first visit: in the desktop app four tabs at the root of the home drive (a pane that names no place is there); a
// browser page or a phone starts on one blank view.
let tabs = tabPlace === 'titlebar' ? [makeTab(1, { kind: 'world', domain: 'all', selected: 'printer-1' }), makeTab(2, { kind: 'files', selected: null }), makeTab(3, { kind: 'devices', domain: 'all' }), makeTab(4, { kind: 'simulator', domain: 'all' })] : [makeTab(1, { kind: 'files', selected: null })], activeId = 1, dock = { tab: 'nav', width: 236, collapsed: false }, right = { width: 288, collapsed: false, tab: panelKey(SHELL, 'details') }, recents = [], events = [], navSelect = null, redrawPlaceRegions = null;
if (!share.token) try {
    // A page opened to show something starts from what it was opened for, never from a saved layout: a browser copies
    // the opener's session into a tab it opens, and that busy layout would send the page's own link to yet another tab.
    const given = tabOfPage(location.search, validTab), layout = handed ? null : JSON.parse(layoutStore().getItem('commandagi-layout') || 'null');
    if (given) {
        tabs = [given];
        activeId = given.id;
    }
    else if (layout && Array.isArray(layout.tabs) && layout.tabs.length && layout.tabs.every(validTab)) {
        tabs = layout.tabs;
        activeId = tabs.some(t => t.id === layout.activeId) ? layout.activeId : tabs[0].id;
        restoredUI = true;
    }
    const saved = JSON.parse(localStorage.getItem('commandagi-ui') || 'null');
    if (typeof saved?.dock?.tab === 'string' && Number.isFinite(saved.dock.width))
        dock = { tab: saved.dock.tab, width: clampDockSize(saved.dock.width, DOCKS.left), collapsed: !!saved.dock.collapsed, folds: navFolds(saved.dock.folds) };
    if (Number.isFinite(saved?.right?.width))
        right = { width: clampDockSize(saved.right.width, DOCKS.right), collapsed: !!saved.right.collapsed, tab: typeof saved.right.tab === 'string' ? saved.right.tab : right.tab };
    recents = Array.isArray(saved?.recents) ? saved.recents.filter(r => typeof r === 'string').slice(0, 8) : [];
    tabId = Math.max(...tabs.map(t => t.id)) + 1;
    paneSeq = Math.max(0, ...tabs.flatMap(t => Object.keys(t.panes).map(k => Number(k.slice(1)) || 0))) + 1;
    for (const t of tabs)
        for (const [id, pane] of Object.entries(t.panes))
            if (pane.run?.of && pane.run.run)
                pickRun(id, pane.run.of, pane.run.run);
}
catch { }
if (share.token) {
    tabs = [makeTab(1, { kind: 'files', selected: null })];
    activeId = 1;
    tabId = 2;
}
const activeTab = () => tabs.find(t => t.id === activeId);
/** The pane being rendered, else the focused pane of the active tab. View code calls this its "tab". */
const current = () => renderingPane ?? activeTab().panes[activeTab().focus];
const onCleanup = fn => cleanups.push(fn);
let urlSync = null, searchSheetQuery = '', editRequestsSheetId = null;
const GRAPH_CONFIG_KEY = 'commandagi-graph-config';
const loadGraphConfig = () => {
    try {
        return normalizeGraphConfig(JSON.parse(localStorage.getItem(GRAPH_CONFIG_KEY) || 'null'));
    }
    catch {
        return normalizeGraphConfig(null);
    }
};
const saveGraphConfig = cfg => {
    try {
        localStorage.setItem(GRAPH_CONFIG_KEY, JSON.stringify(normalizeGraphConfig(cfg)));
    }
    catch { /* storage full or unavailable */ }
};
const persistUI = () => { if (share.token)
    return; layoutStore().setItem('commandagi-layout', JSON.stringify({ tabs, activeId })); localStorage.setItem('commandagi-ui', JSON.stringify({ dock, right, recents })); if (booted)
    urlSync?.sync({ immediate: true }); };
/**
 * Where each pane is (places.js, docs/addresses.md): a drive (`pane.source`, its address) and a folder of it
 * (`pane.cwd`). A pane that names none is at the root of the home drive: this computer's home through the local host;
 * on the hosted site the signed-in account's home, else this browser's own storage. What a pane offers — its worlds,
 * the device definitions its units may name, the dashboard templates — is the files along its search path: its folder
 * and every folder above it, the user level, what ships (cloud://home/user-commandagi/global; places.js hereOf). There is no project.
 */
const ownAccount = () => cloud.signedIn ? cloud.levels.find(l => l.account === cloud.accounts?.at(-1)) ?? null : null;
/** A drive of this computer's host (`local://<host id>/<mount>`), or null without one. */
const hostDrive = (mount = 'home') => hostInfo ? `local://${hostInfo.hostId}/${mount}` : null;
/**
 * An absolute path of this computer inside its home (what an agent CLI's tools name: Claude Code's Read and Write take
 * absolute paths) as its address on the home drive, or null. A thread's step, chip or output card opens it so.
 */
const hostPathAddress = p => {
    const home = hostInfo?.home?.replace(/\/+$/, '');
    return home && typeof p === 'string' && p.startsWith(`${home}/`) ? `${hostDrive()}/${p.slice(home.length + 1)}` : null;
};
/** An absolute path of this computer as an address of the host's drive that holds it (GET /fs/address), or null. */
const hostAddressOf = async p => {
    const r = await fetch(`/fs/address?path=${encodeURIComponent(p)}`, { headers: pageToken ? { 'x-commandagi-window': pageToken } : {} }).catch(() => null);
    return r?.ok ? (await r.json().catch(() => null))?.address ?? null : null;
};
const homeDrive = () => share.token && sources[`share://${share.token}`] ? `share://${share.token}` : hostInfo ? hostDrive() : ownAccount()?.source?.id ?? (sources['browser://'] ? 'browser://' : SHIPPED_DRIVE);
/** The user level's folder: ~/.commandagi here, the account's .commandagi/ signed in on the hosted site, else this browser's. */
const userLevel = () => hostInfo ? `${hostDrive()}/.commandagi` : ownAccount() ? `${ownAccount().source.id}/.commandagi` : sources['browser://'] ? 'browser://.commandagi' : null;
// A page that closes draws nothing more: a timer that fires after it has no document to draw in. A page kept to come back stays.
let pageGone = false;
addEventListener('pagehide', e => { pageGone = !e.persisted; });
addEventListener('pageshow', () => { pageGone = false; });
let renderQueued = false, drewLoading = false, stripLoading = false, drawing = null;
/**
 * Something a pane may wait for was read (a folder's lists, a definition a world names). Draw again — once for a
 * burst, and only when the last draw showed a pane, the explorer or the foot while its place was still loading: what is
 * read for a pane that is not on screen draws nothing.
 */
function scheduleRender() { if (renderQueued || pageGone || !booted || !(drewLoading || stripLoading))
    return; renderQueued = true; const draw = () => { if (pageGone)
    return; if (!drewLoading)
    return void (renderQueued = false, relabelStrip()); if (atTheKeys())
    return void setTimeout(draw, AT_THE_KEYS_MS); renderQueued = false; void render(); }; setTimeout(draw, 50); }
/**
 * A tab in the background is named in the title bar without marking the draw as loading: while its place is read (a world
 * tab reads every world and definition along its search path, seconds of code), what arrives names it again in the
 * title bar (relabelStrip) and does not draw the window again. Drawing the window for it redrew every pane of the tab in
 * front, and a press in a pane then met that draw (docs/regions.md § A focus change draws nothing again).
 */
function stripTitle(tab) {
    if (tab.id === activeId || drewLoading)
        return tabTitle(tab);
    const title = tabTitle(tab);
    if (drewLoading)
        stripLoading = true;
    drewLoading = false;
    return title;
}
const stripTip = (tab, title) => title + (tab.id === activeId ? '' : l10n('workbench.ui.drag-onto-a-pane-edge-to', ' · drag onto a pane edge to merge as a split'));
function relabelStrip() {
    stripLoading = false;
    for (const el of document.querySelectorAll('.tabs > .tab[data-tab]')) {
        const tab = tabs.find(t => String(t.id) === el.dataset.tab);
        if (!tab || tab.id === activeId)
            continue;
        const title = stripTitle(tab), label = el.querySelector('.tab-label');
        if (label && label.textContent !== title)
            label.textContent = title;
        el.title = stripTip(tab, title);
        el.querySelector('.tab-close')?.setAttribute('aria-label', l10n('workbench.ui.close-title', 'Close {title}', { title }));
    }
}
/**
 * A draw takes a pane's editor out of the page and mounts it again. A draw that nobody asked for (what a pane waits for
 * was read) waits while a person works in a field of a pane: drawn under the keys, the field is gone for a moment and
 * what is typed then is lost (found by tests/workbench/browser_storage_sync.mjs).
 */
const AT_THE_KEYS_MS = 800;
let handledAt = 0;
for (const type of ['keydown', 'pointerdown', 'input'])
    addEventListener(type, () => { handledAt = performance.now(); }, true);
function atTheKeys() {
    const el = document.activeElement;
    const field = el instanceof HTMLElement && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'range', 'file', 'color', 'submit', 'reset'].includes(el.type)));
    return field && !!el.closest('.pane-area') && performance.now() - handledAt < AT_THE_KEYS_MS;
}
/** What a pane being drawn offers, noting when it is still loading (scheduleRender draws again once it is read). */
function hereDrawn(pane) { const r = places.hereOf(pane); if (r.loading)
    drewLoading = true; return r; }
// A palette opened before the folder's files are read ranks again when they are: its templates are commands.
/** What an editor named its file as (a run.json: its thread's title), by the file's address: the pane's header says it. */
const fileTitles = new Map();
/**
 * The title an editor gave the file at a path of some drive (a thread's run.json: the thread's name), or null: a row of
 * the navigation names a file as its pane's header does, so a thread is not listed as "run". The title is kept with
 * the file's entry of the recents (recents.js nameRecent), so the row has its name after a reload, before its pane draws.
 */
const titledPath = path => { for (const [key, title] of fileTitles) if (key.endsWith(`/${path}`)) return title; return allRecents().find(e => e.title && (e.path === path || e.path.endsWith(`/${path}`)))?.title ?? null; };
/** Who hears that what a place offers was read (its worlds, after a reload): a run's view names its world by them. */
const placesHeard = new Set();
const places = createPlaces({ sources: () => Object.values(sources).filter(Boolean), peer: drive => peerDrive(drive), home: homeDrive, user: userLevel, changed: () => { scheduleRender(); refreshPalette(); library.refresh(); for (const f of placesHeard)
        queueMicrotask(f); }, forgot: addr => { invalidate(addr); forgetWorldModels(addr); forgetAssets(addr); }, log: m => logEvent(m, true), code: codeDocuments });
/** What a pane (the one being drawn, else the focused one) offers along its search path. */
const here = (pane = current()) => hereDrawn(pane);
/** The worlds a pane's place shows, and the device definitions it knows. */
const worldSet = pane => here(pane).set;
const worldsHere = pane => worldSet(pane).worlds;
const defsHere = pane => here(pane).defs;
/** The drive and folder a pane is in, and the folder's address. */
const placeOf = pane => places.placeOf(pane);
/** The source an address is read through and its path there (null when nothing here reaches it). */
const locate = addr => places.locate(addr);
/**
 * An address read from anywhere this page can reach, a home of another account included: its drive is made when first
 * asked (sharedHome), and the platform answers what this account may read there (its public files at least).
 */
function reach(addr) {
    try {
        const drive = driveOf(addr);
        if (drive.startsWith('cloud://home/') && !locate(addr))
            sharedHome(drive);
    }
    catch {
        return null;
    }
    return locate(addr);
}
/** The library (library.js): its folders are a setting, its files what their drives list; a folder is added in a file dialog. */
const library = createLibrary({
    reach,
    toast: (m, error, topUp) => toast(m, error, topUp),
    // The device definitions along the focused pane's search path: an editor of 3D models places each one's model.
    devices: open => libraryDevices(current(), open),
    // The folders of other homes shared with the person (docs/shares.md § a folder share to an organisation): the
    // library pins the asset folders among them. Signed out, or on a host with no platform door, there are none: the
    // hosted site signed out does not ask (its 401 was an error in every visitor's console).
    sharedFolders: () => site && !account.signedIn ? Promise.resolve([]) : fetch('/platform/v1/drive/shared-folders', { headers: pageToken ? { 'x-commandagi-window': pageToken } : {}, cache: 'no-store' })
        .then(r => (r.ok ? r.json() : { folders: [] })).then(j => (j.folders ?? []).map(f => f.address)),
    async pickFolder() {
        const drives = Object.values(sources).filter(s => s?.id && !/^picked:/.test(s.id)).map(s => ({ id: s.id, name: s.name }));
        const here = placeOf(focusedPane());
        const answer = await fileDialog({ title: l10n('workbench.ui.a-folder-for-the-library', 'A folder for the library'), body: l10n('workbench.ui.choose-a-folder-or-type-its-address', 'Choose a folder, or type its address (cloud://home/<account>/…, local://<host>/<mount>/…)'), drives, start: here.drive ? { drive: here.drive.id, path: here.cwd } : null, list: (d, p) => sources[d].list(p), folder: true, confirmLabel: l10n('workbench.ui.add-this-folder', 'Add this folder') });
        if (!answer)
            return null;
        if (typeof answer !== 'string')
            return address(answer.drive, answer.path);
        if (isAddress(answer))
            return answer;
        toast(l10n('workbench.ui.value-is-not-an-address', '{value} is not an address', { value: answer }), true);
        return null;
    }
});
// Another account's home is read once the page has read its own account at boot: a link that opens a design as the page
// starts (its placed models in the Library's home) read nothing before then, and the 3D editor drew the room empty.
// A design with features runs in the simulation editor as the 3D app compiles it, with the looks its viewport draws, and
// a declared body's grade is read from the materials tables along the design's search path (previews.js simulatedAt,
// materialsAt: the 3D app's own compiler and reader, from its bundle).
// A money account kept on this computer goes to the person's Drive, where the platform reads its bank and writes its
// records (react/apps/money.jsx): the shell's own copy to the Drive, then the file here to its folder's Trash.
configureEditors({ moveToDrive: async addr => { const at = reach(addr); if (!at) throw Error(l10n('workbench.ui.file-not-reached', '{file} is not reached from this page', { file: addr })); await copyToOwnDrive(at.source, at.path); await moveToTrash(at.source, at.path); } });
configureEditors({ library, readAddress: async addr => { if (String(addr).startsWith('cloud://home/')) await cloudReady; const at = reach(addr); return at ? (await at.source.read(at.path)).bytes : null; }, me: () => me(), simulateDesign: addr => simulatedAt(addr), designMaterials: addr => materialsAt(addr) });
// A file's picture (previews.js) is read through the same places, in the shell's theme.
configurePreviews({ locate, reach, threed: () => importPreview('3d'), signedIn: () => cloudReady });
// A picture follows the theme (its cache is per theme): a theme change draws the views that show pictures again. A write
// of the same theme is no change: redrawing on it remounts panes (a settings merge rewrites the theme on every focus move).
let drawnTheme = document.documentElement.dataset.theme;
new MutationObserver(() => {
    const theme = document.documentElement.dataset.theme;
    if (theme === drawnTheme)
        return;
    drawnTheme = theme;
    if (booted)
        void render();
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
/** A source rooted at the folder `addr` (a run root, a settings level, a folder an app works in), or null. Kept per folder. */
const folderSources = new Map();
/** Where each active thread the live view listed lives (run id → { root, account: its cloud home's, null on this host }), for a post into it. */
const liveRoots = new Map();
function folderSource(addr) {
    const loc = addr && locate(addr);
    if (!loc)
        return null;
    const key = `${loc.source.id}|${loc.path}`;
    if (!folderSources.has(key))
        folderSources.set(key, loc.path ? new ScopedSource(loc.source, loc.path) : loc.source);
    return folderSources.get(key);
}
/** A ref read in the folder `folder` (an address), as an address; null when it does not resolve. */
const refIn = (folder, ref) => places.resolve(`${folder}/.here`, ref);
/**
 * What a pane's files are relative to: its drive (paths of the drive). `key` names it for pins and caches. Every
 * editor and app reads paths of the drive; a ref in a file is read against that file's own folder.
 */
function scopeHere(pane = current()) {
    const d = placeOf(pane).drive;
    return { drive: d, root: '', source: d, key: d?.id ?? 'none', name: d?.name ?? '' };
}
/** A path of a pane's scope (scopeHere) as a path of its drive, and back. */
const toDrivePath = (scope, p) => cleanPath(p);
const toScopePath = (scope, p) => p;
/** How a pane opens one of its drive's files: through the drive, by its path there. → { source, path }. */
const fileSourceOf = (pane, drivePath) => ({ source: placeOf(pane).drive, path: drivePath });
/** The request header naming a pane's folder to the local host (its routes that act in a folder: agents, market, device grants). */
const folderHeaderOf = pane => hostInfo ? folderHeader(placeOf(pane).folder) : {};
/** The folder a pane is in as this computer names it (a terminal starts there), or null when it is not one of its folders. */
function folderOnThisComputer(pane) {
    const { drive: d, cwd } = placeOf(pane);
    return hostInfo ? d?.absolute?.(cwd) ?? null : null;
}
/**
 * Where the runs of a file (a world, a 3D document, a study …) are written: beside it when its folder can be written,
 * else in the folder of the pane it is started from (docs/worlds-and-runs.md). → { source (the run root: a folder
 * holding runs/), ofRef (the ref run.json writes for the file) }, or null when neither can be written.
 */
function runSinkOf(file, pane = current()) {
    for (const at of [folderOf(file.address), placeOf(pane).folder]) {
        const src = at && folderSource(at);
        if (src?.write)
            return { source: src, ofRef: refFrom(address(src.id, 'runs/run/run.json'), file.address) };
    }
    return null;
}
/** Where a file's runs are read from: its folder, and the folder of the pane. */
const runRootsOf = (world, pane = current()) => [...new Set([world?.address ? folderOf(world.address) : null, placeOf(pane).folder].filter(Boolean))].map(folderSource).filter(Boolean);
/**
 * The folders whose `.commandagi/settings.json` are settings levels for a pane: its drive's root down to its folder —
 * except a root whose `.commandagi/` is a person's own level (a home here, an account's home), which is the user level.
 */
function settingsFolders(pane) {
    const { drive: d, cwd } = placeOf(pane);
    if (!d)
        return [];
    const segs = cwd.split('/').filter(Boolean), own = [userLevel(), ...cloud.levels.map(l => `${l.source?.id}/.commandagi`)];
    return Array.from({ length: segs.length + 1 }, (_, n) => ({ address: address(d.id, segs.slice(0, n).join('/')), label: [d.name, ...segs.slice(0, n)].join('/') }))
        .filter(f => !own.includes(address(f.address, '.commandagi'))).map(f => ({ ...f, source: folderSource(f.address) })).filter(f => f.source);
}
/**
 * The focused pane's folder follows focus: the `.commandagi/settings.json` of every folder above it joins the settings
 * (prefs.js), its drive's pins the sidebar (nav.js), and the local host is told which folder has focus (POST /fs/focus)
 * — what an agent's call that names no folder is about (local-host/here.mjs). Called after each draw and each move of
 * focus; does nothing when nothing changed.
 */
let focusedFolder, focusedDrive;
/** The focused folder's settings being read: a template asked for before they are read would miss its answers. */
let folderSettingsRead = Promise.resolve();
function syncFocus() {
    if (!booted || sharing())
        return;
    const pane = focusedPane();
    if (!pane)
        return;
    const { drive: d, folder } = placeOf(pane);
    if (folder === focusedFolder)
        return;
    focusedFolder = folder;
    folderSettingsRead = setFolderSettings(settingsFolders(pane)).catch(e => logEvent(e.message, true));
    if (d?.id !== focusedDrive) {
        focusedDrive = d?.id;
        configureNav(scopeHere(pane).key, navServices());
    }
    if (hostInfo && pageToken && folder)
        void fetch('/fs/focus', { method: 'POST', headers: { 'x-commandagi-window': pageToken, 'content-type': 'application/json' }, body: JSON.stringify({ folder }) }).catch(() => { });
}
/**
 * A follow policy's edit (follow-ui.js): written into world.tsx through the file's code session (writeWorldFile), as
 * the smallest change of its text, so the code shows it at once; into the draft while the world has unsaved edits or
 * its file cannot be written here (save keeps a copy, as for any edit).
 */
async function writeFollow(world, change) {
    const read = worldsHere().find(w => w.id === world.id) ?? world;
    if (!read.draft && !read.unsaved && locate(read.address)?.source.write) {
        await writeWorldFile(read.address, change({ worlds: [read] }).worlds.find(w => w.id === read.id), read.version ?? null);
        places.forget(read.address);
    }
    else
        editWorld(read.id, change);
    render();
}
/** A simulated run of `world` is open (the twin of a physical world): the one open, else one started now. */
const openTwin = world => startRun(world, 'simulation', { title: l10n('workbench.ui.name-simulated', '{name} (simulated)', { name: world.name }) });
/** Any world edit is this browser's draft of that world's file (places.js), until it is saved. `fn(set)` → the set with world `id` changed or made. */
function editWorld(id, fn) {
    const next = fn(here().set), world = next.worlds.find(w => w.id === id);
    if (world)
        keepWorldEdit(world);
    render();
}
/**
 * Keep one edited world: a world's edit is this browser's draft until it is saved; a design's (a `.3d.tsx` a pane shows
 * as a world) is written into its code at once, as the smallest change (places.js writeDesign), or refused by name.
 */
function keepWorldEdit(w) {
    if (!isDesign(w))
        return places.setDraft(w);
    places.writeDesign(w.address, w).then(() => render(), e => { toast(l10n('workbench.ui.name-was-not-written-into-file-reason', '{name} was not written into {file}: {reason}', { name: w.name, file: w.address.split('/').pop(), reason: e.message }), true); render(); });
}
/** The account's own level when signed in (cloud/<account>), else null. */
const accountLevel = () => cloud.accounts ? `cloud/${cloud.account}` : null;
/** The account's own folder for what it keeps (`cloud://home/<account>/.commandagi`), when it can be written; else null. */
const accountFolder = () => { const own = ownAccount(); return own?.source?.write ? `${own.source.id}/.commandagi` : null; };
/** A writable folder to keep a copy in: the pane's folder, else the user level; null when neither can be written. */
function keepFolder(pane = current()) {
    for (const f of [placeOf(pane).folder, userLevel()])
        if (f && folderSource(f)?.write)
            return f;
    return null;
}
const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'world';
/** A world address in `folder` (worlds/<name>/world.tsx) that no world here or draft uses. */
function freeWorldAddress(folder, name) {
    const taken = new Set(worldsHere(focusedPane()).map(w => w.id));
    let n = 1, at;
    do
        at = address(folder, `worlds/${slug(name)}${n++ > 1 ? `-${n - 1}` : ''}/world.tsx`);
    while (taken.has(at));
    return at;
}
/** A world as its file at `to` holds it: every ref it has read again from its new place. */
function worldAt(world, to) {
    const from = world.address, rebase = ref => refFrom(to, resolveRef(from, ref));
    return { ...world, id: to, address: to, ...(world.from ? { from: rebase(world.from) } : {}), ...(world.model ? { model: rebase(world.model) } : {}), units: world.units.map(u => ({ ...u, device: refFrom(to, u.deviceAddress ?? resolveRef(from, u.device)) })) };
}
/**
 * Write a world's file at `addr`, naming the version it replaces (null: none) → the new version. A world is code
 * (`world.tsx`): the edit is written back into its code through the shared layer's session loop (`places.writeCode`),
 * as the smallest change of the text it was read from (a new file: the whole file; docs/formats.md § the ontology's
 * files), or refused with the reason, word for word, where the code computes what changed.
 */
async function writeWorldFile(addr, world, expect) {
    const loc = locate(addr);
    if (!loc?.source.write)
        throw Error(l10n('workbench.ui.addr-cannot-be-written-here', '{addr} cannot be written here', { addr }));
    return places.writeCode(addr, JSON.parse(exportWorld(world)), expect).catch(e => {
        throw e.refusal ? Object.assign(Error(l10n('workbench.ui.name-was-not-written-into-file-reason', '{name} was not written into {file}: {reason}', { name: world.name, file: addr.split('/').slice(-3).join('/'), reason: e.message })), { human: true }) : e;
    });
}
/**
 * A guided calibration of unit `uid` of world `worldId` (calibrate-modal.js; docs/devices.md § calibration), or null when
 * there is none to make here: a unit of a physical world whose servo bus this page holds (over Web Serial, or through
 * the host on a named port). Save writes the unit's calibration file through the code write-back (`<uid>.calibration.tsx`
 * beside the world, named in the world's code when the unit names none), then the bus takes it at once.
 */
/**
 * Disable joint `joint` of unit `d` in the calibration it names (pinned at `at`, a raw reading) or enable it again
 * (docs/devices.md § a disabled joint), through the code write-back. The caller records it with the person's name first.
 */
async function writeJointDisabled(pane, d, joint, { disabled = true, at = null } = {}) {
    const address = d.calibrationAddress, known = address ? here(pane).calibrations?.[address] : null;
    if (!known?.doc)
        throw Error(l10n('workbench.ui.calibrate-file-not-read', '{file} does not read ({why}): fix it, then save again', { file: d.calibration ?? d.uid, why: known?.error ?? l10n('workbench.ui.calibration-not-read-yet', 'It is not read yet') }));
    await places.writeCode(address, withJointDisabled(known.doc, joint, { disabled, at }));
    render();
}
function calibrationOf(pane, worldId, uid) {
    // A servo bus measures its joints; a G-code line its axes, steps per mm and work zero (one modal, by channel format).
    const set = worldSet(pane), world = set.worlds.find(w => w.id === worldId), bus = realWorld(world) ? calibrationBus(worldId, uid) ?? gcodeCalibrationBus(worldId, uid, world) : null;
    if (!bus)
        return null;
    return () => {
        const defs = defsHere(pane), d = deviceUnits(set, defs).find(x => x.world === worldId && x.uid === uid), def = d && defs[d.deviceAddress];
        if (!d || !def)
            return toast(l10n('workbench.ui.calibrate-no-definition', '{uid}: its definition is not read here yet', { uid }), true);
        const save = async (measured, toggled = null) => {
            const ref = d.calibration ?? `${uid}.calibration.tsx`, at = d.calibrationAddress ?? resolveRef(world.address, ref);
            const known = here(pane).calibrations?.[at];
            if (d.calibration && !known?.doc)
                throw Error(l10n('workbench.ui.calibrate-file-not-read', '{file} does not read ({why}): fix it, then save again', { file: ref, why: known?.error ?? l10n('workbench.ui.calibration-not-read-yet', 'It is not read yet') }));
            if (!d.calibration && (world.draft || world.unsaved || !locate(world.address)?.source.write))
                throw Error(l10n('workbench.ui.calibrate-world-not-writable', '{world} cannot name the calibration now: save the world, or open it where it can be written', { world: world.name }));
            const made = { device: refFrom(at, def.address), by: me(), at: Date.now() };
            let next = bus.format === 'gcode-chat' ? gcodeCalibration(known?.doc ?? null, measured, made) : guidedCalibration(known?.doc ?? null, measured, made);
            // The summary's per-joint toggles (docs/devices.md § a disabled joint): each joint the person disabled or enabled.
            for (const [name, x] of Object.entries(toggled ?? {}))
                next = withJointDisabled(next, name, x);
            await places.writeCode(at, next);
            // A unit that names no calibration names the new file, in the world's own code.
            if (!d.calibration)
                await writeWorldFile(world.address, patchUnit(set, world.id, uid, { calibration: ref }).worlds.find(w => w.id === world.id), world.version ?? null);
            places.forget(world.address);
            await bus.adopt?.({ ...d, calibration: ref, calibrationAddress: at }, appliedCalibration(next, ref));
            render();
            return { file: ref, address: at };
        };
        void openCalibration({ unit: d, def, bus, save, disabled: disabledJoints(d), meshes: () => assets.get(assetKey(def)) ?? null });
    };
}
/** Copy a device definition (its definition.tsx and its model) into `folder`'s devices/ (an explicit act) → the new address. */
async function copyDeviceTo(def, folder) {
    const to = folderSource(folder);
    if (!to?.write)
        throw Error(l10n('workbench.ui.addr-cannot-be-written-here', '{addr} cannot be written here', { addr: folder }));
    const name = nameOf(folderOf(def.address)), dir = `devices/${name}`, from = locate(def.address);
    const file = d => d.split('/').pop();
    if (def.model?.file && /^[^/\\]+$/.test(def.model.file) && !def.model.file.startsWith('.')) {
        const m = locate(modelAddress(def)), bytes = m ? await m.source.read(m.path).catch(() => null) : null;
        // A model that is not here (a local-only one) stays behind, and the definition says which file it names.
        if (bytes)
            await to.write(`${dir}/assets/${file(def.model.file)}`, bytes.bytes, { expect: null });
    }
    // The definition's code, as it is (definition.tsx or definition.jsx).
    await to.write(`${dir}/${file(from.path)}`, (await from.source.read(from.path)).bytes, { expect: null });
    places.forget(folder);
    return address(folder, `${dir}/${file(from.path)}`);
}
/** Keep a copy of a device definition in your account's home (an explicit act). */
async function saveDeviceToAccountNow(def) {
    const folder = accountFolder();
    if (!folder)
        throw Error(l10n('workbench.ui.sign-in-to-your-commandagi-account-2', 'Sign in to your CommandAGI account to keep device definitions in it'));
    const at = await copyDeviceTo(def, folder);
    toast(l10n('workbench.ui.copied-name-to-addr', 'Copied {name} to {addr}', { name: def.name ?? nameOf(def.address), addr: at }));
    render();
}
/**
 * Save a world: its own file, naming the version this page read there. When it changed elsewhere (an agent's
 * save_world, another window) the person's world, the one they are looking at, is the file, and the other version is
 * kept in the drive's Trash first (docs/sync.md § sync is invisible): nobody is asked. A world whose file cannot be written here (what ships, an
 * example, a share link, a paired host's) is kept as a copy in the pane's folder, else the user level.
 */
async function saveWorld(world) {
    const loc = locate(world.address);
    if (!loc?.source.write)
        return copyWorldTo(world, keepFolder());
    let expect = world.unsaved ? null : world.version ?? null;
    for (let tries = 0;; tries++) {
        try {
            await writeWorldFile(world.address, world, expect);
            break;
        }
        catch (e) {
            const c = changedElsewhere(e);
            if (!c || tries >= 8)
                throw e;
            const now = c.current ? await loc.source.read(loc.path).catch(() => null) : null;
            if (now?.bytes)
                await keepIn(loc.source, loc.path, new Uint8Array(now.bytes), { id: now.version ?? c.current, now: Date.now() });
            expect = now?.version ?? c.current ?? null;
        }
    }
    places.dropDraft(world.address);
    places.forget(world.address);
    toast(l10n('workbench.ui.saved-name-to-addr', 'Saved {name} to {addr}', { name: world.name, addr: world.address }));
    render();
}
/** "export world": this world as a standalone world.tsx, its refs absolute (the whole file its first edit writes). */
async function exportWorldCode(world) {
    const doc = JSON.parse(exportWorld({ ...world, ...(world.fromAddress ? { from: world.fromAddress } : {}), ...(world.model ? { model: resolveRef(world.address, world.model) } : {}), units: world.units.map(u => ({ ...u, device: u.deviceAddress })) }));
    const w = (await codeDocuments()).writeBackDocument('world', '', null, doc, slug(world.name));
    if (w.kind !== 'ok')
        throw Object.assign(Error(l10n('workbench.ui.name-was-not-written-into-file-reason', '{name} was not written into {file}: {reason}', { name: world.name, file: 'world.tsx', reason: w.reason })), { human: true });
    download('world.tsx', w.text, 'text/plain');
}
/** Keep a copy of a world in `folder` (worlds/<name>/world.tsx; its refs read again from there); the panes showing it show the copy. */
async function copyWorldTo(world, folder) {
    if (!folder)
        throw Error(l10n('workbench.ui.nowhere-here-can-keep-a-copy', 'Nowhere here can keep a copy of {name}: open a folder you can write, or sign in', { name: world.name }));
    const to = freeWorldAddress(folder, world.name);
    await writeWorldFile(to, worldAt(world, to), null);
    places.dropDraft(world.address);
    places.forget(to);
    for (const t of tabs)
        for (const p of Object.values(t.panes))
            if (p.world === world.address)
                Object.assign(p, { world: to }, p.kind === 'world' || p.kind === 'simulator' ? { source: driveOf(to), cwd: addressPath(folderOf(to)) } : {});
    toast(l10n('workbench.ui.saved-a-copy-of-name-at-addr', 'Saved a copy of {name} at {addr}', { name: world.name, addr: to }));
    render();
}
/** Save a world to your account's home on the platform (any device signed in to it sees it). */
async function saveWorldToAccount(world) {
    const folder = accountFolder();
    if (!folder)
        throw Error(l10n('workbench.ui.sign-in-to-your-commandagi-account-3', 'Sign in to your CommandAGI account to keep worlds in it'));
    return copyWorldTo(world, folder);
}
/** The paired host's drive an address names (`local://<host>/<mount>`), made when first asked; else undefined. */
function peerDrive(drive) {
    const m = /^local:\/\/([^/]+)\/([^/]+)$/.exec(drive ?? '');
    if (!m || m[1] === hostInfo?.hostId || !pageToken)
        return undefined;
    return sources[drive] ??= peerSource(m[1], m[2]);
}
/**
 * The account this page acts as (docs/addresses.md § settings, § the cloud): the platform door (/platform.json — the
 * local host's key in host.json, or the hosted site's session), the account's chain (cloud-levels.js, the
 * organisation's when the person works in one) and its home as a drive, every settings level's settings.json
 * (prefs.js) and the recent files. At boot, and again on an account change — signing in or out, or working in another
 * account — so the page follows the account without a reload.
 */
/**
 * Requests the boot starts before it needs their answers, because none of them waits on another: the first call that
 * needs one takes it (a later realization — signing in, working in another account — asks again, fresh).
 */
const started = new Map();
const startEarly = (key, fn) => { const p = fn(); p.catch(() => { }); started.set(key, p); return p; };
const takeEarly = (key, fn) => { const p = started.get(key); started.delete(key); return p ?? fn(); };
const readJson = async url => { const r = await bootFetch(url); if (!r.ok)
    throw Error(l10n('workbench.ui.url-http-status', '{url}: HTTP {status}', { url, status: r.status })); return r.json(); };
/** The platform door (/platform.json), or null where none answers. Never cached (the hosts answer no-store), and a plain fetch:
 *  the hosted page's head has asked for it already (scripts/workbench/bundle-shell.mjs EARLY_FETCH). */
const readDoor = () => fetchWithin('/platform.json').then(r => r.ok || r.status === 503 ? r.json() : null, () => null);
/** What ships (global/ of cloud://home/user-commandagi): the host's own copy when working locally, else the site's. */
const readGlobalList = () => readJson('/fs/list/global.json');
/** The signed-in person (or none) to the hosted page's analytics script, which keeps a pseudonym of the id
 *  (docs/site-analytics.md § visitors). The edge worker adds the script; the local host serves none. */
function identifyVisitor(id) {
    if (globalThis.cagi)
        return globalThis.cagi.identify(id);
    document.querySelector('script[src$="/.well-known/commandagi/a.js"]')?.addEventListener('load', () => globalThis.cagi?.identify(id), { once: true });
}
async function realizeAccount() {
    const door = await (hostInfo || site ? takeEarly('door', readDoor) : Promise.resolve(null));
    // The bundled apps read the door too (react/platform.js); the first of them, within seconds, takes this answer instead of asking again.
    if (door)
        globalThis.__COMMANDAGI_DOOR = { door, at: Date.now() };
    account = door ? { ...door, signedIn: door.state === 'linked', me: door.account ?? null } : { signedIn: false };
    // The signed-in account's chain — cloud/<owners, root first> → cloud/<account> (cloud-levels.js) — through the same
    // door. Signed out, there is none: the user level is this computer's ~/.commandagi, or this browser's own.
    const cloudP = loadCloudLevels({ token: pageToken ?? '', platform: door, account: workingAccount() }).catch(e => ({ signedIn: false, accounts: null, names: {}, levels: [], reason: e.message }));
    // Settings from every level's settings.json (client/prefs.js), before the first paint of any view; the folder
    // levels join as a pane gets focus (syncFocus: prefs.js setFolderSettings).
    const settingsP = loadSettings({ global: sources[SHIPPED_DRIVE] ? new ScopedSource(sources[SHIPPED_DRIVE], 'global') : null, user: userSource, userWhere: hostInfo ? `${hostInfo.dirs?.user ?? '~/.commandagi'}/settings.json` : l10n('workbench.ui.this-browser-sign-in-to-keep', 'This browser (sign in to keep settings in your account)'), cloud: cloudP, hosted: !hostInfo, token: pageToken ?? '' }).catch(e => console.warn('settings', e));
    cloud = await cloudP;
    cloudRead();
    if (cloud.late)
        accountLate(cloud.reason);
    else
        document.querySelectorAll('.toast[data-late]').forEach(n => n.remove());
    if (cloud.fellBack) {
        setWorkingAccount(null);
        logEvent(cloud.fellBack, true);
    }
    if (accountSignedIn && !account.signedIn)
        void clearNumberTraces();
    accountSignedIn = !!account.signedIn;
    // Requests for edit: this page's own, and those to this person (docs/shares.md § asking for edit).
    if (accountSignedIn)
        editAsks.start();
    else
        editAsks.dispose();
    const prevAccountId = globalThis.__COMMANDAGI_ACCOUNT_ID ?? null;
    globalThis.__COMMANDAGI_ACCOUNT_ID = account.signedIn ? account.me?.id ?? null : null;
    if (prevAccountId !== globalThis.__COMMANDAGI_ACCOUNT_ID)
        getSharedSwrCache().invalidateAccount(prevAccountId ?? 'guest');
    identifyVisitor(globalThis.__COMMANDAGI_ACCOUNT_ID);
    accountIsAdmin = accountSignedIn && !!account.me?.isAdmin;
    // The account's feature flags, else this host's (no account), else the shipped states (docs/feature-flags.md).
    accountFlags = (accountSignedIn && account.me?.flags) || door?.flags || evaluateFlags();
    if (cloud.problems?.length)
        for (const p of cloud.problems)
            logEvent(l10n('workbench.ui.account-level-path-message', 'Account level {path}: {message}', { path: p.path ?? p.realization ?? p.key ?? '', message: p.message }), true);
    // Each account's home is a drive (cloud://home/<account>); a previous account's are gone.
    // The platform account's drive stays: it is what ships, whoever is signed in. Reset its cached AccountSource so
    // signing in upgrades it from public-only reads to the authenticated door (and signing out downgrades it cleanly).
    sources[SHIPPED_DRIVE]?.resetAccount?.();
    for (const id of Object.keys(sources))
        if (id.startsWith('cloud://home/') && id !== SHIPPED_DRIVE)
            delete sources[id];
    for (const l of cloud.levels)
        if (l.source && l.source.id !== SHIPPED_DRIVE)
            sources[l.source.id] = l.source;
    // A pane kept in another account's home (a saved layout, a tab opened in it) has its drive again, or it would
    // list this computer's home drive at the same path.
    for (const p of tabs.flatMap(t => Object.values(t.panes)))
        if (typeof p.source === 'string' && p.source.startsWith('cloud://home/') && !sources[p.source])
            sharedHome(p.source);
    folderSources.clear();
    // The recent files are not part of the first paint: a level that answers late (a slow platform) fills the new tab's
    // list when it comes (onRecents); the page never waits for it.
    void configureRecents(recentLevelDefs()).catch(e => console.warn('recents', e));
    await settingsP;
    if (!cloud.late)
        accountSettingsAnswered();
    places.reset();
    focusedFolder = undefined;
}
/**
 * Whether the page was opened on a link (`?open=`) that it has not opened yet. Until it has, the home its first draw
 * shows does not ask for every template: the link's file is read first (2026-11-24: a cold link to a dashboard read
 * the 79 shipped templates beside it, for a home nobody saw).
 */
let linkFirst = new URLSearchParams(location.search).has('open');
/** The dashboard templates along a pane's search path, by address (nearest first): asked for, they are all read (places.want). */
const dashboardsHere = (pane = current()) => (linkFirst || places.want(pane, 'dashboards'), here(pane).dashboards);
/** A template named by `ref` that is read already: its address, else the nearest whose file name (`<name>.dashboard.tsx`) is `ref`. */
const templateNamed = (ref, pane = current()) => { const all = here(pane).dashboards; return all[ref] ?? Object.values(all).find(t => t.id === ref) ?? null; };
/** The template named by `ref`, read now if it is not yet: only that file is read (places.dashboardNamed). */
const templateAt = async (ref, pane = current()) => templateNamed(ref, pane) ?? await places.dashboardNamed(pane, ref);
/** The picker's order: lower `rank` first (the owner's named examples), then by group, then by name. */
const orderedTemplates = () => Object.values(dashboardsHere()).sort((a, b) => (a.dashboard.rank ?? 10000) - (b.dashboard.rank ?? 10000) || (a.dashboard.group ?? '').localeCompare(b.dashboard.group ?? '') || a.name.localeCompare(b.name));
/**
 * The account changed (signed in or out here, or working in another account): read its levels again. Every pane
 * keeps its place, and what it offers is read again (a world only the old account's home held leaves the views; a
 * draft being edited stays). Open apps keep what they show.
 */
async function reloadAccount() {
    await realizeAccount();
    syncFocus();
    render();
    syncWaitlistGate();
    if (!isWaitlisted()) {
        void act(keepGuestDrive)();
        startKeptWords();
    }
    toast(account.signedIn ? l10n('workbench.ui.signed-in-as-value-value2-its-files', 'Signed in as {value}{value2}: its settings and its files are here', { value: account.me?.handle ?? account.me?.name ?? account.me?.id ?? 'your account', value2: cloud.organisation ? l10n('workbench.ui.working-in-value', ', working in {value}', { value: cloud.names[cloud.account] ?? cloud.account }) : '' }) : l10n('workbench.ui.signed-out-the-account-s-files', 'Signed out: the account\'s settings and files are gone from this page'));
}
/**
 * The account's chain did not answer in time (cloud-levels.js CHAIN_MS) and the page went on without its levels. A
 * notice says so and stays (another toast does not replace it), with a retry that realizes the account again.
 */
function accountLate(reason) {
    logEvent(reason, true);
    document.querySelectorAll('.toast').forEach(n => n.remove());
    const n = h('div', { class: 'toast error', role: 'alert', 'data-late': 'account' }, l10n('workbench.ui.your-account-did-not-answer-in-time', 'Your account did not answer in time: its files and settings are not here yet'), ' ', button(l10n('workbench.ui.retry', 'Retry'), () => { n.remove(); void reloadAccount().catch(e => toast(e, true)); }, { class: 'toast-action' }));
    document.body.append(n);
}
/** A string is shown as it is; an error is spoken as one sentence (core/errors.js; safety messages verbatim) and its raw message and stack go to the events pane. */
function toast(message, error = false, topUp = null) { let detail = null; if (typeof message !== 'string') {
    topUp = topUpOf(message);
    const d = describeError(message, l10n);
    message = d.sentence;
    detail = d.detail && d.detail !== d.sentence ? d.detail : null;
    error = true;
} logEvent(message, error, detail); document.querySelectorAll('.toast:not([data-late])').forEach(n => n.remove()); const n = h('div', { class: 'toast' + (error ? ' error' : ''), role: 'status' }, message, ...(topUp ? [' ', purseWords(topUp), ' ', topUpButton(topUp, { className: 'toast-action' })] : [])); document.body.append(n); setTimeout(() => n.remove(), topUp ? 20000 : 6500); }
const act = fn => async () => { try {
    await fn();
}
catch (e) {
    toast(e, true);
} };
function save() { persistUI(); }
/** A pane's place (its drive and folder) to start another pane at; none: the root of the home drive. */
const placeFrom = pane => pane?.source || pane?.cwd ? { ...(pane.source ? { source: pane.source } : {}), cwd: pane.cwd ?? '' } : {};
/** A new pane of `kind`, at `at` (placeFrom), else at the root of the home drive. */
const freshPane = (kind, at = {}) => ({ kind, ...at, domain: 'all' });
/**
 * The pane a `workbench.newTab` value (or a palette pick) asks for: an app, or a new document in an editor
 * ("editor:<id>"), at `at` (a place: placeFrom). Something this workbench does not have falls back to the empty pane,
 * and says so.
 */
function paneFor(value, at = {}) {
    const t = newTabTarget(value, { apps: appRegistry, editors: editorRegistry });
    if (t?.kind === 'untitled')
        return { kind: 'untitled', ...at, untitled: { editor: t.editor, name: `untitled-${untitledSeq++}${t.ext}` } };
    // An editor's Home is the file viewer with no file, filtered to the app (docs/home.md).
    if (t?.kind === 'home')
        return { ...freshPane('files', at), home: t.id };
    if (t)
        return freshPane(t.id, at);
    if (value !== 'files')
        toast(l10n('workbench.ui.nothing-called-value-here-a-bundled', 'Nothing called {value} here (a bundled app needs pnpm workbench:bundle); showing a new tab', { value }), true);
    return freshPane('files', at);
}
/**
 * The shell owns which regions are open (docs/regions.md). Code asks: `reveal('right')`, `reveal('right', key)`,
 * `reveal('left', 'nav')`; core/regions.js says what the request changes (never leaving cinema or un-maximizing).
 * `revealState` only records it (for callers that render anyway); `reveal` also renders.
 */
function revealState(region, tab = null) {
    const key = region === 'right' && tab && !tab.includes('#') ? panelKey(SHELL, tab) : tab;
    ({ left: dock, right, drawer } = revealRegions({ left: dock, right, drawer }, region, { tab: key, phone: isPhone(), cinema: cinema.on }));
    persistUI();
}
function reveal(region, tab = null) { revealState(region, tab); render(); }
/** Waiting for a file: point the left dock at its Files tab (on a phone, open it as a drawer). */
function showFiles() { revealState('left', 'files'); }
/**
 * "+" and Mod+T: a new tab holding one pane that shows `workbench.newTab` (settings; the file viewer with no file
 * chosen unless a level says another app) unless the caller names a view; with no view named, `dashboards.default` (a
 * dashboard id) opens that dashboard instead. A new tab starts at the root of the home drive (~ on this computer);
 * a view opened from a pane (`at`: placeFrom) starts where that pane is.
 */
function newTab(kind, { at = {}, state = {} } = {}) { if (sharing())
    return; if (typeof kind === 'string' && !appOn(kind))
    return void toast(l10n('workbench.ui.feature-off-for-account', '{app} is not available to this account', { app: kind.replace(/^editor:/, '') }), true); if (dialogStart(kind))
    return void act(() => startInDialog(dialogStart(kind), at))(); const named = kind === undefined ? setting('dashboards.default') : null, dashboard = named ? templateNamed(named, at) : null; kind ??= setting('workbench.newTab'); const tab = placeTab(makeTab(tabId++, { ...paneFor(dashboard ? 'files' : kind, at), ...state })); render(); if (!tab)
    return; if (dashboard)
    void act(() => startDashboard(dashboard, { ask: false }))();
else if (named)
    // The templates are code: until the one named has run, it is not known yet. Open it once it has, if this tab is still the one in front.
    void templateAt(named, tab.panes[tab.focus]).then(later => { if (later && activeId === tab.id)
        void act(() => startDashboard(later, { ask: false }))(); }); }
/**
 * Settings and Connections open in one ComputaCo-style floating modal (settings-modal.js) over the current workspace —
 * never replacing the main pane or hijacking the left dock sidebar.
 */
function openSettingsPage(section = 'appearance', options = {}) {
    openSheetNow()?.close({ force: true });
    showSettingsModal(section, options);
}
/**
 * Saved-layout fallback if a restored tab holds a `settings` pane: never hijacks the left dock sidebar, and offers a
 * direct trigger into the floating Settings modal.
 */
function renderSettingsPage({ detail }) {
    const pane = current();
    detail.append(header(l10n('workbench.ui.settings', 'Settings')));
    const body = h('div', { class: 'detail-body' });
    body.append(h('div', { class: 'empty' }, button(l10n('workbench.ui.settings-2', 'Settings…'), () => openSettingsPage(pane.section ?? 'appearance'), { class: 'primary' })));
    detail.append(body);
    dropEarly(detail);
}
/** Show a view in the focused pane when that pane is still empty, else in a new tab. */
/** The apps that show pages, for page links (page-links.js). */
const pageApps = () => appRegistry.list().filter(a => a.pages?.length);
/**
 * The shell's own action for opening a page (`/app/projects/tasks/<id>`, `/run/<id>`): the bundled app that shows it
 * (page-links.js) opens — a pane already showing that app in this tab goes there; otherwise the app opens (in the
 * focused pane when it is empty, else in a new tab) at that page. Deep links come here (connectDeepLinks); the
 * address never changes. A page nothing shows is said, not dropped.
 */
/**
 * Pages the shell shows itself rather than an app (docs/wave-j.md §13, §15): a `/app/settings…` link shows the
 * settings account section, `/welcome` the welcome modal. → whether `href` was one of them (and is now shown).
 */
/** Settles once the bundled editors and apps have joined the registries (or none could): a link that names one waits for it. */
let bundledRegisteredNow;
const bundledRegistered = new Promise(r => { bundledRegisteredNow = r; });
const pathOf = href => String(href ?? '').split(/[?#]/)[0];
const isShellPage = href => ['/app/settings', '/welcome', '/file'].includes(pathOf(openTarget(href) ?? href));
/**
 * A link to a file (`/file?path=…`) opens in a pane that says so at once, "Opening <name>…", in the tab the link
 * landed in: the file's own pane takes its place once the file, and what it imports, has arrived. A link whose file
 * cannot be opened says why there, with Retry; a link still reading after 30 s says that the line is slow, with Retry.
 * The page never shows its home instead. Reason: on 2026-11-24 the site's try links to shipped designs showed the home
 * screen for 95 to 230 s, then nothing, while the page read its whole catalog of definitions first.
 * The pane is a blank file pane (panes.js isBlank) with `opening` = { id, link, name, error?, slow? }, so whatever the
 * link opens (a tab, a world, a dashboard) takes its place as it takes a new tab's.
 */
const openingNow = new Map(); // opening id → the link's open in flight
function openingPane(link, path) {
    // A browser page that opens what is asked for in a browser tab of its own (placeTab, `files.openInNewTab`): there the
    // link opens as before, its failure a toast.
    if (opensElsewhere())
        return null;
    const name = shownName(String(path).replace(/\/+$/, '').split('/').pop() || String(path));
    const pane = { ...freshPane('files', placeFrom(focusedPane())), opening: { id: `o${Date.now().toString(36)}${paneSeq++}`, link, name } };
    placeTab(makeTab(tabId++, pane));
    render();
    return pane;
}
/** Where the opening pane `id` is now: its tab and pane id, or null once something took its place. */
function openingAt(id) {
    for (const t of tabs)
        for (const [pid, p] of Object.entries(t.panes))
            if (p?.opening?.id === id)
                return { tab: t, paneId: pid, pane: p };
    return null;
}
function runOpening(pane) {
    const o = pane.opening;
    if (openingNow.has(o.id))
        return openingNow.get(o.id);
    delete o.error;
    delete o.slow;
    delete o.asking;
    const slow = setTimeout(() => { const at = openingAt(o.id); if (at && !at.pane.opening.error) {
        at.pane.opening.slow = true;
        render();
    } }, 30000);
    const run = openFileLink(o.link).then(opened => {
        // What the link opened is in front: a tab of its own, or one that showed it already. The waiting pane goes.
        const at = openingAt(o.id);
        if (!at)
            return;
        // A dashboard with questions asks them in its panel first: the pane says so until they are answered.
        if (opened === 'dashboard' && activeId === at.tab.id) {
            at.pane.opening.asking = true;
            return void render();
        }
        if (activeId !== at.tab.id && paneIds(at.tab.root).length === 1)
            return void closeTab(at.tab.id);
        throw Error(l10n('workbench.ui.nothing-here-opens-it', 'Nothing in this workbench opens it'));
    }).catch(e => {
        const at = openingAt(o.id);
        if (!at)
            return void toast(e, true);
        at.pane.opening.error = e?.message ?? String(e);
        console.warn(`[open] ${o.link}: ${at.pane.opening.error}`);
        render();
    }).finally(() => { clearTimeout(slow); openingNow.delete(o.id); });
    openingNow.set(o.id, run);
    return run;
}
/** The waiting pane of a link (openingPane): its name, and what is happening, or why it did not open with Retry. */
function renderOpening(context, pane) {
    const o = pane.opening;
    // A layout saved while a link was opening (a reload): the link is opened again.
    if (!o.error && !o.asking && !openingNow.has(o.id))
        queueMicrotask(() => void runOpening(pane));
    const retry = () => button(l10n('workbench.ui.retry', 'Retry'), () => { void runOpening(pane); render(); }, { 'data-opening-retry': '' });
    const body = o.asking
        ? [h('p', { class: 'muted', role: 'status' }, l10n('workbench.ui.name-asks-for-its-settings-first', '{name} asks for its settings first: answer them in its panel.', { name: o.name })), h('div', { class: 'toolbar' }, button(l10n('workbench.ui.ask-again', 'Ask again'), () => { void runOpening(pane); render(); }, { 'data-opening-retry': '' }))]
        : o.error
        ? [notice(l10n('workbench.ui.name-could-not-be-opened-why', '{name} could not be opened: {why}', { name: o.name, why: o.error }), 'error'), h('div', { class: 'toolbar' }, retry())]
        : o.slow
        ? [markLoading(l10n('workbench.ui.name-is-still-being-read-the-line-is-slow', '{name} is still being read: the connection is slow.', { name: o.name })), h('div', { class: 'toolbar cagi-loading-actions' }, retry())]
        : [markLoading(null, { ariaLabel: l10n('workbench.ui.opening-name', 'Opening {name}…', { name: o.name }) })];
    context.detail.append(header(o.name, o.error ? l10n('workbench.ui.not-opened', 'Not opened') : o.asking ? l10n('workbench.ui.settings', 'Settings') : l10n('workbench.ui.opening', 'Opening')), h('div', { class: 'detail-body', 'data-opening': o.error ? 'failed' : o.asking ? 'asking' : 'opening' }, ...body.filter(Boolean)));
}
/**
 * `/file?path=<path in the home drive>`: a file named from outside the shell (make testing-review opens a batch's runs/).
 * `&drive=<address>` names another drive (a home another account shares). A path that ends in "/" is a folder.
 * `&editor=<id>` opens it in that editor of the ones that open it (a design in the simulation editor: `editor=sim`).
 * It gets a tab of its own: a link is not a reason to split whatever the last visit left open. → once its pane is
 * placed; it throws why when it cannot be opened.
 */
async function openFileLink(href) {
    const q = new URLSearchParams(href.split('?')[1] ?? ''), path = q.get('path');
    // A document in code runs in the code sandbox: its module, QuickJS and the worker are fetched now, beside the file.
    if (path && CODE_EXTENSIONS.includes(path.split('.').pop()))
        void codeDocuments().then(m => m.prepareSandbox?.()).catch(() => { });
    // A shipped file's link before the page has its shipped drive: opened once it has it, never read elsewhere.
    if (path && isAddress(path) && isShipped(path) && !(sources[SHIPPED_DRIVE] instanceof GlobalDrive))
        await shippedReady;
    // A path that is an address names its own drive: read as a home path, "cloud://home/user-commandagi/global/…" loses a slash.
    const place = path && isAddress(path) ? (reach(path), locate(path)) : null;
    const drive = place ? place.source : q.get('drive') ? sourceFor(q.get('drive')) : sources[homeDrive()];
    if (!path || !drive)
        throw Error(l10n('workbench.ui.no-drive-here-reaches-path', 'No drive here reaches {path}', { path: path ?? '' }));
    const at = place ? place.path : cleanPath(path);
    let folder = path.endsWith('/');
    // A bare folder path (omitting the trailing "/") still opens as a folder when it is not a file and resolves to a
    // directory on its drive (either non-empty or listed as a directory in its parent).
    if (!folder && at && !at.split('/').pop().includes('.')) {
        const isFile = await drive.exists?.(at).catch(() => false);
        if (!isFile) {
            const base = at.split('/').pop(), parent = parentOf(at);
            const entries = await drive.list?.(parent).catch(() => null);
            if (Array.isArray(entries) && entries.some(e => e.name === base && e.kind === 'directory'))
                folder = true;
            else {
                const inside = await drive.list?.(at).catch(() => null);
                if (Array.isArray(inside) && inside.length > 0)
                    folder = true;
            }
        }
    }
    // `&question=<id>`: a run opens on that question (docs/questions.md: the dashboard's link to its moment).
    if (q.get('question'))
        focusQuestion(at, q.get('question'));
    // A dashboard opens as its tab, as it does from the explorer or quick open; its code is one click away.
    if (!folder && isDashboardPath(at)) {
        await openDashboardFile(at, drive);
        return 'dashboard';
    }
    // A world opens in the world view, as it does from the explorer (openFileAt).
    if (!folder && opensAsWorld(at))
        return openWorldFile(at, () => { }, { source: drive });
    const tabOn = pane => {
        // A file a tab shows already: that tab comes to the front instead of a second one.
        const open = pane.selected ? tabShowing(p => p.kind === 'files' && p.selected === pane.selected && (p.source ?? homeDrive()) === pane.source) : null;
        if (open) {
            activeId = open.tab.id;
            open.tab.focus = open.paneId;
            return void render();
        }
        placeTab(makeTab(tabId++, pane));
        noteOpen({ kind: 'file', path: at }, Date.now(), drive.id);
        render();
    };
    // A design opens by what its code declares (designPane): its tab is made once that is known. Bundled editors
    // (video-editor, code, 3d, ...) and the file browser join the registries asynchronously, so any file or folder
    // deep link waits for the bundle before resolving its editor (a resolved microtask once booted).
    const asked = q.get('editor');
    await bundledRegistered;
    const editor = !folder && asked && (editorRegistry.get(asked)?.match?.(at) || editorsFor(at).some(e => e.id === asked)) ? { path: at, id: asked } : null;
    if (folder && appRegistry.has(FILE_BROWSER)) {
        const dir = at.replace(/\/+$/, '');
        const pane = { ...freshPane(FILE_BROWSER, { source: drive.id, cwd: dir }), route: folderPage(drive, dir) };
        paneInFolder(pane, drive, dir);
        placeTab(makeTab(tabId++, pane));
        return void render();
    }
    // A design that does not read or run says why in the waiting pane. One the link names an editor for opens there:
    // that editor reads it.
    if (!folder && !editor && DESIGN_FILE.test(at))
        return tabOn(await designPane(at, drive, { strict: true }));
    tabOn(editor ? { kind: 'files', source: drive.id, cwd: parentOf(at), selected: at, editor } : folder ? { kind: 'files', source: drive.id, cwd: at } : { kind: 'files', source: drive.id, cwd: parentOf(at), selected: at });
}
function shellPage(href) {
    href = openTarget(href) ?? href;
    if (pathOf(href) === '/app/settings') {
        const section = sectionOfRoute(href) ?? 'account';
        // A grant asked from an agent's capabilities list: the forms start with its principal and unit (grants.js askGrant).
        if (section === 'grants')
            askGrant(Object.fromEntries(new URLSearchParams(href.split('?')[1] ?? '')));
        if (section.split('/')[0] === 'mail')
            noteOneClickReturn(new URLSearchParams(href.split('?')[1] ?? ''));
        return openSettingsPage(section), true;
    }
    if (pathOf(href) === '/welcome')
        return openWelcome(), true;
    // `/map?kinds=a,b&folder=…` and `/graph?…`: a view of the files with those kinds checked (docs/embeddings.md § the viewer,
    // docs/graph.md § the viewer), in a tab of its own at the home drive.
    const view = viewOfHref(href);
    if (view) {
        placeTab(makeTab(tabId++, { ...freshPane('files', placeFrom(focusedPane())), filesView: view }));
        render();
        return true;
    }
    // `/file?path=<path in the home drive>`: a file named from outside the shell (make testing-review opens a batch's runs/).
    // `&drive=<address>` names another drive (a home another account shares). A path that ends in "/" is a folder.
    // `&editor=<id>` opens it in that editor of the ones that open it (a design in the simulation editor: `editor=sim`).
    // It gets a tab of its own: a link is not a reason to split whatever the last visit left open.
    if (pathOf(href) === '/file') {
        const path = new URLSearchParams(href.split('?')[1] ?? '').get('path');
        if (path) {
            const pane = openingPane(href, path);
            void (pane ? runOpening(pane) : openFileLink(href).catch(e => toast(e, true)));
        }
        return true;
    }
    // `/app/contract[?rfc=<id> | ?case=<id>]`: the contract editor on that RFC or case, from outside the shell (VibeGov's
    // "Respond" and "Follow", docs/vibegov.md). An untitled contract document; it becomes a file only if the person saves it.
    if (pathOf(href) === '/app/contract' && editorRegistry.get('contract')?.untitled) {
        const q = new URLSearchParams(href.split('?')[1] ?? ''), kind = q.get('case') ? 'case' : q.get('rfc') ? 'rfc' : null;
        const pane = paneFor('editor:contract', placeFrom(focusedPane()));
        if (kind && /^[\w.:-]{1,200}$/.test(q.get(kind)))
            pane.untitled.state = { record: { kind, id: q.get(kind) } };
        placeTab(makeTab(tabId++, pane));
        render();
        return true;
    }
    return false;
}
/** What a bundled part (apps.json `kind: "part"`, bundled.js mountPart) gets from the shell: a pane's services, no pane (the focused pane's scope for its files). */
const partContext = () => ({ source: scopeHere(focusedPane()).source, services: { confirm: confirmDialog, prompt: promptDialog, toast, log: m => logEvent(m), clock: windowClock.forPane('part') }, toast, log: m => logEvent(m), back: () => false, openRoute: openPage, navigate: href => shellPage(href) || (openPage(href), true), openApp: id => appRegistry.has(id) ? (show(id), true) : false, openFile: path => openProjectFile(path), runs: runServices() });
/** The agent CLIs on this computer, as a client for the focused pane's folder (a thread with no world starts there). */
const agentClis = agentsClient({ windowToken: () => pageToken ?? '', folder: () => folderHeaderOf(focusedPane()) });
/**
 * Welcome (docs/wave-j.md §13): old commandagi's account setup as a modal over the shell — part of the UX, not an app
 * and not a tab. It opens at start for a signed-in account that has not finished setup, and for a `/welcome` link. The
 * modal is a card over the dimmed shell (the wizard's own card frame is dropped inside it; a phone gets it full-screen);
 * when setup navigates away (its last step goes to the files home) the modal closes, and a
 * target other than the home opens as a page would. Esc puts it off until the next start.
 */
/** Whether the signed-in account is currently on the waitlist awaiting staff approval. */
const isWaitlisted = () => !!(account.signedIn && account.me && account.me.waitlistedAt != null && !account.me.isAdmin);
let waitlistOpen = null;
function closeWaitlist() {
    if (!waitlistOpen)
        return;
    const dlg = waitlistOpen;
    waitlistOpen = null;
    if (dlg.open)
        dlg.close();
    dlg.remove();
}
function openWaitlist() {
    if (waitlistOpen || !isWaitlisted())
        return;
    const status = h('p', { class: 'waitlist-status', role: 'status', hidden: true });
    const setStatus = text => { status.textContent = text ?? ''; status.hidden = !text; };
    const email = account.me?.email ?? '';
    const checkBtn = h('button', { type: 'button', class: 'cagi-signin-pill is-solid' }, l10n('workbench.ui.waitlist-check-status', 'Check status'));
    const signOutBtn = h('button', { type: 'button', class: 'cagi-signin-pill' }, l10n('workbench.ui.sign-out', 'Sign out'));
    checkBtn.addEventListener('click', async () => {
        checkBtn.disabled = true;
        signOutBtn.disabled = true;
        setStatus(null);
        try {
            await reloadAccount();
            if (isWaitlisted())
                setStatus(l10n('workbench.ui.waitlist-still-waiting', 'Still on the waitlist — check back soon.'));
            else if (site && account.signedIn && account.me && account.me.onboardedAt == null)
                openWelcome();
        }
        catch (e) {
            setStatus(e.message);
        }
        finally {
            checkBtn.disabled = false;
            signOutBtn.disabled = false;
        }
    });
    signOutBtn.addEventListener('click', async () => {
        checkBtn.disabled = true;
        signOutBtn.disabled = true;
        try {
            if (site)
                await signOutHosted();
            else {
                await fetch('/platform.json', { method: 'DELETE', headers: { 'x-commandagi-window': pageToken ?? '' } });
                closeWaitlist();
                await reloadAccount();
            }
        }
        catch (e) {
            setStatus(e.message);
            checkBtn.disabled = false;
            signOutBtn.disabled = false;
        }
    });
    const card = h('div', { class: 'waitlist-card' },
        // i18n-ignore: the brand's name
        h('span', { class: 'brand-logo waitlist-logo', role: 'img', 'aria-label': 'CommandAGI' }),
        h('span', { class: 'waitlist-badge' }, l10n('workbench.ui.waitlist-badge', 'On the waitlist')),
        h('h2', {}, l10n('workbench.ui.waitlist-title', 'You\'re on the waitlist')),
        h('p', { class: 'waitlist-copy' }, email
            ? l10n('workbench.ui.waitlist-body-email', 'Your account ({email}) has been created and added to our waitlist.', { email })
            : l10n('workbench.ui.waitlist-body', 'Your account has been created and added to our waitlist.')),
        h('p', { class: 'waitlist-copy' }, l10n('workbench.ui.waitlist-detail', 'We are approving accounts individually right now and will open full sign-ups soon.')),
        status,
        h('div', { class: 'waitlist-actions' }, checkBtn, signOutBtn));
    const dlg = h('dialog', { class: 'waitlist-modal', 'aria-label': l10n('workbench.ui.waitlist-title', 'You\'re on the waitlist') }, card);
    dlg.addEventListener('cancel', e => e.preventDefault());
    document.body.append(dlg);
    dlg.showModal();
    waitlistOpen = dlg;
}
function syncWaitlistGate() {
    if (isWaitlisted())
        openWaitlist();
    else
        closeWaitlist();
}
let welcomeOpen = null;
function openWelcome() {
    if (welcomeOpen || isWaitlisted())
        return;
    const box = h('div', { class: 'welcome-body' }), dlg = h('dialog', { class: 'welcome-modal', 'aria-label': l10n('workbench.ui.welcome', 'Welcome') }, box);
    let dispose = null;
    const close = () => {
        if (welcomeOpen !== dlg)
            return;
        welcomeOpen = null;
        try {
            dispose?.();
        }
        catch { }
        if (dlg.open)
            dlg.close();
        dlg.remove();
        urlSync?.sync({ immediate: true });
    };
    const leave = href => {
        const finished = welcomeOpen === dlg;
        close();
        // The account is set up now: its row is read again, and words kept through the sign-in start their thread
        // (startKeptWords held them while `onboardedAt` was null). Until 2026-11-24 they waited for a reload.
        if (finished)
            void realizeAccount().then(() => { syncFocus(); render(); startKeptWords(); }, e => logEvent(e.message, true));
        if (!['/welcome', '/app/files', '/'].includes(pathOf(href)))
            openPage(href);
        return true;
    };
    dlg.addEventListener('close', close);
    document.body.append(dlg);
    dlg.showModal();
    welcomeOpen = dlg;
    urlSync?.sync({ immediate: true });
    mountPart('onboarding', box, { ...partContext(), route: '/welcome', navigate: href => pathOf(href) === '/welcome' || leave(href), openRoute: leave })
        .then(d => { if (welcomeOpen === dlg)
        dispose = d;
    else
        d?.(); }, e => box.replaceChildren(notice(e.message, 'error')));
}
function openPage(href) {
    href = openTarget(href) ?? href;
    if (firstMake(href) || guestStart(href) || openSheetFor(href) || shellPage(href))
        return;
    openPageInPane(href);
}
/** A page in a pane of the app that shows it, even one a sheet answers elsewhere (a connection's surface). */
/**
 * What a pane shows when its app did not start. An app whose own file did not arrive (a dropped connection, a build
 * replaced under an open page) is not the person's to read as an address: plain words and one button. The page is
 * loaded again because a browser keeps a module's failed fetch for the page's life (import-retry.js).
 */
function appFailure(app, e) {
    if (!failedModuleUrl(e))
        return notice(`${app.name}: ${e.message}`, 'error');
    console.error(e);
    return h('div', { class: 'ev-flow', 'data-app-failed': app.id }, notice(l10n('workbench.ui.app-did-not-load', '{app} did not load. Check your connection, then try again.', { app: app.name }), 'error'),
        h('div', { class: 'toolbar' }, button(l10n('workbench.ui.try-again', 'Try again'), () => location.reload())));
}
function openPageInPane(href) {
    const target = appForPage(pageApps(), href);
    if (!target)
        return void toast(l10n('workbench.ui.nothing-in-this-workbench-answers-href', 'Nothing in this workbench answers {href}', { href }), true);
    // A page of an app a feature flag hides from this account does not open (docs/feature-flags.md).
    if (!appOn(target.app.id))
        return void toast(l10n('workbench.ui.feature-off-for-account', '{app} is not available to this account', { app: appName(target.app) }), true);
    // An arrival takes the whole view (placeTab): a page left open from an earlier visit, with a thread and a file in
    // it, is not where a new prompt's thread goes, or its file would be a third pane beside the last one's.
    const tab = activeTab(), open = arriving ? null : Object.entries(tab.panes).find(([, p]) => p.kind === target.app.id);
    if (open) {
        tab.focus = open[0];
        return void navigatePage(open[0], href);
    }
    const pane = { ...freshPane(target.app.id, placeFrom(tab.panes[tab.focus])), route: target.route };
    if (isBlank(tab.panes[tab.focus]))
        tab.panes[tab.focus] = pane;
    else
        placeTab(makeTab(tabId++, pane));
    render();
}
/** Whether an app is listed (nav, new tab, palette): an admin app only for an admin account (its pages refuse anyone else),
 *  and an app a feature flag covers only while that flag is on for the account (docs/feature-flags.md). */
let accountIsAdmin = false, accountSignedIn = false, accountFlags = evaluateFlags();
/** Whether no feature flag hides an app or a bundled editor (`music`, `editor:music`) from this account. */
const appOn = id => flagOn(accountFlags, appFlag(id));
const listed = a => (a.gate !== 'admin' || accountIsAdmin) && appOn(a.id);
/** A page the shell answers itself (page-links.js sheetForPage): Search and Connections open their sheets, Apps reveals
 *  the Apps tab of the left dock; true when one did. */
function openSheetFor(href) {
    const s = sheetForPage(href);
    if (!s)
        return false;
    if (s.sheet === 'search')
        openSearchSheet({ query: s.query ?? '' });
    else if (s.sheet === 'graph')
        openGraphSheet({ section: s.section ?? 'space', query: s.query ?? '', folder: s.folder ?? null });
    else if (s.sheet === 'apps')
        reveal('left', 'apps');
    else if (s.sheet === 'edit-requests')
        openEditRequests(s.id ?? null);
    else
        openConnections({ route: s.route ?? null });
    return true;
}
/**
 * Show app `kind` where the focused pane is: in that pane when it is blank, else in a view of its own (newTab: the title
 * bar's new tab, a browser tab, or the stack's next view). `state` is the view's own (a unit selected, a channel, a
 * world): it is given to the new pane before it is placed, since a browser tab of its own is opened at its address.
 */
function show(kind, state = {}) {
    if (kind === 'settings')
        return void openSettingsPage(state?.section ?? 'appearance');
    if (!appOn(kind))
        return void toast(l10n('workbench.ui.feature-off-for-account', '{app} is not available to this account', { app: appName(appRegistry.get(kind) ?? { id: kind, name: kind }) }), true);
    // An app whose home a sheet answers (Connections, the skills library) is that sheet, not a pane.
    const home = appRegistry.get(kind)?.pages?.[0];
    if (home && openSheetFor(home))
        return;
    // It opens where the focused pane is: in that pane when it is empty, else in a new tab at its place.
    const tab = activeTab(), at = placeFrom(tab.panes[tab.focus]); if (dialogStart(kind))
    return void act(() => startInDialog(dialogStart(kind), at))(); if (isBlank(tab.panes[tab.focus])) {
    tab.panes[tab.focus] = { ...paneFor(kind, at), ...state };
    render();
}
else
    newTab(kind, { at, state }); }
/**
 * The Home of editor `id` (docs/home.md), as `show('home:<id>')` opens it, with its "My <things>" list folded
 * (`recents: 'collapsed'`: the Apps tab's +, to start something) or open (a press on the app's row).
 */
function openAppHome(id, { recents = 'open' } = {}) {
    const homeRecents = recents === 'collapsed' ? 'collapsed' : 'open', pane = focusedPane();
    // The Home already in front only folds or unfolds its list: a second press never opens a second tab of it.
    if (pane?.home === id && !pane.selected && !fileView(pane.filesView)) {
        pane.homeRecents = homeRecents;
        persistUI();
        return void render();
    }
    show(`home:${id}`, { homeRecents });
}
function closeTab(id) {
    // On a stack (a phone's, a browser page's), closing the view in front is going back: the browser's history moves,
    // and popstate pops it.
    if (tabPlace !== 'titlebar' && id === activeId && canGoBack(tabs))
        return void history.back();
    const i = tabs.findIndex(t => t.id === id);
    if (i >= 0)
        forgetTab(tabs[i]);
    tabs = tabs.filter(t => t.id !== id);
    // The last tab closes into a fresh empty one: a window, a page and a stack always show something.
    if (!tabs.length)
        tabs = [makeTab(tabId++, paneFor(setting('workbench.newTab')))];
    if (activeId === id)
        activeId = tabs[Math.min(i, tabs.length - 1)].id;
    render();
}
/** The next or previous tab of the title bar (Ctrl+Tab). A page and a stack show one view, so there is none to go to. */
function cycleTab(step) { if (tabPlace !== 'titlebar')
    return; const i = tabs.findIndex(t => t.id === activeId); activeId = tabs[(i + step + tabs.length) % tabs.length].id; render(); }
/** A split opens an empty pane beside `pid` and focuses it (as jterm opens a fresh pane). */
/** A split opens beside `pid`, in the same place (its drive and folder), as a terminal split starts in the same folder. */
function splitCurrent(pid, axis) { const tab = activeTab(), id = 'p' + paneSeq++, at = placeFrom(tab.panes[pid]); tab.root = splitPane(tab.root, pid, axis, id, nextSplitId); tab.panes[id] = paneFor(setting('workbench.newTab'), at); tab.focus = id; delete tab.zoom; render(); }
function closePaneIn(pid) {
    windowClock.forget(pid);
    const tab = activeTab(), root = closePane(tab.root, pid);
    if (!root)
        return closeTab(tab.id);
    tab.root = root;
    delete tab.panes[pid];
    if (tab.focus === pid)
        tab.focus = paneIds(root)[0];
    if (tab.zoom === pid)
        delete tab.zoom;
    render();
}
/** The pane leaves its tab and becomes a tab of its own, keeping its id (and so its live surface). */
function moveToNewTab(pid) {
    const tab = activeTab(), root = closePane(tab.root, pid);
    if (!root)
        return;
    const pane = tab.panes[pid];
    tab.root = root;
    delete tab.panes[pid];
    if (tab.focus === pid)
        tab.focus = paneIds(root)[0];
    if (tab.zoom === pid)
        delete tab.zoom;
    placeTab({ id: tabId++, root: leaf(pid), panes: { [pid]: pane }, focus: pid });
    render();
}
/**
 * Maximize (`tab.zoom`): the pane fills the window — the tab's other panes and the docks step aside —
 * until restored (the pane's ⋯ menu, Mod+Enter, a header double-click). Phones always show one pane, full width.
 */
function toggleZoom(pid) { const tab = activeTab(); if (tab.zoom === pid)
    delete tab.zoom;
else
    tab.zoom = pid; tab.focus = pid; render(); }
/** "replace with": the pane shows what another open pane shows (a copy of its state; that pane stays), or a new empty pane. */
function replaceWith(pid, with_) {
    const tab = activeTab();
    replacePane(tab.panes[pid], JSON.parse(JSON.stringify(with_)));
    tab.focus = pid;
    render();
}
function focusPane(pid) { const tab = activeTab(); if (!pid || !tab.panes[pid])
    return; const from = tab.focus; tab.focus = pid; if (tab.zoom) {
    tab.zoom = pid;
    return void render();
} refocus(from); }
/**
 * The pane menu: the ⋯ at the right of every pane's header, and the same menu on a right-click (long-press) of the
 * header row. Replace with › (the panes open now | a new empty pane), open with › (a file's editors), split right /
 * down, cinema (a pane that claims it), maximize / restore, close.
 */
function paneMenuItems(pid) {
    const tab = activeTab(), multi = paneIds(tab.root).length > 1, phone = isPhone(), k = mod => phone ? null : (mac ? '⌘' : 'Ctrl+') + mod;
    const others = tabs.flatMap(t => paneIds(t.root).filter(id => !(t === tab && id === pid) && t.panes[id]).map(id => ({ t, pane: t.panes[id] })));
    const withItems = fileMenuItems(pid), shareItems = shareMenuItems(tab.panes[pid]), moderation = moderationMenuItems(tab.panes[pid]);
    return [
        { label: l10n('workbench.ui.replace-with', 'Replace with'), icon: 'replace', items: () => [
                ...others.map(({ t, pane }) => ({ label: t === tab || paneIds(t.root).length < 2 ? paneTitle(pane) : l10n('workbench.ui.pane-in-tab', '{pane} · in {tab}', { pane: paneTitle(pane), tab: tabTitle(t) }), glyph: glyph(pane.kind), run: () => replaceWith(pid, pane) })),
                { label: l10n('workbench.ui.new-empty-pane', 'New (empty) pane'), icon: 'plus', run: () => replaceWith(pid, paneFor(setting('workbench.newTab'), placeFrom(tab.panes[pid]))) }
            ] },
        ...withItems,
        ...(tab.panes[pid]?.kind === 'files' ? robotMenuItems(placeOf(tab.panes[pid]).drive, tab.panes[pid].selected, placeOf(tab.panes[pid]).cwd) : []),
        ...(tab.panes[pid]?.kind === 'files' ? scriptRunMenuItems(placeOf(tab.panes[pid]).drive, tab.panes[pid].selected) : []),
        shareItems.length ? { label: l10n('workbench.ui.share-link-ellipsis', 'Share link…'), icon: 'link', items: () => shareItems } : null,
        ...moderation,
        ...(phone ? [] : [{ label: l10n('workbench.ui.split-right', 'Split right'), icon: 'panel-right', hint: k('D'), run: () => splitCurrent(pid, 'x') }, { label: l10n('workbench.ui.split-down', 'Split down'), icon: 'panel-bottom', hint: k('Shift+D'), run: () => splitCurrent(pid, 'y') }]),
        ...(multi && !phone ? [{ label: l10n('workbench.ui.move-to-new-tab', 'Move to new tab'), icon: 'arrow-right', run: () => moveToNewTab(pid) }] : []),
        ...(cinema.capable(pid) ? [{ label: cinema.on ? l10n('workbench.ui.exit-cinema', 'Exit cinema') : l10n('workbench.ui.cinema', 'Cinema'), glyph: '▣', hint: k('Shift+Enter'), run: () => { tab.focus = pid; toggleCinema(); } }] : []),
        ...(phone ? [] : [{ label: tab.zoom === pid ? l10n('workbench.ui.restore', 'Restore') : l10n('workbench.ui.maximize', 'Maximize'), icon: tab.zoom === pid ? 'minimize' : 'maximize', hint: k('Enter'), run: () => toggleZoom(pid) }]),
        { label: multi ? l10n('workbench.ui.close-pane', 'Close pane') : l10n('workbench.ui.close-tab', 'Close tab'), icon: 'x', hint: k(multi ? 'Shift+W' : 'W'), run: () => closePaneIn(pid) }
    ];
}
/**
 * "report…" and "block" for a pane in another account's home (docs/moderation.md): a public dashboard, a public graph,
 * a folder a share opens — any file or folder there, named by its address. Not in the person's own homes (their
 * account chain's levels), and not signed out: a report and a block need an account.
 */
function moderationMenuItems(pane) {
    const source = pane?.source ? sourceFor(pane.source) : null;
    if (!account?.signedIn || !String(source?.id ?? '').startsWith('cloud://home/') || cloud?.levels?.some(l => l.source?.id === source.id))
        return [];
    const ref = address(source.id, pane.selected ?? pane.cwd ?? ''), name = source.name && source.name !== source.account ? source.name : null;
    return [
        { label: l10n('workbench.ui.report-ellipsis', 'Report…'), icon: 'info', run: () => void reportDialog({ ref, name, toast }) },
        { label: name ? l10n('workbench.ui.block-name-menu', 'Block {name}', { name }) : l10n('workbench.ui.block-this-account-menu', 'Block this account'), icon: 'person', run: () => void blockFlow({ ref, name, toast }) },
    ];
}
/**
 * "share link…" for the file a pane shows, when it is a file of a cloud drive (an account's files: links are the
 * platform's, docs/shares.md): the file itself, or the recording, run, world or folder it is in. Making one hands the
 * link over (shareLinkDialog); every link is in the "share links" app.
 */
/** A cloud drive's file shares in place; a local or browser file needs a signed-in account to hold its copy. */
function canMakeShare(source) {
    return !!source?.account || (!!ownAccount()?.source?.write && /^(local|browser|folder):\/\//.test(source?.id ?? ''));
}
function shareMenuItems(pane) {
    const source = pane?.kind === 'files' && pane.selected ? sourceFor(pane.source) : null;
    if (!canMakeShare(source) || sharing())
        return [];
    return shareItemsFor(source, pane.selected);
}
/**
 * The dashboards a new link of this drive may name: the templates a viewer resolves at the link's root (openShare reads
 * the link at its root), which is what ships and the drive root's `dashboards/` when the link reaches them — never one
 * above the shared path, which the viewer would not read. Nothing when they cannot be read: the dialog then offers the
 * default only.
 */
async function shareDashboardsFor(source, path) {
    try {
        const root = { kind: 'files', source: source.id, cwd: '' };
        places.want(root, 'dashboards');
        const r = await places.ready(root);
        return shareDashboardChoices(r.dashboards, { account: source.id, path });
    }
    catch {
        return [];
    }
}
/**
 * The world a run is of (docs/shares.md): its `run.json`'s `of`, read beside the run folder. null when the run names
 * none, when the file is not there, or when `worldOfRun` refuses it (an address, a ref above the drive's root, a run of
 * something that is not a `worlds/<name>/world.<code>` file).
 */
async function worldOfRunAt(source, runFolder) {
    const read = await source.read(`${runFolder}/run.json`).catch(() => null);
    if (!read?.bytes?.byteLength)
        return null;
    let run;
    try {
        run = JSON.parse(new TextDecoder().decode(read.bytes));
    }
    catch {
        return null;
    }
    return worldOfRun(run, runFolder);
}
const runCompanyCode = async input => (await codeDocuments()).runInWorker(input);
const openDataRooms = (source, path) => openDataRoomsOf(source, path, runCompanyCode);
/** The share links app's choices for a new data room link: the company files at the root and in `companies/` of the person's own drive, and their open rooms. */
async function dataRoomChoices() {
    const source = ownAccount()?.source;
    return source?.account ? dataRoomChoicesOf(source, runCompanyCode) : [];
}
function shareItemsFor(source, path) {
    const words = { file: name => l10n('workbench.ui.this-file-name', 'This file · {name}', { name }), recording: name => l10n('workbench.ui.its-recording-name', 'Its recording · {name}', { name }), run: name => l10n('workbench.ui.its-run-name', 'Its run · {name}', { name }), world: name => l10n('workbench.ui.its-world-name', 'Its world · {name}', { name }), folder: name => l10n('workbench.ui.its-folder-name', 'Its folder · {name}', { name }) };
    // The menu names the file or folder; its whole path is the row's tooltip (the share dialog's rule).
    return shareTargets(path).map(t => ({ label: words[t.what](t.path.split('/').filter(Boolean).pop() ?? t.path), title: t.path, icon: 'link', run: act(async () => {
        // A recording is in a run too: its link reaches the stream only, so the world is offered as for its run.
        const run = t.what === 'run' ? t.path : t.what === 'recording' ? runFolderOf(t.path) : null;
        const world = run ? await worldOfRunAt(source, run) : null;
        const target = source.account ? source : ownAccount()?.source;
        const paths = source.account ? null : t.what === 'file' ? [t.path] : await walk(source, t.path, Infinity);
        const options = await shareOptionsDialog(t.path, { dataRooms: source.account && t.what === 'file' ? await openDataRooms(source, t.path) : [], dashboards: source.account ? await shareDashboardsFor(source, t.path) : [], world: source.account ? world : null, uploadTo: paths ? target.name : null, count: paths?.length ?? 0 });
        if (!options)
            return;
        let sharedPath = t.path;
        if (paths) {
            const folder = `shared/${crypto.randomUUID()}`;
            await uploadShareFiles(source, target, paths, folder);
            sharedPath = `${folder}/${t.path}`;
        }
        // An embed's frame opens the file the person shared from (a world's folder shares its runs with it); a folder's
        // embed reaches that file and what it names, not the rest of the folder (docs/site-hosting.md § what an embed reaches).
        const embedFile = paths ? `${sharedPath.slice(0, sharedPath.length - t.path.length)}${path}` : path;
        const link = await createShareLink({ account: target.account, path: sharedPath, indexable: options.indexable, expiresAt: options.expiresAt, dashboard: options.dashboard, dataRoom: options.dataRoom, embed: options.embed && (t.what === 'file' ? options.embed : { ...options.embed, file: embedFile }) });
        // A run's or a recording's link does not reach the world it is of, which gets its own link in the same act, with the same
        // expiry, and the handed-over address carries both tokens. The world's link names the run's (`revokeWith`), so
        // revoking the address handed over ends both. The run's link is made first: if the world's fails, it stands and
        // the failure is said.
        let worldLink = null;
        if (options.world && world) {
            try {
                worldLink = await createShareLink({ account: source.account, path: world, expiresAt: options.expiresAt, revokeWith: link.id });
            }
            catch (e) {
                toast(l10n('workbench.ui.the-worlds-link-could-not-be-made', 'The world\'s link could not be made: {error}. The run\'s link stands.', { error: e.message }), true);
            }
        }
        // The person knows the file by its own path; a local file's copy lives under `shared/<uuid>/` of their Drive.
        await shareLinkDialog(link, { toast, world: worldLink, path: t.path, copied: !!paths, embedFile });
    }) }));
}
/** Right-click (or long-press) on a pane's header row: the pane menu at the pointer. */
function paneMenu(pid, x, y) { openMenu({ x, y }, paneMenuItems(pid)); }
/** "open with…" for the file a pane shows (empty when it shows none). The editor now shown is read off the pane's DOM. */
/** A robot's description: a URDF, a xacro, or an MJCF (a .xml; the import says when one is not a robot). */
const ROBOT_FILE = /\.(urdf|xacro|xml)$/i;
/**
 * "open as robot" (docs/devices.md § a robot from its URDF or MJCF): the robot file `file` of drive `source` imported by
 * this computer's host into `folder`'s devices/ (its links, joints, meshes and dynamics, local-host/robot-import.mjs),
 * then its definition opened. An item only where the drive is this computer's (files.js HostSource.importRobot).
 */
function robotMenuItems(source, file, folder) {
    if (!file || !ROBOT_FILE.test(file) || typeof source?.importRobot !== 'function' || sharing())
        return [];
    return [{ label: l10n('workbench.ui.open-as-robot', 'Open as robot'), icon: 'bot', glyph: '', run: () => void openAsRobot(source, file, folder) }];
}
async function openAsRobot(source, file, folder) {
    toast(l10n('workbench.ui.importing-robot', 'Importing {name} as a robot…', { name: shownName(file) }));
    try {
        const r = await source.importRobot(file, folder);
        toast(r.simulated ? l10n('workbench.ui.robot-imported-simulated', '{name}: {file}, a robot the simulator steps', { name: r.name, file: r.definition }) : l10n('workbench.ui.robot-imported-drawn', '{name}: {file}, drawn and posed; not simulated: {why}', { name: r.name, file: r.definition, why: r.why ?? '' }));
        openFileAt(r.definition, () => { }, { source });
    }
    catch (e) {
        toast(e, true);
    }
}
/** An AutomationML plant (IEC 62714: a CAEX file). */
const AUTOMATIONML_FILE = /\.aml$/i;
/**
 * "open as world (AutomationML)" (docs/formats.md § AutomationML): the `.aml` file `file` of drive `source` imported by
 * this computer's host into `folder`, its definitions, links and geometry
 * (local-host/automationml-import.mjs), then the world opened. What the import does not read is named in a toast.
 */
function automationMLMenuItems(source, file, folder) {
    if (!file || !AUTOMATIONML_FILE.test(file) || typeof source?.importAutomationML !== 'function' || sharing())
        return [];
    return [{ label: l10n('workbench.ui.open-as-world-automationml', 'Open as world (AutomationML)'), icon: 'network', glyph: '', run: () => void openAsAutomationML(source, file, folder) }];
}
async function openAsAutomationML(source, file, folder) {
    toast(l10n('workbench.ui.importing-automationml', 'Importing {name} as a world…', { name: shownName(file) }));
    try {
        const r = await source.importAutomationML(file, folder);
        const w = r.worlds[0];
        if (r.refused.length)
            toast(l10n('workbench.ui.automationml-left-out', '{name}: {count} construct(s) not imported: {list}', { name: shownName(file), count: r.refused.length, list: r.refused.slice(0, 4).map(x => `${x.where} (${x.why})`).join('; ') }), true);
        if (!w) {
            toast(l10n('workbench.ui.automationml-definitions-only', '{name}: no instance hierarchy; {count} definition(s) in devices/', { name: shownName(file), count: r.definitions.length }));
            return;
        }
        toast(l10n('workbench.ui.automationml-imported', '{name}: {units} unit(s), {links} link(s) in {file}', { name: w.name, units: w.units.length, links: w.links.length, file: w.world }));
        openFileAt(w.world, () => { }, { source });
    }
    catch (e) {
        toast(e, true);
    }
}
/** A 3DXML: the viewer export of CATIA, DELMIA and the 3DEXPERIENCE platform. */
const THREEDXML_FILE = /\.3dxml$/i;
/**
 * "open as assembly (3DXML)" (docs/formats.md § 3DXML): the `.3dxml` file `file` of drive `source` imported by this
 * computer's host as a `.3d.tsx` beside it that places its meshes (local-host/threedxml-import.mjs), then the assembly
 * opened. How much was read, and what was not, is said in a toast.
 */
function threeDXmlMenuItems(source, file) {
    if (!file || !THREEDXML_FILE.test(file) || typeof source?.importThreeDXml !== 'function' || sharing())
        return [];
    return [{ label: l10n('workbench.ui.open-as-assembly-3dxml', 'Open as assembly (3DXML)'), icon: 'box', glyph: '', run: () => void openAsThreeDXml(source, file) }];
}
async function openAsThreeDXml(source, file) {
    const name = file.split('/').pop();
    toast(l10n('workbench.ui.importing-3dxml', 'Importing {name} as an assembly…', { name }));
    try {
        const r = await source.importThreeDXml(file, parentOf(file));
        if (r.refused.length)
            toast(l10n('workbench.ui.3dxml-left-out', '{name}: {count} construct(s) not read: {list}', { name, count: r.refused.length, list: r.refused.slice(0, 4).map(x => `${x.where} ${x.what} (${x.why})`).join('; ') }), true);
        toast(l10n('workbench.ui.3dxml-imported', '{name}: {placed} of {occurrences} part(s) placed in {file}', { name, placed: r.summary.placed, occurrences: r.summary.occurrences, file: r.document }));
        openFileAt(r.document, () => { }, { source });
    }
    catch (e) {
        toast(e, true);
    }
}
/** A JT file: the visualisation and exchange format of Siemens NX, Teamcenter and Process Simulate. */
const JT_FILE = /\.jt$/i;
/**
 * "open as assembly (JT)" (docs/formats.md § JT): the `.jt` file `file` of drive `source` imported by this computer's
 * host as a `.3d.tsx` beside it that places its meshes (local-host/jt-import.mjs), then the assembly opened. How much
 * was read, and what was not, is said in a toast.
 */
function jtMenuItems(source, file) {
    if (!file || !JT_FILE.test(file) || typeof source?.importJt !== 'function' || sharing())
        return [];
    return [{ label: l10n('workbench.ui.open-as-assembly-jt', 'Open as assembly (JT)'), icon: 'box', glyph: '', run: () => void openAsJt(source, file) }];
}
async function openAsJt(source, file) {
    const name = file.split('/').pop();
    toast(l10n('workbench.ui.importing-jt', 'Importing {name} as an assembly…', { name }));
    try {
        const r = await source.importJt(file, parentOf(file));
        if (r.refused.length)
            toast(l10n('workbench.ui.jt-left-out', '{name}: {count} kind(s) of construct not read: {list}', { name, count: r.refused.length, list: r.refused.slice(0, 4).map(x => `${x.what} (${x.why})`).join('; ') }), true);
        toast(l10n('workbench.ui.jt-imported', '{name}: {placed} of {occurrences} shape(s) placed in {file}', { name, placed: r.summary.placed, occurrences: r.summary.occurrences, file: r.document }));
        openFileAt(r.document, () => { }, { source });
    }
    catch (e) {
        toast(e, true);
    }
}
/**
 * "export robot program" on a run's row (docs/formats.md § robot programs): this computer's host writes the run's
 * planned motion of each KUKA or ABB arm unit of its world as KRL or RAPID in programs/ beside the world
 * (local-host/robot-program.mjs). What a controller cannot hold is named in a toast, never approximated.
 */
function robotProgramMenuItems(source, run) {
    if (typeof source?.exportRobotProgram !== 'function' || sharing())
        return [];
    return [{ label: l10n('workbench.ui.export-robot-program', 'Export robot program (KRL / RAPID)'), icon: 'download', glyph: '', run: () => void exportRobotProgramOf(source, run) }];
}
async function exportRobotProgramOf(source, run) {
    try {
        const r = await source.exportRobotProgram(run);
        for (const x of r.refused)
            toast(l10n('workbench.ui.robot-program-refused', '{unit}: no program written: {why}', { unit: x.unit, why: x.why }), true);
        for (const p of r.programs)
            toast(l10n('workbench.ui.robot-program-written', '{unit}: {language} program written: {files}', { unit: p.unit, language: p.language.toUpperCase(), files: p.files.join(', ') }));
        if (r.programs[0])
            openFileAt(r.programs[0].files[0], () => { }, { source });
    }
    catch (e) {
        toast(e, true);
    }
}
/** A script's file (docs/scripts.md § a script file). */
const SCRIPT_FILE = /\.script\.(tsx|jsx|py|rs)$/;
/**
 * "open its run" on a script's file (docs/scripts.md § the run): the run whose `of` is the file. A run beside it
 * (`runs/`) is read from the folder; a cloud script's run is the thread the platform finds by its `of`
 * (`threads.of_address`, answered by the apply's dry run), wherever its folder is.
 */
function scriptRunMenuItems(source, file) {
    if (!file || !SCRIPT_FILE.test(file) || !source?.id)
        return [];
    return [{ label: l10n('workbench.ui.open-its-run', 'Open its run'), icon: 'play', run: () => void openScriptRun(source, file) }];
}
async function openScriptRun(source, file) {
    const of = address(source.id, file);
    try {
        const [beside] = await runsOfFile([folderSource(folderOf(of))].filter(Boolean), of, { fresh: true }).catch(() => []);
        if (beside)
            return void openProjectFile(address(beside.root.id, `runs/${beside.id}/run.json`));
        if (String(source.id).startsWith('cloud://home/') && accountSignedIn) {
            const call = (method, path, body) => fetch(`/platform/v1${path}`, { method, cache: 'no-store', headers: { ...(pageToken ? { 'x-commandagi-window': pageToken } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(r => (r.ok ? r.json() : null));
            const plan = await call('POST', '/me/scripts/apply', { path: file, dryRun: true });
            const id = plan?.scripts?.find(s => s.path === file)?.threadId;
            const thread = id ? await call('GET', `/threads/${encodeURIComponent(id)}`) : null;
            if (thread?.run)
                return void openProjectFile(thread.run);
        }
        toast(l10n('workbench.ui.this-script-has-no-run-yet', '{name} has no run yet: its run is made when the file is applied', { name: shownName(file) }));
    }
    catch (e) {
        toast(e, true);
    }
}
/** The ⋯ of a pane that shows a file (a file pane, a world's view): the file menu of what it shows, then its format's rows. */
function fileMenuItems(pid) {
    const pane = activeTab().panes[pid];
    if (pane?.kind === 'world' && isAddress(pane.world ?? '') && sourceFor(driveOf(pane.world)))
        return fileMenuRows(sourceFor(driveOf(pane.world)), addressPath(pane.world));
    if (!pane || pane.kind !== 'files' || !pane.selected)
        return [];
    const shown = paneEditor(pane, pane.selected) ?? document.querySelector(`[data-pane="${pid}"] [data-editor]`)?.dataset.editor ?? null;
    const source = placeOf(pane).drive, file = pane.selected;
    const rename = typeof source?.rename === 'function' && !inTrash(file) ? [{ label: l10n('workbench.ui.rename-ellipsis', 'Rename…'), icon: 'pencil', run: () => void renameFileAt(source, file) }] : [];
    return [...rename, ...fileMenuRows(source, file, { pane, shown }), ...automationMLMenuItems(source, file, placeOf(pane).cwd), ...threeDXmlMenuItems(source, file), ...jtMenuItems(source, file)];
}
/**
 * The file menu (file-menu.js) of `path` in `source`, the same wherever the file appears. `pane`: the pane that shows
 * it (its ⋯), which Open With and View as Code change in place; without one (an explorer row) each opens a pane.
 */
function fileMenuRows(source, path, { pane = null, shown = null } = {}) {
    const at = address(source.id, path), world = opensAsWorld(path), graph = world ? null : graphEditorFor(path);
    const openIn = editor => pane ? void (openWith(pane, editor), render()) : openFileAt(path, p => openWith(p, editor), { source, editor });
    const wiring = () => openWiring(at, pane ? paneIdOf(pane) : null);
    return fileMenu(path, { shown, openWith: openIn,
        views: world ? [{ label: appLabel('wiring', 'Wiring'), icon: 'link', run: wiring }] : [],
        viewAsGraph: world ? wiring : graph ? () => openGraphView(source, path, graph, pane ? paneIdOf(pane) : null) : null,
        viewAsCode: () => pane ? void (openWith(pane, 'code'), render()) : openFileAt(path, p => openWith(p, 'code'), { source, asCode: true }),
        runs: /(^|\/)runs\//.test(path) ? null : () => runsOfFile([folderSource(folderOf(at))].filter(Boolean), at, { fresh: true }).then(list => list.map(r => ({ label: runLabel(r, { live: !!openRunById(r.id) }), reality: r.reality, path: joinPath(parentOf(path), `runs/${r.id}/run.json`) }))),
        openRun: r => openFileAt(r.path, () => { }, { source }) });
}
/**
 * `path` of `source` shown as its node graph (View as Node Graph) by editor `editor`, in a pane beside `beside` (a pane
 * id, else the focused pane): the editor's graph fills it (react/host.jsx). A pane that shows it so already takes focus.
 */
function openGraphView(source, path, editor, beside = null) {
    const tab = activeTab(), have = Object.keys(tab.panes).find(id => { const p = tab.panes[id]; return p.kind === 'files' && p.selected === path && (p.source ?? homeDrive()) === source.id && paneShowsGraph(p, path); });
    if (have) {
        tab.focus = have;
        return void render();
    }
    const pid = 'p' + paneSeq++;
    tab.root = splitPane(tab.root, beside && tab.panes[beside] ? beside : tab.focus, 'x', pid, nextSplitId);
    delete tab.zoom;
    tab.panes[pid] = viewAsGraph({ kind: 'files', source: source.id, cwd: parentOf(path), selected: path, domain: 'all' }, editor);
    tab.focus = pid;
    render();
}
/** Set by render(): the pane shown alone (zoomed, or the phone's one-at-a-time view) while its tab has others. */
let soloPane = null;
/**
 * One permanent header row, always exactly --header-h tall (the title bar's and the panel headers' height) and one line at every width:
 * title · meta · actions · ⋯. No app icon, app name or file path (docs/wave-j.md §3): the tab and the pane itself say
 * what it is. Title and meta truncate; actions that do not fit collapse into the ⋯ menu, which also carries the full
 * meta (limits and safety scope) when it is cut off — the meta is on its tooltip too — and then the pane menu
 * (`paneMenuItems`: replace with, open with, split, maximize / restore, close). The row is not a control: drag it to
 * rearrange panes; a right-click (long-press) opens the same pane menu. When the pane is shown alone among several, a
 * switcher steps through the tab's panes.
 */
function header(title, subtitle, actions = []) {
    const tab = activeTab(), pid = Object.keys(tab.panes).find(k => tab.panes[k] === current()), ids = paneIds(tab.root);
    const switcher = soloPane === pid && ids.length > 1 ? h('div', { class: 'pane-switch', 'aria-label': l10n('workbench.ui.panes-in-this-tab', 'Panes in this tab') }, button('‹', () => focusPane(ids[(ids.indexOf(pid) - 1 + ids.length) % ids.length]), { class: 'quiet', 'aria-label': l10n('workbench.ui.previous-pane', 'Previous pane') }), h('span', { class: 'pane-count' }, `${ids.indexOf(pid) + 1}/${ids.length}`), button('›', () => focusPane(ids[(ids.indexOf(pid) + 1) % ids.length]), { class: 'quiet', 'aria-label': l10n('workbench.ui.next-pane', 'Next pane') })) : null;
    const hint = touchQuery.matches ? l10n('workbench.ui.long-press-for-pane-actions-long', 'Long-press for pane actions · long-press and move to rearrange') : l10n('workbench.ui.drag-to-rearrange-right-click-maximize', 'Drag to rearrange · right-click for pane actions · double-click to maximize');
    const meta = subtitle ? h('span', { class: 'detail-meta', title: String(subtitle) }, subtitle) : null, tools = h('div', { class: 'toolbar' }, actions);
    const cut = () => !!meta && (!meta.clientWidth || meta.scrollWidth > meta.clientWidth + 1);
    const more = button(icon('more'), () => {
        const overflowed = [...tools.children].filter(c => c.classList.contains('overflowed')).map(c => c.tagName === 'BUTTON' ? (c.disabled ? null : { label: c.getAttribute('aria-label') || c.textContent.trim() || c.title, ...(c.dataset.icon ? { icon: c.dataset.icon } : { glyph: '' }), run: () => c.click() }) : c.textContent.trim() ? { note: c.textContent.trim() } : null).filter(Boolean);
        // An editor's own menu (a React editor's rename and items) leads, then the pane's.
        // An editor's sits in the toolbar; a page's in its header slot before it: both are in the row.
        const own = row.querySelector('[data-pane-menu]')?.paneMenu?.() ?? [];
        openMenu(more, [cut() ? { note: String(subtitle) } : null, ...own, ...overflowed, own.length || overflowed.length ? { sep: true } : null, ...(pid ? paneMenuItems(pid) : [])], { align: 'end' });
    }, { class: 'quiet head-more', title: l10n('workbench.ui.pane-actions', 'Pane actions'), 'aria-label': l10n('workbench.ui.pane-actions', 'Pane actions'), 'aria-haspopup': 'menu' });
    const own = settingsAppOf(current()), gearLabel = own && l10n('workbench.ui.name-settings', '{name} settings', { name: own.name });
    const gear = own ? button(icon('gear'), () => openSettingsPage(`apps/${own.id}`), { class: 'quiet head-settings', title: gearLabel, 'aria-label': gearLabel, 'data-app-settings': own.id }) : null;
    // Standard predictable Annotate toggle button in every annotatable pane header (right before settings & ⋯).
    const annotatable = !!pid && !isBlank(current());
    const annActive = annotatable && !!annotationsMgr?.isActive(pid);
    const annCount = annotatable ? (annotationsMgr?.openCount(pid) ?? 0) : 0;
    const annLabel = l10n('workbench.ui.annotate-title', 'Annotate ({shortcut})', { shortcut: showKey('Alt+A') });
    const annotateBtn = annotatable ? button(h('span', { class: 'head-annotate-in' }, icon('highlighter', 15), h('span', { class: 'head-annotate-badge', hidden: annCount === 0 }, String(annCount))), () => void togglePaneAnnotations(pid), { class: `quiet head-annotate${annActive ? ' active' : ''}`, 'data-pane-annotate': pid, 'aria-pressed': String(annActive), title: annLabel, 'aria-label': l10n('workbench.ui.annotate', 'Annotate') }) : null;
    const bar = isPhone() && (pid === tab.focus || ids.length === 1);
    const row = h('div', { class: 'detail-row', title: hint }, ...(bar ? phoneBarLead() : []), title ? h('h1', { title: String(title) }, title) : h('h1', { class: 'untitled' }), meta, switcher, tools, annotateBtn, gear, bar ? phoneBarSheet() : null, more);
    fitHeader(row, h1Of(row), tools);
    return h('div', { class: 'detail-head' }, row);
}
/**
 * A phone's top bar is the focused pane's own header (docs/regions.md § the phone): it leads with ← while the stack can
 * go back and ☰ (the drawer; a share link without a folder to list has none), and ends with ◨ (the sheet of the pane's
 * right tabs, shown by the shell while there is one: style.css `data-right-empty`) before ⋯.
 */
function phoneBarLead() {
    const backLabel = l10n('workbench.ui.back', 'Back'), menuLabel = l10n('workbench.ui.open-the-sidebar', 'Open the sidebar');
    return [
        tabPlace === 'stack' && !sharing() && canGoBack(tabs) ? button(icon('arrow-left', 18), () => history.back(), { class: 'quiet head-bar head-back rail-back', title: backLabel, 'aria-label': backLabel }) : null,
        sharing() && !share.explorer ? null : button(icon('menu', 18), () => phoneOverlay?.('left'), { class: 'quiet head-bar head-drawer', title: menuLabel, 'aria-label': menuLabel, 'aria-haspopup': 'dialog' })
    ];
}
function phoneBarSheet() {
    const label = l10n('workbench.ui.open-the-details', 'Open the details');
    return button(icon('panel-right', 18), () => phoneOverlay?.('right'), { class: 'quiet head-bar head-sheet', title: label, 'aria-label': label, 'aria-haspopup': 'dialog' });
}
/** A focused pane that drew no header (an error before it could) still gets the phone's bar: the drawer is the way out. */
function ensurePhoneBar(pane) {
    if (!pane || pane.querySelector('.head-drawer, .detail-head'))
        return;
    pane.prepend(h('div', { class: 'detail-head' }, h('div', { class: 'detail-row' }, ...phoneBarLead(), h('h1', { class: 'untitled' }), phoneBarSheet())));
}
/**
 * The app whose settings a pane's gear opens (docs/regions.md § app settings): the `settings: { app }` its app or the
 * editor showing its file declares, when that app has settings keys. → { id, name } or null.
 */
function settingsAppOf(pane) {
    const file = pane?.kind === 'files' ? pane.selected : null;
    const entry = file ? editorRegistry.get(paneEditor(pane, file) ?? editorsFor(file)[0]?.id ?? '') : pane?.kind === 'untitled' ? editorRegistry.get(pane.untitled?.editor) : appRegistry.get(pane?.kind);
    const id = entry?.settings?.app;
    return id && appSettingKeys(id).length ? { id, name: (appRegistry.get(id) ?? editorRegistry.get(id) ?? entry).name } : null;
}
const h1Of = row => row?.querySelector(':scope > h1') ?? null;
/** A live surface's mark (the unsaved dot, the code affordance) sits right after the pane's title. */
const placeMark = (detail, mark) => h1Of(detail.querySelector('.detail-head .detail-row'))?.after(mark);
/** Keep a header on one line: hide trailing actions into the ⋯ menu until the row fits and the title keeps ~30% of it. */
function fitHeader(row, title, tools) {
    const crowded = () => row.scrollWidth > row.clientWidth + 1 || title.clientWidth < Math.min(title.scrollWidth, Math.max(64, row.clientWidth * .3));
    const fit = () => {
        if (!row.isConnected || !row.clientWidth)
            return;
        for (const c of tools.children)
            c.classList.remove('overflowed');
        const shown = [...tools.children].filter(c => !c.hidden);
        while (crowded() && shown.length)
            shown.pop().classList.add('overflowed');
    };
    const ro = new ResizeObserver(fit), mo = new MutationObserver(fit);
    ro.observe(row);
    mo.observe(tools, { childList: true });
    document.fonts?.ready.then(fit);
    onCleanup(() => { ro.disconnect(); mo.disconnect(); });
}
/** What each pane kind looks like in the title bar, the pane header and navigate (client/icons.js). */
const glyph = kind => icon(kind === 'untitled' ? 'file' : appRegistry.get(kind)?.icon ?? 'dot');
/**
 * A tab's glyph in the title bar: the app icon (a coloured tile, icons.js) of what its focused pane shows — a file's editor,
 * an untitled document's editor, else the pane's app. A new tab keeps the plain glyph: it shows no app yet.
 */
function tabGlyph(pane) {
    if (!pane || isBlank(pane))
        return glyph(pane?.kind);
    const file = pane.kind === 'files' && typeof pane.selected === 'string' ? pane.selected : null;
    const entry = file ? editorRegistry.get(paneEditor(pane, file) ?? editorsFor(file)[0]?.id ?? '') : pane.kind === 'untitled' ? editorRegistry.get(pane.untitled?.editor) : appRegistry.get(pane.kind);
    return icon(appIcon(entry?.icon ?? (file ? 'file' : 'dot')));
}
/** A pane's title: a new tab is named for its folder (at a drive's root, "new tab"), a world and a file for themselves. */
function paneTitle(pane) { return pane?.opening ? pane.opening.name : isBlank(pane) ? (pane.filesView ? viewTitle(pane.filesView) : pane.home ? appLabel(pane.home, editorRegistry.get(pane.home)?.name ?? pane.home) : pane.cwd ? pane.cwd.split('/').pop() : l10n('workbench.ui.new-tab', 'New tab')) : pane.kind === 'world' ? (worldsHere(pane).find(w => w.id === pane.world) ?? here(pane).undeclared?.find(u => u.address === pane.world) ?? worldsHere(pane)[0])?.name ?? l10n('workbench.ui.world', 'World') : pane.kind === 'files' && pane.selected ? pane.title ?? shownNameAmong(pane.selected, openPaths()) : pane.kind === 'devices' && pane.definitionFile ? places.device(pane.definitionFile)?.name ?? pane.definitionFile.split('/').at(-2) : pane.kind === FILE_BROWSER && pane.at && pane.cwd ? pane.cwd.split('/').pop() : titleOf(pane); }
/** The files the open tabs show, each once: a title shows its kind when another reads the same (file-names.js). */
const openPaths = () => [...new Set(tabs.flatMap(t => Object.values(t.panes)).filter(p => p.kind === 'files' && typeof p.selected === 'string').map(p => p.selected))];
function tabTitle(tab) { if (tab.dashboard)
    return tab.dashboard; const n = paneIds(tab.root).length; return paneTitle(tab.panes[tab.focus]) + (n > 1 ? ` +${n - 1}` : ''); }
// The shell's one menu is menu.js (openMenu, justClosed, growMenu): the embed page (embed-page.js) shows the same menu.
function select(id) { current().selected = id; if (current().kind === 'world' && id)
    noteOpen({ kind: 'unit', path: `${current().world}/${id}` }); render(); }
/** Selecting a unit asks for the details (the shell decides how: a phone keeps its drawer shut). */
function pickUnit(id) { current().selected = id; if (id) {
    noteOpen({ kind: 'unit', path: `${current().world}/${id}` });
    revealState('right');
} render(); }
const paneIdOf = pane => Object.keys(activeTab().panes).find(k => activeTab().panes[k] === pane);
/** Cinema (Mod+Shift+Enter): the focused pane alone, when it claims it (a world's 3D view, a video). */
function toggleCinema(on = !cinema.on) {
    const focus = activeTab().focus;
    if (on && !cinema.capable(focus))
        return toast(l10n('workbench.ui.cinema-is-for-a-world-s', 'Cinema is for a world\'s 3D view or a video; this pane has neither'));
    cinema.set(on, focus);
    render();
}
/**
 * The foot of the left dock (docs/regions.md § the dock's foot): one row, `( + New ) ( o )`. + New opens the Drive's
 * "+ New" menu (openNewMenu); the round account button opens the account's menu. Both are the shell's one menu
 * (openMenu, variant `nav-menu`), opened above the row. On the collapsed rail the two stack as round buttons. There is
 * no project to open or switch here: every pane is in a folder of a drive, opened from a new tab (a new tab starts at
 * ~); a folder comes in through the file browser's upload and goes out through Download.
 */
/**
 * The foot of the left rail (owner 2026-11-07): under every tab, the update offer while there is one, then + (always),
 * then the account, each a circle. + opens the New menu; the account its menu. Both open beside the rail.
 */
/**
 * The build this page runs, as its short commit, under the account at the rail's foot. Its look is `.rail-sha`
 * (style.css): text only, no box. It takes the warn colour while a newer build is offered. A press opens Updates.
 */
function deployedShaIndicator() {
    const el = h('button', { type: 'button', class: 'rail-sha', hidden: true, onClick: () => openSettings('updates') });
    const shortOf = c => typeof c === 'string' ? c.trim().slice(0, 7) : '';
    const paint = () => {
        const s = updateState(), short = shortOf(s.commit), latest = shortOf(s.latest?.commit);
        el.hidden = !short;
        el.textContent = short;
        if (!short)
            return;
        const drifted = !!latest && latest !== short;
        el.dataset.deployedSha = short;
        el.dataset.shaDrift = String(drifted);
        const label = drifted ? l10n('workbench.ui.deployed-short-latest-latest', 'Deployed {short} · latest {latest}', { short, latest }) : l10n('workbench.ui.deployed-short', 'Deployed {short}', { short });
        el.title = label;
        el.setAttribute('aria-label', label);
    };
    paint();
    let seen = false;
    const off = onUpdates(() => {
        if (el.isConnected)
            seen = true;
        else if (seen)
            return off();
        paint();
    });
    return el;
}
function railFoot({ phone = false } = {}) {
    const who = accountName(), name = who ?? (site ? 'guest' : hostInfo ? l10n('workbench.ui.this-computer', 'This computer') : l10n('workbench.ui.this-browser', 'This browser'));
    const newLabel = l10n('workbench.ui.new-anchor', 'New'), warm = () => void preloadApp('new-menu').catch(() => { });
    const create = button(icon('plus', 18), e => openNewMenu(create, { focus: e.detail === 0 }), { class: 'rail-button rail-new', 'data-nav': 'new', title: newLabel, 'aria-label': newLabel, 'aria-haspopup': 'menu', 'aria-expanded': String(!!newMenuOpen), onPointerenter: warm, onFocus: warm });
    // Signed in, the account's generated avatar (the same id gives the same picture wherever the account is shown).
    const face = who ? h('span', { class: 'rail-avatar', 'aria-hidden': 'true' }) : icon('user', 18);
    if (who)
        face.innerHTML = ditherAvatar(account.me?.id ?? who, { fg: 'hsl(var(--brand))', bg: 'hsl(var(--bg-3))', size: '100%' });
    const settingsLabel = l10n('workbench.ui.settings', 'Settings');
    const settingsBtn = phone ? null : button(icon('gear', 18), () => openSettings(), { class: 'rail-button rail-settings', title: settingsLabel, 'aria-label': settingsLabel, 'aria-haspopup': 'dialog', 'data-rail': 'settings' });
    // A phone's drawer (docs/regions.md § the phone): + New goes to the drawer's header (the caller places it), and the
    // account is a full row at the drawer's foot: the face, the name a touch has no tooltip for, and the gear.
    const person = button(phone ? [h('span', { class: 'drawer-account-face' }, face), h('span', { class: 'drawer-account-name' }, name), icon('gear', 18)] : face, e => openAccountMenu(person, { focus: e.detail === 0 }), { class: phone ? 'rail-account drawer-account' : 'rail-button rail-account', title: l10n('workbench.ui.account-name-settings-account', '{name}: settings and account', { name }), 'aria-label': l10n('workbench.ui.account-name', 'Account: {name}', { name }), 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
    if (phone)
        return { create, foot: h('div', { class: 'rail-foot drawer-foot' }, updateButton(), person, deployedShaIndicator()) };
    return h('div', { class: 'rail-foot' }, updateButton(), create, settingsBtn, person, deployedShaIndicator());
}
/** The account's menu: one list, no group headings. The desktop app is offered in a desktop browser only (client.js). */
function accountMenuItems() {
    return [
        account.signedIn ? accountIdentityNote(account.me) : null,
        offersDesktopApp(clientKind()) ? { label: l10n('workbench.ui.desktop-app-title', 'Desktop App'), icon: 'monitor', run: act(showDownloads) } : null,
        site && !account.signedIn ? { label: l10n('workbench.ui.log-in-2', 'Log in'), icon: 'log-in', run: openSignIn } : null,
        appRegistry.has('developer') ? { label: l10n('workbench.ui.api-keys', 'API keys'), icon: 'key', run: () => openPage('/app/developer') } : null,
        { label: l10n('workbench.ui.connections', 'Connections'), icon: 'link', run: () => openConnections() },
        { label: l10n('workbench.ui.settings-2', 'Settings…'), icon: 'gear', run: () => { settingsFromMenu(); openSettings(); } },
        site && account.signedIn ? { label: l10n('workbench.ui.sign-out', 'Sign out'), icon: 'log-out', run: act(signOutHosted) } : null
    ];
}
function openAccountMenu(trigger, { focus = false } = {}) {
    if (justClosed('account'))
        return;
    trigger.setAttribute('aria-expanded', 'true');
    openMenu(trigger, accountMenuItems(), { class: 'nav-menu', beside: true, key: 'account', focus, onPick: leaveDrawer, onClose: () => trigger.setAttribute('aria-expanded', 'false') });
}
/** On a phone, a pick in a menu of the rail's foot closes the drawer, as a pick in the drawer does. */
const leaveDrawer = () => { if (isPhone())
    drawer = null; };
/** Who is signed in, for the account button: the hosted account, else nobody (the button then names the place). */
const accountName = () => account.signedIn ? account.me?.name ?? account.me?.email ?? account.me?.handle ?? account.me?.id ?? l10n('workbench.ui.signed-in', 'Signed in') : null;
const pageToken = document.querySelector('meta[name="commandagi-window"]')?.content;
/** The tab and the pane of it that `shows` a file, the front tab first; null when no tab does. */
function tabShowing(shows) {
    for (const t of [activeTab(), ...openTabs()]) {
        const id = paneIds(t.root).find(id => t.panes[id] && shows(t.panes[id]));
        if (id)
            return { tab: t, paneId: id };
    }
    return null;
}
/**
 * Open a file of a drive (`drivePath`, on `source`: the focused pane's drive unless named) from the explorer, search,
 * git or an app (core/panes.js fileOpenTarget): focus the pane of this tab that already shows it, else fill the
 * focused pane when it is empty, else focus another tab that shows it, else open it in a new tab (explorer.openFiles
 * `tab`, the default). `split` (the menus' "open in split", Mod+click, Mod+Enter) opens it in a new pane split to the
 * right instead. The pane it lands in is in the file's folder (its cwd). `then(pane)` runs on the pane before it
 * renders (e.g. to pick an editor).
 */
function openFileAt(drivePath, then = () => { }, { source = placeOf(focusedPane()).drive, split = false, asCode = false, editor = null, single = false, line = null, asRead = false } = {}) {
    if (!source)
        return;
    if (isDashboardPath(drivePath))
        return void act(() => openDashboardFile(drivePath, source))();
    // A file that opens as a dashboard (a .company.tsx), unless an editor was chosen for it or one pane was asked for.
    // Its template is read (only it) before the file opens: one that is not here opens the file in a pane.
    const asDashboard = !asCode && !editor && !single && !split ? fileDashboard(drivePath) : null;
    if (asDashboard)
        return void act(async () => { const t = await templateAt(asDashboard); return t ? openFileAsDashboard(drivePath, source, t) : openFileAt(drivePath, then, { source, single: true, line }); })();
    if (!asCode && !editor && opensAsWorld(drivePath))
        return void openWorldFile(drivePath, then, { source, split });
    if (!asCode && !editor && !asRead && DESIGN_FILE.test(drivePath))
        return void openDesignFile(drivePath, then, { source, split, single, line });
    if (!asCode && !editor && !split && opensAsDefinition(drivePath))
        return void openDefinition(address(source.id, drivePath));
    let tab = activeTab();
    // Noted in the file's own drive: a file opened from a pane of another drive (an account's first thread, started
    // from a guest's home) is in Recent once it has the focus.
    noteOpen({ kind: 'file', path: drivePath }, Date.now(), source.id);
    // A file asked for beside, in an editor (its code beside its drawing): a pane that shows it in that editor, else a
    // new pane, never the pane that shows it in another one. Asked beside with no editor, it is its own editor's: a pane
    // that shows its code is not that (a part's drawing opens beside its code).
    const shows = p => p.kind === 'files' && p.selected === drivePath && (p.source ?? homeDrive()) === source.id && (!split || paneEditor(p, drivePath) === (editor ?? null));
    // A share link's page has no tab strip: there a file opens beside.
    const mode = split || sharing() ? 'split' : setting('explorer.openFiles');
    let found = fileOpenTarget(tab.root, tab.panes, tab.focus, shows, mode);
    // Already open in another tab: that tab comes to the front, with the pane that shows it focused, never a duplicate.
    const open = !split && found.action !== 'focus' && mode !== 'here' ? tabShowing(shows) : null;
    if (open) {
        tab = open.tab;
        activeId = tab.id;
        found = { action: 'focus', paneId: open.paneId };
    }
    const target = split && found.action !== 'focus' ? { ...found, action: 'split' } : found;
    let pid = target.paneId;
    // A tab of its own is made whole (its line, its editor: `then`) before it is placed, since a browser page opens it
    // in a browser tab of its own at its address (placeTab).
    const fresh = target.action === 'tab';
    if (fresh) {
        tab = makeTab(tabId++, { kind: 'files', source: source.id, cwd: parentOf(drivePath), selected: drivePath });
        pid = tab.focus;
    }
    if (target.action === 'split') {
        pid = 'p' + paneSeq++;
        tab.root = splitPane(tab.root, tab.focus, 'x', pid, nextSplitId);
        delete tab.zoom;
    }
    if (target.action !== 'focus')
        tab.panes[pid] = { kind: 'files', source: source.id, cwd: parentOf(drivePath), selected: drivePath };
    tab.focus = pid;
    if (tab.zoom)
        tab.zoom = pid;
    // The pane's first view is that line, once: the code editor reads its line from the state it opens with (a
    // dashboard reads its own view the same way). `viewerState` is the PANE's (renderFiles' `tab` IS the pane), and the
    // request is spent once the editor has it, so reopening the file later starts where the person left it.
    if (line !== null && Number.isFinite(line)) {
        const id = editor ?? 'code', pane = tab.panes[pid];
        pane.viewerState ??= {};
        pane.pendingLine = { id, path: drivePath, line };
        pane.viewerState[`${id}:${drivePath}`] = { ...(pane.viewerState[`${id}:${drivePath}`] ?? {}), line };
    }
    then(tab.panes[pid]);
    if (fresh && !placeTab(tab))
        return;
    drawer = null;
    render();
}
/** The file browser's id in the app registry (apps.json): the one view of a folder. */
const FILE_BROWSER = 'file-browser';
/**
 * What the shell reads of a folder before the file browser draws it: whether its listing answers, whether it is a
 * folder of recorded test runs, and whether its `.view.json` is one the browser can use. Kept per address until a pane
 * is taken to that folder again, so a redraw of the pane asks nothing.
 */
const folderChecks = new Map();
/** The person's own Drive (`cloud://home/<their id>`), when signed in: the drive the browser's Home lists. */
const ownDriveId = () => cloud.signedIn && account.me?.id ? `cloud://home/${account.me.id}` : null;
/**
 * The organisations whose homes the person may write, as the browser is told them (`{ id, name }`): the account the
 * window works in, when it is an organisation (the platform answers that account's chain only to one who manages it,
 * cloud-levels.js), and every organisation's home opened here that the platform says the person writes
 * (askHomeReach). So this is the platform's answer, not a guess. A plain folder of such a home is a node of the
 * platform's Drive, as a folder of the person's own Drive is.
 */
const writableOrgs = () => {
    if (!cloud.signedIn)
        return [];
    const orgs = new Map();
    if (cloud.organisation && /^acct:org:/.test(cloud.account ?? '')) {
        const id = cloud.account.slice('acct:org:'.length);
        orgs.set(id, { id, name: cloud.names?.[cloud.account] ?? id });
    }
    for (const s of Object.values(sources))
        if (s?.reach?.org && s.reach.write && !orgs.has(s.reach.org.id))
            orgs.set(s.reach.org.id, s.reach.org);
    return [...orgs.values()];
};
const writableOrgDrives = () => writableOrgs().map(o => `cloud://home/${o.id}`);
/**
 * The file browser's page of a folder of a drive (domain/world/address-paths.js folderPageOf). A folder of the
 * person's own Drive, or of the home of an organisation the person writes, is named by its path, which the browser
 * replaces by the page of the folder's node (react/apps/file-browser.jsx): the very page the browser reaches by its tiles (every
 * write, sharing, the composer, the Agents tab), so one folder has one node and one page. A folder of any other drive
 * is the page of its address, which the browser lists and writes through this same drive object (web-app-worker
 * lib/addressDrive.ts, drive-writes.js).
 */
const folderPage = (source, drivePath) => {
    // A home that is not the person's own (a level of the account's chain, a home opened by its address): the platform
    // is asked what the person may do there, once, and the page follows its answer.
    const home = /^cloud:\/\/home\/([^/]+)$/.exec(source.id);
    if (home && source.id !== ownDriveId() && typeof source.allowWrites === 'function')
        askHomeReach(source, home[1]);
    return folderPageOf(source.id, drivePath, ownDriveId(), writableOrgDrives());
};
/**
 * Put a file browser pane in a folder of a drive: its drive, its folder, the address it is at (`at`), and the folder
 * open in the explorer's tree. The shell reads the folder again for what it says first (renderFolder).
 */
function paneInFolder(pane, source, drivePath) {
    const at = address(source.id, drivePath);
    Object.assign(pane, { source: source.id, cwd: drivePath, at });
    pane.tree = { ...(pane.tree ?? {}), [source.id + ':' + drivePath]: true };
    folderChecks.delete(at);
}
/** Take `pane` to a folder of a drive: the file browser on that folder's page. */
function showFolderIn(pane, source, drivePath) {
    const tree = { ...(pane.tree ?? {}) };
    replacePane(pane, { ...freshPane(FILE_BROWSER, { source: source.id, cwd: drivePath }), route: folderPage(source, drivePath) });
    pane.tree = tree;
    paneInFolder(pane, source, drivePath);
}
/**
 * Open a folder of a drive in the focused pane (the explorer's double click, its menu, a folder's address in a link,
 * the command surface): the file browser at that folder. A folder is a place the pane moves to, not a document that
 * opens beside it, so it replaces what the pane showed (as the explorer's → moves it). The pane's folder becomes the
 * folder, and the tree shows it open.
 */
function openFolderAt(drivePath, { source = placeOf(focusedPane()).drive } = {}) {
    if (!source)
        return;
    const pane = focusedPane();
    if (!pane)
        return;
    showFolderIn(pane, source, drivePath);
    drawer = null;
    persistUI();
    render();
}
/**
 * A folder changed on its drive (the explorer's watch): the file browser that shows it lists it again, keeping what
 * it holds (a selection, its scroll). A change of the folder's `.view.json` (`view`) is also read again by the shell,
 * which reports a file the browser cannot use (renderFolder). The browser knows a folder by its path
 * (address-paths.js browserPathOf): a folder of the person's own Drive by its path there, one of a managed
 * organisation's home under that organisation's root, any other by the path of its address.
 */
function folderChanged(source, dir, { view = false } = {}) {
    const addr = address(source.id, dir);
    if (view)
        folderChecks.delete(addr);
    dispatchEvent(new CustomEvent('commandagi:folder-changed', { detail: { path: browserPathOf(source.id, dir, ownDriveId(), writableOrgDrives()) } }));
}
/**
 * The file browser says which folder it shows (a folder tile, its breadcrumb, back, its Home): the pane's drive and
 * folder follow, and the explorer lists that folder. The browser moves by node, so only it knows.
 */
function paneAtFolder(paneId, addr) {
    const pane = tabs.map(t => t.panes[paneId]).find(Boolean), at = pane?.kind === FILE_BROWSER && isAddress(addr) ? locate(addr) : null;
    if (!at || pane.at === address(at.source.id, at.path))
        return;
    paneInFolder(pane, at.source, at.path);
    persistUI();
    render();
}
/**
 * A file or a folder moved on its drive: every pane on it follows. A pane that shows the file, or a file under the
 * moved folder, shows it at its path now; a file browser at the moved folder or under it goes to that folder's page.
 */
function fileMoved(source, from, to) {
    const now = p => p === from ? to : typeof p === 'string' && p.startsWith(from + '/') ? to + p.slice(from.length) : null;
    for (const p of tabs.flatMap(t => Object.values(t.panes))) {
        if ((p.source ?? homeDrive()) !== source.id)
            continue;
        const selected = p.kind === 'files' ? now(p.selected) : null;
        if (selected) {
            if (p.editor?.path === p.selected)
                p.editor.path = selected;
            Object.assign(p, { selected, ...(now(p.cwd) ? { cwd: now(p.cwd) } : {}) });
        }
        const folder = p.kind === FILE_BROWSER && p.at ? now(p.cwd ?? '') : null;
        if (folder) {
            p.route = folderPage(source, folder);
            paneInFolder(p, source, folder);
        }
    }
    persistUI();
}
/** The file browser's writes on a drive: the explorer's own writers, by address (drive-writes.js). A share link's page writes nothing. */
const fileBrowserWrites = driveWrites({ locate: addr => locate(addr), readOnly: () => sharing(), moved: fileMoved, wrote: () => { explorerListings.clear(); render(); },
    // The drives a move or a copy may go to: each drive of this page once (not a folder of one opened as a level), the
    // person's own Drive and the home of an organisation the person writes apart (the browser lists those as the platform's Drive).
    drives: () => { const nodes = new Set([ownDriveId(), ...writableOrgDrives()]), all = Object.values(sources).filter(s => s?.id && !nodes.has(s.id)); return all.filter(s => !all.some(o => o !== s && s.id.startsWith(o.id.endsWith('/') ? o.id : o.id + '/'))); } });
/**
 * A world file opens as the world it declares (a simulation is a design, which openDesignFile opens). The file is run
 * first (places.json), so the world view has the world it shows.
 */
async function openWorldFile(drivePath, then, { source }) {
    const addr = address(source.id, drivePath);
    for (let waited = 0; places.json(addr) === undefined && waited < 20000; waited += 50)
        await new Promise(r => setTimeout(r, 50));
    openWorld(addr);
}
/**
 * A design (a `.3d.tsx` that places units or holds a scene: docs/formats.md § a 3D document's units) opens by what its
 * code declares (places.design): one whose document makes no feature and that holds a scene opens in the simulation
 * editor (a field, an ODE, a globe, a scene of bodies); one that places units and holds no scene, in the world view;
 * every other `.3d.tsx` in the 3D app, with the simulation editor an "open with" when it declares a scene or units.
 */
async function openDesignFile(drivePath, then, { source, split, single, line }) {
    const shown = await designPane(drivePath, source);
    if (shown.kind === 'world' && !split)
        return openWorld(shown.world);
    if (shown.editor)
        return openFileAt(drivePath, p => { openWith(p, shown.editor.id); then(p); }, { source, split, editor: shown.editor.id });
    openFileAt(drivePath, then, { source, split, single, line, asRead: true });
}
/** The pane a design at `drivePath` of `source` opens in, by what its code declares (openDesignFile). */
async function designPane(drivePath, source, { strict = false } = {}) {
    const addr = address(source.id, drivePath), read = await places.designAt(addr);
    // `strict` (a link): a design whose file could not be read is not opened, and why is thrown. A read that failed is
    // read again next time (Retry). One whose code fails opens in its editor, which shows the code's problem.
    if (strict && read?.unread) {
        places.forget(addr);
        throw Error(read.error);
    }
    const d = read?.design, plain = !!d && read.features === 0;
    if (plain && d.units.length && !d.scene) {
        places.showDesign(addr);
        return { kind: 'world', source: source.id, cwd: parentOf(drivePath), world: addr };
    }
    return { kind: 'files', source: source.id, cwd: parentOf(drivePath), selected: drivePath, ...(plain && d.scene ? { editor: { path: drivePath, id: 'sim' } } : {}) };
}
/** Open a file named by its address, or by a path of the focused pane's drive (scopeHere). */
function openProjectFile(path, then = () => { }, { split = false, line = null } = {}) {
    const at = isAddress(path) ? locate(path) : null;
    if (at)
        return openFileAt(at.path, then, { source: at.source, split, line });
    const scope = scopeHere(focusedPane());
    return openFileAt(toDrivePath(scope, path), then, { source: scope.drive, split, line });
}
/**
 * The drive an address names: a registered one, a paired host's (`local://<host id>/<mount>`, read through the relay —
 * made when first asked, so a saved layout reopens it), else the home drive.
 */
function sourceFor(id) {
    if (id && sources[id])
        return sources[id];
    return (isAddress(id) ? peerDrive(id) ?? sharedHome(id) : null) ?? sources[homeDrive()];
}
/**
 * Another account's home (an organisation the person is in, a home a folder share opens to this account: docs/sync.md
 * § multiplayer), as a drive: made when first asked. It is read-only until the platform says what the person may do
 * there (askHomeReach); the platform refuses the rest.
 */
function sharedHome(drive) {
    const m = /^cloud:\/\/home\/([^/]+)$/.exec(drive ?? '');
    if (!m)
        return undefined;
    // Not gated on `account.signedIn`: a boot that read no door yet would then fall back to THIS computer's home drive
    // and show its 404 for a folder that lives in the other account's home. The platform is the authority: it answers
    // 401/403 for a home this page may not read, which is the honest answer.
    // What ships is never read from the platform account's cloud Drive: until the page has its shipped drive (boot), a
    // shipped address has no source, and its link waits for one (shellPage `/file`).
    if (drive === SHIPPED_DRIVE)
        return sources[drive] instanceof GlobalDrive ? sources[drive] : undefined;
    const source = sources[drive] ??= new AccountSource(m[1], { name: cloud.names?.[`acct:user:${m[1]}`] ?? m[1], token: pageToken ?? '' });
    // The platform account's drive is what ships (GlobalDrive): read-only here, whatever the platform would answer.
    if (source instanceof AccountSource)
        askHomeReach(source, m[1]);
    return source;
}
/**
 * Ask the platform, once for each home opened, what the signed-in person may do in it, and keep the answer on its
 * drive object (`source.reach`: `{ org: { id, name } | null, write }`). Three routes answer it, each for every caller
 * alike: the organisation's profile (`GET /v1/orgs/<id>`: the person's seat and its role; a viewer writes nothing),
 * the account (`GET /v1/accounts/acct:org:<id>`: 200 for one who manages it, with a seat or without), and the folders
 * shared with the person (`GET /v1/drive/shared-folders`: an `edit` share writes under its folder). Until the answer
 * the home is read-only. A home the person writes takes the drive's writers, and an organisation's then opens on the
 * Drive's own node page (writableOrgs), so its panes are taken there.
 */
function askHomeReach(source, id) {
    if (source.reach !== undefined || !cloud.signedIn || source.write)
        return;
    source.reach = null;
    const headers = pageToken ? { 'x-commandagi-window': pageToken } : {};
    const ask = path => fetch(`/platform/v1/${path}`, { headers, cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null);
    void (async () => {
        const seat = await ask(`orgs/${encodeURIComponent(id)}`);
        const account = seat && seat.role !== 'viewer' ? null : await ask(`accounts/${encodeURIComponent(`acct:org:${id}`)}`);
        const org = seat || account ? { id, name: seat?.org?.name ?? account?.name ?? id } : null;
        // A seat that writes needs no share; an org's viewer may hold folder shares of its own (an approved request for edit).
        const seated = org && (!!account || seat.role !== 'viewer');
        const shares = seated ? [] : (await ask('drive/shared-folders'))?.folders ?? [];
        const here = shares.filter(f => f.address === source.id || String(f.address).startsWith(source.id + '/'));
        const write = seated || here.some(f => f.capability === 'edit');
        if (sources[source.id] !== source)
            return;
        // `shares`: the folders of this home shared with the person, which say why a file here is read-only (readOnlyOf).
        source.reach = { org, write, shares: here, seated: !!seated };
        reachChanged();
        const named = org?.name ?? here[0]?.ownerName;
        const renamed = source.name === id && !!named && named !== id;
        if (renamed)
            source.name = named;
        if (!write) {
            // The home's name came with the answer: the panes that show its id show its name.
            if (renamed)
                render();
            return;
        }
        source.allowWrites();
        if (org)
            for (const p of tabs.flatMap(t => Object.values(t.panes)))
                if (p.kind === FILE_BROWSER && p.source === source.id && p.at && addressOfFilesPage(p.route) === p.at)
                    p.route = folderPage(source, p.cwd ?? '');
        explorerListings.clear();
        render();
    })();
}
/** Who follows what the platform says a person may do in a home (an editor's read-only note: readOnlyOf). */
const reachFollowers = new Set();
const reachChanged = () => { for (const f of reachFollowers) f(); };
/**
 * Why `path` of `source` cannot be written here, in plain words, and the way forward (docs/shares.md § when a file
 * cannot be written) → { reason, actions: [{ id, label, run }] }, or null: it can be written, the page is still asking
 * the platform (askHomeReach), or it is a share link's (its strip says so and offers the copy).
 */
function readOnlyOf(source, path) {
    if (!source || source instanceof ShareSource || !path)
        return null;
    // A home written only through folder shares writes under its `edit` shares alone: a file beside them stays read-only
    // (the platform refuses its write), and says so.
    const at = `${source.id}/${path}`, edits = f => f.capability === 'edit' && at.startsWith(`${f.address}/`);
    const sharesOnly = source instanceof AccountSource && source.reach && !source.reach.seated && !source.reach.shares?.some(edits);
    // A drive of this host that holds its copy of what ships (a developer's checkout in home): the host refuses a write
    // there, so the file is the shipped one it copies, read-only (host.json shippedIn).
    const shipped = hostInfo && source.id.startsWith(`local://${hostInfo.hostId}/`)
        ? (hostInfo.shippedIn?.[source.id.slice(`local://${hostInfo.hostId}/`.length)] ?? []).find(f => path === f.path || path.startsWith(`${f.path}/`))
        : null;
    if (typeof source.write === 'function' && !sharesOnly && !shipped)
        return null;
    const file = path.split('/').pop();
    const mine = ownAccount()?.source ?? null;
    const actions = mine && mine !== source ? [{ id: 'copy', label: l10n('workbench.ui.save-a-copy-to-your-drive', 'Save a copy to your Drive'), run: () => act(() => copyToOwnDrive(source, path))() }] : [];
    if (source instanceof AccountSource) {
        if (cloud.signedIn && !source.reach)
            return null;
        const owner = source.reach?.org?.name ?? source.name ?? source.id;
        const viewed = source.reach?.shares?.find(f => f.capability === 'view' && (`${source.id}/${path}`).startsWith(`${f.address}/`));
        // Signed in, the person asks the owner for edit: on the folder shared to view, else on the file's folder.
        const asked = cloud.signedIn ? editAsks.openFor(`${source.id}/${path}`) : null;
        if (asked)
            return { reason: l10n('workbench.ui.read-only-asked', 'You asked {owner} for edit on {folder}. {file} opens for editing here when they approve.', { owner, file, folder: asked.name }), actions: [...actions, { id: 'withdraw', label: l10n('workbench.ui.edit-request-take-back', 'Take back'), run: () => act(() => editAsks.withdraw(asked.id))() }] };
        if (cloud.signedIn) {
            const target = viewed?.address ?? address(source.id, parentOf(path) || path);
            actions.push({ id: 'ask', label: l10n('workbench.ui.ask-for-edit', 'Ask for edit'), run: () => act(() => askForEdit(target, owner))() });
        }
        const reason = !cloud.signedIn
            ? l10n('workbench.ui.read-only-signed-out', '{file} is in {owner}\'s Drive. Sign in to save a copy you can change.', { file, owner })
            : viewed
                ? l10n('workbench.ui.read-only-shared-to-view', '{owner} shared {folder} with you to view, so {file} cannot be changed here. Ask {owner} to share it with you to edit.', { owner, file, folder: viewed.address.split('/').pop() })
                : l10n('workbench.ui.read-only-other-home', '{file} is in {owner}\'s Drive, which you may read but not change. Ask {owner} to share its folder with you to edit.', { owner, file });
        return { reason, actions };
    }
    if (shipped || isShipped(address(source.id, path)))
        return { reason: l10n('workbench.ui.read-only-shipped', '{file} ships with CommandAGI and cannot be changed.', { file }), actions };
    return { reason: l10n('workbench.ui.read-only-drive', '{file} is on {drive}, which this page cannot write.', { file, drive: source.name ?? source.id }), actions };
}
/**
 * The requests for edit of this page and to this person (edit-requests.js). An approval takes the share up at once: the
 * home is asked again what the person may do there (askHomeReach), its drive takes its writers, and an editor open on
 * one of its files mounts again with them (registry.js liveId), so the file writes without a reload.
 */
const editAsks = editRequests({
    fetch: (url, init = {}) => fetch(url, { ...init, headers: { ...(init.headers ?? {}), ...(pageToken ? { 'x-commandagi-window': pageToken } : {}) } }),
    visible: () => document.visibilityState === 'visible',
    onChange: () => reachChanged(),
    onApproved: r => {
        const source = sources[`cloud://home/${r.owner.id}`];
        if (source instanceof AccountSource && !source.write) {
            source.reach = undefined;
            askHomeReach(source, r.owner.id);
        }
        toast(l10n('workbench.ui.edit-request-approved-for-you', '{owner} gave you edit on {name}: it writes here now', { owner: r.owner.name, name: r.name }));
    },
    onDecided: r => { if (r.status === 'declined')
        toast(l10n('workbench.ui.edit-request-declined-for-you', '{owner} did not give you edit on {name}', { owner: r.owner.name, name: r.name })); },
    onAsked: r => editRequestNotice(r, { review: x => openEditRequests(x.id) }),
    onWaiting: list => editRequestsWaitingNotice(list, { review: x => openEditRequests(x?.id ?? null) }),
});
/** Ask the owner of `target` (a folder or file address) for edit, with the person's optional words. */
async function askForEdit(target, owner) {
    const message = await promptDialog({
        title: l10n('workbench.ui.ask-for-edit-title', 'Ask {owner} for edit', { owner }),
        body: l10n('workbench.ui.ask-for-edit-body', '{owner} is told and can share {folder} with you to edit. Add a message if you like.', { owner, folder: nameOf(target) }),
        placeholder: l10n('workbench.ui.ask-for-edit-placeholder', 'Why you would like to edit it (optional)'),
        confirmLabel: l10n('workbench.ui.ask-for-edit-send', 'Ask'),
        required: false,
    });
    if (message === null)
        return;
    await editAsks.ask(target, message);
    toast(l10n('workbench.ui.asked-for-edit', 'Asked {owner} for edit on {folder}', { owner, folder: nameOf(target) }));
}
/** The sheet of requests for edit (`/app/edit-requests[?id=<id>]`: a notification's link names one). */
function openEditRequests(id = null) {
    editRequestsSheetId = id ?? null;
    const handle = openSheet({ id: 'edit-requests', title: l10n('workbench.ui.edit-requests', 'Requests for edit'), render: (body, sheet) => renderEditRequestsSheet(body, sheet, { store: editAsks, id, toast, open: r => { const at = locate(r.address); if (r.kind === 'folder' && at) openFolderAt(at.path, { source: at.source }); else openProjectFile(r.address); } }) });
    handle.onClose(() => { editRequestsSheetId = null; });
    return handle;
}
/** The most a copy to the person's Drive takes: the file's folder, as files and bytes. */
const COPY_FILES_MAX = 500, COPY_BYTES_MAX = 256 * 1024 * 1024;
/**
 * A copy of the file's folder in the person's own Drive, at the same path (else `<folder> 2` …: nothing is
 * overwritten), and the copy opened in a pane. The folder goes whole so the refs among its files still resolve; its
 * `runs/` stay with the original (a run is of the file it ran). A file at the root of its drive goes alone.
 */
async function copyToOwnDrive(source, path) {
    const mine = ownAccount()?.source;
    if (!mine)
        throw Error(l10n('workbench.ui.sign-in-to-save-a-copy', 'Sign in to save a copy to your Drive'));
    const dir = parentOf(path);
    const paths = dir ? (await walk(source, dir, COPY_FILES_MAX + 1)).filter(p => !`/${p.slice(dir.length)}/`.includes('/runs/')) : [path];
    if (!paths.includes(path))
        paths.push(path);
    if (paths.length > COPY_FILES_MAX)
        throw Error(l10n('workbench.ui.folder-too-big-to-copy', '{folder} holds more than {count} files: copy it from the file browser', { folder: dir, count: COPY_FILES_MAX }));
    let to = dir;
    for (let n = 2; to && (await walk(mine, to, 1).catch(() => [])).length; n++)
        to = `${dir} ${n}`;
    const at = p => (dir ? `${to}${p.slice(dir.length)}` : p);
    let bytes = 0;
    const read = [];
    for (const p of paths) {
        const r = await source.read(p);
        bytes += r.bytes.byteLength;
        if (bytes > COPY_BYTES_MAX)
            throw Error(l10n('workbench.ui.folder-too-big-to-copy-bytes', '{folder} is more than {size} MB: copy it from the file browser', { folder: dir, size: COPY_BYTES_MAX / 1024 / 1024 }));
        read.push([p, r.bytes]);
    }
    for (const [p, b] of read)
        await mine.write(at(p), b, { expect: null });
    explorerListings.clear();
    toast(l10n('workbench.ui.saved-a-copy-to-path', 'Saved a copy to {path} in your Drive: edits there are yours', { path: at(path) }));
    openProjectFile(address(mine.id, at(path)));
}
/**
 * A share can change while the page is open (a `view` share made `edit`). Each home this page reads and may not write is
 * asked again when the person comes back to the page; one it writes keeps its writers (a share taken back is refused
 * by the platform at the next write).
 */
addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible')
        return;
    if (cloud.signedIn)
        editAsks.shown();
    for (const source of Object.values(sources))
        if (source instanceof AccountSource && source.reach && !source.reach.write && !source.write) {
            source.reach = undefined;
            askHomeReach(source, source.id.slice('cloud://home/'.length));
        }
});
/** A paired host's home drive in a files pane beside the focused one; `path` selects (opens) one of its files. */
function openPeerFiles(host, path = null, mount = 'home') {
    const tab = activeTab(), source = sourceFor(`local://${host}/${mount}`);
    source.index = null;
    const pid = 'p' + paneSeq++;
    tab.root = splitPane(tab.root, tab.focus, 'x', pid, nextSplitId);
    delete tab.zoom;
    tab.panes[pid] = { kind: 'files', source: source.id, cwd: path ? parentOf(path) : '', ...(path ? { selected: path } : {}) };
    tab.focus = pid;
    drawer = null;
    render();
}
/** A pane connected to the terminal session `session`, split beside the focused one; a pane already connected to it takes the focus. */
/** A pane connected to a terminal session ({ session, host? }: a paired host's through the relay), split beside the focused one. */
function openTerminalPane({ session, host = null }) {
    const tab = activeTab(), there = Object.entries(tab.panes).find(([, p]) => p.kind === 'terminal' && p.viewerState?.['app:terminal']?.session === session && (p.viewerState['app:terminal'].host ?? null) === host);
    if (there)
        tab.focus = there[0];
    else {
        const pid = 'p' + paneSeq++;
        tab.root = splitPane(tab.root, tab.focus, 'x', pid, nextSplitId);
        delete tab.zoom;
        tab.panes[pid] = { kind: 'terminal', ...placeFrom(tab.panes[tab.focus]), viewerState: { 'app:terminal': { session, ...(host ? { host } : {}) } } };
        tab.focus = pid;
    }
    drawer = null;
    render();
}
/** "open in this pane" (explorer context menu): replace what the focused pane shows. */
function openHere(drivePath, then = () => { }, { source = placeOf(focusedPane()).drive } = {}) {
    if (isDashboardPath(drivePath))
        return void act(() => openDashboardFile(drivePath, source))();
    if (opensAsWorld(drivePath))
        return void openWorld(address(source.id, drivePath));
    if (opensAsDefinition(drivePath))
        return void openDefinition(address(source.id, drivePath));
    const pane = activeTab().panes[activeTab().focus];
    replacePane(pane, { kind: 'files', source: source.id, cwd: parentOf(drivePath), selected: drivePath });
    then(pane);
    drawer = null;
    render();
}
/** A design in code the semantic diff reads (a 3D document, a circuit, a flow, a system, requirements, an interface). */
const DESIGN_CODE = /\.(?:3d|sch|pcb|flow|system|req|interface)\.(?:[jt]sx|py|rs)$/i;
/**
 * The files a commit's diff text names (git show's patch), each `added`, `removed` or `changed`: read from its `--- a/`
 * and `+++ b/` lines, which name a path whole (git ends one that holds a space with a tab).
 */
function commitFiles(text) {
    const out = [];
    let from = null, header = false;
    for (const line of String(text ?? '').split('\n')) {
        // Only a file's header names it: a changed line of its text can start with "--- " too.
        if (line.startsWith('diff '))
            header = true;
        else if (line.startsWith('@@'))
            header = false;
        if (!header)
            continue;
        if (line.startsWith('--- '))
            from = line.slice(4).replace(/\t$/, '');
        else if (line.startsWith('+++ ') && from !== null) {
            const to = line.slice(4).replace(/\t$/, '');
            const file = (to === '/dev/null' ? from : to).replace(/^[ab]\//, '');
            if (!out.some(f => f.path === file))
                out.push({ path: file, how: from === '/dev/null' ? 'added' : to === '/dev/null' ? 'removed' : 'changed' });
            from = null;
        }
    }
    return out;
}
/**
 * The state a VM clone's own row stopped in, for the git tab whose doors refuse it: the error that stopped its last
 * sync (a conflict, an edit kept, a force-push), that a sync holds it now, that it is pull-only, or when it last finished. A clone that
 * never synced says nothing here (docs/namespace.md § git).
 */
function cloneStateLine(m) {
    if (!m)
        return null;
    if (m.status === 'error' && m.syncError)
        return h('p', { class: 'event error' }, m.syncError);
    if (m.status === 'cloning' || m.status === 'syncing')
        return h('p', { class: 'muted' }, l10n('workbench.ui.the-clone-is-syncing-now', 'The clone is syncing now'));
    // A done sync's note (a file it left out of the Drive) is said beside its state, not as an error.
    if (m.status === 'ready' && m.syncError)
        return h('p', { class: 'muted' }, m.syncError);
    const synced = m.lastSyncAt ? l10n('workbench.ui.clone-last-synced-when', 'Last synced {when}', { when: ago(m.lastSyncAt) }) : null;
    // A clone with no credential that pushes keeps the Drive's edits in the Drive and only takes upstream's: a state, said once, not an error.
    if (m.pullOnly)
        return h('p', { class: 'muted' }, [l10n('workbench.ui.clone-pull-only-no-push-credential', 'Pull-only: no push credential'), synced].filter(Boolean).join(' · '));
    return synced ? h('p', { class: 'muted' }, synced) : null;
}
/**
 * Git tab: the repository the focused pane's folder is in, on the drive the folder is on. On a folder of this computer
 * the host runs git there; on a folder of a cloud home the platform runs it on the account's files (`source.git`,
 * packages/runtime/adapters/files.js: the same operations and answers). Status, diffs, checkpoints, commits, branches,
 * merges, discards, a commit of the history checked out, and remotes: fetch, pull and push on the person's click; a
 * fork in a cloud home. A drive inside a repository that starts above it shows that, and offers nothing; a clone synced
 * on a VM offers its re-clone.
 */
/** What each folder's last answer said: in a repository or not, by drive and folder. */
const gitFolders = new Map();
const GIT_FOLDER_FRESH_MS = 30000;
const gitFolderKey = (d, folder) => `${d.id}\n${folder ?? ''}`;
const inRepository = st => !!(st.repo || st.outside || st.vm);
/** Whether the pane shows a file in the code editor (or starts one there). */
function paneShowsCode(pane) {
    const file = pane?.kind === 'files' ? pane.selected : null;
    return (file ? paneEditor(pane, file) ?? editorsFor(file)[0]?.id : pane?.kind === 'untitled' ? pane.untitled?.editor : null) === 'code';
}
/**
 * Whether the left rail offers the git tab (owner, 2026-11-18; docs/regions.md § the rails): in developer mode and for
 * a code pane always, otherwise when the focused pane's folder is in a repository. The folder's answer comes from the
 * drive's git status and is kept briefly, so moving between panes asks once; `changed` runs when an answer differs.
 */
function gitTabWanted(pane, changed) {
    if (developerMode() || paneShowsCode(pane))
        return true;
    if (!pane)
        return false;
    const { drive: d, cwd: folder } = placeOf(pane);
    if (typeof d?.git !== 'function')
        return false;
    const key = gitFolderKey(d, folder), known = gitFolders.get(key);
    if (known && Date.now() - known.at < GIT_FOLDER_FRESH_MS)
        return known.in;
    const entry = { at: Date.now(), in: known?.in ?? false };
    gitFolders.set(key, entry);
    d.git('GET', 'status', { folder }).then(r => r.json()).then(inRepository, e => e.clone === 'vm' ? true : entry.in).then(now => { if (now === entry.in)
        return; entry.in = now; changed(); });
    return entry.in;
}
async function renderGit(panel) {
    const pane = focusedPane(), { drive: d, cwd: folder } = placeOf(pane);
    const say = (title, text, ...more) => void panel.append(h('div', { class: 'empty' }, h('h2', {}, title), h('p', {}, text), ...more));
    if (typeof d?.git !== 'function') {
        const id = d?.id ?? '';
        if (id.startsWith('share://'))
            return say(l10n('workbench.ui.a-shared-link', 'A shared link'), l10n('workbench.ui.a-share-link-is-read-only', 'A share link is read-only. Its files have no history of their own.'));
        if (id === SHIPPED_DRIVE)
            return say(l10n('workbench.ui.files-that-ship-with-commandagi', 'Files that ship with CommandAGI'), l10n('workbench.ui.these-files-are-read-only-copy', 'These files are read-only. Copy them into your files to keep their history.'));
        if (id.startsWith('browser://'))
            return say(l10n('workbench.ui.files-in-this-browser', 'Files in this browser'), l10n('workbench.ui.files-kept-in-this-browser-have', 'Files kept in this browser have no git. Sign in to keep files in your account, or open CommandAGI on your computer.'));
        return say(l10n('workbench.ui.git-runs-on-that-computer', 'git runs on that computer'), l10n('workbench.ui.the-files-of-another-computer-have', 'The files of another computer have their history on that computer.'));
    }
    const where = [d.name, folder].filter(Boolean).join('/');
    const call = (method, op, opts = {}) => d.git(method, op, { folder, ...opts });
    const seq = renderSeq, st = await call('GET', 'status').then(r => r.json(), e => { if (e.clone === 'vm')
        return { vm: e.message, clone: e.cloneState };
    throw e; });
    gitFolders.set(gitFolderKey(d, folder), { at: Date.now(), in: inRepository(st) });
    if (seq !== renderSeq)
        return;
    // A clone synced on a VM: its history is the `.git` its sync writes, which no git door here reads. The tab says
    // the state its last sync stopped in — a conflict or a kept edit is named only in the clone's error — and offers
    // the person's one act on it, a re-clone of its branch over the folder (docs/namespace.md § git, clones).
    if (st.vm)
        return say(l10n('workbench.ui.a-clone-synced-on-a-vm', 'A clone synced on a VM'), st.vm, cloneStateLine(st.clone), h('p', {}, button(l10n('workbench.ui.re-clone-from-its-remote', 'Re-clone from its remote…'), act(async () => {
            if (!await confirmDialog({ title: l10n('workbench.ui.re-clone-value', 'Re-clone {value}?', { value: where || d.name }), body: l10n('workbench.ui.the-remote-s-branch-replaces-the', 'The remote\'s branch replaces the files of this folder. A file that only this folder has goes to the Trash. Nothing is pushed.'), confirmLabel: l10n('workbench.ui.re-clone', 'Re-clone'), danger: true }))
                return;
            await call('POST', 'reclone', { body: {} });
            toast(l10n('workbench.ui.the-re-clone-is-queued-the-clone', 'The re-clone is queued. The clone says when it is done.'));
        }), { class: 'quiet' })));
    // A drive inside a repository that starts above it: the drive does not change that repository, so nothing is offered.
    if (!st.repo && st.outside)
        return say(l10n('workbench.ui.a-repository-above-this-drive', 'A repository above this drive'), l10n('workbench.ui.value-is-in-a-git-repository-that', '{value} is in a git repository that starts above this drive. This drive does not change that repository. Use git where the repository starts.', { value: where || d.name }));
    if (!st.repo)
        return say(l10n('workbench.ui.not-a-git-repository', 'Not a git repository'), l10n('workbench.ui.value-has-no-history-yet-start', '{value} has no history yet. Start one to keep checkpoints, branches and diffs of its files.', { value: where || d.name }), h('p', {}, button(l10n('workbench.ui.start-a-repository-here', 'Start a repository here'), act(async () => { await call('POST', 'init'); toast(l10n('workbench.ui.repository-started', 'Repository started')); render(); }), { class: 'primary' })));
    // The repository's paths are its own (relative to its top folder): a file opens at its place in the drive.
    const drivePathOf = f => st.top ? joinPath(st.top, f) : cleanPath(f);
    const refresh = () => { if (dock.tab === 'git')
        render(); };
    const diffBox = h('pre', { class: 'source-code selectable git-diff', hidden: true });
    const show = async (query, empty) => { diffBox.hidden = false; const text = await (await call('GET', 'diff', { query })).text(); diffBox.textContent = text || empty; return text; };
    // A design's change in its own terms, beside the text diff: what the edit does to the bodies, the mass and the faces
    // of a 3D document, or to the parts, nets and copper of a circuit (docs/engineering.md § what changed). Where the files
    // are builds both versions (the last commit and the file now): this computer's host, or the platform for a folder of
    // the account's Drive; a drive with neither says nothing here.
    const designBox = h('div', { class: 'git-design-diff', hidden: true });
    let asked = 0;
    const designDiff = async f => {
        const n = ++asked;
        if (f.untracked || !DESIGN_CODE.test(f.path) || typeof d.designDiff !== 'function') {
            designBox.hidden = true;
            return;
        }
        designBox.hidden = false;
        designBox.replaceChildren(h('div', { class: 'nav-label' }, l10n('workbench.ui.what-the-change-does', 'What the change does')), h('div', { class: 'muted git-design-item' }, l10n('workbench.ui.building-both-versions', 'Building both versions…')));
        try {
            const r = await d.designDiff(drivePathOf(f.path));
            if (n !== asked)
                return;
            designBox.replaceChildren(h('div', { class: 'nav-label' }, l10n('workbench.ui.what-the-change-does', 'What the change does')), h('div', { class: 'git-design-headline', 'data-design-diff': r.kind }, diffHeadline(r.diff)), ...diffItems(r.diff).map(i => h('div', { class: 'git-design-item', 'data-kind': i.kind }, i.text)));
        }
        catch (e) {
            if (n === asked)
                designBox.replaceChildren(h('div', { class: 'nav-label' }, l10n('workbench.ui.what-the-change-does', 'What the change does')), h('div', { class: 'muted git-design-item', role: 'status' }, l10n('workbench.ui.the-two-versions-could-not-be-compared', 'The two versions could not be compared: {message}', { message: e.message })));
        }
    };
    // A commit of the history: what it does to each design it touched, the commit against its first parent. The
    // files are the ones its diff names (`text`); a design the commit added or removed has no other version to compare.
    const commitDesigns = async (c, text, n) => {
        const files = commitFiles(text).filter(f => DESIGN_CODE.test(f.path));
        if (!files.length || typeof d.designDiff !== 'function' || n !== asked)
            return;
        const said = (f, ...body) => h('div', { class: 'git-design-file', 'data-path': f.path, 'data-how': f.how }, h('div', { class: 'git-design-path' }, f.path), ...body);
        const sections = files.map(f => said(f, h('div', { class: 'muted git-design-item' }, f.how === 'added'
            ? l10n('workbench.ui.added-in-this-commit-no-version-before', 'Added in this commit: there is no version before it to compare')
            : f.how === 'removed'
                ? l10n('workbench.ui.removed-in-this-commit', 'Removed in this commit')
                : l10n('workbench.ui.building-both-versions', 'Building both versions…'))));
        designBox.hidden = false;
        designBox.replaceChildren(h('div', { class: 'nav-label' }, l10n('workbench.ui.what-commit-hash-does', 'What commit {hash} does', { hash: c.hash.slice(0, 7) })), ...sections);
        for (const [i, f] of files.entries()) {
            if (f.how !== 'changed')
                continue;
            try {
                const r = await d.designDiff(drivePathOf(f.path), { from: `${c.hash}~1`, to: c.hash });
                if (n !== asked)
                    return;
                sections[i].replaceWith(sections[i] = said(f, h('div', { class: 'git-design-headline', 'data-design-diff': r.kind }, diffHeadline(r.diff)), ...diffItems(r.diff).map(x => h('div', { class: 'git-design-item', 'data-kind': x.kind }, x.text))));
            }
            catch (e) {
                if (n !== asked)
                    return;
                sections[i].replaceWith(sections[i] = said(f, h('div', { class: 'muted git-design-item', role: 'status' }, l10n('workbench.ui.the-two-versions-could-not-be-compared', 'The two versions could not be compared: {message}', { message: e.message }))));
            }
        }
    };
    const discard = f => act(async () => {
        if (!await confirmDialog({ title: l10n('workbench.ui.discard-changes', 'Discard changes'), body: f.untracked ? l10n('workbench.ui.path-is-a-new-file-it', '{path} is a new file: it is deleted.', { path: f.path }) : l10n('workbench.ui.path-goes-back-to-the-last', '{path} goes back to the last commit.', { path: f.path }), confirmLabel: l10n('workbench.ui.discard', 'Discard'), danger: true }))
            return;
        await call('POST', 'restore', { body: { paths: [f.path] } });
        refresh();
    });
    const row = f => h('div', { class: 'git-row' }, button([h('span', { class: 'git-flag' }, f.untracked ? 'U' : (f.staged ? f.index : f.worktree).trim() || '·'), h('span', { class: 'dock-tab-label' }, f.path)], act(() => { void designDiff(f); return show(f.staged ? { path: f.path, staged: '1' } : { path: f.path }, f.untracked ? l10n('workbench.ui.new-file', '(new file)') : l10n('workbench.ui.no-text-changes', '(no text changes)')); }), { class: 'tree-row', title: l10n('workbench.ui.show-diff', 'Show diff') }), st.staging ? button(f.staged ? '−' : '+', act(async () => { await call('POST', f.staged ? 'unstage' : 'stage', { body: { paths: [f.path] } }); refresh(); }), { class: 'quiet', title: f.staged ? l10n('workbench.ui.unstage', 'Unstage') : l10n('workbench.ui.stage', 'Stage') }) : null, f.staged ? null : button('↺', discard(f), { class: 'quiet', title: l10n('workbench.ui.discard-changes', 'Discard changes') }), button('↗', () => openFileAt(drivePathOf(f.path), () => { }, { source: d }), { class: 'quiet', title: l10n('workbench.ui.open-file', 'Open file') }));
    const staged = st.files.filter(f => f.staged), changed = st.files.filter(f => !f.staged);
    // Where there is no staging area, a commit takes every change.
    const ready = st.staging ? staged.length : st.files.length;
    const message = h('textarea', { class: 'git-message', placeholder: l10n('workbench.ui.commit-message', 'Commit message'), rows: 2 });
    const commit = button(l10n('workbench.ui.commit', 'Commit'), act(async () => { await call('POST', 'commit', { body: { message: message.value } }); message.value = ''; toast(l10n('workbench.ui.committed', 'Committed')); refresh(); }), { class: 'primary', disabled: !ready });
    const checkpoint = button(l10n('workbench.ui.checkpoint', 'Checkpoint'), act(async () => { await call('POST', 'checkpoint', { body: { message: message.value } }); message.value = ''; toast(l10n('workbench.ui.checkpoint-made', 'Checkpoint made')); refresh(); }), { class: 'quiet', disabled: !st.files.length, title: l10n('workbench.ui.commit-every-change-now', 'Commit every change now') });
    const [log, { branches }, { remotes }, { accounts }] = await Promise.all([call('GET', 'log').then(r => r.json()), call('GET', 'branches').then(r => r.json()), call('GET', 'remotes').then(r => r.json(), () => ({ remotes: [] })),
        // The service accounts of the secret store a remote may name, by name (never a value); none where the drive has no such list.
        call('GET', 'accounts').then(r => r.json(), () => ({ accounts: [] }))]);
    if (seq !== renderSeq)
        return;
    // A refusal that names files says which: a file in the way, a change a checkout would lose.
    const gitAct = fn => async () => { try {
        await fn();
    }
    catch (e) {
        toast(e?.paths?.length ? `${e.message}: ${e.paths.join(', ')}` : e, true);
    } };
    // A conflict opens the two versions side by side: this branch's file and the other side's, both read from their commits
    // (nothing was changed; both are files, as the conflict copies of a sync are).
    const conflictBox = h('div', { class: 'git-conflict', hidden: true, 'data-git-conflict': '' });
    const conflictView = async (r, name) => {
        conflictBox.hidden = false;
        conflictBox.replaceChildren(h('div', { class: 'nav-label' }, l10n('workbench.ui.the-two-versions', 'The two versions')));
        const version = async (path, rev) => {
            try {
                return await (await call('GET', 'show', { query: { path, rev } })).text();
            }
            catch {
                return null;
            }
        };
        for (const path of r.paths ?? []) {
            const [ours, theirs] = await Promise.all([version(path, 'HEAD'), version(path, name)]);
            const side = (title, text) => h('div', { class: 'git-conflict-side' }, h('div', { class: 'muted' }, title), h('pre', { class: 'source-code selectable' }, text ?? l10n('workbench.ui.the-file-is-not-in-this-version', '(the file is not in this version)')));
            conflictBox.append(h('div', { class: 'git-conflict-file', 'data-path': path }, h('div', { class: 'dock-tab-label' }, path),
                h('div', { class: 'git-conflict-sides' }, side(l10n('workbench.ui.this-branch-name', 'This branch · {name}', { name: st.branch ?? String(st.head ?? '').slice(0, 7) }), ours), side(name, theirs))));
        }
    };
    /** → whether the merge met a conflict (then nothing changed, and the tab stays as it is with the two versions shown). */
    const conflictToast = (r, name) => {
        if (r.conflict) {
            void conflictView(r, name);
            toast(l10n('workbench.ui.merging-name-conflicts-in-paths-nothing', 'Merging {name} conflicts in {paths}. Nothing was changed.', { name, paths: (r.paths ?? []).join(', ') }), true);
            return true;
        }
        toast(r.upToDate ? l10n('workbench.ui.already-up-to-date-with-name', 'Already up to date with {name}.', { name }) : l10n('workbench.ui.merged-name', 'Merged {name}.', { name }));
        return false;
    };
    const remoteRow = r => h('div', { class: 'git-row git-remote', 'data-remote': r.name },
        h('span', { class: 'git-flag' }, '⇅'),
        h('span', { class: 'dock-tab-label', title: [r.url, r.account].filter(Boolean).join(' · ') }, r.name),
        button(l10n('workbench.ui.fetch', 'Fetch'), gitAct(async () => {
            const f = await (await call('POST', 'fetch', { body: { remote: r.name } })).json();
            toast(l10n('workbench.ui.fetched-name-count-branches', 'Fetched {name}: {count} branches.', { name: r.name, count: f.branches.length }));
            refresh();
        }), { class: 'quiet', title: l10n('workbench.ui.fetch-the-remote-s-branches', 'Fetch the remote\'s branches; no branch here moves') }),
        button(l10n('workbench.ui.pull', 'Pull'), gitAct(async () => {
            if (!conflictToast(await (await call('POST', 'pull', { body: { remote: r.name } })).json(), `${r.name}/${st.branch ?? ''}`))
                refresh();
        }), { class: 'quiet', title: l10n('workbench.ui.fetch-and-merge-into-this-branch', 'Fetch, then merge the remote\'s branch into this branch'), disabled: !st.branch }),
        button(l10n('workbench.ui.push', 'Push'), gitAct(async () => {
            const p = await (await call('POST', 'push', { body: { remote: r.name } })).json();
            toast(l10n('workbench.ui.pushed-branch-to-name', 'Pushed {branch} to {name}.', { branch: p.branch, name: r.name }));
            refresh();
        }), { class: 'quiet', title: l10n('workbench.ui.push-this-branch-to-the-remote', 'Push this branch to the same name on the remote'), disabled: !st.branch }),
        button('×', gitAct(async () => {
            if (!await confirmDialog({ title: l10n('workbench.ui.remove-remote', 'Remove remote'), body: l10n('workbench.ui.name-is-no-longer-a-remote-of', '{name} is no longer a remote of this repository. Its commits stay where they are.', { name: r.name }), confirmLabel: l10n('workbench.ui.remove', 'Remove'), danger: true }))
                return;
            await call('POST', 'remote/remove', { body: { name: r.name } });
            refresh();
        }), { class: 'quiet', title: l10n('workbench.ui.remove-remote', 'Remove remote') }));
    const checkoutCommit = c => e => {
        e.stopPropagation();
        void gitAct(async () => {
            await call('POST', 'checkout', { body: { rev: c.hash } });
            toast(l10n('workbench.ui.checked-out-hash-a-commit-made', 'Checked out {hash}. A commit made now is on no branch until you make one.', { hash: c.hash.slice(0, 7) }));
            refresh();
        })();
    };
    const cloudHome = String(d.id ?? '').startsWith('cloud://home/');
    const others = branches.filter(b => !b.current);
    const each = (list, run) => list.map(b => ({ label: b.name, glyph: '', run: act(() => run(b.name)) }));
    const branchMenu = anchor => openMenu(anchor, [
        { label: l10n('workbench.ui.new-branch', 'New branch…'), glyph: '', run: () => openOperation(paneAt(), createBranchOperation, gitOpContext(pane), { messages: GIT_MESSAGES, onDone: refresh }).catch(e => toast(e, true)) },
        ...(others.length ? [
            { label: l10n('workbench.ui.switch-to', 'Switch to'), glyph: '', items: () => each(others, async (name) => { await call('POST', 'switch', { body: { name } }); refresh(); }) },
            { label: l10n('workbench.ui.merge-into-this-branch', 'Merge into this branch'), glyph: '', items: () => each(others, async (name) => {
                    if (!conflictToast(await (await call('POST', 'merge', { body: { from: name } })).json(), name))
                        refresh();
                }) },
            { label: l10n('workbench.ui.delete-a-merged-branch', 'Delete a merged branch'), glyph: '', items: () => each(others, async (name) => { await call('POST', 'branch/delete', { body: { name } }); refresh(); }) },
        ] : []),
    ]);
    const label = [st.branch ?? l10n('workbench.ui.detached-at-hash', 'Detached at {hash}', { hash: String(st.head ?? '').slice(0, 7) }), st.ahead ? ` · ${l10n('workbench.ui.count-ahead', '{count} ahead', { count: st.ahead })}` : '', st.behind ? ` · ${l10n('workbench.ui.count-behind', '{count} behind', { count: st.behind })}` : ''].join('');
    panel.append(h('div', { class: 'nav-label', title: [d.name, st.top].filter(Boolean).join('/') }, button(`${label} ▾`, e => branchMenu(e.currentTarget), { class: 'quiet', title: l10n('workbench.ui.branches', 'Branches') }),
            // On no branch, a commit made now is on none: the branch is offered while it can still be made (it keeps the files as they are).
            ...(st.branch ? [] : [button(l10n('workbench.ui.make-a-branch-here', 'Make a branch here'), () => openOperation(paneAt(), createBranchOperation, gitOpContext(pane), { messages: GIT_MESSAGES, onDone: refresh }).catch(e => toast(e, true)), { class: 'quiet', 'data-make-branch': '' })]), checkpoint),
        h('div', { class: 'git-commit' }, message, commit),
        ...(st.staging ? [h('div', { class: 'nav-label' }, l10n('workbench.ui.staged-length', 'Staged · {length}', { length: staged.length })), ...staged.map(row)] : []),
        h('div', { class: 'nav-label' }, l10n('workbench.ui.changes-length', 'Changes · {length}', { length: changed.length }), st.staging && changed.length ? button(l10n('workbench.ui.stage-all', 'Stage all'), act(async () => { await call('POST', 'stage', { body: { paths: changed.map(f => f.path) } }); refresh(); }), { class: 'quiet' }) : null), ...changed.map(row),
        designBox,
        diffBox,
        conflictBox,
        h('div', { class: 'nav-label' }, l10n('workbench.ui.remotes-length', 'Remotes · {length}', { length: remotes.length }),
            button(l10n('workbench.ui.add-remote', 'Add remote…'), () => openOperation(paneAt(), addRemoteOperation, gitOpContext(pane), { messages: GIT_MESSAGES, pick: { gitAccount: { options: () => (accounts ?? []).map(a => ({ value: a, label: a })) } }, onDone: refresh }).catch(e => toast(e, true)), { class: 'quiet' }),
            // A fork is a repository the cloud makes: a folder of a computer pushes to a remote instead.
            cloudHome ? button(l10n('workbench.ui.fork-repository', 'Fork…'), () => openOperation(paneAt(), forkRepositoryOperation, gitOpContext(pane), { messages: GIT_MESSAGES, onDone: r => { toast(l10n('workbench.ui.forked-into-to', 'Forked into {to}.', { to: r.fork })); refresh(); } }).catch(e => toast(e, true)), { class: 'quiet' }) : null),
        ...remotes.map(remoteRow),
        h('div', { class: 'nav-label' }, l10n('workbench.ui.history', 'History')), ...log.slice(0, 20).map(c => h('div', { class: 'git-log selectable' + (c.hash === st.head && !st.branch ? ' current' : ''), title: `${c.hash}\n${c.author} · ${c.date}`, onClick: act(async () => { const n = ++asked; designBox.hidden = true; await commitDesigns(c, await show({ commit: c.hash }, l10n('workbench.ui.no-changes', '(no changes)')), n); }) }, button('↶', checkoutCommit(c), { class: 'quiet git-checkout', title: l10n('workbench.ui.check-out-this-commit', 'Check out this commit') }), h('span', { class: 'search-line' }, c.hash.slice(0, 7)), ' ', c.subject)));
}
/**
 * A phone's drawer and sheet follow the finger, pixel by pixel, to close (docs/regions.md § the phone): a drag toward
 * the left on the drawer or the scrim pushes the drawer out; a drag down on the sheet's grabber, header, tab strip or the
 * scrim pushes the sheet down. Letting go settles by position and speed. Nothing opens by a gesture: the screen's left
 * edge is the OS's back (iOS's swipe in the phone app's web view), and ☰ and ◨ in the bar open them.
 */
function dragDrawers(shell, { left, right, scrim, current, set }) {
    const SETTLE = 180;
    let g = null;
    const el = which => which === 'left' ? left : right;
    // The drawer moves toward the inline start (left, or right on a right-to-left page: `g.dir`), the sheet down. Both
    // are measured along their own axis, toward shut negative for the drawer; `g.w` is how far each goes to be shut.
    const offset = d => g.which === 'left' ? Math.max(-g.w, Math.min(0, d)) : Math.max(0, Math.min(g.w, d));
    const place = x => {
        const d = el(g.which);
        d.style.transition = scrim.style.transition = 'none';
        d.style.transform = g.which === 'left' ? `translateX(${x * g.dir}px)` : `translateY(${x}px)`; // i18n-ignore: a CSS value
        // The scrim is the uncovered part of the screen: it follows the drawer's edge as it moves, and fades.
        if (g.which === 'left')
            scrim.style.insetInlineStart = `${Math.max(0, g.w + x)}px`;
        else
            scrim.style.bottom = `${Math.max(0, g.w - x)}px`;
        scrim.style.opacity = String(1 - Math.abs(x) / g.w);
    };
    shell.addEventListener('touchstart', e => {
        g = null;
        const open = current();
        if (e.touches.length !== 1 || !open)
            return;
        // The drawer's tab strip scrolls sideways under the finger; the sheet's body is the panel's own to scroll.
        const grip = open === 'left' ? e.target.closest('.dock:not(.rdock), .scrim') && !e.target.closest('.rail') : e.target.closest('.rdock .rdock-grab, .rdock .panel-header, .rdock > .rail, .scrim');
        if (!grip)
            return;
        const d = el(open), dir = getComputedStyle(shell).direction === 'rtl' ? -1 : 1, x = e.touches[0].clientX * dir, y = e.touches[0].clientY;
        g = { which: open, dir, w: (open === 'left' ? d.offsetWidth : d.offsetHeight) || 1, x0: x, y0: y, at: open === 'left' ? x : y, t: e.timeStamp, v: 0, on: false };
    }, { passive: true });
    shell.addEventListener('touchmove', e => {
        if (!g)
            return;
        const x = e.touches[0].clientX * g.dir, y = e.touches[0].clientY, dx = x - g.x0, dy = y - g.y0;
        if (!g.on) {
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8)
                return;
            // The drawer goes sideways and the sheet down: a drag along the other axis is not this gesture.
            if (g.which === 'left' ? Math.abs(dy) > Math.abs(dx) : Math.abs(dx) > Math.abs(dy))
                return void (g = null);
            g.on = true;
        }
        e.preventDefault();
        const at = g.which === 'left' ? x : y, dt = Math.max(1, e.timeStamp - g.t);
        g.v = .6 * g.v + .4 * ((at - g.at) / dt);
        g.at = at;
        g.t = e.timeStamp;
        place(offset(g.which === 'left' ? dx : dy));
    }, { passive: false });
    const end = () => {
        if (!g?.on) {
            g = null;
            return;
        }
        const { which, w, dir } = g, d = el(which), moved = offset(which === 'left' ? g.at - g.x0 : g.at - g.y0), toward = which === 'left' ? -g.v : g.v;
        const keep = Math.abs(toward) > .3 ? toward < 0 : Math.abs(moved) < w / 2;
        g = null;
        d.style.transition = scrim.style.transition = 'all ' + SETTLE + 'ms ease-out'; // i18n-ignore: a CSS value
        d.style.transform = keep ? '' : which === 'left' ? `translateX(${-w * dir}px)` : `translateY(${w}px)`; // i18n-ignore: a CSS value
        scrim.style.opacity = keep ? '1' : '0';
        if (keep)
            scrim.style.insetInlineStart = scrim.style.bottom = '';
        setTimeout(() => { d.style.transition = d.style.transform = scrim.style.transition = scrim.style.opacity = scrim.style.insetInlineStart = scrim.style.bottom = ''; if (!keep)
            set(null); }, SETTLE);
    };
    shell.addEventListener('touchend', end);
    shell.addEventListener('touchcancel', end);
}
/** Right-click, or a long press on touch, calls `fn(x, y)`; the press that opened it does not also click. */
function onContextMenu(el, fn) {
    el.addEventListener('contextmenu', e => { e.preventDefault(); fn(e.clientX, e.clientY); });
    let hold = null, fired = false;
    el.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse')
        return; fired = false; const { clientX: x, clientY: y } = e; hold = setTimeout(() => { hold = null; fired = true; fn(x, y); }, 500); });
    for (const t of ['pointerup', 'pointercancel', 'pointermove'])
        el.addEventListener(t, e => { if (t !== 'pointermove' || Math.abs(e.movementX) + Math.abs(e.movementY) > 4) {
            clearTimeout(hold);
            hold = null;
        } });
    el.addEventListener('click', e => { if (fired) {
        fired = false;
        e.stopImmediatePropagation();
        e.preventDefault();
    } }, true);
}
/**
 * The explorer, the left dock's Files tab (renderShell): the tree of the folder the focused pane is in, on the
 * pane's drive. Directories expand in place; a file opens as openFileAt says. Paths are the drive's.
 */
/** The explorer's last listing of each folder (drive id:path → entries), drawn at once by the next redraw. */
const explorerListings = new Map();
// A file that grew is a listing that changed: a pane showing a recording (a run's records, a market file) is drawn
// again after it grew, and reads only the part that is new (adapters/files.js readRecording).
const sameListing = (a, b) => a.length === b.length && a.every((e, i) => e.path === b[i].path && e.kind === b[i].kind && (e.size ?? null) === (b[i].size ?? null));
/**
 * What the explorer keeps per pane: the folders it has open (drive id:path → true) and its scroll position, so focus
 * returning to a pane finds its tree as it was left. They are fields of the pane (`tree`, `treeScroll`).
 */
const openOf = pane => pane?.tree ?? {};
const openKey = pane => JSON.stringify([Object.keys(openOf(pane)).sort(), pane?.treeScroll ?? 0]);
/** The explorer's scroll belongs to the pane the tree showed: written down before the tree is drawn for another. */
function keepTreeScroll(pane) {
    const tree = treeOnScreen(), el = tree ? treeScroller(tree) : null;
    if (pane && el && el.scrollTop !== (pane.treeScroll ?? 0) && tree.childElementCount)
        pane.treeScroll = el.scrollTop;
}
/** The tree scrolls with the Files tab's panel, which holds it (renderShell). */
const treeScroller = tree => tree.closest('.files-panel');
/** The files' tree when a person can see it: not behind another tab of the dock. */
const treeOnScreen = () => { const tree = document.querySelector('.files-panel .explorer'); return tree && !tree.closest('[hidden]') ? tree : null; };
/** The host's watch of the folder the explorer shows (where its drive has one): one at a time, kept across draws. */
let explorerWatch = null;
/**
 * Delete a file from the explorer: it moves into the project's Trash (`Trash/<when>/`, docs/formats.md § the Trash), so
 * the tasks app lists it there, restores it, and "empty trash" removes it for good. A delete is never for good.
 */
/**
 * Rename a file in its folder (the explorer's and the pane's menu): the person names what they read, and the file keeps
 * its extension (file-names.js renamedName). The host refuses a name that is taken; every pane on the file follows it.
 */
async function renameFileAt(source, path) {
    const current = shownName(path);
    const typed = await promptDialog({ title: l10n('workbench.ui.rename-current', 'Rename {current}', { current }), initialValue: current, confirmLabel: l10n('workbench.ui.rename', 'Rename'), check: v => !v.trim() || /[\\/]/.test(v) || v.trim().startsWith('.') ? l10n('workbench.ui.a-file-name-without-folders', 'A file name, without folders') : null });
    if (!typed)
        return;
    const dir = parentOf(path), name = renamedName(typed, path), to = dir ? `${dir}/${name}` : name;
    if (to === path)
        return;
    try {
        await moveOn(source, path, to);
        fileMoved(source, path, to);
    }
    catch (e) {
        return void toast(l10n('workbench.ui.current-was-not-renamed-message', '{current} was not renamed: {message}', { current, message: e.message }), true);
    }
    explorerListings.clear();
    toast(l10n('workbench.ui.renamed-was-to', 'Renamed {was} → {to}', { was: current, to: shownName(to) }));
    render();
}
async function trashFile(source, path) {
    try {
        const to = await moveToTrash(source, path);
        toast(l10n('workbench.ui.moved-path-to-the-trash-the-tasks', '{path} moved to the Trash: the tasks app restores it', { path: shownName(path) }));
        explorerListings.clear();
        render();
        return to;
    }
    catch (e) {
        toast(e, true);
    }
}
/** Inside the Trash a file goes back to the path it had (`Trash/<when>/<path>`), or is removed for good (nothing restores that). */
async function restoreFromTrash(source, path) {
    const to = path.split('/').slice(2).join('/');
    try {
        await source.rename(path, to);
        toast(l10n('workbench.ui.restored-path', 'Restored {path}', { path: shownName(to) }));
        explorerListings.clear();
        render();
    }
    catch (e) {
        toast(e, true);
    }
}
async function deleteForGood(source, path) {
    if (!await confirmDialog({ title: l10n('workbench.ui.delete-path-for-good', 'Delete {path} for good?', { path }), body: l10n('workbench.ui.it-is-removed-from-the-trash-nothing', 'It is removed from the Trash. Nothing restores it.'), confirmLabel: l10n('workbench.ui.delete-for-good', 'Delete for good'), danger: true }))
        return;
    try {
        await source.remove(path);
        explorerListings.clear();
        render();
    }
    catch (e) {
        toast(e, true);
    }
}
/** Remove every `Trash/<when>/` folder for good, after one answer (the tasks app's emptyTrash, from the explorer). */
async function emptyTrash(source) {
    try {
        const groups = (await source.list(TRASH_DIR).catch(() => [])).filter(e => e.kind === 'directory' && !e.name.startsWith('.')).map(e => e.path);
        if (!groups.length)
            return void toast(l10n('workbench.ui.the-trash-is-empty', 'The trash is empty'));
        if (!await confirmDialog({ title: l10n('workbench.ui.empty-the-trash', 'Empty the trash?'), body: l10n('workbench.ui.every-delete-in-trash-dir-is', 'Every delete in {dir}/ goes, with everything in it: {value}', { dir: TRASH_DIR, value: groups.join(', ') }), confirmLabel: l10n('workbench.ui.delete-for-good', 'Delete for good'), danger: true }))
            return;
        for (const dir of groups)
            await source.removeFolder(dir);
        toast(l10n('workbench.ui.emptied-the-trash', 'Emptied the trash'));
        explorerListings.clear();
        render();
    }
    catch (e) {
        toast(e, true);
    }
}
/**
 * Follow `top` on `source`: a file made, removed or renamed (an agent's, another program's, `git checkout`) in a folder
 * the tree shows draws the tree again. A write to a file that stays changes no row, so only a listing that changed
 * redraws: a run writing records below the folder costs a listing each half second, not a draw of the shell.
 */
function watchExplorer(source, top) {
    const key = `${source?.id}\n${top}`;
    if (explorerWatch?.key === key)
        return;
    explorerWatch?.stop();
    explorerWatch = null;
    if (typeof source?.watch !== 'function')
        return;
    const w = { key, dirs: new Set(), views: new Set(), timer: 0 };
    const shown = dir => dir === top || !!openOf(focusedPane())[source.id + ':' + dir];
    const flush = async () => {
        // A folder's `.view.json` changed: the folder is drawn by it, so the pane (and the row's view) is drawn again even
        // though no row changed — the listing cannot say this, since the dotfile is not in it.
        if (w.views.size) {
            for (const dir of w.views)
                folderChanged(source, dir, { view: true });
            w.views.clear();
            w.dirs.clear();
            return void render();
        }
        const dirs = [...w.dirs];
        w.dirs.clear();
        // A hidden tree draws nothing: it lists its folders fresh when it is shown again (renderExplorer walks every
        // draw). A run writing below the focused folder must not redraw the window — and restart a simulation pane
        // beside it — for a tree nobody sees.
        if (!treeOnScreen())
            return;
        for (const dir of dirs) {
            const at = source.id + ':' + dir, kept = explorerListings.get(at);
            const entries = await source.list(dir).catch(() => null);
            if (explorerWatch !== w)
                return;
            if (entries && kept && sameListing(entries, kept))
                continue;
            if (entries)
                explorerListings.set(at, entries);
            folderChanged(source, dir);
            return void render();
        }
    };
    const stop = source.watch(({ paths = [], more = false }) => {
        for (const dir of more ? [top, ...Object.keys(openOf(focusedPane())).filter(k => k.startsWith(source.id + ':')).map(k => k.slice(source.id.length + 1))] : paths.map(parentOf))
            if (shown(dir))
                w.dirs.add(dir);
        for (const p of more ? [] : paths)
            if (/(^|\/)\.view\.json$/.test(p) && shown(parentOf(p)))
                w.views.add(parentOf(p));
        if (!w.dirs.size && !w.views.size)
            return;
        clearTimeout(w.timer);
        w.timer = setTimeout(() => void flush(), 500);
    }, { path: top });
    w.stop = () => { clearTimeout(w.timer); stop(); };
    explorerWatch = w;
}
/** Move `pane` to `dir` on `source` (a file browser at a folder goes along and keeps its back history). */
function moveExplorerTo(pane, source, dir) {
    if (!pane || !source)
        return;
    if (pane.kind === FILE_BROWSER && pane.at) {
        pane.history = [...(pane.history ?? []), pane.route].slice(-50);
        pane.route = folderPage(source, dir);
        paneInFolder(pane, source, dir);
    }
    else
        Object.assign(pane, { source: source.id, cwd: dir });
    persistUI();
    render();
}
async function renderExplorer(root) {
    const pane = focusedPane(), { drive: source, cwd } = placeOf(pane), seq = renderSeq;
    watchExplorer(source, cwd);
    if (!source)
        return;
    const top = cwd, open = pane.tree ??= {};
    const moveTo = dir => moveExplorerTo(pane, source, dir);
    // One group of rows: the folder's tree (its path breadcrumbs live in the Files tab's panel header, renderShell).
    const tree = h('div', { class: 'tree nav-section' });
    root.append(tree);
    const walk = async (path, depth, into) => {
        // A redraw draws the folder's last listing at once and lists it again behind it: listed only after the
        // fetch, the explorer is empty for as long as the host takes to answer, and on a busy page the redraws come
        // faster than that, so a row could stay missing (browser_nav, 2026-10-14). A listing that changed draws again.
        const at = source.id + ':' + path, kept = explorerListings.get(at);
        const listed = source.list(path).then(entries => { explorerListings.set(at, entries); return entries; });
        let entries = kept;
        if (kept)
            void listed.then(entries => { if (seq === renderSeq && !sameListing(entries, kept))
                render(); }, () => { });
        else {
            try {
                entries = await listed;
            }
            catch (e) {
                return void into.append(h('div', { class: 'event error' }, e.message));
            }
            if (seq !== renderSeq)
                return;
        }
        // A file shows by its name and kind (file-names.js): two that read alike show their kinds.
        const siblings = entries.filter(x => x.kind !== 'directory').map(x => x.path);
        for (const e of [...entries].sort((a, b) => (a.kind !== 'directory') - (b.kind !== 'directory') || a.name.localeCompare(b.name))) {
            const key = source.id + ':' + e.path, dir = e.kind === 'directory', isOpen = !!open[key];
            // The nav's own row (nav.js navRow): its font, height, glyph, hover and selected state, one small step in per
            // level. A file's glyph is its kind's (file-names.js), and its name has no extension outside developer mode.
            const glyph = icon(dir ? (isOpen ? 'folder-open' : 'folder') : kindIcon(e.path), 18);
            if (!dir)
                glyph.setAttribute('data-kind-icon', kindIcon(e.path));
            const row = navRow(glyph, dir ? e.name : h('span', { class: 'file-name-text' }, shownNameAmong(e.path, siblings)), ev => { if (dir) {
                // The second press of a double click opens the folder (its view in the pane, at its folder); the first
                // one opened or closed it in the tree.
                if (ev?.detail > 1)
                    return openFolderAt(e.path, { source });
                open[key] = !isOpen;
                if (!open[key])
                    delete open[key];
                persistUI();
                render();
            }
            else
                openFileAt(e.path, () => { }, { source, split: splitClick(ev) }); }, { depth, class: [dir ? 'dir' : '', pane?.selected === e.path ? 'selected' : ''].filter(Boolean).join(' '), 'aria-expanded': dir ? String(isOpen) : null, title: e.path, onPointerenter: dir ? null : () => void warmFile(e.path).catch(() => { }) });
            if (dir && !/(^|\/)runs\/[a-z0-9][a-z0-9-]{0,47}$/.test(e.path))
                onContextMenu(row, (x, y) => openMenu({ x, y }, [{ label: l10n('workbench.ui.open', 'Open'), glyph: '', run: () => openFolderAt(e.path, { source }) }, { label: l10n('workbench.ui.go-into-this-folder', 'Go into this folder'), glyph: '', run: () => moveTo(e.path) }]));
            if (!dir)
                onContextMenu(row, (x, y) => openMenu({ x, y }, [{ label: l10n('workbench.ui.open', 'Open'), glyph: '', run: () => openFileAt(e.path, () => { }, { source }) }, { label: l10n('workbench.ui.open-in-split', 'Open in split'), glyph: '', run: () => openFileAt(e.path, () => { }, { source, split: true }) }, { label: l10n('workbench.ui.open-in-this-pane', 'Open in this pane'), glyph: '', run: () => openHere(e.path, () => { }, { source }) }, ...(typeof source.rename === 'function' && !inTrash(e.path) ? [{ label: l10n('workbench.ui.rename-ellipsis', 'Rename…'), glyph: '', run: () => void renameFileAt(source, e.path) }] : []), ...pinMenuItems({ kind: 'file', path: e.path }), ...fileMenuRows(source, e.path), ...robotMenuItems(source, e.path, placeOf(focusedPane()).drive === source ? placeOf(focusedPane()).cwd : parentOf(e.path)), ...automationMLMenuItems(source, e.path, placeOf(focusedPane()).drive === source ? placeOf(focusedPane()).cwd : parentOf(e.path)), ...threeDXmlMenuItems(source, e.path), ...jtMenuItems(source, e.path), ...(typeof source.rename === 'function' && !inTrash(e.path) ? [{ label: l10n('workbench.ui.move-to-trash', 'Move to Trash'), glyph: '', run: () => void trashFile(source, e.path) }] : []), ...(inTrash(e.path) && e.path.split('/').length > 2 && typeof source.rename === 'function' ? [{ label: l10n('workbench.ui.restore', 'Restore'), glyph: '', run: () => void restoreFromTrash(source, e.path) }] : []), ...(inTrash(e.path) && typeof source.remove === 'function' ? [{ label: l10n('workbench.ui.delete-for-good', 'Delete for good'), glyph: '', run: () => void deleteForGood(source, e.path) }] : []), ...(source.account && !sharing() ? [{ head: l10n('workbench.ui.share-link-ellipsis', 'Share link…') }, ...shareItemsFor(source, e.path)] : [])]));
            else if (/(^|\/)runs\/[a-z0-9][a-z0-9-]{0,47}$/.test(e.path))
                onContextMenu(row, (x, y) => openMenu({ x, y }, [{ head: l10n('workbench.ui.head-run-name', 'Run · {name}', { name: e.name }) }, { label: l10n('workbench.ui.go-into-this-folder', 'Go into this folder'), glyph: '', run: () => moveTo(e.path) }, ...pinMenuItems({ kind: 'run', path: e.path }), ...robotProgramMenuItems(source, e.path)]));
            // A folder's row carries its own way in: → moves the pane into that folder (also a double click, the menu).
            into.append(dir ? h('div', { class: 'tree-line' }, row, button(icon('arrow-right'), () => moveTo(e.path), { class: 'tree-go quiet', title: l10n('workbench.ui.go-into-this-folder', 'Go into this folder'), 'aria-label': l10n('workbench.ui.go-into-name', 'Go into {name}', { name: e.name }) })) : row);
            if (dir && isOpen)
                await walk(e.path, depth + 1, into);
        }
    };
    await walk(top, 0, tree);
    const scroller = treeScroller(root);
    if (seq === renderSeq && scroller && treeOnScreen() === root && (pane.treeScroll ?? 0) !== scroller.scrollTop)
        scroller.scrollTop = pane.treeScroll ?? 0;
}
/**
 * The CommandAGI mark (old commandagi's looped ⌘ square, packages/appkit/brand; the mask in style.css `.brand-logo` is
 * generated there): the left rail's navigation tab, and a share link's strip when it has no rail.
 */
// i18n-ignore: the product's name is a mark, not words to translate
const brandLogo = () => h('span', { class: 'brand-logo', role: 'img', 'aria-label': 'CommandAGI', title: 'CommandAGI' });
/**
 * The desktop app's title bar (owner 2026-11-07, after jterm's TabStrip and WindowControls): the window's tabs live in
 * its title-bar region, the only tab bar there is (tab-home.js). On macOS the window keeps its native frame with its
 * title hidden (the desktop app's main.ts windowChrome), so the bar starts after the traffic lights: 78 px, as jterm's
 * MACOS_TRAFFIC_LIGHT_INSET_PX, and a 14 px grab margin (the margin alone in full screen, where the lights are gone).
 * On Linux and Windows the window has no frame: the bar's empty parts drag the window (style.css `-webkit-app-region`;
 * a double-click there maximizes it) and it draws its own minimize, maximize and close (round on Linux, full height on
 * Windows). The frame's state (maximized, full screen) comes from the desktop bridge (connectFrame).
 */
function titleBar() {
    const os = window.commandagi?.os ?? 'linux', frame = window.commandagi?.frame ?? null, tabbar = h('div', { class: 'tabs', role: 'tablist' });
    for (const tab of tabs) {
        const title = stripTitle(tab);
        const close = h('span', { class: 'tab-close', role: 'button', title: l10n('workbench.ui.close-tab', 'Close tab'), 'aria-label': l10n('workbench.ui.close-title', 'Close {title}', { title }), onClick: e => { e.stopPropagation(); closeTab(tab.id); } }, icon('x'));
        const activate = () => { activeId = tab.id; render(); };
        tabbar.append(h('div', { class: 'tab' + (tab.id === activeId ? ' active' : ''), role: 'tab', tabIndex: 0, 'data-tab': String(tab.id), title: stripTip(tab, title), onPointerdown: e => tabDragGesture(e, tab.id), 'aria-selected': String(tab.id === activeId), onMousedown: e => e.preventDefault(), onClick: activate, onContextmenu: e => { e.preventDefault(); if (tab.id !== activeId) { activeId = tab.id; render(); } paneMenu(tab.focus, e.clientX, e.clientY); }, onAuxclick: e => { if (e.button === 1)
                closeTab(tab.id); }, onKeydown: e => { if (e.key === 'Enter' || e.key === ' ')
                activate(); } }, h('span', { class: 'tab-glyph' }, tabGlyph(tab.panes[tab.focus])), h('span', { class: 'tab-label' }, title), close));
    }
    requestAnimationFrame(() => tabbar.querySelector('.tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
    // "+" opens an empty tab at once (as jterm); what it shows is chosen from the explorer, not from a menu. It acts on
    // pointerdown: a render between press and release replaces the bar's nodes, and Firefox then sends no click at all.
    // Keyboard and programmatic activation come as a click with no press (detail 0), so the click path stays for those.
    const plus = button(icon('plus'), e => { if (!e?.detail)
        newTab(); }, { onPointerdown: e => { if (e.button === 0)
            newTab(); }, class: 'tab-new', title: l10n('workbench.ui.new-tab-value-t', 'New tab ({value}T)', { value: mac ? '⌘' : 'Ctrl+' }), 'aria-label': l10n('workbench.ui.new-tab', 'New tab') });
    const controls = os === 'mac' || !frame ? null : windowControls(frame);
    return h('header', { class: `strip titlebar os-${os}` + (frameState.fullscreen ? ' fullscreen' : '') }, h('div', { class: 'titlebar-inset' }), tabbar, plus, h('div', { class: 'strip-spacer' }), controls);
}
/** The frame's own buttons on Linux and Windows: minimize, maximize or restore (by the frame's state), close. */
function windowControls(frame) {
    const one = (glyph, label, run, kind) => button(icon(glyph), run, { class: `window-button window-${kind}`, title: label, 'aria-label': label });
    return h('div', { class: 'window-controls' }, one('window-minimize', l10n('workbench.ui.minimize-window', 'Minimize'), () => frame.minimize(), 'minimize'), frameState.maximized ? one('window-restore', l10n('workbench.ui.restore-window', 'Restore'), () => frame.toggleMaximize(), 'maximize') : one('window-maximize', l10n('workbench.ui.maximize-window', 'Maximize'), () => frame.toggleMaximize(), 'maximize'), one('x', l10n('workbench.ui.close-window', 'Close'), () => frame.close(), 'close'));
}
/** The desktop window's frame as its bridge last said: maximized (the restore glyph), full screen (no traffic lights). */
let frameState = { maximized: false, fullscreen: false };
/** The title bar follows the frame's state: only the bar is drawn again. */
function connectFrame() {
    const frame = window.commandagi?.frame;
    if (tabPlace !== 'titlebar' || !frame)
        return;
    const follow = st => { frameState = { maximized: !!st?.maximized, fullscreen: !!st?.fullscreen }; document.querySelector('.shell > .titlebar')?.replaceWith(titleBar()); };
    frame.onState(follow);
    void frame.state().then(follow, () => { });
}
/**
 * A redraw keeps what a pane showed until that pane's own draw (docs/regions.md § a redraw keeps an editor). The
 * panes are drawn one after another, the focused one first, and each draw reads before it builds (a listing, a file).
 * Until 2026-11-24 a kept surface waited hidden through all of it: the pane was black, and a press in it reached
 * nothing. Now the pane's last head and its live surface go into its new frame as the frame is built (`earlyFrame`),
 * at the frame's own place and size, and the pane's draw takes the surface from there (`dropEarly`).
 * `keptFrames`: each pane's head and the class of its body, taken as a draw starts. `shownAs`: what a pane showed when
 * its draw ended (`shownKey`); a pane that shows something else now gets no early frame.
 */
let keptFrames = new Map();
const shownAs = new Map();
const shownKey = (pane, kept) => JSON.stringify([kept.id, pane.kind, pane.source ?? null, pane.selected ?? null, pane.route ?? null, pane.at ?? null, pane.params ?? null, !!pane.autorun, pane.pendingLine ?? null, pane.editor ?? null, pane.filesView ?? null]);
function keepFrames() {
    keptFrames = new Map();
    for (const el of app.querySelectorAll('section.pane[data-pane]')) {
        const node = el.querySelector(':scope > .detail-body > .live-surface'), head = el.querySelector(':scope > .detail-head');
        if (node && head)
            keptFrames.set(el.dataset.pane, { head, body: node.parentElement.className, node });
    }
}
function earlyFrame(el, paneId, pane) {
    const was = keptFrames.get(paneId), kept = live.get(paneId);
    if (!was || !kept || !pane || kept.node !== was.node || shownAs.get(paneId) !== shownKey(pane, kept))
        return;
    const body = h('div', { class: was.body, 'data-early': '' });
    was.head.dataset.early = '';
    el.append(was.head, body);
    seatLive(body, kept);
}
/** The pane's own draw has its surface (or shows something else): the early frame goes. */
function dropEarly(el) {
    for (const e of el.querySelectorAll(':scope > [data-early]'))
        e.remove();
}
/** The Apps and Connections tabs' panels (renderShell), one each for the page's life. */
const sidePanels = {};
/**
 * The shell (owner 2026-11-07): a rail at each edge of the window holds its dock's tab icons, always, open or put away;
 * the left rail's foot holds the update offer, + and the account. An open dock stands beside its rail under one panel
 * header (regions.js panelHeader) at --header-h, which pane headers share. The centre has no tab bar: only the desktop
 * app has tabs, in its title bar over everything (titleBar).
 */
function shell() {
    for (const fn of cleanups.splice(0))
        fn();
    // The draw starts here, before the docks are built: the right dock holds its Details tab from now (detailsQuiet).
    drawing = ++renderSeq;
    keepTreeScroll(focusedPane());
    persistUI();
    // The redraw empties the page: what has the keyboard in a live editor gets it back (registry.js attachLive), and
    // the live editors wait in the document meanwhile (parkLive).
    holdFocus();
    keepFrames();
    parkLive(app);
    app.replaceChildren();
    const phone = isPhone(), maxed = !phone && !!activeTab().zoom, shared = sharing(), noLeft = shared && !share.explorer;
    // A panel shows beside its rail unless its rail's tab put it away (or a maximized pane covers it); on a phone the
    // left one is a drawer and the right one a bottom sheet over the panes. Wider than a phone the rails are always there
    // (owner 2026-11-07); a phone has none: the left rail lies flat in its drawer, the right one in its sheet.
    const leftOpen = phone ? drawer === 'left' : !dock.collapsed && !maxed, rightOpen = phone ? drawer === 'right' : !right.collapsed && !maxed;
    // Only the desktop app has tabs, in its title bar (tab-home.js).
    const titled = tabPlace === 'titlebar' && !shared;
    const shell = h('div', { class: 'shell' + (shared ? ' share-mode' : '') + (phone ? ' phone' : '') + (cinema.on ? ' cinema' : '') + (present ? ' present' : '') + (maxed ? ' maximized' : '') + (titled ? ' titled' : ''), 'data-drawer': phone && drawer ? drawer : null });
    // A maximized pane steps back when a rail asks for its panel.
    const restore = () => { if (maxed)
        delete activeTab().zoom; };
    // A rail's tab opens its panel on that tab; the tab of the panel already open puts the panel away.
    // On a phone the rail is the drawer's strip, and a tab there only switches: the drawer closes by a pick, the scrim,
    // a drag, Escape or back (docs/regions.md § the phone).
    const pressLeft = id => {
        restore();
        if (phone) {
            dock.tab = id;
            drawer = 'left';
        }
        else if (leftOpen && dock.tab === id)
            dock.collapsed = true;
        else {
            dock.tab = id;
            dock.collapsed = false;
        }
        persistUI();
        render();
    };
    const pressRight = (key, active) => {
        restore();
        if (rightOpen && active) {
            if (phone)
                drawer = null;
            else
                right.collapsed = true;
        }
        else {
            right.tab = key;
            if (phone)
                drawer = 'right';
            else
                right.collapsed = false;
        }
        persistUI();
        render();
    };
    // A drawer dragged open or shut (dragDrawers) or the scrim's tap: no render, so a drag's frames stay smooth.
    // Each open overlay is one entry of the history, so back closes it first (syncOverlay).
    const setDrawer = d => { drawer = d; if (d) shell.dataset.drawer = d; else delete shell.dataset.drawer; side.hidden = d !== 'left'; rdock.hidden = d !== 'right'; side.classList.toggle('closed', d !== 'left'); rdock.classList.toggle('closed', d !== 'right'); scrim.hidden = !d; lrail.classList.toggle('open', d === 'left'); rrail.classList.toggle('open', d === 'right'); syncOverlay(); };
    // The bar's ☰ and ◨ (header): they open the drawer and the sheet of this draw.
    phoneOverlay = phone ? d => { restore(); setDrawer(d); } : null;
    // The view names what its layout is: the API's kind says only the grant for a run, recording or world below another
    // folder (a world's runs/), where the link's own files name it (shareKind).
    const sharedKind = ['run', 'recording', 'world'].includes(share.kind) ? share.kind : share.manifest?.kind ?? null;
    const top = shared ? shareStrip({ manifest: share.manifest, token: share.token, worldToken: share.kind === 'run' || share.kind === 'recording' ? share.worldToken : null, kind: sharedKind, toast, signedIn: !!hostInfo || !!(site && account.signedIn), canCopy: !!cloud.signedIn, signUp: account.signUp, signIn: account.signIn, onOpenInWorkspace: openInMyWorkspace, onCopyToMyFiles: act(copySharedToMyFiles), tools: [] }) : null;
    if (shared && (noLeft || phone || maxed))
        top.prepend(brandLogo());
    // The shell's own left tabs, by their names (the rail's tooltips and the panel's header). The Files tab's header
    // names the focused pane's drive (a person's home is named for them).
    const shellLabels = { nav: l10n('workbench.ui.nav-title', 'CommandAGI'), apps: l10n('workbench.ui.apps-tab', 'Apps'), files: l10n('workbench.ui.files-tab', 'Files'), connections: l10n('workbench.ui.connections', 'Connections'), git: 'git' };
    const nav = h('nav', { class: 'nav navbar', 'aria-label': l10n('workbench.ui.navigation', 'Navigation') }), explorer = h('div', { class: 'explorer' }), gitPanel = h('section', { class: 'nav side-panel', 'aria-label': 'git' }), detail = h('section', { class: 'detail', 'aria-label': l10n('workbench.ui.panes', 'Panes') });
    // Apps keeps its element from one draw to the next: what a person set there (edit mode, the
    // find field) is kept by the element (apps-tab.js) and survives the redraw its own edits ask for.
    const filesPanel = h('section', { class: 'nav side-panel files-panel', 'aria-label': shellLabels.files, hidden: true }, explorer);
    const appsPanel = sidePanels.apps ??= h('section', { class: 'nav side-panel apps-panel', 'aria-label': shellLabels.apps, hidden: true });
    const dockTab = (id, name, label, extra = {}) => button(h('span', { class: 'nav-glyph' }, name === 'brand' ? brandLogo() : icon(name)), () => pressLeft(id), { class: 'dock-tab' + (dock.tab === id ? ' active' : ''), role: 'tab', 'aria-selected': String(dock.tab === id), title: label, 'aria-label': label, 'data-dock': id, ...extra });
    // Connections is on the rail with no dock tab of its own: it opens the floating Settings & Connections modal directly on Connections.
    const connectionsButton = shared ? null : button(h('span', { class: 'nav-glyph' }, icon('link')), () => { if (phone && drawer)
        setDrawer(null); openConnections(); }, { class: 'dock-tab rail-connections', title: shellLabels.connections, 'aria-label': shellLabels.connections, 'aria-haspopup': 'dialog', 'data-rail': 'connections', ...hoverAppAttrs('connections') });
    // Search is on the rail with no tab of its own: it opens the Search sheet.
    const searchLabel = l10n('workbench.ui.search-anchor', 'Search');
    const searchButton = button(h('span', { class: 'nav-glyph' }, icon('search')), () => { if (phone && drawer)
        setDrawer(null); openSearchSheet(); }, { class: 'dock-tab rail-search', title: searchLabel, 'aria-label': searchLabel, 'aria-haspopup': 'dialog', 'data-rail': 'search' });
    // Global Graph is on the rail right after Search, opening the regular Graph view in the main content area.
    const graphLabel = l10n('workbench.ui.rail-graph', 'Graph');
    const graphShown = () => focusedPane()?.kind === 'graph';
    const graphButton = shared ? null : button(h('span', { class: 'nav-glyph' }, icon('graph')), () => { restore(); leaveDrawer(); openGraphSheet(); }, { class: 'dock-tab rail-graph' + (graphShown() ? ' active' : ''), title: graphLabel, 'aria-label': graphLabel, ...(graphShown() ? { 'aria-current': 'page' } : {}), 'data-rail': 'graph' });
    // A share link's page lists no apps or connections of the viewer's: its rail has the navigation and the link's files.
    const shellTabs = [dockTab('nav', 'brand', shellLabels.nav), shared ? null : dockTab('apps', 'apps', shellLabels.apps), dockTab('files', 'folder', shellLabels.files, shared ? {} : hoverAppAttrs('file-browser')), connectionsButton, searchButton, graphButton, dockTab('git', 'branch', shellLabels.git)].filter(Boolean);
    const leftTabs = h('div', { class: 'dock-tabs', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': l10n('workbench.ui.sidebar-views', 'Sidebar views') }, ...shellTabs);
    // The apps the person pinned to the rail (`workbench.rail.pins`, settings): circles under a hairline, no tab; a
    // press opens the app.
    const pinsBox = h('div', { class: 'rail-pins', role: 'group', 'aria-label': l10n('workbench.ui.rail-pinned-apps', 'Pinned apps') });
    const pinShown = id => { const p = focusedPane(); return !!p && (p.kind === id || (id.startsWith('home:') && p.home === id.slice(5))); };
    const paintPins = () => {
        const apps = pickerApps(), byId = new Map(apps.map(a => [a.id, a]));
        const ids = shared ? [] : railPins(setting('workbench.rail.pins'), new Set(byId.keys()));
        pinsBox.hidden = !ids.length;
        pinsBox.replaceChildren(...(ids.length ? [h('div', { class: 'rail-hairline', 'aria-hidden': 'true' })] : []), ...ids.map(id => {
            const a = byId.get(id);
            return button(icon(appIcon(a.icon), 28), () => { restore(); leaveDrawer(); openPinnedApp(id); }, { class: 'rail-pin' + (pinShown(id) ? ' active' : ''), title: a.name, 'aria-label': a.name, 'data-pin': id, ...hoverAppAttrs(id) });
        }));
    };
    paintPins();
    // A stack with somewhere to go back to says so at the rail's top (the OS's back and the browser's do the same).
    const backLabel = l10n('workbench.ui.back', 'Back');
    const back = tabPlace === 'stack' && !shared && canGoBack(tabs) ? button(icon('arrow-left', 18), () => history.back(), { class: 'rail-button rail-back', title: backLabel, 'aria-label': backLabel }) : null;
    // A phone has no rails (docs/regions.md § the phone): the rail lies flat as the drawer's strip (its tabs, the hairline,
    // the pinned apps), + New goes to the drawer's header, the account to its foot, and back to the pane's bar.
    const phoneFoot = phone && !shared ? railFoot({ phone: true }) : null;
    const lrail = phone ? h('nav', { class: 'rail rail-start drawer-strip' + (leftOpen ? ' open' : ''), 'aria-label': l10n('workbench.ui.sidebar-tabs', 'Sidebar tabs') }, leftTabs, pinsBox)
        : h('nav', { class: 'rail rail-start' + (leftOpen ? ' open' : ''), 'aria-label': l10n('workbench.ui.sidebar-tabs', 'Sidebar tabs') }, back, leftTabs, pinsBox, shared ? null : railFoot());
    // Left-dock tabs the focused pane contributes (client/panels.js, region 'left'), after the shell's own. A React
    // editor contributes its rails once it has mounted, after this render: the rail and the panel follow the registry.
    const leftBody = h('section', { class: 'nav side-panel', 'aria-label': l10n('workbench.ui.panel', 'Panel'), hidden: true });
    const lhead = panelHeader();
    if (phoneFoot)
        lhead.append(phoneFoot.create);
    else if (!phone && !noLeft) {
        const hideLeftLabel = l10n('workbench.ui.hide-sidebar', 'Hide sidebar');
        lhead.append(button(icon('sidebar', 16), () => { dock.collapsed = true; persistUI(); render(); }, { class: 'panel-header-action quiet panel-header-collapse', 'data-action': 'collapse-left', title: hideLeftLabel, 'aria-label': hideLeftLabel }));
    }
    const side = h('aside', { class: 'dock' + (leftOpen ? '' : ' closed'), 'aria-label': l10n('workbench.ui.sidebar', 'Sidebar'), hidden: phone && drawer !== 'left' }, lhead, phone ? lrail : null, h('div', { class: 'dock-body' }, gitPanel, nav, appsPanel, filesPanel, leftBody), phoneFoot?.foot);
    // A shared view without a folder to list has no left rail or dock: they keep their places in the grid at no width (a
    // hidden element would drop out of the grid and move the panes into its column).
    if (noLeft)
        lrail.style.visibility = side.style.visibility = 'hidden';
    // On a phone, picking something in the drawer (a file, a view, a list row) closes it so the pane is visible.
    side.addEventListener('click', e => { if (phone && e.target.closest('.nav-item:not(.dir), .item, .apps-panel .side-head-main, .st-sections [data-section], .st-account-rail a[href]'))
        drawer = null; }, true);
    // Right dock: the focused pane's details. Its tabs come from the panel registry: the shell's details (what views
    // write) plus what views contribute; their icons are the right rail. Only cinema takes the rails off the screen.
    const details = h('div', { class: 'details-host' }), rtabs = h('div', { class: 'dock-tabs', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': l10n('workbench.ui.details-tabs', 'Details tabs') }), rbody = h('div', { class: 'rdock-body' });
    detailsNode = details;
    const rhead = panelHeader();
    const rrail = h('nav', { class: 'rail rail-end' + (phone ? ' drawer-strip' : '') + (rightOpen ? ' open' : ''), 'aria-label': l10n('workbench.ui.details-tabs', 'Details tabs') }, rtabs);
    // A phone's right dock is a bottom sheet (docs/regions.md § the phone): a grabber to drag it down, the header with ✕,
    // the pane's right tabs as a strip (shown when there are two or more), then the panel.
    const closeLabel = l10n('workbench.ui.close', 'Close');
    if (phone)
        rhead.append(button(icon('x', 16), () => setDrawer(null), { class: 'panel-header-action quiet sheet-x', title: closeLabel, 'aria-label': closeLabel }));
    else {
        const hideRightLabel = l10n('workbench.ui.hide-details', 'Hide details');
        rhead.append(button(icon('panel-right', 16), () => { right.collapsed = true; persistUI(); render(); }, { class: 'panel-header-action quiet panel-header-collapse', 'data-action': 'collapse-right', title: hideRightLabel, 'aria-label': hideRightLabel }));
    }
    const rdock = h('aside', { class: 'dock rdock' + (rightOpen ? '' : ' closed'), 'aria-label': l10n('workbench.ui.details', 'Details'), hidden: phone && drawer !== 'right' }, phone ? h('div', { class: 'rdock-grab', 'aria-hidden': 'true' }, h('span')) : null, rhead, phone ? rrail : null, rbody);
    // Capture: the region's own tab press only chooses the tab; the rail's press also opens or puts away the panel. The
    // sheet's strip only chooses (the region's own press).
    rrail.addEventListener('click', e => { const tab = e.target.closest?.('.dock-tab[data-panel]'); if (!tab || phone)
        return; e.stopPropagation(); pressRight(tab.dataset.panel, tab.classList.contains('active')); }, true);
    if (!phone) {
        railLabels(lrail);
        railLabels(rrail, { end: true });
    }
    else
        for (const strip of [leftTabs, rtabs])
            strip.setAttribute('aria-orientation', 'horizontal');
    const scrim = h('div', { class: 'scrim', hidden: !(phone && drawer), onClick: () => setDrawer(null) });
    // Splitters stay as a hairline while their dock is put away: dragging one back out restores the dock (core/regions.js).
    const splitter = h('div', { class: 'splitter', role: 'separator', 'aria-label': l10n('workbench.ui.resize-sidebar', 'Resize sidebar') }), rsplit = h('div', { class: 'splitter', role: 'separator', 'aria-label': l10n('workbench.ui.resize-details', 'Resize details') });
    // The time bar is the foot of the centre column (not under the docks). Its slot stays in the grid while the bar is
    // hidden, so the rows keep their places.
    const centre = h('div', { class: 'centre' }, top, detail, h('div', { class: 'timebar-slot' }, timeBar.el));
    const main = phone ? h('main', { class: 'main' }, side, splitter, centre, rsplit, rdock, scrim) : h('main', { class: 'main' }, lrail, side, splitter, centre, rsplit, rdock, rrail, scrim);
    if (phone)
        dragDrawers(shell, { left: side, right: rdock, scrim, current: () => drawer, set: setDrawer });
    if (noLeft)
        splitter.style.visibility = 'hidden';
    // Docks keep their saved widths but give way (proportionally, to 180px each) so the panes keep at least 360px.
    const resize = () => {
        if (phone)
            return void (main.style.gridTemplateColumns = '');
        // Live state, not this render's: a drag opens and puts away the docks between renders.
        // A right dock with no tab has no width; whether the person put it away (`right.collapsed`) stays as they left it.
        const zoomed = !!activeTab().zoom, lshut = noLeft || dock.collapsed || zoomed, rshut = right.collapsed || zoomed || !!rightRegion?.empty(), rails = (noLeft ? 0 : RAIL) + RAIL;
        side.classList.toggle('closed', lshut);
        rdock.classList.toggle('closed', rshut);
        let l = lshut ? 0 : dock.width, r = rshut ? 0 : right.width;
        const over = l + r + rails - (innerWidth - 360);
        if (over > 0) {
            const give = Math.max(0, l - 180) + Math.max(0, r - 180), k = Math.min(1, over / (give || 1));
            l -= Math.max(0, l - 180) * k;
            r -= Math.max(0, r - 180) * k;
        }
        main.style.gridTemplateColumns = `${noLeft ? 0 : RAIL}px ${Math.round(l)}px ${noLeft ? 0 : 1}px minmax(0,1fr) 1px ${Math.round(r)}px ${RAIL}px`;
    };
    resize();
    relayout = resize;
    // One drag-to-collapse gesture for every dock (core/regions.js moveDockDrag): past the minimum it puts the dock
    // away to nothing beside its rail; dragging back out restores the remembered size.
    const settle = changed => { persistUI(); if (changed)
        render(); };
    dockDrag(splitter, { geo: DOCKS.left, sign: 1, get: () => ({ size: dock.width, collapsed: dock.collapsed }), set: st => { dock.width = st.size; dock.collapsed = st.collapsed; }, onFrame: resize, onEnd: (_, changed) => settle(changed) });
    dockDrag(rsplit, { geo: DOCKS.right, sign: -1, get: () => ({ size: right.width, collapsed: right.collapsed }), set: st => { right.width = st.size; right.collapsed = st.collapsed; }, onFrame: resize, onEnd: (_, changed) => settle(changed) });
    // Cinema always leaves a way back on screen (and Escape).
    const exitCinema = cinema.on ? button([icon('minimize'), l10n('workbench.ui.exit-cinema', 'Exit cinema')], () => toggleCinema(false), { class: 'cinema-exit', title: l10n('workbench.ui.leave-cinema-esc', 'Leave cinema (Esc)'), 'aria-label': l10n('workbench.ui.exit-cinema', 'Exit cinema') }) : null;
    shell.append(...(titled ? [titleBar()] : []), main, ...(exitCinema ? [exitCinema] : []));
    app.append(shell);
    // Each region renders inside its own error boundary: a throw shows one line and a retry there, nowhere else.
    // The files' tree is the Files tab, drawn in its own boundary (and drawn while the tab is not shown: what opens a
    // file from it, a test or a link, finds it there). Apps and Connections are drawn while their tab is the dock's.
    const drawNav = () => guard('nav', nav, renderNav, logEvent);
    const drawTree = () => { explorer.replaceChildren(); guard('files', explorer, renderExplorer, logEvent); };
    let navMark = drawNav(), appsTab = null;
    const drawApps = () => { appsPanel.replaceChildren(); appsTab = guard(shellLabels.apps, appsPanel, el => renderAppsTab(el, appsTabContext()), logEvent) ?? null; };
    navSelect = () => { navMark?.(); appsTab?.select?.(); if (graphButton) {
            const on = graphShown();
            graphButton.classList.toggle('active', on);
            if (on)
                graphButton.setAttribute('aria-current', 'page');
            else
                graphButton.removeAttribute('aria-current');
        } for (const b of pinsBox.querySelectorAll('.rail-pin'))
        b.classList.toggle('active', pinShown(b.dataset.pin)); };
    drawTree();
    if (dock.tab === 'git')
        void guard('git', gitPanel, renderGit, logEvent);
    if (dock.tab === 'apps' && !shared)
        drawApps();
    // The regions that show the focused pane's place, drawn again alone when focus moves into another folder (refocus).
    redrawPlaceRegions = driveMoved => {
        if (driveMoved) {
            nav.replaceChildren();
            navMark = drawNav();
        }
        drawTree();
        paintLeft();
        gitPanel.replaceChildren();
        if (dock.tab === 'git')
            void guard('git', gitPanel, renderGit, logEvent);
    };
    let leftMounted = null, leftDispose = null, filesHeadCache = null;
    const unmountLeft = () => { try {
        leftDispose?.();
    }
    catch (e) {
        logEvent(l10n('workbench.ui.left-dock-value', 'Left dock: {value}', { value: e?.stack ?? e }), true);
    } leftDispose = null; leftMounted = null; };
    // A desktop's put-away panel mounts nothing; a phone's drawer is ready to be dragged open.
    const leftLive = phone || leftOpen;
    const homeLabel = l10n('workbench.ui.go-home', 'Home');
    const navActions = [{ id: 'home', icon: 'home', label: homeLabel, run: goHome }, { id: 'search', icon: 'search', label: searchLabel, run: () => { if (phone && drawer)
            setDrawer(null); openSearchSheet(); } }, ...(shared ? [] : [{ id: 'graph', icon: 'graph', label: graphLabel, run: () => { restore(); leaveDrawer(); openGraphSheet(); } }])];
    const filesHeader = () => {
        const pane = focusedPane(), { drive: source, cwd } = placeOf(pane);
        if (!source)
            return { title: shellLabels.files, actions: [] };
        const top = cwd ?? '', canEmpty = inTrash(top) && typeof source.removeFolder === 'function';
        const key = `${source.id}\n${source.name}\n${top}\n${canEmpty}`;
        if (filesHeadCache?.key === key && lhead.querySelector('.panel-header-title')?.firstChild === filesHeadCache.title)
            return filesHeadCache;
        const crumbs = [{ name: source.name, path: '', title: address(source.id, '') }, ...top.split('/').filter(Boolean).map((name, i, all) => {
            const p = all.slice(0, i + 1).join('/');
            return { name, path: p, title: address(source.id, p) };
        })];
        const title = createHeaderBreadcrumbs(crumbs, {
            fullTitle: address(source.id, top),
            onNavigate: dir => moveExplorerTo(pane, source, dir),
            openMenu,
        });
        const actions = [
            ...(top ? [{ id: 'up-folder', icon: 'arrow-up', label: l10n('workbench.ui.up-one-folder', 'Up one folder'), run: () => moveExplorerTo(pane, source, parentOf(top)) }] : []),
            ...(canEmpty ? [{ id: 'empty-trash', icon: 'trash', class: 'trash-empty', label: l10n('workbench.ui.empty-trash', 'Empty trash'), title: l10n('workbench.ui.remove-every-delete-in-the-trash', 'Remove every delete in the Trash for good'), run: () => void emptyTrash(source) }] : []),
        ];
        return filesHeadCache = { key, title, actions };
    };
    const paintLeft = () => {
        const contributed = panels.list('left'), gitOffered = gitTabWanted(focusedPane(), () => paintLeftDock?.());
        leftTabs.replaceChildren(...shellTabs.filter(t => t.dataset.dock !== 'git' || gitOffered), ...contributed.map(p => dockTab(p.key, panelIcon(p), p.label)));
        const leftPanel = panels.get(dock.tab) ?? (String(dock.tab ?? '').startsWith('#') ? contributed.find(p => `#${p.id}` === dock.tab) ?? null : null), shown = leftLive && leftPanel?.region === 'left' ? leftPanel : null;
        // The dock keeps the tab the person last chose. A tab that nothing offers (a contributed one whose pane lost
        // the focus, a name no tab has) gives way to the navigation, so the dock is never blank.
        // The chosen tab is not replaced, only given way to on screen: a pane that repaints (a save re-registers its
        // tabs under the file's owner) must not take the person's Tree tab away with a momentary gap in the list.
        // So does the git tab while the rail does not offer it: the person's choice comes back with the tab.
        const offered = shared ? ['nav', 'files'] : SHELL_LEFT_TABS;
        const fallback = !shown && (dock.tab === 'git' ? !gitOffered : !offered.includes(dock.tab) && !contributed.some(p => p.key === dock.tab || `#${p.id}` === dock.tab));
        const visible = shown ? null : fallback ? 'nav' : dock.tab;
        gitPanel.hidden = visible !== 'git';
        nav.hidden = visible !== 'nav';
        filesPanel.hidden = visible !== 'files';
        appsPanel.hidden = visible !== 'apps';
        const on = shown?.key ?? visible;
        for (const t of leftTabs.querySelectorAll('[data-dock]')) {
            t.classList.toggle('active', t.dataset.dock === on);
            t.setAttribute('aria-selected', String(t.dataset.dock === on));
        }
        // The header: the tab's name and, on its right, the tab's own buttons. The navigation's is the CommandAGI
        // title with Search beside it; the Files tab renders its start-truncated path breadcrumbs directly in the header.
        lhead.dataset.tab = shown ? 'panel' : visible;
        if (!shown && visible === 'files') {
            const fh = filesHeader();
            setPanelHeader(lhead, fh.title, fh.actions);
        }
        else {
            filesHeadCache = null;
            const actions = shown ? [] : visible === 'nav' ? navActions : visible === 'apps' ? appsTab?.actions ?? [] : [];
            setPanelHeader(lhead, shown?.label ?? shellLabels[visible] ?? '', actions);
        }
        leftBody.hidden = !shown;
        leftBody.setAttribute('aria-label', shown?.label ?? 'panel');
        if ((shown?.key ?? null) === leftMounted)
            return;
        unmountLeft();
        leftBody.replaceChildren();
        if (!shown)
            return;
        leftMounted = shown.key;
        const key = shown.key, d = guard(shown.label, leftBody, el => shown.render(el), logEvent);
        if (typeof d === 'function')
            leftDispose = d;
        else if (d?.then)
            d.then(f => { if (typeof f !== 'function')
                return; if (leftMounted === key)
                leftDispose = f;
            else
                f(); });
    };
    paintLeft();
    paintLeftDock = paintLeft;
    const offLeft = panels.subscribe(paintLeft);
    onCleanup(() => { offLeft(); unmountLeft(); disposePanelHeader(lhead); paintLeftDock = null; });
    // The last tab gone (Details with nothing selected, no panel of the pane's own): the dock gives its width to the
    // panes, and a phone's sheet shuts. The first tab back: the dock is where the person left it.
    // A phone's sheet shuts only when the tabs stay gone: a view that mounts again (its run's files changed) takes its
    // tabs away and gives them back within a moment, and a sheet under a person's hand must not close for that.
    // The bar's ◨ shows while the right region has a tab, with the tab-dot when one of them has something new.
    let sheetShut = 0;
    const rightEmptied = empty => {
        clearTimeout(sheetShut);
        if (empty && phone && drawer === 'right')
            sheetShut = setTimeout(() => { if (region?.empty() && drawer === 'right')
                setDrawer(null); }, SHEET_EMPTY_MS);
        shell.toggleAttribute('data-right-empty', !!empty);
        resize();
    };
    onCleanup(() => clearTimeout(sheetShut));
    const dotWatch = phone && typeof MutationObserver === 'function' ? new MutationObserver(() => shell.toggleAttribute('data-right-dot', !!rtabs.querySelector('.tab-dot'))) : null;
    dotWatch?.observe(rtabs, { childList: true, subtree: true });
    onCleanup(() => dotWatch?.disconnect());
    let region = null;
    region = rightRegion = panelRegion(panels, 'right', { tabs: rtabs, body: rbody, log: logEvent, wanted: () => right.tab, choose: key => { right.tab = key; persistUI(); }, head: rhead, onEmpty: e => { if (region)
            rightEmptied(e); } });
    rightEmptied(region.empty());
    // Whatever writes the details (a pane's draw, a selection in a view that does not draw the window again), the tab
    // follows what is there.
    const detailsWatch = typeof MutationObserver === 'function' ? new MutationObserver(() => rightRegion?.paint()) : null;
    detailsWatch?.observe(details, { childList: true });
    onCleanup(() => { detailsWatch?.disconnect(); region.dispose(); });
    syncOverlay();
    return { nav, detail, right: details, seq: renderSeq };
}
/**
 * Show the world at `id` (its address) in a world pane: the focused one, or one opened where it is. A world that is
 * not on the pane's search path moves the pane to the folder that holds it (its worlds/ folder's), where it is.
 */
function openWorld(id) {
    if (isDesign({ address: id }))
        places.showDesign(id);
    const moved = !worldsHere().some(w => w.id === id) && isAddress(id) ? catalogFolderOf(id, 'worlds') ?? folderOf(id) : null;
    const place = moved ? { source: driveOf(moved), cwd: addressPath(moved) } : {};
    // A world opening fresh: nothing of mine yet, so the world's suggested selection (if that unit exists) applies.
    // The world the pane already shows keeps what the person picked and where they look: its file's own open, or its
    // twin's start, can land after a click on a unit (2026-11-01: the CNC's card closed under the person's hand).
    const world = worldsHere().find(w => w.id === id), suggested = world?.view?.selected;
    const fresh = { world: id, selected: world?.units.some(u => u.uid === suggested) ? suggested : null };
    noteOpen({ kind: 'world', path: id });
    if (current().kind !== 'world')
        return void show('world', { ...place, ...fresh });
    Object.assign(current(), place);
    if (current().world !== id) {
        Object.assign(current(), fresh);
        for (const k of ['camera', 'quality', 'walls'])
            delete current()[k];
    }
    render();
}
/**
 * "new world…" (new-world-modal.js over createWorld / createOperation): opens the calm, centered New World modal
 * offering starter templates, workspace worlds/designs, blank worlds, and collapsible advanced options.
 */
function addWorld() {
    const pane = current(), from = currentWorld(pane.kind === 'world' ? pane : { ...placeFrom(pane) });
    const ctx = worldOpContext(from, pane);
    const look = lookScope(pane), drive = look.drive;
    const designs = !drive ? [] : (projectFiles(look.key, look.list).paths ?? [])
        .filter(p => /\.3d\.tsx$/i.test(p))
        .map(p => ({ ref: address(drive.id, look.root ? joinPath(look.root, p) : cleanPath(p)), name: p.split('/').pop().replace(/\.3d\.tsx$/i, '') }));
    const drives = Object.values(sources).filter(s => s?.id && !/^picked:/.test(s.id)).map(s => ({ id: s.id, name: s.name }));
    const start = drive ? { drive: drive.id, path: look.root ?? '' } : null;
    openNewWorldModal({
        worlds: worldsHere(pane),
        currentWorld: from,
        designs,
        previewPath: name => {
            const folder = keepFolder(pane);
            return folder ? freeWorldAddress(folder, name) : null;
        },
        chooseFile: drives.length ? async initialValue => {
            const answer = await fileDialog({
                title: l10n('workbench.ui.nw-choose-source', 'Choose a design or world'),
                body: l10n('workbench.ui.nw-choose-source-body', 'Pick a .3d.tsx design or world.tsx file, or enter its path or address.'),
                drives,
                start,
                list: (d, p) => sources[d].list(p),
                accept: name => /\.(3d|world)\.tsx$/i.test(name) || /^world\.tsx$/i.test(name),
                initialValue,
            });
            return !answer ? undefined : typeof answer === 'string' ? answer : address(answer.drive, answer.path);
        } : null,
        async create({ name, from: sourceRef, blank, description, space }) {
            if (blank) {
                const at = await ctx.freeAddress(name);
                await ctx.edit(ws => createWorld(ws, { address: at, name, ...(description ? { description } : {}), ...(space ? { space } : {}), units: [] }));
                return { world: at };
            }
            const res = await createOperation.run({ name, from: sourceRef }, ctx);
            if (description && res?.world)
                await ctx.edit(ws => ({ ...ws, worlds: ws.worlds.map(w => w.id === res.world ? { ...w, description } : w) }));
            return res;
        },
    }).then(r => { if (r?.world) openWorld(r.world); }).catch(e => toast(e, true));
}
/**
 * "simulate": a simulated run of the current world (`reality: simulation`, beside it), never a second world. Its units
 * join as their channels connect in the simulation; nothing reaches hardware. The world's view then shows that run.
 */
async function simulateHere() {
    const pane = current(), world = currentWorld(pane.kind === 'world' ? pane : { ...placeFrom(pane) });
    if (!world)
        return toast(l10n('workbench.ui.no-world-here-to-simulate', 'There is no world here to simulate: open one first'), true);
    try {
        const run = await startRun(world, 'simulation', { title: l10n('workbench.ui.name-simulated', '{name} (simulated)', { name: world.name }) });
        toast(l10n('workbench.ui.simulated-run-id-of-name', 'Simulated run {id} of {name}: connect its units in the simulation; nothing reaches hardware', { id: run.id, name: world.name }));
        // The pane shows the twin it asked for, also when a physical run of the world opened after it (a connected bus).
        if (pane.kind === 'world')
            pickLiveRun(paneIdOf(pane), world.id, run.id);
        openWorld(world.id);
    }
    catch (e) {
        toast(e, true);
    }
}
/** The focused pane's element, keyed by its id across renders, for an op panel (op-panel.js). */
function paneAt(pid = activeTab().focus) {
    return { key: pid, element: document.querySelector(`.pane-area > .pane[data-pane="${pid}"]`) ?? document.querySelector('.pane-area') ?? document.body };
}
/**
 * What the world's operations act on in this page (domain/world/world-operations.js): the world a pane shows, edited
 * as this browser's draft of its file (saved into its code on save); a new world is a draft in the pane's folder (else
 * the user level).
 */
function worldOpContext(world, pane = current()) {
    const human = message => Object.assign(Error(message), { human: true });
    return {
        world, worlds: worldsHere(pane),
        async definition(ref) {
            const at = places.resolve(world.address, ref);
            if (!at)
                throw human(l10n('workbench.ui.ref-does-not-read', '{ref} does not read as a path or an address', { ref }));
            const def = await places.deviceAt(at);
            if (!def)
                throw human(l10n('workbench.ui.no-device-definition-at-addr', 'No device definition at {addr}', { addr: at }));
            return { address: at, def };
        },
        edit(change) {
            // The place may be reading its folders again (a save just forgot them): the world shown is in the set it edits.
            const read = here(pane).set, set = world && !read.worlds.some(w => w.id === world.id) ? { ...read, worlds: [...read.worlds, world] } : read, before = new Set(set.worlds);
            for (const w of change(set).worlds)
                if (!before.has(w))
                    keepWorldEdit(w);
            render();
        },
        freeAddress(name) {
            const folder = keepFolder(pane);
            if (!folder)
                throw human(l10n('workbench.ui.nowhere-here-can-keep-a-copy', 'Nowhere here can keep a copy of {name}: open a folder you can write, or sign in', { name }));
            return freeWorldAddress(folder, name);
        },
        placeInModel: file => writeModelPart(world, file),
        // A design a world is made from: a ref from the pane's folder, or an address.
        async design(ref) {
            const folder = placeOf(pane).folder, at = (folder && places.resolve(`${folder}/.here`, ref)) || ref, v = await places.designAt(at);
            if (!v?.design)
                throw human(v?.error ?? l10n('workbench.ui.addr-places-no-units', '{addr} places no units', { addr: at }));
            return v.design;
        },
        async writeModel(modelAt, code) {
            const loc = locate(modelAt);
            if (!loc?.source.write)
                throw human(l10n('workbench.ui.addr-cannot-be-written-here', '{addr} cannot be written here', { addr: modelAt }));
            await loc.source.write(loc.path, new TextEncoder().encode(code), { expect: null });
            invalidate(modelAt);
            forgetWorldModels(modelAt);
        },
        say: (key, english, values) => resolveLabel(`${WORLD_ROOT}.errors.${key}`, english, values),
    };
}
/** What the world's op panels offer to pick: the device definitions and the worlds along the pane's search path. */
function worldPicks(world, pane = current()) {
    const drives = Object.values(sources).filter(s => s?.id && !/^picked:/.test(s.id)).map(s => ({ id: s.id, name: s.name }));
    return {
        definition: {
            // The product a BOM selected first, then the candidates, the placeholder last (models.js candidates). For a
            // unit's change of device, only the definitions that share a channel format with its device now: its grants
            // and runs name its channels. "Choose…" still names any definition file.
            options: (values = {}) => {
                const defs = defsHere(pane), unit = values.unit ? world?.units.find(u => u.uid === values.unit) : null, own = unit ? defs[unit.deviceAddress] : null;
                const formats = own ? formatsOf(own) : [];
                return candidates(defs).filter(d => !formats.length || d === own || formatsOf(d).some(f => formats.includes(f)))
                    .map(d => ({ value: world ? refFrom(world.address, d.address) : d.address, label: [d.name ?? nameOf(folderOf(d.address)), formatsOf(d).join(', '), d.where ?? d.address].filter(Boolean).join(' · ') }));
            },
            // Any definition file anywhere, named by a ref from the world's file or an address (docs/addresses.md).
            async choose(multiple, value) {
                const now = locate(world.address), from = now ? { drive: now.source.id, path: now.path.split('/').slice(0, -1).join('/') } : null;
                const answer = await fileDialog({ title: l10n('workbench.ui.a-device-definition', 'A device definition'), body: l10n('workbench.ui.a-path-from-this-world-s-file', 'A path from this world\'s file (../../devices/<name>/definition.tsx) or an address (cloud://home/user-commandagi/global/devices/<name>/definition.tsx)'), drives, start: from, list: (d, p) => sources[d].list(p), accept: name => catalogFile('devices', name), initialValue: typeof value === 'string' ? value : '' });
                return !answer ? undefined : typeof answer === 'string' ? answer : refFrom(world.address, address(answer.drive, answer.path));
            },
        },
        world: {
            options: () => [
                ...worldsHere(pane).map(w => ({ value: w.id, label: w.name })),
                ...STARTER_WORLD_DESIGNS.map(d => ({ value: d.ref, label: d.slug })),
            ],
            async choose(multiple, value) {
                const answer = await fileDialog({ title: l10n('workbench.ui.nw-choose-source', 'Choose a design or world'), body: l10n('workbench.ui.nw-choose-source-body', 'Pick a .3d.tsx design or world.tsx file, or enter its path or address.'), drives, start: null, list: (d, p) => sources[d].list(p), accept: name => /\.(3d|world)\.tsx$/i.test(name) || /^world\.tsx$/i.test(name), initialValue: typeof value === 'string' ? value : '' });
                return !answer ? undefined : typeof answer === 'string' ? answer : address(answer.drive, answer.path);
            },
        },
        unit: { options: () => (world?.units ?? []).map(u => ({ value: u.uid, label: `${u.name} · ${u.uid}` })), value: () => world?.units.some(u => u.uid === pane.selected) ? pane.selected : undefined },
        group: { options: () => (world?.groups ?? []).map(g => ({ value: g.uid, label: `${g.name} · ${g.uid}` })), value: () => world?.groups?.some(g => g.uid === pane.selected) ? pane.selected : undefined },
        // Which run of a follow policy's leader leads: the twin, the physical run, or a recorded run's folder (replay).
        leaderRun: { options: () => [{ value: 'twin', label: l10n('workbench.ui.leader-run-twin', 'Twin: the world\'s open simulated run') }, { value: 'physical', label: l10n('workbench.ui.leader-run-physical', 'Physical: the world\'s open physical run') }] },
        // A part to mount: the 3D documents in the pane's folder (as the palette lists its files), or any one named.
        part: {
            options: () => {
                const look = lookScope(pane), drive = look.drive;
                return !world || !drive ? [] : (projectFiles(look.key, look.list).paths ?? []).filter(p => /\.3d\.(tsx|py|rs)$/i.test(p))
                    .map(p => ({ value: refFrom(world.address, address(drive.id, look.root ? joinPath(look.root, p) : cleanPath(p))), label: p }));
            },
            async choose(multiple, value) {
                const now = locate(world.address), from = now ? { drive: now.source.id, path: now.path.split('/').slice(0, -1).join('/') } : null;
                const answer = await fileDialog({ title: l10n('workbench.ui.a-part-to-mount', 'A part to mount'), body: l10n('workbench.ui.a-3d-document-from-this-world', 'A 3D document: a path from this world\'s file (../../Gripper.3d.tsx) or an address'), drives, start: from, list: (d, p) => sources[d].list(p), accept: name => /\.3d\.(tsx|py|rs)$/i.test(name), initialValue: typeof value === 'string' ? value : '' });
                return !answer ? undefined : typeof answer === 'string' ? answer : refFrom(world.address, address(answer.drive, answer.path));
            },
        },
    };
}
/** The git door of a pane's drive as the git operations take it (domain/world/git-operations.js). */
function gitOpContext(pane = focusedPane()) {
    const { drive: d, cwd: folder } = placeOf(pane);
    const post = async (op, body) => {
        if (typeof d?.git !== 'function')
            throw Object.assign(Error(l10n('workbench.ui.no-git-on-this-drive', 'The files here have no git: open a folder of this computer or of your account')), { human: true });
        return (await d.git('POST', op, { folder, body })).json();
    };
    return {
        createBranch: name => post('branch', { name }),
        addRemote: remote => post('remote/add', remote),
        fork: to => post('fork', { to }),
    };
}
/**
 * What a device definition's operations act on in this page (domain/world/device-operations.js): the definition as
 * read, and its code, into which an edit is written at once (a definition has no draft).
 */
function deviceOpContext(def) {
    return {
        device: def,
        async edit(change) {
            await places.deviceAt(def.address);
            const doc = places.json(def.address)?.doc;
            if (!doc)
                throw Object.assign(Error(l10n('workbench.ui.no-device-definition-at-addr', 'No device definition at {addr}', { addr: def.address })), { human: true });
            await places.writeCode(def.address, change(doc));
            places.forget(def.address);
            render();
        },
        say: (key, english, values) => resolveLabel(`${DEVICE_ROOT}.errors.${key}`, english, values),
    };
}
/** "add a channel…" on a definition this page can write: the definition's `addChannel` operation in its op panel. */
function addChannelTo(def, anchor = null) {
    openOperation(paneAt(), addChannelOperation, deviceOpContext(def), { messages: DEVICE_MESSAGES, anchor, onDone: r => toast(l10n('workbench.ui.channel-added-to-name', 'Channel {id} added to {name}', { id: r.channel, name: def.name })) }).catch(e => toast(e, true));
}
/** "edit the definition…": its name, maker, model and size, written into its definition.tsx at once. */
function editDefinitionTo(def, anchor = null) {
    openOperation(paneAt(), editDefinitionOperation, deviceOpContext(def), { messages: DEVICE_MESSAGES, anchor, onDone: () => toast(l10n('workbench.ui.the-definition-was-changed', 'The definition was changed')) }).catch(e => toast(e, true));
}
/** A channel row's "change…": that channel's direction, medium, format, transport, encoding or joints, written at once. */
function editChannelOf(def, channel, anchor = null) {
    openOperation(paneAt(), editChannelOperation, deviceOpContext(def), { messages: DEVICE_MESSAGES, initial: { id: channel.id }, anchor, onDone: r => toast(l10n('workbench.ui.channel-changed-in-name', 'Channel {id} changed in {name}', { id: r.channel, name: def.name })) }).catch(e => toast(e, true));
}
/** A channel row's "remove this channel…": the channel written out of the definition's code. */
function removeChannelOf(def, channel, anchor = null) {
    openOperation(paneAt(), removeChannelOperation, deviceOpContext(def), { messages: DEVICE_MESSAGES, initial: { id: channel.id }, anchor, onDone: r => toast(l10n('workbench.ui.channel-removed-from-name', 'Channel {id} removed from {name}', { id: r.channel, name: def.name })) }).catch(e => toast(e, true));
}
/** Whether this page can write a definition's file (what ships and a shared link are read-only). */
const writableDefinition = def => !!def?.address && !sharing() && !!locate(def.address)?.source.write;
/**
 * A release of a pane's folder as the release operation takes it (domain/world/release-operations.js): the page's own
 * host makes it (files.js HostSource.release). A refusal names each check that failed or could not run.
 */
function releaseOpContext(pane = focusedPane()) {
    const { drive: d, cwd: folder } = placeOf(pane);
    return { async makeRelease(rev, note) {
            if (typeof d?.release !== 'function')
                throw Object.assign(Error(l10n('workbench.ui.a-release-is-made-by-this-computer', 'A release is made by this computer\'s host: open a folder of this computer')), { human: true });
            try {
                return await d.release(folder, { rev, note });
            }
            catch (e) {
                const bad = (e.checks ?? []).filter(c => c.status === 'failed' || c.status === 'skipped' || c.status === 'unverified');
                throw Object.assign(Error(bad.length ? l10n('workbench.ui.not-released-checks', 'Not released: {checks}', { checks: bad.map(c => `${c.file} · ${c.id} ${c.status === 'failed' ? l10n('workbench.ui.verdict-failed', 'Failed') : c.status === 'unverified' ? l10n('workbench.ui.verdict-unverified', 'Parts not verified') : l10n('workbench.ui.verdict-not-run', 'Not run')}${c.reason ? ` (${c.reason})` : ''}`).join('; ') }) : e.message), { human: true });
            }
        } };
}
/**
 * "new device definition…": the definition's `newDefinition` operation in its op panel. It writes
 * `devices/<folder>/definition.tsx` in the pane's folder (else the user level), as code, and shows it.
 */
function newDefinitionIn(pane = focusedPane(), anchor = null) {
    const human = message => Object.assign(Error(message), { human: true });
    const ctx = {
        async create(name, doc) {
            const folder = keepFolder(pane);
            if (!folder)
                throw human(l10n('workbench.ui.nowhere-here-can-keep-a-definition', 'Nowhere here can keep a device definition: open a folder you can write, or sign in'));
            const at = address(folder, `devices/${name}/definition.tsx`), loc = locate(at);
            if (await loc.source.read(loc.path).then(() => true, () => false))
                throw human(resolveLabel(`${DEVICE_ROOT}.errors.definitionTaken`, DEVICE_MESSAGES.errors.definitionTaken, { at: `devices/${name}/definition.tsx` }));
            await places.writeCode(at, doc, null);
            places.forget(at);
            return at;
        },
        say: (key, english, values) => resolveLabel(`${DEVICE_ROOT}.errors.${key}`, english, values),
    };
    openOperation(paneAt(), newDefinitionOperation, ctx, { messages: DEVICE_MESSAGES, anchor, onDone: r => openDefinition(r.definition) }).catch(e => toast(e, true));
}
/** A definition in code (`devices/<name>/definition.tsx`) opens as the definition it declares, in a devices pane. */
function openDefinition(addr) {
    const state = { definitionFile: addr, channel: null };
    if (current().kind !== 'devices')
        return void show('devices', state);
    Object.assign(current(), state);
    render();
}
/**
 * A definition as its own view (a devices pane's `definitionFile`): what it declares, its channels and "add a
 * channel…"; a file that declares nothing yet is declared here first, as a world in code is.
 */
function renderDefinition({ detail }, pane) {
    const addr = pane.definitionFile, file = addr.split('/').slice(-3).join('/'), read = places.json(addr);
    const back = button(l10n('workbench.ui.all-devices', 'All devices'), () => { pane.definitionFile = null; render(); }, { class: 'quiet' });
    const code = button(l10n('workbench.ui.open-the-code', 'Open the code'), () => openCodeOf(addr), { class: 'quiet' });
    if (read === undefined) {
        // Drawn while it is read: scheduleRender draws again once it is.
        drewLoading = true;
        return void detail.append(header(file, null, [back]), h('div', { class: 'detail-body' }, markLoading(null, { ariaLabel: l10n('workbench.ui.reading-file', 'Reading {file}…', { file }) })));
    }
    if (read.error)
        return empty(detail, l10n('workbench.ui.file-does-not-read', '{file} does not read', { file }), read.error, [code, back]);
    if (read.empty) {
        const name = addr.split('/').at(-2), declare = act(async () => { await places.writeCode(addr, blankDefinition(name), read.version ?? null); places.forget(addr); render(); });
        return empty(detail, l10n('workbench.ui.file-declares-no-device-yet', '{file} declares no device yet', { file }), l10n('workbench.ui.a-definition-in-code-says-its-channels', 'It is a device definition in code: what you do here is written into it at once. It starts with a name and no channels; add its channels next.'), [
            button(l10n('workbench.ui.declare-the-device-name', 'Declare the device {name}', { name }), declare, { class: 'primary', 'data-declare-device': '' }), code, back]);
    }
    const def = places.device(addr);
    if (!def)
        return empty(detail, l10n('workbench.ui.file-does-not-read', '{file} does not read', { file }), l10n('workbench.ui.it-declares-no-valid-device-definition', 'It runs, but what it declares is not a valid device definition. Open the code to see why.'), [code, back]);
    const canWrite = writableDefinition(def);
    const edit = canWrite ? tool('pencil', l10n('workbench.ui.edit-the-definition', 'Edit the definition…'), e => editDefinitionTo(def, e.currentTarget), { title: l10n('workbench.ui.edit-the-definitions-name-maker-model-and-size', 'Edit the definition\'s name, maker, model and size (written into its definition.tsx)'), 'data-operation-open': 'editDefinition' }) : null;
    const add = canWrite ? tool('plus', l10n('workbench.ui.add-a-channel', 'Add a channel…'), e => addChannelTo(def, e.currentTarget), { title: l10n('workbench.ui.add-a-channel-to-this-definition', 'Add a channel to this device definition (written into its definition.tsx)'), 'data-operation-open': 'addChannel' }) : null;
    // The bar's tools are glyphs (docs/regions.md § toolbars); the empty states above keep their words.
    detail.append(header(def.name, addr, [tool('arrow-left', l10n('workbench.ui.all-devices', 'All devices'), () => { pane.definitionFile = null; render(); }), toolSep(), add, edit, developerMode() ? tool('code', l10n('workbench.ui.open-the-code', 'Open the code'), () => openCodeOf(addr)) : null]));
    const body = h('div', { class: 'detail-body stack' });
    const channels = def.channels ?? [];
    const acts = c => canWrite ? h('td', { class: 'row-actions' },
        button(l10n('workbench.ui.change', 'Change…'), e => editChannelOf(def, c, e.currentTarget), { class: 'quiet', title: l10n('workbench.ui.change-channel-id', 'Change channel {id} (written into its definition.tsx)', { id: c.id }), 'data-operation-open': 'editChannel', 'data-channel-change': c.id }),
        button(l10n('workbench.ui.remove-this-channel', 'Remove this channel…'), e => removeChannelOf(def, c, e.currentTarget), { class: 'quiet', title: l10n('workbench.ui.remove-channel-id', 'Remove channel {id} from this definition (written out of its definition.tsx)', { id: c.id }), 'data-operation-open': 'removeChannel', 'data-channel-remove': c.id })) : null;
    const headings = [l10n('workbench.ui.channel', 'Channel'), l10n('workbench.ui.direction', 'Direction'), l10n('workbench.ui.medium', 'Medium'), l10n('workbench.ui.format', 'Format'), l10n('workbench.ui.transport', 'Transport'), ...(canWrite ? [''] : [])];
    const table = channels.length ? h('table', { class: 'definition-channels' }, h('thead', {}, h('tr', {}, headings.map(s => h('th', {}, s)))),
        h('tbody', {}, channels.map(c => h('tr', { 'data-channel': c.id }, [c.id, c.dir, c.medium, c.format, c.transport ?? '—'].map(v => h('td', {}, String(v))), acts(c)))))
        : h('p', { class: 'muted', 'data-no-channels': '' }, l10n('workbench.ui.no-channels-yet-a-channel-is', 'No channels yet. A channel is a way the device takes commands or gives records, video, audio or bytes: add one.'));
    body.append(h('section', { class: 'card' }, h('h3', {}, l10n('workbench.ui.channels', 'Channels')), table), h('section', { class: 'card' }, h('h3', {}, l10n('workbench.ui.definition', 'Definition')), definitionCard(def, { addChannel: false })));
    detail.append(body);
}
/** The focused pane's declared operations as palette commands: each opens its op panel. */
function declaredOperationCommands() {
    const pane = focusedPane(), out = [];
    const command = (id, category, op, messages, open, run) => ({ id, title: resolveLabel(op.label, messages.operations[op.id].label) + '…', category, params: op.params, open, run });
    if (typeof placeOf(pane).drive?.git === 'function')
        out.push(command('git.new-branch', 'git', createBranchOperation, GIT_MESSAGES, () => openOperation(paneAt(), createBranchOperation, gitOpContext(pane), { messages: GIT_MESSAGES, onDone: () => render() }).catch(e => toast(e, true)), args => createBranchOperation.run(args, gitOpContext(pane))));
    // A release of the pane's folder: made by this computer's host, then opened.
    if (typeof placeOf(pane).drive?.release === 'function' && !sharing()) {
        const d = placeOf(pane).drive;
        out.push(command('release.make', 'release', makeReleaseOperation, RELEASE_MESSAGES, () => openOperation(paneAt(), makeReleaseOperation, releaseOpContext(pane), { messages: RELEASE_MESSAGES, onDone: r => { toast(l10n('workbench.ui.released-file', 'Released: {file}', { file: r.release })); openFileAt(r.release, () => { }, { source: d }); } }).catch(e => toast(e, true)), args => makeReleaseOperation.run(args, releaseOpContext(pane))));
    }
    const world = pane?.kind === 'world' && !sharing() ? currentWorld(pane) : null;
    if (!world)
        return out;
    const ctx = worldOpContext(world, pane);
    for (const { op, id } of WORLD_PALETTE.filter(p => p.when(world)))
        out.push(command(id, 'world', op, WORLD_MESSAGES, () => openOperation(paneAt(), op, ctx, { messages: WORLD_MESSAGES, pick: worldPicks(world, pane), onDone: r => { if (r?.uid) {
                focusedPane().selected = r.uid;
                render();
            } } }).catch(e => toast(e, true)), args => op.run(args, ctx)));
    // The selected unit's definition, when this page can write its file.
    const unit = world.units.find(u => u.uid === pane.selected), def = unit ? defsHere(pane)[unit.deviceAddress] : null;
    if (writableDefinition(def))
        out.push(command('device.add-channel', 'device', addChannelOperation, DEVICE_MESSAGES, () => addChannelTo(def), args => addChannelOperation.run(args, deviceOpContext(def))));
    return out;
}
/**
 * A palette pick of a command that takes arguments: its op panel (op-panel.js). A declared operation opens its own;
 * a shell command's fields are labelled `workbench.params.<command id>.<field>` (English: the field's `title`).
 */
async function openCommandParams(c) {
    if (c.open)
        return void c.open();
    const pane = focusedPane();
    // What a picked field offers (the worlds, the templates here) is read first: the list is whole when it is drawn.
    if (JSON.stringify(c.params ?? {}).includes('dashboard'))
        places.want(pane, 'dashboards');
    await places.ready(pane).catch(() => { });
    const world = pane?.kind === 'world' ? currentWorld(pane) : null;
    const drives = Object.values(sources).filter(s => s?.id && !/^picked:/.test(s.id)).map(s => ({ id: s.id, name: s.name }));
    const look = lookScope();
    openParams(paneAt(), {
        id: c.id, title: commandTitle(c), schema: c.params, initial: c.defaults?.() ?? {},
        labelOf: (field, s) => resolveLabel(`workbench.params.${c.id}.${field}`, s.title ?? field),
        valueLabel: (field, raw, v) => resolveLabel(`workbench.paramValues.${c.id}.${field}.${v}`, String(v)),
        anchor: null,
        pick: {
            world: { options: () => worldsHere(pane).map(w => ({ value: w.id, label: w.name })) },
            unit: { options: () => (world?.units ?? []).map(u => ({ value: u.uid, label: `${u.name} · ${u.uid}` })) },
            // The picker's order: the owner's named examples first (orderedTemplates).
            dashboard: { options: () => orderedTemplates().map(t => ({ value: t.address ?? t.id, label: [t.name, t.dashboard.group, t.where === 'user' ? l10n('workbench.ui.yours', 'Yours') : t.where === 'global' ? null : t.where].filter(Boolean).join(' · ') })) },
            file: {
                async choose(multiple, value) {
                    const answer = await fileDialog({ title: l10n('workbench.ui.a-file', 'A file'), body: l10n('workbench.ui.a-path-in-the-folder-or-an-address', 'A path in the folder, or an address'), drives, start: look.drive ? { drive: look.drive.id, path: look.root ?? '' } : null, list: (d, p) => sources[d].list(p), initialValue: typeof value === 'string' ? value : '' });
                    return !answer ? undefined : typeof answer === 'string' ? answer : address(answer.drive, answer.path);
                },
            },
        },
        apply: args => commands.run(c.id, args, commandContext()),
    }).catch(e => toast(e, true));
}
/**
 * A standalone world file (export world) into the focused pane's folder, as a draft until saved; then open it. Its
 * refs are kept as written: absolute ones name the same files anywhere; relative ones are read from its new place.
 */
function importWorldFile() { fileInput(CODE_EXTENSIONS.map(x => `.${x}`).join(','), actFiles(async (files) => {
    // A world file is code: it runs in the page's sandbox (in its own language) and is read as the world it declares.
    const language = CODE_EXTENSIONS.find(x => files[0].name.toLowerCase().endsWith(`.${x}`)) ?? 'tsx';
    const doc = (await (await codeDocuments()).runCodeDocument(`world.${language}`, await files[0].text())).doc, folder = keepFolder();
    if (!doc)
        throw Object.assign(Error(l10n('workbench.ui.path-declares-no-world-yet', '{path} declares no world yet', { path: files[0].name })), { human: true });
    if (!folder)
        throw Error(l10n('workbench.ui.nowhere-here-can-keep-a-copy', 'Nowhere here can keep a copy of {name}: open a folder you can write, or sign in', { name: doc.name ?? files[0].name }));
    const at = freeWorldAddress(folder, doc.name ?? files[0].name.replace(codeFile('', 'i'), '')), next = importWorld(here().set, doc, { address: at }), w = next.worlds.at(-1);
    places.setDraft(w);
    openWorld(w.id);
})); }
/** A unit in a devices pane: selected, its details shown (a world's unit and the network tab open it). */
function openUnit(key) { const state = { selected: key, channel: null }; revealState('right'); if (current().kind !== 'devices')
    return void show('devices', state); Object.assign(current(), state); render(); }
/**
 * One channel of a unit (`<unit key>`, channel id): the unit selected in a devices pane, and its channel's tab in the
 * right dock (devices-app.js channelPanel; docs/regions.md § a unit's channel tab). There is no channel pane.
 */
function openChannel(unit, id) {
    const state = { selected: unit, channel: { unit, id } };
    drawer = null;
    revealState('right', '#channel');
    if (current().kind !== 'devices')
        return void show('devices', state);
    Object.assign(current(), state);
    render();
}
/**
 * The left dock's first tab, the navigation sidebar (navbar.js): the person's pins, the organisations, and what was
 * opened lately, each a section that folds from its head. Apps, Files and Connections are tabs of their own and Search
 * is a rail button (renderShell). The shell says what exists and how to open it; navbar.js draws it. Returns the
 * sidebar's `select()`, which re-marks the focused pane's row when focus moves (refocus).
 */
/** A circle on the rail (renderShell): the app opens as the Apps tab opens it, a document app on its Home. */
function openPinnedApp(id) {
    if (id.startsWith('home:'))
        return void openAppHome(id.slice(5), { recents: 'open' });
    show(id);
}
/** The organisation pages the sidebar asked for (by cursor): a redraw of the sidebar does not ask again. */
const organisationPages = new Map();
function renderNav(nav) {
    const shown = { selected: ref => { const tab = current(); return (ref.kind === 'world' && tab.kind === 'world' && tab.world === ref.path) || (ref.kind === 'unit' && tab.kind === 'world' && `${tab.world}/${tab.selected}` === ref.path) || (ref.kind === 'file' && tab.kind === 'files' && tab.selected === ref.path); } };
    const person = account.me?.id ? `acct:user:${account.me.id}` : null;
    return renderNavbar(nav, {
        shown,
        // A share view lists no accounts; elsewhere the sidebar asks for one page at a time, after it is drawn.
        organizations: cloud.signedIn && !share.token ? after => (organisationPages.get(after ?? '') ?? organisationPages.set(after ?? '', manageableAccounts({ token: pageToken ?? '', after })).get(after ?? '')).then(page => ({ next: page.nextCursor, orgs: page.accounts.filter(x => x.id !== person).map(x => ({ id: x.id, name: x.name ?? x.id, icon: x.icon ?? null, current: x.id === cloud.account })) })).catch(() => ({ next: null, orgs: [] })) : null,
        currentOrganization: () => cloud.organisation && cloud.account ? { id: cloud.account, name: cloud.names?.[cloud.account] ?? cloud.account, current: true } : null,
        ownAccount: () => ({ name: account.me?.name ?? account.me?.handle ?? l10n('workbench.ui.you', 'You') }),
        workIn: id => void (async () => { setWorkingAccount(id); await reloadAccount(); })().catch(e => toast(e, true)),
        // The person's folds of the nav's sections, kept with the dock in the UI state.
        folds: dockFolds('')
    });
}
/**
 * The left dock's folds, kept with the dock in the UI state (not a setting): the nav's sections, folded only, and a
 * side list's sections (apps-tab.js `apps:<id>`, connections-tab.js `conn:<id>`), either way.
 */
function navFolds(saved) {
    // The nav's sections (navbar.js). A literal here, not a module constant: the saved UI state is read at boot,
    // above where such a constant would be defined.
    const sections = ['pinned', 'orgs', 'recent'];
    return Object.fromEntries(Object.entries(saved ?? {}).filter(([id, v]) => sections.includes(id) ? v === true : /^(apps|conn):./.test(id) && typeof v === 'boolean'));
}
/** A `folds` for a list of the left dock (navbar.js, side-list.js): its sections' ids under `prefix` in `dock.folds`. */
function dockFolds(prefix) {
    return { get: id => !!dock.folds?.[prefix + id], set: (id, folded) => { dock.folds = navFolds({ ...dock.folds, [prefix + id]: folded }); persistUI(); } };
}
/**
 * + New (the dock's foot): the Drive's "+ New" items (bundled part `new-menu`, react/apps/new-menu.jsx) in the shell's
 * one menu, above the foot's row; each section is a level of its own beside it. What it makes is written in the focused
 * pane's folder and opened; the part unmounts when the menu and any sheet it opened have closed.
 */
let newMenuOpen = null;
function openNewMenu(row, { focus = false } = {}) {
    if (newMenuOpen || justClosed('new'))
        return;
    // The menu's anchor is `pin`, a stand-in pinned over the + circle, since the rail is drawn again on each render and
    // the circle pressed may be gone by the time the part has its items.
    const r = row.getBoundingClientRect(), pin = h('div', { style: { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, pointerEvents: 'none', visibility: 'hidden' } });
    const trigger = () => document.querySelector('.rail-new');
    const box = h('div', { class: 'new-menu-part', hidden: true });
    const { drive, cwd } = placeOf(focusedPane());
    let dispose = null;
    const done = () => { if (newMenuOpen !== box)
        return; newMenuOpen = null; try {
        dispose?.();
    }
    catch { } box.remove(); pin.remove(); };
    const at = p => joinPath(cwd, p);
    const newMenu = {
        done,
        show: (items, { onClose }) => {
            openMenu(pin, items, { class: 'nav-menu', beside: true, key: 'new', focus, opener: trigger, onPick: leaveDrawer, onClose: () => { trigger()?.setAttribute('aria-expanded', 'false'); onClose(); } });
            // After the open: opening closes the menu that was open, and its close says "false".
            trigger()?.setAttribute('aria-expanded', 'true');
        },
        where: async () => {
            if (!drive?.write)
                throw Error(l10n('workbench.ui.new-menu-read-only', 'This folder is read only: open a folder you can write to'));
            return { folder: cwd, taken: (await drive.list(cwd)).map(e => e.name) };
        },
        write: async (p, bytes) => { await drive.write(at(p), bytes, { expect: null }); places.forget(address(drive.id, at(p))); },
        open: (p, editorId, { folder = false } = {}) => {
            const editor = editorId && editorRegistry.get(editorId) ? editorId : null;
            if (!folder)
                return openFileAt(at(p), q => { if (editor)
                    openWith(q, editor); }, { source: drive, editor });
            replacePane(focusedPane(), { kind: 'files', source: drive.id, cwd: at(p), selected: null });
            render();
        }
    };
    document.body.append(pin, box);
    newMenuOpen = box;
    mountPart('new-menu', box, { ...partContext(), services: { ...partContext().services, newMenu } })
        .then(d => { if (newMenuOpen === box)
        dispose = d;
    else
        d?.(); }, e => { done(); toast(e, true); });
}
/**
 * The shell's sheets (docs/regions.md § sheets, sheet.js): Search (Mod+Shift+F) and Connections. A sheet is a
 * modal on a desktop and a bottom sheet on a phone; what it opens goes where the sidebar would have put it (the focused
 * pane when it is empty, else a new tab), and the sheet closes.
 */
/** A drive whose root is walked whole (a folder this browser opened, picked files, a link, this browser): not a home. */
const walkableRoot = d => /^(folder|picked|share|browser):/.test(d?.id ?? '');
/**
 * What search, quick open and the suggested actions look through for a pane: the files of the folder it is in (never
 * a whole home folder, an account's home or what ships). Paths are relative to that folder; `open(path)` opens one
 * where it is, `recent(n)` the recent files under it.
 */
function lookScope(pane = focusedPane()) {
    const { drive: d, cwd, folder } = placeOf(pane), root = cwd;
    const source = !d ? null : cwd ? folderSource(folder) : walkableRoot(d) ? d : null;
    return { key: source ? folder : `none:${d?.id}`, source, root, drive: d, folder, name: cwd ? cwd.split('/').pop() : d?.name ?? '',
        // A drive root too big to walk whole (a home folder): the folders in use first, within a budget (drive-walk.js).
        // The signed-in account's own drive is quick open's second list (cloudQuickOpen), not this one.
        list: () => source ? walk(source) : d && !cwd && typeof d.list === 'function' && d.id !== ownAccount()?.source?.id
            ? walkDriveRoot(d, { recent: recentsIn(allRecents(), scopeOf(d), 400).filter(r => r.source === d.id).map(r => r.path) })
            : Promise.resolve([]),
        recent: n => !d ? [] : recentsIn(allRecents(), scopeOf(d), 400).filter(r => r.source === d.id && within(r.path, root)).map(r => root ? relativeTo(r.path, root) : r.path).slice(0, n),
        open: (path, opts = {}) => openFileAt(root ? joinPath(root, path) : cleanPath(path), () => { }, { source: d, ...opts }) };
}
function openSearchSheet({ query = '' } = {}) {
    const look = lookScope(), pane = focusedPane();
    searchSheetQuery = typeof query === 'string' ? query : '';
    const wasOpen = openSheetNow();
    let worldsRepaint = null;
    const handle = openSheet({ id: 'search', title: l10n('workbench.ui.search-anchor', 'Search'), render: (body, sheet) => renderSearchSheet(body, sheet, {
            storeKey: `commandagi-searches:${look.drive?.id ?? look.key}`,
            initialQuery: searchSheetQuery,
            onQueryChange: q => { searchSheetQuery = q; urlSync?.sync(); },
            files: () => { const f = projectFiles(look.key, look.list); return f.paths ?? f.fresh; },
            suggestionInputs: repaint => { if (worldsRepaint !== repaint) { if (worldsRepaint) placesHeard.delete(worldsRepaint); worldsRepaint = repaint; placesHeard.add(repaint); } return { worlds: worldsHere(pane).map(w => ({ id: w.id, name: w.name })), ...(accountRecentsFor(repaint) ?? {}), recent: look.recent(20), paths: pathsForSuggestions(look, repaint) }; },
            onRecents: fn => onRecents(fn),
            worlds: () => worldsHere(pane).map(w => ({ id: w.id, name: w.name, real: realWorld(w) })),
            apps: pickerApps,
            hoverApp: hoverAppAttrs,
            locate: accountSignedIn ? q => fetch(`/platform/v1/locate?q=${encodeURIComponent(q)}&limit=20`, { headers: pageToken ? { 'x-commandagi-window': pageToken } : {}, cache: 'no-store' }).then(r => r.ok ? r.json() : { domains: {} }).then(j => j?.domains ?? {}) : null,
            open: { file: path => look.open(path), world: id => openWorld(id), app: id => show(id), page: href => openPage(href), web: q => openWebSearch(q) }
        }) });
    handle.onClose(() => { searchSheetQuery = ''; if (worldsRepaint) { placesHeard.delete(worldsRepaint); worldsRepaint = null; } });
    if (wasOpen === handle && query)
        handle.repaint();
    urlSync?.sync({ immediate: true });
    return handle;
}
/**
 * Open or focus the Global Graph as a regular main-content view/pane (kind: 'graph').
 * Defaults to the global accessible graph (folder: '') unless an explicit folder filter is provided.
 */
function openGraphSheet({ section = 'space', query = '', pinned = null, camera = null, kinds = null, edges = null, period = '', folder = null, node = null } = {}) {
    if (openSheetNow())
        openSheetNow().close({ force: true });
    const safeSection = GRAPH_SHEET_SECTIONS.includes(section) ? section : 'space';
    for (const tab of openTabs())
        for (const [id, pane] of Object.entries(tab.panes))
            if (pane.kind === 'graph') {
                const prev = pane.graph ?? {};
                pane.graph = {
                    ...prev,
                    section: safeSection || prev.section || 'space',
                    ...(query ? { query } : {}),
                    ...(Array.isArray(pinned) ? { pinned: [...pinned] } : {}),
                    ...(camera ? { camera } : {}),
                    ...(Array.isArray(kinds) ? { kinds: [...kinds] } : {}),
                    ...(Array.isArray(edges) ? { edges: [...edges] } : {}),
                    ...(period ? { period } : {}),
                    ...(typeof folder === 'string' ? { folder } : {}),
                    ...(node ? { selected: node, focusNode: node } : {}),
                };
                activeId = tab.id;
                tab.focus = id;
                const liveApi = live.get(id)?.data?.api;
                if (liveApi) {
                    if (safeSection)
                        liveApi.selectSection(safeSection);
                    if (query)
                        liveApi.setQuery(query);
                    liveApi.repaint();
                }
                dock = { ...dock, tab: '#graph' };
                drawer = null;
                render();
                urlSync?.sync({ immediate: true });
                return;
            }
    const tab = activeTab(), from = tab.panes[tab.focus];
    const graphPane = {
        ...freshPane('graph', placeFrom(from)),
        graph: {
            section: safeSection,
            query: typeof query === 'string' ? query : '',
            pinned: Array.isArray(pinned) ? [...pinned] : [],
            selected: node ?? null,
            focusNode: node ?? null,
            camera: camera ?? null,
            kinds: Array.isArray(kinds) ? [...kinds] : [],
            edges: Array.isArray(edges) ? [...edges] : [],
            period: period ?? '',
            folder: typeof folder === 'string' ? folder : '',
        },
    };
    if (paneIds(tab.root).length === 1 && isBlank(tab.panes[tab.focus]))
        tab.panes[tab.focus] = graphPane;
    else
        placeTab(makeTab(tabId++, graphPane));
    dock = { ...dock, tab: '#graph' };
    drawer = null;
    render();
    urlSync?.sync({ immediate: true });
}
/** Render the Global Graph pane (graph-sheet.js) full-width in the main area and hoist its controls to the LHS dock. */
function renderGraphPage({ detail, paneId }) {
    const pane = current();
    detail.append(header(l10n('workbench.ui.rail-graph', 'Graph')));
    const body = h('div', { class: 'detail-body editor-host graph-page' });
    detail.append(body);
    const entry = live.claim(paneId, 'graph', () => {
        const node = h('div', { class: 'live-surface graph-live-surface' });
        const paneOf = () => tabs.map(t => t.panes[paneId]).find(Boolean) ?? pane;
        const graphState = () => paneOf().graph ?? (paneOf().graph = { section: 'space', query: '', pinned: [], selected: null, focusNode: null, camera: null, kinds: [], edges: [], period: '', folder: '' });
        const graphViewPane = () => {
            const p = paneOf(), g = graphState();
            return {
                ...p,
                filesView: fileView({
                    of: 'graph',
                    kinds: Array.isArray(g.kinds) ? g.kinds : [],
                    edges: Array.isArray(g.edges) ? g.edges : [],
                    period: g.period ?? '',
                    folder: typeof g.folder === 'string' ? g.folder : '',
                    ...(g.focusNode ? { node: g.focusNode } : {}),
                }),
            };
        };
        const sourceGraph = createSourceGraph({ kindOf: nodeKindOf, codeReaders: loadCodeReaders });
        let api = null;
        let repaintRaf = 0;
        const scheduleRepaint = () => {
            if (typeof requestAnimationFrame !== 'function' || matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
                api?.repaint?.();
                return;
            }
            if (repaintRaf) return;
            repaintRaf = requestAnimationFrame(() => {
                repaintRaf = 0;
                api?.repaint?.();
            });
        };
        const liveGraph = createLiveGraph({
            load: (q, { after, signal }) => typeof q === 'string'
                ? platformGet(`${q}${after ? `&after=${encodeURIComponent(after)}` : ''}`, { signal })
                : sourceGraph(q, { after, signal }),
            changed: scheduleRepaint,
            active: () => node.isConnected,
            watch: changed => {
                const source = placeOf(paneOf()).drive;
                return typeof source?.watch === 'function' ? source.watch(changed, { path: '' }) : () => {};
            },
        });
        const readPaneGraph = () => {
            const vp = graphViewPane();
            const q = viewQuery(vp), look = lookScope({ ...vp, cwd: '' });
            const source = placeOf(vp).drive, candidates = new URLSearchParams(q);
            candidates.delete('node');
            candidates.delete('depth');
            const data = liveGraph.read(`${look.key}\n${q}`, /^cloud:\/\//.test(source?.id ?? '') ? `/me/graph?${candidates}` : { source, query: candidates });
            const focusId = q.get('node');
            return focusId ? graphNeighborhood(data, { node: focusId, depth: Number(q.get('depth') ?? 1), source: source?.id }) : data;
        };
        const readPaneEmbeddings = () => {
            const vp = graphViewPane(), source = placeOf(vp).drive;
            if (!/^cloud:\/\//.test(source?.id ?? ''))
                return null;
            return mapData(vp, scheduleRepaint).points;
        };
        const init = graphState();
        api = renderGraphSheet(node, null, {
            key: paneId,
            read: readPaneGraph,
            embeddings: readPaneEmbeddings,
            filter: { checked: () => graphState().kinds ?? [], set: next => { graphState().kinds = Array.isArray(next) ? [...next] : []; api?.repaint?.(); urlSync?.sync(); } },
            edgeFilter: { checked: () => graphState().edges ?? [], set: next => { graphState().edges = Array.isArray(next) ? [...next] : []; api?.repaint?.(); urlSync?.sync(); } },
            period: { value: () => graphState().period ?? '', set: next => { graphState().period = next ?? ''; api?.repaint?.(); urlSync?.sync(); } },
            folder: () => graphState().folder ?? '',
            theme: () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
            reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
            retry: () => void liveGraph.refresh({ clear: true }),
            loadMore: () => void liveGraph.loadMore(),
            open: target => openMapPoint(paneOf(), target),
            picture: target => target.fileId && isAddress(target.address) ? preview(target.address, { width: 320, height: 180 }) : null,
            glyph: target => target.missing ? 'question' : target.folder ? 'folder' : target.entity ? 'globe' : MAP_GLYPHS[String(target.type ?? '').toLowerCase()] ?? 'file',
            graphConfig: loadGraphConfig(),
            initialSection: init.section ?? 'space',
            initialQuery: init.query ?? '',
            initialPinned: Array.isArray(init.pinned) ? init.pinned : [],
            initialCamera: init.camera ?? null,
            onConfigChange: bundle => { if (bundle?.display) saveGraphConfig(bundle.display); },
            onStateChange: st => {
                const p = paneOf();
                p.graph = { ...(p.graph ?? {}), ...st };
                if (!share.token)
                    layoutStore().setItem('commandagi-layout', JSON.stringify({ tabs, activeId }));
                urlSync?.sync();
            },
        });
        return {
            node,
            data: { api, liveGraph, lease: 0 },
            dispose: () => {
                if (repaintRaf) cancelAnimationFrame(repaintRaf);
                repaintRaf = 0;
                liveGraph.dispose();
                api();
            },
        };
    });
    // Hoist Graph search, filters, pinned nodes and display controls into the Workbench LHS dock (no inner sidebar).
    const owner = `view:${paneId}`;
    railPass.get(owner)?.add('graph');
    panels.contribute(owner, {
        id: 'graph',
        region: 'left',
        label: () => l10n('workbench.ui.rail-graph', 'Graph'),
        icon: 'graph',
        order: 20,
        title: l10n('workbench.ui.graph-sheet-subtitle', 'Spherical space'),
        render: el => entry.data.api.mountPanel(el),
    });
    placeLive(body, entry.node);
    dropEarly(detail);
    const lease = entry.data.lease = (entry.data.lease ?? 0) + 1;
    queueMicrotask(() => {
        if (entry.node.isConnected) {
            entry.data.liveGraph?.resume();
            entry.data.api?.repaint?.();
        }
    });
    onCleanup(() => setTimeout(() => { if (entry.data.lease === lease) entry.data.liveGraph?.suspend(); }, 0));
}
/**
 * The apps a person can pick (the Apps tab, the rail's pins, Search): every app listed here, and every document editor — one that can
 * start a new document (the 3D editor, draw, paint, the video editor …; docs/wave-j.md §23) opens on a new document —
 * unless it declares `showInAppPicker: false`. Names are the registries' (the locale's). `id` is what `show` takes.
 */
const pickerApps = () => {
    const apps = appRegistry.list().filter(a => a.showInAppPicker && listed(a)).map(a => ({ id: a.id, name: appName(a), icon: a.icon }));
    const taken = new Set(apps.map(a => a.id));
    // An editor with a Home opens on it (docs/home.md); one without starts a new document.
    const editors = editorRegistry.all().filter(e => (e.untitled || e.home) && e.showInAppPicker !== false && !taken.has(e.id) && appOn(e.id)).map(e => ({ id: e.home ? `home:${e.id}` : `editor:${e.id}`, name: appLabel(e.id, e.name), icon: e.icon ?? 'file' }));
    return [...apps, ...editors];
};
/** The editor id of a picker id whose Home lists its files (`home:<id>`): a document app of the Apps tab; else null. */
const documentAppOf = pickerId => pickerId.startsWith('home:') && homeOfApp(pickerId.slice(5))?.list === 'files' ? pickerId.slice(5) : null;
/**
 * What the Apps tab (apps-tab.js) asks of the shell: the picker's apps, its order, hidden set and filters (personal
 * settings `workbench.apps.order|hidden|filters`), and each document app's recent files. Those are its Home's own "My
 * <things>" (homeList: the files of its kinds in the focused pane's drive) for Updated, Created and Name, and the
 * person's recents (recents.js) for Opened. "In this folder" keeps the ones under the focused pane's folder.
 */
/** Intent-triggered hover/focus preloading: immediately preloads JS+CSS and after 60 ms dwell warms top-of-fold data. */
let _hoverPrefetch = null;
function hoverAppAttrs(pickerId) {
    const id = normalizeAppId(pickerId);
    if (!id)
        return {};
    _hoverPrefetch ??= createHoverPrefetcher();
    return _hoverPrefetch.attrs(id, {
        preload: () => void preloadApp(id).catch(() => { }),
        prefetch: () => void prefetchAppData(id, {
            signedIn: accountSignedIn,
            headers: pageToken ? { 'x-commandagi-window': pageToken } : undefined,
        }),
    });
}
function appsTabContext() {
    const save = (key, value) => void updateSetting(personalLevel(), key, value).then(() => render(), err => toast(err, true));
    const menuAt = (e, rows) => { if (rows.length)
        openMenu({ x: e.clientX, y: e.clientY }, rows); };
    const fileRow = (source, path, sub) => ({ key: `${source?.id ?? ''}\n${path}`, path, name: shownName(path), sub, icon: kindIcon(path), run: e => openFileAt(path, () => { }, { source, split: splitClick(e) }),
        // The menu every file row of the sidebar has: open in split or here, pin (a pin names a file of the focused pane's drive), then the file's own.
        menu: e => menuAt(e, [{ label: l10n('workbench.ui.open-in-split', 'Open in split'), glyph: '', run: () => openFileAt(path, () => { }, { source, split: true }) }, { label: l10n('workbench.ui.open-in-this-pane', 'Open in this pane'), glyph: '', run: () => openHere(path, () => { }, { source }) }, ...(source && source === placeOf(focusedPane()).drive ? pinMenuItems({ kind: 'file', path }) : []), ...(source ? fileMenuRows(source, path) : [])]) });
    const recent = async (pickerId, { n, sort, scope }) => {
        const id = documentAppOf(pickerId), home = id && homeOfApp(id);
        if (!home)
            return { rows: [], more: false };
        const pane = focusedPane(), { drive, cwd } = placeOf(pane);
        const here = (source, path) => scope !== 'folder' || (source === drive?.id && within(path, cwd));
        // The person's opens of the app's kinds, on any drive, newest first: what they worked on lately.
        const seen = new Set(), opened = [];
        for (const e of allRecents()) {
            const k = `${e.source}\n${e.path}`;
            if (seen.has(k) || !fileRows([{ path: e.path }], home.ext).length || !here(e.source, e.path))
                continue;
            seen.add(k);
            opened.push({ key: k, source: e.source, path: e.path, name: shownName(e.path), updated: e.t, opened: e.t, hint: parentOf(e.path) || '/' });
        }
        const done = rows => ({ rows: rows.slice(0, n).map(r => fileRow(r.source && typeof r.source === 'object' ? r.source : sourceFor(r.source), r.path, r.hint)), more: rows.length > n });
        if (sort === 'opened')
            return done(opened);
        // The Home's own list (no repaint of ours: the Home's pane keeps its own). Its walk of a big drive is within a
        // budget, so the files opened lately join it: a file edited deep in the drive is still among the recent ones.
        const list = homeList(home, pane, null);
        // A sidebar never waits on a long walk: the recent opens show now, and the walk (kept) joins a later draw.
        await Promise.race([list.wait(), new Promise(r => setTimeout(r, opened.length ? 1500 : 8000))]);
        const { status, rows, error } = list.read();
        if (status === 'error' && !opened.length)
            throw Error(error);
        const look = list.look, listed = (status === 'error' ? [] : rows).map(r => ({ key: `${look.drive?.id ?? ''}\n${joinPath(look.root, r.ref)}`, source: look.drive, path: joinPath(look.root, r.ref), name: r.name, created: r.created, updated: r.updated, hint: r.hint || '/' })).filter(r => here(look.drive?.id, r.path));
        const byKey = new Map(listed.map(r => [r.key, r]));
        for (const o of opened) {
            const r = byKey.get(o.key);
            byKey.set(o.key, r ? { ...r, updated: Math.max(r.updated ?? 0, o.updated) } : o);
        }
        return done(sortRows([...byKey.values()].map(r => ({ ...r, id: r.key })), sort, currentLocale()));
    };
    return {
        apps: () => pickerApps().map(a => ({ ...a, home: !!documentAppOf(a.id) })),
        get order() { return setting('workbench.apps.order') ?? []; },
        get hidden() { return setting('workbench.apps.hidden') ?? []; },
        setOrder: ids => save('workbench.apps.order', ids),
        setHidden: ids => save('workbench.apps.hidden', ids),
        filter: id => appFilter(setting('workbench.apps.filters')?.[id]),
        setFilter: (id, f) => save('workbench.apps.filters', { ...setting('workbench.apps.filters') ?? {}, [id]: appFilter(f) }),
        recent,
        openHome: (pickerId, { recents = 'open' } = {}) => openAppHome(pickerId.replace(/^home:/, ''), { recents }),
        openApp: id => show(id),
        hoverApp: hoverAppAttrs,
        folds: dockFolds(''),
        openMenu: (anchor, items) => openMenu(anchor, items, { align: 'end' }),
        selected: pickerId => { const p = focusedPane(); return pickerId.startsWith('home:') ? p?.home === pickerId.slice(5) : p?.kind === pickerId; }
    };
}
/** The route Connections shows (`/app/connections`, `?i=<id>`: a connection's own sheet). */
let connectionsRoute = null;
/** Whether a Connections route is one integration's own page (`/app/connections/<id>`), not the list. */
const onePlugin = route => /^\/app\/connections\/[^/?#]+/.test(route ?? '');
/**
 * Connections: opens the ComputaCo-style floating Settings & Connections modal directly on the Connections view
 * (mounting `/app/connections` inside the modal's right sheet, with zero sidebar or main pane takeover).
 * Nothing here holds a secret: each integration connects through its own flow (OAuth on the platform, a key form that
 * posts to it). An agent's skills are not here: they are found in the agent's config (its page's Skills).
 */
function openConnections({ route = null } = {}) {
    if (route)
        connectionsRoute = route;
    openSheetNow()?.close({ force: true });
    return showSettingsModal('connections', { route: connectionsRoute ?? '/app/connections' });
}
/**
 * The signed-in account's connections, as the Connections tab lists them: the integrations with at least one account
 * (`GET /platform/v1/integrations`, the person's own scope: `{ integrations: [{ id, label, connections: [{ id, label,
 * nickname, providerAccountId, status, meta }] }] }`, the catalog the Connections sheet reads). Kept a short while, so
 * the shell's redraws do not ask again; `refreshConnections()` drops it (the sheet closed: something may have changed).
 */
const CONNECTIONS_TTL = 30_000;
let connectionsCache = null;
function loadConnections() {
    if (connectionsCache && Date.now() - connectionsCache.at < CONNECTIONS_TTL)
        return connectionsCache.answer;
    const answer = fetch('/platform/v1/integrations', { headers: pageToken ? { 'x-commandagi-window': pageToken } : {}, cache: 'no-store' })
        .then(r => r.ok ? r.json() : r.json().catch(() => ({})).then(j => { throw Error(j?.error ?? l10n('workbench.ui.http-status', 'HTTP {status}', { status: r.status })); }))
        .then(j => (j?.integrations ?? []).filter(e => e.connections?.length).map(e => ({
        id: e.id, name: e.label, icon: null,
        accounts: e.connections.map(c => ({
            id: c.id,
            label: c.nickname || c.label || (c.providerAccountId && !c.providerAccountId.startsWith('~') ? c.providerAccountId : null) || l10n('workbench.ui.connections-tab-unnamed-account', 'Account'),
            // `ok` while it is in service; else `expired` (reconnect it) or `error` (the platform's catalogUi words).
            status: c.status === 'connected' && c.meta?.reconnectReason !== 'sign-in-ended' ? 'ok' : c.status === 'expired' || c.meta?.reconnectReason === 'sign-in-ended' ? 'expired' : 'error',
            picture: typeof c.meta?.picture === 'string' ? `/platform/v1/connections/${encodeURIComponent(c.id)}/picture` : null
        }))
    })));
    connectionsCache = { at: Date.now(), answer };
    // A failed read is not kept: the next draw asks again.
    answer.catch(() => { if (connectionsCache?.answer === answer)
        connectionsCache = null; });
    return answer;
}
function refreshConnections() {
    connectionsCache = null;
}
/** The Connections sheet at one integration's page, and at one of its accounts (`?account=<id>`, scrolled to and marked). */
function configureConnection(integrationId, accountId = null) {
    openConnections({ route: `/app/connections/${encodeURIComponent(integrationId)}${accountId ? `?account=${encodeURIComponent(accountId)}` : ''}` });
}
/** Add a connection: the sheet's list, or one integration's page (its "Connect another account" row). */
function addConnection(integrationId = null) {
    openConnections({ route: integrationId ? `/app/connections/${encodeURIComponent(integrationId)}` : '/app/connections' });
}
/** The app that shows an integration's accounts (apps.json `connections`: Email shows Gmail and Outlook mail). */
const connectionApp = integrationId => appRegistry.list().find(a => a.connections?.includes(integrationId) && listed(a)) ?? null;
/**
 * A connection's surface, where a press on it in the Connections tab goes. The rule: the app that declares the
 * integration in its `connections` (apps.json) opens; else the integration's own page (`/app/connections/<id>`: its
 * accounts, their level, its skills) opens in a pane, not in the sheet. The sheet stays for configuring.
 */
function openConnectionSurface(integrationId, accountId = null) {
    const app = connectionApp(integrationId);
    if (app) {
        hideSettingsModal();
        return void show(app.id);
    }
    const route = `/app/connections/${encodeURIComponent(integrationId)}${accountId ? `?account=${encodeURIComponent(accountId)}` : ''}`;
    openConnections({ route });
}
/** What the focused pane shows of the connections: an integration's page, at one account or none. */
function connectionShown() {
    const p = focusedPane();
    const m = p?.kind === 'connections' && /^\/app\/connections\/([^/?#]+)(?:\?(.*))?$/.exec(p.route ?? '');
    if (m)
        return { integrationId: decodeURIComponent(m[1]), accountId: new URLSearchParams(m[2] ?? '').get('account') };
    return null;
}
/** The Connections tab's context (connections-tab.js). */
function connectionsTabContext() {
    const save = (key, value) => void updateSetting(personalLevel(), key, value).then(() => render(), err => toast(err, true));
    return {
        load: loadConnections,
        configure: configureConnection,
        add: addConnection,
        openSurface: openConnectionSurface,
        get order() { return setting('workbench.connections.order') ?? []; },
        get hidden() { return setting('workbench.connections.hidden') ?? []; },
        setOrder: ids => save('workbench.connections.order', ids),
        setHidden: ids => save('workbench.connections.hidden', ids),
        folds: dockFolds(''),
        // A local host is signed in through its own account key (cloud.signedIn), a hosted page through its sign-in.
        get signedIn() { return accountSignedIn || !!cloud.signedIn; },
        current: connectionShown
    };
}
/**
 * The bundled app that shows `page`, mounted in a sheet rather than a pane (Connections): the mount a pane gives it, with no header
 * or dock tabs to contribute to. A page the app itself shows stays in the sheet (`setRoute`, then mounted again, as a
 * pane does on a route change); any other page closes the sheet and opens where pages open. Returns dispose.
 */
function mountAppIn(el, page, routeOf, setRoute, { onLeave = null } = {}) {
    // The app is the one that shows the page (its id and name are the registry's, whatever they are called now).
    const app = appForPage(pageApps(), page)?.app, appId = app?.id;
    if (!app?.mount) {
        el.append(notice(l10n('workbench.ui.nothing-in-this-workbench-answers-href', 'Nothing in this workbench answers {href}', { href: page }), 'error'));
        return null;
    }
    let dispose = null, gone = false;
    const leave = onLeave ?? (() => openSheetNow()?.close());
    const navigate = href => {
        const found = appForPage(pageApps(), openTarget(href) ?? href);
        if (found?.app.id === appId) {
            setRoute(found.route);
            return void mount();
        }
        leave();
        openPage(href);
    };
    function mount() {
        if (gone)
            return;
        const was = dispose;
        void Promise.resolve(was).then(d => typeof d === 'function' && d(), () => { });
        const node = h('div', { class: 'live-surface sheet-surface' });
        el.replaceChildren(node);
        const scope = scopeHere(focusedPane());
        dispose = Promise.resolve().then(() => app.mount(node, { source: scope.source, surface: { header: null, setPanels: () => { }, noPanels: true }, services: { confirm: confirmDialog, prompt: promptDialog, toast, log: m => logEvent(m), clock: windowClock.forPane('sheet') }, toast, log: m => logEvent(m),
            route: routeOf(), navigate: href => navigate(href), back: () => false, reveal: null, runs: runServices(), openRoute: href => navigate(href),
            openFile: path => { leave(); openFileAt(toDrivePath(scope, path), () => { }, { source: scope.drive }); }, closePane: leave, openMenu: (anchor, rows) => openMenu(anchor, rows),
            openApp: id => { leave(); if (!appRegistry.has(id))
                return false; show(id); return true; }, worlds: () => [], openWorld: () => false }));
        dispose.catch(e => node.replaceChildren(notice(`${app.name}: ${e.message}`, 'error')));
    }
    mount();
    return () => { gone = true; setRoute(null); void Promise.resolve(dispose).then(d => typeof d === 'function' && d(), () => { }); };
}
const actFiles = fn => async (files) => { try {
    if (files?.length)
        await fn(files);
}
catch (e) {
    toast(e, true);
} };
/**
 * A view's own left tab, as Blender's outliner is (docs/regions.md § left dock): the view contributes it with a precise
 * name and icon, and `draw(el)` writes its rows from this render's data. The registry mounts a tab once per key, so a
 * render that contributes again draws the mounted one in place. A tab the view's pane did not contribute this time
 * (it shows another view now) is withdrawn by renderPane.
 */
const railDraws = new Map(), railPass = new Map();
function sideRail(owner, { draw, ...panel }) {
    const key = panelKey(owner, panel.id), s = railDraws.get(key) ?? { el: null };
    s.draw = draw;
    railDraws.set(key, s);
    railPass.get(owner)?.add(panel.id);
    panels.contribute(owner, { ...panel, region: 'left', render: el => { s.el = el; el.replaceChildren(); s.draw(el); return () => { if (s.el === el)
            s.el = null; }; } });
    if (s.el?.isConnected) {
        // A tab may hold a kept element (the settings tab's account search): drawing again keeps its focus.
        const focused = s.el.contains(document.activeElement) ? document.activeElement : null;
        s.el.replaceChildren();
        draw(s.el);
        if (focused?.isConnected && document.activeElement !== focused)
            focused.focus({ preventScroll: true });
    }
}
/** An outliner's filter: shown only for a list long enough to need one; it hides rows, the view's state keeps it. */
function outlineFilter(el, rows, pane) {
    if (rows < 13)
        return;
    const label = l10n('workbench.ui.filter', 'Filter…'), input = h('input', { class: 'search', placeholder: label, value: pane.filter ?? '', 'aria-label': label });
    const apply = () => { const q = (pane.filter ?? '').toLowerCase(); for (const row of el.querySelectorAll('.outline-row:not(.group)'))
        row.hidden = !!q && !row.textContent.toLowerCase().includes(q); };
    input.addEventListener('input', () => { pane.filter = input.value; apply(); persistUI(); });
    el.prepend(h('div', { class: 'master-header' }, input));
    apply();
}
/** One outliner row: the name, and one quiet token (a state, a reality); `dot` marks a live thing. */
function outlineRow({ name, token = null, title = null, selected = false, dot = null, child = false, group = false, data = {} }, run) {
    return button([dot ? h('span', { class: 'outline-dot', 'data-state': dot }) : null, h('span', { class: 'outline-name' }, name), token ? h('span', { class: 'outline-token' }, token) : null].filter(Boolean), run, { class: 'outline-row' + (selected ? ' selected' : '') + (child ? ' child' : '') + (group ? ' group' : ''), title: title ?? undefined, 'aria-selected': String(selected), ...data });
}
function empty(detail, title, message, actions = []) { detail.append(header(title, message)); const b = h('div', { class: 'detail-body' }, h('div', { class: 'empty' }, h('h2', {}, title), h('p', {}, message), h('div', { class: 'toolbar', style: { marginTop: '20px' } }, actions))); detail.append(b); }
/** The definition a unit renders as, of the pane being drawn (else the focused one); one not read (yet) is the placeholder, labelled. */
function defOf(e, defs = defsHere()) { try {
    return resolveDevice(defs, e);
}
catch (err) {
    return { ...(defs[PROXY] ?? places.device(PROXY) ?? { id: PROXY, fidelity: 'layout-proxy', status: 'proxy' }), name: err.message };
} }
const isReal = hasModel;
/** A definition's model, cached by the definition's address. */
// A definition's model at the values its model is built at (`model.inputs`): each size is its own meshes.
const assetKey = t => t.model?.inputs ? `${t.id}#${JSON.stringify(t.model.inputs)}` : t.id;
/** Whether a world pane on screen places a definition (a load it did not ask for, e.g. a hover prefetch, stays silent). */
const worldShowsDevice = key => shownPanes.some(({ paneId }) => { const p = activeTab().panes[paneId]; return p?.kind === 'world' && (currentWorld(p)?.units ?? []).some(e => assetKey(defOf(e, defsHere(p))) === key); });
/** Fetch type models in view (or about to be: hovering a world); each file is requested once, and a
 * world pane showing it re-renders when it is ready. Idempotent and cheap to call again. */
function loadAssets(items, pane = current()) {
    const defs = defsHere(pane);
    for (const e of items) {
        const t = defOf(e, defs), k = assetKey(t);
        if (!isReal(t) || assets.has(k) || assetErrors.has(k) || assetLoads.has(k))
            continue;
        const from = locate(modelAddress(t));
        assetLoads.set(k, (async () => {
            if (!from)
                throw Error(l10n('workbench.ui.addr-is-not-readable-here', '{addr} is not readable here', { addr: modelAddress(t) }));
            const meshes = isDocumentModel(t) ? await documentModel(k, modelAddress(t)) : parseGLB((await from.source.read(from.path).catch(e => { throw Error(t.model.file === 'model.local.glb' ? l10n('workbench.ui.local-only-model-not-fetched-on', 'Local-only model not fetched on this machine; run scripts/workbench/cad/convert.py {id}', { id: t.id }) : e.message); })).bytes), problems = t.links ? checkLinks(t.links, t.channels, modelNodeNames(meshes)) : [];
            if (problems.length)
                throw Error(problems.join('; '));
            assets.set(k, meshes);
        })().catch(e => assetErrors.set(k, e.message)).finally(() => { assetLoads.delete(k); if (worldShowsDevice(k))
            render(); }));
    }
}
/** A definition's model as meshes, read once (the world view's cache): what a simulation draws its robot or aircraft as. A GLB is parsed, a 3D document in code is built (the 3D service). Null when it does not read. */
async function modelMeshes(t, { scenes = null } = {}) {
    if (!t?.model?.file)
        return null;
    // Every scene of a GLB (a person's bodies: sim-mesh.js skinnedLook) is kept apart from its own scene.
    const k = assetKey(t) + (scenes === 'all' ? '|scenes' : '');
    if (assets.has(k))
        return assets.get(k);
    // A model asked for again while it is read is read once: a factory's units, its people and its robots ask together.
    if (!modelReads.has(k))
        modelReads.set(k, readModelMeshes(t, k, scenes).finally(() => modelReads.delete(k)));
    return modelReads.get(k);
}
/** The models being read now, by their asset key (modelMeshes). */
const modelReads = new Map();
async function readModelMeshes(t, k, scenes) {
    if (isDocumentModel(t)) {
        // A definition read at a unit's values (factory.js definitionAt: `inputs`) is drawn at them too.
        const meshes = await documentModel(k, modelAddress(t), t.model?.inputs ?? t.inputs ?? null);
        assets.set(k, meshes);
        return meshes;
    }
    const from = locate(modelAddress(t));
    if (!from)
        return null;
    const meshes = parseGLB((await from.source.read(from.path)).bytes, { scenes });
    assets.set(k, meshes);
    return meshes;
}
/** A definition's 3D document model, built as its preview builds it; the files it read are kept so a change draws it again. */
async function documentModel(k, addr, inputs = null) {
    const r = await meshesAt(addr, { inputs });
    assetDeps.set(k, r.deps);
    if (!r.meshes)
        throw Error(r.error ?? l10n('workbench.ui.addr-built-no-solids-here', '{addr} built no solids here', { addr }));
    return r.meshes;
}
/** Forget the device models that read `addr` (a 3D document model or a file it imports changed). */
function forgetAssets(addr) {
    let any = false;
    for (const [k, deps] of assetDeps)
        if (deps.some(d => d === addr || inside(d, addr))) {
            assetDeps.delete(k);
            const drawn = assets.delete(k), failed = assetErrors.delete(k);
            any ||= drawn || failed;
        }
    if (any)
        drawWorldPanes();
}
/**
 * The groups' boxes as the world view draws them: what units stand in (a shelf, its levels, a bench, a rack) that
 * declares a size. Drawn like a proxy unit: a group has no device to show and nothing runs on it, but its box is picked
 * like a unit (the outline's row, the details' icons and the group operations act on it).
 */
function placedGroups(world) {
    return (world.groups ?? []).filter(g => g.size_mm).flatMap(g => placedModels([{ ...g, position: g.position ?? [0, 0, 0], rotation: g.rotation ?? 0 }], {})
        .map(m => ({ ...m, id: g.uid, group: g.uid })));
}
/** The units as placed; `poses` (uid -> { key, nodes, root, glow }) moves a unit's nodes and body and lights its parts (pose.js unitPose). */
function placedLayout(items, pane = current(), poses = null) {
    const defs = defsHere(pane);
    return items.flatMap(e => {
        const t = defOf(e, defs), k = assetKey(t), pose = poses?.get(e.uid), key = JSON.stringify([k, e.uid, t.id, e.size_mm, e.position, e.rotation, e.tilt_deg, assets.has(k), pose?.key ?? null]);
        let meshes = placedCache.get(`${k}|${e.uid}`);
        if (meshes?.key !== key) {
            meshes = Object.assign(placedModels([{ ...e, device: t.id }], { devices: defs, assets: new Map(assets.has(k) ? [[t.id, assets.get(k)]] : []), poses: new Map(pose ? [[e.uid, pose]] : []) }), { key });
            placedCache.set(`${k}|${e.uid}`, meshes);
        }
        return meshes;
    });
}
const fidelityLabel = f => ({ 'manufacturer-cad': l10n('workbench.ui.fidelity-manufacturer-cad', 'Manufacturer CAD'), 'open-hardware-cad': l10n('workbench.ui.fidelity-open-hardware-cad', 'Open-hardware CAD'), 'community-cad': l10n('workbench.ui.fidelity-community-model', 'Community model'), 'standard-dimensioned': l10n('workbench.ui.fidelity-standard-dimensioned', 'Standard-dimensioned'), 'layout-proxy': l10n('workbench.ui.fidelity-layout-proxy', 'Layout proxy'), concept: l10n('workbench.ui.fidelity-concept', 'Concept, not built') })[f];
/**
 * A robot definition's physics (docs/devices.md § inertial checks): each dynamics channel's `checkInertials` (and the
 * definition's own dynamics, under the channels its joints are on), the errors and warnings with their numbers, and the
 * density each link has over which volume. Null for a definition with no dynamics.
 */
function physicsBlock(v) {
    // A definition's own dynamics spans the channels its joints are on: it is shown under their ids.
    const channels = [...(v.channels ?? []).filter(c => c.dynamics?.links?.length || c.dynamics?.bodies?.length), ...(v.dynamics?.bodies?.length ? [{ id: [...new Set(Object.values(v.dynamics.joints ?? {}).map(j => j.channel))].join(', '), dynamics: v.dynamics }] : [])];
    if (!channels.length)
        return null;
    return h('div', { class: 'physics', 'data-physics': '' }, channels.map(c => {
        const r = checkInertials(c.dynamics), found = [...r.errors.map(m => ['bad', m]), ...r.warnings.map(m => ['warn', m])];
        const summary = !found.length ? l10n('workbench.ui.physics-inertials-hold', 'The inertials hold') : l10n('workbench.ui.physics-errors-and-warnings', '{errors} errors, {warnings} warnings', { errors: r.errors.length, warnings: r.warnings.length });
        const copy = tool('copy', l10n('workbench.ui.physics-copy-findings', 'Copy the findings'), act(async () => { await navigator.clipboard.writeText(found.map(([k, m]) => `${k === 'bad' ? 'error' : 'warning'}: ${m}`).join('\n') || summary); toast(l10n('workbench.ui.physics-findings-copied', 'Findings copied')); }), { title: l10n('workbench.ui.physics-copy-findings-title', 'Copy this channel\'s physics findings as text') });
        const rows = r.links.map(k => h('tr', { 'data-physics-link': k.after ?? k.node },
            h('td', {}, k.after ?? k.node), h('td', { class: 'num' }, l10n('workbench.ui.physics-kilograms', '{mass} kg', { mass: k.mass_kg })),
            h('td', {}, k.volume_source === 'cad' ? l10n('workbench.ui.physics-volume-cad', 'CAD volume') : k.volume_source === 'hull' ? l10n('workbench.ui.physics-volume-hull', 'Collision hulls') : '—'),
            h('td', { class: 'num' }, k.density_kg_m3 === undefined ? '—' : l10n('workbench.ui.physics-kilograms-per-cubic-metre', '{density} kg/m³', { density: k.density_kg_m3 }))));
        return h('div', { class: 'physics-channel', 'data-physics-channel': c.id },
            h('div', { class: 'physics-head' }, h('h4', {}, l10n('workbench.ui.physics-channel', 'Physics · {channel}', { channel: c.id })), h('span', { class: `badge ${r.errors.length ? 'bad' : r.warnings.length ? 'warn' : 'ok'}`, 'data-physics-summary': '' }, summary), copy),
            found.map(([k, m]) => h('div', { class: 'physics-finding', 'data-finding': k === 'bad' ? 'error' : 'warning' }, h('span', { class: `badge ${k}` }, k === 'bad' ? l10n('workbench.ui.physics-error', 'Error') : l10n('workbench.ui.physics-warning', 'Warning')), h('span', {}, m))),
            h('table', { class: 'physics-links' }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.physics-link', 'Link'), l10n('workbench.ui.physics-mass', 'Mass'), l10n('workbench.ui.physics-volume', 'Volume'), l10n('workbench.ui.physics-density', 'Density')].map(s => h('th', {}, s)))), h('tbody', {}, rows)));
    }));
}
const deviceCard = e => definitionCard(defOf(e));
/** What a definition says of itself: fidelity, maker, size, its file, its source; and the acts this page may take on it (a view with its own "add a channel…" leaves that one out). */
function definitionCard(v, { addChannel = true } = {}) {
    const src = v.source ?? {}, rows = [];
    const row = (k, val) => { if (val !== undefined && val !== null && val !== '')
        rows.push(h('div', { class: 'field' }, h('label', {}, k), h('span', {}, val))); };
    const state = !isReal(v) ? null : assets.has(assetKey(v)) ? 'loaded' : assetErrors.has(assetKey(v)) ? 'failed: ' + assetErrors.get(assetKey(v)) + l10n('workbench.ui.showing-proxy', ' (showing proxy)') : l10n('workbench.ui.loading-showing-proxy', 'Loading… (showing proxy)');
    row(l10n('workbench.ui.fidelity', 'Fidelity'), fidelityLabel(v.fidelity) ?? v.fidelity);
    row(l10n('workbench.ui.status', 'Status'), v.status === 'selected' ? l10n('workbench.ui.selected', 'Selected') : v.status);
    row(l10n('workbench.ui.manufacturer', 'Manufacturer'), v.manufacturer);
    row(l10n('workbench.ui.model', 'Model'), v.model_number);
    // The size the frame is drawn at, and whether that size is a claim: the generic frame says so, so a person never
    // reads 300 mm as this machine's measured envelope. A model draws its own geometry, so it is never the generic
    // frame, even when it states no size of its own.
    const frame = frameSize(v), mm = xs => xs.map(x => Math.round(x)).join(' × ');
    row(l10n('workbench.ui.size-mm', 'Size / mm'), frame.from === 'generic' ? v.model ? null : l10n('workbench.ui.generic-frame-no-published-dimensions', '{size} · generic frame, no published dimensions', { size: mm(frame.size) }) : mm(frame.size));
    row(l10n('workbench.ui.price', 'Price'), v.price_usd ? money(v.price_usd) : null);
    row(l10n('workbench.ui.interface', 'Interface'), v.interface);
    row(l10n('workbench.ui.firmware', 'Firmware'), v.firmware ? h('span', { class: 'selectable', title: v.firmware }, v.firmware) : null);
    row(l10n('workbench.ui.revision', 'Revision'), v.revision);
    row(l10n('workbench.ui.geometry', 'Geometry'), state ? l10n('workbench.ui.state-tolocalestring-triangles', '{state} · {toLocaleString} triangles', { state, toLocaleString: v.model.triangles?.toLocaleString() }) : null);
    row(l10n('workbench.ui.definition', 'Definition'), v.address ? h('span', { class: 'selectable', title: v.address }, v.address) : null);
    row(l10n('workbench.ui.source', 'Source'), src.url ? h('a', { href: src.url, target: '_blank', rel: 'noopener' }, src.publisher ?? src.url) : null);
    row(l10n('workbench.ui.license', 'License'), src.license);
    row(l10n('workbench.ui.retrieved', 'Retrieved'), src.retrieved);
    if (v.product_url)
        row(l10n('workbench.ui.product', 'Product'), h('a', { href: v.product_url, target: '_blank', rel: 'noopener' }, l10n('workbench.ui.product-page', 'Product page')));
    // A definition not in the account worked in can be copied there (an explicit act; units keep naming the file they name).
    const folder = accountFolder(), inAccount = !!folder && !!v.address && inside(v.address, folder);
    const keep = folder && v.address && !inAccount ? button(l10n('workbench.ui.save-to-value', 'Save to {value}', { value: cloud.names?.[cloud.account] ?? 'my account' }), act(() => saveDeviceToAccountNow(v)), { title: l10n('workbench.ui.copy-this-definition-and-its-model', 'Copy this definition and its model into {value} (devices/)', { value: cloud.organisation ? l10n('workbench.ui.the-organisation', 'The organisation') : l10n('workbench.ui.your-commandagi-account', 'Your CommandAGI account') }) }) : null;
    // A definition this page can write takes a channel (the definition's `addChannel` operation).
    const add = addChannel && writableDefinition(v) ? button(l10n('workbench.ui.add-a-channel', 'Add a channel…'), e => addChannelTo(v, e.currentTarget), { title: l10n('workbench.ui.add-a-channel-to-this-definition', 'Add a channel to this device definition (written into its definition.tsx)'), 'data-operation-open': 'addChannel' }) : null;
    return h('div', { class: 'variant-card' }, rows, physicsBlock(v), v.notes ? h('p', { class: 'muted', style: { fontSize: '11px' } }, v.notes) : null, keep || add ? h('div', { class: 'toolbar' }, keep, add) : null);
}
/**
 * The world a world pane shows; falls back to the first world of its place if its world is not there; null with none,
 * and null while its world is a world in code that declares nothing yet (its own pane asks what kind it is, and no
 * other world stands in for it).
 */
function currentWorld(tab) {
    const ws = worldsHere(tab), place = here(tab);
    if (!place.loading && place.undeclared?.some(u => u.address === tab.world))
        return null;
    const w = ws.find(w => w.id === tab.world) ?? ws[0] ?? null;
    if (w && !place.loading)
        tab.world = w.id;
    return w;
}
/** A world pane whose place shows no world: say so, and offer to make one (or wait while its folders are read). */
function noWorld(detail, tab) {
    const r = here(tab);
    if (r.loading)
        return void detail.append(header(null, null), h('div', { class: 'detail-body' }, markLoading(null, { ariaLabel: l10n('workbench.ui.reading-the-folders', 'Reading the folders…') })));
    empty(detail, l10n('workbench.ui.no-worlds-here', 'No worlds here'), l10n('workbench.ui.no-world-file-here-or-above', 'No world file in this folder, the folders above it, your own or what ships (worlds/<name>/world.tsx). Make one, or import a world file.'), [button(l10n('workbench.ui.new-world', 'New world'), () => addWorld(), { class: 'primary' }), button(l10n('workbench.ui.import-a-world-file', 'Import a world file…'), () => importWorldFile())]);
}
/**
 * A world's rare file acts, at the head of the pane's ⋯ menu (the hidden `[data-pane-menu]` the header reads): save
 * to my account, rename, export world, export .glb (`glb()`: the world as drawn, its model at the pose shown, each part
 * named `model <part>`, then the units). A shared world (a share link) is read-only: only the exports.
 */
function worldFileMenu(world, tab, glb) {
    const menu = h('button', { type: 'button', hidden: true, 'data-pane-menu': '', 'aria-hidden': 'true', tabIndex: -1 });
    menu.paneMenu = () => [
        hostInfo && accountFolder() && !inside(world.address, accountFolder()) && !sharing() ? { label: l10n('workbench.ui.save-to-my-account', 'Save to my account'), icon: 'cloud', title: l10n('workbench.ui.copy-this-world-into-your-commandagi', 'Copy this world into your CommandAGI account (.commandagi/worlds/), so every device you sign in on has it'), run: act(() => saveWorldToAccount(world)) } : null,
        sharing() ? null : { label: l10n('workbench.ui.rename', 'Rename'), icon: 'pencil', run: () => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), renameOperation, worldOpContext(world, tab), { messages: WORLD_MESSAGES, anchor: document.querySelector(`[data-pane="${paneIdOf(tab)}"] .head-more`) }).catch(err => toast(err, true)) },
        // A part carried on a unit (the gripper on an arm's flange): placed in the model, linked to the unit's frame.
        sharing() || !world.units.length ? null : { label: l10n('workbench.ui.mount-a-part-on-a-unit', 'Mount a part on a unit'), icon: 'link', title: l10n('workbench.ui.mount-a-part-title', 'Place a part\'s 3D document in this world\'s model and carry it on a unit\'s frame (an arm\'s flange or tool point)'), run: () => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), mountPartOperation, worldOpContext(world, tab), { messages: WORLD_MESSAGES, pick: worldPicks(world, tab), anchor: document.querySelector(`[data-pane="${paneIdOf(tab)}"] .head-more`), onDone: () => render() }).catch(err => toast(err, true)) },
        // One unit follows another (docs/follow.md): sim control, digital twin, teleop or replay, written into world.tsx.
        sharing() || !world.units.length ? null : { label: l10n('workbench.ui.add-a-follow-policy', 'Add a follow policy'), icon: 'link', title: l10n('workbench.ui.add-a-follow-policy-title', 'One unit follows another unit\'s joints: pick the follower, the leader, which run leads and where the follower is driven; written into world.tsx'), run: () => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), addFollowOperation, worldOpContext(world, tab), { messages: WORLD_MESSAGES, pick: worldPicks(world, tab), anchor: document.querySelector(`[data-pane="${paneIdOf(tab)}"] .head-more`), onDone: () => render() }).catch(err => toast(err, true)) },
        // A standalone file: its refs absolute, so it names the same files wherever it is put.
        { label: l10n('workbench.ui.export-world', 'Export world'), icon: 'file', title: l10n('workbench.ui.this-world-only-as-a-standalone-code-file', 'This world only, as a standalone code file (world.tsx)'), run: act(() => exportWorldCode(world)) },
        { label: l10n('workbench.ui.export-glb', 'Export .glb'), icon: 'download', run: glb },
    ].filter(Boolean);
    return menu;
}
/**
 * The world's Library tab (library.js; docs/regions.md § the library): what a world places, along the pane's search
 * path. Its groups are the device definitions here, on shelves read from their channels, and in a design the simulated
 * computers, one per system; its folders are the library's (a folder of definitions places them too). A click
 * places the thing at the view's centre, a drag places it where it is dropped on the floor. Each is the world's own
 * declared operation (`placeUnit`, `addSimulatedComputer`), run with its rules; the unit is a draft until the world is
 * saved. Any definition file anywhere stays one palette command away ("place a unit": its op panel's Choose…).
 */
const SIMULATED_COMPUTER_DRAG = 'application/x-commandagi-simulated-computer';
const worldLibraries = new Map(); // pane id → { world, pane, scene, mount }
/** The device definitions a pane offers along its search path, as the library's devices group lists them (library.js). */
// Read without marking a draw as loading: the library is drawn by its own refresh, which the places' `changed` calls when
// what it waits for is read. Marked, every library refresh while a definition on the path was read drew the whole window
// again, every 80 ms for seconds after an edit of a 3D file, and a press in the editor met a draw and was lost.
// The Library's devices group, once it is opened or searched (`open`), shows the whole catalog of definitions: only then
// is each one read (places.want). Closed, it is the catalog's listing, by its count.
const libraryDevices = (pane, open = true) => !open ? Object.assign([], { count: places.hereOf(pane).deviceFiles.length }) : (places.want(pane, 'devices'), candidates(places.hereOf(pane).defs)).map(d => ({ address: d.address, name: d.name ?? nameOf(folderOf(d.address)), title: [d.name, d.manufacturer, formatsOf(d).join(', '), d.address].filter(Boolean).join('\n'), shelf: deviceShelf(d), model: d.model?.file && d.fidelity !== 'layout-proxy' ? modelAddress(d) : null }));
function worldLibraryGroups(paneId, open = true) {
    const at = worldLibraries.get(paneId);
    if (!at)
        return [];
    const { world, pane } = at;
    const devices = deviceGroup(libraryDevices(pane, open), d => ({ drag: { [LIBRARY_DRAG_TYPE]: d.address, 'text/plain': d.address }, run: () => void placeInWorld(paneId, { device: d.address }) }));
    const words = WORLD_MESSAGES.operations.addSimulatedComputer.values.platform;
    const computers = realWorld(world) ? [] : [{ id: 'simulated-computers', label: l10n('workbench.ui.library-simulated-computers', 'Simulated computers'), icon: 'monitor', items: Object.keys(SIMULATED_COMPUTERS).map(platform => ({
                key: `simulated:${platform}`, name: resolveLabel(`${WORLD_ROOT}.operations.addSimulatedComputer.values.platform.${platform}`, words[platform]), icon: SIMULATED_COMPUTERS[platform].channel === 'device' ? 'phone' : 'monitor',
                title: l10n('workbench.ui.add-a-simulated-computer-title', 'Place a computer whose screen, keyboard and pointer run on computaco, as a simulation: Ubuntu, macOS, Windows, iOS or Android'),
                drag: { [SIMULATED_COMPUTER_DRAG]: platform }, run: () => void placeInWorld(paneId, { platform }),
            })) }];
    return [...computers, devices];
}
/** Where a click places a thing: the floor under the view's centre, beside a unit already standing there. */
function defaultSpot(world, scene) {
    const t = scene?.state?.target ?? [0, 0, 0], spot = [Math.round(t[0]), Math.round(t[1]), 0];
    while (world.units.some(u => Math.hypot((u.position?.[0] ?? 0) - spot[0], (u.position?.[1] ?? 0) - spot[1]) < 400))
        spot[0] += 500;
    return spot;
}
/** Whether a library file is a device definition (a unit) rather than a model file (a part of the world's model). */
const isDefinitionFile = addr => /definition\.[a-z]+$/i.test(addr);
/**
 * Place a model file (a SimReady asset's root layer, a GLB …) in the world's model, by its ref (docs/worlds-and-runs.md
 * § a world's model): the model's code gets one `<externalPart>`, written at once. A world that names no model gets
 * `model.3d.tsx` beside its file, and names it in its draft (written by the world's save).
 */
async function placeModelFile(world, ctx, file, where) {
    const { model } = await writeModelPart(world, file, where);
    if (!world.model)
        ctx.edit(ws => setWorldModel(ws, world.id, refFrom(world.address, model)));
    toast(l10n('workbench.ui.file-placed-in-model', '{name} is placed in {model} by its ref, never copied', { name: nameOf(file), model: nameOf(model) }));
}
/**
 * The world's model with `file` placed in it as an `<externalPart>`, written at once (a world that names no model gets
 * `model.3d.tsx` beside its file) → { node: the part's id, the name the model draws it by; model: the model's address }.
 */
async function writeModelPart(world, file, where = [0, 0, 0]) {
    const modelAt = worldModelAddress(world) ?? address(driveOf(world.address), [addressPath(folderOf(world.address)), WORLD_MODEL_FILE].filter(Boolean).join('/'));
    const loc = locate(modelAt);
    if (!loc?.source.write)
        throw Object.assign(Error(l10n('workbench.ui.addr-cannot-be-written-here', '{addr} cannot be written here', { addr: modelAt })), { human: true });
    const now = await loc.source.read(loc.path).catch(() => null), part = { ref: refFrom(modelAt, file), position: where };
    const text = now ? new TextDecoder().decode(now.bytes) : '', node = placedPartId(text, part.ref);
    const code = now ? withPlacedFile(text, part) : newWorldModel(world.name, part);
    if (code === null)
        throw Object.assign(Error(l10n('workbench.ui.model-has-no-assembly', '{file} has no <assembly> or <part> to place {name} in: place it from the 3D editor', { file: nameOf(modelAt), name: nameOf(file) })), { human: true });
    await loc.source.write(loc.path, new TextEncoder().encode(code), { expect: now ? now.version ?? null : null });
    invalidate(modelAt);
    forgetWorldModels(modelAt);
    return { node, model: modelAt };
}
/** Place a definition (`device`: its address), a model file (`model`: its address) or a simulated computer (`platform`) in the pane's world, at `position` (mm) or the default spot. */
async function placeInWorld(paneId, what, position = null) {
    const at = worldLibraries.get(paneId);
    if (!at)
        return;
    const { world, pane, scene } = at, ctx = worldOpContext(world, pane), where = (position ?? defaultSpot(world, scene)).map(v => Math.round(v));
    try {
        if (what.model)
            await placeModelFile(world, ctx, what.model, where);
        else if (what.platform) {
            const r = await addSimulatedComputerOperation.run({ platform: what.platform, position: where }, ctx);
            pane.selected = r.uid;
            toast(l10n('workbench.ui.simulated-computer-placed', '{uid} is placed. Save the world, then connect its {channel} channel: its screen runs on computaco.', { uid: r.uid, channel: r.channel }));
        }
        else
            pane.selected = (await placeUnitOperation.run({ device: refFrom(world.address, what.device), position: where, rotation: 0 }, ctx)).uid;
        render();
    }
    catch (e) {
        toast(e, true);
    }
}
/** The world's Library tab, contributed on each render; it is mounted once and reads this render's world. */
function worldLibraryTab(tab, world, scene) {
    const paneId = paneIdOf(tab), owner = `view:${paneId}`, at = worldLibraries.get(paneId) ?? {};
    Object.assign(at, { world, pane: tab, scene });
    worldLibraries.set(paneId, at);
    railPass.get(owner)?.add('library');
    panels.contribute(owner, { id: 'library', region: 'left', label: () => l10n('workbench.ui.library-tab', 'Library'), icon: 'library', title: l10n('workbench.ui.what-name-places', 'What {name} places: the devices here, simulated computers and the library\'s folders', { name: world.name }), render: el => {
            const stop = library.mount(el, { accepts: ['definition.tsx', ...WORLD_MODEL_ENDINGS], groups: ({ open }) => worldLibraryGroups(paneId, open), onInsert: addr => void placeInWorld(paneId, isDefinitionFile(addr) ? { device: addr } : { model: addr }) });
            at.mount = stop;
            return () => { stop(); if (at.mount === stop)
                at.mount = null; };
        } });
    at.mount?.refresh();
}
/** A drop on the world's view: a definition (a library tile, a file's address) or a simulated computer, placed on the floor where it lands. */
function worldDropTarget(canvas, paneId) {
    const what = dt => dt.types.includes(SIMULATED_COMPUTER_DRAG) ? 'computer' : dt.types.includes(LIBRARY_DRAG_TYPE) ? 'device' : null;
    canvas.ondragover = e => { if (!what(e.dataTransfer))
        return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; };
    canvas.ondrop = e => {
        const kind = what(e.dataTransfer), scene = worldLibraries.get(paneId)?.scene;
        if (!kind || !scene)
            return;
        e.preventDefault();
        const floor = scene.rayPlane(e, [0, 0, 0], [0, 0, 1]);
        if (kind === 'computer')
            return void placeInWorld(paneId, { platform: e.dataTransfer.getData(SIMULATED_COMPUTER_DRAG) }, floor);
        const addr = e.dataTransfer.getData(LIBRARY_DRAG_TYPE);
        if (isDefinitionFile(addr))
            return void placeInWorld(paneId, { device: addr }, floor);
        if (WORLD_MODEL_ENDINGS.some(end => addr.toLowerCase().endsWith(end)))
            return void placeInWorld(paneId, { model: addr }, floor);
        toast(l10n('workbench.ui.a-world-places-devices-and-models', '{name}: a world places devices (a definition.tsx) and model files (USD, GLB, STEP …) in its model', { name: nameOf(addr) }), true);
    };
}
/**
 * The world files the panes show and the files documents here import, watched where their drive can (the local host):
 * a change made elsewhere (an agent's save_world, a text editor, an edit of a world's code) is read again and drawn. A
 * draft still shows over it.
 */
const worldWatches = new Map();
/** Drives whose follow stopped (files.js PeerSource watch `stopped`): drive id → the reason, until followed again. */
const unfollowed = new Map();
function watchWorlds(shown) {
    for (const [addr, stop] of worldWatches)
        if (!shown.has(addr)) {
            stop();
            worldWatches.delete(addr);
        }
    for (const addr of shown) {
        const loc = worldWatches.has(addr) ? null : locate(addr);
        if (typeof loc?.source.watch !== 'function')
            continue;
        worldWatches.set(addr, loc.source.watch(({ paths = [], more = false, gap = false }) => {
            if (gap ? paths.includes(loc.path) : (more || paths.includes(loc.path))) {
                places.forget(addr);
                scheduleRender();
            }
        }, { path: loc.path.split('/').slice(0, -1).join('/') }));
    }
}
/** A world in code whose file declares nothing yet: a world names real things; a simulation is a design (a .3d.tsx). */
function undeclaredWorld(detail, u) {
    const declare = () => { places.setDraft({ address: u.address, name: u.name, units: [] }); render(); };
    empty(detail, l10n('workbench.ui.file-declares-no-world-yet', '{file} declares no world yet', { file: u.address.split('/').slice(-3).join('/') }), l10n('workbench.ui.a-world-in-code-names-real-hardware', 'It is a world in code: what you do here is written into it when you save. A world names real hardware; a simulation is a design, a .3d.tsx.'), [
        button(l10n('workbench.ui.physical-real-hardware-2', 'Physical · real hardware'), declare, { class: 'primary' }),
        button(l10n('workbench.ui.open-the-code', 'Open the code'), () => openCodeOf(u.address)),
    ]);
}
/** A document's code in the code editor (a world in code opens as a world otherwise). */
function openCodeOf(addr) {
    const loc = locate(addr);
    if (loc)
        openFileAt(loc.path, p => openWith(p, 'code'), { source: loc.source, split: true, asCode: true });
}
/** A world view's 3D view, by pane and world: { made (what it was made with), canvas, scene, draws } (renderWorld). */
const worldViews = new Map();
/** Each pane's world agents tab element, by pane and world: the tab mounts it once, each draw repaints it. */
const worldAgentEls = new Map();
function renderWorld({ detail, right }, { outline = true } = {}) {
    const tab = current(), place = here(tab), undeclared = place.undeclared?.find(u => u.address === tab.world);
    if (undeclared)
        return undeclaredWorld(detail, undeclared);
    // A world asked for by its address (a world in code opened as a file) is not shown as another one while it is read.
    if (place.loading && tab.world && !worldsHere(tab).some(w => w.id === tab.world))
        return noWorld(detail, tab);
    const world = currentWorld(tab);
    if (!world)
        return noWorld(detail, tab);
    // The world's own model, built as its picture builds it; the files it read are watched with the worlds.
    const modelAt = worldModelAddress(world), model = worldModel(modelAt);
    watchWorlds(new Set(tabs.flatMap(t => Object.values(t.panes)).filter(p => p.kind === 'world' && typeof p.world === 'string').map(p => p.world).concat(world.address, [...worldModels.values()].flatMap(m => m.deps), places.imports())));
    const defs = defsHere(tab), roots = runRootsOf(world, tab), sink = runSinkOf(world, tab), live = new Set(deviceUnits(worldSet(tab), defs).filter(u => u.world === world.id).map(u => u.uid)), items = world.units.filter(e => tab.domain === 'all' || !tab.domain || e.domain === tab.domain);
    // The world's outliner: one row per unit, its name and its state; a row selects the unit as the scene does, and its
    // menu pins it or takes it out of the world. A unit with no channel has no state to show.
    if (outline)
        sideRail(`view:${paneIdOf(tab)}`, { id: 'units', label: () => l10n('workbench.ui.units-tab', 'Units'), icon: 'box', title: l10n('workbench.ui.name-units', '{name} · its units', { name: world.name }), draw: el => {
                const list = h('div', { class: 'outline', role: 'listbox', 'aria-label': l10n('workbench.ui.units', 'Units') });
                const ask = (op, initial, e) => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), op, worldOpContext(world, tab), { messages: WORLD_MESSAGES, pick: worldPicks(world, tab), initial, ...(e ? { anchor: e.currentTarget } : {}) }).catch(err => toast(err, true));
                const depth = g => { let n = 0; for (let p = g.group; p && n < 8; p = world.groups.find(x => x.uid === p)?.group) n++; return n; };
                for (const g of world.groups ?? []) {
                    const row = outlineRow({ name: g.name, token: l10n('workbench.ui.group', 'Group'), title: g.uid, selected: tab.selected === g.uid, child: depth(g) > 0, group: true, data: { 'data-group': g.uid } }, () => pickUnit(g.uid));
                    onContextMenu(row, (x, y) => openMenu({ x, y }, [{ head: l10n('workbench.ui.group-name-uid', 'Group · {name} · {uid}', { name: g.name, uid: g.uid }) }, { label: l10n('workbench.ui.select', 'Select'), glyph: '', run: () => pickUnit(g.uid) }, ...(sharing() ? [] : [{ label: l10n('workbench.ui.change-group', 'Change group…'), glyph: '', run: () => ask(patchGroupOperation, { group: g.uid, name: g.name }) }, { label: l10n('workbench.ui.put-in-a-group', 'Put in a group…'), glyph: '', run: () => ask(setUnitGroupOperation, { unit: g.uid, ...(g.group ? { group: g.group } : {}) }) }, { label: l10n('workbench.ui.remove-group', 'Remove group'), glyph: '', run: () => removeGroupOperation.run({ group: g.uid }, worldOpContext(world, tab)).catch(err => toast(err, true)) }])]));
                    list.append(row);
                }
                if (!sharing())
                    list.append(button([icon('plus'), l10n('workbench.ui.add-a-group', 'Add a group…')], e => ask(addGroupOperation, {}, e), { class: 'outline-row group', 'data-operation-open': 'addGroup' }));
                for (const e of items) {
                    const key = unitKey(world.id, e.uid), bound = live.has(e.uid) ? unitState(key) : null;
                    const row = outlineRow({ name: e.name, token: live.has(e.uid) ? bound ?? l10n('workbench.ui.offline', 'Offline') : null, title: live.has(e.uid) ? `${defOf(e).name} · ${unitStatus(key)}` : defOf(e).name, selected: tab.selected === e.uid, dot: live.has(e.uid) ? (bound ? 'live' : 'off') : null, data: { 'data-unit': e.uid } }, () => pickUnit(e.uid));
                    onContextMenu(row, (x, y) => openMenu({ x, y }, [{ head: l10n('workbench.ui.unit-name-uid', 'Unit · {name} · {uid}', { name: world.name, uid: e.uid }) }, { label: l10n('workbench.ui.select', 'Select'), glyph: '', run: () => pickUnit(e.uid) }, ...pinMenuItems({ kind: 'unit', path: key }), ...(sharing() || !(world.groups ?? []).length ? [] : [{ label: l10n('workbench.ui.put-in-a-group', 'Put in a group…'), glyph: '', run: () => ask(setUnitGroupOperation, { unit: e.uid, ...(e.group ? { group: e.group } : {}) }) }]), ...(sharing() ? [] : [{ label: l10n('workbench.ui.remove-from-this-world', 'Remove from this world'), glyph: '', run: () => removeUnitOperation.run({ unit: e.uid }, worldOpContext(world, tab)).catch(err => toast(err, true)) }])]));
                    list.append(row);
                }
                if (!items.length)
                    list.append(h('p', { class: 'outline-empty' }, l10n('workbench.ui.no-units-add-one-from-the-library', 'No units. Add one with + in the world\'s bar: it opens the Library tab.')));
                el.append(list);
                outlineFilter(el, items.length, tab);
            } });
    const selected = items.find(e => e.uid === tab.selected), selectedGroup = selected ? null : (world.groups ?? []).find(g => g.uid === tab.selected);
    // Linked units' node motions at the moment shown (uid -> { key, nodes }); empty until a record poses a joint.
    let linkPoses = new Map();
    // The world's model as drawn now: posed by the run shown at the moment shown (pose.js modelPose), else as its file
    // draws it. Its links must hold against the definitions and the model's parts, or nothing of it moves.
    let posedModel = model?.meshes ?? [];
    const unitChannels = uid => {
        const e = world.units.find(u => u.uid === uid);
        try {
            return e ? channelsOf(defs[e.deviceAddress], e) : null;
        }
        catch {
            return null;
        }
    };
    const linkProblems = world.links && model?.meshes ? checkModelLinks(world.links, world.units, unitChannels, new Set(model.meshes.map(m => m.name).filter(Boolean)), { joints: model.joints }) : [];
    // A unit that is a robot of the world's scene has no bus while the scene steps it: its channel's states are the
    // scene's frames of that robot (sim-robots.js robotStates), so a part on its frame rides with it. `frames`:
    // { fields, frames, started } of a run's `sim` stream, or the frame the live simulation shows.
    const robotRecords = (uid, channelId, frames) => {
        const robot = stepped?.scene?.robots?.find(r => r.id === uid) ?? null, e = world.units.find(u => u.uid === uid), def = e ? defs[e.deviceAddress] : null;
        const channel = robot && def && frames ? unitChannels(uid)?.find(c => c.id === channelId) : null;
        try {
            return channel ? robotStates({ ...frames, robot: robot.id, definition: def, channel }) : null;
        }
        catch {
            return null;
        }
    };
    /** A unit's records by channel, with the scene's frames standing for a robot's channel that a part rides on. */
    const withRobotFrames = (uid, byChannel, frames) => {
        for (const l of world.links ?? [])
            if (l.frame?.unit === uid && !byChannel.get(l.frame.channel)?.length) {
                const recs = robotRecords(uid, l.frame.channel, frames);
                if (recs)
                    byChannel.set(l.frame.channel, recs);
            }
        return byChannel;
    };
    /** The `sim` stream's frames of the run shown, or null. */
    const pastFrames = () => { const s = pastOf()?.streams.find(x => x.frames?.frames?.length && x.meta?.encoding?.fields); return s ? { fields: s.meta.encoding.fields, frames: s.frames.frames, started: s.meta.started ?? pastOf().run.started } : null; };
    /** The world's model at a frame of its live simulation (world-sim.js): its parts posed by the frame. */
    const liveModel = (m, layout) => {
        if (!model?.meshes)
            return [];
        if (!world.links || linkProblems.length || !m?.frame || !layout?.fields)
            return model.meshes;
        const now = Date.now(), frames = { fields: layout.fields, frames: [m.frame], started: new Date(now - m.frame[0] * 1000).toISOString() };
        const mp = modelPose(world.links, unitChannels, (uid, id) => withRobotFrames(uid, recordsOf(uid), frames).get(id) ?? null, now, { units: world.units, joints: model.joints });
        // Where each riding part is at this frame (mm), for a check of the view, as `modelPose` says it of a run shown.
        wrap.dataset.modelLive = JSON.stringify(Object.fromEntries([...mp.nodes].map(([n, x]) => [n, x.p.map(v => Math.round(v * 10) / 10)])));
        return poseModel(model.meshes, mp, { unknownColor: tokenRGB('text-4') });
    };
    // The pane's own time (clock.js): what it shows of the world, and which run, are this pane's.
    const paneId = paneIdOf(tab), clock = windowClock.forPane(paneId);
    // Which run the views show: the world's open run (live), or a past run picked on the timeline (read from its files).
    const pid = pickedRun(paneId, world.id), past = pid ? readyRun(pid) ?? null : null;
    // The open run the views show: the one this pane picked live, else the one this page opened last of this world.
    const liveRun = () => paneLiveRun(paneId, world.id);
    /** Read at call time: the run picker and the dock tabs outlive this render. */
    const pastOf = () => { const id = pickedRun(paneId, world.id); return id ? readyRun(id) ?? null : null; };
    // What this view steps: a design's scene, or a world's twin's, its model's (decision 5), while the run shown is simulated.
    const stepped = simulatedOnly(world) ? (world.scene ? world : null) : twinWorld(world, (pastOf()?.run ?? liveRun()?.run)?.reality);
    if (pid && !past)
        loadRun(roots, pid).then(() => { if (pickedRun(paneId, world.id) === pid)
            render(); }, e => { toast(l10n('workbench.ui.run-pid-message', 'Run {pid}: {message}', { pid, message: e.message }), true); pickRun(paneId, world.id, null); });
    // The world's span on the time bar (client/timeline.js): what the views show is the clock's moment.
    const span = () => pastOf() ? runSpan(pastOf().run, { lastKnown: pastOf().lastKnown }) : spanOf(liveRun()?.run);
    /** The moment the views show (ms), or null when live. */
    const moment = () => { const sp = span(); return sp ? clock.shown(sp) : null; };
    // This view follows its pane's clock (clock.js): a simulation pauses with it, live camera previews hold.
    onCleanup(clock.register(`world:${paneId}`, { label: world.name, kind: (pastOf()?.run ?? liveRun()?.run)?.reality ?? (simulatedOnly(world) ? 'simulation' : 'physical'), span, onPause: paused => setPanePause(paneId, paused && !pastOf() ? liveRun() : null), onHold: held => setPaneHold(paneId, held && !pastOf() ? liveRun() : null) }));
    /** A unit's records by channel in the run shown: a past run's files, or the open run's streams (bound or not). */
    const recordsOf = uid => pastOf() ? new Map(pastOf().streams.filter(s => s.unit === uid && s.meta).map(s => [s.meta.channel, s.records])) : new Map([...(liveRun()?.streams.values() ?? [])].filter(w => w.unit?.uid === uid && w.records).map(w => [w.channel.id, w.records]));
    // A fork is a simulated run of this same world from the timeline's moment: there is nothing to ask.
    const fork = async (t) => forkOperation.run({ at: new Date(t).toISOString() }, {
        say: (key, english, values) => resolveLabel(`${RUN_ROOT}.errors.${key}`, english, values),
        async fork(at) {
            const from = pickedRun(paneId, world.id), run = await forkRun(world, from, at, roots);
            toast(l10n('workbench.ui.forked-from-at-as-a-simulated-run', 'Forked {from} at {toISOString}: simulated run {id} of {name}', { from, toISOString: new Date(at).toISOString(), name: world.name, id: run.id }));
            render();
            return { run: run.id };
        },
    });
    // Which run the views show, and what a run offers (run-picker.js): one icon in the view's toolbar.
    const picker = runPicker({
        label: () => pastOf() ? runLabel(pastOf().run) : liveRun() ? runLabel(liveRun().run, { live: true }) : null,
        shown: () => { const r = pastOf()?.run ?? liveRun()?.run; return r ? { id: r.id, reality: r.reality ?? null } : null; },
        liveRuns: () => openRunsOf(world.id).map(r => ({ id: r.id, label: runLabel(r.run, { live: true }) })),
        liveRun: () => liveRun()?.id ?? null, picked: () => pickedRun(paneId, world.id),
        runs: async () => (await runsOfFile(roots, world.id, { fresh: true })).map(r => ({ id: r.id, label: runLabel(r), reality: r.reality, root: r.root })),
        onPick: id => pickRun(paneId, world.id, id), onLivePick: id => pickLiveRun(paneId, world.id, id),
        fork: () => { const t = clock.at(span() ?? { start: 0, end: null }).t; void fork(t).catch(e => toast(e, true)); },
        openRun: id => void openRunOf(roots, world.id, id).catch(e => toast(e, true)),
        say: text => sayInRun(world, me(), text, liveRun()?.id),
        startThread: anchor => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), startThreadOperation, { startThread: async (title, reality) => ({ run: (await startThread(world, title, reality ?? null)).id }) }, { messages: RUN_MESSAGES, anchor }),
        closeRun: () => { const run = liveRun(); return run ? closeRun(world.id, run.id) : undefined; },
        prompt: promptDialog,
        onChange: fn => { const off = onRun(w => { if (w === world.id)
                fn(); }); onCleanup(off); return off; }
    });
    // A physical world's view that shows its twin (a simulated run of it) says so: the pins and poses are the simulator's.
    const twinNote = () => { const run = liveRun()?.run; return realWorld(world) && run?.reality === 'simulation' ? h('div', { 'data-world-caption': '', 'data-run-shown': 'simulation' }, l10n('workbench.ui.showing-the-twin-simulated-run-id', 'The twin: simulated run {id} · nothing here reaches hardware', { id: liveRun().id })) : null; };
    const space = world.space ? `space ${world.space.size_mm.map(x => (x / 1000).toFixed(1)).join(' × ')} m` : l10n('workbench.ui.no-declared-space', 'No declared space');
    const origin = world.draft ? l10n('workbench.ui.unsaved-edits', 'Unsaved edits') : world.where === 'user' ? l10n('workbench.ui.yours', 'Yours') : world.where === 'global' ? l10n('workbench.ui.ships-with-commandagi', 'Ships with commandagi') : world.where ?? '';
    const kind = realWorld(world) ? l10n('workbench.ui.physical-real-hardware-2', 'Physical · real hardware') : l10n('workbench.ui.design-simulated', 'Design · simulated');
    detail.append(header(world.name, l10n('workbench.ui.kind-origin-length-of-length2-units', '{kind} · {origin} · {length} of {length2} units · {value} · {space} · millimetres · concept layout, not collision-validated', { kind, origin, length: items.length, length2: world.units.length, value: tab.domain === 'all' || !tab.domain ? l10n('workbench.ui.all-domains', 'All domains') : tab.domain, space }), [
        // One bar (docs/regions.md § toolbars): the document (save, discard), what goes in it (+ opens the Library
        // tab), its code; the rare file acts are the pane's ⋯ menu (worldFileMenu).
        world.draft && !sharing() ? tool('save', l10n('workbench.ui.save', 'Save'), act(() => saveWorld(world)), { class: 'primary', title: locate(world.address)?.source.write ? l10n('workbench.ui.write-addr', 'Write {addr}', { addr: world.address }) : l10n('workbench.ui.addr-is-read-only-save-a-copy', '{addr} is read-only: save a copy in this folder (else your own)', { addr: world.address }) }) : null,
        // This browser's edits are discarded; the world's file is untouched.
        world.draft && !sharing() ? tool('undo', l10n('workbench.ui.discard-edits', 'Discard edits'), act(async () => { if (!await confirmDialog({ title: l10n('workbench.ui.discard-edits', 'Discard edits'), body: l10n('workbench.ui.discard-your-unsaved-edits-of-name', 'Discard your unsaved edits of "{name}"?', { name: world.name }), confirmLabel: l10n('workbench.ui.discard', 'Discard'), danger: true }))
            return; places.dropDraft(world.address); render(); }), { class: 'danger', title: l10n('workbench.ui.drop-this-browser-s-unsaved-edits', 'Drop this browser\'s unsaved edits of this world') }) : null,
        world.draft && !sharing() ? toolSep() : null,
        sharing() ? null : tool('plus', l10n('workbench.ui.add-from-the-library', 'Add from the library'), () => reveal('left', panelKey(`view:${paneIdOf(tab)}`, 'library')), { title: realWorld(world) ? l10n('workbench.ui.add-from-the-library-title-physical', 'The Library tab: the devices here; click one to place it, or drag it into the view') : l10n('workbench.ui.add-from-the-library-title', 'The Library tab: the devices here and simulated computers; click one to place it, or drag it into the view'), 'data-world-add': '' }),
        // A physical world's twin is a simulated run of it, beside its physical runs: never a second world.
        picker,
        realWorld(world) && !sharing() ? tool('play', l10n('workbench.ui.simulate', 'Simulate'), () => void simulateHere(), { title: l10n('workbench.ui.start-a-simulated-run-of-this-world', 'Start a simulated run of this world: its units join in the simulator, nothing reaches hardware'), 'data-world-simulate': '' }) : null,
        // A world in code: its code is one click away, in the code editor.
        !world.unsaved && developerMode() ? tool('code', l10n('workbench.ui.open-the-code', 'Open the code'), () => openCodeOf(world.address), { 'data-world-code': '', title: l10n('workbench.ui.file-is-the-source-of-this-world', '{file} is the source of this world: saving writes each edit into it', { file: world.address }) }) : null,
        worldFileMenu(world, tab, () => download(`${slug(world.name)}.glb`, encodeGLB([...posedModel.map((m, i) => ({ ...m, name: `model ${m.name ?? i}` })), ...placedGroups(world), ...placedLayout(items, tab, linkPoses)])))
    ]));
    const wrap = h('div', { class: 'viewport-wrap' }), canvas = h('canvas', { class: 'scene', 'aria-label': l10n('workbench.ui.3d-world-view', '3d world view') });
    // What became of the world's model: drawn, still building, or why not (said once, here, while the view shows).
    const modelFile = modelAt ? world.model : null;
    const modelNote = !model ? null : model.loading ? l10n('workbench.ui.building-the-world-s-model-file', 'Building the world\'s model ({file})…', { file: modelFile }) : model.error ? l10n('workbench.ui.the-world-s-model-file-is-not-drawn', 'The world\'s model ({file}) is not drawn: {reason}', { file: modelFile, reason: model.error }) : !model.meshes ? l10n('workbench.ui.the-world-s-model-file-has-nothing-to-draw', 'The world\'s model ({file}) has nothing to draw here', { file: modelFile }) : linkProblems.length ? l10n('workbench.ui.the-world-s-model-file-does-not-move', 'The world\'s model ({file}) does not move: its links {problems}', { file: modelFile, problems: linkProblems.join('; ') }) : null;
    // Live lines of the caption, set at each pose: the model's parts in an unknown state, and an assumed rapid rate.
    const unknownNote = h('div', { 'data-model-unknown': '', hidden: true }), rapidNotes = h('div', { 'data-rapid-notes': '' });
    if (model)
        Object.assign(wrap.dataset, { model: model.loading ? 'building' : model.meshes ? 'drawn' : 'not-drawn', modelMeshes: String(model.meshes?.length ?? 0), modelHeight: String(heightOf(model.meshes ?? [])), modelParts: [...new Set((model.meshes ?? []).map(m => m.name).filter(Boolean))].join(' ') });
    wrap.append(canvas, h('div', { class: 'scene-caption' }, (() => { loadAssets(items); const real = items.filter(e => assets.has(assetKey(defOf(e)))).length; return l10n('workbench.ui.real-of-length-objects-from-cad', '{real} of {length} objects from CAD · rest layout proxies · not collision-validated', { real, length: items.length }); })(), modelNote ? h('div', { 'data-model-note': '' }, modelNote) : null, twinNote(), unknownNote, rapidNotes), h('div', { class: 'scene-foot' }, h('div', { class: 'scene-hint' }, touchQuery.matches ? l10n('workbench.ui.drag-to-orbit-two-fingers-to', 'Drag to orbit · two fingers to pan · pinch to zoom') : l10n('workbench.ui.drag-to-orbit-shift-drag-to', 'Drag to orbit · shift-drag to pan · scroll to zoom'))));
    detail.append(wrap);
    if (!sharing() && !present) {
        const fabButtons = [
            world.draft ? button([icon('save', 14), l10n('workbench.ui.save', 'Save')], act(() => saveWorld(world)), { class: 'pane-fab-btn secondary' }) : null,
            realWorld(world) ? button([icon('play', 14), l10n('workbench.ui.simulate', 'Simulate')], () => void simulateHere(), { class: 'pane-fab-btn' }) : null,
        ].filter(Boolean);
        if (fabButtons.length)
            detail.append(h('div', { class: 'pane-fab-dock', 'data-world-fab': '' }, ...fabButtons));
    }
    try {
        // Visual shell only: the world's declared space as a room, else just ground under the units. Takes no picks.
        // Three layers (core/view.js): where I left off in this pane > the world's suggested view > my preferences.
        // The camera is cloned: the scene moves it in place, and a document's view must never change by looking.
        // Only what the person set counts as a preference (a default leaves room for the document's suggestion).
        const mine = Object.fromEntries([['quality', 'world.quality'], ['walls', 'world.walls']].filter(([, k]) => settingOrigin(k) !== 'default').map(([v, k]) => [v, setting(k)]));
        // Presentation shows the world's own view, not where this pane left off.
        const view = resolveView(mine, world.view, present ? {} : { camera: tab.camera }).values;
        // A dashboard pane may give a partial camera — `{ yaw, pitch, fit: true }` — for a viewpoint that suits any world: the rest is the fit of the objects.
        const camera = view.camera ? structuredClone(view.camera) : undefined, fitOnOpen = camera?.fit === true;
        if (camera)
            delete camera.fit;
        // One view per pane and world, kept across the shell's draws (worldViews): a new view is a new WebGL context,
        // its shaders and its environment, and the shell draws again many times while a page opens.
        const room = { ...worldBounds(world), floor: !world.space }, viewKey = `${paneIdOf(tab)}\n${world.id}`;
        const made = JSON.stringify([view.quality, view.walls, view.backdrop, room]);
        let kept = worldViews.get(viewKey);
        if (kept && kept.made !== made) {
            worldViews.delete(viewKey);
            kept.scene.dispose();
            kept = null;
        }
        const opened = !kept;
        if (opened) {
            kept = { made, canvas, draws: 0, scene: new SceneView(canvas, { state: camera ? { yaw: -1.3, pitch: .3, distance: 8500, target: [0, 500, 1050], ...camera } : undefined, quality: view.quality, walls: view.walls, backdrop: view.backdrop, room }) };
            // The fit a view asks for on open (`fit: true`) waits for something to fit and is done again as the units'
            // models arrive (a view opens before its definitions and their CAD are read), until the person moves the camera.
            kept.fit = fitOnOpen ? { size: 0 } : null;
            worldViews.set(viewKey, kept);
        }
        else
            canvas.replaceWith(kept.canvas);
        const scene = kept.scene;
        // What the world places, in its Library tab; a tile dropped on the view lands on the floor there.
        if (!sharing() && !present) {
            worldLibraryTab(tab, world, scene);
            worldDropTarget(kept.canvas, paneIdOf(tab));
        }
        // Its picks and moves go to this draw's pane state.
        // A press on a robot's link or a body a unit is selects that unit (a running simulation draws them by their own ids).
        scene.onPick = id => { const robot = /^robot:([^:]+):/.exec(id ?? '')?.[1], body = /^sim:(.+)$/.exec(id ?? '')?.[1]; const uid = robot ? (items.find(u => u.uid === robot) ?? items.find(u => stepped?.scene?.robots?.some(r => r.id === robot && u.device === r.device)))?.uid : body ? stepped?.scene?.bodies?.find(b => b.id === body)?.unit : id; if (uid && (items.some(u => u.uid === uid) || world.groups?.some(g => g.uid === uid)))
            pickUnit(uid); };
        scene.onState = s => { if (!kept.fitting)
            kept.fit = null; tab.camera = s; persistUI(); };
        kept.draws++;
        // The world's model where and as large as its file draws it (no standing, no scaling), then the units.
        // The scene's bodies stand where it starts them until its simulation runs (then world-sim.js draws them).
        const still = stepped ? stillBodies(stepped) : [];
        // The scene's people, read once per scene: a past run's frames pose their skins (sim-people.js), as a running
        // simulation does (world-sim.js). A person whose model does not read is not drawn here, and the view says why.
        const shownPeople = stepped ? replayPeopleOf(stepped) : null;
        let peopleNow = [], peopleKey = null;
        if (shownPeople?.problems.length)
            wrap.dataset.peopleUndrawn = shownPeople.problems.join('; ');
        const drawn = () => [...posedModel, ...placedGroups(world), ...placedLayout(items, tab, linkPoses), ...still, ...peopleNow];
        const firstDrawn = drawn();
        scene.setLamps(glowLamps(firstDrawn));
        scene.setMeshes(firstDrawn, { selected: present ? null : tab.selected });
        // A picture (presentation) is framed tight: the units fill most of the frame.
        const fitting = present ? { fill: .8 } : {};
        const drawnSize = firstDrawn.reduce((n, m) => n + ((m.positions ?? m.local?.positions)?.length ?? 1), 0);
        if (kept.fit && drawnSize !== kept.fit.size) {
            kept.fit.size = drawnSize;
            kept.fitting = true;
            scene.fit(fitting);
            kept.fitting = false;
        }
        // Units posed from their streams at the timeline's moment (core/pose.js): a declared tool follows the folded
        // x, y, z; a definition's links move its model's nodes by the joint values; a declared kinematic chain of a
        // unit without links is drawn over the (rigid) model. Unknown poses nothing.
        let poseKey = null, poseFrame = 0, modelKey = null, rapidKey = null, cameraMarks = null;
        const round = x => typeof x === 'number' ? Math.round(x * 1e4) / 1e4 : x;
        // The streams of the run shown, by `<uid>.<channel>`: the notes a simulator wrote in them are said here.
        const shownStreams = () => pastOf() ? pastOf().streams.filter(s => s.meta).map(s => ({ stream: `${s.meta.unit}.${s.meta.channel}`, records: s.records })) : [...(liveRun()?.streams.values() ?? [])].filter(w => w.unit && w.records).map(w => ({ stream: `${w.unit.uid}.${w.channel.id}`, records: w.records }));
        const pose = () => {
            poseFrame = 0;
            const t = moment() ?? Date.now(), markers = [], nodes = new Map();
            // Each camera of the world drawn where it stands, aimed where it looks, with the field of view its frames
            // cover (domain/world/scene-cameras.js): in a simulated run a `video` channel's frames are the stepped
            // scene, from where its unit stands, so a person sees the camera and what it covers.
            if (cameraMarks === null)
                cameraMarks = stepped ? unitCameraMarks(patchedUnits(items, kept.cameraDrag?.uid, kept.cameraDrag?.patch), addr => defs[addr]) : [];
            markers.push(...cameraMarks);
            // The world's model, posed by the same code as the run's picture (pose.js modelPose): a part whose state is
            // unknown stays where the model draws it, greyed, and the caption names it.
            let modelMoved = false;
            if (world.links && model?.meshes && !linkProblems.length) {
                const recs = new Map(), shown = pastFrames(), of = uid => { if (!recs.has(uid))
                    recs.set(uid, shown ? withRobotFrames(uid, recordsOf(uid), shown) : recordsOf(uid)); return recs.get(uid); };
                const mp = modelPose(world.links, unitChannels, (uid, id) => of(uid).get(id) ?? null, t, { units: world.units, joints: model.joints });
                const key = JSON.stringify([[...mp.nodes].map(([n, m]) => [n, ...m.R.flat(), ...m.p].map(round)), [...mp.unknownParts], [...mp.glow].map(([n, g]) => [n, ...g.map(round)])]);
                if (key !== modelKey) {
                    modelKey = key;
                    modelMoved = true;
                    posedModel = poseModel(model.meshes, mp, { unknownColor: tokenRGB('text-4') });
                    const lost = [...mp.unknownParts];
                    unknownNote.hidden = !lost.length;
                    unknownNote.textContent = lost.length ? l10n('workbench.ui.model-parts-in-an-unknown-state', 'The world\'s model: {parts} in an unknown state ({channels}), drawn where the model draws it, not posed', { parts: lost.join(', '), channels: mp.unknown.map(u => `${u.unit}.${u.channel}`).join(', ') }) : '';
                    // What the scene holds of the model now: each moved part's translation (mm), for a check of the view.
                    const moved = Object.fromEntries([...mp.nodes].filter(([, m]) => m.p.some(v => Math.abs(v) > 1e-6) || m.R.some((r, i) => Math.abs(r[i] - 1) > 1e-9)).map(([n, m]) => [n, m.p.map(v => Math.round(v * 10) / 10)]));
                    Object.assign(wrap.dataset, { modelPosed: String(mp.posed.length + mp.spun.length), modelUnknown: lost.join(' '), modelPose: JSON.stringify(moved) });
                }
            }
            // A part in an unknown state is framed as well as greyed: the colour is not its only mark.
            markers.push(...unknownMarkers(posedModel));
            // A simulated run timed at an assumed rapid rate says so, as a proposal's review does (simulate.js).
            const rapids = assumedRapids(shownStreams()), rk = JSON.stringify(rapids);
            if (rk !== rapidKey) {
                rapidKey = rk;
                rapidNotes.replaceChildren(...rapids.map(a => h('div', { 'data-rapid-assumed': a.stream }, l10n('workbench.ui.stream-declares-no-rapid-rate-the-simulation', '{stream} declares no rapid rate (rapidMmPerMin): the simulation times each G0 at {rate} mm/min, an assumption. The machine\'s own rapids can be faster or slower.', { stream: a.stream, rate: a.rate }))));
            }
            // A camera's declared field to the far side of its room: what the view draws is what the fleet test checks.
            const farMm = world.space ? Math.hypot(...world.space.size_mm) : 4000;
            // A past simulated run with a `sim` stream poses the scene's robots and the units its bodies carry from its
            // frames, on the frames' one clock: a tip the arm lifts rises with the jaws that hold it.
            const shownFrames = stepped ? pastFrames() : null;
            for (const e of items) {
                const def = defs[e.deviceAddress];
                const carrier = shownFrames ? stepped.scene.bodies?.find(b => b.unit === e.uid && !b.nodes) : null, carried = carrier ? bodyRoot(e, carrier.id, shownFrames, t) : null;
                if (carried) {
                    nodes.set(e.uid, { key: JSON.stringify([...carried.R.flat(), ...carried.p].map(round)), nodes: null, root: carried, glow: null });
                    continue;
                }
                if (!def?.links && !def?.root && !def?.channels?.some(c => c.tool || c.kinematics || c.fieldOfViewDeg !== undefined))
                    continue;
                let chans;
                try {
                    chans = channelsOf(def, e);
                }
                catch {
                    continue;
                }
                for (const c of chans)
                    if (c.fieldOfViewDeg !== undefined && c.lensAtMm) {
                        try {
                            markers.push(...segmentMarkers(frustumSegments(lensOf(e, c), farMm), e.uid));
                        }
                        catch {
                            // A field that does not check is the definition reader's to refuse; the view draws no frame for it.
                        }
                    }
                const recs = recordsOf(e.uid);
                if (shownFrames && stepped.scene.robots?.some(r => r.id === e.uid))
                    for (const c of chans) {
                        const fromFrames = robotRecords(e.uid, c.id, shownFrames);
                        if (fromFrames)
                            recs.set(c.id, fromFrames);
                    }
                const p = recs.size ? unitPose(e, chans, id => recs.get(id), t, def) : null;
                if (p?.tool)
                    markers.push(...toolMarker(p.tool.at, e.uid));
                // The linked model moves itself: a chain drawn over it would say the same thing twice.
                if (p?.skeleton && !def.links)
                    markers.push(...skeletonMarkers(p.skeleton.points, e.uid));
                // Each pose change re-places the unit's geometry: enough for a moment of a run, not for smooth playback.
                const moved = p?.nodes?.posed.length || p?.nodes?.spun.length;
                if (moved || p?.root || p?.nodes?.glow.size)
                    nodes.set(e.uid, { key: JSON.stringify([[...(moved ? p.nodes.nodes : [])].map(([n, m]) => [n, ...m.R.flat(), ...m.p].map(round)), p.root ? [...p.root.R.flat(), ...p.root.p].map(round) : null, [...(p.nodes?.glow ?? [])].map(([n, g]) => [n, ...g.map(round)])]), nodes: moved ? p.nodes.nodes : null, root: p.root, glow: p.nodes?.glow ?? null });
            }
            const key = JSON.stringify(markers.map(m => [m.id, m.positions.slice(0, 3)]));
            if (key !== poseKey) {
                poseKey = key;
                scene.setOverlay(present ? [] : markers);
            }
            // Each person of a past run, its skin posed by its bodies in the frame at the moment shown.
            let peopleMoved = false;
            if (shownFrames && shownPeople?.people.length) {
                const f = frameAt(shownFrames, t), k = f ? f[0] : null;
                if (k !== peopleKey) {
                    peopleKey = k;
                    peopleMoved = true;
                    // A loose garment where its cloth's particles were recorded (`part.<set>.<i>.x`).
                    const first = new Map(), clothAt = (set, i) => { if (!first.has(set))
                        first.set(set, shownFrames.fields.indexOf(`part.${set}.0.x`)); const o = first.get(set); return o < 0 ? null : [f[o + 5 * i], f[o + 5 * i + 1], f[o + 5 * i + 2]]; };
                    // A person's expression as recorded (`face.<unit>.<name>`).
                    const faceOf = unit => { const out = {}; shownFrames.fields.forEach((n, i) => { if (n.startsWith(`face.${unit}.`)) out[n.slice(unit.length + 6)] = f[i]; }); return out; };
                    peopleNow = f ? peopleMeshes(shownPeople.people, id => shownFrames.fields.indexOf(`body.${id}.x`), f, { id: id => `sim:${id}`, clothAt, faceOf }) : [];
                    wrap.dataset.peoplePosed = String(f ? shownPeople.people.length : 0);
                }
            }
            else if (peopleNow.length) {
                peopleNow = [];
                peopleKey = null;
                peopleMoved = true;
            }
            const linkedKey = JSON.stringify([...nodes].map(([uid, n]) => [uid, n.key])), unitsMoved = linkedKey !== JSON.stringify([...linkPoses].map(([uid, n]) => [uid, n.key]));
            if (unitsMoved)
                linkPoses = nodes;
            // A presented view fitted on open fits the pose too: a body that moved (an aircraft's root) stays in the picture.
            if (unitsMoved || modelMoved || peopleMoved) {
                const all = drawn(), lamps = glowLamps(all);
                // What glows from the run's records lights what stands near it, the world's model too (scene.js lamps).
                scene.setLamps(lamps);
                wrap.dataset.lamps = JSON.stringify(lamps.map(l => ({ at: l.at.map(v => Math.round(v)), color: l.color.map(round) })));
                scene.setMeshes(all, { selected: present ? null : tab.selected, fit: present && fitOnOpen && fitting });
            }
            // How many units are posed from records now: a picture taken of a run waits for it (capture-stills.mjs).
            wrap.dataset.posed = String(linkPoses.size);
        };
        const posePending = () => { if (!poseFrame)
            poseFrame = requestAnimationFrame(pose); };
        // A camera's mark is a handle (camera-handles.js): a drag moves or aims the camera, and its release writes the
        // unit's fields into world.tsx through the file's code session (writeWorldFile), or into the draft while the
        // world has unsaved edits or its file cannot be written here (save keeps a copy, as for any edit). The drawn
        // drag stays until the file read again holds it. One handler per view: a draw during a drag does not end it.
        if (kept.cameraDrag?.written && kept.cameraDrag.version !== (world.version ?? null))
            kept.cameraDrag = null;
        const cameraUnits = () => stepped ? unitCameras(items, addr => defs[addr]) : [];
        kept.camera = {
            cameras: cameraUnits,
            preview: (uid, patch) => { kept.cameraDrag = patch ? { uid, patch } : null; cameraMarks = null; posePending(); },
            commit: (uid, patch) => void (async () => {
                kept.cameraDrag = { uid, patch, written: true, version: world.version ?? null };
                try {
                    if (!world.draft && !world.unsaved && locate(world.address)?.source.write) {
                        await writeWorldFile(world.address, patchUnit(worldSet(tab), world.id, uid, patch).worlds.find(w => w.id === world.id), world.version ?? null);
                        places.forget(world.address);
                    }
                    else {
                        kept.cameraDrag = null;
                        editWorld(world.id, ws => patchUnit(ws, world.id, uid, patch));
                    }
                    wrap.dataset.cameraWritten = JSON.stringify({ uid, ...patch });
                }
                catch (e) {
                    kept.cameraDrag = null;
                    toast(e, true);
                }
                render();
            })(),
        };
        kept.handles ??= cameraHandles({ scene, cameras: () => kept.camera.cameras(), preview: (uid, patch) => kept.camera.preview(uid, patch), commit: (uid, patch) => kept.camera.commit(uid, patch) });
        const cameraCount = sharing() || present ? 0 : cameraUnits().length;
        scene.setHandles(cameraCount ? kept.handles : null);
        wrap.dataset.cameras = String(cameraCount);
        if (cameraCount)
            wrap.querySelector('.scene-caption')?.append(h('div', { 'data-camera-hint': '' }, l10n('workbench.ui.camera-drag-hint', 'A camera: drag its frustum to move it, its cross to aim it · ctrl: up and down · alt: fine steps · shift: pan · each drag is written into the world file')));
        pose();
        onCleanup(clock.subscribe(() => posePending()));
        // While replaying, the clock moves without events; while live, records arrive on the open run's writers.
        const poll = setInterval(() => { if (moment() !== null)
            posePending(); }, 150);
        onCleanup(() => { clearInterval(poll); cancelAnimationFrame(poseFrame); });
        if (!past)
            for (const w of liveRun()?.streams.values() ?? [])
                if (w.unit && items.some(e => e.uid === w.unit.uid))
                    onCleanup(w.subscribe(() => { if (moment() === null)
                        posePending(); }));
        // The tools sit under the hint in the scene's foot, so a long hint (force drag's) never covers them.
        (wrap.querySelector('.scene-foot') ?? wrap).append(h('div', { class: 'scene-tools' }, tool('fit', l10n('workbench.ui.fit-objects', 'Fit objects'), () => { scene.setMeshes(drawn(), { fit: true, selected: tab.selected }); }), tool('undo', l10n('workbench.ui.reset-view', 'Reset view'), () => { delete tab.camera; render(); }, { title: world.view ? l10n('workbench.ui.back-to-the-world-s-suggested', 'Back to the world\'s suggested view') : l10n('workbench.ui.back-to-your-defaults', 'Back to your defaults') })));
        // A scene this view steps runs here too, with force dragging (world-sim.js): a design's, or a world's twin's; its
        // runs are recorded beside the file (else in this pane's folder: runSinkOf).
        let simControl = null, sceneAgentsEl = null, headCameraEl = null;
        if (stepped && (sink?.source ?? roots[0])) {
            const ws = worldSimControls({ key: `${paneIdOf(tab)}:${world.id}`, world: stepped, scene, layout: () => placedLayout(items, tab), model: liveModel, readDevice: (addr, inputs) => places.deviceAt(addr, inputs), readModel: modelMeshes, readBytes: async addr => { const from = locate(addr); return from ? (await from.source.read(from.path)).bytes : null; }, source: sink?.source ?? roots[0], ofRef: sink?.ofRef ?? world.address, writable: !!sink, principal: me, toast, hint: el => wrap.querySelector('.scene-hint')?.replaceChildren(el), token: pageToken ?? null });
            wrap.querySelector('.scene-tools')?.append(...ws.tools);
            onCleanup(() => ws.dispose());
            simControl = ws.control;
            sceneAgentsEl = ws.agentsEl;
            headCameraEl = (() => { try { return (steppedScene(stepped).robots ?? []).length ? ws.cameraEl : null; } catch { return null; } })();
        }
        // Sim control in the twin's view (twin-drag.js; docs/follow.md § sim control): while a sim-control policy runs, a
        // drag of the robot's link moves the twin (jog-twin, at the policy's rate) and the real arm follows; the real arm's
        // pose is drawn as a ghost over it. Nothing here sends to the real arm.
        if (realWorld(world) && liveRun()?.run?.reality === 'simulation' && !sharing() && !present)
            for (const spec of (world.policies ?? []).filter(p => p.id === 'sim-control' && p.kind === 'follow')) {
                const e = items.find(x => x.uid === spec.robot), def = e ? defs[e.deviceAddress] : null;
                if (!def)
                    continue;
                let drag = null;
                try {
                    drag = twinDragHandler({ definition: def, at: (e.position ?? [0, 0, 0]).map(x => x / 1000), yaw: (e.rotation ?? 0) * Math.PI / 180, hz: spec.hz ?? FOLLOW_DEFAULTS.hz,
                        takes: id => typeof id === 'string' && (id === e.uid || id.startsWith(`${e.uid}:`) || id.startsWith(`${e.uid}#`)),
                        pose: () => twinPoseNow, send: angles => void followHost.jogTwin(world.id, e.uid, angles).catch(err => toast(err, true)) });
                }
                catch {
                    continue;
                }
                let twinPoseNow = null, on = false;
                const tick = async () => {
                    const [status, twinPose, real] = await Promise.all([followHost.status(world.id).catch(() => []), followHost.latest(world.id, 'twin', e.uid).catch(() => null), followHost.latest(world.id, 'physical', e.uid).catch(() => null)]);
                    twinPoseNow = twinPose?.angles ?? twinPoseNow;
                    const running = (Array.isArray(status) ? status : []).some(x => x.policy === spec.id && x.state !== 'stopped');
                    if (running !== on) {
                        on = running;
                        scene.setDrag(on ? drag : null);
                    }
                    scene.setGhost(on && real?.angles ? ghostOf(drag.model, drag.place, real.angles, `ghost:${e.uid}`) : []);
                };
                const timer = setInterval(() => void tick(), 200);
                void tick();
                onCleanup(() => { clearInterval(timer); if (on) scene.setDrag(null); scene.setGhost([]); });
            }
        // A digital twin that follows a unit (twin-follow.js): who it follows and how it is going, in the caption.
        const followNote = h('div', { 'data-twin-follow': '' }), showFollow = () => followNote.replaceChildren(...twinFollows(world.id).map(r => h('div', { 'data-twin-follow-policy': r.id, 'data-state': r.state, 'data-synced': String(r.synced) }, twinFollowLabel(r))));
        wrap.querySelector('.scene-caption')?.append(followNote);
        showFollow();
        onCleanup(onTwinFollow(w => { if (w === world.id)
            showFollow(); }));
        // Each unit's controls in the view, and the selected one's card (unit-affordance.js; docs/devices.md § what you
        // do with a device): drive it, tell it, or open its channels. Not in a shared or presented view.
        // The agents tab (docs/regions.md § a world's agents tab): who acts on this world, painted with the units' cards.
        const agentsKey = `${paneIdOf(tab)}\n${world.id}`;
        const agentsEl = worldAgentEls.get(agentsKey) ?? worldAgentEls.set(agentsKey, h('div', { class: 'world-agents', 'data-world-agents': world.id })).get(agentsKey);
        if (!sharing() && !present)
            panels.contribute(`view:${paneIdOf(tab)}`, { id: 'agents', region: 'right', label: () => l10n('workbench.ui.agents-tab', 'Agents'), icon: 'bot', order: 12, title: l10n('workbench.ui.world-agents-title', '{name} · the agents that can act on it', { name: world.name }), render: el => { el.append(agentsEl, ...(sceneAgentsEl ? [sceneAgentsEl] : [])); } });
        // A running robot's head camera, first person (world-sim.js): a tab of the view while its scene places a robot.
        if (headCameraEl && !sharing() && !present)
            panels.contribute(`view:${paneIdOf(tab)}`, { id: 'head-camera', region: 'right', label: () => l10n('workbench.ui.head-camera-tab', 'Head camera'), icon: 'camera', order: 13, title: l10n('workbench.ui.head-camera-title', 'What the robot\'s head camera sees, first person'), render: el => { el.append(headCameraEl); } });
        if (!sharing() && !present)
            onCleanup(mountUnitAffordance(wrap, { key: `${paneIdOf(tab)}\n${world.id}`, scene, world, units: items, selected: tab.selected ?? null, open: !!tab.selected && tab.unitCard !== false, agentsEl,
                threads: () => openRunsOf(world.id).map(r => ({ id: r.id, label: runLabel(r.run, { live: true }), agents: membersAt(r.members).agents })),
                startThread: () => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), startThreadOperation, { startThread: async title => ({ run: (await startThread(world, title)).id }) }, { messages: RUN_MESSAGES }),
                channelsOf: uid => unitChannels(uid), control: simControl, me, toast, render: () => render(),
                grant: (uid, onRead) => unitGrant(world.id, uid, onRead),
                select: uid => { tab.unitCard = true; pickUnit(uid); }, close: () => { tab.unitCard = false; render(); },
                openChannels: uid => openUnit(unitKey(world.id, uid)), openGrants: () => openSettings('grants'), simulate: () => void simulateHere(),
                stopUnit: uid => stopUnit(world.id, uid), calibrateOf: uid => calibrationOf(tab, world.id, uid),
                armWarning: uid => unitArmWarning(unitKey(world.id, uid)), disabledJoints: uid => disabledJoints(deviceUnits(worldSet(tab), defsHere(tab)).find(x => x.world === world.id && x.uid === uid)),
                follow: uid => followSection({ world, uid, channels: unitChannels(uid), twinShown: liveRun()?.run?.reality === 'simulation', where: 'card' }),
                twin: () => realWorld(world) && liveRun()?.run?.reality === 'simulation',
                ...(pageToken ? { seatAgent: (uid, agent) => seatRealtimeAgent(agentClis, { world, uid, agent, title: l10n('workbench.ui.unit-seat-thread-title', 'A live agent on {name}', { name: items.find(e => e.uid === uid)?.name ?? uid }) }), modelAgents: async () => cardAgentsOf(await agentClis.list()), tellSeated: (seat, text) => tellSeated(agentClis, seat, text),
                    // An agent CLI of this computer answers in a local thread of the world (a physical one on its units), never a cloud thread.
                    tellLocal: async (uid, agent, text, onEvent, thread) => {
                        const name = items.find(e => e.uid === uid)?.name ?? uid;
                        // A physical world shown on its twin (a simulated run in the pane) is told on the twin.
                        const reality = realWorld(world) && liveRun()?.run?.reality !== 'simulation' ? 'physical' : 'simulation';
                        const t = thread ?? await agentClis.start(world.address, agent.id, l10n('workbench.ui.unit-seat-thread-title', 'A live agent on {name}', { name }), reality).then(x => ({ address: x.address, run: x.run.id }));
                        // The pane shows the run the agent acts in unless the person picked another (agent-run-follow.js).
                        const follow = followAgentRun({ paneId, of: world.id, runId: t.run, reality, load: id => loadRun(roots, id, { fresh: true }), render });
                        const end = await agentClis.turn(t.address, localUnitPrompt({ world, uid, name, text, reality }), onEvent).finally(() => follow.stop());
                        return { ...t, text: end?.text ?? '', state: end?.state };
                    }, stopOnHost: uid => agentClis.stopUnit(world.address, uid) } : {}),
                ...(appRegistry.has('threads') ? { openThread: id => navigatePage(paneIdOf(tab), `/run/${encodeURIComponent(id)}`, { beside: true }) } : {}) }));
        // The view ends when a draw no longer shows this world in this pane.
        onCleanup(() => {
            kept.draws--;
            setTimeout(() => {
                if (kept.draws || worldViews.get(viewKey) !== kept)
                    return;
                worldViews.delete(viewKey);
                scene.dispose();
            }, 0);
        });
        // The 3D view is worth watching alone: its pane may go to cinema while it is shown.
        onCleanup(cinema.claim(paneIdOf(tab)));
    }
    catch (e) {
        wrap.append(notice(e.message, 'error'));
    }
    const fields = h('div', { class: 'details' });
    if (selected) {
        fields.append(h('div', {}, h('strong', {}, selected.name), h('div', { class: 'muted selectable', style: { fontSize: '10px' }, title: selected.deviceAddress }, `${selected.uid} · ${selected.device}`)));
        for (let i = 0; i < 3; i++)
            fields.append(h('div', { class: 'field' }, h('label', {}, ['x / mm', 'y / mm', 'z / mm'][i]), h('input', { type: 'number', 'aria-label': ['x / mm', 'y / mm', 'z / mm'][i], value: selected.position[i], onChange: e => { const position = [...selected.position]; position[i] = Number(e.target.value); try {
                    editWorld(world.id, ws => patchUnit(ws, world.id, selected.uid, { position }));
                }
                catch (err) {
                    toast(err, true);
                } } })));
        fields.append(h('div', { class: 'field' }, h('label', {}, l10n('workbench.ui.rotation-deg', 'Rotation / deg')), h('input', { type: 'number', 'aria-label': l10n('workbench.ui.rotation-deg', 'Rotation / deg'), value: Math.round(selected.rotation * 180 / Math.PI), onChange: e => editWorld(world.id, ws => patchUnit(ws, world.id, selected.uid, { rotation: Number(e.target.value) * Math.PI / 180 })) })));
        if ((world.groups ?? []).length)
            fields.append(h('div', { class: 'field' }, h('label', {}, l10n('workbench.ui.group', 'Group')), h('span', { class: 'field-value' }, h('span', {}, world.groups.find(g => g.uid === selected.group)?.name ?? '—'),
                sharing() ? null : button(icon('link'), e => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), setUnitGroupOperation, worldOpContext(world, tab), { messages: WORLD_MESSAGES, pick: worldPicks(world, tab), initial: { unit: selected.uid, ...(selected.group ? { group: selected.group } : {}) }, anchor: e.currentTarget }).catch(err => toast(err, true)), { class: 'icon-act', title: l10n('workbench.ui.put-in-a-group', 'Put in a group…'), 'aria-label': l10n('workbench.ui.put-in-a-group', 'Put in a group…'), 'data-operation-open': 'setUnitGroup' }))));
        // Changing the device changes what this unit is in this world (a draft until the world is saved): the world's
        // `setDevice` operation, in its op panel, offers every definition along the search path and any file (Browse…).
        fields.append(h('div', { class: 'field' }, h('label', {}, l10n('workbench.ui.device', 'Device')), h('span', { class: 'field-value' }, h('span', { class: 'selectable', title: selected.deviceAddress }, defOf(selected).name ?? selected.device),
            sharing() ? null : button(icon('replace'), e => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), setDeviceOperation, worldOpContext(world, tab), { messages: WORLD_MESSAGES, pick: worldPicks(world, tab), initial: { unit: selected.uid, device: selected.device }, anchor: e.currentTarget }).catch(err => toast(err, true)), { class: 'icon-act', title: l10n('workbench.ui.name-another-definition-for-this-unit', 'Name another device definition for this unit'), 'aria-label': l10n('workbench.ui.change-device', 'Change device…'), 'data-operation-open': 'setDevice' }))));
        // Each records stream of this unit in the run shown, folded at the timeline's moment (live: repaints as
        // records arrive), and its pose: the tool where a channel declares one, joints against their ranges.
        let chans = [];
        try {
            chans = defs[selected.deviceAddress] ? channelsOf(defs[selected.deviceAddress], selected) : [];
        }
        catch { /* an invalid unit override is reported by the world, not here */ }
        for (const [channel, records] of recordsOf(selected.uid)) {
            const card = h('div', { class: 'card' });
            const paint = () => {
                const at = moment(), t = at ?? Date.now();
                const st = stateAt(records, new Date(t).toISOString());
                const p = unitPose(selected, chans.filter(c => c.id === channel), () => records, t);
                const bars = p.joints ? p.joints.joints.map(j => h('div', { class: 'kv' }, h('span', {}, j.name), h('span', {}, String(Math.round(j.value * 1000) / 1000), j.frac !== null ? h('div', { class: 'progress-track', title: [`${j.min} … ${j.max}`, p.joints.units].filter(Boolean).join(' ') }, h('div', { style: { width: `${j.frac * 100}%` } })) : null))) : [];
                card.replaceChildren(...[h('h3', { class: 'panel-head' }, l10n('workbench.ui.channel-when', '{channel} · {when}', { channel, when: at === null ? (past ? l10n('workbench.ui.end', 'End') : l10n('workbench.ui.live', 'Live')) : l10n('workbench.ui.at-time', 'At {time}', { time: new Date(at).toLocaleTimeString() }) })), h('div', { class: 'kv' }, h('span', {}, l10n('workbench.ui.status', 'Status')), st.status), ...(p.joints ? bars : Object.entries(st.values).map(([k, v]) => h('div', { class: 'kv' }, h('span', {}, k), String(Math.round(v * 1000) / 1000)))), p.tool ? h('div', { class: 'muted', style: { fontSize: '10px' } }, l10n('workbench.ui.tool-posed-in-3d-at-join', 'Tool posed in 3D at {join} mm', { join: p.tool.at.map(v => Math.round(v)).join(', ') })) : null, p.joints ? h('div', { class: 'muted', style: { fontSize: '10px' } }, defs[selected.deviceAddress]?.links ? l10n('workbench.ui.joints-posed-on-the-linked-model', 'Joints read back from the stream, posed on the model\'s linked parts') : p.skeleton ? l10n('workbench.ui.joints-read-back-from-the-stream', 'Joints read back from the stream, drawn as the declared kinematic chain over the (rigid) model') : l10n('workbench.ui.joints-read-back-from-the-stream-2', 'Joints read back from the stream; this definition declares no kinematics, so they are not drawn')) : null, p.unknown.length ? h('div', { class: 'muted', style: { fontSize: '10px' } }, l10n('workbench.ui.state-unknown-not-posed', 'State unknown: not posed')) : null, st.pending.length ? h('div', { class: 'kv' }, h('span', {}, l10n('workbench.ui.pending', 'Pending')), l10n('workbench.ui.commands-not-yet-followed-by-a-state', '{count, plural, one {# command} other {# commands}} not yet followed by a state', { count: st.pending.length })) : null].filter(Boolean));
            };
            paint();
            const writer = !past ? liveRun()?.streams.get(`${selected.uid}.${channel}`) : null;
            if (writer)
                onCleanup(writer.subscribe(() => { if (moment() === null)
                    paint(); }));
            onCleanup(clock.subscribe(() => paint()));
            fields.append(card);
        }
        // What the records do to the whole model at this moment: its body, parts no record moves, parts that glow.
        const def = defs[selected.deviceAddress];
        if (def?.links || def?.root) {
            const card = h('div', { class: 'muted', style: { fontSize: '10px' } });
            const paint = () => {
                const recs = recordsOf(selected.uid), p = unitPose(selected, chans, id => recs.get(id), moment() ?? Date.now(), def), n = p.nodes, names = list => list.join(', ');
                card.replaceChildren(...[
                    def.root ? h('div', {}, p.root ? l10n('workbench.ui.body-placed-from-records', 'Body placed from {channel} records', { channel: def.root.channel }) : l10n('workbench.ui.body-at-its-placement', 'Body at its placement: no {channel} position at this moment', { channel: def.root.channel })) : null,
                    n?.held.length ? h('div', {}, l10n('workbench.ui.no-value-drawn-as-modelled', 'No value at this moment, drawn as modelled: {names}', { names: names(n.held) })) : null,
                    n?.undriven.length ? h('div', {}, l10n('workbench.ui.not-driven-drawn-as-modelled', 'No channel drives these, drawn as modelled: {names}', { names: names(n.undriven) })) : null,
                    n?.spun.length ? h('div', {}, l10n('workbench.ui.turned-by-a-recorded-rate', 'Turned by a recorded rate (a picture of motion, not a measured angle): {names}', { names: names(n.spun) })) : null,
                    n?.glow.size ? h('div', {}, l10n('workbench.ui.lit-from-records', 'Lit from records: {names}', { names: names([...n.glow.keys()]) })) : null
                ].filter(Boolean));
            };
            paint();
            onCleanup(clock.subscribe(() => paint()));
            fields.append(card);
        }
        fields.append(deviceCard(selected));
        // Its channels, runs and grants, as the devices app shows them (a unit opened from its tile keeps them here).
        const unitRow = unitDetails(unitKey(world.id, selected.uid));
        if (unitRow)
            fields.append(unitRow);
        if (live.has(selected.uid))
            fields.append(h('div', { class: 'details-actions' }, button(icon('cpu'), () => openUnit(unitKey(world.id, selected.uid)), { class: 'icon-act', title: l10n('workbench.ui.open-device', 'Open device'), 'aria-label': l10n('workbench.ui.open-device', 'Open device') })));
    }
    else if (selectedGroup) {
        const ask = (op, initial, e) => openOperation(paneAt(paneIdOf(tab) ?? activeTab().focus), op, worldOpContext(world, tab), { messages: WORLD_MESSAGES, pick: worldPicks(world, tab), initial, ...(e ? { anchor: e.currentTarget } : {}) }).catch(err => toast(err, true));
        const g = selectedGroup, holds = [...world.units, ...(world.groups ?? [])].filter(x => x.group === g.uid).map(x => x.name);
        fields.append(h('div', {}, h('strong', {}, g.name), h('div', { class: 'muted selectable', style: { fontSize: '10px' } }, [g.uid, g.group ? l10n('workbench.ui.in-group', 'In {group}', { group: g.group }) : null, g.size_mm ? l10n('workbench.ui.group-size-mm', '{size} mm', { size: g.size_mm.join(' × ') }) : null].filter(Boolean).join(' · '))), holds.length ? h('p', { class: 'muted' }, holds.join(', ')) : null);
        if (!sharing()) {
            const act = (glyph, label, run, op) => button(icon(glyph), run, { class: 'icon-act', title: label, 'aria-label': label, 'data-operation-open': op });
            fields.append(h('div', { class: 'details-actions' },
                act('pencil', l10n('workbench.ui.change-group', 'Change group…'), e => ask(patchGroupOperation, { group: g.uid, name: g.name, ...(g.size_mm ? { size_mm: g.size_mm } : {}) }, e), 'patchGroup'),
                act('link', l10n('workbench.ui.put-in-a-group', 'Put in a group…'), e => ask(setUnitGroupOperation, { unit: g.uid, ...(g.group ? { group: g.group } : {}) }, e), 'setUnitGroup'),
                act('plus', l10n('workbench.ui.add-a-group', 'Add a group…'), e => ask(addGroupOperation, { parent: g.uid }, e), 'addGroup'),
                act('x', l10n('workbench.ui.remove-group', 'Remove group'), () => removeGroupOperation.run({ group: g.uid }, worldOpContext(world, tab)).catch(err => toast(err, true)), 'removeGroup')));
        }
    }
    else
        fields.append(h('p', { class: 'muted details-empty' }, l10n('workbench.ui.select-a-machine-in-the-scene', 'Select a machine in the scene or list to see its placement')));
    // The details belong to the right dock and the focused pane only.
    right?.append(fields);
}
/** A folder's `.view.json` (domain/world/folder-view.js): its config, and what was wrong with it (a file the pane then
 *  reports and leaves alone). A drive that refuses the read (a mirrored host, a folder with no config) reads as none. */
async function readFolderView(drive, dir) {
    const read = await Promise.resolve(drive.read?.(folderViewPath(dir))).catch(() => null);
    return parseFolderView(read?.bytes ?? read ?? null);
}
/** What the shell says about a `.view.json` the file browser cannot use (the same words the apps' reader uses). */
const folderViewProblem = (problem, at) => problem.kind === 'not-object'
    ? l10n('workbench.ui.at-is-not-a-json-object', '{at} is not a JSON object', { at })
    : l10n('workbench.ui.at-is-not-json-message', '{at} is not JSON ({message})', { at, message: problem.message });
function checkFolder(addr, drive, path) {
    let c = folderChecks.get(addr);
    if (!c) {
        c = { done: false };
        c.promise = (async () => {
            const entries = await drive.list(path);
            const runs = await testRunsFolder(drive, path, entries);
            return { runs, problem: runs ? null : (await readFolderView(drive, path)).problem };
        })().then(v => { Object.assign(c, v, { done: true }); }, error => { Object.assign(c, { error, done: true }); });
        folderChecks.set(addr, c);
    }
    return c;
}
/**
 * A folder of a drive in a pane (openFolderAt): the file browser at that folder. Three things about a folder are the
 * shell's to say first. A listing that fails is shown as the error it is. A folder of recorded test runs (a batch, or
 * its runs/) is drawn as its runs: verdicts, open questions, review all (editors/runs-folder.js; the run editor's
 * review queue is the shell's). A `.view.json` that is not a JSON object is reported above the browser, which then
 * draws the folder as one with no view file.
 */
async function renderFolder(context, app) {
    const { detail, seq } = context, pane = current();
    const addr = pane.at, at = locate(addr), title = at?.path.split('/').pop() || at?.source.name || null;
    if (!at)
        return void detail.append(header(title, null), h('div', { class: 'detail-body' }, notice(l10n('workbench.ui.addr-no-drive-here-reaches-it', '{addr}: no drive here reaches it', { addr }), 'error')));
    // One folder has one page: a pane kept on the address page of a folder that is now a Drive node (the person began
    // to work in its organisation) goes to the node's page.
    const page = folderPage(at.source, at.path);
    if (addressOfFilesPage(pane.route) === addr && addressOfFilesPage(page) !== addr)
        pane.route = page;
    const check = checkFolder(addr, at.source, at.path);
    // A folder the explorer opened waits for what the shell says first (no browser drawn under a batch's runs). One
    // the browser itself moved to is on the page already: it stays, and is drawn again when the answer is in.
    if (!check.done) {
        if (live.get(context.paneId)?.id === `app:${FILE_BROWSER}:${pane.route}`)
            void check.promise.then(() => { if (current()?.at === addr) render(); });
        else {
            await check.promise;
            if (seq !== renderSeq)
                return;
        }
    }
    if (check.error) {
        // The next draw asks the drive again: a host that was quiet may answer.
        folderChecks.delete(addr);
        return void detail.append(header(title, null), h('div', { class: 'detail-body' }, errorNotice(check.error, check.error.message, 'error')));
    }
    if (check.runs) {
        detail.append(header(title, null));
        const body = h('div', { class: 'detail-body' });
        detail.append(body);
        // The runs' list is drawn with the editors' styles (the run replay's rows and pills).
        await ensureEditorStyles();
        if (seq !== renderSeq)
            return;
        return void onCleanup(mountRunsFolder(body, { source: at.source, runs: check.runs, onOpenPath: path => openFileAt(path, () => { }, { source: at.source }) }));
    }
    if (!app)
        return noSuchApp(context, pane);
    for (const p of app.contributes?.panels ?? [])
        panels.contribute(`view:${context.paneId}`, p);
    renderMountedApp(context, app);
    if (check.problem)
        detail.querySelector('.detail-body')?.before(notice(folderViewProblem(check.problem, folderViewPath(at.path)), 'warn'));
}
/**
 * A files pane: the file chosen on its drive, in its editor, through its drive (paths of the drive). A folder chosen (a
 * link that names one) takes the pane to the file browser at that folder (showFolderIn). With no file chosen it is a
 * new tab at the folder the pane is in (renderStartIn). Its folder is the explorer, which moves it between folders and
 * opens a folder (openFolderAt).
 */
async function renderFiles({ detail, right, seq, paneId, focused }) {
    const tab = current();
    const { drive } = placeOf(tab);
    if (!drive)
        return void detail.append(h('div', { class: 'detail-body' }, notice(l10n('workbench.ui.no-drive-here', 'Nothing to open here yet'), 'muted')));
    // A new tab lists no directory, so it is drawn before the listing answers: a redraw on a slow host would otherwise
    // leave the pane empty until then. A dashboard pane whose optional file was not given stays empty: the start view
    // watches its folder, and a simulation writing its run beside it would draw the shell again and restart the sim.
    if (!tab.selected)
        return void (activeTab().dashboard ? detail.append(header(tab.title ?? null, null), h('div', { class: 'detail-body' })) : renderStartIn(detail, tab, drive, right));
    try {
        // The file's own folder: the explorer may have moved the pane's folder while the file stays shown.
        const entries = await drive.list(parentOf(tab.selected));
        if (seq !== renderSeq)
            return;
        const entry = entries.find(e => e.path === tab.selected);
        // A folder is not opened as a file: the pane becomes the file browser at that folder, the one view of a folder.
        if (entry?.kind === 'directory') {
            showFolderIn(tab, drive, entry.path);
            persistUI();
            return void render();
        }
        if (!entry) {
            // A path that was renamed or moved (docs/addresses.md § moved paths): the pane takes the path the file is at
            // now, so its saves go there (a write at the old path makes a new file).
            const now = await movedTo(drive, tab.selected);
            if (now && seq === renderSeq && tab.selected !== now) {
                const was = tab.selected;
                Object.assign(tab, { cwd: parentOf(now), selected: now });
                rememberFile(drive.id, now);
                persistUI();
                toast(l10n('workbench.ui.was-is-at-to-now', '{was} is at {to} now', { was, to: now }));
                return void render();
            }
            if (await confirmedGone(drive, tab.selected) && seq === renderSeq)
                fileGone(tab, drive, detail, right);
            else if (seq === renderSeq)
                renderStartIn(detail, tab, drive, right);
            return;
        }
        // Through its drive: the editor's paths are the drive's; a ref in the file is read against the file's own folder.
        const { source, path } = fileSourceOf(tab, entry.path), toDrive = p => cleanPath(p);
        // The header names the file, not its editor or its path (docs/wave-j.md §3): "open with" is in the pane's ⋯ menu.
        // The meta says only what differs from what a person expects (an editable file says nothing).
        // A paired host's file whose follow stopped (the link dropped, the host went quiet) says so until it is followed again.
        const notFollowed = unfollowed.get(drive.id);
        detail.append(header(fileTitles.get(address(drive.id, entry.path)) ?? tab.title ?? shownNameAmong(entry.path, openPaths()), [source.write ? null : l10n('workbench.ui.read-only-2', 'Read only'), notFollowed ? l10n('workbench.ui.not-followed-message', 'Not followed: {message}', { message: notFollowed }) : null].filter(Boolean).join(' · ') || null));
        // A file is a recent when the pane comes to show it, not every time the pane redraws: a redraw of the pane beside
        // the one the person opened would otherwise put the file already open on top of recents.json.
        const noted = address(drive.id, entry.path);
        if (tab.kind === 'files' && tab.noted !== noted) {
            tab.noted = noted;
            rememberFile(drive.id, entry.path);
        }
        // A file of a drive that can watch (a paired host, or the local host this page came from) is followed: the folder's watch says which file changed (its
        // person, another page, an agent), and this pane reads it again — the pane reads its file on every draw, so the
        // draw is what shows the new bytes. Its own save is not a change to follow (files.js drops that one push).
        if (typeof drive.watch === 'function') {
            const stopWatch = drive.watch(({ paths = [], more = false, gap = false, stopped = null }) => {
                if (stopped) {
                    unfollowed.set(drive.id, stopped);
                    return void render();
                }
                unfollowed.delete(drive.id);
                // After a dropped watch reconnects (`gap`), only a file that changed meanwhile is followed.
                if (gap ? !paths.includes(entry.path) : (!more && !paths.includes(entry.path)))
                    return;
                places.forget(address(drive.id, entry.path));
                // A mounted app reads its file when it mounts, so it reaches the new bytes through a fresh mount, unless
                // it holds unsaved edits (its save then names the version it read) or follows its file itself (it asked
                // `ctx.watch`, `watchFile`): it shows the new text and keeps its selection. Such an editor draws the change
                // itself, so the shell does not draw again: a draw detaches and re-attaches its surface, and a frame
                // painted between the two shows the pane blank (a board written from elsewhere flickered white).
                if (live.get(paneId)?.data.surface?.followsFile)
                    return;
                if (!detail.querySelector('.cagi-dirty'))
                    live.reload(paneId);
                render();
            }, { path: parentOf(entry.path) });
            onCleanup(stopWatch);
        }
        const body = h('div', { class: 'detail-body' }, markLoading(null, { ariaLabel: l10n('workbench.ui.loading-file', 'Loading file…') }));
        detail.append(body);
        // A kept editor (registry.js keepAlive) stays mounted across redraws (docs/regions.md § a redraw keeps an
        // editor). It mounts again when the pane opens its file at a line (a new open), unless it holds unsaved edits,
        // or when the pane's mode changes: the params and autorun it opens the file with, and whether it shows the file
        // as its node graph, are part of its key.
        const kept = live.get(paneId);
        if (kept && tab.pendingLine?.path === entry.path && !kept.data.surface?.mark.querySelector('.cagi-dirty'))
            live.reload(paneId);
        const asGraph = paneShowsGraph(tab, entry.path);
        const mode = tab.params || tab.autorun || asGraph ? JSON.stringify([tab.params ?? null, !!tab.autorun, ...(asGraph ? ['graph'] : [])]) : '';
        // A kept editor outlives this draw: its callbacks reach the pane by its id, not this draw's pane object.
        const paneNow = () => tabs.map(t => t.panes[paneId]).find(Boolean) ?? tab;
        // View state is per file and per editor (a camera pose means nothing to the text editor).
        const opening = openFile(body, { source, path, entry: { ...entry, id: path, path }, editor: paneEditor(tab, entry.path), mode, isStale: () => seq !== renderSeq,
            pane: { id: paneId, owner: fileOwner(drive.id, entry.path), focused: !!focused }, host: { ...paneHost(paneId, { source, toDrive, drive }), runs: runServices(paneNow), asGraph, showGraph: () => { const graph = graphEditorFor(entry.path); if (graph)
                    openGraphView(drive, entry.path, graph, paneId); },
                // The editor names what the file is (a run.json is a thread named by its title): the pane's header says it.
                nameFile: title => { const key = address(drive.id, entry.path); if (typeof title === 'string' && title && fileTitles.get(key) !== title) {
                    fileTitles.set(key, title); nameRecent({ scope: drive.id, path: entry.path }, title); render();
                } } },
            stateFor: id => { const own = tab.viewerState?.[`${id}:${entry.path}`]; const start = own ?? (paneEditor(tab, entry.path) === id || !paneEditor(tab, entry.path) ? tab.view : undefined); return tab.params || tab.autorun ? { ...start, ...(tab.params ? { params: tab.params } : {}), ...(tab.autorun ? { autorun: true } : {}) } : start; }, onState: (s, id) => { const p = paneNow(); p.viewerState ??= {}; p.viewerState[`${id}:${entry.path}`] = s; persistUI(); },
            // The pane shows another file in place: a path of this drive, or an address of any drive here. `view`: the
            // first view of its editor (`editor`, the one asking: the same editor opens the same kind), read once.
            onOpenPath: (p, { view = null, editor = null } = {}) => { const there = isAddress(p) ? locate(p) : null, to = there ? there.path : toDrive(p), src = there ? there.source : drive, at = paneNow(); if (!src)
                return; Object.assign(at, { kind: 'files', source: src.id, cwd: parentOf(to), selected: to }); if (view && editor) {
                at.viewerState ??= {};
                at.viewerState[`${editor}:${to}`] = view;
            } openWith(at, null); persistUI(); render(); },
            // The editor asks for its file again (a recording that grew): a kept one is dropped, so the draw reads it.
            claimCinema: () => cinema.claim(paneIdOf(tab)), reload: () => { live.reload(paneId); render(); }, openWith: id => { openWith(paneNow(), id); render(); } });
        // A kept editor is in `body` now (openFile seats it before its first wait): the frame it waited in goes, before
        // anything below asks the pane for its head.
        dropEarly(detail);
        const { editor, dispose, header: slot, mark } = await opening;
        // The line the editor opened at is spent: the next open of this file starts where the person left it.
        if (tab.pendingLine?.path === entry.path) {
            const { id: lineEditor, path: linePath } = tab.pendingLine;
            delete tab.pendingLine;
            const rest = { ...(tab.viewerState?.[`${lineEditor}:${linePath}`] ?? {}) };
            delete rest.line;
            if (Object.keys(rest).length)
                tab.viewerState[`${lineEditor}:${linePath}`] = rest;
            else
                delete tab.viewerState?.[`${lineEditor}:${linePath}`];
        }
        // A run's replay carries the questions asked in that run, in the right dock, while its pane has focus.
        if (seq === renderSeq && questionOptions && /(^|\/)runs\/[^/]+\/run\.json$/.test(entry.path))
            onCleanup(startQuestionsTab({ panels, owner: fileOwner(drive.id, entry.path), ...questionOptions, only: askedIn(entry.path.split('/').at(-2)) }));
        // A live editor's own header row (its tabs, undo, menu) sits in the pane's header, its mark beside the title.
        if (slot && seq === renderSeq)
            detail.querySelector('.detail-head .toolbar')?.append(slot);
        if (mark && seq === renderSeq)
            placeMark(detail, mark);
        // The header states what the person cannot do with this file: only a source that takes no write says anything.
        // A file the person may write needs no words, whatever this editor does: a page viewer's Code button edits it,
        // an agent's page changes it by its own actions. Nor does a recording (a stream's records): nobody expects to
        // edit one.
        const said = editor.capabilities?.recording || source.write ? null : editor.capabilities?.edit ? l10n('workbench.ui.read-only-source-edits-download-as', 'Read-only source; edits download as a copy') : l10n('workbench.ui.view-only', 'View only');
        const meta = detail.querySelector('.detail-meta');
        // A share raised to edit while the file is open: the words it said go with it.
        if (meta && !said)
            meta.remove();
        else if (meta && said)
            meta.textContent = meta.title = said;
        else if (said)
            h1Of(detail.querySelector('.detail-row'))?.after(h('span', { class: 'detail-meta', title: said }, said));
        if (seq !== renderSeq)
            dispose();
        else
            onCleanup(dispose);
    }
    catch (e) {
        // A listing a moment old can still name a file deleted since: its read says so, and its drive confirms it.
        if (e?.status === 404 && tab.selected && await confirmedGone(drive, tab.selected) && seq === renderSeq) {
            detail.replaceChildren();
            fileGone(tab, drive, detail, right);
        }
        else if (seq === renderSeq)
            detail.append(h('div', { class: 'detail-body' }, errorNotice(e, e.message, 'error')));
    }
}
/** Whether the drive says, from a fresh look, that `path` is not there (a listing a moment old may not name a new file). */
const confirmedGone = async (drive, path) => typeof drive.exists === 'function' && !(await drive.exists(path).catch(() => true));
/** The file a pane shows is not there (deleted, or moved where nothing recorded it): the pane is a new tab here again, says so, and recents forget it. */
function fileGone(tab, drive, detail, right = null) {
    const gone = tab.selected;
    tab.selected = null;
    forgetRecent({ scope: scopeOf(drive), path: gone });
    persistUI();
    toast(l10n('workbench.ui.path-is-not-here-any-more', '{path} is not here any more', { path: gone }));
    renderStartIn(detail, tab, drive, right);
}
/**
 * A collapsed dock's hover labels (docs/regions.md § the collapsed rail): a row of the icon rail names itself beside
 * the rail while the pointer or the keyboard is on it. Its tooltip (`title`) waits meanwhile, so one label shows. The
 * label goes toward the panes: after the left rail, before the right one (`end`); a right-to-left page mirrors both.
 */
function railLabels(rail, { end = false } = {}) {
    let tip = null, on = null;
    const hide = () => { tip?.remove(); tip = null; if (on?.dataset.railTitle !== undefined) {
        on.title = on.dataset.railTitle;
        delete on.dataset.railTitle;
    } on = null; };
    const show = el => {
        if (el === on)
            return;
        hide();
        const text = el.querySelector('.dock-tab-label')?.textContent.trim() || el.getAttribute('aria-label') || el.title;
        if (!text)
            return;
        on = el;
        if (el.title) {
            el.dataset.railTitle = el.title;
            el.removeAttribute('title');
        }
        const r = el.getBoundingClientRect(), before = (getComputedStyle(rail).direction === 'rtl') !== end;
        tip = h('div', { class: 'rail-label' + (before ? ' before' : ''), role: 'tooltip' }, text);
        Object.assign(tip.style, { top: `${r.top + r.height / 2}px`, left: `${before ? r.left - 8 : r.right + 8}px` });
        document.body.append(tip);
    };
    const row = e => e.target.closest?.('.dock-tab, .rail-button');
    rail.addEventListener('pointerover', e => { const el = row(e); el && e.pointerType === 'mouse' ? show(el) : hide(); });
    rail.addEventListener('pointerleave', hide);
    rail.addEventListener('focusin', e => { const el = row(e); el?.matches(':focus-visible') ? show(el) : hide(); });
    rail.addEventListener('focusout', hide);
    rail.addEventListener('click', hide);
    onCleanup(hide);
}
/** The open run a pane shows live: the one it picked, else the one this page opened last of the file. */
const paneLiveRun = (paneId, of) => openRunById(liveRunOf(paneId, of)) ?? openRun(of);
/**
 * The simulator (docs/wave-j.md §18): one run of a world, live or as a replay. Its list is the runs of the worlds the
 * pane's place shows (each world's folder, and the pane's), world by world: the pane's open run (live) first, then its other runs, newest first. The pane shows the chosen one in the
 * world's view on its pane's clock (clock.js, timeline.js): the time bar scrubs it (and, by its scope, other time-aware
 * panes), and a live run's right end is magnetic — dragged within reach of it, the playhead snaps back to live. This list
 * picks what the world view's run picker picks (runs.js).
 */
let simRuns = { key: null, at: 0, runs: [], pending: false };
/** The runs of the worlds a pane shows (their run roots), read again every 15 s while a simulator shows them. */
function simulatorRuns(pane = current()) {
    const roots = [...new Map(worldsHere(pane).flatMap(w => runRootsOf(w, pane)).map(s => [s.id, s])).values()], key = roots.map(s => s.id).sort().join('|');
    if (!roots.length)
        return [];
    if ((simRuns.key !== key || Date.now() - simRuns.at > 15_000) && !simRuns.pending)
        readSimRuns(roots, key, { fresh: simRuns.key === key });
    return simRuns.key === key ? simRuns.runs : [];
}
/**
 * Read the simulator rail's runs, and draw again when what it lists changed. New roots draw first from the listings
 * already kept (runs.js listRuns), which may predate a run (a fork made since), so that read is followed at once by a
 * fresh one. A refresh that found a new run was drawn only by some later draw, so the rail could go on without the
 * world's other open run (the gate, 2026-11-03 and 04: "the rail to offer the other open run" waited 90 s).
 */
function readSimRuns(roots, key, { fresh }) {
    simRuns.pending = true;
    const said = runs => runs.map(r => `${r.id}:${r.ended ?? ''}:${JSON.stringify(r.standing ?? null)}`).join('|');
    Promise.all(roots.map(s => listRuns(s, { fresh }))).then(v => {
        const runs = v.flatMap(x => x.runs), changed = simRuns.key !== key || said(simRuns.runs) !== said(runs);
        simRuns = { key, at: Date.now(), runs, pending: false };
        if (changed && tabs.some(t => Object.values(t.panes).some(p => p.kind === 'simulator')))
            render();
        if (!fresh)
            readSimRuns(roots, key, { fresh: true });
    }, () => { simRuns.pending = false; });
}
/** The agents seated in an open run (its members now), for the wiring view's read-only blocks. */
const seatedAgents = run => run ? [...membersAt(run.members ?? []).agents].map(id => ({ id })) : [];
/** Run `id` of the file at `of`, as its run view (its run.json: members, conversation, streams), in a pane beside. */
async function openRunOf(roots, of, id) {
    const run = (await runsOfFile(roots, of, { fresh: true })).find(r => r.id === id), loc = run && locate(address(run.root.id, `runs/${id}/run.json`));
    if (!loc)
        throw Error(l10n('workbench.ui.run-id-is-not-in-runs', 'Run {id} is not in runs/ beside the file', { id }));
    openFileAt(loc.path, () => { }, { source: loc.source, split: true });
}
/**
 * The wiring of the world at `addr` (its View as Node Graph, wiring.js: what controls what, edited into world.tsx), in a
 * pane beside `beside` (a pane id, else the focused pane), in the folder the world is found from.
 */
function openWiring(addr, beside = null) {
    const tab = activeTab(), pid = 'p' + paneSeq++, at = catalogFolderOf(addr, 'worlds') ?? folderOf(addr);
    tab.root = splitPane(tab.root, beside && tab.panes[beside] ? beside : tab.focus, 'x', pid, nextSplitId);
    delete tab.zoom;
    tab.panes[pid] = { kind: 'wiring', source: driveOf(at), cwd: addressPath(at), domain: 'all', world: addr };
    tab.focus = pid;
    render();
}
/** A wiring pane: the world's wiring view (its View as Node Graph), filling the pane. */
function renderWiring({ detail, right }) {
    const pane = current(), world = currentWorld(pane);
    if (!world)
        return noWorld(detail, pane);
    const defs = defsHere(pane), live = () => paneLiveRun(paneIdOf(pane), world.id);
    const channelsOfUnit = uid => { const e = world.units.find(u => u.uid === uid); try {
        return e ? channelsOf(defs[e.deviceAddress], e) ?? [] : [];
    }
    catch {
        return [];
    } };
    detail.append(h('div', { class: 'wr-pane', 'data-wiring-pane': world.id }, wiringView(world, { channelsOf: channelsOfUnit, agents: () => seatedAgents(live()), toast, inspectorHost: right }).el));
}
function renderSimulator(context) {
    const pane = current(), shown = currentWorld(pane);
    if (!shown)
        return noWorld(context.detail, pane);
    pane.world = shown.id;
    // The world's view of the run shown: its scene and its run picker. Its left tab is this one, not its units.
    renderWorld(context, { outline: false });
    // The simulator's outliner: each world here on its own row, which shows it live (the pane's open run, marked by a dot),
    // then its other runs, newest first, simulated and physical together, each with its reality (`.reality`): an open one shows live, a past one as a replay.
    const runs = simulatorRuns(pane);
    sideRail(`view:${paneIdOf(pane)}`, { id: 'runs', label: () => l10n('workbench.ui.runs-tab', 'Runs'), icon: 'history', title: l10n('workbench.ui.the-runs-of-the-worlds-here', 'The runs of the worlds here: live, then recorded'), draw: el => {
            const list = h('div', { class: 'outline runs-list', role: 'listbox', 'aria-label': l10n('workbench.ui.runs', 'Runs') });
            let rows = 0;
            for (const w of worldsHere(pane)) {
                const picked = pickedRun(paneIdOf(pane), w.id), live = paneLiveRun(paneIdOf(pane), w.id), open = live?.id ?? null, shown = pane.world === w.id;
                const choose = runId => { pane.world = w.id; pane.selected = null; pickRun(paneIdOf(pane), w.id, runId); persistUI(); render(); };
                list.append(outlineRow({ name: w.name, group: true, dot: open ? 'live' : null, token: open ? l10n('workbench.ui.live', 'Live') : realWorld(w) ? l10n('workbench.ui.physical', 'Physical') : isDesign(w) ? l10n('workbench.ui.design', 'Design') : l10n('workbench.ui.simulation', 'Simulation'), title: open ? l10n('workbench.ui.live-run-id', 'Live · run {id}', { id: open }) : l10n('workbench.ui.live-nothing-recorded-yet', 'Live · nothing recorded yet'), selected: shown && !picked, data: { 'data-run': 'live', 'data-world': w.id } }, () => choose(null)));
                for (const r of runsOf(runs, w.id).filter(r => r.id !== open)) {
                    rows++;
                    // Another open run of the world is offered live, as the world's selector offers it.
                    const alsoLive = !!openRunById(r.id);
                    list.append(outlineRow({ name: runLabel(r, { live: alsoLive }), child: true, token: r.reality ? realityMark(r.reality) : null, title: alsoLive ? l10n('workbench.ui.live-run-id', 'Live · run {id}', { id: r.id }) : l10n('workbench.ui.replay-of-name', 'Replay · {name}', { name: w.name }), selected: shown && picked === r.id, data: { 'data-run': r.id } }, () => { if (alsoLive)
                        pickLiveRun(paneIdOf(pane), w.id, r.id); choose(alsoLive ? null : r.id); }));
                }
            }
            el.append(list);
            outlineFilter(el, rows, pane);
        } });
}
/**
 * The user agent's awareness of a place (domain/world/awareness.js; `POST /platform/v1/action-suggestions/home`,
 * docs/home.md § the line): the line above a Home's prompt bar and the suggestions that sharpen it, by folder and app.
 * The platform answers at once with what it keeps and looks again out of the request; while it says `pending` this
 * asks again every few seconds (six times at most). It never blocks a draw: until the agent has answered, the Home
 * shows the shell's own line and its fixed tiles. The last answer of a place is kept in the browser (the 40 newest
 * places), so the next visit opens on it. Nothing is asked signed out: a guest has no agent.
 *
 * `body()` is what the agent reads, or null while the folder's listing is not read yet: an empty listing would be
 * answered as an empty folder. `repaint` draws the view that shows this place now.
 */
const awarenesses = new Map(), AWARE_STORE = 'commandagi-awareness', AWARE_KEPT = 40;
// One ask at a time: two panes that open together would each make a new account's first look, and each first look
// mints the account's user agent when it has none (api-worker data/default-agents.ts).
let awareTurn = Promise.resolve();
const awareStore = write => { try {
    const all = JSON.parse(localStorage.getItem(AWARE_STORE) ?? '{}') ?? {};
    if (!write)
        return all;
    write(all);
    localStorage.setItem(AWARE_STORE, JSON.stringify(Object.fromEntries(Object.entries(all).sort(([, x], [, y]) => (y.t ?? 0) - (x.t ?? 0)).slice(0, AWARE_KEPT))));
}
catch { /* a browser with no storage keeps nothing between visits */ } return {}; };
function awarenessAt(key, body, repaint) {
    if (!accountSignedIn)
        return null;
    const id = `${ownAccount()?.account ?? ''}\n${key}`;
    let e = awarenesses.get(id);
    if (!e) {
        const kept = awareStore()[id]?.v;
        e = { value: kept && typeof kept.line === 'string' && Array.isArray(kept.suggestions) ? kept : null, at: 0, busy: false, tries: 0, repaint: null };
        awarenesses.set(id, e);
    }
    // The shell draws a pane anew often, and each draw makes a new view. An answer draws the view that asked last,
    // not the one that was there when the ask left (that one may be gone, and its paint does nothing).
    e.repaint = repaint;
    const asked = !e.busy && Date.now() - e.at > 60_000 ? body() : null;
    if (asked) {
        e.busy = true;
        e.at = Date.now();
        awareTurn = awareTurn.then(() => fetch('/platform/v1/action-suggestions/home', { method: 'POST', headers: { 'content-type': 'application/json', ...(pageToken ? { 'x-commandagi-window': pageToken } : {}) }, body: JSON.stringify(asked) }))
            .then(r => r.ok ? r.json() : { status: 'error' }).catch(() => ({ status: 'error' }))
            .then(j => {
                e.busy = false;
                const next = typeof j?.line === 'string' && j.line.trim() && Array.isArray(j.suggestions) ? { line: j.line.trim(), focus: typeof j.focus === 'string' ? j.focus : '', suggestions: j.suggestions } : null;
                const changed = !!next && JSON.stringify(next) !== JSON.stringify(e.value);
                if (next) {
                    e.value = next;
                    awareStore(all => { all[id] = { v: next, t: Date.now() }; });
                }
                if (j?.status === 'pending' && ++e.tries < 6)
                    setTimeout(() => { e.at = 0; e.repaint?.(); }, 4000);
                else
                    e.tries = 0;
                if (changed)
                    e.repaint?.();
            });
    }
    return e.value;
}
/**
 * The account's own recent threads and contacts (`/platform/v1/locate/recent`): the Search sheet's suggestions before
 * anything is typed, and the account's own things in the same list as the project's (docs/next.md § 16). Asked at most
 * every five minutes, like the new tab's opener lines; the open sheet repaints when they land. `null` signed out, and
 * a platform that cannot answer suggests nothing rather than interrupting the sheet.
 */
let accountRecents = { at: 0, threads: [], contacts: [], pending: null, repaint: null };
function accountRecentsFor(repaint) {
    if (!accountSignedIn)
        return null;
    accountRecents.repaint = repaint ?? accountRecents.repaint;
    if (!accountRecents.pending && Date.now() - accountRecents.at > 5 * 60 * 1000) {
        const pending = {};
        accountRecents.pending = pending;
        void fetch('/platform/v1/locate/recent?domains=threads,contacts&limit=4', { headers: pageToken ? { 'x-commandagi-window': pageToken } : {}, cache: 'no-store' })
            .then(r => r.ok ? r.json() : { domains: {} })
            .catch(() => ({ domains: {} }))
            .then(j => {
                if (accountRecents.pending !== pending)
                    return;
                // A row the sheet could not open is not a suggestion: a title and the address it opens are both its.
                const own = (domain, most) => (Array.isArray(j?.domains?.[domain]) ? j.domains[domain] : [])
                    .filter(x => typeof x?.title === 'string' && x.title.trim() && typeof x?.href === 'string' && x.href)
                    .slice(0, most)
                    .map(x => ({ title: x.title.trim(), href: x.href, ...(typeof x.subtitle === 'string' && x.subtitle.trim() ? { subtitle: x.subtitle.trim() } : {}) }));
                const again = accountRecents.repaint;
                accountRecents = { at: Date.now(), threads: own('threads', 2), contacts: own('contacts', 1), pending: null, repaint: null };
                again?.();
            });
    }
    return { threads: accountRecents.threads, contacts: accountRecents.contacts };
}
/**
 * Put `next` in the pane `pane` (the object the tab holds) in place of what it showed. The pane stays where it is (its
 * drive and folder) unless `next` names another place.
 */
function replacePane(pane, next) { const at = placeFrom(pane); for (const k of Object.keys(pane))
    delete pane[k]; Object.assign(pane, 'source' in next ? {} : at, next); }
/** A drive (or another way to a file) the pane is asked to show: what a new tab's "open" tiles do. The pane moves there. */
/** The desktop app's folder dialog: the folder picked becomes a drive of its own, listed in the explorer. */
async function openFolder(pane) {
    const picked = await openLocalSource();
    sources[picked.id] = picked;
    replacePane(pane, { kind: 'files', source: picked.id, cwd: '', selected: null });
    showFiles();
    render();
}
/**
 * A suggestion chosen (docs/suggestions.md): its verb on its ref. `open` a world in the world view, a dashboard template
 * with its values (no questions), any other file in this pane; `new` a document in an editor; `app` a view of the
 * folder; `ask` an agent (a thread starts on the line and names the ask's file); `review` a proposal on the tasks app's task page, the pane at
 * the folder that holds its `proposals/`. A tile never approves anything: the review view does, by a person's act.
 */
function runStartTile(pane, t) {
    if (t.verb === 'review') {
        // Projects reads its pane's folder (the one that holds `proposals/`): the task page is named by the file's
        // path in that folder.
        const folder = folderOf(folderOf(t.ref)), route = `/app/projects/tasks/${addressPath(t.ref).split('/').slice(-2).map(encodeURIComponent).join('/')}`;
        const found = appForPage(pageApps(), route);
        if (!found)
            return toast(l10n('workbench.ui.nothing-in-this-workbench-answers-href', 'Nothing in this workbench answers {href}', { href: route }), true);
        return void (replacePane(pane, { ...freshPane(found.app.id, { source: driveOf(folder), cwd: addressPath(folder) }), route: found.route }), render());
    }
    if (t.verb === 'open' && isDashboardPath(t.ref)) {
        return void templateAt(t.ref, pane).then(d => d ? void act(() => startDashboard(d, { ask: false, given: t.values ?? {} }))() : toast(l10n('workbench.ui.no-template-id-here', 'No template {id} here', { id: t.ref }), true));
    }
    if (t.verb === 'open' && catalogFolderOf(t.ref, 'worlds'))
        return void (replacePane(pane, { kind: 'world', domain: 'all', world: t.ref }), render());
    if (t.verb === 'open')
        return void (replacePane(pane, { kind: 'files', source: driveOf(t.ref), cwd: parentOf(addressPath(t.ref)), selected: addressPath(t.ref) }), render());
    if (t.verb === 'new' || t.verb === 'app')
        return void (replacePane(pane, paneFor(t.verb === 'new' ? t.ref : t.ref.replace(/^app:/, ''), placeFrom(pane))), render());
    if (t.verb === 'start')
        return runAppAction(pane, t);
    if (t.verb === 'ask')
        // The thread opens where this pane is: a blank pane is filled by the route, so the new tab becomes the thread.
        // It names the file the ask is about (`about`), so the thread's opening message does too.
        return openPage(`/app/new?${new URLSearchParams({ intent: t.prompt, ...(t.ref ? { about: t.ref } : {}) })}`);
}
/** A suggestion's glyph, shown until its picture is drawn and when it has none: what opens it (a new document or an app: that app's icon). */
function startGlyph(t) {
    if (t.verb === 'new')
        // "editor:<id>" or "editor:<id>:<ext>": the glyph is the editor's, whichever kind the tile starts.
        return appIcon(editorRegistry.get(t.ref.slice(7).split(':')[0])?.icon ?? 'file');
    if (t.verb === 'app')
        return appIcon(appRegistry.get(t.ref.replace(/^app:/, ''))?.icon);
    if (t.verb === 'ask')
        return 'chat';
    if (t.verb === 'start')
        return appIcon((appRegistry.get(t.ref.split(':')[1]) ?? editorRegistry.get(t.ref.split(':')[1]))?.icon ?? 'file');
    if (t.verb === 'review')
        return 'check';
    // A ref that is not an address (a site template's `site-template:<name>`) names no world's folder.
    return isAddress(t.ref) && catalogFolderOf(t.ref, 'worlds') ? 'box' : isDashboardPath(t.ref) ? 'layers' : editorsFor(t.ref)[0]?.icon ?? 'file';
}
/**
 * The file that pictures a suggestion (docs/suggestions.md § a picture for every suggestion): its own file, else the
 * shipped example of what it makes (`shows`, kind-samples.js); null for one with neither, which shows its poster.
 */
const pictured = t => t.ref && isAddress(t.ref) && t.verb !== 'new' && t.verb !== 'app' ? t.ref : t.shows && isAddress(t.shows) ? t.shows : null;
/** The picture of a suggestion (previews.js), at the tile's plate size. An example is drawn with no values of the tile. */
const startPicture = t => { const at = pictured(t); return at ? preview(at, { width: 320, height: 180, values: at === t.ref ? t.values ?? null : null }) : null; };
const startWhy = t => { const at = pictured(t); return at ? failureOf(at, { width: 320, height: 180, values: at === t.ref ? t.values ?? null : null }) : null; };
/** A proposal's hint: when it stops being offered (its `expires`), in the shown locale. */
const proposalHint = doc => Number.isFinite(doc.expires) ? l10n('workbench.ui.proposal-until-when', 'Proposal · until {when}', { when: new Date(doc.expires).toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : l10n('workbench.ui.proposal', 'Proposal');
/** A world's hint: its kind and how many units it places, in the shown locale. */
/**
 * The worlds and designs the `suggestions.lead` setting names, in its order (docs/suggestions.md § the new tab): the
 * place's own reading of one when it has it, else the address alone (`stub`: a shipped design, such as the arm cell,
 * is not in a place's world set).
 */
const leadWorlds = worlds => (setting('suggestions.lead') ?? []).map(a => worlds.find(w => w.address === a || w.id === a) ?? (isAddress(a) ? { address: a, stub: true } : null)).filter(Boolean);
/**
 * A world with the scene its twin steps (docs/worlds-and-runs.md § the scene; designs.js twinScene): its model's, read as
 * a design, while the run shown is simulated. Null when there is none, or its model declares no scene or does not read.
 */
const twinReads = new Set();
/** The people of each scene a world view replays (world-sim.js scenePeople), by its address and its robots: null while they read. */
const replayPeople = new Map();
function replayPeopleOf(world) {
    const k = `${world.address}|${JSON.stringify(world.scene?.robots ?? [])}`;
    if (replayPeople.has(k))
        return replayPeople.get(k);
    replayPeople.set(k, null);
    void scenePeople({ world, readDevice: (addr, inputs) => places.deviceAt(addr, inputs), readModel: modelMeshes }).then(got => { replayPeople.set(k, got); if (got.people.length || got.problems.length)
        drawWorldPanes(); }, e => replayPeople.set(k, { people: [], skinned: new Set(), problems: [e.message] }));
    return null;
}
function twinWorld(world, reality) {
    if (reality !== 'simulation' || !world.model)
        return null;
    const at = resolveRef(world.address, world.model), read = places.design(at);
    // A read that arrives after the pane settled draws it again, as a world's model does (drawWorldPanes).
    if (read === undefined && !twinReads.has(at)) {
        twinReads.add(at);
        void places.designAt(at).then(drawWorldPanes, () => { }).finally(() => twinReads.delete(at));
    }
    try {
        const scene = read?.design ? twinScene(world, read.design) : null;
        return scene ? { ...world, scene } : null;
    }
    catch {
        return null;
    }
}
const worldHint = w => { const kind = isDesign(w) ? l10n('workbench.ui.design', 'Design') : l10n('workbench.ui.physical-world', 'Physical world'); return l10n('workbench.ui.kind-count-units', '{kind} · {count, plural, one {# unit} other {# units}}', { kind, count: w.units?.length ?? 0 }); };
/**
 * The paths a pane looks through (lookScope) for the new tab's suggested actions (a template's file parameters are
 * filled from them): one walk per place, kept for a minute, a new tab repainting when it lands.
 */
let projectPaths = { key: null, at: 0, list: [], pending: null };
function pathsForSuggestions(look, then) {
    if (projectPaths.key === look.key && Date.now() - projectPaths.at < 60_000)
        return projectPaths.list;
    if (projectPaths.pending?.key !== look.key) {
        const pending = { key: look.key, done: look.list().catch(() => []).then(list => { if (projectPaths.pending === pending)
                projectPaths = { key: look.key, at: Date.now(), list, pending: null }; }) };
        projectPaths.pending = pending;
    }
    void projectPaths.pending.done.then(then);
    return projectPaths.key === look.key ? projectPaths.list : [];
}
/** The registered apps and editors that declare recommended actions (apps.json `actions`) and are on for this account. */
const appActionEntries = () => [...appRegistry.list(), ...editorRegistry.all()].filter(e => e.actions?.length && appOn(e.id));
/**
 * An app's recommended action (docs/regions.md § the new tab): a file of the action's kind is written in the folder the
 * app's New saves in, opened in this pane, and the agent opens in another tab with the action's prompt in its composer.
 * Nothing is sent until the person submits.
 */
async function runAppAction(pane, t) {
    const [, app, id] = t.ref.split(':'), action = findAction(appActionEntries(), app, id), { drive } = placeOf(pane);
    if (!action)
        return toast(l10n('workbench.ui.no-action-id-here', 'No action {id} here', { id: t.ref }), true);
    if (!drive?.write)
        throw Error(l10n('workbench.ui.home-blank-not-written', 'The new file could not be written here'));
    await startFromAction(action, { write: (name, bytes) => writeFree(pane, drive, newFolderOf(pane, app), name, bytes), openAgent: () => openPage('/app/threads') });
}
/** A new tab's pane → the folder whose proposals it checked when it arrived there (renderStartIn). */
const proposalsChecked = new WeakMap();
/** A new tab's watch of its folder, by pane, drive and folder: kept across the shell's draws (renderStartIn). */
const startWatches = new Map();
/**
 * What a Home offers at a pane's place, read once for its line and its tiles: the registry's actions (`starts`, none
 * where nothing can be written: an action writes a file), a new document per editor (`editors`), and the user agent's
 * awareness of the place (`aware`: { line, focus, suggestions } or null). `app`: the app whose Home it is, else null.
 */
function homeOffer(tab, look, paint, app = null) {
    const repaint = paint ?? (() => { }), { drive } = placeOf(tab);
    // The apps' editors (the app bundle's document apps, in apps.json's order) lead the shell's own: the row shows its
    // first tiles first, and the shell's registry grows, so its editors would push the apps' ones behind it.
    // A new document of each kind an editor starts, not only its own kind (the palette's routes are the same).
    const editors = editorRegistry.all().filter(e => e.untitled && (!e.needsAccount || accountSignedIn) && appOn(e.id)).sort((a, b) => !!b.bundled - !!a.bundled).flatMap(e => newDocumentRoutes(e).map(({ route, ext, own }) => ({ id: e.id, ref: route, name: own ? appLabel(e.id, e.name) : `${appLabel(e.id, e.name)} (${ext})`, untitled: ext, hint: e.newTabHint?.() ?? newDocumentHint(ext) })));
    const starts = drive?.write ? startsOf(appActionEntries()) : [];
    // What one click can start here, for the agent to pick from: in an app's Home, that app's own actions and documents.
    const mine = app ? { starts: starts.filter(x => x.app === app), editors: editors.filter(e => e.id === app) } : { starts, editors };
    const menu = [...mine.starts.map(x => ({ ref: `start:${x.app}:${x.id}`, name: l10n('workbench.ui.start-name', 'Start {name}', { name: x.name }), hint: x.hint })), ...mine.editors.map(e => ({ ref: e.ref, name: l10n('workbench.ui.new-name', 'New {name}', { name: e.name }) }))];
    const entry = app ? appRegistry.get(app) ?? editorRegistry.get(app) : null;
    const held = look.folder ? awarenessAt(`${look.key}\n${app ?? ''}`, () => {
        // The listing the agent reads: the folder's first path segments (a name with more below it is a folder) and its recents.
        if (projectPaths.key !== look.key)
            return void pathsForSuggestions(look, repaint);
        const entries = [...new Map(projectPaths.list.map(p => { const [name, ...rest] = p.split('/'); return [name, { name, kind: rest.length ? 'folder' : 'file' }]; })).values()].slice(0, 400);
        return { folder: look.folder, ...(app ? { app: { id: app, name: appLabel(app, entry?.name ?? app) } } : {}), readOnly: !drive?.write, entries, recent: look.recent(RECENT_MAX).map(p => p.split('/').pop()), menu };
    }, repaint) : null;
    // A prompt's `about` is a name of the listing: its file's address pictures the tile and is what the thread is
    // about. `makes` is a menu entry: the shipped example of that kind pictures a prompt with no file.
    const fileAt = name => { try {
        return address(driveOf(look.folder), [addressPath(look.folder), name].filter(Boolean).join('/'));
    }
    catch {
        return null;
    } };
    const shown = ref => { const st = starts.find(x => `start:${x.app}:${x.id}` === ref); return st ? st.shows : showsOf({ ext: editors.find(e => e.ref === ref)?.untitled }); };
    const aware = held ? { ...held, suggestions: held.suggestions.map(x => typeof x?.ref === 'string' ? { ref: x.ref } : { prompt: x?.prompt, ...(x?.about && fileAt(x.about) ? { ref: fileAt(x.about) } : {}), ...(x?.makes && shown(x.makes) ? { shows: shown(x.makes) } : {}) }) } : null;
    return { editors, starts, aware };
}
/**
 * The new tab's suggestions at a pane's place (docs/suggestions.md § the new tab): what the user agent's awareness
 * puts first, the proposals, the lead and nearest worlds, the templates its things fill, a world's openers, the apps'
 * actions, a new document per editor and the shell's views. An app's Home takes the ones about its own files and the
 * awareness's from here (domain/world/home.js `homeSuggestions`; `app`: that app).
 */
function newTabTiles(tab, look, paint, app = null) {
    const r = here(tab), worlds = r.set.worlds, first = worlds[0];
    const { editors, starts, aware } = homeOffer(tab, look, paint, app);
    const shellApps = worlds.length ? [{ id: 'devices', name: appLabel('devices', 'Devices'), hint: l10n('workbench.ui.definitions-units-and-their-channels', 'Definitions, units and their channels') }, { id: 'simulator', name: appLabel('simulator', 'Simulator'), hint: l10n('workbench.ui.a-run-live-or-as-a-replay', 'A run, live or as a replay') }] : [];
    const suggested = templateActions({ templates: orderedTemplates().map(t => ({ ...t, own: !isShipped(t.address) })), files: pathsForSuggestions(look, paint ?? (() => { })), recent: look.recent(50), worlds: worlds.map(w => ({ id: w.id, name: w.name, shipped: isShipped(w.id), units: (w.units ?? []).map(u => ({ uid: u.uid, name: u.name })) })), devices: [...new Set([...r.deviceFiles, ...Object.keys(r.defs)])].sort(), defaults: levelParams });
    return recommendedActions({ proposals: proposalActions((r.proposals ?? []).map(p => ({ ref: p.address, doc: p.doc, hint: proposalHint(p.doc) }))), editors, apps: shellApps, starts, aware: aware?.suggestions ?? [], signedIn: accountSignedIn, templates: suggested,
        lead: leadWorlds(worlds).map(w => ({ address: w.address, name: w.name, hint: w.stub ? undefined : leadLine(w) ?? worldHint(w) })), worlds: worlds.slice(0, 1).map(w => ({ address: w.address, name: w.name, hint: worldHint(w) })), asks: (lead => lead ? worldSuggestions(lead).slice(0, 2).map(prompt => ({ prompt, ref: lead.address })) : [])(leadWorlds(worlds).find(w => !w.stub) ?? first) });
}
/** The line above a Home's prompt bar: what the awareness of the place asks ({ text, focus }), or null (the shell's words). */
function homeLine(tab, look, paint, app = null) {
    const { aware } = homeOffer(tab, look, paint, app);
    return aware ? { text: aware.line, focus: aware.focus } : null;
}
/**
 * The Home of app `id` (domain/world/home.js `homeOf` over its registry entry): null when the app keeps its own view.
 * A bundled app or editor carries its apps.json `home` and the endings of its own files (bundled.js).
 */
function homeOfApp(id) {
    const e = appRegistry.get(id) ?? editorRegistry.get(id);
    return e?.home ? homeOf({ name: id, icon: e.icon, home: e.home, opens: [{ capability: 'own', ext: e.opensExt ?? [] }] }) : null;
}
/** What a Home's list read, by source and place: kept across draws, read again after 30 s or on retry. */
const homeLists = new Map();
const platformGet = (path, { signal, onUpdate } = {}) => {
    const url = `/platform/v1${path}`;
    const init = { headers: pageToken ? { 'x-commandagi-window': pageToken } : {}, cache: 'no-store', signal };
    if (isCacheableTopOfFoldUrl(url))
        return getSharedSwrCache().fetchJson(url, { init, onUpdate });
    return fetch(url, init)
        .then(async r => { if (!r.ok)
            throw Error(`${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`); return r.json(); });
};
/** The words of a thread's row (domain/world/home.js threadRows gives the facts): its live state, its bucket, or its run's. */
function threadHint(r) {
    if (r.live)
        return [l10n('workbench.ui.live-members-count', '{count} members · {working} working', { count: r.live.members, working: r.live.working }), r.live.tasks ? l10n('workbench.ui.live-tasks-count', '{claimed} claimed · {done} done · {blocked} blocked', r.live.tasks) : null, r.live.home].filter(Boolean).join(' · ');
    if (r.state)
        return { needs: l10n('workbench.ui.bucket-needs-you', 'Needs you'), working: l10n('workbench.ui.bucket-working', 'Working'), ready: l10n('workbench.ui.bucket-ready', 'Ready'), inactive: l10n('workbench.ui.bucket-inactive', 'Inactive') }[r.state];
    const reality = r.reality === 'physical' ? l10n('workbench.ui.reality-physical', 'Physical') : r.reality === 'simulation' ? l10n('workbench.ui.reality-simulated', 'Simulated') : null;
    const standing = { live: l10n('workbench.ui.standing-live-here', 'Live here'), open: l10n('workbench.ui.standing-open', 'Open'), ended: l10n('workbench.ui.standing-ended', 'Ended'), interrupted: l10n('workbench.ui.standing-interrupted', 'Interrupted: state unknown') }[r.standing];
    return [r.of, reality, standing].filter(Boolean).join(' · ');
}
/** The words of an agent's row: what it runs on, or why its provider refuses it, and the runs of this folder it joined. */
function agentHint(r) {
    const what = r.refused ? l10n('workbench.ui.agent-row-refused', 'Its provider refuses this sign-in: {why}', { why: r.refused })
        : r.needs?.length ? l10n('workbench.ui.home-agent-needs', 'Needs {keys} on this computer', { keys: r.needs.join(', ') })
            : r.here ? [r.model, r.effort, r.signIn].filter(Boolean).join(' · ') : r.joined === undefined ? l10n('workbench.ui.home-agent-in-account', 'In your account') : '';
    return [what, r.joined ? l10n('workbench.ui.home-agent-joined', 'Joined {count, plural, one {# run} other {# runs}} here', { count: r.joined }) : null].filter(Boolean).join(' · ');
}
/**
 * The agents that joined this folder's runs (members and speakers of runs/<run>/, from the files only): the 40 newest
 * runs are read.
 */
async function joinedAgents(services) {
    const { runs } = await services.list();
    const snaps = await Promise.all(runs.slice(0, 40).map(r => services.snapshot(r.run.id).catch(() => null)));
    return localAgents(snaps.filter(Boolean).map(s => ({ run: s.run, members: membersAt(s.members), memberships: joinsOf(s.members), messages: runMessages(s.chat) })));
}
/**
 * Each part of a list that more than one source fills: the rows of the parts that answered, and the reason of the first
 * that did not (the Home shows it above the rows); a list none of whose parts answered fails with that reason.
 */
async function parts(reads) {
    const got = await Promise.allSettled(reads);
    const failed = got.find(g => g.status === 'rejected');
    if (failed && got.every(g => g.status === 'rejected'))
        throw failed.reason;
    return { values: got.map(g => g.status === 'fulfilled' ? g.value : undefined), error: failed ? failed.reason?.message ?? String(failed.reason) : null };
}
const TASK_FILE = /\.task\.(tsx|jsx|py|rs)$/;
/**
 * How much work each project of a Projects Home carries ("1 open of 3 tasks"), read from the `.task.tsx` files under the
 * folder and each project's own id (domain/world/home.js projectTaskCounts); each row's hint says it once read.
 */
async function projectCounts(source, entries, rows) {
    const code = await codeDocuments();
    const docOf = async path => (await code.runCodeDocument(path, new TextDecoder().decode((await source.read(path)).bytes))).doc ?? {};
    const paths = entries.map(e => e.path).filter(p => TASK_FILE.test(p) && !/(^|\/)(runs|\.commandagi|Trash)\//.test(p)).slice(0, 500);
    const tasks = [];
    for (let i = 0; i < paths.length; i += 8)
        tasks.push(...(await Promise.all(paths.slice(i, i + 8).map(path => docOf(path).then(d => ({ path, projects: d.projects ?? [], status: d.status ?? null }), () => null)))).filter(Boolean));
    const projects = await Promise.all(rows.map(async r => ({ path: r.ref, id: (await docOf(r.ref).catch(() => ({}))).id ?? null })));
    const counts = projectTaskCounts(projects, tasks);
    for (const r of rows) {
        const c = counts.get(r.ref);
        r.hint = [parentOf(r.ref), c.total ? l10n('workbench.ui.home-open-of-tasks', '{open} open of {total, plural, one {# task} other {# tasks}}', c) : l10n('workbench.ui.home-no-tasks-yet', 'No tasks yet')].filter(Boolean).join(' · ');
    }
}
/**
 * The rows of a Home's list (docs/home.md § the list). `files`: the files of the app's own kinds in the pane's drive,
 * with their times; `sites`: the account's sites (`GET /platform/v1/sites`); `evals`: the account's own evals
 * (`GET /platform/v1/evals?official=false`); `skills`: the account's skills (`GET /platform/v1/skills`). A source that fails says why: the Home shows that and a retry, never the
 * empty words.
 */
function homeList(home, pane, repaint) {
    // "My <things>" are the person's files of the app's kinds wherever they are in the pane's drive, not only here.
    const look = lookScope(home.list === 'files' ? { ...pane, cwd: '' } : pane);
    // Threads and agents are of the pane's folder as well as of the account.
    const key = home.list === 'files' ? `files\n${look.key}\n${home.ext.join(' ')}` : home.list === 'threads' || home.list === 'agents' ? `${home.list}\n${look.key}\n${ownAccount()?.account ?? ''}` : `${home.list}\n${ownAccount()?.account ?? ''}`;
    const services = () => runServices(() => pane);
    const read = {
        files: async () => {
            const entries = look.source ? await walkEntries(look.source) : (await look.list()).map(path => ({ path }));
            const rows = fileRows(entries, home.ext).map(r => ({ ...r, hint: parentOf(r.ref) || '', t: r.updated }));
            // A project's row says how much work it carries, once its tasks are read (the rows show first).
            if (look.source && fileRows([{ path: 'a.project.tsx' }], home.ext).length)
                void projectCounts(look.source, entries, rows).then(() => homeLists.get(key)?.repaint?.(), () => { });
            return rows;
        },
        threads: async () => {
            const s = services();
            const { values: [local, live, cloudThreads], error } = await parts([s.list(), s.liveThreads(), accountSignedIn ? platformGet('/me/threads').then(j => j.threads ?? []) : []]);
            const rows = threadRows({ runs: local?.runs ?? [], live: live ?? [], cloud: cloudThreads ?? [] }).map(r => ({ ...r, hint: threadHint(r), state: r.state ?? (r.live ? (r.live.working ? 'working' : 'live') : undefined) }));
            // A run folder whose run.json cannot be read is not a row: the Home says how many there are.
            const unreadable = local?.unreadable ? l10n('workbench.ui.unreadable-run-folder-s-have-no', '{unreadable} run folder(s) have no readable run.json.', { unreadable: local.unreadable }) : null;
            return { rows, error: error ?? unreadable };
        },
        agents: async () => {
            const s = services();
            const { values: [listed, account, joined, cost], error } = await parts([s.agents ? s.agents.list() : {}, accountSignedIn ? platformGet('/agents/lineage').then(j => j.instances ?? []) : [], joinedAgents(s), s.agents ? s.agents.cost({ days: 30 }) : null]);
            const fork = r => [{ id: 'fork', icon: 'branch', label: l10n('workbench.ui.home-fork', 'Fork'), title: l10n('workbench.ui.home-fork-row', 'A new agent from {name}, in this folder', { name: r.name }) }];
            // What each agent's plan is and what a task of this folder's threads cost it over 30 days (GET /agents/cost).
            const costWords = id => { const c = cost?.members?.find(m => m.member === id); return c ? [c.plan ? l10n('workbench.ui.agent-row-plan', '{plan}{shared}', { plan: c.plan.name, shared: c.shared ? l10n('workbench.ui.agent-row-shared', ', shared') : '' }) : null, Number.isFinite(c.usdPerTask) ? l10n('workbench.ui.agent-row-usd-per-task', '${usd} a task', { usd: c.usdPerTask.toFixed(2) }) : null].filter(Boolean).join(' · ') : ''; };
            const rows = agentRows({ instances: listed?.instances ?? [], programs: listed?.programs ?? [], account: account ?? [], joined: joined ?? [] }).map(r => ({ ...r, hint: [agentHint(r), r.here ? costWords(r.id) : ''].filter(Boolean).join(' · '), ...(r.here && !r.program ? { actions: fork(r) } : {}) }));
            return { rows, error };
        },
        sites: async () => {
            if (!accountSignedIn)
                throw Error(l10n('workbench.ui.home-sign-in-for-sites', 'Sign in to see your sites'));
            const { sites = [] } = await platformGet('/sites');
            return sites.map(s => ({ id: s.id, name: s.name, hint: s.url ?? '', created: s.createdAt, updated: s.updatedAt, t: s.updatedAt, route: `/app/sites/${encodeURIComponent(s.id)}` }));
        },
        skills: async () => {
            if (!accountSignedIn)
                throw Error(l10n('workbench.ui.home-sign-in-for-skills', 'Sign in to see your skills'));
            const { skills = [] } = await platformGet('/skills');
            // A skill whose SKILL.md is not written yet has no page to open: it is listed, and says so.
            // Delete is the row's action (the skills library had it on each row): its SKILL.md goes to the Trash.
            const actions = [{ id: 'delete', icon: 'trash', label: l10n('workbench.ui.delete', 'Delete'), title: l10n('workbench.ui.home-delete-skill-title', 'Delete this skill: its SKILL.md goes to the Trash') }];
            // Grouped by the capabilities' one vocabulary, with the hosts a skill requires (docs/capabilities.md), as an
            // agent's capabilities list and the Connections sheet group and mark theirs.
            return skills.map(s => ({ id: s.id, name: s.name, hint: s.fileId ? s.description ?? '' : l10n('workbench.ui.home-skill-no-file', 'No SKILL.md yet'), created: s.createdAt, updated: s.updatedAt, t: s.updatedAt, actions, group: s.capability?.category ?? null, needs: (s.capability?.requires ?? []).filter(x => !!CAPABILITY_HOSTS[x]),...(s.fileId ? { route: `/app/skills/${encodeURIComponent(s.fileId)}` } : {}) }));
        },
        evals: async () => {
            if (!accountSignedIn)
                throw Error(l10n('workbench.ui.home-sign-in-for-evals', 'Sign in to see your evals'));
            const { evals = [] } = await platformGet('/evals?official=false');
            return evals.map(e => ({ id: e.id, name: e.name, hint: e.domain ?? '', created: e.createdAt, updated: e.updatedAt, t: e.updatedAt, route: `/app/evals/${encodeURIComponent(e.slug)}` }));
        }
    }[home.list];
    let d = homeLists.get(key);
    const load = () => {
        d.status = d.rows.length ? 'ready' : 'loading';
        // A reader answers its rows, or { rows, error } when a part of the list did not load.
        d.pending = (read ? read() : Promise.reject(Error(home.list))).then(v => Object.assign(d, { status: 'ready', rows: Array.isArray(v) ? v : v.rows, error: Array.isArray(v) ? null : v.error ?? null }), e => Object.assign(d, { status: 'error', error: e?.message ?? String(e) }))
            .finally(() => { d.at = Date.now(); d.pending = null; d.repaint?.(); });
    };
    if (!d) {
        d = { status: 'loading', rows: [], error: null, at: 0, pending: null };
        homeLists.set(key, d);
    }
    // A reader that is not the Home (the Apps tab's recents) gives no repaint: the Home's own stays.
    if (repaint)
        d.repaint = repaint;
    if (!d.pending && Date.now() - d.at > 30_000)
        load();
    return { wait: () => Promise.resolve(d.pending), read: () => ({ status: d.status, rows: sortRows(d.rows, setting('workbench.home.sort') ?? 'name', currentLocale()), error: d.error }), retry: () => { if (!d.pending)
            load(); repaint(); }, refresh: () => { if (!d.pending)
            load(); }, forget: () => { homeLists.delete(key); }, look };
}
/**
 * The blanks of an app's Home: a new document of each kind the app starts (its own kind first, named "Blank"), or the
 * app's own way to make one (a site: `POST /app/sites`; an app over pages: its `home.blank` page).
 */
function homeBlanks(home, list, pane) {
    const b = blankOf(home, untitledExts(editorRegistry.get(home.app)));
    // Agents: a new agent is a fork; each base of this computer is a suggestion (docs/home.md § Agents).
    if (b?.kind === 'fork')
        return (list?.read().rows ?? []).filter(r => r.base).map(r => ({ id: `fork:${r.id}`, verb: 'fork', ref: `fork:${r.id}`, name: r.name }));
    // An editor's new documents, or (`blank: "editor:<id>"`) another editor's: the companies app's is a `.company.tsx`.
    const e = b?.kind === 'untitled' ? editorRegistry.get(b.editor) : null;
    if (e?.untitled)
        // "Blank" shows its poster: it starts empty. Another kind the app starts is pictured by an example of that kind.
        return newDocumentRoutes(e).map(({ route, ext, own }) => ({ id: route, verb: 'new', ref: route, name: own ? appLabel(e.id, e.name) : `${appLabel(e.id, e.name)} (${ext})`, ...(own ? { blank: true } : showsOf({ ext }) ? { shows: showsOf({ ext }) } : {}), hint: e.newTabHint?.() ?? newDocumentHint(ext) }));
    if (b?.kind === 'file')
        return [{ id: `file:${b.ext}`, verb: 'new', ref: `file:${b.ext}`, name: home.things, blank: true, hint: l10n('workbench.ui.home-blank-file', 'An empty {kind} file, in {folder}', { kind: b.ext, folder: newFolderOf(pane, home.app) || '/' }) }];
    if (b?.kind === 'site')
        return [{ id: 'site:blank', verb: 'new', ref: 'site:blank', name: home.things, blank: true, hint: l10n('workbench.ui.home-blank-site', 'An empty site, with its own address') }];
    return b?.kind === 'page' ? [{ id: `page:${b.page}`, verb: 'new', ref: `page:${b.page}`, name: home.things, blank: true }] : [];
}
/** A new document's hint: its kind, or a blank file's, whose name gives it its kind when it is saved. */
const newDocumentHint = ext => ext ? l10n('workbench.ui.an-empty-kind-document-a-file', 'An empty {kind} document; a file once you save it', { kind: ext })
    : l10n('workbench.ui.a-blank-file-its-name-gives-its-kind', 'A blank file: the name you save it with gives its kind');
/**
 * The folder app `appId`'s new document goes in, from pane `pane` (docs/home.md § where New saves): the pane's folder
 * when the person chose it, else the folder `<app>.home.folder` names, from the folder of the level that set it.
 */
function newFolderOf(pane, appId) {
    const { cwd } = placeOf(pane), key = homeFolderKey(appId);
    if (!SETTINGS[key])
        return cwd;
    const at = folderOfRealization(settingOrigin(key));
    return newDocumentFolder({ cwd, folder: setting(key), at: at ? addressPath(at) : '' });
}
/** The app whose Home a pane shows, or whose editor starts its untitled document. */
const appOfPane = pane => pane?.home ?? pane?.untitled?.editor ?? null;
/** What a Home's templates read, by source: kept for the page's life once read. */
const homeTemplateLists = new Map();
/** Where the apps' templates are: CommandAGI's own Drive, `templates/<folder>/` (packages/domain/core/src/app-templates.ts). */
const TEMPLATES_HOME = SHIPPED_DRIVE;
/**
 * The templates of an app's Home: the files of its own kinds in `templates/<home.templates>/` of CommandAGI's Drive
 * (read for their public files); a site's are cloud://home/user-commandagi/global/site-templates/<name>/; the evals' are the published
 * benchmarks (`GET /platform/v1/evals?official=true`), which open.
 */
function homeTemplates(home, repaint) {
    const key = home.list === 'sites' ? 'site-templates' : home.list === 'evals' ? 'evals' : home.templates;
    if (!key)
        return [];
    let d = homeTemplateLists.get(key);
    if (!d) {
        d = { tiles: [], repaints: new Set() };
        homeTemplateLists.set(key, d);
        const files = async () => {
            await shippedReady;
            const at = `templates/${key}`, list = await sources[TEMPLATES_HOME].list(at);
            // A skill's template is a folder (its SKILL.md and what it names): the tile shows the SKILL.md.
            if (home.list === 'skills')
                return list.filter(f => f.kind === 'directory').map(f => ({ id: `template:${f.path}`, verb: 'open', ref: address(TEMPLATES_HOME, `${f.path}/SKILL.md`), folder: address(TEMPLATES_HOME, f.path), template: true, name: f.name }));
            return list.filter(f => f.kind === 'file' && fileRows([f], home.ext).length).map(f => ({ id: `template:${f.path}`, verb: 'open', ref: address(TEMPLATES_HOME, f.path), template: true, name: shownName(f.name) }));
        };
        const read = !accountSignedIn ? Promise.resolve([])
            // A site template's tile draws its front page from its own files (the 'site' preview of its site.json), as
            // the gallery did; its poster stands until then, or when the page cannot be drawn.
            : key === 'site-templates' ? platformGet('/sites/templates').then(({ templates = [] }) => templates.map(t => ({ id: `site-template:${t.name}`, verb: 'open', ref: `site-template:${t.name}`, template: true, name: t.name, hint: t.description ?? '', ...(t.folder ? { site: address(GLOBAL, `${t.folder}/site.json`) } : {}), ...(t.poster ? { picture: `/${shippedPath(address(GLOBAL, `${t.folder}/${t.poster}`))}` } : {}) })))
                : key === 'evals' ? platformGet('/evals?official=true').then(({ evals = [] }) => evals.map(e => ({ id: `page:/app/evals/${e.slug}`, verb: 'open', ref: `page:/app/evals/${encodeURIComponent(e.slug)}`, template: true, name: e.name, hint: e.domain ?? '' })))
                    : files();
        void read.then(tiles => { d.tiles = tiles; }, () => { homeTemplateLists.delete(key); }).finally(() => { for (const fn of d.repaints)
            fn(); d.repaints.clear(); });
    }
    d.repaints.add(repaint);
    return d.tiles;
}
/** A Home's tile: a site's blank and templates are made at the platform, then their page opens in the pane. */
async function runHomeTile(paneId, pane, t) {
    if (t.ref === 'site:blank' || t.ref?.startsWith('site-template:')) {
        const r = await fetch('/platform/v1/sites', { method: 'POST', headers: { 'content-type': 'application/json', ...(pageToken ? { 'x-commandagi-window': pageToken } : {}) }, body: JSON.stringify(t.ref === 'site:blank' ? {} : { template: t.ref.slice('site-template:'.length) }) });
        if (!r.ok)
            throw Error(l10n('workbench.ui.home-site-not-made', 'The site was not made: {reason}', { reason: `${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}` }));
        const { site } = await r.json();
        for (const k of homeLists.keys())
            if (k.startsWith('sites\n'))
                homeLists.delete(k);
        return void navigatePage(paneId, `/app/sites/${encodeURIComponent(site.id)}`);
    }
    // A page that makes one is told the New folder of its app (Projects' new-project page writes there).
    if (t.ref?.startsWith('page:')) {
        const app = appOfPane(pane);
        return void navigatePage(paneId, app && SETTINGS[homeFolderKey(app)] ? blankPage(t.ref.slice(5), newFolderOf(pane, app)) : t.ref.slice(5));
    }
    // A blank file (`blank: "file:<ext>"`): written at once in the New folder under a name free there, then opened.
    // A dataset asks for its source first: its header row, or the rows it starts with.
    if (t.ref?.startsWith('file:')) {
        const ext = t.ref.slice(5), { drive } = placeOf(pane);
        let source = '';
        if (ext === '.csv' || ext === '.tsv') {
            source = await promptDialog({ title: l10n('workbench.ui.home-dataset-source-title', 'New dataset'), body: l10n('workbench.ui.home-dataset-source-body', 'Its source: the header row, or the rows it starts with. Leave it empty for name,value'), placeholder: l10n('workbench.ui.name-value-2', 'name,value'), confirmLabel: l10n('workbench.ui.home-dataset-source-make', 'Make the dataset') });
            if (source === null)
                return;
        }
        const bytes = blankFile(ext, source);
        if (!drive?.write || !bytes)
            throw Error(l10n('workbench.ui.home-blank-not-written', 'The new file could not be written here'));
        return writeFree(pane, drive, newFolderOf(pane, appOfPane(pane)), `${l10n('workbench.ui.home-untitled', 'Untitled')}${ext}`, bytes);
    }
    if (t.ref?.startsWith('fork:'))
        return forkAgent(paneId, pane, t.ref.slice(5), t.name);
    if (t.template && t.folder)
        return skillFromTemplate(paneId, pane, t);
    // A template file is copied into the pane's folder under a name that is free there, then opened (docs/home.md).
    if (t.template && isAddress(t.ref)) {
        const from = locate(t.ref), { drive } = placeOf(pane);
        if (!from || !drive?.write)
            throw Error(l10n('workbench.ui.home-template-not-copied', 'The template could not be copied here'));
        const { bytes } = await from.source.read(from.path);
        return writeFree(pane, drive, newFolderOf(pane, appOfPane(pane)), t.ref.split('/').pop(), bytes);
    }
    return runStartTile(pane, t);
}
/**
 * Write `bytes` as `name` in `folder` of `drive`, or as "<stem> 2<ext>" … when that name is taken there (a file is
 * never replaced), then open it in the pane.
 */
async function writeFree(pane, drive, folder, name, bytes) {
    const to = await writeFreeIn(drive, folder, name, bytes);
    if (!to)
        return to;
    replacePane(pane, { kind: 'files', source: drive.id, cwd: folder, selected: to });
    render();
    return to;
}

/** An agent's id from the name a person gives it: its folder's name (docs/agent-clis.md § instances). */
const agentFolder = name => String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
/**
 * A new agent forked from `parent` (a base or an agent of this computer): the local host writes its file
 * `agents/<id>/agent.tsx` in the pane's folder, and forks it in the account too when signed in, or does neither and
 * says why. Its agent.tsx opens.
 */
async function forkAgent(paneId, pane, parent, name) {
    const client = runServices(() => pane).agents;
    if (!client)
        throw Error(l10n('workbench.ui.agent-clis-need-the-local-host', 'The agent CLIs of a computer show here when this page runs on its local host.'));
    const given = await promptDialog({ title: l10n('workbench.ui.new-agent-from-base', 'New agent from {base}', { base: name }), body: l10n('workbench.ui.an-agent-is-a-folder', 'An agent is its folder agents/<name>/ with its agent.tsx'), placeholder: l10n('workbench.ui.agent-name', 'Agent name'), confirmLabel: l10n('workbench.ui.make-the-agent', 'Make the agent'), check: v => agentFolder(v) ? null : l10n('workbench.ui.an-agent-needs-a-name', 'An agent needs a name') });
    if (given === null)
        return;
    const id = agentFolder(given);
    const made = await client.newAgent(parent, given.trim()).catch(e => {
        throw Error(e.code === 'name_taken' ? l10n('workbench.ui.agents-id-is-taken', 'agents/{id} is taken in this folder: give the agent another name', { id })
            : e.code === 'account_refused' || e.code === 'account_unreachable' ? l10n('workbench.ui.the-account-did-not-take-the-agent', 'Your account did not take this agent, so nothing was written: {why}', { why: e.message }) : e.message);
    });
    for (const k of homeLists.keys())
        if (k.startsWith('agents\n'))
            homeLists.delete(k);
    // Its file opens, in the Agents app's view of it (apps.json: agents opens /agent.tsx). An agent's address is its
    // folder, and the act writes its agent.tsx there.
    if (made.agent?.address)
        navigatePage(paneId, fileHref(`${made.agent.address}/agent.tsx`));
}
/**
 * A skill from its template (a folder of CommandAGI's Drive's templates/skills/): the folder's files are copied into
 * the account's `skills/<name>/`, under a name free there; the platform indexes a SKILL.md written there as a skill.
 * Its page opens once the list names it.
 */
async function skillFromTemplate(paneId, pane, t) {
    const home = ownAccount()?.source, from = locate(t.folder);
    if (!home?.write || !from)
        throw Error(l10n('workbench.ui.home-sign-in-for-skills', 'Sign in to see your skills'));
    const files = [];
    const walkFolder = async (at, rel, depth) => {
        for (const e of await from.source.list(at))
            if (e.kind === 'directory' && depth < 3)
                await walkFolder(e.path, `${rel}${e.name}/`, depth + 1);
            else if (e.kind === 'file')
                files.push({ from: e.path, rel: `${rel}${e.name}` });
    };
    await walkFolder(from.path, '', 0);
    const stem = agentFolder(t.name) || 'skill';
    for (let n = 1; n < 100; n++) {
        const folder = `skills/${n === 1 ? stem : `${stem}-${n}`}`;
        if ((await home.list(folder).catch(() => [])).length)
            continue;
        for (const f of files)
            await home.write(`${folder}/${f.rel}`, (await from.source.read(f.from)).bytes, { expect: null });
        for (const k of homeLists.keys())
            if (k.startsWith('skills\n'))
                homeLists.delete(k);
        const { skills = [] } = await platformGet('/skills').catch(() => ({}));
        const made = skills.find(s => s.fileId && s.name === t.name);
        return made ? void navigatePage(paneId, `/app/skills/${encodeURIComponent(made.fileId)}`) : void render();
    }
}
/** A Home's file row (one that opens a file: a ref, no route) has "open in split" in its ⋯ (docs/regions.md § opening a file). */
const SPLIT_ACTION = 'open-in-split';
function withSplit(read) {
    if (!read?.rows)
        return read;
    const split = { id: SPLIT_ACTION, icon: 'columns', label: l10n('workbench.ui.open-in-split', 'Open in split') };
    return { ...read, rows: read.rows.map(r => r.ref && !r.route ? { ...r, actions: [...(r.actions ?? []), split] } : r) };
}
/** A row's action (docs/home.md § the list): a skill's Delete, an agent's Fork. */
async function homeAct(paneId, pane, home, r, action, list) {
    if (home.list === 'agents' && action === 'fork')
        return forkAgent(paneId, pane, r.id, r.name);
    if (home.list === 'skills' && action === 'delete') {
        if (!await confirmDialog({ title: l10n('workbench.ui.home-delete-skill', 'Delete {name}?', { name: r.name }), body: l10n('workbench.ui.home-delete-skill-body', 'Its SKILL.md goes to the Trash, and the skill leaves your library.'), confirmLabel: l10n('workbench.ui.delete', 'Delete'), danger: true }))
            return;
        const resp = await fetch(`/platform/v1/skills/${encodeURIComponent(r.id)}`, { method: 'DELETE', headers: pageToken ? { 'x-commandagi-window': pageToken } : {} });
        if (!resp.ok)
            throw Error(l10n('workbench.ui.home-skill-not-deleted', 'The skill was not deleted: {reason}', { reason: `${resp.status} ${(await resp.text().catch(() => '')).slice(0, 200)}` }));
        list.retry();
    }
}
const embeddingsReads = new Map();
/** The glyph a point of the map wears for its type (embeddings-view.js), a shell icon; a type not named here wears the file's. */
const MAP_GLYPHS = { site: 'browser', company: 'briefcase', person: 'person', contact: 'contacts', doc: 'doc', document: 'doc', page: 'doc', sheet: 'grid', deck: 'slides', '3d': 'box', eda: 'circuit', code: 'code', script: 'code', dataset: 'database', database: 'database', world: 'globe', device: 'cpu', agent: 'bot', skill: 'sparkles', thread: 'chat', image: 'image', video: 'film', audio: 'music' };
/** The file kinds an app's Home is of: its own (its `opens` rows), or its record list's ("sites" → "site"). None: the new tab's. */
function homeKinds(homeId) {
    const home = homeId ? homeOfApp(homeId) : null, app = homeId ? appRegistry.get(homeId) ?? editorRegistry.get(homeId) : null;
    if (!home)
        return [];
    return home.list === 'files' ? [...new Set((app?.opens ?? []).filter(o => o.capability === 'own').map(o => o.kind))] : [home.list.replace(/s$/, '')];
}
/** A picture of a point is a path of the platform's API ("/drive/<id>/thumbnail"), reached through the host. */
const pictureUrl = t => typeof t === 'string' && t.startsWith('/') ? `/platform/v1${t}` : t || null;
/** The query of a pane's view of the files: its filter's kinds, its drive and its folder (embedding-map.js `mapQuery`). */
function viewQuery(pane) {
    const { drive } = placeOf(pane), v = pane.filesView ?? {};
    const q = mapQuery({ kinds: v.kinds ?? [], drive: drive?.id, own: String(ownAccount()?.account ?? '').split(':').pop(), folder: v.folder ?? '' });
    if (v.of === 'graph') {
        q.set('scope', v.folder ? 'drive' : 'accessible');
        if (v.node) { q.set('node', v.node); q.set('depth', String(v.depth ?? 1)); }
        if (v.edges?.length)
            q.set('edges', v.edges.join(','));
        if (v.period)
            q.set('period', v.period);
    }
    return q;
}
/**
 * The map's data of a pane's view (docs/embeddings.md § the API): the points of the kinds its filter checks (none:
 * every kind) in its folder of the account's drive, their clusters, and the folder's files by kind, read at the
 * platform's door through this computer's host (`GET /platform/v1/me/embeddings?kinds=…`), kept per drive and query
 * and read again after five minutes. The folder's counts are kept per folder too, so a change of the filter keeps its
 * chips while the new kinds load.
 */
function mapData(pane, repaint) {
    const query = viewQuery(pane), look = lookScope({ ...pane, cwd: '' });
    const key = `${look.key}\n${query}`, countsKey = `${look.key}\n${pane.filesView?.folder ?? ''}\n${query.get('ownerScope') ?? ''}`;
    let d = embeddingsReads.get(key);
    if (!d) {
        d = { status: 'loading', points: [], clusters: [], waiting: 0, error: null, total: 0, cap: 0, at: 0, pending: null, query, countsKey };
        embeddingsReads.set(key, d);
    }
    d.repaint = repaint;
    if (!d.pending && Date.now() - d.at > 300_000) {
        d.status = d.points.length ? 'ready' : 'loading';
        d.pending = platformGet(`/me/embeddings?${query}`)
            .then(j => {
                Object.assign(d, { status: 'ready', points: (Array.isArray(j?.points) ? j.points : []).map(p => ({ ...p, thumbnail: pictureUrl(p.thumbnail) })), clusters: Array.isArray(j?.clusters) ? j.clusters : [], waiting: Number(j?.pending) || 0, total: Number(j?.total) || 0, cap: Number(j?.cap) || 0, error: null });
                if (Array.isArray(j?.kinds))
                    kindCounts.set(countsKey, j.kinds);
            }, e => Object.assign(d, { status: 'error', error: e?.message ?? String(e) }))
            .finally(() => { d.at = Date.now(); d.pending = null; d.repaint?.(); });
    }
    return d;
}
const kindCounts = new Map();
/** A pane's view with other kinds checked: its state changes, and the view reads the data of those kinds. */
function setViewKinds(pane, kinds) {
    pane.filesView = fileView({ ...pane.filesView, kinds });
    render();
}
/** A graph view's edge kinds or period, as its filter sets them. */
function setGraphView(pane, change) {
    pane.filesView = fileView({ ...pane.filesView, ...change });
    render();
}
/** What a view's title says: the kinds its filter checks, or everything. */
function viewTitle(view) {
    const kinds = view?.kinds ?? [];
    return view?.of === 'graph'
        ? kinds.length ? l10n('workbench.ui.graph-of-kinds', 'Graph of {kinds}', { kinds: kinds.join(', ') }) : l10n('workbench.ui.graph-of-everything', 'Graph of everything')
        : kinds.length ? l10n('workbench.ui.map-of-kinds', 'Map of {kinds}', { kinds: kinds.join(', ') }) : l10n('workbench.ui.map-of-everything', 'Map of everything');
}
/** One live read per graph pane. Access is checked again on every read, including each page of a larger graph. */
function graphData(pane, kept) {
    const query = viewQuery(pane), look = lookScope({ ...pane, cwd: '' });
    const source = placeOf(pane).drive, candidates = new URLSearchParams(query);
    candidates.delete('node'); candidates.delete('depth');
    const data = kept.graphRead.read(`${look.key}\n${query}`, /^cloud:\/\//.test(source?.id ?? '') ? `/me/graph?${candidates}` : { source, query: candidates });
    const node = query.get('node');
    return node ? graphNeighborhood(data, { node, depth: Number(query.get('depth') ?? 1), source: source?.id }) : data;
}
/** The graph's context of a pane (graph-view.js), as the map's: one a pane, reading the data of its view as it is now. */
function graphContext(pane, kept) {
    const sourceGraph = createSourceGraph({ kindOf: nodeKindOf, codeReaders: loadCodeReaders });
    let paintRaf = 0;
    const schedulePaint = () => {
        if (typeof requestAnimationFrame !== 'function' || matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
            kept.view?.paint();
            return;
        }
        if (paintRaf) return;
        paintRaf = requestAnimationFrame(() => {
            paintRaf = 0;
            kept.view?.paint();
        });
    };
    kept.graphRead = createLiveGraph({
        load: (query, { after, signal }) => typeof query === 'string'
            ? platformGet(`${query}${after ? `&after=${encodeURIComponent(after)}` : ''}`, { signal })
            : sourceGraph(query, { after, signal }),
        changed: schedulePaint,
        active: () => kept.section.isConnected,
        watch: changed => {
            const source = placeOf(pane).drive;
            return typeof source?.watch === 'function' ? source.watch(changed, { path: '' }) : () => {};
        },
    });
    const cur = () => graphData(pane, kept);
    return {
        key: pane,
        filter: { checked: () => pane.filesView?.kinds ?? [], set: kinds => setViewKinds(pane, kinds) },
        edgeFilter: { checked: () => pane.filesView?.edges ?? [], set: edges => setGraphView(pane, { edges }) },
        period: { value: () => pane.filesView?.period ?? '', set: period => setGraphView(pane, { period }) },
        theme: () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
        reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
        read: cur,
        embeddings: () => {
            const source = placeOf(pane).drive;
            if (!/^cloud:\/\//.test(source?.id ?? ''))
                return null;
            return mapData(pane, () => kept.view?.paint()).points;
        },
        config: loadGraphConfig(),
        onStateChange: () => urlSync?.sync(),
        retry: () => void kept.graphRead.refresh({ clear: true }),
        loadMore: () => void kept.graphRead.loadMore(),
        open: node => openMapPoint(pane, node),
        picture: node => node.fileId && isAddress(node.address) ? preview(node.address, { width: 320, height: 180 }) : null,
        glyph: node => node.missing ? 'question' : node.folder ? 'folder' : node.entity ? 'globe' : MAP_GLYPHS[String(node.type ?? '').toLowerCase()] ?? 'file',
        details: node => { kept.shown = node; if (kept.right) kept.right.replaceChildren(...(node ? [node] : [])); },
    };
}
/**
 * The map's context of a pane (embeddings-view.js): one a pane, kept across renders (the view closes over it), reading
 * the data of the pane's view as it is now, so a change of the filter repaints the same view. `kept.right` is the
 * pane's Details host as it is now: a click on the map writes the file there, and a render puts it back.
 */
function mapContext(pane, kept) {
    const cur = () => mapData(pane, () => kept.view?.paint());
    return {
        key: pane,
        filter: { checked: () => pane.filesView?.kinds ?? [], set: kinds => setViewKinds(pane, kinds) },
        // Several kinds colour by kind; the points of one kind by cluster, with the clusters' labels.
        get by() { return colourBy(cur().points, 'type'); },
        theme: () => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
        reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
        read: () => { const d = cur(); return { status: d.status, points: d.points, clusters: d.clusters, pending: d.waiting, error: d.error, total: d.total, cap: d.cap, kinds: kindCounts.get(d.countsKey) ?? null }; },
        retry: () => { cur().at = 0; cur(); kept.view?.paint(); },
        // The data's neighbours of a file, by its address (the cosine of the vectors); null when the file has no vector
        // yet (404 no_vector). A failed read throws with its reason: the view shows the layout's nearest and says why.
        neighbours: async id => {
            const d = cur(), point = d.points.find(p => p.id === id);
            if (!point?.address)
                return null;
            const j = await platformGet(`/me/embeddings/neighbours?${new URLSearchParams({ path: point.address, k: '12', ...(d.query.has('ownerScope') ? { owner: 'user', ownerScope: d.query.get('ownerScope') } : {}) })}`).catch(e => { if (/^404 .*no_vector/.test(String(e?.message))) return null; throw e; });
            if (j && !Array.isArray(j.neighbours))
                throw Error(l10n('workbench.ui.map-neighbours-shape', 'The answer named no neighbours'));
            return j ? j.neighbours.map(n => ({ id: n.id, similarity: n.similarity })) : null;
        },
        open: point => openMapPoint(pane, point),
        // A site opens as its file in the Sites app; its live address is the secondary action (the right dock's "visit live site").
        liveUrl: point => liveSiteUrl(point),
        visit: point => { const url = liveSiteUrl(point); if (url) window.open(url, '_blank', 'noopener'); },
        // The file's picture as the Home's cards draw it (previews.js); the view falls back to the stored thumbnail.
        picture: point => isAddress(point.address) ? preview(point.address, { width: 320, height: 180 }) : null,
        glyph: point => MAP_GLYPHS[String(point.type ?? '').toLowerCase()] ?? 'file',
        // The sphere is the bundled part (apps.json `embeddings-sphere`): the one place the shell reaches three.js from.
        mount: (host, scene) => mountPart('embeddings-sphere', host, { ...partContext(), services: { ...partContext().services, embeddings: scene } }),
        details: node => { kept.shown = node; if (kept.right) kept.right.replaceChildren(...(node ? [node] : [])); },
    };
}
/**
 * The views of the files (docs/embeddings.md § the viewer): one map for every kind, with a filter of kinds. The pane
 * stays the pane it was opened in (a Home's, with its app's `home`, or a new tab), with `view` set to `{ of, kinds,
 * folder }` (embedding-map.js `fileView`), so it opens where the Home was and "back" in its ⋯ menu goes back. Opened
 * from an app's Home its kinds are checked and its folder is the whole drive; from the new tab, no kind and the tab's
 * folder. Its page is `/map?kinds=a,b&folder=…` (`viewHref`), which a deep link opens (`shellPage`) and the ⋯ menu
 * copies. The view's frame is kept per pane across the shell's renders: its sphere is made once and fed again.
 */
const mapViews = new WeakMap();
/** `homeId`: the app whose Home it is opened from (a `files` pane's `home`, or an app over pages: Sites, Companies), null on the new tab. */
function openFileView(pane, of, homeId, { tab = false } = {}) {
    const view = fileView({ of, kinds: homeKinds(homeId), folder: homeId ? '' : placeOf(pane).cwd ?? '' });
    if (tab) {
        placeTab(makeTab(tabId++, { ...freshPane('files', placeFrom(pane)), ...(homeId ? { home: homeId } : {}), filesView: { ...pane.filesView ?? view } }));
    }
    else
        pane.filesView = view;
    render();
}
function closeFileView(pane) {
    const kept = mapViews.get(pane);
    if (!kept)
        return;
    kept.graphRead?.dispose();
    kept.view.dispose();
    mapViews.delete(pane);
}
function renderFileViewIn(detail, tab, right, homeId) {
    const home = homeId ? homeOfApp(homeId) : null, app = homeId ? appRegistry.get(homeId) ?? editorRegistry.get(homeId) : null;
    const v = fileView(tab.filesView);
    const menu = h('button', { type: 'button', hidden: true, 'data-pane-menu': '', 'aria-hidden': 'true', tabIndex: -1 });
    menu.paneMenu = () => [
        { icon: 'arrow-left', label: home ? appLabel(homeId, app?.name ?? homeId) : l10n('workbench.ui.new-tab', 'New tab'), title: l10n('workbench.ui.map-back-home', 'Back to the Home'), run: () => { delete tab.filesView; render(); } },
        { icon: 'plus', label: v.of === 'graph' ? l10n('workbench.ui.graph-in-new-tab', 'Graph in a new tab') : l10n('workbench.ui.map-in-new-tab', 'Map in a new tab'), run: () => openFileView(tab, v.of, homeId, { tab: true }) },
        { icon: 'link', label: l10n('workbench.ui.map-copy-link', 'Copy link'), title: l10n('workbench.ui.map-copy-link-title', 'A link that opens this view with these kinds checked'), run: () => void navigator.clipboard.writeText(`${location.origin}${location.pathname}?open=${encodeURIComponent(viewHref(v))}`).then(() => toast(l10n('workbench.ui.map-link-copied', 'Link copied')), e => toast(e, true)) },
    ];
    detail.append(header(viewTitle(v), null, [menu]));
    const body = h('div', { class: 'detail-body start-body map-page' });
    detail.append(body);
    let kept = mapViews.get(tab);
    const followGraph = () => {
        if (!kept.graphRead) return;
        const lease = kept.graphLease = (kept.graphLease ?? 0) + 1;
        queueMicrotask(() => { if (kept.section.isConnected) kept.graphRead?.resume(); });
        onCleanup(() => setTimeout(() => { if (kept.graphLease === lease) kept.graphRead?.suspend(); }, 0));
    };
    if (kept && kept.of !== v.of) {
        closeFileView(tab);
        kept = null;
    }
    if (!kept) {
        const section = h('section', { class: 'map-view', 'data-map-view': homeId ?? '', 'data-map-of': v.of });
        kept = { of: v.of, section, view: null, right, shown: null };
        mapViews.set(tab, kept);
        kept.view = v.of === 'graph' ? renderGraph(section, graphContext(tab, kept)) : renderEmbeddings(section, mapContext(tab, kept));
    }
    else {
        kept.right = right;
        if (kept.shown && right)
            right.replaceChildren(kept.shown);
        // In the page first: a view paints nothing while it is detached, and a change of the filter reads its data in
        // this paint (a chip's click painted the frame of the kinds before, 2026-11-06).
        body.append(kept.section);
        const view = kept.view;
        followGraph();
        queueMicrotask(() => view.paint());
        return;
    }
    body.append(kept.section);
    followGraph();
}
/** Opens what a point of the map names: a file of a drive this page reaches, in this pane; a page of the shell; or a web address, in the browser. */
function liveSiteUrl(point) {
    const url = point?.liveUrl ?? point?.address;
    return point?.type === 'site' && /^https?:\/\//.test(String(url ?? '')) ? String(url) : null;
}
/** The Sites app's page of the site a point names: its id, else the account's site whose address is the point's. */
async function siteRouteOf(point) {
    const host = u => { try { return new URL(u).host; } catch { return ''; } };
    const { sites = [] } = await platformGet('/sites');
    const at = host(liveSiteUrl(point));
    const site = sites.find(s => s.id === point.siteId) ?? (at ? sites.find(s => host(s.url) === at) : null);
    return site ? `/app/sites/${encodeURIComponent(site.id)}` : null;
}
function openMapPoint(pane, point) {
    if (point?.type === 'site') {
        void siteRouteOf(point).then(route => route ? openPage(route) : toast(l10n('workbench.ui.map-no-site-file', 'No site of yours has the address {address}', { address: String(point.address ?? '') }), true), e => toast(e, true));
        return;
    }
    const address = String(point?.address ?? '');
    const at = isAddress(address) ? locate(address) : null;
    if (at?.source?.id && at.path)
        return void openFileAt(at.path, () => { }, { source: at.source });
    if (/^https?:\/\//.test(address))
        return void window.open(address, '_blank', 'noopener');
    if (address.startsWith('/'))
        return void openPage(address);
    toast(l10n('workbench.ui.map-cannot-open', 'Nothing here opens {address}', { address }), true);
}
/**
 * An app's Home (docs/home.md): what the app shows with no file. The new tab's shape (home.js), with the app's icon,
 * its blanks and templates before the generated suggestions about its own files, the map of its files, and "My
 * <things>" with the sort the setting `workbench.home.sort` names. The prompt starts a thread about the pane's folder.
 */
function renderAppHome({ detail, paneId, right }, id) {
    const pane = current(), home = homeOfApp(id), e = appRegistry.get(id) ?? editorRegistry.get(id);
    detail.append(header(null, null, [homeMenu(of => openFileView(pane, of, id))]));
    const body = h('div', { class: 'detail-body start-body' });
    detail.append(body);
    let view;
    const paint = () => view?.paint();
    const list = homeList(home, pane, paint);
    const { folder } = placeOf(pane);
    const isThreadsHome = home.list === 'threads';
    const threadHover = isThreadsHome ? createHoverPrefetcher() : null;
    const seenPrewarmKeys = isThreadsHome ? new Set() : null;
    let lastPrewarmKey = null;
    let cancelPrewarm = null;
    const threadHeaders = () => (pageToken ? { 'x-commandagi-window': pageToken } : undefined);
    const hoverThreadRow = isThreadsHome ? r => {
        if (!accountSignedIn)
            return null;
        const target = threadTailTarget(r);
        if (!target)
            return null;
        return threadHover.attrs(target.id, {
            prefetch: () => void prefetchThreadTail(target.id, { revision: target.revision, headers: threadHeaders() }),
        });
    } : undefined;
    const prewarmThreadRows = isThreadsHome ? rows => {
        if (!accountSignedIn)
            return;
        const targets = rows.map(threadTailTarget).filter(Boolean).slice(0, DEFAULT_PREWARM_COUNT);
        const nextKey = targets.map(t => `${t.id}@${t.revision ?? ''}`).join('|');
        if (!nextKey || nextKey === lastPrewarmKey)
            return;
        cancelPrewarm?.();
        lastPrewarmKey = nextKey;
        cancelPrewarm = scheduleThreadTailPrewarm(targets, {
            limit: DEFAULT_PREWARM_COUNT,
            seenKeys: seenPrewarmKeys,
            prefetchOpts: { headers: threadHeaders() },
        });
    } : undefined;
    view = renderHome(body, {
        key: pane,
        app: { id, name: appLabel(id, e?.name ?? id), icon: appIcon(e?.icon), things: home.things },
        line: () => homeLine(pane, lookScope(pane), paint, id),
        tiles: () => homeSuggestions(home, { blanks: homeBlanks(home, list, pane), templates: homeTemplates(home, paint), tiles: newTabTiles(pane, lookScope(pane), paint, id) }),
        picture: t => t.site ? Promise.resolve(preview(t.site, { width: 320, height: 180 })).then(v => v ?? (t.picture ? { url: t.picture } : null), () => (t.picture ? { url: t.picture } : null)) : t.picture ? { url: t.picture } : startPicture(t),
        why: startWhy,
        glyph: t => t.blank || t.verb === 'fork' || t.ref === 'site:blank' || t.ref?.startsWith('site-template:') || t.ref?.startsWith('page:') ? appIcon(e?.icon) : startGlyph(t),
        list: () => withSplit(list.read()),
        sort: setting('workbench.home.sort') ?? 'name',
        setSort: sort => void updateSetting(personalLevel(), 'workbench.home.sort', sort).then(() => render(), err => toast(err, true)),
        // "My <things>" folds from its head; the pane keeps it (the Apps tab's + opens a Home with it folded).
        listOpen: () => pane.homeRecents !== 'collapsed',
        setListOpen: open => { pane.homeRecents = open ? 'open' : 'collapsed'; persistUI(); },
        retry: list.retry,
        hoverRow: hoverThreadRow,
        onRows: prewarmThreadRows,
        // A file opens in a new tab (or the tab that shows it), as every open does (openFileAt).
        openRow: r => {
            if (isThreadsHome) {
                threadHover?.cancel();
                const target = accountSignedIn ? threadTailTarget(r) : null;
                if (target)
                    void readPrefetchedThreadTail(target.id, { revision: target.revision });
            }
            if (r.route)
                return void navigatePage(paneId, r.route);
            if (!r.ref)
                return;
            openFileAt(joinPath(list.look.root, r.ref), () => { }, { source: list.look.drive });
        },
        go: t => void runHomeTile(paneId, pane, t).catch(err => toast(err, true)),
        act: (r, action) => action === SPLIT_ACTION ? openFileAt(joinPath(list.look.root, r.ref), () => { }, { source: list.look.drive, split: true }) : void homeAct(paneId, pane, home, r, action, list).catch(err => toast(err, true)),
        fileMenu: r => r.ref && !r.route && list.look?.drive ? fileMenuRows(list.look.drive, joinPath(list.look.root, r.ref)) : [],
        // The thread is told which app it was asked from, beside the folder: its opening message names both.
        ask: text => openPage(`/app/new?${new URLSearchParams({ intent: text, ...(folder ? { about: folder } : {}), app: id })}`)
    });
    // A list of live things is read again while it is shown: a live thread's row shows its state as it is now.
    if (isThreadsHome) {
        const timer = setInterval(() => { if (!body.isConnected)
            return clearInterval(timer); if (!document.hidden)
            list.refresh(); }, 15_000);
        onCleanup(() => {
            clearInterval(timer);
            cancelPrewarm?.();
            cancelPrewarm = null;
            threadHover?.cancel();
        });
    }
}
/**
 * A new tab: the file viewer with no file chosen, at the folder the pane is in (a new tab starts at the root of the
 * home drive). Suggested actions (docs/wave-i.md §3: a world of this place, the templates as what the person wants
 * with their parameters filled from its files, what the user agent's awareness of the folder puts first when signed in, a new document per editor), the
 * files opened recently under it (recents.json at the levels, a plain list), and on the desktop an open-folder button. Nothing here lists a directory; the pane's list on the left is
 * the browser.
 */
function renderStartIn(detail, tab, drive, right = null) {
    // The map of a Home's files, a view of its own (docs/home.md § the map).
    if (fileView(tab.filesView))
        return renderFileViewIn(detail, tab, right, tab.home ?? null);
    closeFileView(tab);
    // An editor's Home: the file viewer with no file, filtered to that app (docs/home.md).
    if (tab.home && homeOfApp(tab.home))
        return renderAppHome({ detail, paneId: paneIdOf(tab) ?? null, right }, tab.home);
    // A new tab names nothing in its header: what it offers is below (docs/wave-j.md §3). Its ⋯ menu opens the map.
    detail.append(header(null, null, [homeMenu(of => openFileView(tab, of, null))]));
    const body = h('div', { class: 'detail-body start-body' });
    detail.append(body);
    // A proposal may have been written, approved or declined while nothing here watched its folder (an agent's write,
    // the review in another pane). A new tab checks the proposals of its place when it arrives there, and draws again
    // only when they changed; while it shows, the folder's watch (below) keeps them current.
    const arrivedAt = placeOf(tab).folder;
    if (proposalsChecked.get(tab) !== arrivedAt) {
        proposalsChecked.set(tab, arrivedAt);
        void places.recheck(tab, 'proposals').then(differed => { if (differed)
            void render(); });
    }
    const look = lookScope(tab), { cwd } = placeOf(tab);
    const scope = scopeOf(drive);
    let view;
    const paint = () => view?.paint();
    const recent = () => recentsIn(allRecents(), scope, 200).filter(e => e.source === drive.id && within(e.path, cwd)).slice(0, 50);
    view = renderHome(body, {
        key: tab,
        app: null,
        line: () => homeLine(tab, look, paint),
        tiles: () => newTabTiles(tab, look, paint),
        picture: startPicture,
        why: startWhy,
        glyph: startGlyph,
        list: () => ({ status: 'ready', rows: recent().map(e => ({ id: e.path, name: shownName(e.path), hint: parentOf(e.path) || '/', t: e.t, entry: e, actions: [{ id: SPLIT_ACTION, icon: 'columns', label: l10n('workbench.ui.open-in-split', 'Open in split') }] })) }),
        act: ({ entry: e }, action) => action === SPLIT_ACTION && openFileAt(e.path, () => { }, { source: sourceFor(e.source), split: true }),
        fileMenu: ({ entry: e }) => sourceFor(e.source) ? fileMenuRows(sourceFor(e.source), e.path) : [],
        where: (() => { const kept = recentLevels().filter(l => l.writable); return kept.length ? kept.map(l => l.realization).join(' + ') : null; })(),
        failure: recentsFailure(),
        ask: text => openPage(`/app/new?intent=${encodeURIComponent(text)}`),
        go: t => runStartTile(tab, t),
        // Only the desktop app has a native folder dialog (docs/regions.md § new tab).
        openFolder: window.commandagi?.files ? () => openFolder(tab).catch(e => { if (!/cancelled/.test(String(e?.message ?? e))) toast(e, true); }) : null,
        // The new tab is blank, so the file fills it, unless another tab shows the file already (openFileAt).
        openRow: ({ entry: e }) => openFileAt(e.path, () => { }, { source: sourceFor(e.source) })
    });
    const stop = onRecents(paint);
    onCleanup(stop);
    // A file here that changes (an agent writes a proposal, a world is saved elsewhere) is read and drawn again: the
    // host's watch of this folder, where the drive has one. A run writing records here changes files often: what changed
    // within half a second is read again once.
    if (cwd && typeof drive.watch === 'function') {
        // The shell draws again often. A draw of the same pane in the same folder keeps the watch and what waits in it:
        // forgetting it at every draw would read the folder again at every draw, and a run writing here never lets up.
        const key = `${tab}\n${drive.id}\n${cwd}`;
        let w = startWatches.get(key);
        if (!w) {
            w = { changed: new Set(), timer: 0, draws: 0 };
            /** Read again what changed; whether anything had. */
            w.flush = () => {
                clearTimeout(w.timer);
                const any = w.changed.size > 0;
                for (const p of w.changed)
                    places.forget(address(drive.id, p));
                w.changed.clear();
                return any;
            };
            w.stop = drive.watch(({ paths = [], more = false }) => {
                for (const p of more ? [cwd] : paths)
                    w.changed.add(p);
                clearTimeout(w.timer);
                w.timer = setTimeout(() => { if (w.flush())
                    void render(); }, 500);
            }, { path: cwd });
            startWatches.set(key, w);
        }
        w.draws++;
        // The watch ends when a draw shows this pane elsewhere (or not at all); what waited is read again then, so the
        // folder is read fresh when the pane comes back.
        onCleanup(() => {
            w.draws--;
            setTimeout(() => {
                if (w.draws)
                    return;
                startWatches.delete(key);
                w.flush();
                w.stop();
            }, 0);
        });
    }
}
/**
 * What a live surface in pane `paneId` may ask of the shell: open another file beside it, close its pane, a menu.
 * `at`: the surface's source and how its paths are the drive's (`toDrive`): an editor or app reads paths of its source
 * (the pane's project, else its drive); the pane keeps the drive's.
 */
function paneHost(paneId, at = null) {
    const pane = () => tabs.map(t => t.panes[paneId]).find(Boolean);
    const where = () => { if (at)
        return at; const scope = scopeHere(pane()); return { source: scope.source, drive: scope.drive, toDrive: p => toDrivePath(scope, p) }; };
    return { reveal: (region, key) => reveal(region, key),
        // The drive an address is read through and its path there: the file browser lists a folder through the drive
        // the explorer reads (react/apps/file-browser.jsx).
        locate: addr => locate(addr),
        // The file browser's writes on a drive are the explorer's own writers, and it says which folder it shows.
        driveWrites: fileBrowserWrites, atFolder: addr => paneAtFolder(paneId, addr), writableOrgs,
        // The picture of a file as the shell draws it (previews.js: each kind's own renderer, in this page), for a tile.
        picture: addr => Promise.resolve(preview(addr, { width: 320, height: 180 })).then(shot => shot?.url ?? null, () => null),
        // The home drive (cloud://home/<account>) of the account the window works in (cloud-levels.js), for an editor
        // whose files live in the account whatever folder its pane is in (postal mail's drafts, its address book);
        // null when signed out. workingOrganisation: that account's id when it is an organisation (an `ownerId`).
        accountDrive: () => ownAccount()?.source ?? null, workingOrganisation: () => cloud.organisation ? cloud.account.replace(/^acct:org:/, '') : null,
        // The person's home folder (an address): where a file of theirs goes when it cannot go beside a file that ships or
        // that they may not write (a walk file, docs/fpv-walker.md § decisions 4).
        homeFolder: () => homeDrive(),
        // `line`: open the file as CODE, in a pane beside, at that line (a task's refusal names the line its code computes
        // the field at; docs/formats.md § tasks and projects in code). A line is the code editor's own business, so it
        // chooses that editor rather than the file's default one.
        openFile: (path, editorId, { beside = false, line = null } = {}) => { const id = line === null ? editorId ?? null : 'code', at = beside || line !== null; path = hostPathAddress(path) ?? path;
            // An absolute path outside the home folder: the host names the drive that holds it, or says none does.
            if (hostInfo && typeof path === 'string' && path.startsWith('/'))
                return void hostAddressOf(path).then(a => a ? openProjectFile(a, undefined, { split: at, line }) : toast(l10n('workbench.ui.file-outside-drives', 'No drive of this computer holds {path}', { path }), true));
            if (isAddress(path))
            return openProjectFile(path, undefined, { split: at, line }); const w = where(); openFileAt(w.toDrive(path), p => { if (id && editorRegistry.get(id))
            openWith(p, id); }, { source: w.drive, editor: id, split: at, line }); }, closePane: () => closePaneIn(paneId), openMenu: (anchor, rows) => openMenu(anchor, rows),
        // A machine a thread's step acted on, by its unit's address (`<world address>#<uid>`; docs/agent-clis.md § tools on a
        // unit): its world opens in the world view with that unit selected. False when the address names no drive here.
        openUnit: unit => { const at = String(unit ?? '').lastIndexOf('#'), placed = at > 0 ? locate(unit.slice(0, at)) : null; if (!placed)
            return false; const uid = unit.slice(at + 1); void openWorldFile(placed.path, () => { }, { source: placed.source }).then(() => { if (current()?.kind === 'world') {
            current().selected = uid; revealState('right'); } return render(); }); return true; },
        // An app asked for another app by id (an old in-app link to its home): open it, or say there is none.
        openApp: id => { if (!appRegistry.has(id))
            return false; show(id); return true; },
        // The worlds of this pane's place (along its search path) and opening one in the world view, for apps over them.
        worlds: () => worldsHere(pane()).map(w => ({ id: w.id, name: w.name, real: realWorld(w), description: w.description ?? null, model: w.model ? resolveRef(w.address, w.model) : null, from: w.fromAddress ?? null, units: w.units.length, where: w.where ?? null })),
        openWorld: id => { if (!worldsHere(pane()).some(w => w.id === id))
            return false; openWorld(id); return true; },
        // The editor renamed its file: the pane (wherever it is) now shows the new path; the surface was re-keyed.
        onMoved: (toRel, wasRel) => {
            const w = where(), to = w.toDrive(toRel), was = w.toDrive(wasRel);
            for (const p of tabs.map(t => t.panes[paneId]).filter(Boolean))
                if (p.selected === was) {
                    Object.assign(p, { cwd: parentOf(to), selected: to });
                    if (p.editor?.path === was)
                        p.editor.path = to;
                }
            if (w.drive)
                rememberFile(w.drive.id, to);
            persistUI();
            toast(l10n('workbench.ui.renamed-was-to', 'Renamed {was} → {to}', { was: wasRel, to: toRel }));
            render();
        } };
}
/**
 * An editor's "launch simulation" (3D design): a simulated run of the design's `.3d.tsx` (`of` names it, `reality:
 * simulation`) in runs/ beside it (else in the pane's folder), a thread (a run with a conversation) whose conversation
 * opens beside the editor. `simulate` steps the design's own scene on the editor's page, after this opens the run:
 * it writes through a recorder (design-sim-recorder.js) in the order the engine lived, each command before the engine
 * gets it. The run names that scene's simulator when the recorder begins; a launch that stepped nothing records no
 * simulator, so the run never claims one. No world is written
 * (docs/worlds-and-runs.md § the 3D document). → { threadId: <run id> }.
 */
const launchedRuns = new Set();
async function launchSimulation({ path, title, sourceId, simulate = null }) {
    if (!path)
        throw Error(l10n('workbench.ui.save-the-design-first-its-run', 'Save the design first: its run names the .3d.tsx by its path'));
    const design = address(sourceId ?? placeOf(focusedPane()).drive?.id, path), name = title || nameOf(design).replace(codeFile('\\.3d', 'i'), '');
    const run = await startThread({ id: design, address: design, name }, name, 'simulation', { simulator: false });
    launchedRuns.add(run.id);
    let frames = 0;
    if (simulate) {
        const recorder = designSimulationRecorder(run, me());
        try {
            await simulate(recorder);
            frames = await recorder.finish();
        }
        catch (e) {
            logEvent(l10n('workbench.ui.run-id-could-not-record-the-design', 'Run {id} could not record the design\'s simulation ({value}); the run keeps what was written before', { id: run.id, value: e.message }), true);
        }
    }
    logEvent(l10n('workbench.ui.started-simulated-run-id-of-path', 'Started simulated run {id} of {path}{value}', { id: run.id, path, value: run.recorded ? '' : l10n('workbench.ui.not-recorded-no-folder-here-can', ' · not recorded: neither the world\'s folder nor this one can be written') }));
    if (frames)
        logEvent(l10n('workbench.ui.run-id-stepped-the-design-frames', 'Run {id}: stepped the design\'s scene for {frames} frames', { id: run.id, frames }));
    // Its conversation beside the editor, never over it; the document's runs list in its pane's "runs" tab.
    if (appRegistry.has('threads'))
        navigatePage(activeTab().focus, `/run/${encodeURIComponent(run.id)}`, { beside: true });
    persistUI();
    await render();
    return { threadId: run.id };
}
/**
 * The runs of a design (`path` on drive `sourceId`), newest first, and one run's recorded simulation frames: what the 3D
 * app's replay lists and scrubs over the model. The runs lie in `runs/` beside the file, of it (the file menu's Runs ▸ reads them the same way).
 */
function designRuns({ path, sourceId }) {
    // `path` is read at each call: an untitled document is named by its first save, after its editor mounted.
    const design = () => { const p = typeof path === 'function' ? path() : path; return p ? address(sourceId ?? placeOf(focusedPane()).drive?.id, p) : null; }, roots = () => [design() && folderSource(folderOf(design()))].filter(Boolean);
    return {
        /**
         * A run of the design's live simulation (the 3D viewport's session): the design it is of (null until its first
         * save names it), the page's principal and this browser's replica.
         */
        live: () => ({ of: design(), principal: me(), replica: replicaId() }),
        /**
         * Where a recorded run of the live simulation is written (a walk, docs/fpv-walker.md § what is built): `runs/`
         * beside the design when its folder can be written, else the pane's folder (runSinkOf). Null: neither can.
         */
        sink: () => { const d = design(); return d ? runSinkOf({ address: d }) : null; },
        /** A picture drawn on the page (a walker's head camera) recorded as a unit's channel of a run: its one media file (recordMedia). */
        recordMedia: (run, unit, channel, media) => recordMedia(media, run, unit, channel),
        async list() {
            return design() ? (await runsOfFile(roots(), design(), { fresh: true })).map(r => ({ id: r.id, label: runLabel(r), reality: r.reality })) : [];
        },
        /**
         * The runs of the 3D documents the design places (`refs`, read from the design's folder): each lies in `runs/`
         * beside its scene, of it, and poses the units that scene brings (docs/worlds-and-runs.md § a design on the Matrix's ground).
         */
        async scenes(refs) {
            const here = design();
            if (!here)
                return [];
            const rows = await Promise.all([...new Set(refs)].map(async (ref) => {
                const scene = places.resolve(here, ref);
                if (!scene)
                    return [];
                return (await runsOfFile([folderSource(folderOf(scene))].filter(Boolean), scene, { fresh: true })).map(r => ({ id: r.id, label: runLabel(r), reality: r.reality, scene: ref }));
            }));
            return rows.flat();
        },
        /**
         * The world beside the design whose model it is (a `world.tsx` in its folder that names it: designs.js
         * modelWorld): its ref from the design, its units placed where the world places them, and its runs (`runs/`
         * beside world.tsx), physical and simulated, newest first. A run of it poses the world's units as a placed
         * scene's run poses the scene's (`scene` is the world's ref). Null when no world there names the design.
         */
        async world() {
            const here = design(), src = roots()[0];
            if (!here || !src)
                return null;
            const files = (await src.list('', { fresh: true }).catch(() => [])).filter(e => e && e.kind !== 'directory' && WORLD_FILE.test(e.name));
            const worlds = (await Promise.all(files.map(async (e) => {
                const at = places.resolve(here, e.name), read = at ? await places.jsonAt(at).catch(() => null) : null;
                return read?.doc ? { ...read.doc, address: at } : null;
            }))).filter(Boolean);
            const w = modelWorld(here, worlds);
            if (!w)
                return null;
            const runs = (await runsOfFile([src], w.address, { fresh: true })).map(r => ({ id: r.id, label: runLabel(r), reality: r.reality, scene: w.ref }));
            return { ref: w.ref, units: w.units, runs };
        },
        /**
         * One run's simulation frames and what it recorded of each unit (run-units.js unitTracks: its units' records as the
         * run's reality admits them), which pose the design's units. A run with no simulation frames is a row at each of
         * its units' states (`t` alone), so its joint states are scrubbed as frames are.
         */
        async load(id, scene) {
            const here = design(), home = scene && here ? places.resolve(here, scene) : null;
            const full = await loadRun(home ? [folderSource(folderOf(home))].filter(Boolean) : roots(), id, { fresh: true });
            const sim = full.streams.find(s => s.frames && (s.id === 'sim' || s.id.startsWith('sim@')) && s.meta?.encoding?.fields);
            const { units, refused } = unitTracks(full.run, full.streams), started = sim?.meta?.started ?? full.run.started;
            // A plant's events (its `operations-<system>` stream): the 3D view replays its states, stock and events with the frames.
            const plants = full.streams.filter(s => s.meta?.format === 'operations-events' && s.meta?.channel);
            const plant = plants.length ? Object.fromEntries(plants.map(s => [s.meta.channel.slice('operations-'.length), opsEventsOf(s.records)])) : null;
            const of = { reality: full.run.reality, started, units, ...(refused.length ? { refused } : {}), ...(plant ? { plant } : {}) };
            if (sim)
                return { fields: sim.meta.encoding.fields, frames: sim.frames.frames, ...of };
            const times = stateTimes(units), t0 = Date.parse(started);
            return times.length ? { fields: ['t'], frames: times.map(t => [(t - t0) / 1000]), ...of } : null;
        },
        /**
         * The runs beside the design of OTHER files: worlds whose scene places aircraft at a home on the Earth (the
         * 3D app's flight layer keeps those whose home lies in its georeferenced frame; docs/worlds-and-runs.md § a
         * run's aircraft in the Matrix). Newest first; `open` while the run has no end.
         */
        async flights() {
            const here = design(), listed = (await Promise.all(roots().map(s => listRuns(s, { fresh: true })))).flatMap(l => l.runs);
            const rows = await Promise.all(listed.filter(r => r.ofAddress && r.ofAddress !== here).map(async (r) => {
                const read = await places.jsonAt(r.ofAddress).catch(() => null);
                // A world that did not read (its code was not run yet, a file moved) is read again at the next listing: an error is kept by address.
                if (!read?.doc)
                    places.forget(r.ofAddress);
                const aircraft = (read?.doc?.scene?.aircraft ?? []).filter(a => a?.home).map(a => ({ id: a.id, home: a.home, device: a.device ? places.resolve(r.ofAddress, a.device) : null }));
                return aircraft.length ? { id: r.id, label: runLabel(r), reality: r.reality, open: !r.ended, of: r.ofAddress, started: r.started, aircraft } : null;
            }));
            return rows.filter(Boolean).sort((a, b) => String(b.started).localeCompare(String(a.started))).map(({ started, ...row }) => row);
        },
        /**
         * The `.jsonl` files beside the design: its folder, `streams/` and the first level of each run's folder. The 3D
         * app keeps those that read as recorded track streams (aircraft, vessels or satellites: ui/model/trackReplay.ts).
         */
        async tracks() {
            const src = roots()[0];
            if (!src)
                return [];
            const entries = async (dir) => (await src.list(dir, { fresh: true }).catch(() => [])).filter(Boolean);
            const dirs = ['', 'streams', ...(await entries('runs')).filter(e => e.kind === 'directory').map(e => e.path)];
            const found = (await Promise.all(dirs.map(async (dir) => (await entries(dir)).filter(e => e.kind !== 'directory' && e.name.endsWith('.jsonl')).map(e => e.path)))).flat();
            return found.map(id => ({ id, label: id }));
        },
        /**
         * A file by its ref from the design (a plant station's `.st` program, a G1's walking policy), its bytes, or null
         * when it does not read. A relative ref is read from the design's folder, an address as it is.
         */
        async read(ref) {
            const here = design(), at = here ? places.resolve(here, ref) : null, from = at ? locate(at) : null;
            if (!from)
                return null;
            try {
                const { bytes } = await from.source.read(from.path);
                return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
            }
            catch {
                return null;
            }
        },
        /** One of `tracks` as text, or null when it is gone. */
        async readTrack(id) {
            try {
                return new TextDecoder().decode((await roots()[0].read(id)).bytes);
            }
            catch {
                return null;
            }
        },
        /**
         * A definition's model as meshes (mm, the definition's own frame), with its link tree and channels (what poses
         * a unit's nodes), or why it does not draw here. A ref is read from the design's folder. `scenes: 'all'`: every
         * scene of its GLB and the definition (a person: the 3D view places and skins it, sim-bodies.js, sim-mesh.js).
         */
        /** A definition as it reads (its channels, dynamics, model), or null: what a Library drop of a device is. A ref is read from the design's folder. */
        async definition(ref) {
            const here = design(), device = here && !/^[a-z]+:\/\//.test(ref) ? places.resolve(here, ref) : ref;
            return (await places.deviceAt(device)) ?? null;
        },
        async model(key, { scenes = null } = {}) {
            // A unit run at its own values names its definition with them (factory.js deviceKey).
            const { ref, inputs } = splitDeviceKey(key);
            const here = design(), device = here && !/^[a-z]+:\/\//.test(ref) ? places.resolve(here, ref) : ref;
            const t = await places.deviceAt(device, inputs);
            if (!t)
                return { problem: l10n('workbench.ui.the-definition-device-does-not-read', 'The definition {device} does not read here', { device }) };
            // A scene's robot needs its definition for the engine even when its model does not draw (a model not fetched
            // here): an AMR whose model did not read stopped the whole world, every person with it.
            const definition = scenes === 'all' ? { definition: t } : {};
            if (!t.model?.file)
                return { problem: l10n('workbench.ui.the-definition-device-declares-no-model', 'The definition {device} declares no model', { device }), ...definition };
            try {
                const meshes = await modelMeshes(t, { scenes });
                return meshes?.length ? { meshes, links: t.links ?? [], channels: t.channels ?? [], ...(t.dynamics ? { dynamics: t.dynamics } : {}), ...(t.process ? { process: t.process } : {}), ...definition } : { problem: l10n('workbench.ui.addr-is-not-readable-here', '{addr} is not readable here', { addr: modelAddress(t) }), ...definition };
            }
            catch (e) {
                return { problem: e?.message ?? String(e), ...definition };
            }
        }
    };
}
/**
 * A new, unnamed document (kind 'untitled'): the editor mounts over nothing; the first save names it in the folder the
 * pane is in, and the pane becomes that file's.
 */
function renderUntitled({ detail, paneId, focused }) {
    const pane = current(), { editor: editorId, name } = pane.untitled, editor = editorRegistry.get(editorId), { drive } = placeOf(pane);
    // A new document is unsaved (the dot beside its name says so); only a folder that cannot take it needs words.
    detail.append(header(editor?.paneTitle?.() ?? shownName(name), editor && !drive?.write ? l10n('workbench.ui.read-only-folder-saving-downloads-it', ' (read-only folder: saving downloads it)').trim() : null));
    const body = h('div', { class: 'detail-body' });
    detail.append(body);
    if (!editor?.untitled)
        return void body.append(notice(l10n('workbench.ui.no-editor-editorid-here-to-start', 'No editor {editorId} here to start a document (commandagi\'s editors need pnpm workbench:bundle)', { editorId }), 'error'));
    // Where its first save puts it (docs/home.md § where New saves), decided once, so a later draw does not move it.
    pane.untitled.dir ??= newFolderOf(pane, editorId);
    const { header: slot, mark } = openUntitled(body, { editor: editorId, name, source: drive, dir: pane.untitled.dir, state: pane.untitled.state, onState: state => { pane.untitled.state = state; persistUI(); }, pane: { id: paneId, owner: `view:${paneId}`, focused: !!focused }, host: paneHost(paneId, { source: drive, drive, toDrive: p => cleanPath(p) }),
        onSaved: path => {
            Object.assign(pane, { kind: 'files', source: drive.id, cwd: parentOf(path), selected: path });
            delete pane.untitled;
            openWith(pane, editorId);
            rememberFile(drive.id, path);
            noteOpen({ kind: 'file', path }, Date.now(), drive.id);
            toast(l10n('workbench.ui.saved-path', 'Saved {path}', { path }));
            render();
        } });
    if (slot)
        detail.querySelector('.detail-head .toolbar')?.prepend(slot);
    if (mark)
        placeMark(detail, mark);
}
/** The web search editor (editors/web-search.js) in a new tab, asking `query` at once: what the Search sheet's web row opens. */
function openWebSearch(query) {
    const pane = paneFor('editor:web-search', placeFrom(focusedPane()));
    pane.untitled.state = { kind: 'search', text: query, run: true };
    placeTab(makeTab(tabId++, pane));
    render();
}
/** The new-tab routes of an editor's new documents: "editor:<id>" for its own (its first untitled extension), and
 *  "editor:<id>:<ext>" for each other kind it starts (the 3D app's `.cam.tsx` and `.slice.tsx`). */
const newDocumentRoutes = e => untitledExts(e).map((ext, i) => ({ route: i ? `editor:${e.id}:${ext}` : `editor:${e.id}`, ext, own: !i }));
/** "editor:<id>" of an editor whose new documents start in a dialog (apps.json `starts`) → that editor, else null. */
const dialogStart = value => { const e = typeof value === 'string' && value.startsWith('editor:') ? editorRegistry.get(value.slice(7)) : null; return e?.starts === 'dialog' && e.untitled ? e : null; };
/**
 * A new document of `editor` in a modal dialog at the place `at` (placeFrom): the editor mounts over nothing, as in an
 * untitled pane, and asks what it needs in its own steps. It becomes a file only when the editor saves it; then the
 * dialog closes and the file opens (as its dashboard, when it names one). Escape, or the editor's own cancel, closes
 * the dialog and leaves nothing behind: nothing was written.
 */
async function startInDialog(editor, at = {}) {
    const { drive } = placeOf({ ...at }), cwd = newFolderOf({ ...at }, editor.id);
    if (!drive)
        return;
    await ensureEditorStyles();
    const dlg = h('dialog', { class: 'ed-dialog start-dialog', 'aria-label': l10n('workbench.ui.new-name-2', 'New {name}', { name: appLabel(editor.id, editor.name) }) });
    const body = h('div', { class: 'start-dialog-body' });
    dlg.append(body);
    document.body.append(dlg);
    let saved = null, ready = null;
    const close = () => {
        if (!dlg.open)
            return;
        dlg.close();
        void ready?.then(dispose => dispose(), () => { });
        dlg.remove();
        if (saved)
            openFileAt(saved, () => { }, { source: drive });
    };
    dlg.addEventListener('cancel', e => { e.preventDefault(); if (!dlg.dataset.busy)
        close(); });
    const file = { name: `untitled-${untitledSeq++}${untitledExts(editor)[0]}`, path: null, bytes: new ArrayBuffer(0), mime: '' };
    ready = mountEditor(body, file, { editor: editor.id, source: drive, path: null, closePane: close,
        untitled: { dir: cwd, onSaved: path => {
                saved = path;
                rememberFile(drive.id, path);
                noteOpen({ kind: 'file', path }, Date.now(), drive.id);
                // The editor finishes its save (it reads back what it wrote) before the dialog unmounts it.
                setTimeout(close, 0);
            } } });
    dlg.showModal();
    await ready;
}
/**
 * A link between pages (page-links.js): a page this pane's app shows opens in this pane (the pane keeps a history for
 * back()), else the app showing it opens beside. The address never changes. A page nothing shows is said, not dropped.
 */
function navigatePage(paneId, href, { replace = false, beside = false } = {}) {
    href = openTarget(href) ?? href;
    if (firstMake(href) || guestStart(href))
        return true;
    // The home's prompt bar starts a thread (startHref): the thread takes the page's view, as an arrival's does. Opened
    // beside the home, its start page redirected to a browser tab of its own and stayed behind as "Opened elsewhere".
    if (site && startWords(href) && pathOf(tabs.find(t => t.panes[paneId])?.panes[paneId]?.route ?? '') !== '/app/new') {
        arrive();
        openPage(href);
        return true;
    }
    // A page that redirects (`replace`) is leaving: when it is the page's whole view, what it redirects to takes that
    // view (a thread's run, which the shell shows as a file). Opened in a browser tab of its own, it left "Opened
    // elsewhere" behind, and no click asked for the tab.
    const leaving = replace && !beside && tabPlace === 'page' && paneIds((tabs.find(t => t.panes[paneId]) ?? activeTab()).root).length === 1;
    // The shell may place it a moment later (a file's page waits for what the file declares), so the arrival stays
    // until it is placed or the person acts.
    if (leaving)
        arrive();
    if (openSheetFor(href) || shellPage(href))
        return true;
    if (leaving)
        arriving = false;
    const found = appForPage(pageApps(), href);
    if (!found) {
        toast(l10n('workbench.ui.nothing-in-this-workbench-answers-href-2', 'Nothing in this workbench answers {href} yet', { href }), true);
        return false;
    }
    const tab = tabs.find(t => t.panes[paneId]) ?? activeTab(), pane = tab.panes[paneId];
    if (pane && pane.kind === found.app.id && !beside) {
        if (!replace && pane.route && pane.route !== found.route)
            pane.history = [...(pane.history ?? []), pane.route].slice(-50);
        pane.route = found.route;
    }
    else if (pane && replace && !beside) {
        // A redirect (`replace`, from a page's redirect()) leaves the pane it came from: the target takes this pane
        // rather than opening beside it and leaving the redirecting page behind with a notice (an onboarded
        // account's /welcome said "opened elsewhere" beside the Files home it had opened).
        for (const k of Object.keys(pane))
            delete pane[k];
        Object.assign(pane, freshPane(found.app.id, placeFrom(pane)), { route: found.route });
    }
    else {
        const pid = 'p' + paneSeq++;
        tab.root = splitPane(tab.root, tab.panes[paneId] ? paneId : tab.focus, 'x', pid, nextSplitId);
        delete tab.zoom;
        tab.panes[pid] = { kind: found.app.id, ...placeFrom(tab.panes[paneId] ?? tab.panes[tab.focus]), route: found.route };
        tab.focus = pid;
    }
    render();
    return true;
}
function routeBack(paneId) {
    const pane = tabs.find(t => t.panes[paneId])?.panes[paneId];
    if (!pane?.history?.length)
        return false;
    pane.route = pane.history.pop();
    render();
    return true;
}
/**
 * The runs of the files a pane shows (each world's folder, and the pane's), for apps that show them (a thread is a run
 * with a conversation: react/thread-socket.js, the threads app). Reads are the files (runs.js) or, for a run held open
 * here, the live writer; `say` speaks as this page's person in a run open here; openers are grounded in the run's
 * file and records (core suggestions.js). A run's `of` reads as { id: its address, name, kind (a world's, else null) }.
 */
function runServices(paneOf = () => focusedPane()) {
    const worlds = () => worldsHere(paneOf());
    const roots = () => [...new Map([...worlds().flatMap(w => runRootsOf(w, paneOf())), folderSource(placeOf(paneOf()).folder)].filter(Boolean).map(s => [s.id, s])).values()];
    /** Run roots one or more folders below the pane's: a task's thread link names a run in `follow-ups/runs/<id>`. */
    const belowRoots = async () => {
        const folder = placeOf(paneOf()).folder, src = folder && folderSource(folder);
        return src ? (await runFoldersBelow(src)).map(p => folderSource(address(folder, p))).filter(Boolean) : [];
    };
    const fileOf = at => { if (!at)
        return null; const w = worlds().find(x => x.id === at); return w ? { id: w.id, name: w.name, world: true, real: realWorld(w) } : { id: at, name: nameOf(at) }; };
    /** The run's agent-turns streams ([{ id, records }]): what its agents did, which the thread shows (react/thread-socket.js chatMessages). */
    const agentTurnsOf = streams => streams.filter(s => s?.meta?.format === 'agent-turns').map(s => ({ id: s.id, records: s.records ?? [] }));
    const snapshot = async runId => {
        const open = openRunById(runId);
        if (open)
            return { run: open.run, members: open.members, chat: open.streams.get('chat')?.records ?? [], agents: agentTurnsOf([...open.streams.entries()].map(([id, s]) => ({ ...s, id }))), streams: [...open.streams.values()].map(s => s.meta), live: true, of: open.run.of ? fileOf(ofOpenRun(runId)) : null };
        // A run the pane's own roots do not hold is looked for in every folder below it (a task's thread link names a
        // run in follow-ups/runs/<id>); runs.js keeps the walk's answer until a run is written.
        const past = await loadRunAnywhere(roots(), runId, belowRoots);
        // A thread with an agent CLI is held by the local host (agents.js): open until it is closed there.
        const agent = past.run.agent && pageToken ? past.run.agent : null;
        return { run: past.run, members: past.members, chat: past.streams.find(x => x.id === 'chat')?.records ?? [], agents: agentTurnsOf(past.streams), streams: past.streams.map(s => s.meta), live: !!agent && !past.run.ended, agent, of: fileOf(past.run.ofAddress) };
    };
    return {
        snapshot,
        // The page's question sources: the app bundles hold their own copy of questions.js, so a page reads them here.
        questions: () => questionOptions,
        /** The thread's offer to keep what a guest's prompt made (keep-guest-work.js), as it comes and goes: onChange(element or null). */
        keep(runId, onChange) {
            const tell = () => onChange(keepOffers.get(runId) ?? null);
            keepWatchers.add(tell);
            tell();
            return () => void keepWatchers.delete(tell);
        },
        /**
         * A run's own folder as its drive writes it, for a page that shows a run another writer holds (an agent CLI's
         * thread, which the local host writes: docs/agent-clis.md § threads): the drive's watch (the local host's
         * GET /fs/watch) says when a turn's records, a member or a mount changed there, and the page reads the run
         * again then — no timer. A drive that cannot watch (a share, the cloud) gives an unsubscribe that does nothing.
         */
        watch(runAt, onChange) {
            const loc = isAddress(String(runAt ?? '')) ? locate(String(runAt)) : null;
            return loc && typeof loc.source.watch === 'function' ? loc.source.watch(onChange, { path: loc.path }) : () => { };
        },
        async list() {
            const all = await Promise.all(roots().map(s => listRuns(s, { fresh: true }))), unreadable = all.reduce((n, x) => n + x.unreadable, 0);
            // How each run stands, from its streams (listRuns: runs.js runStanding): a conversation-only run is open, an
            // ended physical run with a cut stream is interrupted.
            return { unreadable, runs: all.flatMap(x => x.runs).map(r => { const live = !!openRunById(r.id) || (!!r.agent && !r.ended && !!pageToken); return { run: r, live, standing: live ? 'live' : r.standing, of: fileOf(r.ofAddress) }; }).sort((a, b) => Date.parse(b.run.started) - Date.parse(a.run.started)) };
        },
        /**
         * Every active thread of the signed-in account, read from the account's home drive (cloud://home/<account>):
         * what a host's run folders sync there (docs/agent-clis.md § the live view of an account's threads). A run folder
         * (`<folder>/runs/<id>/run.json`) is found at any depth: the home's own file listing says where. → [{ ...liveThread, root, home }].
         */
        async liveThreads() {
            // On a host's page the focused folder's drive comes first: a run this host holds is read and posted to here.
            const held = pageToken ? folderSource(placeOf(paneOf()).folder) : null;
            const homes = [
                ...(String(held?.id).startsWith('local://') && held.files && held.list ? [{ source: held, account: null }] : []),
                ...(cloud?.levels ?? []).filter(l => l.source?.files && l.source?.list && String(l.source.id).startsWith('cloud://home/')),
            ];
            const roots = [], where = new Map();
            for (const { source: home, account } of homes) {
                const files = await home.files('', { fresh: true }).catch(() => []);
                for (const at of runParents(files)) {
                    const root = at ? new ScopedSource(home, at) : home;
                    roots.push(root);
                    where.set(root, { home, at, files, account });
                }
            }
            const listed = (await Promise.all(roots.map(async root => (await listRuns(root, { fresh: true })).runs.filter(r => !r.ended).map(r => ({ run: r, root }))))).flat();
            const found = [...new Map(listed.toReversed().map(x => [x.run.id, x])).values()]
                .sort((a, b) => Date.parse(b.run.started) - Date.parse(a.run.started)).slice(0, 16);
            const views = await Promise.all(found.map(async ({ run, root }) => {
                const full = await loadRun([root], run.id, { fresh: true }).catch(() => null);
                if (!full)
                    return null;
                const streams = {};
                for (const x of full.streams)
                    streams[x.id] = x.records ?? [];
                const strands = full.streams.find(x => x.id === 'chat')?.strands ?? [];
                // The task files the thread's mounts cover in this home: a task nobody claimed yet shows only there.
                const { home, at, files } = where.get(root), runDir = `${at ? `${at}/` : ''}runs/${run.id}`;
                const mountsFile = files.find(f => f.path.startsWith(`${runDir}/`) && /^mounts\.(?:tsx|jsx|py|rs)$/.test(f.path.slice(runDir.length + 1)));
                const mountsText = mountsFile ? new TextDecoder().decode((await home.read(mountsFile.path).catch(() => null))?.bytes ?? new Uint8Array()) : '';
                const mounted = mountedTaskPaths(mountRefs(mountsText, { runDir, homeId: home.id }), files);
                // A mount on a computer (local://…) is listed through that drive's own source, as the home is.
                for (const ref of externalMountRefs(mountsText, { homeId: home.id })) {
                    const loc = locate(ref.address);
                    if (!loc)
                        continue;
                    const listing = await loc.source.files(loc.path, { fresh: true }).catch(() => []);
                    for (const p of mountedTaskPaths([{ kind: ref.kind, path: loc.path }], listing))
                        mounted.push(`${loc.source.id}/${p}`);
                }
                const view = liveThread({ run: full.run, members: full.members, streams, mounted });
                liveRoots.set(run.id, { root, account: where.get(root).account });
                return { ...view, root: root.id, address: full.run.address, home: [...new Set(strands.map(x => x.replica).filter(Boolean))].join(', ') || null };
            }));
            return views.filter(v => v?.active).sort((a, b) => b.lastAt - a.lastAt);
        },
        /**
         * A post into a thread of the account (docs/agent-clis.md § posts to a member). In a run of this host, the host's
         * one `post` writes it and pushes it. In the cloud home, a message of this browser's strand, then a post that
         * says now has the cloud tell the account's hosts, so the holding host takes it without waiting for its round.
         */
        async postLive(runId, { text, to, now = false }) {
            const { root, account } = liveRoots.get(runId) ?? {}, past = root ? await loadRun([root], runId, { fresh: true }).catch(() => null) : null;
            if (!past)
                throw Error(l10n('workbench.ui.run-runid-is-not-open-here', 'Run {runId} is not open here', { runId }));
            if (!account) {
                const [target] = to;
                await agentClis.say(address(root.id, `runs/${runId}`), { text, now, ...(target === 'members' ? { members: true } : target.startsWith('task:') ? { task: target.slice('task:'.length) } : { member: target.slice('agent:'.length) }) });
                return { run: runId };
            }
            await appendNote(past.root, `runs/${runId}`, past.run, () => ({ ...runMessage({ from: me(), text, ...(to?.length ? { to } : {}), ...(now ? { now: true } : {}) }), t: new Date().toISOString() }));
            // The post is written; a host that misses this word takes it at its next sync round.
            if (now)
                await cloudCall(cloudTransport({ host: !!pageToken, token: pageToken ?? '' }), `/accounts/${encodeURIComponent(account)}/threads/${encodeURIComponent(runId)}/take`, { method: 'POST', body: '{}' }).catch(e => console.warn(`the cloud did not hear of the post in ${runId}: ${e.message}`));
            return { run: runId };
        },
        worlds: () => worlds().map(w => ({ id: w.id, name: w.name, real: realWorld(w), open: openRunId(w.id) })),
        /** The units of the worlds this page has, by address (`<world>#<uid>`): the machines a thread here can be given. */
        units: () => worlds().flatMap(w => (w.units ?? []).map(u => ({ address: `${w.address ?? w.id}#${u.uid}`, name: u.name ?? u.uid, world: w.name }))),
        async say(runId, text) {
            const of = ofOpenRun(runId);
            if (!of)
                throw Error(l10n('workbench.ui.run-runid-is-not-open-here', 'Run {runId} is not open here', { runId }));
            return sayInRun(worlds().find(w => w.id === of) ?? { id: of, address: of, name: nameOf(of) }, me(), text, runId);
        },
        /** Who speaks from this page: person:<id> signed in, else person:local. */
        me: () => me(),
        /**
         * A note built elsewhere (a reply to a question, a withdrawal: annotations.js; docs/questions.md): in the run's
         * writer when the run is open here, else appended to this browser's strand through the drive (conversation.js).
         */
        async note(runId, record) {
            const of = ofOpenRun(runId);
            if (of)
                return noteInRun(worlds().find(w => w.id === of) ?? { id: of, address: of, name: nameOf(of) }, record, runId);
            const past = await loadRunAnywhere(roots(), runId, belowRoots);
            await appendNote(past.root, `runs/${runId}`, past.run, () => record);
            return { run: runId };
        },
        async startThread(worldId, title, reality = null) { const run = await startThread(worldById(worldId, paneOf()), title, reality); return run.id; },
        // The agent CLIs on this computer (docs/agent-clis.md): only through the local host, in this pane's folder.
        agents: pageToken ? agentsClient({ windowToken: () => pageToken ?? '', folder: () => folderHeaderOf(paneOf()) }) : null,
        // A run changed, or the worlds here read differently (a page that loaded the run first names its world and units
        // then). Only a change of the worlds' names or units is told: a read that changed nothing of them tells nothing.
        onChange: fn => {
            const key = () => worlds().map(w => `${w.id}\u0000${w.name}\u0000${(w.units ?? []).map(u => `${u.uid}:${u.name ?? ''}`).join(',')}`).join('\n');
            let seen = key();
            const heard = () => { const now = key(); if (now !== seen) { seen = now; fn(); } };
            const off = onRun(() => fn());
            placesHeard.add(heard);
            return () => { off?.(); placesHeard.delete(heard); };
        },
        openWorld: worldId => openWorld(worldId),
        writable: () => worlds().some(w => !!runSinkOf(w, paneOf())),
        async suggest(from) {
            if (from.kind === 'world') {
                const w = worlds().find(x => x.id === from.worldId);
                return w ? worldSuggestions(w, { runs: await runsOfFile(runRootsOf(w, paneOf()), w.id, { fresh: true }), open: openRunId(w.id) }) : [];
            }
            const snap = await snapshot(from.runId).catch(() => null);
            return snap ? runSuggestions(snap.run, { members: membersAt(snap.members), messages: runMessages(snap.chat), live: snap.live }) : [];
        }
    };
}
/** An app that mounts once per pane (a bundled app with no file): kept alive across renders like a live editor. */
function renderMountedApp({ detail, paneId, focused, right }, app) {
    const pane = current(), route = app.pages?.length ? (pane.route ?? app.pages[0]) : null;
    // An app with a Home shows it at its home route (docs/home.md): the app's own pages are what a row or a tile opens.
    if (route === app.pages?.[0] && homeOfApp(app.id))
        return fileView(pane.filesView) ? renderFileViewIn(detail, pane, right, app.id) : (closeFileView(pane), renderAppHome({ detail, paneId, right }, app.id));
    // No app name and no route in the header (docs/wave-j.md §3): the app's own header row and the pane's ⋯ menu.
    detail.append(header(null, null));
    const body = h('div', { class: 'detail-body editor-host' });
    detail.append(body);
    // A route is part of what the pane shows: another route is another page (the pane's history keeps the way back).
    const entry = live.claim(paneId, `app:${app.id}${route ? `:${route}` : ''}`, () => {
        const node = h('div', { class: 'live-surface' }), surface = createSurface(paneId, node);
        const paneOf = () => tabs.map(t => t.panes[paneId]).find(Boolean) ?? pane;
        const routing = { route, navigate: (href, how) => navigatePage(paneId, href, how), back: () => routeBack(paneId), reveal: (region, id) => reveal(region, panelKey(`view:${paneId}`, id)), runs: runServices(paneOf), openRoute: openPage };
        // The app's own view state in this pane (a task board's view, whether it shows closed tasks): each pane keeps its
        // own, with the pane, so two panes of one app never share it.
        const stateKey = `app:${app.id}`;
        const paneState = { paneState: () => paneOf().viewerState?.[stateKey] ?? null, setPaneState: s => { const p = paneOf(); p.viewerState = { ...p.viewerState, [stateKey]: s }; persistUI(); } };
        // The app works in its pane's folder (a calendar, the contacts, a task board read and watch the files there):
        // a source rooted at that folder, its paths relative to it; at a drive's root, the drive.
        const { drive: d, cwd, folder } = placeOf(pane), here = (cwd && folderSource(folder)) || d;
        const at = { source: here, drive: d, toDrive: p => joinPath(cwd, p) };
        // `appLabel`: the app's own name in this locale, so a page's header row can tell "this page is the app" from what
        // the page names (react/pages.jsx HeaderBridge).
        const ready = Promise.resolve().then(() => app.mount(node, { catalog: app.catalog ?? null, source: here, appLabel: app.name, surface, services: { confirm: confirmDialog, prompt: promptDialog, toast, log: m => logEvent(m), clock: windowClock.forPane(paneId) }, toast, log: m => logEvent(m), ...paneHost(paneId, at), ...routing, ...paneState }));
        ready.catch(e => node.replaceChildren(appFailure(app, e)));
        return { node, ready, data: { surface }, dispose: () => { void ready.then(d => typeof d === 'function' && d(), () => { }); } };
    });
    placeLive(body, entry.node);
    dropEarly(detail);
    entry.data.surface.attach(`view:${paneId}`, !!focused);
    // The page's own header row (title, where it is, its tools) takes the room the head has; it sheds its own tools into
    // its own menu (react/pages.jsx HeaderBridge), so the head never hides it whole.
    if (route || app.fullHeader) {
        entry.data.surface.header.classList.add('page-head-slot');
        detail.querySelector('.detail-head .toolbar')?.before(entry.data.surface.header);
    }
    else
        detail.querySelector('.detail-head .toolbar')?.prepend(entry.data.surface.header);
    placeMark(detail, entry.data.surface.mark);
}
/** Render one pane: its app (a shell view renders with the shell; a mounted app stays alive), plus what the app contributes. */
async function renderPane(context) {
    // The view's own left tabs (sideRail) are the ones it contributes in this pass: a pane that shows another view now
    // takes the last one's away.
    const owner = `view:${context.paneId}`, before = railPass.get(owner) ?? new Set(), now = new Set();
    railPass.set(owner, now);
    try {
        return await renderPaneView(context);
    }
    finally {
        if (railPass.get(owner) === now)
            for (const id of before)
                if (!now.has(id)) {
                    railDraws.delete(panelKey(owner, id));
                    panels.withdraw(owner, id);
                }
    }
}
/** A pane whose kind names no app of this workbench (a layout saved under an app that is gone, or no bundle built). */
function noSuchApp(context, pane) {
    context.detail.append(header(pane.kind, l10n('workbench.ui.not-available', 'Not available')), h('div', { class: 'detail-body' }, notice(l10n('workbench.ui.no-app-called-kind-in-this', 'No app called {kind} in this workbench (commandagi\'s apps need pnpm workbench:bundle)', { kind: pane.kind }), 'error')));
}
async function renderPaneView(context) {
    const pane = current();
    if (pane.opening)
        return renderOpening(context, pane);
    if (pane.kind === 'untitled')
        return renderUntitled(context);
    const app = appRegistry.get(pane.kind);
    // A folder first: its listing's error and its recorded runs are the shell's to draw, whatever the browser is.
    if (pane.kind === FILE_BROWSER && pane.at)
        return renderFolder(context, app);
    if (!app)
        return noSuchApp(context, pane);
    for (const p of app.contributes?.panels ?? [])
            panels.contribute(`view:${context.paneId}`, p);
    return app.render ? app.render(context) : renderMountedApp(context, app);
}
/**
 * Where recent files are written (recents.js): the user level takes every open (this computer's `~/.commandagi`, this
 * browser's own `.commandagi/` on the hosted site), and the signed-in account's level what follows the account: cloud
 * files and paired hosts (everything, on the hosted site).
 */
function recentLevelDefs() {
    const defs = [], own = ownAccount();
    if (own?.source?.write)
        defs.push({ realization: `cloud/${own.account}`, where: l10n('workbench.ui.value-s-files-on-the-platform', '{value}\'s files on the platform (recents.json)', { value: cloud.names?.[own.account] ?? own.account }), ...sourceLevel(own.source, '.commandagi/recents.json'), accepts: hostInfo ? e => e.source.startsWith('cloud://') || (e.source.startsWith('local://') && !e.source.startsWith(`local://${hostInfo.hostId}/`)) : () => true });
    if (userSource?.write && (hostInfo || !own?.source?.write))
        defs.push({ realization: 'user', where: hostInfo ? `${hostInfo.dirs?.user ?? '~/.commandagi'}/recents.json` : l10n('workbench.ui.this-browser-s-own-folder-recents', 'This browser\'s own folder (recents.json)'), ...sourceLevel(userSource) });
    return defs;
}
/** A file was opened (or moved to): the recents.json of the levels that take it (recents.js). Not files picked from a dialog: they are gone with it. */
function rememberFile(sourceId, path) { if (!sourceId.startsWith('picked://'))
    noteRecent({ scope: sourceId, source: sourceId, path }); }
/** A drive as recents name it: its address. */
const scopeOf = source => source.id;
/** Split ids are unique across every tab (a tab dragged onto a pane brings its splits along). */
function nextSplitId() { const used = new Set(tabs.flatMap(t => splitIds(t.root))); let id; do
    id = 's' + paneSeq++;
while (used.has(id)); return id; }
const splitIds = n => n.kind === 'leaf' ? [] : [n.id, ...splitIds(n.children[0]), ...splitIds(n.children[1])];
/** Set by render(): the pane rectangles on screen (percent of the pane area) — what a drag can drop onto. */
let shownPanes = [];
/**
 * A drag onto the pane area (after jterm's Workspace): a preview shows where the drop lands — the half of the target
 * a split gives it, or the whole target for a swap. Releasing over a target drops; Escape, pointercancel or a
 * release outside every pane ends the drag with nothing changed. `slop` px of travel before it starts (clicks and
 * double-clicks are not drags).
 */
function dragOntoPanes(e, { dragged = null, allowCenter = true, slop = 4, onStart = () => { }, onEnd = () => { }, drop }) {
    const area = document.querySelector('.pane-area');
    if (!area)
        return;
    const x0 = e.clientX, y0 = e.clientY, id = e.pointerId;
    let started = false, target = null, preview = null;
    const move = ev => {
        if (ev.pointerId !== id)
            return;
        if (!started) {
            if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < slop)
                return;
            started = true;
            document.body.classList.add('pane-dragging');
            preview = h('div', { class: 'drop-preview', hidden: true });
            area.append(preview);
            onStart();
        }
        ev.preventDefault();
        const box = area.getBoundingClientRect();
        target = dropTarget(shownPanes, { x: (ev.clientX - box.left) / box.width * 100, y: (ev.clientY - box.top) / box.height * 100 }, dragged, allowCenter);
        preview.hidden = !target;
        if (target) {
            const r = previewRect(shownPanes.find(p => p.paneId === target.paneId).rect, target.side);
            Object.assign(preview.style, { left: r.left + '%', top: r.top + '%', width: r.width + '%', height: r.height + '%' });
            preview.dataset.side = target.side;
        }
    };
    const end = commit => ev => {
        if (ev.type === 'keydown') {
            if (ev.key !== 'Escape')
                return;
            ev.preventDefault();
            ev.stopPropagation();
        }
        else if (ev.pointerId !== id)
            return;
        removeEventListener('pointermove', move, true);
        removeEventListener('pointerup', up, true);
        removeEventListener('pointercancel', cancel, true);
        removeEventListener('keydown', cancel, true);
        preview?.remove();
        document.body.classList.remove('pane-dragging');
        if (!started)
            return;
        // The release that ends a drag is not also a click on whatever is under it.
        const swallow = c => { c.stopPropagation(); c.preventDefault(); };
        addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => removeEventListener('click', swallow, true));
        onEnd();
        if (commit && target)
            drop(target);
    };
    const up = end(true), cancel = end(false);
    addEventListener('pointermove', move, true);
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', cancel, true);
    addEventListener('keydown', cancel, true);
}
/** Drop a pane: an edge splits the target on that side, the centre swaps the two (core/panes.js movePane). */
function dropPane(paneId, { paneId: targetId, side }) {
    const tab = activeTab();
    tab.root = movePane(tab.root, paneId, targetId, side, nextSplitId);
    tab.focus = paneId;
    render();
}
/** Drop a whole tab onto a pane edge of the active tab (as jterm): its tree is grafted beside that pane, the tab closes. */
function dropTab(fromId, { paneId: targetId, side }) {
    const tab = activeTab(), from = tabs.find(t => t.id === fromId);
    if (!from || from === tab || !tab.panes[targetId])
        return;
    tab.root = graftTree(tab.root, targetId, side, from.root, nextSplitId);
    Object.assign(tab.panes, from.panes);
    tab.focus = from.focus;
    delete tab.zoom;
    tabs = tabs.filter(t => t !== from);
    render();
}
/** Mouse/pen press on a background tab of the title bar: dragged over the panes it merges in as a split (edges only). */
function tabDragGesture(e, id) {
    if (e.button !== 0 || e.pointerType === 'touch' || id === activeId || isPhone() || e.target.closest('.tab-close'))
        return;
    dragOntoPanes(e, { allowCenter: false, slop: 6, drop: target => dropTab(id, target) });
}
/**
 * A pane's header row is not a control. Mouse: press and drag rearranges panes; right-click opens the pane menu;
 * double-click zooms. Touch: a long-press opens the pane menu, and moving on from that long-press drags the pane
 * instead (the menu closes). Controls in the row (buttons, fields) keep their own presses. `draggable` is false when
 * the pane is shown alone (zoomed, phone): there is nothing on screen to drop onto.
 */
function paneHeaderGestures(el, paneId, draggable) {
    const onRow = e => e.target.closest?.('.detail-row') && !e.target.closest('input, select, textarea');
    const onControl = e => e.target.closest('button, a, input, select, textarea, [role=button]');
    const drag = (e, slop) => dragOntoPanes(e, { dragged: paneId, slop, onStart: () => { document.querySelectorAll('.menu').forEach(m => m.remove()); el.classList.add('drag-source'); }, onEnd: () => el.classList.remove('drag-source'), drop: target => dropPane(paneId, target) });
    el.addEventListener('contextmenu', e => { if (!onRow(e))
        return; e.preventDefault(); paneMenu(paneId, e.clientX, e.clientY); });
    el.addEventListener('dblclick', e => { if (onRow(e) && !e.target.closest('button') && !isPhone())
        toggleZoom(paneId); });
    let hold = null, x = 0, y = 0, fired = false;
    const cancel = () => { clearTimeout(hold); hold = null; };
    el.addEventListener('pointerdown', e => {
        if (!onRow(e) || e.button !== 0)
            return;
        if (e.pointerType === 'mouse') {
            if (draggable && !onControl(e))
                drag(e, 4);
            return;
        }
        fired = false;
        x = e.clientX;
        y = e.clientY;
        const pointerId = e.pointerId;
        hold = setTimeout(() => { hold = null; fired = true; paneMenu(paneId, x, y); if (draggable)
            drag({ clientX: x, clientY: y, pointerId }, 10); }, 500);
    });
    el.addEventListener('pointermove', e => { if (hold && Math.hypot(e.clientX - x, e.clientY - y) > 10)
        cancel(); });
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointercancel', cancel);
    // The press that opened the menu must not also click the header button under the finger.
    el.addEventListener('click', e => { if (fired) {
        fired = false;
        e.stopPropagation();
        e.preventDefault();
    } }, true);
}
/** Lay the active tab's panes out as absolute rectangles and render each view into its own box.
 * Only the focused pane writes the dock's list; the others render their list into a detached node. */
let refocusKept = null;
/** The left dock's painter while the shell is drawn: the rail's tabs follow focus and the git answers through it. */
let paintLeftDock = null;
/**
 * A redraw waits while a person presses something that clicks (a button, a tab, a tile). Drawn between the press and
 * the release, the element under the pointer is a new one and the browser sends no click: the press did nothing (a
 * busy machine drew a network answer under it: tests/workbench/browser_relay.mjs at CPU throttle 6). The draw runs once
 * the click is handled, when the press moves into a drag or the window loses it, or after PRESS_HOLD_MS that the page
 * was free to count: counted in short steps, a page that a long task holds for seconds (a busy machine) does not count
 * that time (one second of wall time lost the press 1 time in 3 at CPU throttle 6, five seconds 1 time in 7).
 */
const PRESS_HOLD_MS = 5000, PRESS_STEP_MS = 250, CLICKS = 'button, a[href], [role=button], [role=tab], [role=menuitem], summary, label';
let pressHeld = null;
function releasePress() {
    const held = pressHeld;
    if (!held)
        return;
    pressHeld = null;
    clearTimeout(held.timer);
    if (held.waiting.length)
        void render().then(() => { for (const done of held.waiting)
            done(); });
}
addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary || !(e.target instanceof Element) || !e.target.closest(CLICKS) || !e.target.closest('#app'))
        return;
    releasePress();
    const held = pressHeld = { x: e.clientX, y: e.clientY, waiting: [], steps: 0, timer: 0 };
    const step = () => { if (pressHeld !== held)
        return; if (++held.steps * PRESS_STEP_MS >= PRESS_HOLD_MS)
        releasePress();
    else
        held.timer = setTimeout(step, PRESS_STEP_MS); };
    held.timer = setTimeout(step, PRESS_STEP_MS);
}, true);
addEventListener('pointermove', e => { if (pressHeld && Math.hypot(e.clientX - pressHeld.x, e.clientY - pressHeld.y) > 4)
    releasePress(); }, true);
// The click comes after the release, in the same task: the draw waits for the next one.
for (const type of ['pointerup', 'pointercancel', 'blur', 'contextmenu', 'dragstart'])
    addEventListener(type, e => { if (pressHeld && (type !== 'blur' || e.target === window))
        setTimeout(releasePress, 0); }, true);
let scrollKept = null;
async function render() {
    // A load that finishes after its page closed (a model, a file) has nothing to draw into.
    if (!booted || typeof document === 'undefined')
        return;
    if (pressHeld)
        return new Promise(done => pressHeld.waiting.push(done));
    drewLoading = stripLoading = false;
    // Developer mode shows the code affordances the React editors draw (`</>` beside a title; style.css).
    document.documentElement.classList.toggle('developer-mode', developerMode());
    // A redraw takes the panes out of the page for a moment, and that drops the focus and the caret in them.
    // A redraw that a newer one replaces returns before it puts the focus back, and the newer one starts with the focus
    // already dropped: the focus kept by the first is held until a redraw completes.
    const taken = keepFocus();
    if (!taken.empty)
        refocusKept = taken;
    // Scroll positions come back after the redraw (scroll-keep.js). A redraw a newer one replaces keeps what the first recorded.
    scrollKept = keepScroll(app) ?? scrollKept;
    const context = shell(), seq = context.seq, tab = activeTab(), all = paneLayout(tab.root), focusedAtStart = tab.focus;
    live.begin();
    // One pane shown alone: the zoomed one, or on a phone the focused one (no side-by-side splits there).
    if (tab.zoom && !tab.panes[tab.zoom])
        delete tab.zoom;
    soloPane = all.panes.length > 1 ? (cinema.on ? tab.focus : tab.zoom ?? (isPhone() ? tab.focus : null)) : null;
    const { panes, dividers } = soloPane ? { panes: [{ paneId: soloPane, rect: { left: 0, top: 0, width: 100, height: 100 } }], dividers: [] } : all, multi = panes.length > 1, singlePane = !isPhone() && all.panes.length <= 1;
    const area = context.detail;
    area.classList.add('pane-area');
    area.classList.toggle('single-pane', singlePane);
    area.dataset.singlePane = String(singlePane);
    shownPanes = panes;
    const place = (el, r) => Object.assign(el.style, { left: r.left + '%', top: r.top + '%', width: r.width + '%', height: r.height + '%' });
    for (const { paneId, rect } of panes) {
        const el = h('section', { class: 'detail pane' + (singlePane ? ' single-pane' : '') + (multi && paneId === tab.focus ? ' focused' : ''), 'data-pane': paneId, 'data-single-pane': String(singlePane), 'data-kind': isBlank(tab.panes[paneId]) ? 'new' : tab.panes[paneId]?.kind });
        place(el, rect);
        paneHeaderGestures(el, paneId, multi);
        // Focus follows the pointer before any handler inside the pane runs, so handlers act on their own pane.
        // The most recently interacted-with pane has focus: pointer, keyboard focus and scrolling all count, and the
        // focused pane decides what the docks show (its panels).
        const interact = () => { if (tab.focus !== paneId) {
            focusFrom ??= tab.focus;
            tab.focus = paneId;
            area.querySelectorAll('.pane').forEach(p => p.classList.toggle('focused', p === el));
        } };
        el.addEventListener('pointerdown', interact, true);
        el.addEventListener('wheel', () => { interact(); settleFocus(); }, { capture: true, passive: true });
        el.addEventListener('focusin', () => { interact(); settleFocus(); });
        area.append(el);
        earlyFrame(el, paneId, tab.panes[paneId]);
    }
    for (const d of dividers) {
        const line = h('div', { class: 'pane-divider ' + d.axis, role: 'separator', 'aria-label': l10n('workbench.ui.resize-panes', 'Resize panes') });
        const r = d.rect, at = d.axis === 'x' ? { left: r.left + r.width * d.ratio + '%', top: r.top + '%', height: r.height + '%' } : { top: r.top + r.height * d.ratio + '%', left: r.left + '%', width: r.width + '%' };
        Object.assign(line.style, at);
        line.addEventListener('pointerdown', e => { e.preventDefault(); line.setPointerCapture(e.pointerId); line.classList.add('dragging'); const box = area.getBoundingClientRect(); const move = ev => { const ratio = d.axis === 'x' ? ((ev.clientX - box.left) / box.width * 100 - r.left) / r.width : ((ev.clientY - box.top) / box.height * 100 - r.top) / r.height; tab.root = setRatio(tab.root, d.id, ratio); const next = paneLayout(tab.root); for (const p of next.panes)
            place(area.querySelector(`[data-pane="${p.paneId}"]`), p.rect); const nd = next.dividers.find(x => x.id === d.id); if (d.axis === 'x')
            line.style.left = nd.rect.left + nd.rect.width * nd.ratio + '%';
        else
            line.style.top = nd.rect.top + nd.rect.height * nd.ratio + '%'; }; const up = () => { line.removeEventListener('pointermove', move); line.removeEventListener('pointerup', up); persistUI(); render(); }; line.addEventListener('pointermove', move); line.addEventListener('pointerup', up); });
        area.append(line);
    }
    // Every pane on screen writes its details: the focused pane into the dock, the others into their own boxes, kept
    // for when focus moves to them (refocus). The panel registry shows the focused pane's contributions.
    const docks = new Map();
    panels.focus(focusOwners(tab, tab.focus));
    const order = [...panes].sort((a, b) => (b.paneId === tab.focus) - (a.paneId === tab.focus));
    for (const { paneId } of order) {
        if (seq !== renderSeq)
            return;
        const el = area.querySelector(`[data-pane="${paneId}"]`);
        renderingPane = tab.panes[paneId];
        try {
            const focused = paneId === tab.focus, own = focused ? { right: context.right } : { right: h('div', { class: 'details-host' }) };
            if (!focused)
                docks.set(paneId, own);
            await renderPane({ ...context, paneId, focused, right: own.right, detail: el });
            if (seq === renderSeq) {
                dropEarly(el);
                const kept = live.get(paneId);
                if (kept && tab.panes[paneId])
                    shownAs.set(paneId, shownKey(tab.panes[paneId], kept));
                else
                    shownAs.delete(paneId);
            }
            // Its op panels stay open across renders (op-panel.js): over what the pane drew.
            attachOpPanels(paneId, el);
            // Universal Annotations: keep header toggle badge & active overlay/rail synced with the pane.
            syncPaneAnnotations(paneId, el, tab.panes[paneId]);
        }
        catch (e) {
            dropEarly(el);
            shownAs.delete(paneId);
            el.append(h('div', { class: 'detail-body' }, errorNotice(e, e.message, 'error')));
            console.error(e);
        }
        finally {
            if (seq === renderSeq)
                renderingPane = null;
        }
    }
    if (seq !== renderSeq)
        return;
    if (isPhone())
        ensurePhoneBar(area.querySelector(`[data-pane="${tab.focus}"]`));
    // Live surfaces outlive renders only while their pane shows them (live.js); so do op panels.
    live.sweep(pid => tabs.some(t => t.panes[pid]), panes.map(p => p.paneId));
    annotationsMgr?.sweep(tabs.flatMap(t => Object.keys(t.panes)));
    // A surface no pane on screen showed this time (its tab is in the background) waits out of the page.
    unparkLive();
    keepOpPanels(tabs.flatMap(t => Object.keys(t.panes)));
    // Contributed panels live as long as their owner is on screen: the file or view in each pane shown.
    panels.retain(panes.flatMap(p => focusOwners(tab, p.paneId)));
    paneDocks = { seq, tab, docks, right: context.right };
    drawing = null;
    // The draw is over: the right dock lists Details by what the focused pane wrote (detailsQuiet).
    rightRegion?.paint();
    annotationsMgr?.refreshDock?.();
    windowClock.focus(tab.focus);
    syncFocus();
    const refocusAfter = refocusKept;
    refocusKept = null;
    refocusAfter?.();
    const scrollAfter = scrollKept;
    scrollKept = null;
    if (scrollAfter) {
        scrollAfter(app);
        // Content that fills in on the next frame lands before the frame is painted.
        requestAnimationFrame(() => scrollAfter(app));
    }
    // Focus moved while the panes were drawn (refocus waited): the docks follow it now, as for any focus move.
    if (tab.focus !== focusedAtStart && activeTab() === tab)
        return void refocus(focusedAtStart);
    // Cinema never outlives the focused pane's claim (it closed, or focus moved): drop it and show the chrome again.
    if (cinema.settle(tab.focus))
        render();
}
/** Whose panels a pane contributes: its view, and the file it shows. */
function focusOwners(tab, pid) { const p = tab.panes[pid]; return p ? [`view:${pid}`, ...(p.kind === 'files' && p.selected ? [fileOwner(placeOf(p).drive?.id ?? homeDrive(), p.selected)] : [])] : []; }
/**
 * Focus moved from pane `from` to the tab's focused pane without anything else changing (a press, keyboard focus or a
 * scroll in another pane; a focus command). Only what follows focus is updated, nothing is drawn again (docs/regions.md):
 * the pane's focus mark, the tab's title and the details — every pane on screen wrote its own when the
 * shell last rendered, so they are moved between the docks and the panes' boxes — the panels the registry lists (the
 * focused pane's), a live surface's waiting reveal, the marks in the sidebar and the explorer, and, in another folder,
 * the regions that show the place (redrawPlaceRegions). A render of the whole
 * window here repainted every pane: a world's 3D view went blank for a frame, an editor re-attached.
 * When the last render did not finish, or showed another tab or a single pane (zoom, cinema, a phone), it renders.
 */
function refocus(from) {
    const tab = activeTab(), to = tab.focus, kept = paneDocks;
    if (from === to)
        return;
    keepTreeScroll(tab.panes[from]);
    // The time bar shows the focused pane's time (clock.js).
    windowClock.focus(to);
    // A press while the panes are still drawn (a dashboard's first draw): that draw gives the docks to the pane focused
    // now when it ends. Drawing the window again here took every pane out of the page.
    if (drawing === renderSeq && kept?.seq !== renderSeq)
        return;
    if (!kept || kept.seq !== renderSeq || kept.tab !== tab || soloPane || !kept.docks.has(to) || !document.querySelector(`.pane-area > .pane[data-pane="${from}"]`))
        return void render();
    // The pane that had focus keeps what it wrote (not the shell's placeholders); the one that has it now gives its own.
    const held = h('div');
    held.append(...kept.right.childNodes);
    kept.docks.set(from, { right: held });
    const next = kept.docks.get(to);
    kept.docks.delete(to);
    kept.right.replaceChildren(...next.right.childNodes);
    rightRegion?.paint();
    annotationsMgr?.refreshDock?.();
    const pane = tab.panes[to];
    for (const el of document.querySelectorAll('.pane-area > .pane'))
        el.classList.toggle('focused', el.dataset.pane === to);
    panels.focus(focusOwners(tab, to));
    paintLeftDock?.();
    for (const [pid, f] of [[from, false], [to, true]])
        live.get(pid)?.data?.surface?.focus?.(f);
    // The tab's glyph and title follow its focused pane.
    const strip = document.querySelector('.strip .tab.active');
    if (strip) {
        strip.querySelector('.tab-glyph')?.replaceChildren(tabGlyph(pane));
        const label = strip.querySelector('.tab-label');
        if (label)
            label.textContent = tabTitle(tab);
        strip.title = tabTitle(tab);
    }
    navSelect?.();
    const file = pane.kind === 'files' ? pane.selected : null;
    for (const row of document.querySelectorAll('.explorer .nav-item:not(.dir)'))
        row.classList.toggle('selected', !!file && row.title === file);
    if (cinema.settle(to))
        return void render();
    // Focus moved into another folder: its settings and its drive's pins follow focus (syncFocus), and only the regions
    // that show the place draw again. A render of the whole window here blanked every pane of a dashboard whose panes
    // are in different folders (owner, 2026-10-23).
    const was = tab.panes[from];
    if (!was)
        return void render();
    const there = placeOf(pane), folderMoved = placeOf(was).folder !== there.folder;
    // The explorer is the pane's own too: its open folders and scroll come back when focus does.
    if (folderMoved || openKey(was) !== openKey(pane)) {
        const driveMoved = folderMoved && there.drive?.id !== focusedDrive;
        if (folderMoved)
            syncFocus();
        redrawPlaceRegions?.(driveMoved);
    }
    persistUI();
}
/**
 * Commands (client/commands.js): the palette and the MCP screen tools run the same handlers. What only the shell
 * knows arrives here as plain functions; the command names, gates and palette UI live in their own modules.
 */
const focusedPane = () => activeTab().panes[activeTab().focus];
function toggleRegion(which) {
    if (isPhone())
        drawer = drawer === which ? null : which;
    else if (which === 'left')
        dock.collapsed = !dock.collapsed;
    else
        right.collapsed = !right.collapsed;
    persistUI();
    render();
}
/**
 * Open a file (the palette's, an agent's open_file): `path` is an address, a path relative to the folder the focused
 * pane is in (lookScope), or on this computer an absolute path inside the home folder (a file of the home drive).
 */
async function openFileCommand({ path, split }) {
    if (typeof path !== 'string' || !path)
        throw Error(l10n('workbench.ui.no-file-path-here', 'No file {path} here ({name})', { path, name: '' }));
    const look = lookScope(), home = hostInfo?.home?.replace(/\/+$/, ''), homeSource = sources[hostDrive()];
    const absolute = home && homeSource && (path === home || path.startsWith(home + '/'));
    const at = isAddress(path) ? locate(path) : null;
    const source = at ? at.source : absolute ? homeSource : look.drive, drivePath = at ? at.path : absolute ? cleanPath(path.slice(home.length + 1)) : (() => { try {
        return look.root ? joinPath(look.root, path) : cleanPath(path);
    }
    catch {
        return null;
    } })();
    // Listed now, not from a cache: an agent asks to open a file it has just written.
    if (source)
        source.index = null;
    if (!source || drivePath === null || !(await source.list(parentOf(drivePath)).catch(() => [])).some(e => e.path === drivePath && e.kind !== 'directory'))
        throw Error(l10n('workbench.ui.no-file-path-here', 'No file {path} here ({name})', { path, name: absolute ? '~' : `${look.drive?.name ?? ''}${look.root ? ' / ' + look.root : ''}` }));
    if (isDashboardPath(drivePath)) {
        await openDashboardFile(drivePath, source);
        return l10n('workbench.ui.opened-dashboard-path', 'Opened dashboard {path}', { path });
    }
    if (opensAsWorld(drivePath)) {
        openWorld(address(source.id, drivePath));
        return l10n('workbench.ui.opened-world-path', 'Opened world {path}', { path });
    }
    if (DESIGN_FILE.test(drivePath) && !split) {
        await openDesignFile(drivePath, () => { }, { source });
        return l10n('workbench.ui.opened-path-value', 'Opened {path}{value}', { path, value: '' });
    }
    const tab = activeTab();
    if (split)
        splitCurrent(tab.focus, split === 'down' ? 'y' : 'x');
    replacePane(tab.panes[tab.focus], { kind: 'files', source: source.id, cwd: parentOf(drivePath), selected: drivePath });
    await render();
    return l10n('workbench.ui.opened-path-value', 'Opened {path}{value}', { path, value: split ? l10n('workbench.ui.in-a-new-pane-to-the', ' in a new pane to the {value}', { value: split === 'down' ? l10n('workbench.ui.bottom', 'Bottom') : l10n('workbench.ui.right', 'Right') }) : '' });
}
/** A world of a pane's place named by `id`: its address, or a ref from the pane's folder (never its name). */
function worldNamed(id, pane = focusedPane()) {
    const ws = worldsHere(pane), at = typeof id === 'string' ? refIn(placeOf(pane).folder, id) : null;
    return ws.find(w => w.id === id) ?? ws.find(w => w.id === at) ?? null;
}
async function showWorldCommand({ id, unit }) {
    const world = worldNamed(id);
    if (!world)
        throw Error(l10n('workbench.ui.world-id-is-not-where-the-focused-pane-is', 'World {id} is not where the focused pane is ({join})', { id, join: worldsHere(focusedPane()).map(w => w.id).join(', ') }));
    id = world.id;
    if (unit && !world.units.some(u => u.uid === unit))
        throw Error(l10n('workbench.ui.world-id-has-no-unit-unit', 'World {id} has no unit {unit}', { id, unit }));
    openWorld(id);
    if (unit) {
        current().selected = unit;
        revealState('right');
    }
    await render();
    return l10n('workbench.ui.showing-name-value', 'Showing {name}{value}', { name: world.name, value: unit ? l10n('workbench.ui.unit-selected', ', {unit} selected', { unit }) : '' });
}
/**
 * The photo selected in the focused files pane made a jointed 3D document (backend.js articulate: image to 3D, joints
 * kept only when their sweeps pass, the mesh cut into the parts). The files are written beside the photo, and the
 * document is selected. What the pass says (the joints, the fit of its boxes) is the toast.
 */
let backendClient;
const backend = () => backendClient ??= createBackendClient();
async function articulatePhoto() {
    const p = focusedPane(), at = p?.kind === 'files' ? p.selected : null, { drive: d } = placeOf(p);
    if (!at || !/\.(jpe?g|png|webp)$/i.test(at))
        throw Error(l10n('workbench.ui.select-a-photo-in-the-files-pane', 'Select a photo (.jpg, .png or .webp) in the files pane'));
    if (!d?.write)
        throw Error(l10n('workbench.ui.addr-cannot-be-written-here', '{addr} cannot be written here', { addr: parentOf(at) || '.' }));
    toast(l10n('workbench.ui.making-jointed-parts-of-name', 'Making jointed parts of {name}: image to 3D, the joints and a sweep of each…', { name: nameOf(at) }));
    const out = await backend().articulate({ bytes: (await d.read(at)).bytes, name: nameOf(at) });
    const dir = parentOf(at), inDir = rel => (dir ? `${dir}/${rel}` : rel);
    for (const [rel, bytes] of Object.entries(out.files)) {
        const now = await d.read(inDir(rel)).catch(() => null);
        await d.write(inDir(rel), bytes, { expect: now ? now.version ?? null : null });
    }
    places.forget(address(d.id, inDir(out.document)));
    replacePane(activeTab().panes[activeTab().focus], { kind: 'files', source: d.id, cwd: dir, selected: inDir(out.document) });
    await render();
    const joints = out.works.length ? out.works.join(', ') : l10n('workbench.ui.none', 'None');
    const moved = Object.keys(out.search?.changed ?? {});
    if (moved.length)
        toast(l10n('workbench.ui.fit-search-moved-joints', 'The fit search moved {joints} to fit the mesh: before and after are in the file\'s header', { joints: moved.join(', ') }));
    return toast(out.fit.flags.length
        ? l10n('workbench.ui.jointed-name-joints-fit-flags', '{name}: joints {joints}; {count} fit problems, in the file\'s header', { name: out.document, joints, count: out.fit.flags.length })
        : l10n('workbench.ui.jointed-name-joints', '{name}: joints {joints}; the boxes fit the mesh', { name: out.document, joints }));
}
/** What every pane shows and where it is (its drive and folder, by address), for the palette's list and agents (list_panes). */
const listPanes = () => tabs.map(t => ({ tab: t.id, active: t.id === activeId, title: tabTitle(t), panes: paneIds(t.root).map(pid => { const p = t.panes[pid], { drive: d, folder } = placeOf(p); return { pane: pid, focused: t.focus === pid, shows: p.kind, drive: d?.id ?? null, folder, ...(p.kind === 'world' ? { world: p.world, selected: p.selected ?? null } : {}), ...(p.selected && p.kind === 'files' ? { file: p.selected } : {}), ...(p.kind === 'untitled' ? { document: p.untitled.name, editor: p.untitled.editor } : {}) }; }) }));
const commandContext = () => { const p = focusedPane(); return { panes: paneIds(activeTab().root).length, file: p?.kind === 'files' && p.selected ? p.selected : null, phone: isPhone() }; };
const commands = shellCommands({
    search: () => openSearchSheet(), graph: () => openGraphSheet(), apps: () => reveal('left', 'apps'), connections: () => openConnections(), openEvents: () => openEventsFile(), addWorld: () => addWorld(), simulateHere: () => simulateHere(), importWorld: importWorldFile, context: commandContext, newTab: () => newTab(), split: axis => splitCurrent(activeTab().focus, axis), closePane: () => closePaneIn(activeTab().focus), toggleZoom: () => toggleZoom(activeTab().focus), toggleRegion,
    closeTab: () => closeTab(activeId), cycleTab, goToTab: n => { if (tabPlace !== 'titlebar')
        return; activeId = (n === 9 ? tabs.at(-1) : tabs[n - 1] ?? tabs.at(-1)).id; render(); },
    focusPane: dir => { const tab = activeTab(); focusPane(neighbour(tab.root, tab.focus, dir)); }, toggleCinema: () => toggleCinema(), annotate: () => void togglePaneAnnotations(activeTab().focus),
    palette: () => showPalette('commands'), openKeybindings: () => show('keybindings'),
    openSettings: section => openSettings(section), themes, currentTheme, setTheme, show: kind => show(kind),
    worlds: () => worldsHere(focusedPane()), showWorld: showWorldCommand, articulatePhoto: () => articulatePhoto(), cameraCommand, replayTracks, openFile: openFileCommand, listPanes, declaredOperations: declaredOperationCommands,
    editorsFor: path => editorsFor(path), openWith: id => { openWith(focusedPane(), id); render(); },
    quickOpen: () => showPalette('files'),
    newDashboard: args => newDashboardFromTemplate(args), saveDashboard: args => saveTabAsDashboard(args), dashboardDefaults: () => ({ name: activeTab().dashboard ?? tabTitle(activeTab()) }),
    // A command id is a dotted slug: a template is `dashboard.open.<file name>`, the nearest on the search path first;
    // a farther one with the same file name is `<file name>-2`, `-3` … (its address is in the keywords).
    // The templates read so far (the palette asks for them all when it opens: showPalette); a command looked up by id
    // elsewhere (an op panel's keys) does not read the catalog.
    // i18n-ignore: command titles are shown through commandTitle (workbench.command.dashboard.open)
    dashboardCommands: () => { const seen = new Map(); return Object.values(here(focusedPane()).dashboards).map(t => { const n = (seen.get(t.id) ?? 0) + 1; seen.set(t.id, n); return { t, slug: n > 1 ? `${t.id}-${n}` : t.id }; }).filter(({ slug }) => /^[a-z0-9][a-z0-9_-]*$/.test(slug)).map(({ t, slug }) => ({ id: `dashboard.open.${slug}`, title: l10n('workbench.ui.new-dashboard-name-2', 'New dashboard {name}', { name: t.name }), titleKey: 'dashboard.open', titlePattern: 'New dashboard {name}', titleValues: { name: t.name }, category: 'dashboard', keywords: `${t.id} ${t.address} ${t.description ?? ''} template`, run: () => act(() => startDashboard(t))() })); },
    appCommands
});
configureWebSearch({ token: () => pageToken ?? null, hosted: () => !!site });
configureKeybindings({ commands, header, render: () => render(), toast, mac, current, context: () => keyContext(null),
    // what a `when` clause's keys take, for the shortcuts app's completion
    values: () => ({ paneKind: [...new Set(['files', 'world', 'devices', 'simulator', 'empty', ...appRegistry.list().map(a => a.id)])], editor: editorRegistry.all().map(e => e.id), world: worldsHere(focusedPane()).map(w => w.id), fileExt: [...new Set(editorRegistry.all().flatMap(e => e.extensions))].sort() }) });
/** The time bar's clock from the palette and keys (the focused pane's, and the panes of the bar's scope): play/pause, live, step. */
// i18n-ignore: command titles are shown through commandTitle (workbench.command.<id>)
const timeCommands = [
    { id: 'time.toggle', title: 'Time: play or pause the focused pane\'s time', category: 'time', keywords: 'timeline scrub pause resume progress bar', keys: ['Mod+Alt+P'], run: () => windowClock.toggle() },
    { id: 'time.live', title: 'Time: jump to live (the newest moment)', category: 'time', keywords: 'timeline end latest', keys: ['Mod+Alt+L'], run: () => windowClock.goLive() },
    { id: 'time.back', title: 'Time: step back 5 seconds', category: 'time', keywords: 'timeline rewind scrub', keys: ['Mod+Alt+,'], run: () => windowClock.step(-5000) },
    { id: 'time.forward', title: 'Time: step forward 5 seconds', category: 'time', keywords: 'timeline scrub', keys: ['Mod+Alt+.'], run: () => windowClock.step(5000) }
];
/**
 * Dashboards (domain/world/dashboards.js). A dashboard file restores a tab — its split panes, what each shows, and the
 * left and right tabs it brings; a template asks for its parameters first. The tab opens as a new tab, or in place
 * of a lone empty pane (the new-tab state), so a dashboard never leaves a blank tab behind.
 */
const leftTabs = () => ['git', ...SHELL_LEFT_TABS];
function applyRegions(r = {}) {
    if (r.left) {
        // A dashboard names a pane's own left tab by its id alone (`#company`, as the right dock's `#annotations`): kept as
        // wanted until the pane contributes it (paintLeft).
        const tab = leftTabs().includes(r.left.tab) || /^(file:|#)/.test(r.left.tab ?? '') ? r.left.tab : dock.tab;
        dock = { tab, width: Number.isFinite(r.left.width) ? clampDockSize(r.left.width, DOCKS.left) : dock.width, collapsed: r.left.collapsed ?? false, folds: dock.folds };
    }
    if (r.right)
        right = { tab: r.right.tab ?? right.tab, width: Number.isFinite(r.right.width) ? clampDockSize(r.right.width, DOCKS.right) : right.width, collapsed: r.right.collapsed ?? false };
    if (isPhone())
        drawer = null;
}
/**
 * Open an instantiated dashboard (no parameters left) as a tab, at the place `at` (lookScope: a drive and the folder
 * its paths are relative to). A dashboard's panes name files and folders relative to it, and a world pane its world by
 * a ref read from there; the tab's panes are there.
 */
async function openDashboard(dashboard, { at = lookScope(), title = null, file = null } = {}) {
    const drive = at.drive, root = at.root ?? '';
    // A repeating pane is one pane per live stream (dashboards.js expandRepeats): a dashboard that watches what is
    // running says so once, and the tab grows with it.
    if (Object.values(dashboard.panes ?? {}).some(p => p.repeat))
        dashboard = expandRepeats(dashboard, liveItems(await liveStreams().catch(() => []), address(at.drive?.id ?? GLOBAL, at.root || '')));
    // A pane that names a run's stream (`streams/chat@*`) gets the strand that is there (dashboards.js resolveStrands).
    dashboard = await resolveStrands(dashboard, async folder => (await drive.list(joinPath(root, folder))).map(e => e.name));
    const t = toTab(dashboard, () => 'p' + paneSeq++, nextSplitId);
    const there = drive ? { source: drive.id, cwd: root } : {};
    for (const [id, p] of Object.entries(t.panes)) {
        if (p.kind === 'empty' || !validKind(p)) {
            t.panes[id] = paneFor('files', there); // a blank pane is the file viewer with no file chosen (isBlank)
            continue;
        }
        const rel = typeof p.path === 'string' ? p.path : '';
        delete p.path;
        try {
            Object.assign(p, drive ? { source: drive.id, cwd: joinPath(root, rel) } : {});
            if (drive && typeof p.world === 'string') {
                p.world = refIn(address(drive.id, root), p.world) ?? p.world;
                // A design is a world where its folder is on the pane's path (places.js hereOf): a pane that names a
                // design of a folder below its own is in the design's folder, where openWorld puts it.
                const held = isAddress(p.world) && isDesign({ address: p.world }) ? folderOf(p.world) : null;
                if (held && (driveOf(held) !== p.source || !within(p.cwd, addressPath(held))))
                    Object.assign(p, { source: driveOf(held), cwd: addressPath(held) });
            }
            if (p.kind === 'files' && typeof p.selected === 'string') {
                p.selected = joinPath(root, p.selected);
                if (p.editor?.path)
                    p.editor.path = joinPath(root, p.editor.path);
            }
        }
        catch (e) {
            logEvent(l10n('workbench.ui.a-dashboard-pane-names-a-path', 'A dashboard pane names a path outside its place: {message}', { message: e.message }), true);
            t.panes[id] = paneFor('files', there);
        }
    }
    const here = activeTab(), lone = paneIds(here.root).length === 1 && isBlank(here.panes[here.focus]);
    // A file opened as a dashboard names the tab and is remembered on it: opening the file again comes back here.
    const tab = { id: lone ? here.id : tabId++, root: t.root, panes: t.panes, focus: t.focus, dashboard: title ?? dashboard.name, ...(file ? { file } : {}) };
    if (lone) {
        tabs[tabs.indexOf(here)] = tab;
        activeId = tab.id;
    }
    else if (!placeTab(tab))
        return void render();
    applyRegions(t.regions);
    drawer = null;
    persistUI();
    render();
}
/**
 * What a template's parameters can be filled from: the files of the folder the dashboard opens in (`at`: the focused
 * pane's place unless said), the worlds and definitions the focused pane sees — each a ref from that folder (a world's
 * world.tsx, a definition's definition.tsx), as the dashboard names them and as openDashboard reads them.
 */
const paramOptions = (type, param, at = lookScope()) => {
    const pane = focusedPane(), folder = at.drive ? address(at.drive.id, at.root || '') : placeOf(pane).folder ?? GLOBAL;
    const files = () => typeof at.list === 'function' ? at.list() : at.root && folderSource(folder) ? walk(folderSource(folder)) : lookScope(pane).list();
    return paramCandidates(type, param, { files, worlds: worldsHere(pane).map(w => ({ ...w, id: refTo(folder, w.address) })), devices: [...new Set([...here(pane).deviceFiles, ...Object.keys(defsHere(pane))])].map(a => refTo(folder, a)).sort(),
        // A channel is a unit's channel as the devices app names it: `<world ref>#<uid>/<channel>`.
        channels: () => deviceUnits(worldSet(pane), defsHere(pane)).flatMap(u => u.channels.map(c => `${refTo(folder, u.world)}#${u.uid}/${c.id}`)) });
};
const levelParams = id => setting('dashboards.parameters')?.[id] ?? {};
/**
 * Ask for a template's parameters when it has any that are not settled by `given` and the defaults (or always when
 * `ask`), then open it at `at` (the focused pane's place unless said).
 */
async function startDashboard(t, { ask = true, given = {}, at = lookScope(), title = null, file = null } = {}) {
    await folderSettingsRead;
    const settled = resolveParams(t.dashboard, given, levelParams(t.id));
    if (!(t.dashboard.params?.length && (ask || settled.missing.length)))
        return void openDashboard(instantiate(t.dashboard, settled.values), { at, title, file });
    // The template's questions, in an op panel made from its declared parameters (dashboards.js paramsSchema). A
    // picked parameter offers the folder's own candidates; a required one with no value yet starts at the first.
    const { schema, labels } = paramsSchema(t.dashboard), picked = t.dashboard.params.filter(p => schema.properties[p.id]['x-pick']);
    const choices = Object.fromEntries(await Promise.all(picked.map(async p => [p.id, (await Promise.resolve(paramOptions(p.type, p, at)).catch(() => [])).slice(0, 500)])));
    // Only the template's own parameters: a setting for a parameter it no longer declares is not a field.
    const initial = Object.fromEntries(Object.entries({ ...levelParams(t.id), ...given }).filter(([k]) => schema.properties[k]));
    for (const p of picked)
        if (schema.required.includes(p.id) && initial[p.id] === undefined && choices[p.id].length)
            initial[p.id] = choices[p.id][0];
    const drives = Object.values(sources).filter(s => s?.id && !/^picked:/.test(s.id)).map(s => ({ id: s.id, name: s.name }));
    const pick = Object.fromEntries(picked.map(p => [`param:${p.id}`, {
            options: () => choices[p.id].map(v => ({ value: v, label: v })),
            // Any file anywhere, named as the dashboard names it: a path from the folder it opens in, or an address.
            ...(p.type === 'file' ? { async choose(multiple, value) {
                    const answer = await fileDialog({ title: labels[p.id], body: l10n('workbench.ui.a-path-in-the-folder-or-an-address', 'A path in the folder, or an address'), drives, start: at.drive ? { drive: at.drive.id, path: at.root ?? '' } : null, list: (d, q) => sources[d].list(q), ...(p.accept?.length ? { accept: name => p.accept.some(a => name.endsWith(a)) } : {}), initialValue: typeof value === 'string' ? value : '' });
                    return !answer ? undefined : typeof answer === 'string' ? answer : at.drive && answer.drive === at.drive.id ? (at.root ? relativeTo(answer.path, at.root) : answer.path) : address(answer.drive, answer.path);
                } } : {}),
        }]));
    await openParams(paneAt(), {
        id: `dashboard.open.${t.address ?? t.id}`, title: l10n('workbench.ui.new-dashboard-name', 'New dashboard · {name}', { name: t.name }), description: t.dashboard.description ?? '', schema,
        labelOf: field => labels[field], valueLabel: (field, raw, v) => String(v), initial, pick,
        aside: () => t.dashboard.description ? h('p', { class: 'cagi-op-note' }, t.dashboard.description) : null,
        apply: values => openDashboard(instantiate(t.dashboard, resolveParams(t.dashboard, { ...given, ...values }, levelParams(t.id)).values), { at, title, file }),
    });
}
/**
 * A file whose editor names a dashboard template for it (apps.json `opens[].dashboard`; a `.company.tsx` opens as the
 * `company` dashboard): the template found along the focused pane's search path, else null.
 */
const fileDashboard = drivePath => editorsFor(drivePath)[0]?.dashboardFor?.(drivePath) ?? null;
/**
 * Open a file as its dashboard: the template's first file parameter that accepts the file is the file, as a ref from
 * its folder, and the tab is named for the file. The tab that already shows it comes forward instead. An empty file (a
 * document not started yet) opens in a pane, where its editor starts it.
 */
async function openFileAsDashboard(drivePath, source, t) {
    const there = openTabs().find(x => x.file?.source === source.id && x.file.path === drivePath);
    if (there) {
        activeId = there.id;
        return void render();
    }
    const param = t.dashboard.params?.find(p => p.type === 'file' && (!p.accept?.length || p.accept.some(a => drivePath.toLowerCase().endsWith(a))));
    const empty = !(await source.read(drivePath).catch(() => null))?.bytes?.byteLength;
    if (!param || empty)
        return openFileAt(drivePath, () => { }, { source, single: true });
    const root = parentOf(drivePath), name = drivePath.split('/').pop();
    await startDashboard(t, { ask: false, given: { [param.id]: name }, at: { drive: source, root }, title: name.replace(/(\.[^.]+)+$/, ''), file: { source: source.id, path: drivePath } });
}
/** "new dashboard from a template…" (the command `dashboard.new`): the template named, by address or file name; it asks its questions. */
async function newDashboardFromTemplate({ template }) {
    const t = await templateAt(template.trim(), focusedPane());
    if (!t)
        throw Object.assign(Error(l10n('workbench.ui.no-template-id-here', 'No template {id} here', { id: template })), { human: true });
    await startDashboard(t);
}
/** The dashboard a file declares: it runs in the sandbox and is checked (validateDashboard). */
async function declaredDashboard(drivePath, source) {
    const text = new TextDecoder().decode((await source.read(drivePath)).bytes);
    const doc = (await (await codeDocuments()).runCodeDocument(drivePath, text)).doc;
    if (!doc)
        throw Object.assign(Error(l10n('workbench.ui.path-declares-no-dashboard-yet', '{path} declares no dashboard yet: save a tab into it', { path: drivePath })), { human: true });
    return validateDashboard(doc);
}
/**
 * A dashboard file opens like any file: it restores its tab (asking for parameters if it declares any), its paths
 * relative to the folder holding its dashboards/ folder (else to its own folder).
 */
async function openDashboardFile(drivePath, source = placeOf(focusedPane()).drive) {
    const dashboard = await declaredDashboard(drivePath, source);
    const folder = parentOf(drivePath), root = /(^|\/)dashboards$/.test(folder) ? parentOf(folder) : folder;
    const at = { drive: source, root };
    await startDashboard({ id: dashboardId(drivePath), address: address(source.id, drivePath), name: dashboard.name, description: dashboard.description ?? null, dashboard }, { ask: false, at });
}
/**
 * "save tab as dashboard…": the active tab's panes and the region tabs, as `dashboards/<name>.dashboard.tsx` in the
 * focused pane's folder (docs/formats.md § the ontology's files). A pane in another drive or outside that folder saves
 * as an empty pane; a world pane names its world by a ref from that folder. Saving into one that is there writes the
 * change into its code as the smallest edit of its text, or refuses where the code computes what changed. `template`:
 * what each pane shows becomes a question (dashboards.js templatize).
 */
async function saveTabAsDashboard({ name: given, template = false }) {
    const tab = activeTab(), look = lookScope(), name = given.trim();
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'dashboard', path = dashboardPath(slug);
    // Paths of the tab's panes as the dashboard keeps them: relative to its place.
    const panes = Object.fromEntries(Object.entries(tab.panes).map(([id, p]) => {
        const { drive: d, cwd } = placeOf(p), inside = look.drive && d === look.drive && within(cwd, look.root) && (p.kind !== 'files' || !p.selected || within(p.selected, look.root));
        if (!inside)
            return [id, { ...p, source: 'elsewhere' }];
        const { source: _s, cwd: _c, ...rest } = p, rel = q => look.root ? relativeTo(q, look.root) : q;
        return [id, { ...rest, source: look.drive.id, path: rel(cwd), ...(typeof p.world === 'string' && isAddress(p.world) ? { world: refTo(look.folder, p.world) } : {}), ...(p.kind === 'files' && p.selected ? { selected: rel(p.selected), ...(p.editor?.path ? { editor: { ...p.editor, path: rel(p.editor.path) } } : {}) } : {}) }];
    }));
    const dashboard = capture({ ...tab, panes }, { left: dock, right }, { name, sourceId: look.drive?.id ?? null, template });
    if (!look.source?.write) {
        // A new file of its own: the whole file the dashboard's first edit writes.
        const fresh = (await codeDocuments()).writeBackDocument('dashboard', '', null, dashboard, name);
        if (fresh.kind !== 'ok')
            throw Object.assign(Error(l10n('workbench.ui.name-was-not-written-into-file-reason', '{name} was not written into {file}: {reason}', { name, file: path, reason: fresh.reason })), { human: true });
        download(`${slug}${DASHBOARD_EXT}`, fresh.text, 'text/plain');
        return void toast(l10n('workbench.ui.name-is-read-only-downloaded-slug', '{name} is read-only: downloaded {slug}{DASHBOARD_EXT}; put it in dashboards/ to see it in the picker', { name: look.name, slug, DASHBOARD_EXT }));
    }
    try {
        // Into the code that is there (the shared layer's session loop), else a new file.
        await places.writeCode(address(look.folder, path), dashboard);
    }
    catch (e) {
        if (e.refusal)
            throw Object.assign(Error(l10n('workbench.ui.name-was-not-written-into-file-reason', '{name} was not written into {file}: {reason}', { name, file: path, reason: e.message })), { human: true });
        throw Error(l10n('workbench.ui.path-changed-while-it-was-written', '{path} changed while it was written ({message}); save again', { path, message: e.message }));
    }
    tab.dashboard = name;
    forgetFiles(look.key);
    places.forget(address(look.folder, path));
    toast(l10n('workbench.ui.saved-path', 'Saved {path}', { path }));
    render();
}
/** Palette commands the apps bring: open a bundled app, start a new document in an editor, and what apps contribute. */
function appCommands() {
    const out = [];
    for (const a of appRegistry.list()) {
        if (!BUILT_IN.has(a.id) && a.showInAppPicker && listed(a))
            out.push({ id: `app.open.${a.id}`, title: `Open ${appName(a)}`, titleKey: 'app.open', titlePattern: 'Open {app}', titleValues: { app: appName(a) }, category: 'app', keywords: `app ${a.name}`, run: () => show(a.id) });
        for (const c of a.contributes?.commands ?? [])
            out.push({ category: a.id, ...c });
    }
    out.push(...timeCommands);
    // The focused pane's app gives its own commands (a creative app's tools and actions, its Ctrl+K list). Their keys
    // are the app's own (it binds them while it has the keyboard), so they are not in the shell's keymap.
    const app = focusedPane()?.kind, own = live.get(activeTab().focus)?.data?.surface?.commands?.() ?? [];
    for (const c of own)
        out.push({ id: `pane.${String(c.id).toLowerCase().split('.').map(x => x.replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+/, '')).filter(Boolean).join('.') || 'command'}`, title: c.label, category: c.group ?? app ?? 'app', run: c.run });
    for (const e of editorRegistry.all().filter(e => e.untitled))
        for (const { route, ext, own } of newDocumentRoutes(e))
            out.push({ id: own ? `document.new.${e.id}` : `document.new.${e.id}${ext}`, title: `New ${e.name} document (${ext})`, titleKey: 'document.new', titlePattern: 'New {editor} document ({untitled})', titleValues: { editor: e.name, untitled: ext }, category: 'file', keywords: `new untitled create ${e.id} ${e.name} ${ext}`, run: () => newTab(route, { at: placeFrom(focusedPane()) }) });
    return out;
}
/** The palette: commands, and quick open over the focused pane's project (else its folder: lookScope), then the account's files. */
function showPalette(mode, { query = '' } = {}) {
    const look = lookScope();
    // The palette lists every template as a command: they are read once it is open (dashboardCommands).
    places.want(focusedPane(), 'dashboards');
    openPalette(mode, {
        commands, context: commandContext, keysFor: id => currentKeymap().keysFor(id), onError: m => toast(m, true), warmPath: path => void warmFile(path).catch(() => { }), openParams: openCommandParams,
        files: { key: look.key, address: look.folder, list: look.list },
        openFolder: address => { const at = locate(address); if (at) openFolderAt(at.path, { source: at.source }); },
        recent: () => look.recent(20),
        openPath: (path, { split }) => look.open(path, { split: !!split }),
        cloud: cloudQuickOpen(look),
        initialMode: mode,
        initialQuery: query,
        onChange: () => urlSync?.sync()
    });
}
/**
 * Quick open's second drive: the signed-in account's own files (its home, the drive "open from cloud" shows), unless
 * the focused pane is in a folder of it already. Listed through the platform door's listing (`/platform/v1/accounts/<id>/files`,
 * AccountSource.files, paged 5,000 at a time) when the palette asks — once a query is typed — and opened where it is,
 * in a files pane on that source. Signed out: none, and quick open is the project's alone.
 */
function cloudQuickOpen(look) {
    const own = ownAccount();
    // On the account's own drive, a folder of it is the folder's list already; at its root (never walked whole as the
    // folder's list) the account's files are this list.
    if (!own || (own.source.id === look.drive?.id && look.source))
        return null;
    return {
        key: own.source.id,
        name: cloud.names?.[own.account] ?? own.account,
        // A fresh listing each time the palette's copy is stale (a file saved from another window shows up).
        list: async () => { own.source.index = null; return (await own.source.files()).map(f => f.path); },
        open: (path, { split }) => openFileAt(path, () => { }, { source: own.source, split })
    };
}
/**
 * Screen tools for the person's CLI agent (packages/runtime/local-host/mcp.mjs): the host relays tool calls over an event stream,
 * this page runs them and replies. Each runs the palette's command handler; every action is logged to the events pane.
 */
/** Who this page speaks as in a run's conversation: on the hosted site the signed-in account's person, else the person
 * at this computer. */
const me = () => site && account.signedIn && account.me?.id ? `person:${account.me.id}` : hostInfo?.person ?? 'person:local';
/** A world of a pane's place (the focused pane's unless named) by address or ref, or a refusal. */
const worldById = (id, pane = focusedPane()) => { const w = worldNamed(id, pane); if (!w)
    throw Error(l10n('workbench.ui.no-world-id', 'No world {id}', { id })); return w; };
/**
 * The file an agent names (`of`: an address, or a ref read in the focused pane's folder) as the page's runs know it: a
 * world of the pane's place, else { id: its address, address, name }; a refusal when it names nothing.
 */
const fileNamed = (of, pane = focusedPane()) => {
    const given = typeof of === 'string' ? of.trim() : '';
    if (!given)
        throw Error(l10n('workbench.ui.name-the-file-of-the-run', 'Name the file whose run is open here (of)'));
    const w = worldNamed(given, pane);
    if (w)
        return w;
    const at = isAddress(given) ? given : refIn(placeOf(pane).folder, given);
    if (!at)
        throw Error(l10n('workbench.ui.ref-does-not-read', '{ref} does not read as a path or an address', { ref: given }));
    return { id: at, address: at, name: nameOf(at) };
};
/**
 * Move the viewer's camera (fly_to, ride, free): the 3D view that stands on streamed ground takes it from the window
 * (`commandagi:viewer-camera`, the ride camera layer) and answers once the camera is at rest: what it rides, the line on
 * its screen (the track's time, its source, live or recorded) and the frame it shows, so an agent sees what it looks at.
 * A window with no such view says so.
 */
function cameraCommand(command) {
    const bad = (() => {
        if (command.mode === 'ride' && (!command.target || !['chase', 'cockpit', 'orbit'].includes(command.view))) return l10n('workbench.ui.ride-needs-a-target-and-a-view', 'Ride needs a target and a view (chase, cockpit or orbit)');
        if (command.mode === 'fly_to' && command.to.kind === 'place' && !(Number.isFinite(command.to.latDeg) && Number.isFinite(command.to.lonDeg))) return l10n('workbench.ui.fly-to-needs-a-place-or-a-unit', 'fly_to needs latDeg and lonDeg, or a subject');
        return null;
    })();
    if (bad)
        throw Error(bad);
    return new Promise((resolve, reject) => {
        let answered = false;
        const reply = (answer) => { if (!answered) {
            answered = true;
            clearTimeout(timer);
            answer.problem ? reject(Error(answer.problem)) : resolve(answer);
        } };
        // A fly-to glides up to 10 s; the view answers when it arrives.
        const timer = setTimeout(() => reply({ problem: l10n('workbench.ui.no-3d-view-of-a-georeferenced-document', 'No 3D view of a georeferenced document answered: open the Matrix or a document placed on the Earth') }), 15000);
        window.dispatchEvent(new CustomEvent('commandagi:viewer-camera', { detail: { ...command, reply } }));
    });
}
/**
 * Replay a recorded track stream in the 3D views of georeferenced documents (replay_tracks): each takes it from the window
 * (`commandagi:viewer-tracks-replay`), reads the recording beside its own document and answers. The first answer is the
 * command's; a window with no such view says so.
 */
function replayTracks(args) {
    return new Promise((resolve, reject) => {
        let answered = false;
        const reply = (answer) => { if (!answered) {
            answered = true;
            clearTimeout(timer);
            answer.problem ? reject(Error(answer.problem)) : resolve(answer);
        } };
        const timer = setTimeout(() => reply({ problem: l10n('workbench.ui.no-3d-view-of-a-georeferenced-document', 'No 3D view of a georeferenced document answered: open the Matrix or a document placed on the Earth') }), 5000);
        window.dispatchEvent(new CustomEvent('commandagi:viewer-tracks-replay', { detail: { ...args, reply } }));
    });
}
const agentTools = {
    list_panes: args => commands.run('pane.list', args, commandContext()),
    // `of`: the file whose open run here the agent reads or speaks in (the host answers a run it holds itself).
    thread_read: args => readRun(fileNamed(args.of).id),
    async thread_say(args) { const f = fileNamed(args.of), r = await sayInRun(f, `agent:${String(args.agent || 'agent').replace(/[^A-Za-z0-9._@:+-]/g, '-').slice(0, 64)}`, args.text); toast(l10n('workbench.ui.agent-spoke-in-name', 'Agent spoke in {name}', { name: f.name })); return r; },
    save_dashboard: args => commands.run('dashboard.save', args, commandContext()),
    async open_file(args) { const r = await commands.run('file.open', args, commandContext()); toast(l10n('workbench.ui.agent-opened-path', 'Agent opened {path}', { path: args.path })); return r; },
    // The local host relays a grant-holding agent's action on a channel this page holds (serial, Bluetooth, media).
    device_relay: args => relayAction(args),
    // The streams this page holds open, so another page (and the host's /devices/streams) says `open`, not interrupted.
    held_streams: () => heldStreams(),
    async fly_to(args) { const r = await commands.run('world.fly_to', args, commandContext()); toast(l10n('workbench.ui.agent-flew-the-camera', 'Agent moved the camera')); return r; },
    async replay_tracks(args) { const r = await commands.run('world.replay_tracks', args, commandContext()); toast(l10n('workbench.ui.agent-replayed-recorded-tracks', 'Agent replayed recorded tracks')); return r; },
    async ride(args) { const r = await commands.run('world.ride', args, commandContext()); toast(l10n('workbench.ui.agent-rode-the-camera', 'Agent moved the camera')); return r; },
    async show_world(args) { const r = await commands.run('world.show', args, commandContext()); toast(l10n('workbench.ui.agent-showed-id-value', 'Agent showed {id}{value}', { id: args.id, value: args.unit ? l10n('workbench.ui.unit', ' · {unit}', { unit: args.unit }) : '' })); return r; }
};
/**
 * What pins need from the shell: open, label and check a ref (a world's address, a unit's key `<world address>#<uid>`,
 * a run folder or a file path of the focused pane's drive). Pins are kept per drive (nav.js, keyed by syncFocus).
 */
function navServices() {
    const world = id => worldsHere(focusedPane()).find(w => w.id === id);
    const unit = key => { try {
        return parseUnitKey(key);
    }
    catch {
        return { world: null, uid: null };
    } };
    const listed = async (dir, name) => { try {
        return (await scopeHere(focusedPane()).source.list(dir)).some(e => e.name === name);
    }
    catch {
        return undefined;
    } };
    return {
        open: (ref, { split = false } = {}) => ref.kind === 'world' ? openWorld(ref.path) : ref.kind === 'unit' ? (openWorld(unit(ref.path).world), select(unit(ref.path).uid)) : openProjectFile(ref.kind === 'run' ? `${ref.path}/run.json` : ref.path, () => { }, { split }),
        label: ref => ref.kind === 'world' ? world(ref.path)?.name ?? nameOf(ref.path) : ref.kind === 'unit' ? world(unit(ref.path).world)?.units.find(u => u.uid === unit(ref.path).uid)?.name ?? ref.path : titledPath(ref.kind === 'run' ? `${ref.path}/run.json` : ref.path) ?? shownName(ref.path),
        exists: ref => ref.kind === 'world' ? !!world(ref.path) : ref.kind === 'unit' ? !!world(unit(ref.path).world)?.units.some(u => u.uid === unit(ref.path).uid) : listed(ref.path.split('/').slice(0, -1).join('/'), ref.path.split('/').pop()),
        contextMenu: (el, items) => onContextMenu(el, (x, y) => openMenu({ x, y }, items)),
        rerender: () => render()
    };
}
/**
 * How the page starts, as commandagi.com started (docs/deploy.md § the start flow). The address is `/` and
 * opens nothing by its path: a deep link arrives as the one-shot `?open=` (connectDeepLinks). On the hosted site a
 * signed-in account that has not finished setup opens the welcome app first (old commandagi's app layout gate),
 * and a first visit opens the home — the Files home app — as the one tab: the directory with the composer at its foot,
 * the same for everyone, only its contents differ. Otherwise a saved layout is kept.
 */
/** The view a page starts on: the hosted site's Files home with the prompt bar at its foot, else a new tab. */
const homePane = () => site && appRegistry.has(FILE_BROWSER) ? freshPane(FILE_BROWSER) : paneFor(setting('workbench.newTab'));
/**
 * Home (the navigation header's button, the palette's "home"): the start view again. The desktop app, a phone and a
 * browser page keep what is open and show the home as one more tab or entry (back returns to what was open). A browser
 * page that opens things in browser tabs of their own (`files.openInNewTab`) has one view, and once a thread or a file
 * took it nothing on the page led back (docs/regions.md § the first minutes): that view becomes the home.
 */
function goHome() {
    const tab = makeTab(tabId++, homePane());
    if (tabPlace === 'page' && setting('files.openInNewTab')) {
        forgetTab(activeTab());
        tabs = [tab];
        activeId = tab.id;
    }
    else
        placeTab(tab);
    drawer = null;
    persistUI();
    render();
}
function startFlow() {
    const open = id => {
        tabs = [makeTab(tabId++, freshPane(id))];
        activeId = tabs[0].id;
    };
    if (isWaitlisted()) {
        openWaitlist();
        return;
    }
    if (site && account.signedIn && account.me && account.me.onboardedAt == null)
        openWelcome();
    if (site && !restoredUI && appRegistry.has(FILE_BROWSER))
        open(FILE_BROWSER);
}
/**
 * A share link's layout (docs/shares.md): the one shared thing in the dashboard its owner chose or the default for its
 * kind (domain/world/shares.js shareLayout; global/dashboards/share-*), filled from what the link reaches. Nothing
 * is asked of the viewer: a parameter nothing fills leaves its pane empty. A shared dashboard file opens as itself.
 */
async function openShare() {
    const drive = sources[homeDrive()], at = { drive, root: '', folder: drive.id };
    const paths = await drive.files().then(f => f.map(x => x.path), () => []);
    // A file the link reaches whose code was refused: the parts it names are not reached, and the viewer is told why.
    const why = drive.whyNotReached?.();
    if (why)
        toast(l10n('workbench.ui.part-of-this-link-was-not-reached', 'Part of this link was not reached: {why}', { why }), true);
    const { kind, facts, explorer } = shareKind(share.manifest, paths);
    share.kind = kind;
    share.explorer = explorer;
    if (explorer)
        dock = { ...dock, tab: 'files', collapsed: false };
    // The link's root is its place (its paths are the owner's), read before its layout is chosen; a template is named
    // by its file name, the nearest on the path.
    const root = { kind: 'files', source: drive.id, cwd: '' };
    places.want(root, 'dashboards');
    const r = await places.ready(root);
    const byName = Object.fromEntries(Object.values(r.dashboards).reverse().map(t => [t.id, t]));
    const layout = shareLayout(share.manifest, paths, byName);
    try {
        if (layout?.dashboardFile) {
            const d = await declaredDashboard(layout.dashboardFile, drive);
            return openDashboard(instantiate(d, resolveParams(d, {}).values), { at });
        }
        if (layout) {
            const t = byName[layout.id];
            return openDashboard(instantiate(t.dashboard, resolveParams(t.dashboard, layout.values).values), { at });
        }
    }
    catch (e) {
        logEvent(l10n('workbench.ui.the-shared-layout-did-not-open', 'The shared layout did not open: {message}', { message: e.message }), true);
    }
    if (facts.file)
        openFileAt(facts.file, () => { }, { source: drive });
}
/**
 * `?at=<seconds>` (domain/world/shares.js shareAtOf): the link's time-aware panes open paused at that moment from the
 * start of what they show. The panes register their spans as they mount, so the first time the bar has a span it moves once.
 */
function seekShare(seconds) {
    let done = false;
    const off = windowClock.subscribe(() => {
        const sp = windowClock.span();
        if (done || !sp || !Number.isFinite(sp.start))
            return;
        done = true;
        off();
        windowClock.pause();
        windowClock.scrub(shareAtMs(sp.start, seconds));
    });
}
/**
 * "Open in my workspace" (a shared view, signed in or on this computer's host): the person's own workspace, with the
 * shared thing in a tab beside their own — still read-only, read through the link. The address loses `?share=`; the
 * link rides to the next page in this tab's session storage, read once (openHandedShare), never in the address.
 */
function openInMyWorkspace() {
    try {
        sessionStorage.setItem('commandagi-open-share', share.token);
    }
    catch { }
    location.assign(location.pathname);
}
/**
 * "Save a copy to my files" (a shared view, signed in): what the link reaches is written into this account's own drive
 * by the platform, at the paths the link lists; nothing there is overwritten. The strip says where it went.
 */
async function copySharedToMyFiles() {
    const out = await copyShareToMyFiles(share.token);
    const where = out.folder || l10n('workbench.ui.your-drive', 'your Drive');
    toast(l10n('workbench.ui.saved-a-copy-count-files-to-folder', 'Saved a copy of {count} files to {folder}', { count: out.files.length, folder: where }));
}
/** The share "Open in my workspace" handed over: its main file in a pane of its own, from the link (read-only). */
function openHandedShare() {
    let token = null;
    try {
        token = sessionStorage.getItem('commandagi-open-share');
        sessionStorage.removeItem('commandagi-open-share');
    }
    catch { }
    if (!token)
        return;
    void act(async () => {
        const manifest = await readShare(token);
        if (!manifest)
            throw Error(l10n('workbench.ui.the-shared-link-does-not-open', 'The shared link does not open anything any more'));
        const source = sources[`share://${token}`] = new ShareSource(token, manifest);
        const paths = (await source.files()).map(f => f.path);
        const { facts } = shareKind(manifest, paths);
        const file = facts.file ?? paths[0];
        if (file)
            openFileAt(file, () => { }, { source });
    })();
}
/**
 * The sign-in dialog over the window (sign-in.js) for a guest on the hosted site: Log in, Create account, Forgot
 * password? are the site's own pages (the door, workbench/worker.js). No guest is greeted with it (owner, 2026-11-24): it
 * opens when a guest asks for something that needs an account (words for a thread: keepWordsForAccount; the agent
 * sidebar's "Sign in": `commandagi:sign-in`) and from the foot menu's "log in". A guest may close it and keep browsing. A signed-in account is named in the foot menu, which signs out through the same
 * Auth.js session it signed in with.
 */
let signingIn = null;
async function openSignIn({ message = null } = {}) {
    if (signingIn)
        return;
    signingIn = signInDialog({ door: account, message: typeof message === 'string' ? message : l10n('workbench.ui.sign-in-guest-lede', 'Sign in to keep your work and to use agents. Or close this and look around.'), fixed: true, onClose: () => { dialog.remove(); signingIn = null; } });
    const dialog = await signingIn;
    document.body.append(dialog);
}
/**
 * Words that wait for an account (docs/regions.md § the first minutes). A guest's words that no writer answers (the
 * home's prompt bar, a `?prompt=` link with no `make`) start a thread, and a thread needs an account. The words are
 * kept in this tab's session, the sign-in dialog says so, and the thread starts with them once the account is here:
 * at once after a password, or when the page comes back from a provider's or the sign-up page (the same tab, so the
 * session holds them).
 */
const KEPT_WORDS = 'commandagi-kept-words';
/** The hosted site's door that starts a thread with words (the web app's new-thread page, which the home's bar uses). */
const startHref = words => `/app/new?intent=${encodeURIComponent(words)}`;
/** The words of a start link (`/app/new?intent=<words>`), or null. */
const startWords = href => pathOf(href) === '/app/new' ? new URLSearchParams(String(href).split('?')[1] ?? '').get('intent')?.trim() || null : null;
function keepWordsForAccount(words) {
    try {
        sessionStorage.setItem(KEPT_WORDS, words);
    }
    catch { }
    const shown = words.length > 80 ? `${words.slice(0, 80)}…` : words;
    void openSignIn({ message: l10n('workbench.ui.sign-in-to-start-words', 'Sign in to start “{words}”. Your words are kept: the agent starts when you are in.', { words: shown }) });
}
/** A guest's start link: true when the words were kept and the sign-in dialog opened in place of a page that refuses. */
function guestStart(href) {
    const words = guestHere() ? startWords(href) : null;
    if (!words)
        return false;
    keepWordsForAccount(words);
    return true;
}
/**
 * The first things to make (docs/regions.md § the first minutes): `/app/make?kind=<writer kind>`, which the empty home's
 * four tiles open (a website, a document, a 3D design, a robot). The tile names the kind; the person says the rest in
 * their own words, here, and no code reads those words to decide anything. A guest's words go to that kind's writer,
 * which writes one file in this browser and opens it. An account's words start a thread. Either takes this page's
 * view: the answer to the dialog is not a click a browser counts for a new tab.
 */
const firstMakeWords = () => ({
    site: { title: l10n('workbench.ui.first-make-site', 'What is the website for?'), example: l10n('workbench.ui.first-make-site-example', 'A one-page site for my bakery, with our opening hours') },
    document: { title: l10n('workbench.ui.first-make-document', 'What should the document say?'), example: l10n('workbench.ui.first-make-document-example', 'A plan for my week, day by day') },
    design: { title: l10n('workbench.ui.first-make-design', 'What do you want to design?'), example: l10n('workbench.ui.first-make-design-example', 'A phone stand, 80 mm wide, tilted back 15 degrees') },
    world: { title: l10n('workbench.ui.first-make-world', 'What should the robot do?'), example: l10n('workbench.ui.first-make-world-example', 'A robot arm that moves a cube from one pad to another') },
});
function firstMake(href) {
    if (pathOf(href) !== '/app/make')
        return false;
    const kind = new URLSearchParams(String(href).split('?')[1] ?? '').get('kind'), words = firstMakeWords()[kind];
    if (!words || !guestWriter(kind))
        return false;
    void act(async () => {
        const said = await promptDialog({ title: words.title, body: l10n('workbench.ui.first-make-body', 'Say it in your own words. An agent makes it, and you change it from there.'), placeholder: words.example, confirmLabel: l10n('workbench.ui.send', 'Send'), dictate: true });
        if (!said)
            return;
        arrive();
        if (guestHere())
            promptWriter(kind, said);
        else if (site)
            openPage(startHref(said));
        else {
            // This computer's host: the threads app's own composer takes the words (threads.jsx HANDED_PROMPT).
            try {
                sessionStorage.setItem('commandagi-prompt', said);
            }
            catch { }
            openPage('/app/threads');
        }
    })();
    return true;
}
/** Signed in with words kept: the thread starts with them, in this page's view. */
function startKeptWords() {
    // An account that has not finished its setup (its name and its date of birth: the welcome page, docs/compliance.md
    // rule 8) finishes it first: the words stay kept, and start the thread when the account comes back set up.
    if (!site || !account.signedIn || isWaitlisted() || (account.me && account.me.onboardedAt == null))
        return;
    let words = null;
    try {
        words = sessionStorage.getItem(KEPT_WORDS);
        sessionStorage.removeItem(KEPT_WORDS);
    }
    catch { }
    if (!words)
        return;
    signingIn?.then(d => d.remove());
    signingIn = null;
    arrive();
    openPage(startHref(words));
}
/** Auth.js's own sign-out (what next-auth/react signOut() posts), then the site's about page: `/about`, never the bare
 *  `/`, which is heyfablab.com on commandagi.com for a while (sites/commandagi.site.json). */
async function signOutHosted() {
    await clearNumberTraces();
    const csrf = await fetch('/api/auth/csrf').then(r => r.json());
    const r = await fetch('/api/auth/signout', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-auth-return-redirect': '1' }, body: new URLSearchParams({ csrfToken: csrf.csrfToken, callbackUrl: '/about' }) });
    if (!r.ok)
        throw Error(l10n('workbench.ui.sign-out-failed-status', 'Sign-out failed ({status})', { status: r.status }));
    location.assign('/about');
}
/** A guest of the hosted site: no account signed in and no host of this computer (no agent CLIs to choose). */
const guestHere = () => !!site && !account.signedIn && !pageToken;
/**
 * A public page's prompt, for a guest (docs/worlds-and-runs.md § a prompt makes a file): a thread in the guest's ~
 * (this browser's storage) opens in the threads app, the writer of the kind the page names writes one file there, and
 * the file opens in its editor beside it (guest-writer.js). The model call is the platform's guest door, bounded by the
 * guest rules; the tools run in this page.
 */
function promptWriter(kind, words) {
    const home = sources['browser://'], global = sources[SHIPPED_DRIVE] && new ScopedSource(sources[SHIPPED_DRIVE], 'global');
    if (!home?.write || !global) {
        // No storage in this browser (a private window that refuses it): the words wait in the composer instead.
        try {
            sessionStorage.setItem('commandagi-prompt', words);
        }
        catch { }
        return void openPage('/app/threads');
    }
    const folder = { id: address(home.id, ''), address: address(home.id, ''), name: home.name };
    void act(async () => {
        const made = await guestWrite({
            kind, words, home, global, places, by: me(),
            conversation: {
                start: async title => {
                    const run = await startConversation({ address: folder.address, source: home }, title);
                    openPage(`/run/${encodeURIComponent(run.id)}`);
                    return run;
                },
                say: (run, from, text) => sayInRun(folder, from, text, run.id),
            },
            // Beside its thread in a browser page (a tab of its own would need a click, and would hide the thread that
            // says what was made); a phone pushes it on its stack.
            open: path => openFileAt(path, () => { }, { source: home, split: tabPlace === 'page' }),
            log: m => logEvent(m),
        });
        // The thread offers to keep what the prompt made (keep-guest-work.js): once, with an icon, on its own page.
        const runId = made?.run?.id, offer = made?.file && runId ? keepOffer({ path: made.file, signUp: account.signUp ?? '/signup', onDone: () => { keepOffers.delete(runId); keptChanged(); } }) : null;
        if (offer) {
            keepOffers.set(runId, offer);
            keptChanged();
        }
    })();
}
/** The keep offers by the thread they belong to, and the thread pages that show them (runServices `keep`). */
const keepOffers = new Map(), keepWatchers = new Set();
const keptChanged = () => keepWatchers.forEach(f => f());
/**
 * A guest who asked to keep a design (keepOffer) and has signed up or in: the browser drive merges into the account's
 * Drive, every open pane on the browser drive points at the account's copy, and the design opens from there. A merge
 * that stops keeps the browser drive and says so.
 */
async function keepGuestDrive() {
    const source = ownAccount()?.source, guest = sources['browser://'];
    if (!site || !account.signedIn || !source?.write || !guest)
        return;
    const kept = await keepGuestWork({ source, id: replicaId() });
    if (!kept)
        return;
    if (!kept.ok)
        return void toast(keptWords(kept.why), true);
    if (repointPanes(tabs, { from: guest.id, to: source.id })) {
        persistUI();
        render();
    }
    toast(l10n('workbench.ui.your-prompt-s-files-are-in-your-account', 'Your files are in your account.'));
    await openFileAt(kept.path, () => { }, { source });
}
/**
 * Deep links (a tapped notification, a commandagi:// link on the desktop or the phone): each names a page, and the
 * shell's own action opens the app showing it in a pane (openPage, page-links.js openTarget). The address is not the
 * target and does not change. The doors, one rule:
 *   ?open=<page or link>                  the one-shot parameter at launch (a cold start of the phone or the desktop
 *                                          app, a web notification opening a window): consumed, then cleared
 *   ?prompt=<words>&make=<kind>            for a guest: a thread whose writer of that kind writes a file (promptWriter)
 *   ?prompt=<words>                        with ?open or alone (and ?make=<kind> signed in): the threads app, the words
 *                                          in its new-thread composer
 *   `commandagi:open` event                detail = a page or link (the phone injects it on a warm tap)
 *   window.commandagi.onOpen(fn)           the desktop preload (commandagi:// while the app runs)
 *   a service-worker message              { type: 'commandagi:open', target } (a web notification tapped while the
 *                                          page is open, public/sw.js)
 * A link that names no page is ignored with a toast; a page no app shows is reported by openPage.
 */
function readUrlState() {
    let overlay = null;
    const pal = paletteState();
    const sheet = openSheetNow();
    if (pal?.open) {
        overlay = { kind: 'palette', mode: pal.mode, query: pal.query || undefined };
    }
    else if (sheet) {
        if (sheet.id === 'search')
            overlay = { kind: 'search', query: searchSheetQuery || undefined };
        else if (sheet.id === 'connections')
            overlay = { kind: 'connections', route: connectionsRoute || undefined };
        else if (sheet.id === 'edit-requests')
            overlay = { kind: 'edit-requests', id: editRequestsSheetId || undefined };
    }
    else if (settingsModalOpen()) {
        const sec = settingsModalSection();
        if (sec === 'connections')
            overlay = { kind: 'connections', route: connectionsRoute || undefined };
    }
    else if (welcomeOpen) {
        overlay = { kind: 'welcome' };
    }
    let view = null;
    if (settingsModalOpen() && settingsModalSection() !== 'connections') {
        view = { kind: 'settings', section: settingsModalSection() || undefined };
    }
    else {
    const p = focusedPane();
    if (p) {
        if (p.kind === 'graph') {
            if (!overlay) {
                const gs = live.get(activeTab()?.focus)?.data?.api?.getState?.() ?? p.graph ?? {};
                overlay = {
                    kind: 'graph',
                    section: gs.section && gs.section !== 'space' ? gs.section : undefined,
                    query: gs.query || undefined,
                    kinds: gs.kinds?.length ? gs.kinds : undefined,
                    edges: gs.edges?.length ? gs.edges : undefined,
                    period: gs.period || undefined,
                    node: gs.selected || undefined,
                    pin: gs.pinned?.length ? gs.pinned : undefined,
                    cam: gs.camera ?? undefined,
                    folder: gs.folder || undefined,
                };
            }
        }
        else if (p.kind === 'files') {
            const fv = fileView(p.filesView);
            if (fv) {
                const kept = mapViews.get(p)?.view?.getState?.();
                view = {
                    kind: 'view',
                    of: fv.of,
                    kinds: fv.kinds?.length ? fv.kinds : undefined,
                    folder: fv.folder || undefined,
                    edges: fv.edges?.length ? fv.edges : undefined,
                    period: fv.period || undefined,
                    node: kept?.selected ?? fv.node ?? undefined,
                    depth: fv.depth,
                    pin: kept?.pinned?.length ? kept.pinned : undefined,
                    cam: kept?.camera ?? undefined,
                };
            }
            else if (p.selected) {
                view = { kind: 'file', path: address(p.source ?? homeDrive(), p.selected), editor: p.editor?.id || undefined, asGraph: p.asGraph ? true : undefined };
            }
            else if (p.home) {
                view = { kind: 'home', app: p.home };
            }
        }
        else if (p.kind === 'world' && p.world) {
            view = { kind: 'world', world: p.world, domain: p.domain && p.domain !== 'all' ? p.domain : undefined, selected: p.selected || undefined, run: p.run?.run || undefined };
        }
        else if (p.kind === 'simulator') {
            view = { kind: 'simulator', world: p.world || undefined, domain: p.domain && p.domain !== 'all' ? p.domain : undefined, run: p.run?.run || undefined, selected: p.selected || undefined };
        }
        else if (p.kind === 'devices') {
            view = {
                kind: 'devices',
                selected: p.selected || undefined,
                channel: p.channel?.id || undefined,
                domain: p.domain && p.domain !== 'all' ? p.domain : undefined,
                definition: p.definition && p.definition !== 'all' ? p.definition : undefined,
                worldKind: p.worldKind && p.worldKind !== 'all' ? p.worldKind : undefined,
                host: p.host && p.host !== 'all' ? p.host : undefined,
                hosts: p.hosts ? true : undefined,
            };
        }
        else if (p.kind === 'settings') {
            view = { kind: 'settings', section: p.section || undefined };
        }
        else if (p.kind === 'wiring') {
            view = { kind: 'wiring', world: p.world || undefined };
        }
        else if (['workflows', 'computer', 'postal', 'questions', 'share-links', 'keybindings'].includes(p.kind)) {
            view = { kind: p.kind };
        }
        else if (p.kind === 'terminal') {
            view = { kind: 'terminal', session: p.session || undefined, host: p.host || undefined };
        }
        else if (typeof p.route === 'string' && p.route.startsWith('/')) {
            view = { kind: 'page', route: p.route };
        }
    }
    }
    const chrome = {};
    if (!dock.collapsed && dock.tab && dock.tab !== 'nav' && SHELL_LEFT_TABS.includes(dock.tab))
        chrome.dock = dock.tab;
    if (!right.collapsed && right.tab && right.tab !== panelKey(SHELL, 'details')) {
        const activeFileOwner = view?.kind === 'file' && isAddress(view.path) ? fileOwner(driveOf(view.path), addressPath(view.path)) : null;
        const ownedByOtherFile = right.tab.startsWith('file:') && (!activeFileOwner || !right.tab.startsWith(`${activeFileOwner}#`)) && !panels.get(right.tab);
        if (!ownedByOtherFile)
            chrome.right = right.tab;
    }
    if (cinema.on)
        chrome.cinema = true;
    if (activeTab()?.zoom)
        chrome.zoom = true;
    if (cloud.organisation && cloud.account)
        chrome.org = cloud.account.replace(/^acct:org:/, '');
    return { overlay, view, chrome: Object.keys(chrome).length ? chrome : null };
}
function applyUrlState(state, { source } = {}) {
    if (!state) {
        if (source === 'hashchange' || source === 'popstate') {
            if (paletteState()?.open)
                closePalette();
            openSheetNow()?.close({ force: true });
            hideSettingsModal();
            if (welcomeOpen)
                welcomeOpen.close();
        }
        return;
    }
    const ch = state.chrome ?? {};
    if (ch.dock && SHELL_LEFT_TABS.includes(ch.dock) && (dock.tab !== ch.dock || dock.collapsed)) {
        dock.tab = ch.dock;
        dock.collapsed = false;
    }
    if (ch.right && (right.tab !== ch.right || right.collapsed)) {
        right.tab = ch.right;
        right.collapsed = false;
    }
    if (ch.cinema && !cinema.on)
        toggleCinema();
    if (ch.zoom && !activeTab()?.zoom)
        toggleZoom(activeTab().focus);
    if (ch.org && cloud.signedIn) {
        const targetAccount = ch.org.startsWith('acct:') ? ch.org : `acct:org:${ch.org}`;
        if (cloud.account !== targetAccount)
            void Promise.resolve().then(() => { setWorkingAccount(targetAccount); return reloadAccount(); });
    }
    const v = state.view;
    if (v) {
        if (v.kind === 'home')
            openAppHome(v.app);
        else if (v.kind === 'file' && v.path)
            openPage(fileHref(v.path, { ...(v.editor ? { editor: v.editor } : {}) }));
        else if (v.kind === 'folder' && v.path) {
            const at = isAddress(v.path) ? locate(v.path) : null;
            if (at)
                openFolderAt(at.path, { source: at.source });
        }
        else if (v.kind === 'view') {
            const view = fileView({ of: v.of, kinds: v.kinds ?? [], folder: v.folder ?? '', edges: v.edges ?? [], period: v.period ?? '', node: v.node ?? '', depth: v.depth });
            const cur = focusedPane();
            if (cur?.kind === 'files' && isBlank(cur)) {
                cur.filesView = view;
                render();
            }
            else {
                placeTab(makeTab(tabId++, { ...freshPane('files', placeFrom(cur)), filesView: view }));
                render();
            }
        }
        else if (v.kind === 'world') {
            openWorld(v.world);
            const cur = focusedPane();
            if (cur?.kind === 'world') {
                if (v.domain) cur.domain = v.domain;
                if (v.selected) cur.selected = v.selected;
                render();
            }
        }
        else if (v.kind === 'simulator')
            show('simulator', { ...(v.world ? { world: v.world } : {}), ...(v.domain ? { domain: v.domain } : {}), ...(v.selected ? { selected: v.selected } : {}) });
        else if (v.kind === 'devices')
            show('devices', {
                ...(v.selected ? { selected: v.selected } : {}),
                ...(v.domain ? { domain: v.domain } : {}),
                ...(v.definition ? { definition: v.definition } : {}),
                ...(v.worldKind ? { worldKind: v.worldKind } : {}),
                ...(v.host ? { host: v.host } : {}),
                ...(v.hosts ? { hosts: true } : {}),
            });
        else if (v.kind === 'settings')
            openSettingsPage(v.section ?? 'appearance');
        else if (['wiring', 'workflows', 'computer', 'postal', 'questions', 'share-links', 'keybindings', 'terminal'].includes(v.kind))
            show(v.kind, { ...(v.world ? { world: v.world } : {}), ...(v.session ? { session: v.session } : {}), ...(v.host ? { host: v.host } : {}) });
        else if (v.kind === 'page' && v.route)
            openPage(v.route);
    }
    const o = state.overlay;
    if (o) {
        if (o.kind === 'search')
            openSearchSheet({ query: o.query ?? '' });
        else if (o.kind === 'graph')
            openGraphSheet({ section: o.section ?? 'space', query: o.query ?? '', pinned: o.pin ?? null, camera: o.cam ?? null, kinds: o.kinds ?? null, edges: o.edges ?? null, period: o.period ?? '', folder: o.folder ?? null, node: o.node ?? null });
        else if (o.kind === 'connections')
            openConnections({ route: o.route ?? null });
        else if (o.kind === 'edit-requests')
            openEditRequests(o.id ?? null);
        else if (o.kind === 'palette')
            showPalette(o.mode ?? 'files', { query: o.query ?? '' });
        else if (o.kind === 'welcome')
            openWelcome();
        else if (o.kind === 'downloads')
            void act(showDownloads)();
    }
    else if (source === 'hashchange' || source === 'popstate') {
        if (paletteState()?.open)
            closePalette();
        openSheetNow()?.close({ force: true });
        if (v?.kind !== 'settings')
            hideSettingsModal();
        if (welcomeOpen)
            welcomeOpen.close();
    }
}
function connectUrlSync() {
    urlSync = createUrlSync({
        win: window,
        readState: readUrlState,
        applyState: applyUrlState,
        enabled: () => booted && !share.token && !present,
        debounceMs: 180,
    });
    onSheetChange(s => { if (s)
        hideSettingsModal(); urlSync?.sync({ immediate: true }); });
}
/**
 * A phone's navigation stack, and a browser page's, is the browser's history (tab-home.js): each entry names its tab,
 * opening pushes one (placeTab), and back, the browser's or the OS's (the phone app's web view maps iOS's swipe and
 * Android's back key to it), pops to the entry's tab. The page's first entry names the tab in front.
 */
function connectStack() {
    let overlayOnly = false;
    addEventListener('popstate', e => { overlayOnly = popOverlay(e); });
    if (tabPlace === 'titlebar' || share.token)
        return;
    history.replaceState({ tab: activeId }, '', location.pathname + location.search + location.hash);
    // A pop that only closed a drawer or a sheet (syncOverlay) leaves the stack as it is.
    addEventListener('popstate', e => {
        if (!overlayOnly)
            backToTab(e.state?.tab);
        urlSync?.onPopState(e);
    });
}
function connectDeepLinks() {
    let handled = false;
    const open = (link, via) => {
        const target = openTarget(link);
        if (!target)
            return void toast(l10n('workbench.ui.via-slice-is-not-a-link', '{via}: {slice} is not a link the workbench opens', { via, slice: String(link).slice(0, 120) }), true);
        logEvent(l10n('workbench.ui.via-opened-target', '{via} opened {target}', { via, target }));
        openPage(target);
    };
    const params = new URLSearchParams(location.search), prompt = params.get('prompt');
    // ?tab=settings&section=<section>[&account=<org id>]: the settings page at a section, for example an organisation's
    // mail domains (app.commandagi.com/?tab=settings&section=mail&account=org-x; docs/settings.md § deep links).
    // A DNS provider's one-click page sends the person back here with `dc`, `state` and maybe `error` (mail-domains.js).
    const SETTINGS_PARAMS = ['section', 'account', 'dc', 'state', 'error'];
    const settingsLink = params.get('tab') === 'settings' ? `/app/settings?${new URLSearchParams(SETTINGS_PARAMS.filter(k => params.has(k)).map(k => [k, params.get(k)]))}` : null;
    const initial = params.get('open') ?? settingsLink;
    // ?prompt=<words> (a public site's prompt box). With ?make=<kind> (the writer the page names: world, design, document,
    // site, gcode; guest-writers.js) a guest's words start a thread whose writer writes one file in the guest's ~, and its
    // editor opens it (promptWriter). The page says what its box makes; no code reads the words to decide. Anyone else
    // gets the threads app with the words in its new-thread composer, handed over in sessionStorage under the key
    // threads.jsx reads (HANDED_PROMPT), to choose the world and the agent: an opened page carries no draft.
    // On the hosted site the words are never left in an empty box. An account's words start its thread at once (the
    // door the home's prompt bar uses, startHref); a guest's words that no writer answers are kept through the sign-in
    // (keepWordsForAccount). Each takes this page's view (arrive): no click asked for a tab.
    const guestWords = guestHere() ? promptedWriter(params) : null, words = prompt?.trim() || null;
    const hostedWords = site && words && !guestWords && !params.has('open') ? words : null;
    if (prompt !== null && !guestWords && !hostedWords)
        try {
            sessionStorage.setItem('commandagi-prompt', prompt);
        }
        catch { }
    // ?tab=<layout>: a page opened to show one tab (tab-home.js pageHref), read at the start; the session keeps it now.
    if (initial !== null || prompt !== null || params.has('tab')) {
        handled = true;
        for (const k of ['open', 'prompt', 'make', 'tab', ...(settingsLink ? SETTINGS_PARAMS : [])])
            params.delete(k);
        history.replaceState(history.state, '', location.pathname + (params.size ? `?${params}` : '') + location.hash);
        arrive();
        if (guestWords)
            promptWriter(guestWords.kind, guestWords.words);
        else if (hostedWords && account.signedIn)
            openPage(startHref(hostedWords));
        else if (hostedWords)
            keepWordsForAccount(hostedWords);
        else if (initial !== null || prompt !== null)
            open(initial ?? '/app/threads', 'link');
        else
            arriving = false;
    }
    else
        startKeptWords();
    addEventListener('commandagi:open', e => open(e.detail, 'notification'));
    navigator.serviceWorker?.addEventListener?.('message', e => { if (e.data?.type === 'commandagi:open')
        open(e.data.target, 'notification'); });
    window.commandagi?.onOpen?.(link => open(link, 'link'));
    linkFirst = false;
    return handled;
}
function connectAgent() {
    const token = document.querySelector('meta[name="commandagi-window"]')?.content;
    if (!token)
        return;
    // A hidden page lets its stream go and opens it again when shown (adapters/visibility.js: a browser's six
    // connections to a host are for all its tabs), so an agent's screen tools reach a page someone can see. The desktop
    // app's window keeps it: an agent drives that window minimized too.
    let events = null, timer = 0;
    const open = () => { if (!events) {
        events = new EventSource('/mcp/window/events?token=' + token);
        events.onmessage = onMessage;
    } };
    if (!globalThis.commandagi?.isDesktop)
        document.addEventListener('visibilitychange', () => { clearTimeout(timer); if (!document.hidden)
            open();
        else
            timer = setTimeout(() => { events?.close(); events = null; }, HIDDEN_RELEASE_MS); });
    if (!document.hidden || globalThis.commandagi?.isDesktop)
        open();
    async function onMessage(e) {
        const { id, name, args } = JSON.parse(e.data);
        let result, error;
        try {
            if (!agentTools[name])
                // i18n-ignore: read by agents over the screen tools
                throw Error(`unknown screen tool ${name}`);
            result = await agentTools[name](args ?? {});
        }
        catch (err) {
            error = err.message;
            toast(l10n('workbench.ui.agent-name-failed-error', 'Agent {name} failed: {error}', { name, error }), true);
        }
        await fetch('/mcp/window/reply', { method: 'POST', headers: { 'x-commandagi-window': token, 'content-type': 'application/json' }, body: JSON.stringify({ id, result, error }) });
    }
}
/**
 * Keys run commands through the keymap (keybindings.js over core/keybindings.js): each command's default keys (after
 * jterm's keymap; Mod is Command on macOS, Control elsewhere), remapped by the `workbench.keybindings` setting. A browser
 * keeps some combinations (Ctrl+T, Ctrl+W, Ctrl+Tab) for itself; the desktop app and a focused page receive them.
 * A binding's `when` clause is read against keyContext(); a combination that starts a chord applicable now waits for
 * the second (Escape, five seconds or any other key abandons it; a key that abandons a chord does nothing else).
 * Escape stays contextual (it closes the phone drawer, then cinema) and is not remappable.
 */
/** The context keys a binding's `when` clause reads (core/keybindings.js; docs/regions.md lists them). */
function keyContext(target = document.activeElement) {
    const p = focusedPane(), tab = activeTab(), c = commandContext(), file = c.file;
    return {
        ...c, inputFocus: !!target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable=false])'), cinema: !!cinema.on, zoomed: !!tab.zoom,
        paneKind: p?.kind ?? null, world: p?.kind === 'world' ? p.world ?? worldsHere(p)[0]?.id ?? null : null,
        fileExt: file && /\.[^./]+$/.test(file) ? file.slice(file.lastIndexOf('.')).toLowerCase() : null,
        editor: file ? paneEditor(p, file) ?? editorsFor(file)[0]?.id ?? null : p?.kind === 'untitled' ? p.untitled.editor : null
    };
}
let chord = null; // { first, timer, note } while the shell waits for a chord's second combination
function endChord() {
    if (!chord)
        return;
    clearTimeout(chord.timer);
    chord.note.remove();
    chord = null;
}
const ANNOTATION_UI_SEL = '.pane-ann-stage, .pane-ann-composer, .pane-ann-rail, [data-annotation-ui]';
const EDITABLE_FIELD_SEL = 'input, textarea, select, [contenteditable]:not([contenteditable=false]), [role="textbox"]';
const NATIVE_FOCUSABLE_TAGS = new Set(['A', 'AREA', 'AUDIO', 'BUTTON', 'IFRAME', 'INPUT', 'SELECT', 'SUMMARY', 'TEXTAREA', 'VIDEO']);
function isAnnotatingKeyEvent(e, deep) {
    const appRoot = document.getElementById('app');
    const host = e.target instanceof Element ? e.target : null;
    const active = document.activeElement instanceof Element ? document.activeElement : null;
    for (const node of [deep, host, active]) {
        if (!node)
            continue;
        if (node.closest?.(ANNOTATION_UI_SEL))
            return true;
        if (typeof ShadowRoot !== 'undefined' && node.getRootNode?.() instanceof ShadowRoot)
            return true;
        if (node.shadowRoot)
            return true;
        if (appRoot && node !== document.body && node !== document.documentElement && !appRoot.contains(node) && !node.closest?.('dialog, .menu, .sheet-scrim, .setm-bg, .toast, [data-cagi-overlay]')) {
            if (node.matches?.(EDITABLE_FIELD_SEL) || (node === active && !NATIVE_FOCUSABLE_TAGS.has(node.tagName) && !node.isContentEditable && !node.hasAttribute('tabindex')))
                return true;
        }
    }
    return false;
}
addEventListener('keydown', e => {
    if (!booted || e.defaultPrevented || e.isComposing)
        return;
    const path = e.composedPath?.();
    const first = path?.[0];
    const deep = first instanceof Element ? first : (first?.parentElement ?? (e.target instanceof Element ? e.target : null));
    if (isAnnotatingKeyEvent(e, deep))
        return;
    const editing = deep?.closest?.(EDITABLE_FIELD_SEL) ?? e.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable=false])');
    let run = null;
    if (e.key === 'Escape' && chord)
        run = () => endChord();
    else if (e.key === 'Escape' && drawer && isPhone() && !document.querySelector('.menu, dialog[open], .sheet-scrim, .setm-bg'))
        run = () => { drawer = null; render(); };
    else if (e.key === 'Escape' && cinema.on && !document.querySelector('.menu, dialog[open], .setm-bg'))
        run = () => toggleCinema(false);
    else if ((mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey && e.key === ',' && !chord)
        run = () => openSettings();
    else {
        const combo = keyOfEvent(e, { mac });
        if (!combo)
            return; // a modifier on its own: a chord keeps waiting
        const pressed = chord ? [chord.first, combo] : [combo], keymap = currentKeymap(), ctx = commandContext();
        const hit = keymap.resolve(pressed, keyContext(e.target), (id, b) => (!editing || keymap.firesWhileEditing(id, b.key)) && commands.applies(id, ctx));
        const waited = !!chord;
        endChord();
        if (hit?.pending) {
            e.preventDefault();
            const note = h('div', { class: 'toast chord', role: 'status' }, l10n('workbench.ui.showkey-was-pressed-waiting-for-the', '({showKey}) was pressed. Waiting for the second key of the chord…', { showKey: showKey(combo) }));
            document.body.append(note);
            chord = { first: combo, note, timer: setTimeout(endChord, 5000) };
            return;
        }
        if (hit)
            run = () => { const c = commands.all().find(x => x.id === hit.command); return c?.params ? openCommandParams(c) : commands.run(hit.command, {}, commandContext(), { remember: false }).catch(err => toast(err, true)); };
        else if (waited)
            run = () => toast(l10n('workbench.ui.the-key-combination-showkey-showkey2-is', 'The key combination ({showKey}, {showKey2}) is not a command here', { showKey: showKey(pressed[0]), showKey2: showKey(combo) }));
    }
    if (run) {
        e.preventDefault();
        run();
    }
});
// Crossing the phone breakpoint changes the whole layout; any other resize only refits the docks.
phoneQuery.addEventListener('change', () => { drawer = null; render(); });
addEventListener('resize', () => relayout());
/**
 * After focus moved to another pane (a press, keyboard focus or a scroll inside it), once the press ends: the docks
 * follow the new focus (refocus). Unless something the press did has drawn the shell again meanwhile.
 */
function settleFocus() { if (focusFrom === null)
    return; const from = focusFrom, seq = renderSeq; focusFrom = null; setTimeout(() => { if (seq === renderSeq)
    refocus(from); }); }
addEventListener('pointerup', settleFocus);
window.addEventListener('beforeunload', e => { if (anyBusy()) {
    e.preventDefault();
    e.returnValue = '';
} });
// Closing the page closes its session runs (docs/worlds-and-runs.md): streams, members and run.json get their end.
window.addEventListener('pagehide', () => closeAllNow());
// A pane's run pick is its state (docs/addresses.md § time): kept with the pane, so a new page shows what it showed.
onRunPick(paneId => {
    const pane = tabs.map(t => t.panes[paneId]).find(Boolean);
    if (pane) {
        const p = pickOf(paneId);
        if (p)
            pane.run = p;
        else
            delete pane.run;
        persistUI();
    }
    render();
});
try {
    // What the boot needs is asked for in as few rounds as it can be, not one answer after another: the bundled apps' index
    // and the file taxonomy (both memoized: registerBundled below joins them) go out beside the host's answer, and the
    // moment that is known the rest that needs only it (the door, what ships, the examples, the user level) goes out together.
    const get = readJson;
    const indexP = loadAppIndex(), kindsP = loadNodeKinds();
    const served = await fetchWithin('/host.json').then(r => r.ok ? r.json() : null).catch(() => null);
    hostInfo = served?.kind === 'local' ? served : null;
    site = served?.kind === 'hosted' ? served : null;
    // A shared file's address: the link's manifest first (one round; the hosted page preloads it). A link that answers
    // nothing (revoked, expired, never made) says so and opens nothing else.
    const shareP = share.token ? readShare(share.token) : null;
    if (hostInfo || site)
        startEarly('door', readDoor);
    const globalP = readGlobalList(), examplesP = hostInfo ? Promise.resolve(hostInfo.examples ?? []) : get('/fs/list/examples.json').catch(() => null);
    // The app a deep link (`?open=`) opens (or, on the site, the home it opens first) is fetched once what the shell paints from has
    // arrived (below), not when its pane mounts: sooner, it would share the connection with the shell's own requests.
    let dataArrived;
    const dataP = new Promise(resolve => { dataArrived = resolve; });
    void Promise.all([indexP, dataP]).then(([index]) => {
        const target = openTarget(new URLSearchParams(location.search).get('open')), hit = target && appForPage(index.apps.map(a => ({ id: a.name, pages: a.pages })), target);
        // A link to a file opens that file, not the file browser: the line is left to the file and what runs it.
        const fileLink = pathOf(target ?? '') === '/file' && !(new URLSearchParams(target.split('?')[1] ?? '').get('path') ?? '').endsWith('/');
        const id = hit ? hit.app.id : site && !fileLink && index.apps.some(a => a.name === FILE_BROWSER) ? FILE_BROWSER : null;
        if (id)
            return preloadApp(id);
        if (fileLink)
            return preloadStyles();
    }).catch(() => { });
    // cloud://home/user-commandagi, the platform account's Drive: what ships (global/) and the example folders
    // (examples/<name>/), read-only from this page's own copy; its other folders (its public libraries, media, assets)
    // from the platform. A listing that did not come is null (unknown), and the shipped drive reads it when a file is
    // asked for: never an empty one, which would read every shipped file as absent (files.js GlobalDrive). Signed out
    // on the hosted site, use a public-only AccountSource so public folders of user-commandagi remain browsable via
    // `/platform/v1/drive/public` with zero 401 console errors; signing in resets and upgrades it (realizeAccount).
    sources[SHIPPED_DRIVE] = new GlobalDrive(await globalP.catch(() => null), (await examplesP)?.map(e => e.name) ?? null, { get, account: () => new AccountSource(SHIPPED_ACCOUNT, { name: 'commandagi', token: pageToken ?? '', publicOnly: Boolean(site && !account.signedIn) }) });
    shippedRegistered();
    if (share.token) {
        share.manifest = await shareP;
        if (!share.manifest)
            // i18n-ignore: never shown — the boot's catch shows shareGone() in the reader's language
            throw Object.assign(Error('this link does not open anything'), { shareGone: true });
        document.title = `${share.manifest.title} · CommandAGI`;
        // The link is the one drive of a shared view (read-only): its root is its place, the owner's paths.
        sources[`share://${share.token}`] = new ShareSource(share.token, share.manifest);
    }
    if (hostInfo) {
        // This computer's drives: its home (a new tab starts there, ~), and each folder `host.mounts` offers. Its user
        // level (~/.commandagi) has a door of its own.
        for (const m of [{ name: 'home' }, ...(hostInfo.mounts ?? []).filter(m => m.name !== 'home')])
            sources[hostDrive(m.name)] = new HostSource(hostInfo, pageToken, m.name);
        userSource = sources[userLevel()] = new UserSource(hostInfo, pageToken, { get });
        if (navigator.storage?.getDirectory)
            sources['browser://'] = await BrowserSource.open().catch(() => null) ?? undefined;
    }
    else if (!share.token) {
        // A folder this browser opened before (and may still read) is a drive again.
        const local = await restoreLocalSource();
        if (local)
            sources[local.id] = local;
        // This browser's own storage is a drive: on the hosted site a guest's home drive (writable, so threads record), as
        // commandagi.com started every visitor in a drive of their own that lives only in this browser. Signed in, the
        // account's home is the home drive (realizeAccount registers it). Its .commandagi/ is this browser's user level.
        if (navigator.storage?.getDirectory)
            sources['browser://'] = await BrowserSource.open().catch(() => null) ?? undefined;
        userSource = sources['browser://'] ? new ScopedSource(sources['browser://'], '.commandagi') : null;
        // The folders of this browser's storage that `browser.sync` pairs with the account (sync.js pageRunner).
        if (sources['browser://']) {
            const runner = pageRunner({
                pairs: () => setting('browser.sync'), id: replicaId(), root: () => navigator.storage.getDirectory(),
                home: drive => ownAccount()?.source?.id === drive && ownAccount().source.write ? ownAccount().source : null,
            });
            // A save in this browser's storage starts a round of its pair, as the host's watch does for a host's folder.
            sources['browser://'].onWrite(path => runner.changed(path));
        }
    }
    // The cloud is asked only while signed in to it (checked at each read: sign-in finishes after the shell starts); a host
    // with no platform link has no cloud questions, and asking would only fail.
    const signedInOnly = src => ({ ...src, list: opts => (cloud.signedIn || (site && account.signedIn) ? src.list(opts) : Promise.resolve([])) });
    // Questions waiting for the person of this page (questions.js): this host's runs, and the account's cloud drives
    // when an account is signed in (the platform link on a host, the platform itself on the site).
    if (!share.token && ((hostInfo && pageToken) || site)) {
        questionOptions = {
            sources: [...(hostInfo && pageToken ? [hostQuestions(pageToken)] : []), signedInOnly(cloudQuestions(undefined, () => (pageToken ? { 'x-commandagi-window': pageToken } : {})))],
            me: () => me(), locate, open: q => openQuestion(q),
            answered: q => (q.agent && pageToken ? agentClis.answered(q.run, q.id) : Promise.resolve(null)),
        };
    }
    // Old commandagi's bundled editors and apps (dist-apps/index.json; none when the bundler never ran) join the
    // registries before settings are read and the first pane renders.
    const bundledIndex = await registerBundled({ editors: editorRegistry, apps: appRegistry }).catch(e => { console.warn('bundled apps', e); return null; });
    bundledRegisteredNow();
    if (lastAppIndexError())
        logEvent(lastAppIndexError(), true);
    // The file taxonomy "open with" classifies by (editor.byKind), bundled beside the apps.
    setNodeKinds(await kindsP);
    setPageNavigator((href, how) => {
        // An editor's "launch simulation" opens its run's conversation beside it (launchSimulation); its follow-up link
        // to that run (`/run/<run id>`) is already answered.
        const launched = /^\/run\/([^/?#]+)/.exec(href);
        if (launched && launchedRuns.has(decodeURIComponent(launched[1])))
            return true;
        return navigatePage(activeTab().focus, href, how);
    }, href => isShellPage(href) || !!appForPage(pageApps(), href));
    for (const a of appRegistry.list())
        if (a.contributes?.settings)
            try {
                defineSettings(a.id, a.contributes.settings);
            }
            catch (e) {
                console.warn(e.message);
            }
    // A bundled editor's own settings (apps.json `settings`, and its tools' options: eda.tools.track.angle), as an app's above.
    for (const meta of bundledIndex?.apps ?? [])
        if (meta.kind !== 'app' && meta.settings)
            try {
                defineSettings(meta.name, settingsFromJson(meta.name, meta.settings));
            }
            catch (e) {
                console.warn(e.message);
            }
    // Where each app's new documents go (`<app>.home.folder`, its apps.json `home.folder`): docs/home.md § where New saves.
    for (const meta of bundledIndex?.apps ?? [])
        try {
            defineSettings(meta.name, homeFolderSettings(meta.name, meta.home));
        }
        catch (e) {
            console.warn(e.message);
        }
    // Old commandagi's per-app settings (its Settings → Apps pages) that are settings.json keys, for apps whether or
    // not they were bundled here (app-settings.js); an app that declared the same key itself keeps its own.
    for (const [id, decl] of Object.entries(APP_OWN_SETTINGS))
        try {
            defineSettings(id, Object.fromEntries(Object.entries(settingsFromJson(id, decl)).filter(([key]) => !appRegistry.get(id)?.contributes?.settings?.[key] && !SETTINGS[key])));
        }
        catch (e) {
            console.warn(e.message);
        }
    // The account and everything its levels realize (realizeAccount): settings, device definitions, worlds. Again,
    // without a reload, whenever the account changes: signing in or out here, or working in another account.
    // A refusal for credits that no pane shows still offers its top-up, as a toast (top-up.js).
    watchRefusals(globalThis, (topUp, words) => toast(words || l10n('workbench.ui.top-up-refused', 'Your credits do not cover this, so nothing was done.'), true, topUp));
    await realizeAccount();
    dataArrived();
    addEventListener('commandagi:account', () => void act(reloadAccount)());
    // A part that needs an account asks for the one sign-in dialog (the agent sidebar's "Sign in": agent-dock.jsx).
    addEventListener('commandagi:sign-in', () => void openSignIn({ message: l10n('workbench.ui.sign-in-for-agents', 'Sign in to work with agents. What you made here comes with you.') }));
    // The interface language (i18n.js): workbench.locale, else the address's (a site locale's home, `/ja`), else this
    // browser's; its catalogs before any app mounts.
    const languages = () => [addressLocale(location.pathname), ...navigator.languages].filter(Boolean);
    await loadLocale(pickLocale(setting('workbench.locale'), languages())).catch(e => console.warn('i18n', e));
    onSettings(() => {
        const wanted = pickLocale(setting('workbench.locale'), languages());
        if (wanted !== currentLocale())
            void loadLocale(wanted).then(l => { toast(l10n('workbench.ui.interface-language-l', 'Interface language: {l}', { l: LOCALE_NAMES[l] ?? l })); render(); });
    });
    // There is no open project: each pane is in a folder of a drive (places.js). Pins and the folder settings follow
    // the focused pane (syncFocus), so the first draw configures them.
    booted = true;
    // The devices view records a world's run beside it (else in the folder of the pane it is drawn in: runSinkOf); a
    // terminal starts in that pane's folder on this computer.
    configureDevices({ token: () => pageToken, worldSet: () => worldSet(current()), showDesign: async addr => { places.showDesign(addr); await places.designAt(addr).catch(() => { }); await places.ready(current()).catch(() => { }); }, defs: () => defsHere(current()), calibrations: () => here(current()).calibrations ?? {}, setJointDisabled: (d, joint, opts) => writeJointDisabled(current(), d, joint, opts), current, render: () => render(), toast, act, actFiles, log: (m, error) => logEvent(m, error), runSink: world => runSinkOf(world, current()), runRoots: world => runRootsOf(world, current()), cwd: () => folderOnThisComputer(current()), folderHeader: () => folderHeaderOf(current()), me, setting, account: () => site ? account : null, cameras, empty, header });
    configureTerminals({ token: () => pageToken, folderHeader: () => folderHeaderOf(focusedPane()), openTerminal: openTerminalPane, confirm: confirmDialog, toast });
    if (share.token) {
        const at = shareAtOf(location.search);
        if (at !== null)
            seekShare(at);
        await openShare();
    }
    else {
        startFlow();
        openHandedShare();
    }
    // The devices app and the network tab: a unit opens selected in a devices pane, a channel in a devices pane of its own.
    configureDevicesApp({ panel: (paneId, p) => p ? panels.contribute(`view:${paneId}`, p) : panels.withdraw(`view:${paneId}`, 'channel'), platformSignedIn: () => !!account?.signedIn, openPeerFiles, renderDefinition, newDefinition: anchor => newDefinitionIn(focusedPane(), anchor), token: () => pageToken ?? null,worldSet: () => worldSet(current()), defs: () => defsHere(current()), current, tab: activeTab, openChannel, openMenu: (anchor, items, options) => openMenu(anchor, items, options), render: () => render(), onUrlChange: () => urlSync?.sync(), toast, act, header, empty, runRoots: world => runRootsOf(world, current()), openFile: path => openProjectFile(path), openWorld: id => id && openWorld(id), onRun, reveal: region => revealState(region), openApp: id => appRegistry.has(id) ? (show(id), true) : false, show: () => { if (current().kind !== 'devices')
            show('devices'); }, showUnit: key => { const { world: w, uid } = parseUnitKey(key); if (!worldsHere().some(x => x.id === w))
            return false; openWorld(w); current().unitCard = true; pickUnit(uid); return true; }, openGrants: () => openSettings('grants'), lead: () => setting('suggestions.lead'),
        calibrate: key => { const { world: w, uid } = parseUnitKey(key); return calibrationOf(current(), w, uid); },
        follow: (worldId, uid, channels) => { const world = worldsHere().find(w => w.id === worldId); return world ? followSection({ world, uid, channels, twinShown: paneLiveRun(activeTab().focus, worldId)?.run?.reality === 'simulation', where: 'details' }) : null; } });
    configureFollow({ headers: () => ({ 'x-commandagi-window': pageToken ?? '', ...folderHeaderOf(focusedPane()) }), worldOf: id => worldsHere().find(w => w.id === id) ?? null, write: writeFollow, openTwin, openGrants: () => openSettings('grants'), toast,
        // The digital twin runs in this page, on the world's twin run (twin-follow.js).
        // The digital twin runs on this computer's host (follow.mjs startTwin), so a page that holds the real bus keeps it.
        twin: hostTwin(() => ({ 'x-commandagi-window': pageToken ?? '', ...folderHeaderOf(focusedPane()) })) });
    configureNetwork({ token: () => pageToken ?? null, worldSet: () => worldSet(current()), defs: () => defsHere(current()), live: (world, uid, channel) => channelLive(world, uid, channel) });
    // What a time-bar action moves beyond its pane (clock.js setScope): the active tab's panes, or this window's panes
    // on the same world (the same world id in the same place's realm).
    windowClock.setGroups((pid, scope) => {
        const own = tabs.flatMap(t => Object.entries(t.panes)).find(([id]) => id === pid)?.[1];
        if (scope === 'tab')
            return Object.keys(activeTab().panes);
        if (scope === 'world' && own?.world)
            return tabs.flatMap(t => Object.entries(t.panes)).filter(([, p]) => (p.kind === 'world' || p.kind === 'simulator') && p.world === own.world).map(([id]) => id);
        return [];
    });
    // Settings and updates (settings.js): what only the shell knows. Starts the update checks (20 s, then every 6 h).
    // Configured before the first render: the palette takes commands while that render mounts its panes, and a
    // restored settings pane draws in it.
    // The folder the settings page speaks of is the focused pane's (its settings levels are the folders above it).
    void configureSettings({ host: hostInfo, railApps: () => pickerApps(), token: () => pageToken ?? '', isAdmin: () => accountIsAdmin, folder: () => { const { drive: d, cwd, folder } = placeOf(focusedPane()); return d ? { name: cwd ? cwd.split('/').pop() : d.name, address: folder, writable: !!folderSource(folder)?.write } : null; }, folderHeader: () => folderHeaderOf(focusedPane()), worldAddress: given => { const w = given ? worldNamed(given.trim()) : null; return w?.id ?? (given ? refIn(placeOf(focusedPane()).folder, given.trim()) : null); }, realizations: settingsOrder, levelWhere: r => cloud.levels.find(l => l.realization === r) ? l10n('workbench.ui.value-on-the-platform', '{value} on the platform', { value: cloud.names[r.slice(6)] ?? r.slice(6) }) : null, rerender: () => render(), showDownloads: offersDesktopApp(clientKind()) ? act(showDownloads) : null, toast,
        newTabChoices: () => [...appRegistry.list().filter(listed).map(a => [a.id, a.id === 'files' ? l10n('workbench.ui.suggested-actions-and-recent-files', 'Suggested actions and recent files') : appName(a)]), ...editorRegistry.all().filter(e => e.untitled && appOn(e.id)).flatMap(e => newDocumentRoutes(e).map(({ route, ext, own }) => [route, `new ${appLabel(e.id, e.name)} document${own ? '' : ` (${ext})`}`]))],
        openRoute: href => { if (!shellPage(href)) {
            hideSettingsModal();
            openPage(href);
        } }, openKeybindings: () => { hideSettingsModal(); show('keybindings'); }, openPage: section => openSettingsPage(section),
        mountAccount: (element, route, surface) => mountPart('account', element, { ...partContext(), route, surface }),
        // The account worked in (cloud-levels.js): the person's own or an organisation they manage; switching
        // realizes the new chain at once (reloadAccount).
        accounts: {
            current: () => { const person = account.me?.id ? `acct:user:${account.me.id}` : null; return { signedIn: !!cloud.signedIn && !!cloud.account, reason: cloud.reason ?? account.reason ?? null, account: cloud.account, person, personName: account.me?.name ?? account.me?.handle ?? person ?? 'you', name: cloud.names?.[cloud.account] ?? cloud.account, organisation: !!cloud.organisation }; },
            list: after => manageableAccounts({ token: pageToken ?? '', after, limit: 100 }),
            workIn: async id => { setWorkingAccount(id); await reloadAccount(); }
        },
        apps: () => appRegistry.list().filter(listed).map(a => ({ id: a.id, name: a.name, kind: a.render ? 'view' : 'app', settings: Object.keys(a.contributes?.settings ?? {}) })).concat(editorRegistry.all().filter(e => e.bundled || APP_CORE_SETTINGS[e.id]).map(e => ({ id: e.id, name: e.name, kind: e.bundled ? 'editor' : 'built-in', opens: e.extensions, untitled: e.untitled ?? null, settings: [] }))) });
    configureSettingsModal({
        mountConnections: (host, { route, onRouteChange, onClose }) => {
            if (route)
                connectionsRoute = route;
            const app = appForPage(pageApps(), '/app/connections')?.app;
            if (!app?.mount)
                return null;
            const dispose = mountAppIn(host, '/app/connections', () => connectionsRoute ?? '/app/connections', r => {
                connectionsRoute = r;
                onRouteChange?.(r);
                urlSync?.sync({ immediate: true });
            }, { onLeave: onClose });
            return () => { dispose?.(); refreshConnections(); };
        },
        renderConnectionsFallback: host => {
            const tab = renderConnectionsTab(host, connectionsTabContext());
            if (tab?.actions?.length) {
                const bar = h('div', { class: 'setm__connections-bar' }, ...tab.actions.map(a => button([icon(a.icon, 14), a.label], e => a.run(e), { class: 'quiet', 'data-action': a.id })));
                host.prepend(bar);
            }
            return () => refreshConnections();
        },
        onOpen: () => urlSync?.sync({ immediate: true }),
        onSectionChange: () => urlSync?.sync({ immediate: true }),
        onClose: () => urlSync?.sync({ immediate: true }),
    });
    await render();
    if (hostInfo && lastAppIndexError())
        toast(lastAppIndexError(), true);
    void prunePins();
    connectAgent();
    connectFrame();
    connectUrlSync();
    connectStack();
    const handledDeepLink = connectDeepLinks();
    if (!share.token && !present) {
        if (!handledDeepLink)
            urlSync?.restoreFromLocation();
        urlSync?.sync({ immediate: true });
    }
    void act(keepGuestDrive)();
    // First-run guides (guides.js): never for a page that acts for an agent.
    if (!share.token)
        startGuides({ agent: () => account.me?.principalType === 'agent' });
    // The page's 3D kernel warms its workers once the shell idles, so the first 3D document finds them warm.
    // Its workers are in the app bundle, which no app may have loaded yet.
    (globalThis.requestIdleCallback ?? (f => setTimeout(f, 2000)))(() => { wasmBase(); void backend().warmKernel().catch(() => 0); }, { timeout: 10000 });
}
catch (e) {
    if (e?.shareGone)
        app.replaceChildren(shareGone(location.pathname));
    else
    // i18n-ignore: runs after the locale loaded at boot (or, when that is what failed, in English)
    app.replaceChildren(h('div', { class: 'boot' }, h('h1', {}, l10n('workbench.ui.workspace-could-not-open', 'Workspace could not open')), notice(e.message, 'error')));
    console.error(e);
}

/** The digital twin's runner as follow-ui.js takes it, run by the local host (POST|GET /devices/follow). */
function hostTwin(headers) {
    const seen = new Map();
    const post = async (world, policy, action) => {
        const r = await fetch('/devices/follow', { method: 'POST', headers: { 'content-type': 'application/json', ...headers() }, body: JSON.stringify({ world: world.address ?? world.id, policy, action }) });
        if (!r.ok)
            throw Error(await r.text());
        return r.json();
    };
    const poll = async world => {
        const r = await fetch(`/devices/follow?${new URLSearchParams({ world: world.address ?? world.id })}`, { headers: headers() }).catch(() => null);
        if (r?.ok)
            for (const row of await r.json())
                seen.set(`${world.id}|${row.policy}`, row);
    };
    const timers = new Map();
    return {
        async start(world, policy) {
            const out = await post(world, policy, 'start');
            seen.set(`${world.id}|${policy}`, { policy, ...out });
            if (!timers.has(world.id))
                timers.set(world.id, setInterval(() => void poll(world), 500));
            return out;
        },
        async stop(world, policy) { return post(world, policy, 'stop'); },
        status(world, policy) { return seen.get(`${world.id}|${policy}`) ?? null; },
    };
}
