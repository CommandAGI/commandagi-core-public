/**
 * Annotations and questions on a run (docs/worlds-and-runs.md § annotations; docs/questions.md). An annotation is a note
 * in the run's conversation (streams/chat@<replica>/) that also has a moment on the run's timeline, and may point at a
 * place in a video frame, a file or an element. A **question** is an annotation that waits for an answer (options, or
 * `answer: true`): a person or an agent asks it, names who should answer it (`to`) and what it is about (a task and/or
 * a project; its thread by being in it). A demo's annotations and a thread's questions are this one record.
 *
 *   ask or remark   { t, src: 'operator', kind: 'note', from, text, annotation: { id, moment, options?, answer?, at?,
 *                     to?, task?, project?, file?, element? } }
 *   person's pin    { t, src: 'operator', kind: 'note', from: 'person:<id>', text, annotation: { id, moment, at?, pin: true } }
 *   reply           { t, src: 'operator', kind: 'note', from, text, re: <annotation id>, option? }
 *   withdrawal      { t, src: 'operator', kind: 'note', from, text, re: <annotation id>, withdrawn: true }
 *
 * `options` are strings, or `{ label, meaning }` when a choice needs its meaning said. `to` lists the assignees:
 * `person:<id>`, `agent:<id>`, `role:supervisor` (the asker's supervisor: the `supervisor` of its membership in the
 * run's members.jsonl), or `role:account` (any named principal of the account whose Drive holds the run: its person,
 * its agents, an org key, a program acting for one; each answers within its own authority, as any act of the account).
 * No `to`: any person. `task` and `project` are refs (relative to the run folder, or addresses).
 *
 * A question is **open** until it is answered: by a person's reply, or by the reply of an agent it is assigned to (an
 * agent's answer is its own act, recorded as its reply). A withdrawal by the asker or by a person before that makes it
 * **withdrawn**. `t` is when it was said (records stay in append order); `moment` is where it sits on the timeline, so
 * an answer written days later still belongs to its moment. `at` is a place in the video frame as fractions of its
 * width and height; `region` is a rectangle of it and `strokes` a drawing on it, the same way (a comment on a video frame
 * goes to the pane's agent as an edit request, docs/media.md § comments on a frame). The caller adds `seq` and `hlc` when it appends, in its own strand; a reader gives the conversation
 * of every strand, merged (sync.js mergeStrands). Pure.
 */
import { parseMemberRef } from './runs.js';
import { sha256, hex } from './seals.js';
export const TEXT_MAX = 1000;
export const REPLY_MAX = 2000;
export const OPTIONS_MAX = 9;
export const OPTION_MAX = 120;
export const MEANING_MAX = 300;
export const ASSIGNEES_MAX = 9;
export const REF_MAX = 500;
/** The form of an annotation id (annotationId). */
export const ANNOTATION_ID = /^[0-9a-f]{12}$/;
/** The roles an assignee may name instead of a principal. */
export const ROLES = ['role:supervisor', 'role:owner', 'role:account'];
const time = t => typeof t === 'string' && Number.isFinite(Date.parse(t));
const fraction = v => Number.isFinite(v) && v >= 0 && v <= 1;
export const STROKES_MAX = 64;
export const STROKE_POINTS_MAX = 512;
/** The typed anchor kinds an annotation may carry across Workbench editors. */
export const ANCHOR_KINDS = ['frame', '3d', 'text', 'cell', 'canvas', 'surface'];
/** A rectangle of the frame as fractions of its width and height, or null. */
export const regionOf = r => r && typeof r === 'object' && fraction(r.x) && fraction(r.y) && fraction(r.w) && fraction(r.h) && r.w > 0 && r.h > 0 && r.x + r.w <= 1 + 1e-9 && r.y + r.h <= 1 + 1e-9 ? { x: r.x, y: r.y, w: r.w, h: r.h } : null;
/** A drawing on the frame: strokes of points as fractions of the frame (the draw app's stroke: points, a colour, a width). */
export function strokesOf(strokes) {
    if (!Array.isArray(strokes))
        return null;
    const out = [];
    for (const s of strokes.slice(0, STROKES_MAX)) {
        const pts = Array.isArray(s?.points) ? s.points.slice(0, STROKE_POINTS_MAX).map(place) : [];
        if (pts.length && pts.every(Boolean))
            out.push({ points: pts, ...(typeof s.color === 'string' && s.color.length <= 32 ? { color: s.color } : {}), ...(Number.isFinite(s.width) && s.width > 0 ? { width: s.width } : {}) });
    }
    return out.length ? out : null;
}
/** A place in the frame, or null. */
export const place = at => at && typeof at === 'object' && fraction(at.x) && fraction(at.y) ? { x: at.x, y: at.y } : null;
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? [v[0], v[1], v[2]] : null;
const nonNegInt = v => Number.isInteger(v) && v >= 0;
const posInt = v => Number.isInteger(v) && v >= 1;
const optStr = (v, max) => typeof v === 'string' && v.trim() && count(v) <= max ? v.trim() : null;
/**
 * A typed editor-native anchor on an annotation, or null when absent or malformed.
 *
 *   frame    { kind: 'frame', time, frameIndex?, fps?, region?, point?, strokes? }
 *   3d       { kind: '3d', position: [x,y,z], normal?: [x,y,z], bodyId?, partName?, camera?: { eye, at } }
 *   text     { kind: 'text', startOffset?, endOffset?, line?, endLine?, quote? }
 *   cell     { kind: 'cell', sheet?, row, col, range?, cellRef? }
 *   canvas   { kind: 'canvas', x, y, w?, h?, page?, elementId?, strokes? }
 *   surface  { kind: 'surface', x, y, region?, strokes?, selector?, label? }
 */
