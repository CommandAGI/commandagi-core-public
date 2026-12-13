/** Types for runs.js (members, forks, conversation; docs/worlds-and-runs.md). */
import type { Channel } from './embodiments.js';
import type { Run, Stream, StreamRecord } from './streams.js';
export interface MembershipFields {
  privileges?: string[];
  wake?: Record<string, unknown>;
  contentWindow?: number;
  model?: Record<string, unknown>;
  plumbing?: Record<string, unknown>;
  credential?: Record<string, unknown>;
  bound?: Record<string, unknown>;
  spawn?: Record<string, unknown>;
  contractId?: string;
  /** Who answers the questions this member assigns to role:supervisor (annotations.js): person:<id> or agent:<id>. */
  supervisor?: string;
  /** An agent's own file: the address of its agent.tsx, so a run it joined opens it. */
  file?: string;
}
export interface MemberRecord extends StreamRecord, MembershipFields {
  kind: 'event';
  event: 'join' | 'leave' | 'change';
  uid?: string;
  device?: string;
  person?: string;
  agent?: string;
  contract?: string;
  replica?: string;
  channel?: string;
  reason?: string;
}
export declare const MEMBER_EVENTS: readonly ['join', 'leave', 'change'];
export declare const MEMBERSHIP_FIELDS: ReadonlyArray<keyof MembershipFields>;
export interface Membership extends MembershipFields {
  key: string;
  kind: 'person' | 'agent';
  id: string;
  joined: string;
  joinClock?: string;
  left: string | null;
}
export declare function membershipsOf(records: MemberRecord[]): Membership[];
export declare function joinsOf(records: MemberRecord[] | null | undefined): Membership[];
export declare const MEMBER_KINDS: readonly ['unit', 'person', 'agent', 'contract', 'replica'];
export declare function memberOf(r: Partial<MemberRecord>): { kind: 'unit' | 'person' | 'agent' | 'contract' | 'replica'; id: string; key: string };
export declare function validateMember<T extends MemberRecord>(r: T): T;
export declare function parseMembers(text: string): { records: MemberRecord[]; problems: Array<{ line: number; message: string }> };
export declare function appendMember(records: MemberRecord[], r: MemberRecord): MemberRecord[];
export declare function membersAt(records: MemberRecord[], t?: number): { units: Array<{ uid: string; device: string; channels: string[] }>; people: string[]; agents: string[]; replicas: string[] };
/** The run's own conversation channel: streams/chat@<replica>/, no unit, format messages. */
export declare const CHAT: Readonly<Channel>;
export declare function parseMemberRef(ref: string): { kind: 'person' | 'agent'; id: string };
export declare function memberLine(r: { t: string; seq: number; hlc?: string; event: string; who: string; reason?: string; fields?: MembershipFields }): MemberRecord;
export declare function message(m: { from: string; text: string; t?: string; turn?: string }): { t?: string; src: 'operator'; kind: 'note'; from: string; text: string; turn?: string };
export declare function messages(records: StreamRecord[]): Array<{ seq: number; t: string; from: string; by?: string; kind: 'person' | 'agent' | 'unknown'; text: string }>;
/** The runs of one file (by its address), newest first; each run carries `ofAddress`. */
export declare function runsOf<T extends Run>(runs: T[], address: string): T[];
export declare function runLabel(run: Run & { standing?: 'ended' | 'live' | 'open' | 'interrupted' }, opts?: { live?: boolean; standing?: 'ended' | 'live' | 'open' | 'interrupted' }): string;
export declare function runStanding(run: Run, opts?: { live?: boolean; streams?: Array<Partial<Stream> | null> | null }): 'ended' | 'live' | 'open' | 'interrupted';
