/**
 * A COMPANY'S FINANCE IN ITS CODE — the elements of `finance` (docs/formats.md § companies, "finance") as parts of the
 * company's tree (`company-code.js` `companyTree`): `<Budget journal>`, one `<BankAccount>` per bank account, one
 * `<Payroll>` per payroll and one `<DataRoom>` per data room with an `<Include document>` per document. They are
 * written after the registrations, in that order. PURE: data in, tree parts out.
 */
import { attrsOf, restOf } from '../../../../domain/document/code/write-back.ts';
import { l10n } from '../../i18n.js';

/** Each finance tag's attributes in the order they are written, and those written even when they say nothing. */
export const FINANCE_TAGS = Object.freeze({
    Budget: { props: ['journal'], always: ['journal'] },
    // A line by `file` (a money account, docs/financial-accounts.md) holds the file alone: no name is written for it.
    BankAccount: { props: ['file', 'name', 'provider', 'last4', 'currency', 'ledger', 'kind', 'statements', 'opened', 'closed'], always: [] },
    Payroll: { props: ['provider', 'ledger', 'register', 'schedule', 'jurisdiction'], always: ['provider'] },
    DataRoom: { props: ['name', 'about', 'expires'], always: ['name'] },
    Include: { props: ['document', 'section'], always: ['document'] }
});
const FINANCE_KEYS = ['budget', 'bankAccounts', 'payroll', 'dataRooms'];

const part = (tag, label, o, source, rest, children = []) => ({ tag, label, attrs: attrsOf(FINANCE_TAGS[tag], o), children, source, ...(rest ? { rest } : {}) });

/** The finance's parts of the company tree, in the order the file writes them; `sources` by the run's paths. */
export function financeParts(f, sources = {}) {
    if (!f) return [];
    return [
        ...(f.budget ? [part('Budget', l10n('workbench.ui.the-budget', 'The budget'), { journal: f.budget }, sources.budget)] : []),
        ...(f.bankAccounts ?? []).map((b, i) => part('BankAccount', l10n('workbench.ui.bank-account-name', 'Bank account {name}', { name: b.name ?? i + 1 }), b, sources[`bankAccounts/${i}`], restOf(b, FINANCE_TAGS.BankAccount.props))),
        ...(f.payroll ?? []).map((p, i) => part('Payroll', l10n('workbench.ui.payroll-provider', 'Payroll ({provider})', { provider: p.provider ?? i + 1 }), p, sources[`payroll/${i}`], restOf(p, FINANCE_TAGS.Payroll.props))),
        ...(f.dataRooms ?? []).map((r, i) => part('DataRoom', l10n('workbench.ui.data-room-name', 'Data room {name}', { name: r.name ?? i + 1 }), r, sources[`dataRooms/${i}`], restOf(r, [...FINANCE_TAGS.DataRoom.props, 'include']),
            (r.include ?? []).map((x, j) => part('Include', l10n('workbench.ui.document-of-the-data-room', '{document} in data room {name}', { document: x.document, name: r.name }), x, sources[`dataRooms/${i}/include/${j}`], restOf(x, FINANCE_TAGS.Include.props)))))
    ];
}
/** What the finance holds that its elements cannot write ("" when nothing): unknown keys, as a tree's `rest`. */
export const financeRest = f => f ? restOf(f, FINANCE_KEYS) : '';