export function anchorOf(a) {
    if (!a || typeof a !== 'object' || !ANCHOR_KINDS.includes(a.kind))
        return null;
    if (a.kind === 'frame') {
        if (!Number.isFinite(a.time) || a.time < 0)
            return null;
        if (a.endTime !== undefined && (!Number.isFinite(a.endTime) || a.endTime < a.time))
            return null;
        if (a.frameIndex !== undefined && !nonNegInt(a.frameIndex))
            return null;
        if (a.fps !== undefined && (!Number.isFinite(a.fps) || a.fps <= 0))
            return null;
        const region = a.region !== undefined ? regionOf(a.region) : null;
        if (a.region !== undefined && !region)
            return null;
        const point = a.point !== undefined ? place(a.point) : null;
        if (a.point !== undefined && !point)
            return null;
        const strokes = a.strokes !== undefined ? strokesOf(a.strokes) : null;
        if (a.strokes !== undefined && !strokes)
            return null;
        const trackId = a.trackId !== undefined ? optStr(a.trackId, REF_MAX) : null;
        if (a.trackId !== undefined && !trackId)
            return null;
        const trackName = a.trackName !== undefined ? optStr(a.trackName, 160) : null;
        if (a.trackName !== undefined && !trackName)
            return null;
        const clipId = a.clipId !== undefined ? optStr(a.clipId, REF_MAX) : null;
        if (a.clipId !== undefined && !clipId)
            return null;
        const clipName = a.clipName !== undefined ? optStr(a.clipName, 200) : null;
        if (a.clipName !== undefined && !clipName)
            return null;
        return {
            kind: 'frame',
            time: a.time,
            ...(a.endTime !== undefined ? { endTime: a.endTime } : {}),
            ...(a.frameIndex !== undefined ? { frameIndex: a.frameIndex } : {}),
            ...(a.fps !== undefined ? { fps: a.fps } : {}),
            ...(region ? { region } : {}),
            ...(point ? { point } : {}),
            ...(strokes ? { strokes } : {}),
            ...(trackId ? { trackId } : {}),
            ...(trackName ? { trackName } : {}),
            ...(clipId ? { clipId } : {}),
            ...(clipName ? { clipName } : {}),
        };
    }
    if (a.kind === '3d') {
        const position = vec3(a.position);
        if (!position)
            return null;
        const normal = a.normal !== undefined ? vec3(a.normal) : null;
        if (a.normal !== undefined && !normal)
            return null;
        const bodyId = a.bodyId !== undefined ? optStr(a.bodyId, REF_MAX) : null;
        if (a.bodyId !== undefined && !bodyId)
            return null;
        const partName = a.partName !== undefined ? optStr(a.partName, REF_MAX) : null;
        if (a.partName !== undefined && !partName)
            return null;
        let camera = null;
        if (a.camera !== undefined) {
            const eye = vec3(a.camera?.eye), at = vec3(a.camera?.at);
            if (!eye || !at)
                return null;
            camera = { eye, at };
        }
        return { kind: '3d', position, ...(normal ? { normal } : {}), ...(bodyId ? { bodyId } : {}), ...(partName ? { partName } : {}), ...(camera ? { camera } : {}) };
    }
    if (a.kind === 'text') {
        if (a.startOffset !== undefined && !nonNegInt(a.startOffset))
            return null;
        if (a.endOffset !== undefined && (!nonNegInt(a.endOffset) || (a.startOffset !== undefined && a.endOffset < a.startOffset)))
            return null;
        if (a.line !== undefined && !posInt(a.line))
            return null;
        if (a.endLine !== undefined && (!posInt(a.endLine) || (a.line !== undefined && a.endLine < a.line)))
            return null;
        const quote = a.quote !== undefined ? optStr(a.quote, REF_MAX) : null;
        if (a.quote !== undefined && !quote)
            return null;
        if (a.line === undefined && a.startOffset === undefined && !quote)
            return null;
        return { kind: 'text', ...(a.startOffset !== undefined ? { startOffset: a.startOffset } : {}), ...(a.endOffset !== undefined ? { endOffset: a.endOffset } : {}), ...(a.line !== undefined ? { line: a.line } : {}), ...(a.endLine !== undefined ? { endLine: a.endLine } : {}), ...(quote ? { quote } : {}) };
    }
    if (a.kind === 'cell') {
        if (!nonNegInt(a.row) || !nonNegInt(a.col))
            return null;
        const sheet = a.sheet !== undefined ? optStr(a.sheet, 120) : null;
        if (a.sheet !== undefined && !sheet)
            return null;
        const range = a.range !== undefined ? optStr(a.range, 64) : null;
        if (a.range !== undefined && !range)
            return null;
        const cellRef = a.cellRef !== undefined ? optStr(a.cellRef, 32) : null;
        if (a.cellRef !== undefined && !cellRef)
            return null;
        return { kind: 'cell', row: a.row, col: a.col, ...(sheet ? { sheet } : {}), ...(range ? { range } : {}), ...(cellRef ? { cellRef } : {}) };
    }
    if (a.kind === 'canvas') {
        if (!fraction(a.x) || !fraction(a.y))
            return null;
        if (a.w !== undefined && (!Number.isFinite(a.w) || a.w <= 0 || a.x + a.w > 1 + 1e-9))
            return null;
        if (a.h !== undefined && (!Number.isFinite(a.h) || a.h <= 0 || a.y + a.h > 1 + 1e-9))
            return null;
        if (a.page !== undefined && !posInt(a.page))
            return null;
        const elementId = a.elementId !== undefined ? optStr(a.elementId, REF_MAX) : null;
        if (a.elementId !== undefined && !elementId)
            return null;
        const strokes = a.strokes !== undefined ? strokesOf(a.strokes) : null;
        if (a.strokes !== undefined && !strokes)
            return null;
        return { kind: 'canvas', x: a.x, y: a.y, ...(a.w !== undefined ? { w: a.w } : {}), ...(a.h !== undefined ? { h: a.h } : {}), ...(a.page !== undefined ? { page: a.page } : {}), ...(elementId ? { elementId } : {}), ...(strokes ? { strokes } : {}) };
    }
    if (a.kind === 'surface') {
        if (!fraction(a.x) || !fraction(a.y))
            return null;
        const region = a.region !== undefined ? regionOf(a.region) : null;
        if (a.region !== undefined && !region)
            return null;
        const strokes = a.strokes !== undefined ? strokesOf(a.strokes) : null;
        if (a.strokes !== undefined && !strokes)
            return null;
        const selector = a.selector !== undefined ? optStr(a.selector, REF_MAX) : null;
        if (a.selector !== undefined && !selector)
            return null;
        const label = a.label !== undefined ? optStr(a.label, 200) : null;
        if (a.label !== undefined && !label)
            return null;
        return { kind: 'surface', x: a.x, y: a.y, ...(region ? { region } : {}), ...(strokes ? { strokes } : {}), ...(selector ? { selector } : {}), ...(label ? { label } : {}) };
    }
    return null;
}
/** A short human-readable label for a typed anchor (badges, tooltips, agent prompts). */
export function anchorSummary(anchor) {
    const a = anchorOf(anchor);
    if (!a)
        return '';
    if (a.kind === 'frame') {
        const fmt = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;
        const span = a.endTime !== undefined && a.endTime > a.time + 0.01
            ? `${fmt(a.time)}–${fmt(a.endTime)}`
            : `${fmt(a.time)}${a.frameIndex !== undefined ? ` · f${a.frameIndex}` : ''}`;
        const target = [a.trackName, a.clipName].filter(Boolean).join(' · ');
        return target ? `${span} · ${target}` : span;
    }
    if (a.kind === '3d') {
        const coords = a.position.map(n => Math.round(n * 10) / 10).join(', ');
        return `${a.partName ?? a.bodyId ?? '3D'} (${coords})`;
    }
    if (a.kind === 'text') {
        const ln = a.line !== undefined ? (a.endLine && a.endLine !== a.line ? `Ln ${a.line}–${a.endLine}` : `Ln ${a.line}`) : '';
        const q = a.quote ? `"${a.quote.length > 36 ? a.quote.slice(0, 36) + '…' : a.quote}"` : '';
        return [ln, q].filter(Boolean).join(' · ') || `Offset ${a.startOffset}`;
    }
    if (a.kind === 'cell') {
        const ref = a.range ?? a.cellRef ?? `R${a.row + 1}C${a.col + 1}`;
        return a.sheet ? `${a.sheet}!${ref}` : ref;
    }
    if (a.kind === 'canvas') {
        const parts = [];
        if (a.page)
            parts.push(`p.${a.page}`);
        if (a.elementId)
            parts.push(a.elementId);
        parts.push(`${Math.round(a.x * 100)}%, ${Math.round(a.y * 100)}%`);
        return parts.join(' · ');
    }
    const xy = `${Math.round(a.x * 100)}%, ${Math.round(a.y * 100)}%`;
    return a.label ? `${a.label} · ${xy}` : xy;
}
/**
 * An annotation's id: its scope (a journey's case, or a thread's run and the time it was asked) and its words. The same
 * journey annotating the same words has the same id in every recording, so an agent finds the answer again after it
 * records the journey anew. A pin passes its moment in `text` too, so two pins with the same words stay two.
 */
