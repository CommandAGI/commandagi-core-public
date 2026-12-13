/**
 * Canonical registry of CommandAGI value kinds and fast (<1 ms) module manifest extractor.
 *
 * Decouples:
 *   1. Data structure / exported value kinds (what a module exports: default + named abstractions, or plain file MIME/kind)
 *   2. UX surface types (editors/views that project a value kind; multiple surfaces can project one value kind)
 *   3. File names / extensions (plain `.tsx`/`.ts`/`.jsx`/`.js`/`.mjs`/`.py`/`.rs` work first-class without compound suffixes,
 *      while compound suffixes like `.3d.tsx`, `.vid.tsx`, `.pcb.tsx` continue to work identically).
 *
 * Pure: no DOM, no Node builtins, pure ASCII in runtime strings/regexes (safe in browser, Node, and Cloudflare Workers).
 */

const CODE_LANGS = Object.freeze(['tsx', 'jsx', 'py', 'rs']);
const JS_CODE_LANGS = Object.freeze(['tsx', 'ts', 'jsx', 'js', 'mjs', 'cjs', 'mts', 'cts']);
const ALL_CODE_EXTS = Object.freeze([...JS_CODE_LANGS, 'py', 'rs']);

const legacyCode = (...heads) => Object.freeze(heads.flatMap(h => CODE_LANGS.map(l => `.${h}.${l}`)));
const legacyNames = base => Object.freeze(CODE_LANGS.map(l => `${base}.${l}`));

const freezeEntry = entry => Object.freeze({
    kind: entry.kind,
    label: entry.label,
    ...(entry.ontologyFormat ? { ontologyFormat: entry.ontologyFormat } : {}),
    previewId: entry.previewId ?? null,
    defaultSurface: entry.defaultSurface ?? null,
    surfaces: Object.freeze([...(entry.surfaces ?? [])]),
    thumbnailMode: entry.thumbnailMode ?? 'none',
    jsxRoots: Object.freeze([...(entry.jsxRoots ?? [])]),
    sdkImports: Object.freeze([...(entry.sdkImports ?? [])]),
    legacySuffixes: Object.freeze([...(entry.legacySuffixes ?? [])]),
    legacyNames: Object.freeze([...(entry.legacyNames ?? [])]),
    ...(entry.builders ? { builders: Object.freeze([...entry.builders]) } : {}),
    ...(entry.mimePrefixes ? { mimePrefixes: Object.freeze([...entry.mimePrefixes]) } : {}),
    ...(entry.mimes ? { mimes: Object.freeze([...entry.mimes]) } : {}),
    ...(entry.plain ? { plain: true } : {}),
});

/**
 * Single source of truth for every CommandAGI value kind (code-as-data abstractions and plain/binary media/data kinds).
 */
