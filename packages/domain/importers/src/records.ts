// An importer's events as CommandAGI records (docs/records.md § 1; docs/importers.md), and a record back as the event.
// The classes are CommandAGI's catalog (packages/domain/world/schemas/conversation.js and schemas/life.js): a message
// is `message.sent` or `message.received` (`way: "export"`), a post `post.published`, a photo or a video
// `media.captured`, a page `file.changed`, a stay `place.visit`, a fix or a move `place.location`, and anything else a
// platform logged `activity.logged`. The key is the event's id, so a second import writes the same keys in either app.
// `lifeEventOf(recordOf(e))` is `e` (as JSON: an absent field and an undefined one are the same), for every importer.
// Pure: no clock, no I/O.
import type { NewEv } from './events.ts';
import { normPerson } from './events.ts';

export interface LifeRecord {
  key: string;
  class: string;
  at: string;
  about: string;
  title: string;
  data: Record<string, unknown>;
  terms: string[];
  provenance: Record<string, unknown>;
}

/** The event shape Exocortex keeps on the device (its `Ev` without `recorded` and `interp`). */
export type LifeEvent = Pick<NewEv, 'type' | 'source' | 'kind' | 'time' | 'actor' | 'people' | 'thread' | 'title' | 'text' | 'parents' | 'payload'> & { id: string; importContext?: RecordImportContext };

/** Where this observation was read. File references describe evidence, never credentials or authority. */
export interface RecordImportContext {
  sourceRef?: string;
  accountRef?: string;
  archiveRef?: string;
  observedAt?: string;
  /** A validator of the input bytes (an ETag or content hash), not an entity's identity. */
  inputVersion?: string;
  inputSha256?: string;
  /** Set only when the caller knows whether the retained record was cut. Not corpus coverage. */
  completeness?: { state: 'complete' | 'partial'; reasons: string[] };
}

const CONTEXT_FIELDS = ['sourceRef', 'accountRef', 'archiveRef', 'observedAt', 'inputVersion', 'inputSha256', 'completeness'] as const;
const CONTEXT_REFS = ['sourceRef', 'accountRef', 'archiveRef'] as const;
const FILE_ADDRESS = /^(cloud|local|browser|share):\/\//;
const contextFileRef = (v: unknown): v is string => {
  if (typeof v !== 'string' || !v || v.length > 4096 || v !== v.trim()) return false;
  let decoded: string;
  try { decoded = decodeURIComponent(v); } catch { return false; }
  return !/[\x00-\x1f\x7f?#\\]/.test(decoded) && !decoded.endsWith('/') && !decoded.startsWith('//') && !/(^|\/)\.\.?$/.test(decoded)
    && (!/^[a-z][a-z0-9+.-]*:/i.test(decoded) || FILE_ADDRESS.test(decoded))
    && !/(^|\/)(?:\.env(?:\.[^/]*)?|\.keys)(?:\/|$)/i.test(decoded);
};

/** Refuse ambiguous website/secret references and unrecognised metadata keys before retaining context. */
export function importContextProblems(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['importContext is an object'];
  const c = value as Record<string, unknown>, problems: string[] = [];
  for (const key of Object.keys(c)) if (!(CONTEXT_FIELDS as readonly string[]).includes(key)) problems.push(`importContext: unknown field ${key}`);
  for (const key of CONTEXT_REFS) if (c[key] !== undefined && !contextFileRef(c[key])) problems.push(`importContext.${key} is an ordinary file reference`);
  if (c.observedAt !== undefined && (typeof c.observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(c.observedAt) || !Number.isFinite(Date.parse(c.observedAt)))) problems.push('importContext.observedAt is an observation timestamp');
  if (c.inputVersion !== undefined && (typeof c.inputVersion !== 'string' || !c.inputVersion.trim() || c.inputVersion.length > 1024 || /[\x00-\x1f\x7f]/.test(c.inputVersion))) problems.push('importContext.inputVersion is an input byte validator');
  if (c.inputSha256 !== undefined && (typeof c.inputSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(c.inputSha256))) problems.push('importContext.inputSha256 is a SHA-256 digest');
  if (c.completeness !== undefined) {
    const complete = c.completeness as RecordImportContext['completeness'];
    if (!complete || typeof complete !== 'object' || Array.isArray(complete) || !['complete', 'partial'].includes(complete.state)
      || !Array.isArray(complete.reasons) || complete.reasons.some(r => typeof r !== 'string' || !r.trim())
      || Object.keys(complete).some(k => !['state', 'reasons'].includes(k))
      || (complete.state === 'complete' && complete.reasons.length) || (complete.state === 'partial' && !complete.reasons.length)) problems.push('importContext.completeness needs complete with no reasons, or partial with reasons');
  }
  return problems;
}

const MESSAGE = /^(chat\..+|dm|dm\.group|channel\.message|thread\.reply|group\.message|message|email\.sent|email\.received)$/;
const POST = new Set(['tweet', 'reply', 'retweet', 'long-post', 'post', 'comment', 'article']);
const MEDIA = new Set(['photo', 'video']);
const FILE = new Set(['page', 'database', 'note', 'file']);

/** The class an event's record takes. A message needs its thread (the conversation it is in). */
export function classOf(e: Pick<NewEv, 'kind' | 'actor' | 'thread'>): string {
  const k = e.kind ?? '';
  if (MESSAGE.test(k) && e.thread) return e.actor === 'me' ? 'message.sent' : 'message.received';
  if (POST.has(k)) return 'post.published';
  if (MEDIA.has(k)) return 'media.captured';
  if (FILE.has(k)) return 'file.changed';
  if (k === 'place.visit') return 'place.visit';
  if (k === 'location' || k === 'move') return 'place.location';
  return 'activity.logged';
}

// The payload keys each class lifts into fields of its own; the rest of the payload is `native`.
const LIFT: Record<string, string[]> = {
  'post.published': ['url'],
  'activity.logged': ['url'],
  'media.captured': ['sha256', 'file', 'name', 'bytes', 'camera', 'width', 'height', 'lat', 'lon'],
  'file.changed': ['path'],
  'place.visit': ['lat', 'lon', 'end', 'placeId', 'address'],
  'place.location': ['lat', 'lon', 'toLat', 'toLon', 'end', 'accuracy'],
};

const iso = (ms: number) => new Date(ms).toISOString();
/** an object without its undefined values (a record is JSON) */
const defined = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined));
const or = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const point = (lat: unknown, lon: unknown) => (num(lat) !== undefined && num(lon) !== undefined ? { at: [lat as number, lon as number] } : undefined);
const oneLine = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
/** a conversation's subject: the importer's thread key without its leading `<platform>:` */
const subjectOf = (platform: string, thread: string) => `conversation:${platform}:${thread.startsWith(platform + ':') ? thread.slice(platform.length + 1) : thread}`;

