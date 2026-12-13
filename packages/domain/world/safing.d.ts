/** Whether a command record only makes a unit safer (allowed to any principal with any grant on the unit). A mode is safing only on a channel whose format names it. */
export declare function isSafingCommand(record: unknown, channel?: { format?: string } | null): boolean;
export declare function safingRefusal(record: unknown, channel?: { format?: string } | null): string | null;
export declare function safingModes(channel?: { format?: string } | null): string[];
