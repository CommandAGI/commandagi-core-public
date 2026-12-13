// The event: the one schema everything in the exocortex is stored as.
// Gold data (what was sensed, said, received or imported) and interpretations (guesses about what it meant) are
// both events; an interpretation always links back to the events it read and says who guessed, with what, how
// sure, and how long after the fact.

export const EVENT_TYPES = [
  'chat.message',     // typed or dictated by you in the chat, or the exocortex's reply
  'eeg.packet',       // one second of hub data: 500 samples x every channel (1,118) (gold; raw frames on disk); kind
                      // 'impedance': one second of contact-impedance reports (gold, as the tiles measured them)
  'camera.frame',     // a frame / clip reference from one of the five cuff cameras
  'audio.transcript', // speech heard by a cuff mic or a paired phone, transcribed on device
  'location',         // a position fix from a paired phone (opt-in)
  'import.item',      // one item parsed from a platform export (ChatGPT, X, Google, ...)
  'comm.message',     // a digital communication that arrived through a live integration
  'interpretation',   // a guess about other events (EEG state, social positioning, ...)
  'action',           // something an agent did (or proposed) through an integration
  'system',           // imports finished, devices connected, ...
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface Interp {
  interpreter: string;   // 'eeg.bandpower', 'social.positioning', ...
  model: string;         // the model or algorithm that made the guess, with its version
  confidence: number;    // 0..1, the interpreter's own estimate
  lagMs: number;         // time from the end of the source data to the moment of the guess
  mode: 'eager' | 'lazy';
  label: string;         // short machine label: 'focused', 'drifting-apart', ...
  revises?: string;      // id of an earlier interpretation this one replaces
}

export interface Ev {
  id: string;
  type: EventType;
  source: string;        // 'you', 'exocortex', 'hub:sim', 'camera:3', 'chatgpt', 'twitter', 'folder:notes', ...
  kind?: string;         // finer subtype: 'tweet', 'dm', 'conversation.message', 'state', 'repositioning', ...
  time: number;          // ms since epoch when it happened
  recorded: number;      // ms since epoch when it entered the store
  actor?: string;        // who produced it: 'me' or a name/handle
  people?: string[];     // everyone it involves besides you, normalised (lowercase handles / names)
  thread?: string;       // conversation / thread key
  title?: string;
  text?: string;         // the searchable text
  parents?: string[];    // links: source events, thread parent, the message being replied to
  interp?: Interp;       // present iff type === 'interpretation'
  payload?: Record<string, unknown>;
}

export type NewEv = Omit<Ev, 'id' | 'recorded'> & { id?: string; recorded?: number };

// ids: 'e' + base36 time + random, or a deterministic hash for imported items so re-importing deduplicates.
let lastT = 0, ctr = 0;
export function newId(t = Date.now()): string {
  if (t === lastT) ctr++; else { lastT = t; ctr = 0; }
  return 'e' + t.toString(36) + ctr.toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 8);
}

// FNV-1a 64-bit over UTF-16 code units, as two 32-bit halves; good enough to dedupe imports.
export function stableId(...parts: (string | number | undefined)[]): string {
  const s = parts.map((p) => String(p ?? '')).join('␟');
  let h1 = 0x811c9dc5, h2 = 0xcbf29ce4;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + 0x9e), 0x01000193) >>> 0;
  }
  return 'i' + h1.toString(36).padStart(7, '0') + h2.toString(36).padStart(7, '0');
}

export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function normPerson(p: string): string {
  return p.trim().replace(/^@/, '').toLowerCase();
}

// Events that arrive many times a second; the stream folds them into per-minute rows.
// A photo you took on a paired phone is a single event of its own, not part of a sensor span.
export function isHighRate(e: Pick<Ev, 'type' | 'kind'>): boolean {
  return e.type === 'eeg.packet' || (e.type === 'camera.frame' && e.kind !== 'photo') || (e.type === 'interpretation' && (e.kind === 'eeg.state' || e.kind === 'eeg.corrected'));
}

export const TYPE_LABEL: Record<EventType, string> = {
  'chat.message': 'Chat',
  'eeg.packet': 'EEG',
  'camera.frame': 'Camera',
  'audio.transcript': 'Mic',
  'location': 'Location',
  'import.item': 'Imported',
  'comm.message': 'Messages',
  'interpretation': 'Interpretation',
  'action': 'Action',
  'system': 'System',
};
