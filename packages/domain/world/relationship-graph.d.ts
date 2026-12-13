import type { CapabilityNode } from './institutional-capability-graph.js';

export type CategoricalDataScope = 'org_private' | 'public_and_platform' | 'benchmark_opt_in';
export type ActorKind = 'person' | 'organization' | 'institution' | 'regulator' | 'intermediary';
export type ActorStatus = 'active' | 'prospect' | 'dormant' | 'ended' | 'do-not-contact';

export type DirectEventKind =
    | 'email_sent'
    | 'email_received'
    | 'call_completed'
    | 'meeting_held'
    | 'intro_made'
    | 'rfq_sent'
    | 'quote_received'
    | 'contract_proposed'
    | 'contract_signed'
    | 'filing_submitted'
    | 'decision_issued'
    | 'payment_settled'
    | 'shipment_delivered'
    | 'escalation_resolved';

export type ObservedEventKind =
    | 'job_change'
    | 'funding_round'
    | 'filing_published'
    | 'product_launched'
    | 'price_changed'
    | 'license_granted'
    | 'public_statement'
    | 'partnership_announced'
    | 'regulatory_action';

export type ActorEventKind = DirectEventKind | ObservedEventKind;
export type EventDirection = 'outbound' | 'inbound' | 'mutual' | 'observed';
export type EventOutcome = 'succeeded' | 'partial' | 'failed' | 'blocked' | 'observed';
export type ContactChannel = 'voice_call' | 'sms' | 'in_app' | 'slack' | 'x_dm' | 'email' | 'postal';
export type ChannelOutcomeKind = 'answered' | 'replied_fast' | 'voicemail' | 'snoozed' | 'no_answer' | 'ignored' | 'opted_out' | 'opted_in';
export type Urgency = 'low' | 'normal' | 'high';
export interface ChannelCap {
    max: number;
    perHours: number;
}

export interface ActorIdentifiers {
    emails?: string[];
    domains?: string[];
    phones?: string[];
    handles?: Record<string, string> | string[];
    lei?: string;
    cik?: string;
    vcardRef?: string;
}

export interface ActorAffiliation {
    orgId: string;
    role: string;
    authority?: string;
    active?: boolean;
}

export interface ActorProvenance {
    source: string;
    observedAt?: string | null;
    recordedBy?: string | null;
    method?: string | null;
}

/** When and how often an actor takes our outreach: `selectNextChannel` reads it unless its caller passes its own. */
export interface ContactPolicy {
    /** An IANA time zone (`America/Chicago`): the clock `quietHours` is read on. */
    timeZone: string;
    quietHours?: { from: string; to: string; channels?: ContactChannel[] };
    caps?: Partial<Record<ContactChannel, ChannelCap>>;
}

export interface ContactActorInput {
    id: string;
    kind: ActorKind;
    displayName: string;
    identifiers?: ActorIdentifiers;
    affiliations?: ActorAffiliation[];
    capabilitiesGranted?: string[];
    tags?: string[];
    dataScope?: CategoricalDataScope;
    provenance: ActorProvenance | string;
    status?: ActorStatus;
    jurisdictions?: string[];
    humanGateRequired?: boolean;
    defaultCostUsd?: number | null;
    defaultLeadTimeHours?: number | null;
    contactPolicy?: ContactPolicy | null;
}

export interface ContactActor {
    id: string;
    kind: ActorKind;
    displayName: string;
    identifiers: ActorIdentifiers;
    affiliations: ActorAffiliation[];
    capabilitiesGranted: string[];
    tags: string[];
    dataScope: CategoricalDataScope;
    provenance: ActorProvenance;
    status: ActorStatus;
    contactPolicy?: ContactPolicy;
    jurisdictions?: string[];
    humanGateRequired?: boolean;
    defaultCostUsd?: number | null;
    defaultLeadTimeHours?: number | null;
}

