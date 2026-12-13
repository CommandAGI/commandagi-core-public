/**
 * Universal Workbench Annotations store, sidecar persistence, run bridge, editor style resolution,
 * and "Send to Agent" formatter (docs/annotations.md).
 *
 * Every annotation on ANY open file is stored in `<file>.annotations.jsonl` beside the file using
 * the exact same `annotationRecord` / `replyRecord` / `withdrawRecord` / `reassignRecord` JSONL
 * schema as run conversations (`packages/domain/world/annotations.js`). When a file lives inside
 * a run folder (`runs/<id>/...`), existing run chat annotations are bridged seamlessly on read.
 * Non-file panes (dashboards, apps, read-only shares, untitled docs) fall back cleanly to browser
 * storage or in-memory state so literally anything in the Workbench can be annotated.
 */
import {
    annotationId,
    annotationRecord,
    annotationsOf,
    anchorOf,
    anchorSummary,
    replyRecord,
    editRecord,
    withdrawRecord,
    reassignRecord,
} from '../../domain/world/annotations.js';

export const SIDECAR_SUFFIX = '.annotations.jsonl';
export const ASK_AGENT_EVENT = 'commandagi:ask-agent';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** The sidecar JSONL path beside `filePath`, or null when `filePath` is absent. */
export function sidecarPathOf(filePath) {
    if (typeof filePath !== 'string' || !filePath.trim())
        return null;
    const clean = filePath.replace(/\/+$/, '');
    return clean.endsWith(SIDECAR_SUFFIX) ? clean : `${clean}${SIDECAR_SUFFIX}`;
}

/**
 * If `filePath` is inside a run folder (`.../runs/<id>/...` or `runs/<id>/run.json`),
 * return that run's folder path so its conversation strands can be read alongside the sidecar.
 */
export function runFolderOf(filePath) {
    if (typeof filePath !== 'string' || !filePath)
        return null;
    const m = /(^|.*\/)runs\/([^/]+)(?:\/|$)/.exec(filePath);
    if (!m)
        return null;
    return `${m[1]}runs/${m[2]}`;
}

/** Parse a JSONL buffer or string into stream records, skipping blank or malformed lines. */
export function parseAnnotationsJsonl(input) {
    if (!input)
        return [];
    const text = typeof input === 'string' ? input : TEXT_DECODER.decode(input instanceof Uint8Array ? input : new Uint8Array(input));
    const records = [];
    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object')
                records.push(parsed);
        }
        catch { /* ignore malformed trailing line */ }
    }
    return records;
}

/** Serialize an array of records to JSONL bytes (UTF-8, trailing newline when non-empty). */
export function serializeAnnotationsJsonl(records) {
    if (!records?.length)
        return '';
    return records.map(r => JSON.stringify(r)).join('\n') + '\n';
}

/** Whether an annotation is resolved (answered or withdrawn). */
export function isAnnotationResolved(a) {
    if (!a)
        return false;
    return a.state === 'answered' || a.state === 'withdrawn' || !!a.withdrawn;
}

/**
 * Resolve the intuitive annotation style for any editor, app, pane kind, or file path:
 *   'vse'       — Video sequence editor (frame timecode + pin/region/draw + timeline markers)
 *   '3d'        — 3D CAD / Worlds / Sim (spatial surface raycast pin + camera bookmark)
 *   'doc'       — Docs / Markdown / Code / Plain Text (line/offset/quote margin comments)
 *   'sheet'     — Sheets / CSV / TSV / XLSX tables (cell/range anchor + corner marker)
 *   'canvas'    — Draw / Paint / Photo / EDA / PDF / Image / Decks (normalized 2D canvas marks)
 *   'universal' — Dashboards, apps, browser, mail, market, devices, ANY other pane
 */
const STYLE_BY_EDITOR = {
    video: 'vse',
    vse: 'vse',
    '3d-design': '3d',
    '3d': '3d',
    cad: '3d',
    world: '3d',
    sim: '3d',
    simulator: '3d',
    docs: 'doc',
    doc: 'doc',
    markdown: 'doc',
    text: 'doc',
    code: 'doc',
    notebook: 'doc',
    sheets: 'sheet',
    sheet: 'sheet',
    'table-editor': 'sheet',
    table: 'sheet',
    draw: 'canvas',
    paint: 'canvas',
    photo: 'canvas',
    eda: 'canvas',
    pcb: 'canvas',
    schematic: 'canvas',
    pdf: 'canvas',
    image: 'canvas',
    decks: 'canvas',
    slides: 'canvas',
};

