/** Your agent CLIs as agents (docs/agent-clis.md): types for the exports of agent-clis.js that TypeScript reads. */
/** The CLI a CLI harness starts (`claude-code` → `claude`), or null for any other harness. */
export declare const cliOfHarness: (harness: string) => string | null;
/** Why a set of a CLI's credential files (path → base64) is not a sign-in → the reason, or null when it is one. */
export declare function signInStateProblem(cli: string, files: Readonly<Record<string, string>> | null | undefined): string | null;
/** A credential's latest expiry (ms; 0 when none is named) and its refresh tokens, from its files (path → base64). */
export declare function credentialClock(files: Readonly<Record<string, string>> | null | undefined): { expires: number; refresh: Set<string> };
/** Whether credential `a` is newer than `b`: a later expiry, or a refresh token `b` lacks at the same expiry. */
export declare function isNewerCredential(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean;
/** Whether a CLI's own words say its sign-in's session expired and could not be refreshed. */
export declare const expiredSession: (text: unknown) => boolean;
/** The key a sign-in's limits are kept under: `<cli>/<name>`, or `<cli>/default` for the CLI's default home. */
export declare const signInKey: (cli: string, signIn?: string | null) => string;
/** The verdict of the account's usage policy for one sign-in, on its last reading. */
export declare const usageAllows: (input: { cli: string; signIn?: string | null; policy: unknown; limits?: Record<string, unknown>; now?: number }) => { allowed: boolean; reading?: string; why: string };

/** The browser tab a tool call acted on, clipped; undefined when it names nothing. */
export declare function toolTab(t: unknown): { id?: string; title?: string; url?: string } | undefined;

/** What a platform tool call on a machine acted on: its unit, the machine's name, and the browser tab when it was one. */
export declare function machineTarget(
  placed: { unit: string; name?: string; channels?: readonly { channelId?: string; label?: string }[] } | null | undefined,
  tool: string,
  input?: Record<string, unknown>,
  result?: unknown,
): { unit: string; name?: string; tab?: { id?: string; title?: string; url?: string } } | null;