export interface ActorEventInput {
    id: string;
    t: string;
    actorIds: string[];
    targetActorId?: string | null;
    direction: EventDirection;
    kind: ActorEventKind;
    /** A `ContactChannel` feeds the channel's posterior; another word is kept and feeds none. */
    channel?: ContactChannel | (string & {}) | null;
    summary: string;
    processSlug?: string | null;
    capabilityRef?: string | null;
    runRef?: string | null;
    /** Absent with an `outcomeKind`: the kind's outcome (`CHANNEL_OUTCOME_KINDS`). Present: it must equal it. */
    outcome?: EventOutcome | null;
    /** What the attempt on `channel` met. In the hashed body only when present. */
    outcomeKind?: ChannelOutcomeKind | null;
    /**
     * An outbound direct event that asks the counterparty for an answer: the role that owes it, when it is due (a day
     * or a time), and the objective it is for. `id` is the ask's id (absent: the event's). Hashed when present.
     */
    ask?: { id?: string | null; role: string; dueAt?: string | null; objectiveId?: string | null } | null;
    /** An inbound or a mutual event that answers an ask, by the ask's id. Hashed when present. */
    answers?: string | null;
    /**
     * The attempt this event is the outcome of (a reply to it, or the record that nobody replied), by its event id.
     * Such an event is no attempt of its own: a cap does not count it. Hashed when present.
     */
    of?: string | null;
    costUsd?: number | null;
    latencyHours?: number | null;
    trustDelta?: number | null;
    unlocksCapability?: string | null;
    dataScope?: CategoricalDataScope;
    evidenceRef?: string | null;
}

export interface ActorEvent extends Omit<ActorEventInput, 'dataScope'> {
    targetActorId: string | null;
    channel: string | null;
    processSlug: string | null;
    capabilityRef: string | null;
    runRef: string | null;
    outcome: EventOutcome | null;
    costUsd: number | null;
    latencyHours: number | null;
    trustDelta: number | null;
    unlocksCapability: string | null;
    dataScope: CategoricalDataScope;
    evidenceRef: string | null;
    prevHash: string;
    hash: string;
}

export interface MetricSummary {
    count: number;
    mean: number;
    median: number;
}

export interface EmpiricalPosterior {
    alpha: number;
    beta: number;
    pSuccess: number;
    sampleCount: number;
    confidence: number;
    trustScore: number;
    costUsd: MetricSummary;
    latencyHours: MetricSummary;
    expectedCostUsd: number;
    expectedLeadTimeHours: number;
    eventIds: string[];
    lastEventAt: string | null;
}

export interface ChannelPosterior extends EmpiricalPosterior {
    channel: ContactChannel;
    /** The newest run of `failed` or `blocked` attempts; a `succeeded` one ends it, a `partial` one keeps it. */
    consecutiveFailures: number;
    lastOutcomeKind: ChannelOutcomeKind | null;
}

export interface GraphActorNode extends ContactActor {
    /** `do-not-contact`, or opted out with no channel opened again. */
    blocked: boolean;
    /** The standing opt-out: the first one the person has not taken back. */
    optedOut: { at: string; channel: string | null; eventId: string } | null;
    /** The person's last opt-in that changed anything (an inbound `opted_in` event), or null. */
    optedIn: { at: string; channel: string | null; eventId: string } | null;
    /** The channels the person opened again while an opt-out stands (an opt-in on a channel the opt-out did not name). */
    reopenedChannels: ContactChannel[];
    stats: EmpiricalPosterior;
    momentum: {
        score: number;
        eventCount: number;
        recentEvents: Array<{
            id: string;
            t: string;
            kind: ActorEventKind;
            summary: string;
            weight: number;
            momentumContribution: number;
            dataScope: CategoricalDataScope;
        }>;
    };
}

export interface WarmIntroEdge {
    id: string;
    kind: 'warm_intro';
    fromActorId: string;
    toActorId: string;
    source: 'intro_made' | 'shared_affiliation';
    sharedOrgId: string | null;
    dataScope: CategoricalDataScope;
    stats: EmpiricalPosterior;
    introducerTrust: number;
    targetBlocked: boolean;
}

export interface CapabilityUnlockEdge {
    id: string;
    kind: 'capability_unlock';
    actorId: string;
    capabilityId: string;
    capabilityName: string;
    prerequisites: string[];
    humanGates: string[];
    dataScope: CategoricalDataScope;
    stats: EmpiricalPosterior;
    actorBlocked: boolean;
}

export interface ScopeAudit {
    allowedScopes: CategoricalDataScope[];
    excludedActorCount: number;
    excludedEventCount: number;
    actorCountsByScope: Record<CategoricalDataScope, number>;
    eventCountsByScope: Record<CategoricalDataScope, number>;
}

