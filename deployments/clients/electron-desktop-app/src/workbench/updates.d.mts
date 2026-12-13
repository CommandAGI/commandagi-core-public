// Types for updates.mjs (plain JS so tests/workbench/updates.test.mjs drives it with fakes).
export declare const UPDATE_BASE: string;
export declare const SITE: string;
export interface InstallKind { install: 'auto' | 'manual' | 'none'; reason: string | null }
export declare function installKind(o: { packaged: boolean; platform: string; env?: Record<string, string | undefined>; execPath?: string; exists?: (p: string) => boolean; packageType?: string | null; signed?: boolean }): InstallKind;
export declare function macSigned(output: string | null | undefined): boolean;
export declare function parseUpdateInfo(text: string): Record<string, string>;
/** The feed a copy was built for, from its resources/app-update.yml text (the bucket when there is none). */
export declare function feedBase(appUpdateYml: string | null | undefined): string;
export declare function manualTarget(platform: string, arch: string, packageType: string | null): { os: string; arch: string; kinds: string[] };
export interface UpdateState {
    host: 'desktop'; current: string; channel: string; install: InstallKind['install']; reason: string | null; checking: boolean; lastCheck: number | null;
    available: { version: string; notes: string | null; date: string | null; url: string | null } | null;
    downloading: { percent: number; transferred: number; total: number } | null; downloaded: boolean; error: string | null;
}
export interface Updates { state(): UpdateState; check(): Promise<UpdateState>; download(): Promise<UpdateState>; install(): UpdateState; openDownload(): UpdateState }
export declare function createUpdates(o: { current: string; kind: InstallKind; platform: string; arch: string; packageType?: string | null; autoUpdater?: unknown; fetchText: (url: string) => Promise<string>; emit?: (s: UpdateState) => void; openExternal?: (url: string) => void; now?: () => number; base?: string }): Updates;
