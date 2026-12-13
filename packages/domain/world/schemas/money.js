/**
 * The money family (docs/financial-accounts.md § what the institution says, docs/formats.md § money accounts): the
 * records of a money account's run, `runs/<run>/` beside its `.money.tsx`. A live connection's run is `physical`, a
 * sandbox connection's a `simulation`. Each record names the provider that served it. An amount is whole minor units
 * of its currency as a decimal string ("-420000" is $4,200.00 out): never a float.
 *
 *   money.balance       streams/balances@<connection id>
 *   money.transaction   streams/transactions@<connection id>
 *   money.transfer      streams/transfers@cloud
 *   money.audit         streams/audit@cloud
 */
const minor = describe => ({ type: 'string', u: 'exact', semantic: 'money', describe: `${describe}: whole minor units as a decimal string` });
const provider = { type: 'string', u: 'exact', semantic: 'code', describe: 'the provider that served the record (a row of MONEY_PROVIDERS, packages/domain/world/money.js)' };
const currency = { type: 'string', u: 'exact', semantic: 'currency', describe: 'ISO 4217' };
const t = { type: 'time', u: 'exact', semantic: 'time', describe: 'when the record was written' };
const principal = describe => ({ type: 'string', u: 'exact', semantic: 'id', describe });

export default {
    'money.balance': {
        describe: 'A money account\'s balance as one connection read it',
        subject: 'the money account (its file)',
        at: 'asOf: the time the provider gives the balance for',
        key: '<connection id>:<asOf>',
        fields: {
            t,
            current: minor('the balance; for a card, a loan or a credit line, what is owed'),
            available: { ...minor('what may be spent now, when the provider says'), type: 'string?' },
            currency,
            asOf: { type: 'time', u: 'exact', semantic: 'time', describe: 'the time the provider gives the balance for' },
            provider,
            serviceAccount: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the service account of ours the read used (docs/services.md), when one did' },
            tried: { type: 'string[]?', u: 'exact', semantic: 'code', describe: 'the connections tried before this one answered, in order' },
        },
        quality: { assertion: 'reported' },
    },
    'money.transaction': {
        describe: 'One line of a money account as one connection read it; a pending line that posts is a second record with the same id',
        subject: 'the money account (its file)',
        at: 'posted: the day the provider dates the line',
        key: '<provider>:<id>:<state>',
        fields: {
            t,
            id: { type: 'string', u: 'exact', semantic: 'id', describe: 'the provider\'s id of the line' },
            posted: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day the provider dates the line' },
            amount: minor('signed from the holder\'s side: money out is negative'),
            currency,
            description: { type: 'string?', u: 'exact', semantic: 'text', describe: 'as the provider gives it' },
            counterparty: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the other side as the provider names it, or a counterparty id of the file' },
            state: { type: ['pending', 'posted'], u: 'exact', semantic: 'code', describe: 'only posted lines are booked' },
            provider,
        },
        quality: { assertion: 'reported' },
    },
    'money.transfer': {
        describe: 'A transfer command, written before it is sent, then each state it reaches',
        subject: 'the money account (its file)',
        at: 't: when the state was written',
        key: '<transfer id>:<state>',
        fields: {
            t,
            transfer: { type: 'string', u: 'exact', semantic: 'id', describe: 'the transfer\'s id (its unique key)' },
            state: { type: ['recorded', 'submitted', 'pending', 'settled', 'needs-approval', 'refused', 'returned', 'canceled', 'unknown'], u: 'exact', semantic: 'code', describe: 'TRANSFER_STATES; only settled reads as done' },
            connection: { type: 'string', u: 'exact', semantic: 'id', describe: 'the connection of the file it is sent through: a transfer never moves to another' },
            to: { type: 'string', u: 'exact', semantic: 'id', describe: 'the counterparty id of the file' },
            amount: minor('the amount sent'),
            currency,
            rail: { type: ['ach', 'wire', 'book', 'rtp', 'check'], u: 'exact', semantic: 'code', describe: 'RAILS' },
            memo: { type: 'string?', u: 'exact', semantic: 'text' },
            after: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the transfer this one replaces, refused or returned or canceled' },
            providerId: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the provider\'s id of the transfer, once it gave one' },
            by: principal('the principal that sent the command (program:<key> for a key)'),
            for: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the principal a program acts for' },
            why: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the provider\'s reason for a refusal or a return; where to approve, for needs-approval' },
            provider,
        },
        quality: { assertion: 'reported' },
    },
    'money.audit': {
        describe: 'An act on a money account: a connect, a disconnect, a sync, a grant check that refused, a settings change or a reconciliation',
        subject: 'the money account (its file)',
        at: 't: when the act was recorded',
        key: '<t>:<act>',
        fields: {
            t,
            act: { type: ['connect', 'disconnect', 'sync', 'refused', 'settings', 'reconcile'], u: 'exact', semantic: 'code' },
            by: principal('the principal that acted'),
            for: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the principal a program acts for' },
            connection: { type: 'string?', u: 'exact', semantic: 'id' },
            provider: { ...provider, type: 'string?' },
            detail: { type: 'string?', u: 'exact', semantic: 'text', describe: 'what changed, or the bound a refusal named' },
        },
        quality: { assertion: 'reported' },
    },
};
