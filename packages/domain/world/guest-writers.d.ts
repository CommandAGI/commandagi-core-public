/** Types for guest-writers.js, the guest writers' contract (docs/worlds-and-runs.md § a prompt makes a file). */
export declare const GUEST_WRITER_LIMITS: Readonly<{
  rounds: number;
  maxTokens: number;
  messages: number;
  chars: number;
  prompt: number;
  result: number;
  file: number;
}>;
export declare const WRITER_FOLDER: RegExp;
export interface GuestWriterTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface GuestWriter {
  agent: string;
  harness: string;
  instructions: string;
  tools: ReadonlyArray<GuestWriterTool>;
  field: "code" | "text";
  path(folder: string): string;
}
export type GuestWriterKind = "world" | "design" | "document" | "site" | "gcode";
export declare const GUEST_WRITERS: Readonly<Record<GuestWriterKind, GuestWriter>>;
export declare function guestWriter(kind: unknown): GuestWriter | null;
export interface WriterMessage {
  role: "user" | "assistant";
  content: string;
  toolCalls?: Array<{ id: string; name: string; args: unknown }>;
  toolResults?: Array<{ id: string; content: string }>;
}
/** Why the guest door refuses a conversation with the writer of `kind`, or null. */
export declare function writerConversationRefusal(kind: unknown, messages: unknown): string | null;
