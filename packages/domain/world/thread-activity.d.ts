/** Types for thread-activity.js (a thread's column: tool lines folded into activities, fan-out, files, outputs). */
export type ToolClassName = 'read' | 'list' | 'search' | 'edit' | 'command' | 'browse' | 'device' | 'message' | 'connection' | 'other';
export type ToolVerb = 'read' | 'list' | 'search' | 'edit' | 'create' | 'delete' | 'run' | 'open' | 'click' | 'type' | 'send' | 'call' | 'use';
export type FileOp = 'read' | 'edit' | 'create';

export declare const TOOL_CLASSES: readonly ToolClassName[];
export declare const DOCUMENT_EXTENSIONS: readonly string[];

export interface ToolClass {
  class: ToolClassName;
  verb: ToolVerb;
  object?: string;
  path?: string;
  unit?: string;
  server?: string;
  /** Several files of one call (Codex's file_change). */
  files?: { path: string; op: 'create' | 'edit' | 'delete' }[];
}
export declare function toolClass(name: string, input?: string | Record<string, unknown>): ToolClass;
export declare function toolInput(input?: string | Record<string, unknown>): Record<string, unknown>;
export declare function commandHead(command: unknown): string | undefined;
export declare function documentExt(path: string): string;

/** The wire's ChatMessage fields the fold reads (T/MessageList.tsx `ChatMessage`). */
export interface FoldMessage {
  id: string;
  role: 'agent' | 'user' | 'system';
  text: string;
  turn?: string;
  at?: number;
  pending?: boolean;
  senderAgentId?: string;
  senderName?: string;
  tool?: { name: string; ok?: boolean; input?: string; output?: string; fileId?: string; fileName?: string; id?: string; running?: boolean; unit?: string; unitName?: string; tab?: ToolTab; display?: boolean };
  fanout?: { kind: 'sent' | 'started' | 'finished' | 'failed'; agent: string; agentName?: string; text?: string };
  [k: string]: unknown;
}

/** The browser tab a tool call acted on: its id on that browser, its title and url as the browser said them. */
export interface ToolTab { id?: string; title?: string; url?: string }

export interface ActivityStep {
  id: string;
  class: ToolClassName;
  verb: ToolVerb;
  object?: string;
  path?: string;
  /** The machine the call acted on, by its unit's address (`<world address>#<uid>`) when the line names one. */
  unit?: string;
  /** The machine's name when the call was made. */
  unitName?: string;
  tab?: ToolTab;
  server?: string;
  ok?: boolean;
  running?: boolean;
  tool: { name: string; input?: string; output?: string };
}
export interface ActivityItem {
  type: 'activity';
  id: string;
  turn?: string;
  agent?: string;
  state: 'running' | 'ok' | 'failed' | 'unknown';
  counts: Partial<Record<ToolClassName, number>>;
  failed: number;
  connections: string[];
  machines: string[];
  current?: { class: ToolClassName; verb: ToolVerb; object?: string };
  steps: ActivityStep[];
  files: { path: string; op: FileOp }[];
}
export interface FanoutItem {
  type: 'fanout';
  id: string;
  by?: string;
  agents: { id: string; name: string; state: 'working' | 'done' | 'failed'; activities?: string[] }[];
  rows: { kind: 'sent' | 'started' | 'finished' | 'failed'; agent: string; agentName?: string; text?: string; messageId: string }[];
}
export type ThreadItem<M = FoldMessage> =
  | { type: 'message'; id: string; message: M }
  | ActivityItem
  | FanoutItem
  | { type: 'files'; id: string; turn?: string; files: { path: string; op: FileOp }[] }
  | { type: 'output'; id: string; path: string; name: string; ext: string };

export interface ThreadFold<M = FoldMessage> {
  items: ThreadItem<M>[];
  outputs: { path: string; name: string; ext: string; at?: number }[];
  files: { path: string; op: FileOp }[];
  connections: string[];
  machines: string[];
}
export declare function foldThread<M extends FoldMessage>(
  messages: M[],
  opts?: { members?: { principal?: { id: string }; id?: string; execState?: string }[]; isDocument?: (path: string) => boolean }
): ThreadFold<M>;
