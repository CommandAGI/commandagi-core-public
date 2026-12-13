export type ObjectiveKind = 'quantified' | 'semantic';
export type CounterpartyRole = 'founder' | 'buyer' | 'investor' | 'partner' | 'advisor' | 'supplier' | 'regulator' | 'agent';
export type ObjectiveStatus = 'open' | 'met' | 'dropped';

/** A time as a file may hold it: an ISO 8601 time, or epoch milliseconds. A created document holds the ISO form. */
export type TimeInput = string | number;

/** One objective as a file holds it. An absent field and a null one mean the same. */
export interface ObjectiveInput {
    id: string;
    kind: ObjectiveKind;
    /** The objective's words. One of `title` and `text` is required; both mean the same. */
    title?: string | null;
    text?: string | null;
    /** A semantic objective's statement (absent: the title says it). */
    statement?: string | null;
    /** Required for `quantified`. */
    target?: number | null;
    /** Required for `quantified`. */
    current?: number | null;
    /** Where `current` started (absent: 0). A target below it counts down. */
    baseline?: number | null;
    unit?: string | null;
    /** A day (`2027-01-01`: until that day ends, UTC) or a time. */
    deadline?: TimeInput | null;
    startedAt?: TimeInput | null;
    /** When the objective was made: the start of its pace when it has no `startedAt`. */
    createdAt?: TimeInput | null;
    /** The counterparty role that blocks the objective. */
    blocker?: CounterpartyRole | null;
    /** Who it waits on: a counterparty role, or an actor id of the relationship graph. */
    waitingOn?: string | null;
    /** Since when it waits. */
    since?: TimeInput | null;
    staleAfterHours?: number | null;
    /** Absent: `open`, or `met` when `done` is true. */
    status?: ObjectiveStatus | null;
    /** `true` is `status: "met"`. */
    done?: boolean | null;
    updatedAt: TimeInput;
}

export interface ObjectivesDocumentInput {
    objectives: ObjectiveInput[];
    /** For an objective that names none (absent: `DEFAULT_STALE_AFTER_HOURS`). */
    staleAfterHours?: number | null;
    updatedAt?: TimeInput | null;
}

export interface Objective {
    id: string;
    kind: ObjectiveKind;
    title: string;
    statement: string | null;
    target: number | null;
    current: number | null;
    baseline: number | null;
    unit: string | null;
    deadline: string | null;
    startedAt: string | null;
    createdAt: string | null;
    blocker: CounterpartyRole | null;
    waitingOn: string | null;
    since: string | null;
    staleAfterHours: number | null;
    status: ObjectiveStatus;
    updatedAt: string;
}

export interface ObjectivesDocument {
    objectives: Objective[];
    staleAfterHours: number | null;
    updatedAt: string | null;
}

export interface QuantifiedProgress {
    kind: 'quantified';
    met: boolean;
    /** From `baseline` to `target`, in [0, 1]. */
    fraction: number;
    remaining: number;
    unit: string | null;
    /** Null with no deadline; negative when it passed. */
    daysLeft: number | null;
    /** Unmet and past the deadline. */
    overdue: boolean;
    /** `remaining` over the days left, a day that has begun counted whole. Null when met, overdue or with no deadline. */
    requiredDailyPace: number | null;
    /** Null with no start (`startedAt`, else `createdAt`). */
    actualDailyPace: number | null;
    /** The share of the time from the start to the deadline that has passed. Null without both. */
    expectedFraction: number | null;
    onTrack: boolean | null;
}

export interface SemanticProgress {
    kind: 'semantic';
    met: boolean;
    waitingOn: string | null;
    /** Null with no `since`. */
    waitingHours: number | null;
}

export type ObjectiveProgress = QuantifiedProgress | SemanticProgress;

export type ObjectiveEvent =
    | { kind: 'objective.progress'; t: TimeInput; objectiveId: string; id?: string }
    | { kind: 'approval.requested'; id: string; t: TimeInput; objectiveId?: string | null; waitingOn?: string | null; agingAfterHours?: number | null }
    | { kind: 'approval.resolved'; id: string; t: TimeInput }
    | { kind: 'counterparty.asked'; id: string; t: TimeInput; role: CounterpartyRole; actorId?: string | null; objectiveId?: string | null; dueAt?: TimeInput | null }
    | { kind: 'counterparty.answered'; id: string; t: TimeInput };