export const annotationId = async (scope, text) => hex(await sha256(`${scope}\n${text}`)).slice(0, 12);
/** A text's length in characters (Unicode code points), as the declared forms' patterns count it (review-operations.js). */
const count = text => [...text].length;
function words(text, max) {
    if (typeof text !== 'string' || !text.trim() || count(text) > max)
        throw Error(`an annotation needs 1 to ${max} characters`);
    return text.trim();
}
const short = (v, max, what) => {
    if (typeof v !== 'string' || !v.trim() || count(v) > max)
        throw Error(`${what}: 1 to ${max} characters`);
    return v.trim();
};
/** An option as written: a string, or { label, meaning }. → its label. */
export const optionLabel = o => typeof o === 'string' ? o : o?.label;
function option(o) {
    if (typeof o === 'string')
        return short(o, OPTION_MAX, 'an option');
    if (!o || typeof o !== 'object' || Object.keys(o).some(k => k !== 'label' && k !== 'meaning'))
        throw Error('an option is a string or { label, meaning }');
    const label = short(o.label, OPTION_MAX, 'an option\'s label');
    return o.meaning === undefined || o.meaning === '' ? label : { label, meaning: short(o.meaning, MEANING_MAX, 'an option\'s meaning') };
}
/** An assignee: person:<id>, agent:<id> or a role (ROLES). Throws on another. */
export function assignee(ref) {
    if (ROLES.includes(ref))
        return ref;
    const who = parseMemberRef(ref);
    if (who.kind === 'contract')
        throw Error('an assignee is a person, an agent or a role');
    return ref;
}
/**
 * An annotation record: by an agent or a person (a question or a remark), or a person's own pin (`pin: true`). `to`,
 * `task`, `project`, `file`, `element` make it a question with assignees and a scope. Throws on a bad shape.
 */
