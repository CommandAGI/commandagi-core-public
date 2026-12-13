/** Types for services.js: service accounts, their names, choice and states (docs/services.md). */
import type { RateLimit } from "./sources.js";

/** One account of a service: its credential fields and the attributes its declaration gives it. */
export interface ServiceAccount {
  /** `<service>/<account>`: what records, charges and logs name. */
  id: string;
  service: string;
  name: string;
  fields: Record<string, string>;
  /** Lower is used first. */
  priority: number;
  /** The purposes it may serve; empty: every purpose. */
  purposes: string[];
  /** The legal entity the provider bills. */
  entity: string | null;
  /** The account's own rate limits; empty: the reader's. */
  limits: RateLimit[];
  enabled: boolean;
}
export interface DeclaredAccount {
  service: string;
  account: string;
  priority: number;
  purposes: string[];
  entity: string | null;
  limits: RateLimit[];
  enabled: boolean;
  note: string | null;
}
export type HoldState = "limited" | "exhausted" | "refused";
/** What is kept of an account that a provider refused: it is not used until `until` (ms since the epoch). */
export interface AccountMark {
  state: HoldState;
  status: number | null;
  until: number;
  /** The provider named the time. */
  given: boolean;
  at: number;
}
export interface AccountSignal {
  /** `forbidden`: this account may not make this call. `paced`: our own pacer has no room for it now. Neither holds the account. */
  state: HoldState | "forbidden" | "paced";
  status: number | null;
  /** null for `forbidden`: the account is not held. */
  until: number | null;
  given: boolean;
}
export interface ProviderAnswer {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}
export interface AccountMarks {
  get(ids: string[]): Promise<Record<string, AccountMark>>;
  put(id: string, mark: AccountMark): Promise<void>;
}
export interface Unavailable {
  service: string | null;
  purpose: string | null;
  /** No account could ever serve; else every one is held. */
  none: boolean;
  retryAt: number | null;
  held: { id: string; state: HoldState; status: number | null; until: number }[];
}
export interface AccountMove {
  service: string;
  from: string;
  /** null: no account was left. */
  to: string | null;
  state: AccountSignal["state"];
  status: number | null;
  until: number | null;
}

export declare const SECRET_PREFIX: string;
export declare function accountId(service: string, account: string): string;
export declare function secretName(service: string, account: string, field: string): string;
export declare function parseSecretName(name: string): { service: string; account: string; field: string } | null;
export declare function bindingName(service: string, account: string): string;
export declare function bindingPrefix(service: string): string;
export declare function parseBindingName(name: string): { service: string; account: string } | null;
export declare function needName(service: string, field: string): string;
export declare function parseNeed(need: string): { service: string; field: string } | null;
export declare function servicesOf(needs: readonly string[] | undefined): string[];
export declare function declaredAccounts(rows: readonly (readonly string[])[]): { declared: DeclaredAccount[]; problems: string[] };
export declare function accountsFrom(
  values: Record<string, unknown>,
  declared?: readonly DeclaredAccount[],
): { services: Record<string, ServiceAccount[]>; problems: string[] };
export declare function bindingValue(account: ServiceAccount): string;
export declare function accountsOfBindings(service: string, bindings: object | null | undefined): ServiceAccount[];
export declare function fieldsFor(account: ServiceAccount, needs: readonly string[] | undefined): Record<string, string>;
export declare function holds(account: ServiceAccount, needs: readonly string[] | undefined): boolean;
export declare const HOLD_STATES: readonly HoldState[];
export declare const HOLD_MS: Readonly<Record<HoldState, number>>;
export declare const HOLD_MAX_MS: number;
export declare function retryTimeOf(headers: Record<string, string> | undefined, now: number): number | null;
export declare function signalOf(answer: ProviderAnswer | null | undefined, now: number): AccountSignal | null;
export declare function heldAt(mark: AccountMark | undefined, now: number): boolean;
export declare function chooseAccount(input: {
  service?: string;
  accounts: readonly ServiceAccount[];
  marks?: Record<string, AccountMark>;
  purpose?: string;
  needs?: readonly string[];
  now: number;
  affinity?: string | null;
  spread?: string | number;
  exclude?: readonly string[];
}): { account: ServiceAccount; unavailable?: undefined } | { account: null; unavailable: Unavailable };
export declare function unavailableText(u: Unavailable): string;
export declare function memoryMarks(): AccountMarks;
export declare function runWithAccounts<T>(input: {
  service: string;
  accounts: readonly ServiceAccount[];
  marks: AccountMarks;
  purpose?: string;
  needs?: readonly string[];
  now: () => number;
  affinity?: string | null;
  spread?: string | number;
  /** True only for a call that may be made twice (an idempotent read, a model call before any output). */
  repeatable: boolean;
  call: (account: ServiceAccount) => Promise<{ value: T; answer?: ProviderAnswer; signal?: AccountSignal }>;
  signal?: (answer: ProviderAnswer, now: number) => AccountSignal | null;
  onMove?: (move: AccountMove) => void;
}): Promise<
  | { value: T; account: ServiceAccount; signal: AccountSignal | null; moves: AccountMove[]; unavailable?: undefined }
  | { unavailable: Unavailable; moves: AccountMove[] }
>;
export declare const TOOL_ENV: Readonly<Record<string, Readonly<Record<string, string>>>>;
export declare function toolEnv(tool: string, account: ServiceAccount): Record<string, string>;
