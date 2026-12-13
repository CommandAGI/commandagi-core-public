/** The task and project routes answered from a folder's files (task-server.js): types for its TypeScript callers. */
export interface TaskServerFiles {
    name?: string;
    list(dir?: string): Promise<string[]>;
    read(path: string): Promise<Uint8Array | string | null>;
    write?(path: string, bytes: Uint8Array): Promise<void>;
    rename?(from: string, to: string): Promise<void>;
    /** Remove one folder and everything under it (a Trash group, an emptied folder). Absent where the source cannot. */
    removeFolder?(path: string): Promise<void>;
}
export interface TaskServer {
    writable: boolean;
    /** One route: `method`, a `/platform/v1/me/tasks…` path, the request's headers and its JSON text. */
    handle(method: string, url: string, headers: { get?(name: string): string | null } | Record<string, string>, text: string): Promise<Response>;
    /** Every record of a kind in the folder, read through its code (task-files.js listRecords), and those that do not read. */
    records(kind: "task" | "project"): Promise<{ records: { path: string; doc: Record<string, any> }[]; unreadable: { path: string; reason: string }[] }>;
}
export declare function etagOf(bytes: Uint8Array): string;
export declare function isTaskRoute(url: unknown): boolean;
export declare function createTaskServer(options: { files: TaskServerFiles; code?: unknown; shape?: (kind: "task" | "project", doc: any) => any; now?: () => number; tasksDir?: string; addressOf?: (path: string) => string }): TaskServer;
