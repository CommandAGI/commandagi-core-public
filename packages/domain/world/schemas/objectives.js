/**
 * The objectives family (docs/records.md § 2, docs/objectives.md § the stall evaluator): what has stopped moving in
 * the objectives document of a business, plus spend stalls, repeat holds, and milestone graduations. The evaluators
 * in objectives.js (`evaluateObjectiveStalls`, `evaluateSpendStalled`, `evaluateRepeatHold`,
 * `evaluateObjectiveGraduations`) make these classes; the `objectives` source appends them to the business's thread,
 * and a record wakes its agent.
 *
 * Each record is derived by a rule from the document, the thread's questions and the event ledgers: nobody
 * measured it and no person stated it, so it carries no `assertion`. `hours` and the other durations are exact
 * arithmetic on the recorded times.
 */
const id = describe => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const idOrNull = describe => ({ type: 'string?', u: 'exact', semantic: 'id', describe });
const textOrNull = describe => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const time = describe => ({ type: 'time', u: 'exact', semantic: 'time', describe });
const hours = describe => ({ type: 'number', u: 'exact', semantic: 'duration', describe: `${describe}, in hours` });
const ROLES = ['founder', 'buyer', 'investor', 'partner', 'advisor', 'supplier', 'regulator', 'agent'];

