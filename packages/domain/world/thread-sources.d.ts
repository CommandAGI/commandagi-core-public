/** Types for thread-sources.js (a thread's attached files and connections in its members' prompt). */
export declare const CONNECTION_REF: RegExp;
export declare function connectionRefOf(ref: string): { integration: string; connection: string | null };

export interface SourceFile { ref: string; address: string }
export interface SourceConnection { ref: string; account?: string | null; offers: string }
export interface RefusedConnection { ref: string; why: string }
/** A machine attached to the thread: a unit by its address, or an account's machine by its id. */
export interface SourceMachine { address?: string; id?: string; name?: string }
export interface ThreadSources { files?: SourceFile[]; connections?: SourceConnection[]; refused?: RefusedConnection[]; machines?: SourceMachine[] }

export declare function sourcesSection(sources?: ThreadSources): string;
export declare function sourcesRecord(sources?: ThreadSources): { files: string[]; connections: string[]; refused: RefusedConnection[]; machines?: string[] };