export function annotationStyleFor({ editorId = null, appId = null, paneKind = null, filePath = null } = {}) {
    for (const candidate of [editorId, appId, paneKind]) {
        if (!candidate)
            continue;
        const key = String(candidate).toLowerCase();
        if (STYLE_BY_EDITOR[key])
            return STYLE_BY_EDITOR[key];
    }
    if (typeof filePath === 'string' && filePath) {
        const lower = filePath.toLowerCase();
        if (/\.(vid\.tsx|mp4|webm|mov|mkv|avi)$/.test(lower))
            return 'vse';
        if (/\.(3d\.tsx|3d\.py|3d\.rs|cam\.tsx|slice\.tsx|world\.tsx|sim\.tsx|step|stp|stl|glb|gltf|obj|3mf)$/.test(lower))
            return '3d';
        if (/\.(page\.tsx|md|markdown|txt|js|mjs|cjs|ts|tsx|jsx|py|rs|json|yaml|yml|toml|css|html|sh|c|cpp|h)$/.test(lower))
            return 'doc';
        if (/\.(sheet\.tsx|csv|tsv|xlsx|xls)$/.test(lower))
            return 'sheet';
        if (/\.(draw\.tsx|paint\.tsx|deck\.tsx|eda\.tsx|kicad_pcb|kicad_sch|pdf|png|jpe?g|webp|gif|svg)$/.test(lower))
            return 'canvas';
    }
    return 'universal';
}

/**
 * Default anchor kind associated with an editor annotation style.
 */
export function anchorKindForStyle(style) {
    switch (style) {
        case 'vse': return 'frame';
        case '3d': return '3d';
        case 'doc': return 'text';
        case 'sheet': return 'cell';
        case 'canvas': return 'canvas';
        default: return 'surface';
    }
}

/**
 * Build an editor-specific structured agent edit/review message from an annotation.
 * For VSE (`frame` anchor), emits the exact `video-frame-edit` schema matching `frameEditRequest`
 * / `frameEditMessage` in `packages/applets/video/src/frame-comment.ts`.
 */
export function buildAgentAnnotationMessage(annotation, { file = '', editorId = null, style = null, videoSettings = null, still = null } = {}) {
    const resolvedStyle = style ?? annotationStyleFor({ editorId, filePath: file });
    const a = annotation;
    const anchor = a?.anchor ? anchorOf(a.anchor) : null;
    // i18n-ignore: agent prompt fallback name
    const targetFile = file || a?.file || 'this view';
    const round = n => Math.round(n * 1000) / 1000;

    if (resolvedStyle === 'vse' || anchor?.kind === 'frame') {
        const width = videoSettings?.width ?? 1920;
        const height = videoSettings?.height ?? 1080;
        const fps = anchor?.kind === 'frame' && anchor.fps ? anchor.fps : (videoSettings?.fps ?? 30);
        const time = anchor?.kind === 'frame' ? round(anchor.time) : 0;
        const index = anchor?.kind === 'frame' && anchor.frameIndex !== undefined ? anchor.frameIndex : Math.round(time * fps);
        const reg = a?.region ?? (anchor?.kind === 'frame' ? anchor.region ?? null : null);
        const pt = a?.at ?? (anchor?.kind === 'frame' ? anchor.point ?? null : null);
        const drawn = a?.strokes ?? (anchor?.kind === 'frame' ? anchor.strokes ?? null : null);
        const px = p => ({ x: round(p.x * width), y: round(p.y * height) });
        const request = {
            kind: 'video-frame-edit',
            file: targetFile,
            annotation: a.id,
            frame: { time, index, width, height, fps },
            region: reg ? { x: round(reg.x * width), y: round(reg.y * height), w: round(reg.w * width), h: round(reg.h * height) } : null,
            point: pt ? px(pt) : null,
            strokes: (drawn ?? []).map(s => ({ points: s.points.map(px), ...(s.color ? { color: s.color } : {}), ...(s.width ? { width: s.width } : {}) })),
            comment: a.text,
            still: still ?? null,
        };
        return {
            request,
            text: [
                // i18n-ignore: agent edit request message matching frame-comment.ts
                `A person commented on frame ${request.frame.index} (${request.frame.time} s) of ${targetFile} and wants an edit.`,
                // i18n-ignore: agent edit request instruction matching frame-comment.ts
                'Look at the still, find the clips on that frame with video_clips_at, make the edit with the video tools (they write it into the video\'s code), then say what you changed.',
                '```json',
                JSON.stringify(request, null, 2),
                '```',
            ].join('\n'),
        };
    }

    const request = {
        kind: 'workbench-annotation-edit',
        style: resolvedStyle,
        file: targetFile,
        annotation: a.id,
        anchor: anchor ?? (a.region ? { kind: 'surface', x: a.region.x + a.region.w / 2, y: a.region.y + a.region.h / 2, region: a.region } : a.at ? { kind: 'surface', x: a.at.x, y: a.at.y } : null),
        ...(a.element ? { element: a.element } : {}),
        comment: a.text,
        ...(still ? { still } : {}),
    };
    const where = anchor ? anchorSummary(anchor) : (a.element || targetFile);
    return {
        request,
        text: [
            // i18n-ignore: structured prompt for the pane's agent
            `A person annotated ${targetFile}${where ? ` at ${where}` : ''}:`,
            `> ${a.text}`,
            '',
            // i18n-ignore: structured prompt instruction for the pane's agent
            'Please inspect this anchor and apply the requested change or respond to the annotation.',
            '```json',
            JSON.stringify(request, null, 2),
            '```',
        ].join('\n'),
    };
}