export interface InstitutionalSituationGraph {
    asOf: string;
    capabilityGraph: Readonly<Record<string, CapabilityNode>>;
    actors: Map<string, GraphActorNode>;
    actorList: GraphActorNode[];
    events: ActorEvent[];
    /** `channelPosteriors[actorId][channel]`: only the channels with an event. */
    channelPosteriors: Record<string, Partial<Record<ContactChannel, ChannelPosterior>>>;
    warmIntroEdges: WarmIntroEdge[];
    capabilityUnlockEdges: CapabilityUnlockEdge[];
    capabilities: string[];
    indices: {
        warmIntrosFrom: Map<string, WarmIntroEdge[]>;
        warmIntrosTo: Map<string, WarmIntroEdge[]>;
        capEdgesByCapability: Map<string, CapabilityUnlockEdge[]>;
    };
    params: {
        priorAlpha: number;
        priorBeta: number;
        coldPriorAlpha: number;
        coldPriorBeta: number;
        warmPriorAlpha: number;
        warmPriorBeta: number;
        priorStrength: number;
        recencyHalfLifeDays: number;
    };
    scopeAudit: ScopeAudit;
}

export interface QuietHours {
    /** An IANA time zone (`America/Chicago`). */
    timeZone: string;
    /** `HH:MM`, 24-hour, in `timeZone`. Later than `to`: the window crosses midnight. */
    from: string;
    to: string;
    /** The channels the window holds (absent: `INTERRUPTING_CHANNELS`). */
    channels?: ContactChannel[];
}

export interface SelectNextChannelOptions {
    urgency?: Urgency;
    /** An ISO 8601 time or epoch milliseconds. Required: the module reads no clock. */
    now: string | number;
    /** The ladder, in order (absent: `CONTACT_CHANNELS`). */
    allowedChannels?: readonly ContactChannel[];
    /** Absent: the actor's own `contactPolicy`. `null`: none. */
    quietHours?: QuietHours | null;
    /** Absent: the actor's own `contactPolicy.caps`, then `DEFAULT_CHANNEL_CAPS`. */
    caps?: Partial<Record<ContactChannel, ChannelCap>> | null;
    /** The consecutive failures from which a channel's score is halved, once for each (absent: 2). */
    demoteAfter?: number;
}

export type ChannelReason =
    | { code: 'unknown_actor' }
    | { code: 'do_not_contact' }
    | { code: 'opted_out'; at: string; channel: string | null; eventId: string; /** On a candidate: the channel it keeps closed. */ closes?: ContactChannel }
    | { code: 'demoted'; channel: ContactChannel; consecutiveFailures: number; factor: number }
    | { code: 'quiet_hours'; channel: ContactChannel; until: string; timeZone: string }
    | { code: 'cap_reached'; channel: ContactChannel; attempts: number; max: number; perHours: number; until: string | null }
    | { code: 'selected'; channel: ContactChannel; score: number; pSuccess: number }
    | { code: 'no_eligible_channel'; nextEligibleAt: string | null };

export interface ChannelCandidate {
    channel: ContactChannel;
    eligible: boolean;
    score: number;
    pSuccess: number;
    sampleCount: number;
    consecutiveFailures: number;
    lastOutcomeKind: ChannelOutcomeKind | null;
    attemptsInWindow: number;
    cap: ChannelCap;
    /** When a channel that is not eligible is again; null when eligible or never (a cap of 0). */
    availableAt: string | null;
    reasons: ChannelReason[];
}

export interface ChannelSelection {
    actorId: string;
    now: string;
    urgency: Urgency;
    channel: ContactChannel | null;
    /** True when the actor is `do-not-contact` or opted out: no channel, and no candidates. */
    suppressed: boolean;
    /** With no eligible channel: the earliest time one is eligible again. */
    nextEligibleAt: string | null;
    reasons: ChannelReason[];
    candidates: ChannelCandidate[];
}

export interface InstitutionalPosture {
    currentCapabilities?: string[];
    reachedActors?: string[];
    targetCapability?: string | null;
    targetActorId?: string | null;
    budgetUsd?: number;
    maxLeadTimeHours?: number;
    gamma?: number;
    costWeight?: number;
    timeWeight?: number;
    rewardGoal?: number;
    failPenalty?: number;
}

