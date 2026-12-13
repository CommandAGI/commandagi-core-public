/** Types for git-cli.mjs: `commandagi git`, a folder's repository here or in a cloud home. */
export declare const GIT_USAGE: string;
export declare function gitCli(
  argv: string[],
  options?: { cwd?: string; env?: Record<string, string | undefined>; userDir?: string; fetchImpl?: typeof fetch },
): Promise<unknown>;
