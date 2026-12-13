/** Portable Code document-session contract. Desktop windows are URLs and are not this document. */
export type SavedCodeTab =
  | { kind: "file" | "notebook" | "viewer" | "table"; fileId: string }
  | { kind: "editor"; fileId: string; editorId: string }
  | { kind: "untitled"; id: string; name: string; draft: string }
  | { kind: "git" };
export interface SavedCodeBinding {
  threadId: string;
  label: string;
}
export interface SavedCodeComputer extends SavedCodeBinding {
  embodimentId: string;
}
export interface SavedCodeTerminal {
  id: string;
  title: string;
  dock: "bottom" | "center";
  target:
    | { kind: "serverless"; lang?: "bash" | "javascript" | "typescript" | "python" | "sql" }
    | ({ kind: "computer"; embodimentId: string } & SavedCodeBinding);
}
export interface SavedCodeSession {
  tabs: SavedCodeTab[];
  terminals?: SavedCodeTerminal[];
  activeKey: string | null;
  workspaceThread?: SavedCodeBinding;
  computers?: SavedCodeComputer[];
}
export interface CodeSessionDocument {
  version: 1;
  projectId: string;
  session: SavedCodeSession;
}
export const MAX_CODE_SESSION_BYTES = 1024 * 1024;
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("invalid_code_session");
  return v as Record<string, unknown>;
};
const string = (v: unknown, max = 512): string => {
  if (typeof v !== "string" || v.length > max) throw new Error("invalid_code_session");
  return v;
};
const id = (v: unknown): string => {
  const s = string(v);
  if (!s || /[\u0000-\u001f]/.test(s)) throw new Error("invalid_code_session");
  return s;
};
const list = <T>(v: unknown, parse: (v: unknown) => T): T[] => {
  if (!Array.isArray(v) || v.length > 128) throw new Error("invalid_code_session");
  return v.map(parse);
};
const binding = (v: unknown): SavedCodeBinding => {
  const b = object(v);
  return { threadId: id(b.threadId), label: string(b.label) };
};
export function savedTabKey(t: SavedCodeTab): string {
  switch (t.kind) {
    case "file":
      return `file:${t.fileId}`;
    case "notebook":
      return `nb:${t.fileId}`;
    case "viewer":
      return `view:${t.fileId}`;
    case "table":
      return `table:${t.fileId}`;
    case "editor":
      return `edit:${t.fileId}`;
    case "untitled":
      return t.id;
    case "git":
      return "git:history";
  }
}
export function parseCodeSession(value: unknown): SavedCodeSession {
  const s = object(value);
  const tabs = list(s.tabs, (v): SavedCodeTab => {
    const t = object(v);
    switch (t.kind) {
      case "file":
      case "notebook":
      case "viewer":
      case "table":
        return { kind: t.kind, fileId: id(t.fileId) };
      case "editor":
        return { kind: t.kind, fileId: id(t.fileId), editorId: id(t.editorId) };
      case "untitled":
        return {
          kind: t.kind,
          id: id(t.id),
          name: string(t.name),
          draft: string(t.draft, MAX_CODE_SESSION_BYTES),
        };
      case "git":
        return { kind: t.kind };
      default:
        throw new Error("invalid_code_session");
    }
  });
  if (new Set(tabs.map(savedTabKey)).size !== tabs.length) throw new Error("invalid_code_session");
  const terminals = list(s.terminals ?? [], (v): SavedCodeTerminal => {
    const t = object(v),
      target = object(t.target);
    if (t.dock !== "bottom" && t.dock !== "center") throw new Error("invalid_code_session");
    if (target.kind !== "serverless" && target.kind !== "computer")
      throw new Error("invalid_code_session");
    if (
      target.kind === "serverless" &&
      target.lang !== undefined &&
      !["bash", "javascript", "typescript", "python", "sql"].includes(String(target.lang))
    )
      throw new Error("invalid_code_session");
    return {
      id: id(t.id),
      title: string(t.title),
      dock: t.dock,
      target:
        target.kind === "computer"
          ? { kind: "computer", ...binding(target), embodimentId: id(target.embodimentId) }
          : { kind: "serverless", ...(target.lang ? { lang: target.lang as "bash" } : {}) },
    };
  });
  if (new Set(terminals.map((t) => t.id)).size !== terminals.length)
    throw new Error("invalid_code_session");
  return {
    tabs,
    terminals,
    activeKey: s.activeKey === null ? null : id(s.activeKey),
    ...(s.workspaceThread === undefined ? {} : { workspaceThread: binding(s.workspaceThread) }),
    computers: list(s.computers ?? [], (v) => ({
      ...binding(v),
      embodimentId: id(object(v).embodimentId),
    })),
  };
}
export function decodeCodeSession(json: string, projectId: string): CodeSessionDocument {
  if (new TextEncoder().encode(json).byteLength > MAX_CODE_SESSION_BYTES)
    throw new Error("code_session_too_large");
  const d = object(JSON.parse(json));
  if (d.version !== 1 || id(d.projectId) !== projectId) throw new Error("invalid_code_session");
  return { version: 1, projectId, session: parseCodeSession(d.session) };
}
export function encodeCodeSession(projectId: string, session: SavedCodeSession): string {
  const json = JSON.stringify({
    version: 1,
    projectId: id(projectId),
    session: parseCodeSession(session),
  });
  decodeCodeSession(json, projectId);
  return json;
}
/** Concurrent sessions retain both sets of documents. Conflicting untitled bytes become two tabs.
 * Remote bindings/terminal targets win a same-id conflict: a stale device cannot retarget execution. */
export function mergeCodeSessions(
  remote: SavedCodeSession,
  local: SavedCodeSession,
): SavedCodeSession {
  const tabs = [...remote.tabs];
  let activeKey = local.activeKey;
  // A recovery copy remains a version of its original buffer, including when multiple pending
  // writers are replayed in a different order. Reuse identical bytes within that lineage.
  const lineage = (id: string) => id.split(":recovered:")[0]!;
  for (const tab of local.tabs) {
    if (tab.kind === "untitled") {
      const sameVersion = tabs.find(
        (t) => t.kind === "untitled" && lineage(t.id) === lineage(tab.id) && t.draft === tab.draft,
      );
      if (sameVersion) {
        if (local.activeKey === tab.id) activeKey = savedTabKey(sameVersion);
        continue;
      }
    }
    const existing = tabs.find((t) => savedTabKey(t) === savedTabKey(tab));
    if (!existing) tabs.push(tab);
    else if (tab.kind === "untitled" && existing.kind === "untitled") {
      const base = lineage(tab.id);
      let n = 1;
      while (tabs.some((t) => savedTabKey(t) === `${base}:recovered:${n}`)) n++;
      const id = `${base}:recovered:${n}`;
      tabs.push({ ...tab, id });
      if (local.activeKey === tab.id) activeKey = id;
    }
  }
  return parseCodeSession({
    tabs,
    activeKey,
    terminals: [
      ...(remote.terminals ?? []),
      ...(local.terminals ?? []).filter((t) => !remote.terminals?.some((r) => r.id === t.id)),
    ],
    workspaceThread: remote.workspaceThread ?? local.workspaceThread,
    computers: [
      ...(remote.computers ?? []),
      ...(local.computers ?? []).filter(
        (c) => !remote.computers?.some((r) => r.embodimentId === c.embodimentId),
      ),
    ],
  });
}