export function annotationRecord({ id, from, text, moment, t = moment, options, answer, at, region, strokes, anchor, pin = false, to, task, project, file, element }) {
    if (!ANNOTATION_ID.test(id ?? ''))
        throw Error('an annotation id is 12 hex characters (annotationId)');
    const who = parseMemberRef(from);
    if (!time(moment) || !time(t))
        throw Error('an annotation needs an ISO moment');
    if (options !== undefined && (!Array.isArray(options) || options.length > OPTIONS_MAX))
        throw Error(`options: at most ${OPTIONS_MAX} strings of at most ${OPTION_MAX} characters`);
    const choices = (options ?? []).map(option);
    if (new Set(choices.map(optionLabel)).size !== choices.length)
        throw Error('options: each label once');
    if (at !== undefined && !place(at))
        throw Error('at: { x, y } as fractions of the frame');
    if (region !== undefined && !regionOf(region))
        throw Error('region: { x, y, w, h } as fractions of the frame');
    if (strokes !== undefined && !strokesOf(strokes))
        throw Error('strokes: lists of points as fractions of the frame');
    const normalizedAnchor = anchor !== undefined ? anchorOf(anchor) : null;
    if (anchor !== undefined && !normalizedAnchor)
        throw Error('anchor: a typed frame, 3d, text, cell, canvas or surface anchor');
    if (to !== undefined && (!Array.isArray(to) || to.length > ASSIGNEES_MAX))
        throw Error(`to: at most ${ASSIGNEES_MAX} assignees`);
    const assignees = [...new Set((to ?? []).map(assignee))];
    if (pin && (who.kind !== 'person' || choices.length || answer || assignees.length))
        throw Error('a pin is a person\'s, with no options and no assignees');
    const refs = Object.fromEntries(Object.entries({ task, project, file }).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, short(v, REF_MAX, k)]));
    const el = element === undefined || element === null || element === '' ? {} : { element: short(element, REF_MAX, 'element') };
    const expects = !pin && (answer === true || choices.length > 0 || assignees.length > 0);
    return { t, src: 'operator', kind: 'note', from, text: words(text, TEXT_MAX), annotation: { id, moment, ...(choices.length ? { options: choices } : {}), ...(expects ? { answer: true } : {}), ...(at ? { at: place(at) } : {}), ...(region ? { region: regionOf(region) } : {}), ...(strokes ? { strokes: strokesOf(strokes) } : {}), ...(normalizedAnchor ? { anchor: normalizedAnchor } : {}), ...(pin ? { pin: true } : {}), ...(assignees.length ? { to: assignees } : {}), ...refs, ...el } };
}
/**
 * A reply to an annotation: an answer (with the option chosen, if any) or a comment. A person's reply answers unless
 * marked `comment: true` (a discussion reply that keeps the annotation open). An agent's reply answers when the
 * question is assigned to it, or when it says so (`answer: true`: the agent answers on the person's behalf, and the
 * person can change it). `text` carries the answer's words, or its reason.
 */
