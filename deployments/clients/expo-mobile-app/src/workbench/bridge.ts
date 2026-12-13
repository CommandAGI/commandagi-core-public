// The workbench's file protocol between the page inside the home WebView (app/index.tsx) and this app (files.ts).
// Web -> native: window.ReactNativeWebView.postMessage(JSON.stringify(request))
// Native -> web: a `commandagi-native` CustomEvent on window whose detail is the reply for the same id.
// Every request starts from an explicit user action in the page; save hands the bytes to the OS share sheet
// (the person chooses where they go), open shows the OS document picker. Nothing is written silently.

export const MAX_BYTES = 32 * 1024 * 1024;

export type SaveRequest = { type: 'save'; id?: string; name: string; mime?: string; base64: string };
export type OpenRequest = { type: 'open'; id?: string; accept?: string[] };
export type BridgeRequest = SaveRequest | OpenRequest;

export type OpenedFile = { name: string; mime: string; size: number; base64: string };
export type BridgeReply =
  | { id?: string; type: 'save'; ok: true; completion: 'unknown' }
  | { id?: string; type: 'open'; ok: true; canceled: true }
  | { id?: string; type: 'open'; ok: true; canceled: false; file: OpenedFile }
  | { id?: string; type: string; ok: false; error: string };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decoded size of a base64 string without decoding it. */
export function base64Size(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/** A file name the share sheet and cache folder can use: no folders, no control characters, bounded length. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
  if (!cleaned) throw Error('file name is empty');
  return cleaned;
}

/** Parse and validate one message from the page. Throws with a message the page can show. */
export function parseRequest(data: string): BridgeRequest {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    throw Error('bridge message is not JSON');
  }
  if (!message || typeof message !== 'object') throw Error('bridge message is not an object');
  const m = message as Record<string, unknown>;
  const id = typeof m.id === 'string' ? m.id.slice(0, 64) : undefined;
  if (m.type === 'save') {
    if (typeof m.name !== 'string') throw Error('save needs a file name');
    if (typeof m.base64 !== 'string' || !BASE64.test(m.base64) || m.base64.length % 4 !== 0) throw Error('save needs base64 bytes');
    if (base64Size(m.base64) > MAX_BYTES) throw Error('file exceeds 32 MiB');
    const mime = typeof m.mime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(m.mime) ? m.mime : undefined;
    return { type: 'save', id, name: safeName(m.name), mime, base64: m.base64 };
  }
  if (m.type === 'open') {
    const accept = Array.isArray(m.accept) ? m.accept.filter((a): a is string => typeof a === 'string').slice(0, 16) : undefined;
    return { type: 'open', id, accept };
  }
  throw Error(`unknown bridge message type: ${String(m.type)}`);
}

/** JavaScript that delivers one reply to the page; JSON is a valid JS expression, so no string splicing. */
export function replyScript(reply: BridgeReply): string {
  return `window.dispatchEvent(new CustomEvent('commandagi-native', { detail: ${JSON.stringify(reply)} })); true;`;
}

/** scheme://host[:port], lower-cased. Parsed by hand: React Native's URL polyfill does not implement `origin`. */
export function originOf(url: string): string | null {
  const m = /^(https?):\/\/([^/?#@\s]+)(?:[/?#]|$)/i.exec(url);
  return m ? `${m[1]}://${m[2]}`.toLowerCase() : null;
}

/** Same scheme, host and port as the configured client; anything else is not allowed to use the bridge. */
export function sameOrigin(url: string, origin: string): boolean {
  const o = originOf(url);
  return o !== null && o === originOf(origin);
}

/**
 * Deep links into the workbench (a tapped notification's `url`/`deeplink`/`threadId`, push.ts): the shell's own action
 * opens the app showing that page in a pane (packages/appkit/workbench/page-links.js openTarget, app.js
 * connectDeepLinks); the address stays `/`. A cold start loads the workbench with the one-shot `?open=<page>`; a tap
 * while it runs asks the loaded page, without a reload.
 */
export function openLinkUrl(base: string, target: string): string {
  return `${base.replace(/\/+$/, '')}/?open=${encodeURIComponent(target)}`;
}

/** JavaScript that asks the loaded workbench to open `target` (a `commandagi:open` event; JSON, no splicing). */
export function openLinkScript(target: string): string {
  return `window.dispatchEvent(new CustomEvent('commandagi:open', { detail: ${JSON.stringify(target)} })); true;`;
}