export interface RecordOptions extends RecordImportContext {
  /** the importer that read it (its id), for the provenance; the event's source when absent */
  importer?: string;
  /** the export's name (the archive's), for the provenance */
  archive?: string;
}

/** One event of an importer as a CommandAGI record. */
export function recordOf(e: LifeEvent, o: RecordOptions = {}): LifeRecord {
  if (!Number.isFinite(e.time)) throw new Error(`${e.id}: an event without a time has no record`);
  if (e.importContext !== undefined) {
    const problems = importContextProblems(e.importContext);
    if (problems.length) throw new Error(problems.join('; '));
  }
  const context = { ...(e.importContext ?? {}), ...Object.fromEntries(CONTEXT_FIELDS.filter(k => o[k] !== undefined).map(k => [k, o[k]])) } as RecordImportContext;
  const contextProblems = importContextProblems(context);
  if (contextProblems.length) throw new Error(contextProblems.join('; '));
  const excerpt = context.completeness?.reasons.includes('text_excerpt') ?? false;
  const contextData = Object.keys(context).length ? { importContext: context, ...(excerpt ? { excerpt: true } : {}) } : {};
  const cls = classOf(e), at = iso(e.time), payload = defined(e.payload);
  const lifted: Record<string, unknown> = {};
  for (const k of LIFT[cls] ?? []) if (k in payload) { lifted[k] = payload[k]; delete payload[k]; }
  // an event with a payload keeps one, even an empty one: `native` is null only when the event had none
  const native = e.payload ? payload : null;
  const provenance = { source: `export:${o.importer ?? e.source}`, via: 'export', reader: `importer:${o.importer ?? e.source}`, ...(o.archive ? { archive: o.archive } : {}),
    ...(Object.keys(context).length ? { native_record_id: e.id,
      ...(context.sourceRef ? { source_ref: context.sourceRef } : {}), ...(context.accountRef ? { account_ref: context.accountRef } : {}),
      ...(context.archiveRef ? { archive_ref: context.archiveRef } : {}), ...(context.observedAt ? { observed_at: context.observedAt } : {}),
      ...(context.inputVersion ? { input_version: context.inputVersion } : {}), ...(context.inputSha256 ? { input_sha256: context.inputSha256 } : {}) } : {}) };
  const title = oneLine(e.title) || oneLine(e.text) || `${e.source} ${e.kind ?? ''}`.trim();
  if (cls === 'message.sent' || cls === 'message.received') {
    const sent = cls === 'message.sent';
    const p = e.payload ?? {};
    return {
      key: e.id, class: cls, at, about: subjectOf(e.source, e.thread!), title, terms: ['own-conversations'], provenance,
      data: {
        ...contextData, platform: e.source, account: null, conversation: e.thread!, messageId: null,
        from: typeof p.from === 'string' ? p.from : null, fromName: sent ? null : or(e.actor), to: null,
        text: or(e.text), excerpt, sentAt: at, order: null, listing: null,
        attachments: Number.isInteger(p.attachments) ? p.attachments : null, url: typeof p.url === 'string' ? p.url : null, way: 'export',
        kind: or(e.kind), people: or(e.people), title: or(e.title), parents: or(e.parents), native,
      },
    };
  }
  const data: Record<string, unknown> = {
    ...contextData, platform: e.source, kind: e.kind ?? '', actor: or(e.actor), people: or(e.people), thread: or(e.thread), title: or(e.title), text: or(e.text), parents: or(e.parents),
  };
  if (cls === 'post.published' || cls === 'activity.logged') data.url = or(lifted.url);
  else if (cls === 'file.changed') data.path = or(lifted.path);
  else if (cls === 'media.captured') {
    Object.assign(data, { sha256: lifted.sha256, file: or(lifted.file), name: lifted.name, bytes: lifted.bytes, camera: or(lifted.camera), width: or(lifted.width), height: or(lifted.height) });
    const p = point(lifted.lat, lifted.lon);
    data.places = p ? [p] : null;
  } else {
    const from = point(lifted.lat, lifted.lon), to = point(lifted.toLat, lifted.toLon);
    data.places = [from, to].filter(Boolean);
    data.end = num(lifted.end) !== undefined ? iso(lifted.end as number) : null;
    if (cls === 'place.visit') Object.assign(data, { placeId: or(lifted.placeId), address: or(lifted.address) });
    else data.accuracy = or(lifted.accuracy);
  }
  data.native = native;
  return { key: e.id, class: cls, at, about: `platform:${e.source}`, title, terms: ['own-export'], provenance, data };
}