export function replyRecord({ re, from, text = '', option, t, answer = false, comment = false }) {
    if (!ANNOTATION_ID.test(re ?? ''))
        throw Error('a reply names its annotation id');
    const who = parseMemberRef(from);
    if (!time(t))
        throw Error('a reply needs an ISO time t');
    if (option !== undefined && (typeof option !== 'string' || !option.trim() || count(option) > OPTION_MAX))
        throw Error('option: one of the annotation\'s options');
    if (typeof text !== 'string' || count(text) > REPLY_MAX || (!text.trim() && !option))
        throw Error(`a reply is an option or 1 to ${REPLY_MAX} characters`);
    return { t, src: 'operator', kind: 'note', from, text: text.trim() || option, re, ...(option ? { option: option.trim() } : {}), ...(answer && who.kind === 'agent' ? { answer: true } : {}), ...(comment ? { comment: true } : {}) };
}
/** An edit to an annotation's text. Preserves the append-only strand while updating the current wording. */
export function editRecord({ re, from, text, t }) {
    if (!ANNOTATION_ID.test(re ?? ''))
        throw Error('an edit names its annotation id');
    parseMemberRef(from);
    if (!time(t))
        throw Error('an edit needs an ISO time t');
    return { t, src: 'operator', kind: 'note', from, text: words(text, TEXT_MAX), re, edit: true };
}
/** A question taken back: by its asker, or by a person. `text` says why (optional). */
export function withdrawRecord({ re, from, text = '', t }) {
    if (!ANNOTATION_ID.test(re ?? ''))
        throw Error('a withdrawal names its annotation id');
    parseMemberRef(from);
    if (!time(t))
        throw Error('a withdrawal needs an ISO time t');
    if (typeof text !== 'string' || count(text) > REPLY_MAX)
        throw Error(`a withdrawal says why in at most ${REPLY_MAX} characters`);
    return { t, src: 'operator', kind: 'note', from, text: text.trim() || 'withdrawn', re, withdrawn: true };
}
/**
 * A question given to others: `to` its new assignees (role:owner when it is the owner's decision: money, identity,
 * accounts, legal, product direction), `text` why. It opens the question again: what was answered before it no longer
 * answers it.
 */
