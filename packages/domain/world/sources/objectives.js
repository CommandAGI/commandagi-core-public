/**
 * `objectives` (docs/objectives.md § the platform's sweep, docs/sources.md § drive adapters): the objectives document
 * of a business, read from the thread owner's own Drive, and what has stopped moving in it. A drive adapter: the
 * runtime reads the files and gives the read's time; this file only runs the evaluator. Pure: no clock, no network.
 *
 *   path     the document, relative to the script's folder (`objectives.json`)
 *   ledger   the actor event ledger whose asks and answers it reads (`../relationships/events.jsonl`); absent: the
 *            sweep reads no counterparty ask. A ledger that is not there yet holds no event
 *
 * The events come from what the platform records (objectives.js `objectiveEventsFrom`): the questions of the
 * thread's own run are the approvals, and the ledger's asks and answers are the counterparty's. A record's `key`
 * names one episode of a stall, and a thread drops an append whose key it holds, so a sweep that finds the same
 * stall again appends nothing. `repeatEveryHours` makes one more record each such period while the stall lasts.
 *
 * A read with nothing stalled says `empty`: the document answered, and nothing is late. A document that is not valid
 * JSON or not a valid objectives document fails the read and names the problem; it is never "nothing stalled".
 */
import { evaluateObjectiveStalls, objectiveEventsFrom, STALL_RECORD_CLASSES } from '../objectives.js';
import { parseActorEventsJsonl } from '../relationship-graph.js';

const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;

export default {
    id: 'objectives',
    describe: 'the objectives document of a business in the thread owner\'s own Drive: what has stopped moving (a drive adapter, worker only)',
    classes: [...STALL_RECORD_CLASSES],
    needs: [],
    optional: [],
    minEvery: '5m',
    terms: 'own-objectives',
    params: { path: 'string', ledger: 'string?', repeatEveryHours: 'number?', approvalAgingHours: 'number?', counterpartyOverdueHours: 'number?' },
    drive: {
        questions: true,
        files: params => [{ path: params.path }, ...(params.ledger ? [{ path: params.ledger, optional: true }] : [])],
        parse(params, files, ctx) {
            for (const name of ['repeatEveryHours', 'approvalAgingHours', 'counterpartyOverdueHours']) {
                if (params[name] !== undefined && params[name] !== null && !positive(params[name])) throw new Error(`${name} is a positive number of hours`);
            }
            const [doc, ledger] = files;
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
            const events = objectiveEventsFrom({ document, documentPath: doc.path, questions: ctx.questions ?? [], ledgerEvents });
            const records = evaluateObjectiveStalls(document, events, ctx.now, {
                ...(params.repeatEveryHours ? { repeatEveryHours: params.repeatEveryHours } : {}),
                ...(params.approvalAgingHours ? { approvalAgingHours: params.approvalAgingHours } : {}),
                ...(params.counterpartyOverdueHours ? { counterpartyOverdueHours: params.counterpartyOverdueHours } : {}),
            });
            return records.length ? { records } : { records, empty: true };
        },
    },
};
