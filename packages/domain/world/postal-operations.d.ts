/** Postal mail's declared operations (docs/operations-and-tools.md § market, phone, postal …): types for postal-operations.js. */
interface PostalOperation {
    readonly id: string;
    readonly label: string;
    readonly icon?: string;
    readonly readOnly?: boolean;
    readonly params: any;
    run(params: any, ctx: any): Promise<any>;
}
interface PostalAgent { prefix: string; root: string; messages: typeof POSTAL_MESSAGES; target: { properties: Record<string, any>; required: string[] }; note: string }
export declare const POSTAL_ROOT: string;
export declare const POSTAL_MESSAGES: { operations: Record<string, any>; errors: Record<string, string> };
export declare const POSTAL_PROVIDERS: string[];
export declare const POSTAL_ADDRESS: string[];
export declare const PIECE_PARAMS: any;
export declare const quoteOperation: PostalOperation;
export declare const sendOperation: PostalOperation;
export declare const forwardOperation: PostalOperation;
export declare const rentMailboxOperation: PostalOperation;
/** The `to` of a forward's body from its params. */
export declare function forwardAddress(p: Record<string, unknown>): Record<string, string>;
export declare const POSTAL_OPERATIONS: PostalOperation[];
/** How the platform's `postal_quote` and `postal_send` take a piece, and `postal_forward` a received piece: `AgentSurface`s. */
export declare const POSTAL_PIECE_AGENT: PostalAgent;
export declare const POSTAL_MAIL_AGENT: PostalAgent;
export declare const POSTAL: { root: string; messages: typeof POSTAL_MESSAGES; operations: PostalOperation[]; agents: { op: any; agent: any; host?: string; tool?: string }[] };
export declare const POSTAL_FOLDERS: string[];
export declare const POSTAL_DRAFTS: string;
export declare const TRACK_STEPS: string[];
export declare const TRACK_ENDS: string[];
export declare function folderOfPiece(state: string): 'sent' | 'returned';
/** A piece's tracking: each step with the time a record gave it, and where it stopped instead of delivery. */
export declare function trackingSteps(records: { state?: string; kind?: string; at: string }[] | undefined, state: string): { steps: { state: string; at: string | null; done: boolean; current: boolean }[]; end: { state: string; at: string | null } | null };
/** The pane's guide to an address as it is typed: { field: code }. */
export declare function addressIssues(a?: Record<string, unknown>): Record<string, 'required' | 'tooLong' | 'control' | 'country' | 'region' | 'zip'>;
/** A postal address from an address-book row (vcardRows), or null. */
export declare function addressFromCard(row: { name?: string; org?: string; address?: Record<string, string> } | null | undefined): Record<string, string> | null;