export function reassignRecord({ re, from, to, text, t }) {
    if (!ANNOTATION_ID.test(re ?? ''))
        throw Error('a reassignment names its annotation id');
    parseMemberRef(from);
    if (!time(t))
        throw Error('a reassignment needs an ISO time t');
    if (!Array.isArray(to) || !to.length || to.length > ASSIGNEES_MAX)
        throw Error(`to: 1 to ${ASSIGNEES_MAX} assignees`);
    return { t, src: 'operator', kind: 'note', from, text: words(text, REPLY_MAX), re, reassign: [...new Set(to.map(assignee))] };
}
/**
 * Who a question waits for, with its roles resolved: `supervisorOf(asker)` → the asker's supervisor (a ref) or null.
 * role:owner is a person. role:account names no one in particular: any named principal of the account answers it. An
 * empty list means any person or principal of the account (a question with no `to`, or a role nobody holds).
 */
export function resolvedAssignees(q, { supervisorOf = () => null } = {}) {
    return [...new Set(q.assignees.flatMap(a => a === 'role:supervisor' ? [supervisorOf(q.from)].filter(Boolean) : a === 'role:owner' || a === 'role:account' ? [] : [a]))];
}
/**
 * Why an agent may not answer or give on a question, or null (docs/questions.md § the record, only a person decides). A question
 * that waits for the owner's decision (`role:owner`) or names a person in `waitsFor` is a person's to answer or to give
 * on; an agent's own question to a person (it names nobody, so it waits for any person) is not the asker's to answer,
 * nor to give to an agent or a supervisor. A program's token (`program:<scope>`) is no person and is refused as an agent is.
 * A person is never refused. `q` as annotationsOf reads it, or a listed row (the
 * same fields); `to`: the assignees of a reassignment, when the act is one.
 */
export function agentRefusal(q, by, { to = null } = {}) {
    if (typeof by !== 'string' || !(by.startsWith('agent:') || by.startsWith('program:')))
        return null;
    if ((q.assignees ?? []).includes('role:owner'))
        return 'this question waits for the owner\'s decision: only a person answers it or gives it on';
    if ((q.waitsFor ?? []).some(w => w.startsWith('person:')))
        return 'this question waits for a person: only a person answers it or gives it on';
    if (q.from === by && !(q.waitsFor ?? []).length && (!to || to.some(a => a !== 'role:owner' && !a.startsWith('person:'))))
        return to ? 'your own question to a person goes only to a person or to the owner' : 'your own question waits for a person: you do not answer it';
    return null;
}
/** Whether a withdrawal from `from` counts: the asker's, or a person's. */
const withdraws = (q, from) => from === q.from || from.startsWith('person:');
/**
 * The annotations of a conversation, by moment: [{ id, moment, text, from, options, meanings, expectsAnswer, at, pin,
 * assignees, waitsFor, task, project, file, element, replies, answer, withdrawn, reassigned, forOwner, state }]. state:
 * 'open', 'answered', 'withdrawn', 'remark' or 'pin'. `options` are the labels; `meanings` maps a label to its meaning.
 * `waitsFor`: the assignees with roles resolved (empty: any person). `answer`: the answer that holds now — the newest
 * of a person's, else the newest of an agent's (an assignee's, or one that said it answers); `answer.from` names who
 * answered. A person can always answer over an agent. A reassignment (`reassigned`) opens it again for its new
 * assignees; `forOwner`: it waits for the owner's decision. A record of another shape is a plain message and is left
 * out; a reply to an unknown id is left out. `supervisorOf(asker)`: see resolvedAssignees. `refOf(record)`: the
 * record's identity in its strand (sync.js threadOrder, { replica, seq }), kept as `ref` on each annotation and reply,
 * so a reader can erase that one record (docs/integrity.md § erasing one record).
 */
