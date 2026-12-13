/**
 * `statistics_ask` on a host (docs/statistics.md § demand): an agent asks for a series. The Drive that holds
 * `statistics/asked.csv` and the values is the commandagi account's, which the platform writes, so the host checks the
 * ask's shape (a refusal needs no network), then asks the platform with this host's key. The platform appends the row
 * and reads the series once, paced under the publisher's limit (the adapter's own rate bucket). The row's `asked_by` is
 * the key's principal there; the host adds who asked here (`who.principal`, proven by this host) to its note, as the
 * host's word.
 */
import { ASK_TOOL, askShapeProblem } from '../../domain/world/statistics-ask.js';

export { ASK_TOOL };

const refuse = (message, status = 422) => Object.assign(Error(message), { status });

export function createStatisticsAsk({ platform, hostId, fetchImpl = fetch, timeoutMs = 90000 }) {
    return {
        async ask(who, args = {}) {
            const { folder, ...ask } = args;
            const problem = askShapeProblem(ask);
            if (problem) throw refuse(problem);
            const credential = await platform().catch(() => null);
            if (!credential?.api || !credential?.apiKey) throw refuse('this host is signed in to no account, and statistics/asked.csv is in the commandagi account\'s Drive: sign in (commandagi login) and ask again', 401);
            const res = await fetchImpl(new URL('/statistics/ask', credential.api), {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${credential.apiKey}` },
                body: JSON.stringify({ ...ask, via: `host:${hostId} as ${who.principal}` }),
                signal: AbortSignal.timeout(timeoutMs),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw refuse(body.message ?? body.error ?? `the platform answered ${res.status}`, res.status);
            return body;
        },
    };
}
