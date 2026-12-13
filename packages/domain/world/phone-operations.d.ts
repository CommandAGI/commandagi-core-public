/** The phone editor's declared operations (docs/operations-and-tools.md § the shell): types for phone-operations.js. */
interface PhoneOperation {
    readonly id: string;
    readonly label: string;
    readonly icon?: string;
    readonly authority?: boolean;
    readonly readOnly?: boolean;
    readonly params: any;
    readonly defaults?: (ctx: any) => Record<string, unknown>;
    run(params: any, ctx: any): Promise<any>;
}
export declare const PHONE_ROOT: string;
export declare const PHONE_MESSAGES: { operations: Record<string, any>; errors: Record<string, string> };
export declare const E164: string;
export declare const TEXT_MAX: number;
export declare const LABEL_MAX: number;
export declare const MEDIA_MAX: number;
/** How long a text is, as the declarations and their routes count it: in Unicode code points. */
export declare function characters(text: unknown): number;
/** How the platform's `send_text` takes `sendText`: an `AgentSurface` (appkit-ui/operations/define). */
export declare const PHONE_AGENT: { prefix: string; root: string; messages: typeof PHONE_MESSAGES; target: { properties: Record<string, any>; required: string[] }; note: string };
export declare const sendTextOperation: PhoneOperation;
export declare const searchNumbersOperation: PhoneOperation;
export declare const updateLineOperation: PhoneOperation;
export declare const confirmForwardToOperation: PhoneOperation;
export declare const grantLineOperation: PhoneOperation;
export declare const useLineOperation: PhoneOperation;
export declare const answerLineOperation: PhoneOperation;
/** The agent that answers `ctx.line` now (`agent:<id>`), or an empty string. */
export declare function answeringAgent(ctx: any): Promise<string>;
export declare const PHONE_OPERATIONS: PhoneOperation[];
export declare const PHONE: { root: string; messages: typeof PHONE_MESSAGES; operations: PhoneOperation[]; agents: { op: any; agent: any; host?: string; tool?: string }[] };