interface StallRecordBase {
    /** Stable for one episode of a stall. */
    key: string;
    /** `now`, as an ISO 8601 time. */
    at: string;
    title: string;
    about: string;
}

export interface ObjectiveStalledRecord extends StallRecordBase {
    class: 'objective.stalled';
    data: {
        objectiveId: string;
        kind: ObjectiveKind;
        title: string;
        blocker: CounterpartyRole | null;
        waitingOn: string | null;
        progress: ObjectiveProgress;
        reason: 'no_movement' | 'deadline_passed';
        /** The last movement, or the deadline. */
        since: string;
        hours: number;
        staleAfterHours: number;
    };
}

export interface ApprovalAgingRecord extends StallRecordBase {
    class: 'approval.aging';
    data: {
        approvalId: string;
        objectiveId: string | null;
        objectiveTitle: string | null;
        waitingOn: string | null;
        requestedAt: string;
        hours: number;
        agingAfterHours: number;
    };
}

export interface CounterpartyOverdueRecord extends StallRecordBase {
    class: 'counterparty.overdue';
    data: {
        askId: string;
        objectiveId: string | null;
        objectiveTitle: string | null;
        role: CounterpartyRole;
        actorId: string | null;
        askedAt: string;
        dueAt: string;
        hoursOverdue: number;
    };
}

export type StallRecord = ObjectiveStalledRecord | ApprovalAgingRecord | CounterpartyOverdueRecord;

export interface EvaluateStallsOptions {
    /** Keys already appended: their records are not returned again. */
    appendedKeys?: Iterable<string>;
    approvalAgingHours?: number;
    counterpartyOverdueHours?: number;
    /** One more record each such period while a stall lasts (absent: one record an episode). */
    repeatEveryHours?: number | null;
}

export declare const OBJECTIVE_KINDS: readonly ObjectiveKind[];
export declare const COUNTERPARTY_ROLES: readonly CounterpartyRole[];
export declare const OBJECTIVE_STATUSES: readonly ObjectiveStatus[];
export declare const OBJECTIVE_EVENT_KINDS: readonly ObjectiveEvent['kind'][];
export declare const STALL_RECORD_CLASSES: readonly StallRecord['class'][];
export declare const DEFAULT_STALE_AFTER_HOURS: number;
export declare const DEFAULT_APPROVAL_AGING_HOURS: number;
export declare const DEFAULT_COUNTERPARTY_OVERDUE_HOURS: number;

export declare function validateObjectivesDocument(document: unknown): { valid: boolean; errors: string[] };
export declare function createObjectivesDocument(input: ObjectivesDocumentInput): ObjectivesDocument;
export declare function objectiveProgress(objective: Objective, now: string | number): ObjectiveProgress;
export declare function deriveObjectives(document: ObjectivesDocumentInput, now: string | number): Array<Objective & { progress: ObjectiveProgress }>;
export declare function evaluateObjectiveStalls(
    document: ObjectivesDocumentInput,
    events: ReadonlyArray<ObjectiveEvent | { kind: string }>,
    now: string | number,
    options?: EvaluateStallsOptions,
): StallRecord[];

/** A question of the business's thread, as the mapping reads it (source-read.d.ts `DriveQuestion`). */
export interface ObjectiveQuestion {
    id: string;
    t: string;
    state: string;
    waitsFor?: string[];
    file?: string | null;
    element?: string | null;
    closedAt?: string | null;
}
/** The evaluator's events from the thread's questions and the actor event ledger (docs/objectives.md § the events). */
export declare function objectiveEventsFrom(input?: {
    document?: ObjectivesDocumentInput | null;
    /** The document's path in its Drive: a question whose `file` ends with it is about this document. */
    documentPath?: string | null;
    questions?: ReadonlyArray<ObjectiveQuestion>;
    ledgerEvents?: ReadonlyArray<Record<string, unknown>>;
}): ObjectiveEvent[];