/** Every event of an import as records, in order. */
export const recordsOf = (evs: LifeEvent[], o: RecordOptions = {}) => evs.filter((e) => Number.isFinite(e.time)).map((e) => recordOf(e, o));

const val = <T>(v: unknown): T | undefined => (v === null || v === undefined ? undefined : (v as T));

/**
 * A record as the event Exocortex keeps: an import's (`way: "export"`, or a class of the life family) as the importer
 * emitted it; another source's message (a Gmail read, a Telegram mirror) as a `comm.message` of its platform.
 */
export function lifeEventOf(r: Pick<LifeRecord, 'key' | 'class' | 'at' | 'data'>): LifeEvent {
  const d = r.data ?? {}, time = Date.parse(r.at);
  const context = d.importContext === undefined ? {} : { importContext: d.importContext as RecordImportContext };
  if (d.importContext !== undefined) {
    const problems = importContextProblems(d.importContext);
    if (problems.length) throw new Error(problems.join('; '));
  }
  if (r.class === 'message.sent' || r.class === 'message.received') {
    const sent = r.class === 'message.sent', exported = d.way === 'export';
    const counterpart = val<string>(sent ? d.to : (d.fromName ?? d.from));
    return {
      ...context, id: r.key, type: exported ? 'import.item' : 'comm.message', source: String(d.platform), kind: val<string>(d.kind) ?? r.class, time,
      actor: sent ? 'me' : counterpart,
      people: val<string[]>(d.people)?.map(normPerson) ?? (!exported && counterpart ? [normPerson(counterpart)] : undefined),
      thread: exported ? String(d.conversation) : `${d.platform}:${d.conversation}`,
      title: val<string>(d.title), text: val<string>(d.text), parents: val<string[]>(d.parents),
      payload: val<Record<string, unknown>>(d.native) ?? (exported ? undefined : { url: val(d.url), messageId: val(d.messageId), way: d.way }),
    };
  }
  const native = val<Record<string, unknown>>(d.native);
  const payload: Record<string, unknown> = { ...(native ?? {}) };
  const put = (k: string, v: unknown) => { if (v !== null && v !== undefined) payload[k] = v; };
  for (const k of ['url', 'path', 'sha256', 'file', 'name', 'bytes', 'camera', 'width', 'height', 'placeId', 'address', 'accuracy']) put(k, d[k]);
  const places = (val<{ at: [number, number] }[]>(d.places) ?? []);
  if (places[0]) { put('lat', places[0].at[0]); put('lon', places[0].at[1]); }
  if (places[1]) { put('toLat', places[1].at[0]); put('toLon', places[1].at[1]); }
  if (typeof d.end === 'string') put('end', Date.parse(d.end));
  return {
    ...context, id: r.key, type: 'import.item', source: String(d.platform), kind: val<string>(d.kind), time,
    actor: val<string>(d.actor), people: val<string[]>(d.people)?.map(normPerson), thread: val<string>(d.thread),
    title: val<string>(d.title), text: val<string>(d.text), parents: val<string[]>(d.parents),
    payload: native || Object.keys(payload).length ? payload : undefined,
  };
}