export type CandidateHop =
    | { kind: 'direct_outreach'; toActorId: string; hopId?: string; costUsd?: number; leadTimeHours?: number }
    | { kind: 'warm_intro'; fromActorId: string; toActorId: string; hopId?: string; costUsd?: number; leadTimeHours?: number }
    | { kind: 'capability_unlock'; actorId: string; capabilityId: string; hopId?: string; costUsd?: number; leadTimeHours?: number };

export interface HopQEvaluation {
    hopId: string;
    kind: 'direct_outreach' | 'warm_intro' | 'capability_unlock';
    fromActorId: string | null;
    fromActorName: string | null;
    toActorId: string;
    actorName: string;
    capabilityId: string | null;
    capabilityName?: string;
    label: string;
    qValue: number;
    pSuccess: number;
    confidence: number;
    sampleCount: number;
    expectedCostUsd: number;
    expectedLeadTimeHours: number;
    trustScore: number;
    immediateReward: number;
    vSuccess: number;
    vFail: number;
    achievesGoal: boolean;
    rationale: string[];
    humanGates: string[];
    dataScope: CategoricalDataScope;
    prerequisitesMet: boolean;
    missingPrerequisites: string[];
}

export interface TrajectoryPlan {
    signature: string;
    goalReached: boolean;
    hopCount: number;
    hops: HopQEvaluation[];
    totalQ: number;
    cumulativeSuccessProb: number;
    totalExpectedCostUsd: number;
    totalExpectedLeadTimeHours: number;
    minConfidence: number;
    humanGates: string[];
    dataScopes: CategoricalDataScope[];
}

export interface RelationshipWorkspace {
    kind: string;
    name: string;
    organization: string | null;
    asOf: string | null;
    allowedScopes: CategoricalDataScope[];
    actors: ContactActor[];
    events: ActorEvent[];
    defaultPosture: InstitutionalPosture;
}

export declare const DATA_SCOPES: readonly CategoricalDataScope[];
export declare const ACTOR_KINDS: readonly ActorKind[];
export declare const ACTOR_STATUSES: readonly ActorStatus[];
export declare const DIRECT_EVENT_KINDS: readonly DirectEventKind[];
export declare const OBSERVED_EVENT_KINDS: readonly ObservedEventKind[];
export declare const ACTOR_EVENT_KINDS: readonly ActorEventKind[];
export declare const EVENT_DIRECTIONS: readonly EventDirection[];
export declare const EVENT_OUTCOMES: readonly EventOutcome[];
export declare const GENESIS_HASH: string;
export declare const CONTACT_CHANNELS: readonly ContactChannel[];
export declare const CHANNEL_OUTCOME_KINDS: Readonly<Record<ChannelOutcomeKind, EventOutcome>>;
export declare const DEFAULT_CHANNEL_CAPS: Readonly<Record<ContactChannel, Readonly<ChannelCap>>>;
export declare const INTERRUPTING_CHANNELS: readonly ContactChannel[];
export declare const URGENCIES: readonly Urgency[];

export declare function isValidDataScope(scope: unknown): scope is CategoricalDataScope;
export declare function normalizeAllowedScopes(allowedScopes?: Iterable<CategoricalDataScope> | CategoricalDataScope | null): CategoricalDataScope[];
export declare function isScopeAllowed(scope: unknown, allowedScopes?: Iterable<CategoricalDataScope> | CategoricalDataScope | null): boolean;

export declare function validateContactActor(actor: unknown): { valid: boolean; errors: string[] };
export declare function createContactActor(input: ContactActorInput): ContactActor;

export declare function actorFromRelationshipRow(row: Record<string, unknown>, options?: { dataScope?: CategoricalDataScope; capabilitiesGranted?: string[] }): ContactActor;
export declare function actorFromStakeholder(stakeholder: Record<string, unknown>, options?: { dataScope?: CategoricalDataScope; capabilitiesGranted?: string[] }): ContactActor;
export declare function actorFromResearchProfile(profile: Record<string, unknown>, options?: { id?: string | null; dataScope?: CategoricalDataScope; capabilitiesGranted?: string[] }): ContactActor;
export declare function eventFromTouch(touch: Record<string, unknown>, options?: { dataScope?: CategoricalDataScope; id?: string | null }): ActorEventInput;