export default {
    'objective.stalled': {
        describe: 'An open objective of a business that has stopped moving: no movement for more than its hours, or its deadline passed',
        subject: 'the objective (`objective:<its id in the document>`)',
        at: 'the time of the sweep that found it',
        key: 'objective.stalled:<id>:<reason>:<the last movement, or the deadline>[:<period>]: one episode of one stall; a period number only with repeatEveryHours',
        fields: {
            objectiveId: id('the objective\'s id in its document'),
            kind: { type: ['quantified', 'semantic'], u: 'exact', semantic: 'code' },
            title: { type: 'string', u: 'exact', semantic: 'text', describe: 'the objective\'s one line, as the document says it' },
            blocker: { type: [...ROLES, null], u: 'exact', semantic: 'code', describe: 'the counterparty role that blocks it' },
            waitingOn: idOrNull('who it waits on now: a role, or an actor id of the relationship graph'),
            progress: { type: 'object', u: 'exact', describe: 'what it has reached at the sweep (objectives.js objectiveProgress): fraction, remaining and pace for a quantified one; waitingHours for a semantic one' },
            reason: { type: ['no_movement', 'deadline_passed'], u: 'exact', semantic: 'code' },
            since: time('the last movement (no_movement), or the deadline (deadline_passed)'),
            hours: hours('how long ago `since` is'),
            staleAfterHours: hours('the threshold: the objective\'s, else the document\'s, else 48'),
        },
    },
    'approval.aging': {
        describe: 'An approval a person or an agent was asked for (a question of the business\'s thread) that waits longer than its hours',
        subject: 'the approval (`approval:<the question\'s id>`)',
        at: 'the time of the sweep that found it',
        key: 'approval.aging:<approval id>:<requested at>[:<period>]',
        fields: {
            approvalId: id('the question\'s id'),
            objectiveId: idOrNull('the objective it is for, when the question names one'),
            objectiveTitle: textOrNull('that objective\'s one line'),
            waitingOn: idOrNull('who it waits for: the question\'s first assignee'),
            requestedAt: time('when it was asked'),
            hours: hours('how long it has waited'),
            agingAfterHours: hours('the threshold: the source\'s approvalAgingHours, else 24'),
        },
    },
    'counterparty.overdue': {
        describe: 'An ask of a counterparty (an outbound event of the actor ledger with an `ask`) with no answer past its due time',
        subject: 'the counterparty (`counterparty:<actor id>`, or its role when the ask names no actor)',
        at: 'the time of the sweep that found it',
        key: 'counterparty.overdue:<ask id>:<due at>[:<period>]',
        fields: {
            askId: id('the ask\'s id: the ledger event\'s, unless the ask names its own'),
            objectiveId: idOrNull('the objective it is for, when the ask names one'),
            objectiveTitle: textOrNull('that objective\'s one line'),
            role: { type: ROLES, u: 'exact', semantic: 'code', describe: 'the counterparty role that owes the answer' },
            actorId: idOrNull('the actor of the relationship graph that was asked'),
            askedAt: time('when the ask was sent'),
            dueAt: time('when the answer was due: the ask\'s dueAt (a day holds until it ends, UTC), else counterpartyOverdueHours after the ask'),
            hoursOverdue: hours('how long past due'),
        },
    },
    'objective.spend_stalled': {
        describe: 'An open objective whose cumulative spend since its last progress or phase advance exceeds its spend-delta limit',
        subject: 'the objective (`objective:<its id in the document>`)',
        at: 'the time of the sweep that found it',
        key: 'objective.spend_stalled:<id>:<since|origin>:<maxSpendDeltaUsd>',
        currency: 'USD',
        fields: {
            objectiveId: id('the objective\'s id in its document'),
            kind: { type: ['quantified', 'semantic'], u: 'exact', semantic: 'code' },
            title: { type: 'string', u: 'exact', semantic: 'text', describe: 'the objective\'s one line, as the document says it' },
            blocker: { type: [...ROLES, null], u: 'exact', semantic: 'code', describe: 'the counterparty role that blocks it' },
            waitingOn: idOrNull('who it waits on now: a role, or an actor id of the relationship graph'),
            spendDeltaUsd: { type: 'number', u: 'exact', semantic: 'money', unit: 'money', describe: 'cumulative spend since the last progress or phase advance, in USD' },
            maxSpendDeltaUsd: { type: 'number', u: 'exact', semantic: 'money', unit: 'money', describe: 'the threshold: the objective\'s, else the source\'s, else 50' },
            since: { type: 'time?', u: 'exact', semantic: 'time', describe: 'the last progress or phase advance, or null when counted from origin' },
            spendEventCount: { type: 'integer', u: 'exact', semantic: 'count', describe: 'how many spend events contributed to spendDeltaUsd' },
        },
    },
    'objective.repeat_hold': {
        describe: 'An open objective whose consecutive evaluations or reviews remain on hold or internal-only scope',
        subject: 'the objective (`objective:<its id in the document>`)',
        at: 'the time of the sweep that found it',
        key: 'objective.repeat_hold:<id>:<firstHoldAt>:<consecutiveHolds>',
        fields: {
            objectiveId: id('the objective\'s id in its document'),
            kind: { type: ['quantified', 'semantic'], u: 'exact', semantic: 'code' },
            title: { type: 'string', u: 'exact', semantic: 'text', describe: 'the objective\'s one line, as the document says it' },
            blocker: { type: [...ROLES, null], u: 'exact', semantic: 'code', describe: 'the counterparty role that blocks it' },
            waitingOn: idOrNull('who it waits on now: a role, or an actor id of the relationship graph'),
            consecutiveHolds: { type: 'integer', u: 'exact', semantic: 'count', describe: 'number of consecutive hold or internal-only evaluations' },
            maxConsecutiveHolds: { type: 'integer', u: 'exact', semantic: 'count', describe: 'the threshold: the objective\'s, else the source\'s, else 2' },
            firstHoldAt: time('when the current hold streak began'),
            lastHoldAt: time('when the latest hold evaluation occurred'),
            lastScope: textOrNull('scope of the latest hold evaluation, when stated'),
            lastVerdict: textOrNull('verdict, decision, or outcome of the latest hold evaluation, when stated'),
        },
    },
    'objective.graduated': {
        describe: 'An objective that published or certified a milestone or report, with structured target roles',
        subject: 'the objective (`objective:<its id in the document>`)',
        at: 'the time of the sweep that found it',
        key: 'objective.graduated:<id>:<milestoneId>:<graduationKind>',
        fields: {
            objectiveId: id('the objective\'s id in its document'),
            kind: { type: ['quantified', 'semantic'], u: 'exact', semantic: 'code' },
            title: { type: 'string', u: 'exact', semantic: 'text', describe: 'the objective\'s one line, as the document says it' },
            graduationKind: { type: ['objective.milestone_published', 'objective.report_published', 'objective.certified'], u: 'exact', semantic: 'code' },
            milestoneId: id('the milestone, report or certification event id'),
            artifact: textOrNull('path or reference to the graduated artifact, when named'),
            version: { type: 'number?', u: 'exact', semantic: 'count', describe: 'version of the graduated milestone or artifact, when named' },
            graduatedAt: time('when the milestone, report or certification happened'),
            roleTargets: { type: 'object', u: 'exact', describe: 'structured target roles ({ review_chair, supervisor, consumers }) for the graduated milestone' },
        },
    },
};
