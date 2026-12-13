/**
 * SEATS — one row of a company's `roles/assignments.csv` (docs/organization.md § people who work in a physical
 * world, docs/seed-people.md): the role, the principal who holds it, what the seat decides, when it is reviewed and
 * the evidence behind it.
 *
 * A seat names its principal by a **ref**, not by a global id (AGENTS.md § files):
 *
 *   user:<id>                                    an account (the sign-off owner, a person who takes a role)
 *   agent:cloud://home/<account>/agents/<folder>  an agent, by its file's address (the drive and the folder of
 *                                                 `agents/<folder>/agent.tsx`)
 *
 * The agent form names the file because the index assigns an agent row's id when the file is written (a random uuid,
 * `reindexAgentFile`), so a seeded file cannot know it; its address it can, and the address still names the agent
 * after any reindex. A bare `agent:<slug>` names no drive — several drives have an `agents/master`.
 *
 * Pure: text in, rows out. Resolving a row to a live account or agent is the platform's
 * (`api-worker/src/data/org-seats.ts`).
 */
import { parseDelimited } from './table.js';

/** The address of an agent's folder: `cloud://home/<account>/agents/<folder>` (the refs `agent.tsx` parents use). */
const AGENT_ADDRESS = /^cloud:\/\/home\/([^/\s]+)\/agents\/([a-z0-9][a-z0-9-]*)$/;

/** The columns a reader uses; a file's other columns are left out. */
const COLUMNS = ['role', 'principal_ref', 'decision_scope', 'grant_refs', 'observed_at', 'review_due', 'evidence_ref'];

/**
 * The principal a `principal_ref` names — `{ kind: 'user', id }` or `{ kind: 'agent', account, folder }` — or null
 * when it names neither form. Whitespace around the ref is not part of it; anything else (a bare slug, an `agent:`
 * id, a misspelt kind) is refused rather than guessed.
 */
export function seatPrincipalOf(ref) {
    const at = String(ref ?? '').trim();
    if (at.startsWith('user:') && at.length > 'user:'.length) return { kind: 'user', id: at.slice('user:'.length) };
    if (at.startsWith('agent:')) {
        const m = AGENT_ADDRESS.exec(at.slice('agent:'.length));
        if (m) return { kind: 'agent', account: m[1], folder: m[2] };
    }
    return null;
}

/** The `principal_ref` a principal writes — the inverse of {@link seatPrincipalOf}. */
export const seatRefOf = p => (p.kind === 'user' ? `user:${p.id}` : `agent:cloud://home/${p.account}/agents/${p.folder}`);

/**
 * The seats of an `roles/assignments.csv` text, in file order: `{ role, principalRef, decisionScope?, grantRefs?,
 * observedAt?, reviewDue?, evidenceRef? }`. Columns are found by name, so their order does not matter; a row with no
 * role or no principal_ref is skipped, and a column a row leaves empty is a column the file does not say.
 */
export function seatsOf(text) {
    const [header = [], ...rows] = parseDelimited(text).rows;
    const names = header.map(h => h.trim().toLowerCase());
    const at = name => names.indexOf(name);
    const col = {};
    for (const c of COLUMNS) col[c] = at(c);
    if (col.role < 0 || col.principal_ref < 0) return [];
    const cell = (row, i) => (i >= 0 ? (row[i] ?? '').trim() : '');
    const seats = [];
    for (const row of rows) {
        const role = cell(row, col.role);
        const principalRef = cell(row, col.principal_ref);
        if (!role || !principalRef) continue;
        // An empty cell is a column the file does not say, not an empty string: only what the file says is written.
        const seat = { role, principalRef };
        if (cell(row, col.decision_scope)) seat.decisionScope = cell(row, col.decision_scope);
        if (cell(row, col.grant_refs)) seat.grantRefs = cell(row, col.grant_refs);
        if (cell(row, col.observed_at)) seat.observedAt = cell(row, col.observed_at);
        if (cell(row, col.review_due)) seat.reviewDue = cell(row, col.review_due);
        if (cell(row, col.evidence_ref)) seat.evidenceRef = cell(row, col.evidence_ref);
        seats.push(seat);
    }
    return seats;
}