export declare function eventFromContactOutcome(
    outcome: { channel: ContactChannel | 'app' | 'call' | 'text'; result: ChannelOutcomeKind; at: string | number },
    options: { actorId: string; dataScope?: CategoricalDataScope; id?: string | null },
): ActorEventInput;

export declare function recordActorEvent(
    ledgerOrEvents: ActorEvent[] | { events: ActorEvent[] } | null | undefined,
    eventInput: ActorEventInput,
): Promise<{ event: ActorEvent; events: ActorEvent[]; headHash: string }>;
export declare function verifyActorEventLedger(
    ledgerOrEvents: ActorEvent[] | { events: ActorEvent[] } | null | undefined,
): Promise<{ valid: boolean; errors: string[]; eventCount: number; headHash: string | null }>;
export declare function serializeActorEventJsonl(eventsOrEvent: ActorEvent | ActorEvent[]): string;
export declare function parseActorEventsJsonl(text: string): { events: ActorEvent[]; problems: Array<{ line: number; error: string }> };

export declare function buildInstitutionalSituationGraph(
    actors?: ContactActorInput[],
    events?: ActorEvent[],
    options?: {
        capabilityGraph?: Readonly<Record<string, CapabilityNode>>;
        allowedScopes?: Iterable<CategoricalDataScope> | CategoricalDataScope;
        asOf?: string | null;
        priorAlpha?: number;
        priorBeta?: number;
        coldPriorAlpha?: number;
        coldPriorBeta?: number;
        warmPriorAlpha?: number;
        warmPriorBeta?: number;
        priorStrength?: number;
        recencyHalfLifeDays?: number;
    },
): InstitutionalSituationGraph;

export declare function selectNextChannel(graph: InstitutionalSituationGraph, actorId: string, options: SelectNextChannelOptions): ChannelSelection;

/** Hours a message on a channel waits for its reply (`replied_fast` inside, `ignored` after). */
export declare const REPLY_WINDOW_HOURS: Readonly<Partial<Record<ContactChannel, number>>>;
export declare function replyOutcomeOf(
    events: readonly ActorEvent[],
    about: { actorId: string; channel: ContactChannel; at: string | number },
): { outcomeKind: 'replied_fast'; of: string; latencyHours: number } | null;
export declare function ignoredAttemptsOf(events: readonly ActorEvent[], now: string | number): ActorEventInput[];
export declare function actorIdOfIdentifier(identifier: { phone?: string | null; email?: string | null }): string | null;
export declare function identifierOfActorId(id: string): { phone: string } | { email: string } | null;
export declare function resolveContactActor(
    actors: readonly ContactActor[] | null | undefined,
    named: { actor?: string | null; phone?: string | null; email?: string | null },
): { actor: ContactActor; known: boolean } | null;

export declare function defaultPostureValueFn(graph: InstitutionalSituationGraph, posture: InstitutionalPosture): number;
export declare function estimateHopQValue(
    graph: InstitutionalSituationGraph,
    posture: InstitutionalPosture,
    hop: CandidateHop,
    valueFn?: (graph: InstitutionalSituationGraph, posture: InstitutionalPosture) => number,
): HopQEvaluation;
export declare function rankNextHops(
    graph: InstitutionalSituationGraph,
    posture: InstitutionalPosture,
    options?: {
        limit?: number;
        valueFn?: (graph: InstitutionalSituationGraph, posture: InstitutionalPosture) => number;
    },
): HopQEvaluation[];
export declare function planOptimalTrajectory(
    graph: InstitutionalSituationGraph,
    posture: InstitutionalPosture,
    options?: {
        maxHops?: number;
        beamWidth?: number;
        topK?: number;
        valueFn?: (graph: InstitutionalSituationGraph, posture: InstitutionalPosture) => number;
    },
): {
    posture: InstitutionalPosture;
    goalAlreadyAchieved: boolean;
    trajectories: TrajectoryPlan[];
    scopeAudit: ScopeAudit;
};

export declare function parseRelationshipWorkspace(raw: unknown): RelationshipWorkspace;