/**
 * Lightweight per-pane annotation adapter registry.
 * Editors (React via EditorAnnotationsScope or vanilla via ctx.surface.setAnnotator) register
 * their handle here by paneId so the shell's Annotate toggle and rail can coordinate seamlessly.
 */
export function createAnnotationAdapterRegistry() {
    const byPane = new Map();
    const listeners = new Set();
    const notify = paneId => {
        for (const fn of [...listeners])
            try { fn(paneId, byPane.get(paneId) ?? null); }
            catch { /* isolate listener errors */ }
    };
    return {
        set(paneId, handle) {
            if (!paneId)
                return;
            if (handle)
                byPane.set(paneId, handle);
            else
                byPane.delete(paneId);
            notify(paneId);
        },
        get(paneId) {
            return byPane.get(paneId) ?? null;
        },
        clear(paneId, handle = null) {
            if (!paneId)
                return;
            if (handle && byPane.get(paneId) !== handle)
                return;
            if (byPane.delete(paneId))
                notify(paneId);
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
    };
}

// Read run conversation records under `<runDir>/streams/chat@<replica>/records.jsonl` when available.
async function readRunBridgeRecords(source, filePath) {
    const runDir = runFolderOf(filePath);
    if (!runDir || typeof source?.list !== 'function' || typeof source?.read !== 'function')
        return [];
    try {
        const streamsDir = `${runDir}/streams`;
        const entries = await source.list(streamsDir, { missing: 'empty' }).catch(() => []);
        const strands = entries.filter(e => e.kind === 'directory' && String(e.name ?? '').startsWith('chat@'));
        const all = [];
        for (const s of strands) {
            const p = `${streamsDir}/${s.name}/records.jsonl`;
            try {
                const f = await source.read(p);
                if (f?.bytes)
                    all.push(...parseAnnotationsJsonl(f.bytes));
            }
            catch { /* missing strand file */ }
        }
        return all;
    }
    catch {
        return [];
    }
}

/**
 * Create a Workbench annotation store for any file or pane surface.
 *
 * When `source` has `read`/`write` and `path` is set, persists to `<path>.annotations.jsonl`
 * in the exact unified JSONL format. Otherwise falls back cleanly to `storage` (localStorage)
 * keyed by `storageKey`, or pure in-memory storage when no storage object is provided.
 */
export function createAnnotationStore({
    source = null,
    path = null,
    storageKey = null,
    storage = null,
    me = () => 'person:local',
    now = () => new Date().toISOString(),
    onChange = null,
} = {}) {
    const sidecarPath = sidecarPathOf(path);
    const key = storageKey ?? (sidecarPath ? `cagi:annotations:${source?.id ?? 'local'}:${sidecarPath}` : null);
    let sidecarRecords = [];
    let sidecarVersion = null;
    let runRecords = [];
    let loaded = false;
    let writing = Promise.resolve();
    const subs = new Set();
    if (typeof onChange === 'function')
        subs.add(onChange);

    const canFileRead = !!sidecarPath && typeof source?.read === 'function';
    const canFileWrite = !!sidecarPath && typeof source?.write === 'function';

    const combinedRecords = () => [...runRecords, ...sidecarRecords];
    const snapshot = () => annotationsOf(combinedRecords());
    const emit = () => {
        const list = snapshot();
        for (const fn of [...subs])
            try { fn(list); }
            catch { /* isolate */ }
        return list;
    };

    const nextSeq = () => sidecarRecords.reduce((max, r) => Math.max(max, Number.isInteger(r.seq) ? r.seq : 0), 0) + 1;
    const recordKey = r => `${r.id ?? ''}|${r.re ?? ''}|${r.kind ?? ''}|${r.t ?? ''}|${r.text ?? ''}`;
    const isConflict = e => e?.status === 412 || e?.name === 'ChangedElsewhere' || /412 changed-elsewhere/i.test(String(e?.message ?? ''));

    async function readSidecar() {
        if (!canFileRead)
            return { raw: null, version: null };
        try {
            const exists = typeof source.exists === 'function' ? await source.exists(sidecarPath).catch(() => true) : true;
            if (!exists)
                return { raw: null, version: null };
            const f = await source.read(sidecarPath);
            return { raw: f?.bytes ?? null, version: f?.version ?? null };
        }
        catch {
            return { raw: null, version: null };
        }
    }

    function saveBackup(jsonl) {
        if (storage && key) {
            try {
                storage.setItem(key, jsonl);
            }
            catch { /* quota or private mode */ }
        }
    }

    async function persist() {
        const jsonl = serializeAnnotationsJsonl(sidecarRecords);
        if (canFileWrite) {
            try {
                const res = await source.write(sidecarPath, TEXT_ENCODER.encode(jsonl), { expect: sidecarVersion });
                if (res && typeof res.version === 'string')
                    sidecarVersion = res.version;
                return;
            }
            catch (err) {
                if (isConflict(err) && canFileRead) {
                    const latest = await readSidecar();
                    const disk = parseAnnotationsJsonl(latest.raw);
                    const seen = new Set(disk.map(recordKey));
                    const merged = [...disk];
                    let seq = merged.reduce((m, r) => Math.max(m, Number.isInteger(r.seq) ? r.seq : 0), 0);
                    for (const r of sidecarRecords) {
                        if (!seen.has(recordKey(r))) {
                            seen.add(recordKey(r));
                            merged.push({ ...r, seq: ++seq });
                        }
                    }
                    sidecarRecords = merged;
                    sidecarVersion = latest.version;
                    const mergedJsonl = serializeAnnotationsJsonl(sidecarRecords);
                    const res = await source.write(sidecarPath, TEXT_ENCODER.encode(mergedJsonl), { expect: sidecarVersion });
                    if (res && typeof res.version === 'string')
                        sidecarVersion = res.version;
                    return;
                }
                // Fall back to local backup so the annotation is not lost if the drive is read-only or offline.
                saveBackup(jsonl);
                throw err;
            }
        }
        saveBackup(jsonl);
    }

    async function appendRecord(record) {
        const entry = { ...record, seq: nextSeq() };
        sidecarRecords = [...sidecarRecords, entry];
        const step = writing.then(() => persist());
        writing = step.catch(() => { /* keep queue alive after a failed write */ });
        try {
            await step;
        }
        finally {
            emit();
        }
        return entry;
    }

    async function load() {
        let raw = null;
        if (canFileRead) {
            const cur = await readSidecar();
            raw = cur.raw;
            sidecarVersion = cur.version;
        }
        else if (storage && key) {
            try {
                raw = storage.getItem(key);
            }
            catch { /* ignore */ }
        }
        sidecarRecords = parseAnnotationsJsonl(raw);
        runRecords = path && source ? await readRunBridgeRecords(source, path) : [];
        loaded = true;
        return emit();
    }

    return {
        get sidecarPath() { return sidecarPath; },
        get writable() { return canFileWrite || !!(storage && key); },
        get loaded() { return loaded; },
        load,
        records: () => combinedRecords(),
        all: () => snapshot(),
        list({ filter = 'all' } = {}) {
            const items = snapshot();
            if (filter === 'open')
                return items.filter(a => !isAnnotationResolved(a));
            if (filter === 'resolved')
                return items.filter(a => isAnnotationResolved(a));
            return items;
        },
        openCount() {
            return snapshot().filter(a => !isAnnotationResolved(a)).length;
        },
        subscribe(fn) {
            subs.add(fn);
            return () => subs.delete(fn);
        },
        /**
         * Create and persist a new annotation. Uses `answer: true` by default (unless `pin: true` is passed)
         * so annotations open cleanly in `'open'` state and transition to `'answered'`/`'withdrawn'` when resolved.
         */
        async create({ text, anchor = undefined, at = undefined, region = undefined, strokes = undefined, pin = false, answer = !pin, options = undefined, to = undefined, file = path ?? undefined, element = undefined, moment = now() }) {
            const from = typeof me === 'function' ? me() : String(me || 'person:local');
            const scope = `${source?.id ?? 'pane'}:${path ?? key ?? 'surface'}`;
            const id = await annotationId(scope, `${moment}\n${sidecarRecords.length}\n${text}`);
            // Normalize top-level `at`/`region`/`strokes` from anchor when helpful for full interop with run tools.
            const normAnchor = anchor !== undefined ? anchorOf(anchor) : null;
            const derivedAt = at ?? (normAnchor?.kind === 'frame' ? normAnchor.point : (normAnchor?.kind === 'canvas' || normAnchor?.kind === 'surface') ? { x: normAnchor.x, y: normAnchor.y } : undefined);
            const derivedRegion = region ?? (normAnchor?.kind === 'frame' || normAnchor?.kind === 'surface' ? normAnchor.region : (normAnchor?.kind === 'canvas' && normAnchor.w && normAnchor.h ? { x: normAnchor.x, y: normAnchor.y, w: normAnchor.w, h: normAnchor.h } : undefined));
            const derivedStrokes = strokes ?? (normAnchor?.kind === 'frame' || normAnchor?.kind === 'canvas' || normAnchor?.kind === 'surface' ? normAnchor.strokes : undefined);
            const rec = annotationRecord({
                id,
                from,
                text,
                moment,
                t: now(),
                pin,
                ...(answer && !pin ? { answer: true } : {}),
                ...(options ? { options } : {}),
                ...(to ? { to } : {}),
                ...(file ? { file } : {}),
                ...(element ? { element } : {}),
                ...(derivedAt ? { at: derivedAt } : {}),
                ...(derivedRegion ? { region: derivedRegion } : {}),
                ...(derivedStrokes ? { strokes: derivedStrokes } : {}),
                ...(anchor !== undefined ? { anchor } : {}),
            });
            await appendRecord(rec);
            return snapshot().find(a => a.id === id) ?? null;
        },
        async reply(id, { text = '', option = undefined, answer = false, comment = !answer && !option } = {}) {
            const from = typeof me === 'function' ? me() : String(me || 'person:local');
            const rec = replyRecord({ re: id, from, text, ...(option ? { option } : {}), t: now(), answer, comment });
            await appendRecord(rec);
            return snapshot().find(a => a.id === id) ?? null;
        },
        async edit(id, { text }) {
            const from = typeof me === 'function' ? me() : String(me || 'person:local');
            const rec = editRecord({ re: id, from, text, t: now() });
            await appendRecord(rec);
            return snapshot().find(a => a.id === id) ?? null;
        },
        async withdraw(id, { text = '' } = {}) {
            const from = typeof me === 'function' ? me() : String(me || 'person:local');
            const rec = withdrawRecord({ re: id, from, text, t: now() });
            await appendRecord(rec);
            return snapshot().find(a => a.id === id) ?? null;
        },
        async resolve(id, { text = 'Resolved' } = {}) {
            const target = snapshot().find(a => a.id === id);
            if (!target)
                return null;
            if (isAnnotationResolved(target))
                return target;
            // Withdraw marks both open questions and pins/remarks cleanly as resolved without inventing fake answers.
            return this.withdraw(id, { text });
        },
        async reopen(id, { text = 'Reopened', to = ['role:account'] } = {}) {
            const from = typeof me === 'function' ? me() : String(me || 'person:local');
            const rec = reassignRecord({ re: id, from, to, text, t: now() });
            await appendRecord(rec);
            return snapshot().find(a => a.id === id) ?? null;
        },
    };
}