export function annotationsOf(records, { supervisorOf, refOf = null } = {}) {
    const byId = new Map(), refs = r => { const at = refOf?.(r); return at ? { ref: at } : {}; };
    const str = v => typeof v === 'string' && v ? v : null;
    for (const r of records ?? []) {
        const a = r?.kind === 'note' && r.annotation;
        if (!a || !ANNOTATION_ID.test(a.id ?? '') || !time(a.moment) || typeof r.text !== 'string' || byId.has(a.id))
            continue;
        const opts = Array.isArray(a.options) ? a.options.filter(o => typeof optionLabel(o) === 'string') : [];
        const q = { id: a.id, moment: a.moment, t: time(r.t) ? r.t : a.moment, text: r.text, editedAt: null, from: r.from ?? 'unknown', options: opts.map(optionLabel), meanings: Object.fromEntries(opts.filter(o => typeof o === 'object' && typeof o.meaning === 'string').map(o => [o.label, o.meaning])), expectsAnswer: a.answer === true, at: place(a.at), region: regionOf(a.region), strokes: strokesOf(a.strokes), anchor: anchorOf(a.anchor), pin: a.pin === true, assignees: Array.isArray(a.to) ? a.to.filter(x => typeof x === 'string') : [], task: str(a.task), project: str(a.project), file: str(a.file), element: str(a.element), replies: [], answer: null, withdrawn: null, reassigned: null, ...refs(r) };
        q.waitsFor = resolvedAssignees(q, { supervisorOf });
        byId.set(a.id, q);
    }
    const byPerson = new Map(), byAgent = new Map();
    for (const r of records ?? []) {
        const q = r?.kind === 'note' && typeof r.text === 'string' ? byId.get(r.re) : null;
        if (!q)
            continue;
        if (r.edit === true) {
            const nextText = r.text.trim();
            if (nextText) {
                q.text = nextText;
                q.editedAt = time(r.t) ? r.t : q.editedAt;
            }
            continue;
        }
        const from = r.from ?? 'unknown', said = { t: r.t, from, text: r.text, ...(typeof r.option === 'string' ? { option: r.option } : {}), ...refs(r) };
        // An agent's answer or reassignment of what is a person's to decide is a comment (agentRefusal).
        const refused = agentRefusal(q, from, Array.isArray(r.reassign) && r.reassign.length ? { to: r.reassign.filter(x => typeof x === 'string') } : {});
        if (Array.isArray(r.reassign) && r.reassign.length && !refused) {
            q.assignees = r.reassign.filter(x => typeof x === 'string');
            q.waitsFor = resolvedAssignees(q, { supervisorOf });
            q.reassigned = { t: r.t, from, to: q.assignees, text: r.text };
            byPerson.delete(q.id);
            byAgent.delete(q.id);
            q.withdrawn = null;
            continue;
        }
        if (r.withdrawn === true) {
            if (!byPerson.has(q.id) && !byAgent.has(q.id) && !q.withdrawn && withdraws(q, from))
                q.withdrawn = { t: r.t, from, text: r.text };
            continue;
        }
        q.replies.push(said);
        // After a withdrawal, or when marked as a comment, a reply does not answer/resolve the annotation.
        if (!q.expectsAnswer || q.pin || q.withdrawn || refused || r.comment === true)
            continue;
        if (from.startsWith('person:'))
            byPerson.set(q.id, said);
        else if (q.waitsFor.includes(from) || r.answer === true)
            byAgent.set(q.id, said);
    }
    for (const q of byId.values()) {
        q.answer = byPerson.get(q.id) ?? byAgent.get(q.id) ?? null;
        q.forOwner = q.assignees.includes('role:owner');
    }
    return [...byId.values()].map(a => ({ ...a, state: a.pin ? 'pin' : !a.expectsAnswer ? 'remark' : a.answer ? 'answered' : a.withdrawn ? 'withdrawn' : 'open' }))
        .sort((a, b) => Date.parse(a.moment) - Date.parse(b.moment) || a.id.localeCompare(b.id));
}
/**
 * The section a turn's context gives its questions: the ones that wait for the caller and the ones it asked that are
 * still open, each with its id, its choices and their meanings, and what it is about. "" when there are none. `waiting`
 * and `asked` are questions as {@link annotationsOf} reads them (a cloud row with the same fields reads the same).
 */