export const VALUE_KINDS = Object.freeze([
    // ── Code-as-data abstraction kinds ────────────────────────────────────────────────────────────
    freezeEntry({
        kind: 'commandagi.design',
        label: '3D design',
        previewId: '3d',
        defaultSurface: '3d',
        surfaces: ['3d', 'sim', 'node-graph', 'code'],
        thumbnailMode: 'solids',
        jsxRoots: ['design', 'part', 'assembly', 'body', 'sketch'],
        sdkImports: ['commandagi/design', '@commandagi/3d-core', 'commandagi.design', 'commandagi::design'],
        builders: ['design', 'defineDesign', 'Design', 'Part', 'Assembly'],
        legacySuffixes: legacyCode('3d'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.cam',
        label: 'Machining setup',
        ontologyFormat: 'cam',
        previewId: '3d',
        defaultSurface: '3d',
        surfaces: ['3d', 'code'],
        thumbnailMode: 'solids',
        jsxRoots: ['cam', 'machining'],
        sdkImports: ['commandagi/fab', 'commandagi/cam', 'commandagi.design.fab'],
        builders: ['cam', 'defineCam', 'Cam'],
        legacySuffixes: legacyCode('cam'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.slice',
        label: 'Print setup',
        ontologyFormat: 'slice',
        previewId: '3d',
        defaultSurface: '3d',
        surfaces: ['3d', 'code'],
        thumbnailMode: 'solids',
        jsxRoots: ['slice', 'printSetup'],
        sdkImports: ['commandagi/slice'],
        builders: ['slice', 'defineSlice', 'Slice'],
        legacySuffixes: legacyCode('slice'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.video',
        label: 'Video',
        previewId: 'video-editor',
        defaultSurface: 'video-editor',
        surfaces: ['video-editor', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['video', 'composition', 'timeline', 'sequence'],
        sdkImports: ['commandagi/video', 'commandagi.video', 'commandagi::video'],
        builders: ['video', 'defineVideo', 'makeVideo', 'Video', 'Composition'],
        legacySuffixes: legacyCode('vid'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.pcb',
        label: 'Circuit board',
        previewId: 'eda',
        defaultSurface: 'eda',
        surfaces: ['eda', '3d', 'node-graph', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['pcb', 'board'],
        sdkImports: ['commandagi/pcb', 'commandagi/eda', 'commandagi.eda', 'commandagi::eda'],
        builders: ['pcb', 'definePcb', 'board', 'Pcb', 'Board'],
        legacySuffixes: legacyCode('pcb'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.schematic',
        label: 'Schematic',
        previewId: 'eda',
        defaultSurface: 'eda',
        surfaces: ['eda', 'node-graph', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['schematic', 'sch', 'circuit'],
        sdkImports: ['commandagi/schematic', 'commandagi.schematic'],
        builders: ['schematic', 'defineSchematic', 'Schematic', 'Circuit'],
        legacySuffixes: legacyCode('sch'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.dashboard',
        label: 'Dashboard',
        ontologyFormat: 'dashboard',
        previewId: 'dashboard',
        defaultSurface: 'dashboard',
        surfaces: ['dashboard', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['dashboard'],
        sdkImports: ['commandagi/dashboard', 'commandagi.dashboard'],
        builders: ['dashboard', 'defineDashboard', 'Dashboard'],
        legacySuffixes: legacyCode('dashboard'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.world',
        label: 'World',
        ontologyFormat: 'world',
        previewId: 'world',
        defaultSurface: 'world',
        surfaces: ['world', 'sim', 'code'],
        thumbnailMode: 'solids',
        jsxRoots: ['world'],
        sdkImports: ['commandagi/world', 'commandagi.world'],
        builders: ['world', 'defineWorld', 'World'],
        legacySuffixes: [],
        legacyNames: legacyNames('world'),
    }),
    freezeEntry({
        kind: 'commandagi.device',
        label: 'Device',
        ontologyFormat: 'device',
        previewId: 'definition',
        defaultSurface: 'definition',
        surfaces: ['definition', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['device', 'definition'],
        sdkImports: ['commandagi/device', 'commandagi.device'],
        builders: ['device', 'defineDevice', 'Device', 'Definition'],
        legacySuffixes: [],
        legacyNames: legacyNames('definition'),
    }),
    freezeEntry({
        kind: 'commandagi.company',
        label: 'Company',
        previewId: null,
        defaultSurface: 'company',
        surfaces: ['company', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['company', 'Company'],
        sdkImports: ['commandagi/company', 'commandagi.company', 'commandagi::company'],
        builders: ['company', 'defineCompany', 'createCompany', 'Company'],
        legacySuffixes: legacyCode('company'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.task',
        label: 'Task',
        ontologyFormat: 'task',
        previewId: 'task',
        defaultSurface: 'projects',
        surfaces: ['projects', 'declared-form', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['task'],
        sdkImports: ['commandagi/tasks', 'commandagi.design.tasks', 'commandagi::design::tasks'],
        builders: ['task', 'defineTask', 'Task'],
        legacySuffixes: legacyCode('task'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.project',
        label: 'Project',
        ontologyFormat: 'project',
        previewId: null,
        defaultSurface: 'projects',
        surfaces: ['projects', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['project'],
        sdkImports: ['commandagi/project'],
        builders: ['project', 'defineProject', 'Project'],
        legacySuffixes: legacyCode('project'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.market',
        label: 'Market',
        ontologyFormat: 'market',
        previewId: 'market',
        defaultSurface: 'market',
        surfaces: ['market', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['market'],
        sdkImports: ['commandagi/market', 'commandagi.design.market', 'commandagi::design::market'],
        builders: ['market', 'defineMarket', 'Market'],
        legacySuffixes: ['.market.tsx', '.market.py', '.market.rs'],
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.bi',
        label: 'Business intelligence',
        previewId: null,
        defaultSurface: 'business-intelligence',
        surfaces: ['business-intelligence', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['bi', 'businessIntelligence', 'BusinessIntelligence'],
        sdkImports: ['commandagi/bi', 'commandagi/business-intelligence', '@commandagi/business-intelligence', 'commandagi.bi', 'commandagi::bi'],
        builders: ['bi', 'defineBi', 'businessIntelligence', 'BusinessIntelligence'],
        legacySuffixes: [...legacyCode('bi'), '.bi.json', '.business-intelligence.json'],
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.process',
        label: 'Process',
        previewId: null,
        defaultSurface: 'process-intelligence',
        surfaces: ['process-intelligence', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['process', 'Process'],
        sdkImports: ['commandagi/process', 'commandagi/process-intelligence', 'commandagi.process', 'commandagi::process'],
        builders: ['process', 'defineProcess', 'Process'],
        legacySuffixes: [...legacyCode('process'), '.process.json'],
        legacyNames: legacyNames('process'),
    }),
    freezeEntry({
        kind: 'commandagi.geo',
        label: 'Geo project',
        ontologyFormat: 'geo',
        previewId: 'geoeconomics',
        defaultSurface: 'geoeconomics',
        surfaces: ['geoeconomics', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['geo', 'geoProject'],
        sdkImports: ['commandagi/geo', 'commandagi.design.geo'],
        builders: ['geo', 'defineGeo', 'GeoProject'],
        legacySuffixes: legacyCode('geo'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.opgraph',
        label: 'Node graph',
        ontologyFormat: 'opgraph',
        previewId: null,
        defaultSurface: 'node-graph',
        surfaces: ['node-graph', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['opgraph', 'nodeGraph', 'NodeGraph'],
        sdkImports: ['commandagi/opgraph'],
        builders: ['opgraph', 'defineOpgraph', 'NodeGraph'],
        legacySuffixes: legacyCode('opgraph'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.draw',
        label: 'Drawing',
        previewId: 'draw',
        defaultSurface: 'draw',
        surfaces: ['draw', 'node-graph', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['draw', 'drawing', 'canvas2d', 'nest'],
        sdkImports: ['commandagi/draw', '@commandagi/2d-core', 'commandagi.draw'],
        builders: ['draw', 'drawing', 'defineDrawing', 'Drawing', 'Nest'],
        legacySuffixes: [...legacyCode('draw'), ...legacyCode('nest')],
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.paint',
        label: 'Painting',
        previewId: 'paint',
        defaultSurface: 'paint',
        surfaces: ['paint', 'node-graph', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['paint', 'painting', 'photo'],
        sdkImports: ['commandagi/paint', 'commandagi.paint'],
        builders: ['paint', 'definePaint', 'Painting', 'Photo'],
        legacySuffixes: [...legacyCode('paint'), ...legacyCode('img')],
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.doc',
        label: 'Document',
        previewId: 'docs',
        defaultSurface: 'docs',
        surfaces: ['docs', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['doc', 'page', 'document'],
        sdkImports: ['commandagi/docs', 'commandagi.docs'],
        builders: ['doc', 'page', 'defineDoc', 'Document'],
        legacySuffixes: legacyCode('page'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.deck',
        label: 'Slides',
        previewId: 'decks',
        defaultSurface: 'decks',
        surfaces: ['decks', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['deck', 'slides', 'presentation'],
        sdkImports: ['commandagi/decks', 'commandagi.decks'],
        builders: ['deck', 'defineDeck', 'Deck', 'Presentation'],
        legacySuffixes: legacyCode('deck'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.sheet',
        label: 'Spreadsheet',
        previewId: 'sheets',
        defaultSurface: 'sheets',
        surfaces: ['sheets', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['sheet', 'workbook', 'spreadsheet'],
        sdkImports: ['commandagi/sheets', 'commandagi.sheets'],
        builders: ['sheet', 'workbook', 'defineSheet', 'Workbook'],
        legacySuffixes: legacyCode('sheet'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.music',
        label: 'Song',
        previewId: 'music',
        defaultSurface: 'music',
        surfaces: ['music', 'node-graph', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['music', 'song', 'score'],
        sdkImports: ['commandagi/music', 'commandagi.music'],
        builders: ['song', 'music', 'defineSong', 'Song'],
        legacySuffixes: legacyCode('mus'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.study',
        label: 'Study',
        ontologyFormat: 'study',
        previewId: '3d',
        defaultSurface: '3d',
        surfaces: ['3d', 'code'],
        thumbnailMode: 'solids',
        jsxRoots: ['study', 'fea'],
        sdkImports: ['commandagi/study', 'commandagi.design.study', 'commandagi::design::study'],
        builders: ['study', 'defineStudy', 'Study'],
        legacySuffixes: legacyCode('study'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.firmware',
        label: 'Firmware',
        ontologyFormat: 'firmware',
        previewId: null,
        defaultSurface: 'firmware',
        surfaces: ['firmware', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['firmware'],
        sdkImports: ['commandagi/firmware', 'commandagi.design.firmware', 'commandagi::design::firmware'],
        builders: ['firmware', 'defineFirmware', 'Firmware'],
        legacySuffixes: legacyCode('firmware'),
        legacyNames: legacyNames('firmware'),
    }),
    freezeEntry({
        kind: 'commandagi.release',
        label: 'Release',
        ontologyFormat: 'release',
        previewId: null,
        defaultSurface: 'release',
        surfaces: ['release', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['release'],
        sdkImports: ['commandagi/release'],
        builders: ['release', 'defineRelease', 'Release'],
        legacySuffixes: legacyCode('release'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.instance',
        label: 'Product instance',
        ontologyFormat: 'instance',
        previewId: null,
        defaultSurface: 'instance',
        surfaces: ['instance', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['instance'],
        sdkImports: ['commandagi/instance'],
        builders: ['instance', 'defineInstance', 'Instance'],
        legacySuffixes: legacyCode('instance'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.calibration',
        label: 'Calibration',
        ontologyFormat: 'calibration',
        previewId: null,
        defaultSurface: 'calibration',
        surfaces: ['calibration', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['calibration'],
        sdkImports: ['commandagi/calibration'],
        builders: ['calibration', 'defineCalibration', 'Calibration'],
        legacySuffixes: legacyCode('calibration'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.brand',
        label: 'Brand',
        ontologyFormat: 'brand',
        previewId: null,
        defaultSurface: 'brand',
        surfaces: ['brand', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['brand'],
        sdkImports: ['commandagi/brands', 'commandagi.design.brands'],
        builders: ['brand', 'defineBrand', 'Brand'],
        legacySuffixes: legacyCode('brand'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.connector',
        label: 'Connector',
        ontologyFormat: 'connector',
        previewId: null,
        defaultSurface: 'connector',
        surfaces: ['connector', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['connector'],
        sdkImports: ['commandagi/connectors', 'commandagi.design.connectors'],
        builders: ['connector', 'defineConnector', 'Connector'],
        legacySuffixes: legacyCode('connector'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.opportunity',
        label: 'Opportunity',
        ontologyFormat: 'opportunity',
        previewId: null,
        defaultSurface: 'opportunity',
        surfaces: ['opportunity', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['opportunity'],
        sdkImports: ['commandagi/opportunities'],
        builders: ['opportunity', 'defineOpportunity', 'Opportunity'],
        legacySuffixes: legacyCode('opportunity'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.experiment',
        label: 'Experiment',
        ontologyFormat: 'experiment',
        previewId: null,
        defaultSurface: 'experiment',
        surfaces: ['experiment', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['experiment'],
        sdkImports: ['commandagi/experiment'],
        builders: ['experiment', 'defineExperiment', 'Experiment'],
        legacySuffixes: legacyCode('experiment'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.skill',
        label: 'Skill',
        ontologyFormat: 'skill',
        previewId: null,
        defaultSurface: 'skill',
        surfaces: ['skill', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['skill'],
        sdkImports: ['commandagi/skills', 'commandagi.design.skills'],
        builders: ['skill', 'defineSkill', 'Skill'],
        legacySuffixes: [],
        legacyNames: legacyNames('skill'),
    }),
    freezeEntry({
        kind: 'commandagi.agent',
        label: 'Agent',
        ontologyFormat: 'agent',
        previewId: null,
        defaultSurface: 'agents',
        surfaces: ['agents', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['agent'],
        sdkImports: ['commandagi/agents', 'commandagi.design.agents'],
        builders: ['agent', 'defineAgent', 'Agent'],
        legacySuffixes: [],
        legacyNames: legacyNames('agent'),
    }),
    freezeEntry({
        kind: 'commandagi.triggers',
        label: 'Triggers',
        ontologyFormat: 'triggers',
        previewId: null,
        defaultSurface: 'triggers',
        surfaces: ['triggers', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['triggers'],
        sdkImports: ['commandagi/triggers'],
        builders: ['triggers', 'defineTriggers', 'Triggers'],
        legacySuffixes: [],
        legacyNames: legacyNames('triggers'),
    }),
    freezeEntry({
        kind: 'commandagi.mounts',
        label: 'Connected folders',
        ontologyFormat: 'mounts',
        previewId: null,
        defaultSurface: 'mounts',
        surfaces: ['mounts', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['mounts'],
        sdkImports: ['commandagi/mounts'],
        builders: ['mounts', 'defineMounts', 'Mounts'],
        legacySuffixes: [],
        legacyNames: legacyNames('mounts'),
    }),
    freezeEntry({
        kind: 'commandagi.routing',
        label: 'Routing',
        ontologyFormat: 'routing',
        previewId: null,
        defaultSurface: 'routing',
        surfaces: ['routing', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['routing'],
        sdkImports: ['commandagi/routing', 'commandagi.design.routing'],
        builders: ['routing', 'defineRouting', 'Routing'],
        legacySuffixes: [],
        legacyNames: legacyNames('routing'),
    }),
    freezeEntry({
        kind: 'commandagi.testplan',
        label: 'Test plan',
        ontologyFormat: 'testplan',
        previewId: null,
        defaultSurface: 'testplan',
        surfaces: ['testplan', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['testplan'],
        sdkImports: ['commandagi/testplans', 'commandagi.design.testplans'],
        builders: ['testplan', 'defineTestplan', 'Testplan'],
        legacySuffixes: legacyCode('testplan'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.rollout',
        label: 'Rollout',
        ontologyFormat: 'rollout',
        previewId: null,
        defaultSurface: 'rollout',
        surfaces: ['rollout', 'declared-form', 'code'],
        thumbnailMode: 'none',
        jsxRoots: ['rollout'],
        sdkImports: ['commandagi/rollout'],
        builders: ['rollout', 'defineRollout', 'Rollout'],
        legacySuffixes: legacyCode('rollout'),
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.postal',
        label: 'Postal piece',
        ontologyFormat: 'letter',
        previewId: 'postal',
        defaultSurface: 'postal',
        surfaces: ['postal', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['letter', 'postcard', 'postal'],
        sdkImports: ['commandagi/postal', 'commandagi.design.postal'],
        builders: ['letter', 'postcard', 'defineLetter', 'Letter', 'Postcard'],
        legacySuffixes: [...legacyCode('letter'), ...legacyCode('postcard')],
        legacyNames: [],
    }),
    freezeEntry({
        kind: 'commandagi.pdf',
        label: 'PDF',
        ontologyFormat: 'pdf',
        previewId: 'pdf',
        defaultSurface: 'pdf',
        surfaces: ['pdf', 'code'],
        thumbnailMode: 'browser',
        jsxRoots: ['pdf'],
        sdkImports: ['commandagi/pdf', 'commandagi.design.pdf'],
        builders: ['pdf', 'definePdf', 'Pdf'],
        legacySuffixes: legacyCode('pdf'),
        legacyNames: [],
    }),

    // ── Plain / binary media and data kinds ───────────────────────────────────────────────────────
    freezeEntry({
        kind: 'media.image',
        label: 'Image',
        previewId: 'image',
        defaultSurface: 'image',
        surfaces: ['image', 'paint'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.ico', '.avif'],
        legacyNames: [],
        mimePrefixes: ['image/'],
        plain: true,
    }),
    freezeEntry({
        kind: 'media.video',
        label: 'Video file',
        previewId: 'video',
        defaultSurface: 'video',
        surfaces: ['video', 'video-editor'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.mp4', '.m4v', '.webm', '.mov', '.mjpeg'],
        legacyNames: [],
        mimePrefixes: ['video/'],
        plain: true,
    }),
    freezeEntry({
        kind: 'media.audio',
        label: 'Audio file',
        previewId: 'video',
        defaultSurface: 'video',
        surfaces: ['video'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac'],
        legacyNames: [],
        mimePrefixes: ['audio/'],
        plain: true,
    }),
    freezeEntry({
        kind: 'media.pdf',
        label: 'PDF file',
        previewId: 'pdf',
        defaultSurface: 'pdf',
        surfaces: ['pdf'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.pdf'],
        legacyNames: [],
        mimes: ['application/pdf'],
        plain: true,
    }),
    freezeEntry({
        kind: 'media.font',
        label: 'Font',
        previewId: 'font',
        defaultSurface: 'font',
        surfaces: ['font'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.ttf', '.otf', '.woff', '.woff2'],
        legacyNames: [],
        mimePrefixes: ['font/'],
        plain: true,
    }),
    freezeEntry({
        kind: 'media.model3d',
        label: '3D mesh',
        previewId: 'model',
        defaultSurface: 'model',
        surfaces: ['model', '3d'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.glb', '.gltf', '.stl', '.obj'],
        legacyNames: [],
        plain: true,
    }),
    freezeEntry({
        kind: 'media.cad',
        label: 'CAD model',
        previewId: '3d',
        defaultSurface: '3d',
        surfaces: ['3d'],
        thumbnailMode: 'solids',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.step', '.stp', '.iges', '.igs', '.fcstd', '.wrl', '.vrml', '.blend', '.ply', '.3mf', '.fbx', '.dae', '.usd', '.usda', '.usdc', '.usdz'],
        legacyNames: [],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.table',
        label: 'Table',
        previewId: 'table',
        defaultSurface: 'table',
        surfaces: ['table', 'sheets', 'datasets', 'text'],
        thumbnailMode: 'plain',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.csv', '.tsv', '.xlsx', '.xls', '.ods'],
        legacyNames: [],
        mimes: ['text/csv', 'text/tab-separated-values'],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.markdown',
        label: 'Markdown',
        previewId: 'doc',
        defaultSurface: 'doc',
        surfaces: ['doc', 'docs', 'code', 'text'],
        thumbnailMode: 'plain',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.md', '.markdown'],
        legacyNames: [],
        mimes: ['text/markdown'],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.rtf',
        label: 'Rich text',
        previewId: 'rtf',
        defaultSurface: 'text',
        surfaces: ['text'],
        thumbnailMode: 'plain',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.rtf'],
        legacyNames: [],
        mimes: ['application/rtf', 'text/rtf'],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.run',
        label: 'Run',
        previewId: 'run',
        defaultSurface: 'run',
        surfaces: ['run', 'text'],
        thumbnailMode: 'plain',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: [],
        legacyNames: ['run.json'],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.stream',
        label: 'Stream',
        previewId: 'stream',
        defaultSurface: 'stream',
        surfaces: ['stream', 'chart', 'text'],
        thumbnailMode: 'plain',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: [],
        legacyNames: ['records.jsonl', 'stream.json'],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.graph',
        label: 'Graph',
        previewId: 'graph-explorer',
        defaultSurface: 'graph-explorer',
        surfaces: ['graph-explorer', 'code', 'text'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.graph.json'],
        legacyNames: [],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.dataset',
        label: 'Dataset',
        previewId: 'datasets',
        defaultSurface: 'datasets',
        surfaces: ['datasets'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.parquet', '.arrow', '.feather', '.ndjson'],
        legacyNames: [],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.database',
        label: 'Database',
        previewId: 'databases',
        defaultSurface: 'databases',
        surfaces: ['databases'],
        thumbnailMode: 'browser',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.sqlite', '.sqlite3', '.db', '.duckdb'],
        legacyNames: [],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.text',
        label: 'Text',
        previewId: 'text',
        defaultSurface: 'code',
        surfaces: ['code', 'text'],
        thumbnailMode: 'none',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: ['.txt', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.log', '.xml', '.html', '.css'],
        legacyNames: [],
        mimePrefixes: ['text/'],
        plain: true,
    }),
    freezeEntry({
        kind: 'data.binary',
        label: 'Binary file',
        previewId: null,
        defaultSurface: 'binary',
        surfaces: ['binary'],
        thumbnailMode: 'none',
        jsxRoots: [],
        sdkImports: [],
        legacySuffixes: [],
        legacyNames: [],
        plain: true,
    }),
]);

// Pre-indexed O(1) lookup maps built once at module load.
export const VALUE_KIND_BY_ID = new Map(VALUE_KINDS.map(k => [k.kind, k]));
const BY_JSX_ROOT = new Map();
const BY_JSX_ROOT_LOWER = new Map();
const BY_ONTOLOGY_FORMAT = new Map();
const BY_BUILDER = new Map();
const BY_SDK_IMPORT = [];

for (const vk of VALUE_KINDS) {
    if (vk.ontologyFormat && !BY_ONTOLOGY_FORMAT.has(vk.ontologyFormat))
        BY_ONTOLOGY_FORMAT.set(vk.ontologyFormat, vk);
    for (const root of vk.jsxRoots) {
        if (!BY_JSX_ROOT.has(root))
            BY_JSX_ROOT.set(root, vk);
        const low = root.toLowerCase();
        if (!BY_JSX_ROOT_LOWER.has(low))
            BY_JSX_ROOT_LOWER.set(low, vk);
    }
    for (const b of vk.builders ?? [])
        if (!BY_BUILDER.has(b))
            BY_BUILDER.set(b, vk);
    for (const imp of vk.sdkImports)
        BY_SDK_IMPORT.push([imp.toLowerCase(), vk]);
}
// Longer SDK import prefixes match first (e.g. commandagi/design/tasks before commandagi/design).
BY_SDK_IMPORT.sort((a, b) => b[0].length - a[0].length);

const CODE_KINDS = VALUE_KINDS.filter(k => !k.plain);
const PLAIN_KINDS = VALUE_KINDS.filter(k => k.plain);

const STREAM_PATH_RE = /(?:^|\/)runs\/[^/]+\/streams\/[^/@]+@[a-z0-9][a-z0-9-]*\/(?:records\.jsonl|stream\.json|data\.bin)$/i;

/** Look up a value kind entry by canonical id (e.g. 'commandagi.design'), or null. */
export const valueKindById = kind => (typeof kind === 'string' ? VALUE_KIND_BY_ID.get(kind) ?? null : null);

/** Look up a value kind entry by ontology format (e.g. 'task', 'world'), or null. */
export const valueKindByOntologyFormat = format => (typeof format === 'string' ? BY_ONTOLOGY_FORMAT.get(format) ?? null : null);

/** The normalized lowercase basename of a path or address. */
function baseNameOf(filePath) {
    const s = String(filePath ?? '').replace(/\\/g, '/').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
    return s.split('/').pop()?.toLowerCase() ?? '';
}

/** The normalized path without leading slash or URL scheme. */
function cleanPathOf(filePath) {
    return String(filePath ?? '').replace(/\\/g, '/').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/^\/+/, '');
}

/** The language extension of a code file ('tsx', 'ts', 'jsx', 'js', 'mjs', 'cjs', 'mts', 'cts', 'py', 'rs'), or null. */
export function codeFileLanguage(filePath) {
    const name = baseNameOf(filePath);
    const dot = name.lastIndexOf('.');
    if (dot <= 0)
        return null;
    const ext = name.slice(dot + 1);
    return ALL_CODE_EXTS.includes(ext) ? ext : null;
}

/** Whether `filePath` is a code module file (JS/TS/JSX/TSX/Python/Rust). */
export const isCodeFilePath = filePath => codeFileLanguage(filePath) !== null;

/** Compound suffix / canonical file name lookup when no explicit export root is present. */
export function valueKindForLegacyPath(filePath) {
    const name = baseNameOf(filePath);
    if (!name)
        return null;
    for (const vk of CODE_KINDS)
        if (vk.legacyNames.includes(name))
            return vk;
    let best = null;
    let bestLen = 0;
    for (const vk of CODE_KINDS) {
        for (const suf of vk.legacySuffixes) {
            if (name.length > suf.length && name.endsWith(suf) && suf.length > bestLen) {
                best = vk;
                bestLen = suf.length;
            }
        }
    }
    return best;
}

/** Value kind for an ordinary non-code file (by path, extension, or MIME). */
export function valueKindForPlainFile(filePath, mime = '') {
    const whole = cleanPathOf(filePath), name = baseNameOf(filePath);
    if (STREAM_PATH_RE.test(whole))
        return VALUE_KIND_BY_ID.get('data.stream') ?? null;
    // Check compound JSON suffixes like .bi.json first.
    const compoundMatch = valueKindForLegacyPath(filePath);
    if (compoundMatch)
        return compoundMatch;
    for (const vk of PLAIN_KINDS)
        if (vk.legacyNames.includes(name))
            return vk;
    let best = null, bestLen = 0;
    for (const vk of PLAIN_KINDS) {
        for (const suf of vk.legacySuffixes) {
            if (name.length > suf.length && name.endsWith(suf) && suf.length > bestLen) {
                best = vk;
                bestLen = suf.length;
            }
        }
    }
    if (best)
        return best;
    const m = String(mime ?? '').split(';')[0].trim().toLowerCase();
    if (m) {
        for (const vk of PLAIN_KINDS) {
            if (vk.mimes?.includes(m))
                return vk;
            if (vk.mimePrefixes?.some(p => m.startsWith(p)))
                return vk;
        }
    }
    return null;
}

/** Fast deterministic FNV-1a 64-bit hex hash (zero dependencies, sync, safe in Workers/browsers/Node). */
export function fastSourceHash(input) {
    const str = typeof input === 'string' ? input : '';
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ ((c + i) & 0xff), 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Strip line and block comments without touching string literals so commented JSX/imports never match. */
function stripComments(source, lang) {
    const s = String(source ?? '');
    const isPy = lang === 'py';
    let out = '';
    let i = 0;
    const n = s.length;
    while (i < n) {
        const ch = s[i], next = s[i + 1];
        if (!isPy && ch === '/' && next === '/') {
            i += 2;
            while (i < n && s[i] !== '\n') i++;
            continue;
        }
        if (!isPy && ch === '/' && next === '*') {
            i += 2;
            while (i < n && !(s[i] === '*' && s[i + 1] === '/')) {
                if (s[i] === '\n') out += '\n';
                i++;
            }
            i += 2;
            out += ' ';
            continue;
        }
        if (isPy && ch === '#') {
            i++;
            while (i < n && s[i] !== '\n') i++;
            continue;
        }
        if (ch === '"' || ch === "'" || (!isPy && ch === '`')) {
            const quote = ch;
            // Python triple-quoted strings
            if (isPy && s[i + 1] === quote && s[i + 2] === quote) {
                out += s.slice(i, i + 3);
                i += 3;
                while (i < n && !(s[i] === quote && s[i + 1] === quote && s[i + 2] === quote)) {
                    out += s[i++];
                }
                if (i < n) { out += s.slice(i, i + 3); i += 3; }
                continue;
            }
            out += ch;
            i++;
            while (i < n) {
                const c = s[i];
                out += c;
                i++;
                if (c === '\\' && i < n) { out += s[i++]; continue; }
                if (c === quote) break;
            }
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}

/** Resolve a relative dependency specifier against `filePath` (pure POSIX path resolution). */
export function resolveDependencyPath(filePath, spec) {
    if (typeof spec !== 'string')
        return null;
    const trimmed = spec.trim();
    if (!trimmed || /^(?:https?|data|mailto|node|virtual):/i.test(trimmed))
        return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed))
        return trimmed;
    const raw = String(filePath ?? '').replace(/\\/g, '/');
    const schemeMatch = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)\/?(.*)$/i.exec(raw);
    const prefix = schemeMatch ? schemeMatch[1] : '';
    const relFrom = schemeMatch ? schemeMatch[2] : raw.replace(/^\/+/, '');
    const baseParts = trimmed.startsWith('/') ? [] : relFrom.split('/').slice(0, -1).filter(Boolean);
    for (const seg of trimmed.split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            if (!baseParts.length) return null;
            baseParts.pop();
        } else {
            baseParts.push(seg);
        }
    }
    if (!baseParts.length)
        return null;
    const joined = baseParts.join('/');
    return prefix ? `${prefix}/${joined}` : joined;
}

/** Match a root JSX tag name or explicit kind string to a canonical value kind id. */
function kindFromTag(tag) {
    if (!tag) return null;
    const exact = BY_JSX_ROOT.get(tag);
    if (exact) return exact.kind;
    const low = BY_JSX_ROOT_LOWER.get(tag.toLowerCase());
    return low ? low.kind : null;
}

/** Match an expression snippet (function body, initializer, etc.) to a value kind id. */
function classifySnippet(snippet) {
    if (!snippet) return null;
    // 1. Explicit kind property: kind: 'commandagi.design' or "kind": "commandagi.pcb"
    const explicit = /["']?kind["']?\s*:\s*["'](commandagi\.[a-z0-9_-]+)["']/.exec(snippet);
    if (explicit && VALUE_KIND_BY_ID.has(explicit[1]))
        return explicit[1];

    // 2. JSX root tag returned or directly expressed: <design ...>, <video ...>, <pcb ...>
    // Skip TypeScript generic annotations by checking for tag after return / => / = / ( / whitespace
    const jsxRe = /<([A-Za-z][A-Za-z0-9_]*)(?=[\s/>])/g;
    for (let m; (m = jsxRe.exec(snippet));) {
        const k = kindFromTag(m[1]);
        if (k) return k;
    }

    // 3. Known SDK builder calls: defineDesign(...), design(...), Design(...), Video(...), BusinessIntelligence(...)
    const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:::\s*new\s*)?\(/g;
    for (let m; (m = callRe.exec(snippet));) {
        const vk = BY_BUILDER.get(m[1]);
        if (vk) return vk.kind;
    }
    return null;
}

/** Classify an evaluated runtime graph/document object when available (highest priority). */
function classifyEvalGraph(evalGraph) {
    if (!evalGraph || typeof evalGraph !== 'object')
        return { defaultKind: null, exports: null };
    let defaultKind = null;
    if (typeof evalGraph.kind === 'string' && VALUE_KIND_BY_ID.has(evalGraph.kind))
        defaultKind = evalGraph.kind;
    else if (typeof evalGraph.defaultKind === 'string' && VALUE_KIND_BY_ID.has(evalGraph.defaultKind))
        defaultKind = evalGraph.defaultKind;
    else if (typeof evalGraph.document?.format === 'string')
        defaultKind = BY_ONTOLOGY_FORMAT.get(evalGraph.document.format)?.kind ?? null;
    else if (typeof evalGraph.format === 'string')
        defaultKind = BY_ONTOLOGY_FORMAT.get(evalGraph.format)?.kind ?? null;
    else if (typeof evalGraph.root?.tag === 'string')
        defaultKind = kindFromTag(evalGraph.root.tag);
    else if (typeof evalGraph.type === 'string')
        defaultKind = VALUE_KIND_BY_ID.has(evalGraph.type) ? evalGraph.type : kindFromTag(evalGraph.type);
    else if (typeof evalGraph.meta?.kind === 'string' && VALUE_KIND_BY_ID.has(evalGraph.meta.kind))
        defaultKind = evalGraph.meta.kind;
    else if (Array.isArray(evalGraph.nodes) && !evalGraph.document)
        defaultKind = evalGraph.meta?.opgraph ? 'commandagi.opgraph' : 'commandagi.design';

    let exports = null;
    if (evalGraph.exports && typeof evalGraph.exports === 'object') {
        exports = {};
        for (const [name, entry] of Object.entries(evalGraph.exports)) {
            const k = typeof entry === 'string' ? entry : entry?.kind;
            exports[name] = { kind: typeof k === 'string' && VALUE_KIND_BY_ID.has(k) ? k : null, name };
        }
        if (!defaultKind && exports.default?.kind)
            defaultKind = exports.default.kind;
    }
    return { defaultKind, exports };
}

/** Extract a balanced block or expression starting at `startIdx` in `code`. */
function sliceStatement(code, startIdx, maxLen = 4096) {
    const n = Math.min(code.length, startIdx + maxLen);
    let depthBrace = 0, depthParen = 0, depthBracket = 0, seenBody = false;
    for (let i = startIdx; i < n; i++) {
        const ch = code[i];
        if (ch === '"' || ch === "'" || ch === '`') {
            const q = ch;
            i++;
            while (i < n) {
                if (code[i] === '\\') { i += 2; continue; }
                if (code[i] === q) break;
                i++;
            }
            continue;
        }
        if (ch === '{') { depthBrace++; seenBody = true; }
        else if (ch === '}') {
            depthBrace--;
            if (seenBody && depthBrace <= 0 && depthParen <= 0 && depthBracket <= 0)
                return code.slice(startIdx, i + 1);
        }
        else if (ch === '(') depthParen++;
        else if (ch === ')') depthParen--;
        else if (ch === '[') depthBracket++;
        else if (ch === ']') depthBracket--;
        else if (ch === ';' && depthBrace <= 0 && depthParen <= 0 && depthBracket <= 0)
            return code.slice(startIdx, i);
    }
    return code.slice(startIdx, n);
}

/** Extract JS/TS/JSX/TSX module exports, SDK imports, and relative/JSX file dependencies. */
function analyzeJsModule(code, filePath) {
    const exportsMap = {};
    const localDecls = new Map();
    const sdkKinds = [];
    const depImports = [];
    const depsSet = new Set();

    const addDep = (rawRef, symbols, via) => {
        const resolved = resolveDependencyPath(filePath, rawRef);
        if (!resolved) return;
        depsSet.add(resolved);
        depImports.push({ target: resolved, symbols, via });
    };

    // 1. Scan ES imports & re-exports for SDK hints and relative file deps (with imported symbol names).
    const importRe = /(?:^|[\s;}])(import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']|(?:^|[\s;}])import\s+["']([^"']+)["']|(?<![.$\w])import\(\s*["']([^"']+)["']\s*\)/g;
    for (let m; (m = importRe.exec(code));) {
        const clause = m[2] ?? '';
        const spec = m[3] ?? m[4] ?? m[5] ?? '';
        if (!spec) continue;
        if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/') || /^[a-z][a-z0-9+.-]*:\/\//i.test(spec)) {
            const symbols = parseImportedSymbols(clause, !m[3]);
            addDep(spec, symbols, 'import');
        } else {
            const low = spec.toLowerCase();
            for (const [prefix, vk] of BY_SDK_IMPORT) {
                if (low === prefix || low.startsWith(`${prefix}/`)) {
                    if (!sdkKinds.includes(vk.kind)) sdkKinds.push(vk.kind);
                    break;
                }
            }
        }
    }

    // 2. Scan JSX asset/file dependencies: <externalPart path|fileName>, <clip src>, <composition src>, <item ref>, <unit device>, etc.
    const jsxDepRe = /<(externalPart|clip|composition|video|audio|image|item|unit|bom|code|Brand|Product)\b([^>]*?)>/g;
    const attrRe = /\b(path|fileName|src|ref|device|source|file)\s*=\s*["']([^"']+)["']/g;
    for (let m; (m = jsxDepRe.exec(code));) {
        const attrs = m[2];
        attrRe.lastIndex = 0;
        for (let a; (a = attrRe.exec(attrs));) {
            const refVal = a[2];
            if (refVal && (refVal.startsWith('.') || refVal.startsWith('/') || refVal.includes('/') || /\.[a-z0-9]+$/i.test(refVal)))
                addDep(refVal, ['*'], 'jsx');
        }
    }

    // 3. Index local top-level declarations (const/let/var/function) so `export default Foo` / `export { Foo }` resolves.
    const localFnRe = /(?:^|[\n;])[ \t]*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
    for (let m; (m = localFnRe.exec(code));) {
        const body = sliceStatement(code, m.index);
        localDecls.set(m[1], classifySnippet(body));
    }
    const localVarRe = /(?:^|[\n;])[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:[^=]+)?\s*=/g;
    for (let m; (m = localVarRe.exec(code));) {
        const stmt = sliceStatement(code, m.index + m[0].length);
        if (!localDecls.has(m[1]) || localDecls.get(m[1]) === null)
            localDecls.set(m[1], classifySnippet(stmt));
    }

    // 4. Scan named exports: `export const x = ...`, `export function x(...)`, `export { a, b as c }`.
    const namedVarRe = /(?:^|[\n;])[ \t]*export\s+(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:[^=]+)?\s*=/g;
    for (let m; (m = namedVarRe.exec(code));) {
        const name = m[1];
        const kind = localDecls.get(name) ?? classifySnippet(sliceStatement(code, m.index + m[0].length));
        exportsMap[name] = { kind, name };
    }
    const namedFnRe = /(?:^|[\n;])[ \t]*export\s+(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
    for (let m; (m = namedFnRe.exec(code));) {
        const name = m[1];
        const kind = localDecls.get(name) ?? classifySnippet(sliceStatement(code, m.index));
        exportsMap[name] = { kind, name };
    }
    const exportListRe = /(?:^|[\n;])[ \t]*export\s*\{([^}]+)\}(?!\s*from\b)/g;
    for (let m; (m = exportListRe.exec(code));) {
        for (const item of m[1].split(',')) {
            const parts = item.trim().split(/\s+as\s+/);
            const local = parts[0]?.trim(), exported = (parts[1] ?? parts[0])?.trim();
            if (!local || !exported) continue;
            const kind = localDecls.get(local) ?? null;
            exportsMap[exported] = { kind, name: exported };
        }
    }

    // 5. Scan default export: `export default ...`
    let hasDefaultExport = false;
    let defaultKind = null;
    const defaultRe = /(?:^|[\n;])[ \t]*export\s+default\s+/g;
    const defMatch = defaultRe.exec(code);
    if (defMatch) {
        hasDefaultExport = true;
        const after = code.slice(defMatch.index + defMatch[0].length);
        // Check if `export default Identifier;`
        const identOnly = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:;|$|\n)/.exec(after);
        if (identOnly && localDecls.has(identOnly[1])) {
            defaultKind = localDecls.get(identOnly[1]);
        } else {
            const stmt = sliceStatement(code, defMatch.index + defMatch[0].length);
            defaultKind = classifySnippet(stmt);
        }
        // If still null and file imports a single unambiguous CommandAGI SDK module, use SDK hint (only because default export exists!).
        if (!defaultKind && sdkKinds.length === 1)
            defaultKind = sdkKinds[0];
        exportsMap.default = { kind: defaultKind, name: 'default' };
    } else if (exportsMap.default) {
        hasDefaultExport = true;
        defaultKind = exportsMap.default.kind;
    }

    return { hasDefaultExport, defaultKind, exports: exportsMap, deps: [...depsSet], depImports };
}

/** Parse imported symbol names from an ES import clause (e.g. `Def, { A, B as C }` -> ['default', 'A', 'B']). */
function parseImportedSymbols(clause, sideEffect) {
    if (sideEffect || !clause)
        return ['*'];
    const trimmed = clause.trim();
    if (!trimmed)
        return ['*'];
    if (trimmed.startsWith('*'))
        return ['*'];
    const syms = [];
    const braceStart = trimmed.indexOf('{'), braceEnd = trimmed.indexOf('}');
    if (braceStart >= 0 && braceEnd > braceStart) {
        const before = trimmed.slice(0, braceStart).replace(/,\s*$/, '').trim();
        if (before) syms.push('default');
        const inside = trimmed.slice(braceStart + 1, braceEnd);
        for (const part of inside.split(',')) {
            const name = part.trim().split(/\s+as\s+/)[0]?.trim();
            if (name) syms.push(name);
        }
    } else {
        syms.push('default');
    }
    return syms.length ? syms : ['*'];
}

/** Extract Python module exports, SDK imports, and relative file dependencies. */
function analyzePythonModule(code, filePath) {
    const exportsMap = {};
    const sdkKinds = [];
    const depImports = [];
    const depsSet = new Set();

    const addDep = (rawRef, symbols, via) => {
        const resolved = resolveDependencyPath(filePath, rawRef);
        if (!resolved) return;
        depsSet.add(resolved);
        depImports.push({ target: resolved, symbols, via });
    };

    // Python imports: `from commandagi.design import ...` or relative `from .part import Bracket`
    const pyImportRe = /(?:^|\n)[ \t]*(?:from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z0-9_.]+)\s+import\s+([^\n]+)|import\s+([A-Za-z0-9_.]+))/g;
    for (let m; (m = pyImportRe.exec(code));) {
        const mod = m[1] ?? m[3] ?? '';
        const names = m[2] ?? '';
        if (mod.startsWith('.')) {
            const dots = /^\.+/.exec(mod)[0].length;
            const tail = mod.slice(dots).replace(/\./g, '/');
            const prefix = dots === 1 ? './' : '../'.repeat(dots - 1);
            const syms = names.split(',').map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
            if (tail) addDep(`${prefix}${tail}.py`, syms.length ? syms : ['*'], 'import');
        } else {
            const low = mod.toLowerCase();
            for (const [prefix, vk] of BY_SDK_IMPORT) {
                if (low === prefix || low.startsWith(`${prefix}.`)) {
                    if (!sdkKinds.includes(vk.kind)) sdkKinds.push(vk.kind);
                    break;
                }
            }
        }
    }

    // Top-level assignments and functions
    let defaultKind = null;
    const assignRe = /(?:^|\n)([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\n]+)/g;
    for (let m; (m = assignRe.exec(code));) {
        const name = m[1], rhs = m[2];
        const kind = classifySnippet(rhs);
        exportsMap[name] = { kind, name };
        if (kind && /^(?:default|document|export|root|app|design|video|pcb|schematic|world|device|company|task|project|market|bi|process|dashboard|study)$/i.test(name))
            defaultKind ??= kind;
        else if (kind && !defaultKind)
            defaultKind = kind;
    }

    const defRe = /(?:^|\n)def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*(?:->\s*([A-Za-z0-9_.\[\]]+))?\s*:/g;
    for (let m; (m = defRe.exec(code));) {
        const name = m[1], retType = m[2] ?? '';
        // Grab up to the next top-level def/class or 1024 chars
        const bodyEnd = code.indexOf('\ndef ', m.index + 1);
        const body = code.slice(m.index, bodyEnd > 0 ? Math.min(bodyEnd, m.index + 1024) : m.index + 1024);
        const kind = (retType && BY_BUILDER.get(retType)?.kind) || classifySnippet(body);
        exportsMap[name] = { kind, name };
        if (kind && !defaultKind && /^(?:default|build|main|design|video|pcb|world|company|task|market|bi|process|dashboard|study)$/i.test(name))
            defaultKind = kind;
    }

    if (defaultKind)
        exportsMap.default = { kind: defaultKind, name: 'default' };
    else if (sdkKinds.length === 1 && Object.keys(exportsMap).some(n => /^(?:default|document|export|build|main)$/i.test(n))) {
        defaultKind = sdkKinds[0];
        exportsMap.default = { kind: defaultKind, name: 'default' };
    }

    return { hasDefaultExport: defaultKind !== null, defaultKind, exports: exportsMap, deps: [...depsSet], depImports };
}

/** Extract Rust module exports, SDK imports, and relative `mod` file dependencies. */
function analyzeRustModule(code, filePath) {
    const exportsMap = {};
    const sdkKinds = [];
    const depImports = [];
    const depsSet = new Set();

    const useRe = /(?:^|\n)[ \t]*use\s+([A-Za-z0-9_:]+)/g;
    for (let m; (m = useRe.exec(code));) {
        const low = m[1].toLowerCase();
        for (const [prefix, vk] of BY_SDK_IMPORT) {
            if (low === prefix || low.startsWith(`${prefix}::`)) {
                if (!sdkKinds.includes(vk.kind)) sdkKinds.push(vk.kind);
                break;
            }
        }
    }

    const modRe = /(?:^|\n)[ \t]*(?:pub\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
    for (let m; (m = modRe.exec(code));) {
        const resolved = resolveDependencyPath(filePath, `./${m[1]}.rs`);
        if (resolved) {
            depsSet.add(resolved);
            depImports.push({ target: resolved, symbols: ['*'], via: 'import' });
        }
    }

    let defaultKind = null;
    const fnRe = /(?:^|\n)[ \t]*(?:pub\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*(?:->\s*([A-Za-z0-9_:<>]+))?\s*\{/g;
    for (let m; (m = fnRe.exec(code));) {
        const name = m[1], ret = m[2]?.split('::').pop() ?? '';
        const body = sliceStatement(code, m.index + m[0].length - 1);
        const kind = (ret && BY_BUILDER.get(ret)?.kind) || classifySnippet(body);
        exportsMap[name] = { kind, name };
        if (kind && !defaultKind && /^(?:default|build|main|design|document|video|pcb|world|company|task|market|bi|process|dashboard|study)$/i.test(name))
            defaultKind = kind;
    }

    if (defaultKind)
        exportsMap.default = { kind: defaultKind, name: 'default' };
    else if (sdkKinds.length === 1 && Object.keys(exportsMap).some(n => /^(?:default|build|main)$/i.test(n))) {
        defaultKind = sdkKinds[0];
        exportsMap.default = { kind: defaultKind, name: 'default' };
    }

    return { hasDefaultExport: defaultKind !== null, defaultKind, exports: exportsMap, deps: [...depsSet], depImports };
}

/**
 * Fast (<1 ms) static classifier for a code module.
 * Precedence: evaluated graph (`evalGraph`) > static default export classification > compound suffix/name.
 */
export function classifyCodeModule(source, filePath = '', evalGraph = null) {
    const manifest = extractModuleManifest(source, filePath, evalGraph);
    return {
        filePath: manifest.filePath,
        language: manifest.language,
        isCodeAsData: manifest.isCodeAsData,
        defaultKind: manifest.defaultKind,
        valueKind: manifest.defaultKind ? valueKindById(manifest.defaultKind) : null,
        exports: manifest.exports,
        deps: manifest.deps,
        sourceHash: manifest.sourceHash,
    };
}

/**
 * Extract the full ModuleManifest for any file (code module or plain/binary file).
 *
 * Returns:
 *   { filePath, language, isCodeFile, isCodeAsData, defaultKind, exports, deps, depImports, sourceHash }
 */
export function extractModuleManifest(source, filePath = '', evalGraph = null, { mime = '' } = {}) {
    const pathStr = String(filePath ?? '');
    const language = codeFileLanguage(pathStr);
    const hasSource = typeof source === 'string';
    const sourceHash = fastSourceHash(hasSource ? source : `${pathStr}\0${mime}`);

    if (!language) {
        const plainVk = valueKindForPlainFile(pathStr, mime);
        return {
            filePath: pathStr,
            language: null,
            isCodeFile: false,
            isCodeAsData: false,
            defaultKind: plainVk?.kind ?? null,
            exports: plainVk ? { default: { kind: plainVk.kind, name: 'default' } } : {},
            deps: [],
            depImports: [],
            sourceHash,
        };
    }

    const evalClassified = classifyEvalGraph(evalGraph);
    let analyzed = { hasDefaultExport: false, defaultKind: null, exports: {}, deps: [], depImports: [] };

    if (hasSource && source.trim()) {
        const stripped = stripComments(source, language);
        if (language === 'py')
            analyzed = analyzePythonModule(stripped, pathStr);
        else if (language === 'rs')
            analyzed = analyzeRustModule(stripped, pathStr);
        else
            analyzed = analyzeJsModule(stripped, pathStr);
    }

    const exportsMap = { ...analyzed.exports, ...(evalClassified.exports ?? {}) };
    let defaultKind = evalClassified.defaultKind ?? analyzed.defaultKind ?? null;

    // Fallback to compound suffix or canonical filename (e.g. Plate.3d.tsx, world.tsx).
    if (!defaultKind) {
        const byName = valueKindForLegacyPath(pathStr);
        if (byName) {
            defaultKind = byName.kind;
            if (!exportsMap.default)
                exportsMap.default = { kind: defaultKind, name: 'default' };
        }
    } else if (!exportsMap.default) {
        exportsMap.default = { kind: defaultKind, name: 'default' };
    }

    const hasAnyTypedExport = defaultKind !== null || Object.values(exportsMap).some(e => e?.kind != null);

    return {
        filePath: pathStr,
        language,
        isCodeFile: true,
        isCodeAsData: hasAnyTypedExport,
        defaultKind,
        exports: exportsMap,
        deps: analyzed.deps,
        depImports: analyzed.depImports,
        sourceHash,
    };
}
