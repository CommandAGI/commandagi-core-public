/**
 * `objectives` (docs/objectives.md § the platform's sweep, docs/sources.md § drive adapters): the objectives document
 * of a business, read from the thread owner's own Drive, and what has stopped moving, overspent without progress,
 * stalled on repeat holds, or graduated in it. A drive adapter: the runtime reads the files and gives the read's time;
 * this file only runs the evaluators. Pure: no clock, no network.
 *
 *   path     the document, relative to the script's folder (`objectives.json`)
 *   ledger   the actor event ledger whose asks and answers it reads (`../relationships/events.jsonl`); absent: the
 *            sweep reads no counterparty ask. A ledger that is not there yet holds no event
 *   events   optional JSONL file of objective events (`objective.spend`, `objective.phase_advanced`,
 *            `objective.evaluation`, `objective.review`, `objective.milestone_published`,
 *            `objective.report_published`, `objective.certified`, `objective.progress`). Events may also be carried
 *            on `document.events`.
 *
 * The events come from what the platform records (objectives.js `objectiveEventsFrom`): the questions of the
 * thread's own run are the approvals, and the ledger's asks and answers are the counterparty's. A record's `key`
 * names one episode, and a thread drops an append whose key it holds, so a sweep that finds the same episode again
 * appends nothing. `repeatEveryHours` makes one more record each such period while a stall lasts.
 *
 * A read with nothing to emit says `empty`: the document answered, and nothing fired. A document that is not valid
 * JSON or not a valid objectives document fails the read and names the problem; it is never "nothing stalled".
 */
import {
    evaluateObjectiveStalls,
    evaluateSpendStalled,
    evaluateRepeatHold,
    evaluateObjectiveGraduations,
    objectiveEventsFrom,
    STALL_RECORD_CLASSES,
    EXTENDED_OBJECTIVE_RECORD_CLASSES,
} from '../objectives.js';
import { parseActorEventsJsonl } from '../relationship-graph.js';

const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;
const positiveInt = n => Number.isInteger(n) && n >= 1;

function parseObjectiveEventsJsonl(text, path) {
    const events = [];
    const lines = String(text ?? '').split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        let parsed;
        try {
            parsed = JSON.parse(line);
        }
        catch (e) {
            throw new Error(`${path}: line ${i + 1} is not JSON: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error(`${path}: line ${i + 1} must be a JSON object`);
        }
        events.push(parsed);
    }
    return events;
}

export default {
    id: 'objectives',
    describe: 'the objectives document of a business in the thread owner\'s own Drive: stalls, spend stalls, repeat holds and graduations (a drive adapter, worker only)',
    classes: [...STALL_RECORD_CLASSES, ...EXTENDED_OBJECTIVE_RECORD_CLASSES],
    needs: [],
    optional: [],
    minEvery: '5m',
    terms: 'own-objectives',
    params: {
        path: 'string',
        ledger: 'string?',
        events: 'string?',
        repeatEveryHours: 'number?',
        approvalAgingHours: 'number?',
        counterpartyOverdueHours: 'number?',
        maxSpendDeltaUsd: 'number?',
        maxConsecutiveHolds: 'number?',
        roleTargets: 'object?',
    },
    drive: {
        questions: true,
        files: params => [
            { path: params.path },
            ...(params.ledger ? [{ path: params.ledger, optional: true }] : []),
            ...(params.events ? [{ path: params.events, optional: true }] : []),
        ],
        parse(params, files, ctx) {
            for (const name of ['repeatEveryHours', 'approvalAgingHours', 'counterpartyOverdueHours']) {
                if (params[name] !== undefined && params[name] !== null && !positive(params[name])) throw new Error(`${name} is a positive number of hours`);
            }
            if (params.maxSpendDeltaUsd !== undefined && params.maxSpendDeltaUsd !== null && !positive(params.maxSpendDeltaUsd)) {
                throw new Error('maxSpendDeltaUsd is a positive number');
            }
            if (params.maxConsecutiveHolds !== undefined && params.maxConsecutiveHolds !== null && !positiveInt(params.maxConsecutiveHolds)) {
                throw new Error('maxConsecutiveHolds is a positive integer');
            }
            if (params.roleTargets !== undefined && params.roleTargets !== null && (typeof params.roleTargets !== 'object' || Array.isArray(params.roleTargets))) {
                throw new Error('roleTargets must be an object');
            }
            const doc = files[0];
            let idx = 1;
            const ledger = params.ledger ? files[idx++] : null;
            const objectiveEventsFile = params.events ? files[idx++] : null;
            let document;
            try {
                document = JSON.parse(doc.text);
            }
            catch (e) {
                throw new Error(`${doc.path} is not JSON: ${e instanceof Error ? e.message : String(e)}`);
            }
            let ledgerEvents = [];
            if (ledger?.text) {
                const read = parseActorEventsJsonl(ledger.text);
                // A line that does not read is not passed over: an ask in it would never come due.
                if (read.problems.length) throw new Error(`${ledger.path}: ${read.problems.length} line(s) do not read; first: ${`line ${read.problems[0].line}: ${read.problems[0].error}`.slice(0, 200)}`);
                ledgerEvents = read.events;
            }
            const extraEvents = [
                ...(Array.isArray(document?.events) ? document.events : []),
                ...(objectiveEventsFile?.text ? parseObjectiveEventsJsonl(objectiveEventsFile.text, objectiveEventsFile.path) : []),
            ];
            const baseEvents = objectiveEventsFrom({ document, documentPath: doc.path, questions: ctx.questions ?? [], ledgerEvents });
            const events = extraEvents.length ? [...baseEvents, ...extraEvents] : baseEvents;
            const stalls = evaluateObjectiveStalls(document, events, ctx.now, {
                ...(params.repeatEveryHours ? { repeatEveryHours: params.repeatEveryHours } : {}),
                ...(params.approvalAgingHours ? { approvalAgingHours: params.approvalAgingHours } : {}),
                ...(params.counterpartyOverdueHours ? { counterpartyOverdueHours: params.counterpartyOverdueHours } : {}),
            });
            const spendStalls = evaluateSpendStalled(document, events, ctx.now, {
                ...(params.maxSpendDeltaUsd ? { maxSpendDeltaUsd: params.maxSpendDeltaUsd } : {}),
            });
            const repeatHolds = evaluateRepeatHold(document, events, ctx.now, {
                ...(params.maxConsecutiveHolds ? { maxConsecutiveHolds: params.maxConsecutiveHolds } : {}),
            });
            const graduations = evaluateObjectiveGraduations(document, events, ctx.now, {
                ...(params.roleTargets ? { roleTargets: params.roleTargets } : {}),
            });
            const records = [...stalls, ...spendStalls, ...repeatHolds, ...graduations];
            return records.length ? { records } : { records, empty: true };
        },
    },
};