export function questionsContext({ waiting = [], asked = [] } = {}) {
    if (!waiting.length && !asked.length)
        return '';
    const line = q => `- ${q.id} from ${q.from}: "${q.text}"` +
        (q.options?.length ? ` options: ${q.options.map(o => q.meanings?.[o] ? `${o} (${q.meanings[o]})` : o).join(' | ')}` : '') +
        (q.task ? ` [task ${q.task}]` : '') + (q.project ? ` [project ${q.project}]` : '');
    return ["QUESTIONS — records of this conversation that wait for an answer. Answer one with answer_question (its id, and one of its options or your words); your answer is recorded as your own act. Ask with ask_question (to: who should answer, e.g. role:supervisor).",
        ...(waiting.length ? ['Waiting for your answer:', ...waiting.map(line)] : []),
        ...(asked.length ? ['You asked, still open:', ...asked.map(q => `- ${q.id}: "${q.text}"${q.waitsFor?.length ? ` (for ${q.waitsFor.join(', ')})` : ' (for a person)'}`)] : [])].join('\n');
}
/** How many annotations still wait for an answer. */
export const openCount = records => annotationsOf(records).filter(a => a.state === 'open').length;
/**
 * Whether an open question waits for `who` (person:<id> or agent:<id>): it names them (a role resolved), or it names
 * nobody and `who` is a person.
 */
export function waitsFor(q, who) {
    if (q.state !== 'open')
        return false;
    return q.waitsFor.length ? q.waitsFor.includes(who) : who.startsWith('person:');
}
/**
 * The supervisor of each member of a run, from its memberships (runs.js membershipsOf): → (asker) → a ref or null.
 */
export const supervisorsOf = memberships => {
    const by = new Map((memberships ?? []).filter(m => typeof m.supervisor === 'string').map(m => [m.key, m.supervisor]));
    return asker => by.get(asker) ?? null;
};
/** The words of a question that tell it apart from another (lower case, no punctuation, words of 3 letters or more). */
const wordSet = text => new Set(String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 2));
/** How alike two questions' words are: the words both have over the words either has (0 to 1). */
export function likeness(a, b) {
    const x = wordSet(a), y = wordSet(b);
    if (!x.size && !y.size)
        return 1;
    let both = 0;
    for (const w of x)
        if (y.has(w))
            both++;
    return both / (x.size + y.size - both);
}
/** At or above this likeness, two questions of one case are one question asked again in other words. */
export const ALIKE = 0.8;
/**
 * Listed questions (each with its `run`, `id`, `t` and state; a demo's with its `case`) as one per question asked
 * (docs/questions.md § one question across runs): the same id in several runs (a journey recorded again asks it again),
 * and near-identical words in one case (or one run) about the same task and project, are one. Each group is its newest
 * copy with `copies` (every run that asks it, newest first: { run, id, t, moment, state, batch, case }) and `key`
 * (`<run>#<id>` of the newest). Its answer is the newest person's answer of any copy, else the newest agent's; with
 * none, it is as its newest copy says, with the assignees of the copy reassigned last. Newest first. Pure.
 */
export function questionGroups(rows, { alike = ALIKE } = {}) {
    const groups = [];
    const scope = q => q.case ?? q.run;
    // Words alone do not make one question: two questions about different tasks or projects stay two, so a wrong
    // merge can never hide one behind another.
    const about = q => `${q.task ?? ''}\n${q.project ?? ''}`;
    for (const q of [...rows].sort((a, b) => Date.parse(b.t) - Date.parse(a.t) || a.id.localeCompare(b.id))) {
        const g = groups.find(x => x.ids.has(q.id) || (x.scope === scope(q) && x.about === about(q) && likeness(x.text, q.text) >= alike));
        if (g) {
            g.ids.add(q.id);
            g.members.push(q);
        }
        else
            groups.push({ ids: new Set([q.id]), scope: scope(q), about: about(q), text: q.text, members: [q] });
    }
    const newestOf = list => list.reduce((best, x) => (!best || Date.parse(x.t) > Date.parse(best.t) ? x : best), null);
    return groups.map(({ members }) => {
        const head = members[0];
        const answers = members.map(m => m.answer).filter(Boolean);
        const answer = newestOf(answers.filter(a => a.from.startsWith('person:'))) ?? newestOf(answers) ?? null;
        const given = members.filter(m => m.reassigned).sort((a, b) => Date.parse(b.reassigned.t) - Date.parse(a.reassigned.t))[0] ?? null;
        return {
            ...head, ...(given ? { assignees: given.assignees, waitsFor: given.waitsFor, forOwner: given.forOwner, reassigned: given.reassigned } : {}),
            answer, state: answer ? 'answered' : head.state, key: `${head.run}#${head.id}`,
            copies: members.map(m => ({ run: m.run, id: m.id, t: m.t, moment: m.moment, state: m.state, ...(m.batch ? { batch: m.batch } : {}), ...(m.case ? { case: m.case } : {}) })),
        };
    });
}
