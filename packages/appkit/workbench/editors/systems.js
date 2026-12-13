/**
 * Requirements, a system's budgets, an interface and a process flow (docs/formats.md § requirements, budgets and
 * interfaces; § a process flow): four editors of one view. Each file is code (`<name>.req.tsx`, `<name>.system.tsx`,
 * `<name>.interface.tsx`, `<name>.flow.tsx`, or the same in `.py` and `.rs`); the view shows its records as tables and writes each edit back into the code, in the file's
 * language (the shared layer's session loop, dist-apps/code/documents.js). An empty file is a blank document: its first
 * edit writes the whole file.
 *
 * After each write the view asks this computer's host what `commandagi check` says of the file (`POST /systems/check`,
 * local-host/systems.mjs: the same function as the command line), and shows it beside each record: a requirement's
 * status and its evidence, a budget's total against its limit with its largest contributors, each side of an
 * interface with its findings. A drive of no local host (the cloud, this browser) has no such door: the view says
 * where the checks run.
 */
import { h, button, notice, checkbox } from '../dom.js';
import { codeDocuments } from '../apps.js';
import { ensureEditorStyles } from './save.js';
import { l10n, inLine } from '../i18n.js';
import { workflowSurface } from './workflows.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { QUANTITIES } from '../../../domain/world/systems.js';

const REQ = codeFile('\\.req', 'i'), SYSTEM = codeFile('\\.system', 'i'), INTERFACE = codeFile('\\.interface', 'i'), FLOW = codeFile('\\.flow', 'i'), PLAN = codeFile('\\.testplan', 'i');
const dec = new TextDecoder(), enc = new TextEncoder();
const kindOf = path => REQ.test(path) ? 'requirements' : SYSTEM.test(path) ? 'system' : INTERFACE.test(path) ? 'interface' : FLOW.test(path) ? 'flow' : null;

/**
 * The records of a table: the document's list, or, for a list held in each step (a flow's params and measures), every
 * step's records with the step's id beside each.
 */
function rowsOf(spec, doc) {
    // A table of one element (an interface's channel): the document holds it, not a list of it.
    if (spec.single)
        return doc?.[spec.list] ? [doc[spec.list]] : [];
    if (!spec.in)
        return doc?.[spec.list] ?? [];
    return (doc?.[spec.in] ?? []).flatMap(p => (p[spec.list] ?? []).map(r => ({ [spec.parent]: p.id, ...r })));
}
/** The document with a table's records put back (a held list: each record into its step, in order). */
function putRows(spec, doc, rows) {
    if (spec.single) {
        if (rows.length)
            doc[spec.list] = rows[0];
        else
            delete doc[spec.list];
        return;
    }
    if (!spec.in) {
        if (rows.length)
            doc[spec.list] = rows;
        else
            delete doc[spec.list];
        return;
    }
    for (const r of rows)
        if (!(doc[spec.in] ?? []).some(p => p.id === r[spec.parent]))
            throw Error(l10n('workbench.ui.there-is-no-step-step', 'There is no step {step}.', { step: String(r[spec.parent] ?? '') }));
    for (const p of doc[spec.in] ?? []) {
        const mine = rows.filter(r => r[spec.parent] === p.id).map(({ [spec.parent]: _p, ...r }) => r);
        if (mine.length)
            p[spec.list] = mine;
        else
            delete p[spec.list];
    }
}

/** The tables of each kind: which list of the document, which tag, its key, and its fields with how each is typed. */
function specs() {
    const METHODS = ['analysis', 'inspection', 'test', 'demonstration'];
    return {
        requirements: [{
            list: 'requirements', key: 'id', status: 'requirement', title: l10n('workbench.ui.requirements', 'Requirements'),
            noun: l10n('workbench.ui.requirement', 'Requirement'), add: l10n('workbench.ui.add-requirement', 'Add requirement'),
            fields: [
                { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true },
                { name: 'text', label: l10n('workbench.ui.text', 'Text'), required: true, wide: true },
                { name: 'method', label: l10n('workbench.ui.method', 'Method'), type: 'select', options: METHODS, required: true },
                { name: 'verifiedBy', label: l10n('workbench.ui.verified-by', 'Verified by'), type: 'refs' },
                { name: 'design', label: l10n('workbench.ui.design', 'Design'), type: 'refs' },
                { name: 'rationale', label: l10n('workbench.ui.rationale', 'Rationale') },
                { name: 'parent', label: l10n('workbench.ui.derived-from', 'Derived from'), type: 'refs' },
            ],
        }],
        system: [
            {
                list: 'budgets', key: 'id', status: 'budget', title: l10n('workbench.ui.budgets', 'Budgets'), noun: l10n('workbench.ui.budget', 'Budget'), add: l10n('workbench.ui.add-budget', 'Add budget'),
                fields: [
                    { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true },
                    { name: 'quantity', label: l10n('workbench.ui.quantity', 'Quantity'), type: 'suggest', options: QUANTITIES, required: true },
                    { name: 'limit', label: l10n('workbench.ui.limit', 'Limit'), type: 'number', required: true },
                    { name: 'unit', label: l10n('workbench.ui.unit-2', 'Unit') },
                    { name: 'rail', label: l10n('workbench.ui.rail', 'Rail') },
                    { name: 'mode', label: l10n('workbench.ui.mode', 'Mode') },
                    { name: 'peak', label: l10n('workbench.ui.peak', 'Peak'), type: 'bool' },
                    { name: 'per', label: l10n('workbench.ui.per-units', 'Per (units)'), type: 'number' },
                    { name: 'design', label: l10n('workbench.ui.design', 'Design'), wide: true },
                    { name: 'resistance', label: l10n('workbench.ui.resistance-k-w', 'Resistance (K/W)'), type: 'number' },
                    { name: 'margin', label: l10n('workbench.ui.margin', 'Margin'), type: 'number' },
                    { name: 'frequency', label: l10n('workbench.ui.frequency-hz', 'Frequency (Hz)'), type: 'number' },
                    { name: 'range', label: l10n('workbench.ui.range-m', 'Range (m)'), type: 'number' },
                ],
            },
            { list: 'modes', key: 'id', title: l10n('workbench.ui.modes', 'Modes'), noun: l10n('workbench.ui.mode', 'Mode'), add: l10n('workbench.ui.add-mode', 'Add mode'), fields: [{ name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'description', label: l10n('workbench.ui.description', 'Description'), wide: true }] },
            {
                list: 'rails', key: 'id', title: l10n('workbench.ui.rails', 'Rails'), noun: l10n('workbench.ui.rail', 'Rail'), add: l10n('workbench.ui.add-rail', 'Add rail'),
                fields: [{ name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'voltage', label: l10n('workbench.ui.voltage-v', 'Voltage (V)'), type: 'number', required: true }, { name: 'source', label: l10n('workbench.ui.source', 'Source'), wide: true }],
            },
            {
                list: 'converters', key: 'id', title: l10n('workbench.ui.converters', 'Converters'), noun: l10n('workbench.ui.converter', 'Converter'), add: l10n('workbench.ui.add-converter', 'Add converter'),
                fields: [{ name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'input', label: l10n('workbench.ui.input-rail', 'Input rail'), required: true }, { name: 'output', label: l10n('workbench.ui.output-rail', 'Output rail'), required: true }, { name: 'efficiency', label: l10n('workbench.ui.efficiency', 'Efficiency'), type: 'number', required: true }, { name: 'source', label: l10n('workbench.ui.source', 'Source'), wide: true }],
            },
            {
                list: 'loads', key: 'id', title: l10n('workbench.ui.loads', 'Loads'), noun: l10n('workbench.ui.load', 'Load'), add: l10n('workbench.ui.add-load', 'Add load'),
                fields: [
                    { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'part', label: l10n('workbench.ui.part', 'Part'), required: true },
                    { name: 'rail', label: l10n('workbench.ui.rail', 'Rail'), required: true }, { name: 'mode', label: l10n('workbench.ui.mode', 'Mode'), required: true },
                    { name: 'current', label: l10n('workbench.ui.current-a', 'Current (A)'), type: 'number' }, { name: 'power', label: l10n('workbench.ui.power-w', 'Power (W)'), type: 'number' },
                    { name: 'peakCurrent', label: l10n('workbench.ui.peak-current-a', 'Peak current (A)'), type: 'number' }, { name: 'peakPower', label: l10n('workbench.ui.peak-power-w', 'Peak power (W)'), type: 'number' },
                    { name: 'inrushCurrent', label: l10n('workbench.ui.inrush-current-a', 'Inrush current (A)'), type: 'number' },
                    { name: 'duty', label: l10n('workbench.ui.load-duty', 'Duty (0–1)'), type: 'number' },
                    { name: 'source', label: l10n('workbench.ui.source', 'Source'), wide: true },
                ],
            },
            {
                list: 'contributions', key: 'id', title: l10n('workbench.ui.contributions', 'Contributions'), noun: l10n('workbench.ui.contribution', 'Contribution'), add: l10n('workbench.ui.add-contribution', 'Add contribution'),
                fields: [
                    { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'quantity', label: l10n('workbench.ui.quantity', 'Quantity'), type: 'suggest', options: QUANTITIES.filter(q => q !== 'cost'), required: true },
                    { name: 'part', label: l10n('workbench.ui.part', 'Part'), required: true }, { name: 'value', label: l10n('workbench.ui.value', 'Value'), type: 'number', required: true },
                    { name: 'unit', label: l10n('workbench.ui.unit-2', 'Unit') }, { name: 'qty', label: l10n('workbench.ui.qty', 'Qty'), type: 'number' },
                    { name: 'end', label: l10n('workbench.ui.link-end', 'End (tx or rx)'), type: 'suggest', options: ['tx', 'rx'] },
                    { name: 'source', label: l10n('workbench.ui.source', 'Source'), wide: true, required: true },
                ],
            },
            { list: 'boms', key: 'ref', title: l10n('workbench.ui.bills-of-materials', 'Bills of materials'), noun: l10n('workbench.ui.bill-of-materials', 'Bill of materials'), add: l10n('workbench.ui.add-bill-of-materials', 'Add bill of materials'), fields: [{ name: 'ref', label: l10n('workbench.ui.file', 'File'), type: 'refs', required: true, wide: true }] },
            {
                list: 'checks', key: 'id', status: 'check', title: l10n('workbench.ui.checks', 'Checks'), noun: l10n('workbench.ui.check', 'Check'), add: l10n('workbench.ui.add-check', 'Add check'),
                fields: [{ name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'kind', label: l10n('workbench.ui.kind', 'Kind'), type: 'select', options: ['interface', 'trace'], required: true }, { name: 'of', label: l10n('workbench.ui.file', 'File'), type: 'refs', required: true, wide: true }],
            },
        ],
        flow: [
            {
                // A run's inputs (docs/workflows.md § the parameters are not the model's): a private input states no
                // default, so the document holds no secret.
                list: 'inputs', key: 'name', title: l10n('workbench.ui.workflow-inputs', 'Workflow inputs'), noun: l10n('workbench.ui.workflow-input', 'Input'), add: l10n('workbench.ui.workflow-add-input', 'Add input'),
                fields: [
                    { name: 'name', label: l10n('workbench.ui.name', 'Name'), required: true },
                    { name: 'type', label: l10n('workbench.ui.type', 'Type'), type: 'select', options: ['text', 'number', 'boolean'] },
                    { name: 'private', label: l10n('workbench.ui.workflow-private', 'Private'), type: 'bool' },
                    { name: 'required', label: l10n('workbench.ui.required', 'Required'), type: 'bool' },
                    { name: 'default', label: l10n('workbench.ui.default', 'Default'), type: 'scalar' },
                    { name: 'description', label: l10n('workbench.ui.description', 'Description'), wide: true },
                ],
            },
            {
                list: 'steps', key: 'id', status: 'flow', title: l10n('workbench.ui.steps', 'Steps'), noun: l10n('workbench.ui.step', 'Step'), add: l10n('workbench.ui.add-step', 'Add step'),
                fields: [
                    { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'order', label: l10n('workbench.ui.order', 'Order'), type: 'number' },
                    { name: 'kind', label: l10n('workbench.ui.kind', 'Kind'), type: 'select', options: ['work', 'note', 'message', 'command', 'computer', 'robot', 'chain', 'workflow', 'decision', 'agent'] }, { name: 'tool', label: l10n('workbench.ui.tool', 'Tool') },
                    { name: 'by', label: l10n('workbench.ui.by', 'By') }, { name: 'minutes', label: l10n('workbench.ui.minutes', 'Minutes'), type: 'number' },
                    { name: 'setupMinutes', label: l10n('workbench.ui.setup-minutes', 'Setup minutes'), type: 'number' }, { name: 'ratePerHour', label: l10n('workbench.ui.rate-per-hour', 'Rate per hour'), type: 'number' },
                    { name: 'currency', label: l10n('workbench.ui.currency', 'Currency') }, { name: 'fixture', label: l10n('workbench.ui.fixture', 'Fixture') },
                    { name: 'instruction', label: l10n('workbench.ui.instruction', 'Instruction'), wide: true },
                    { name: 'channel', label: l10n('workbench.ui.channel', 'Channel') },
                    { name: 'ref', label: l10n('workbench.ui.reference', 'Reference'), type: 'refs', wide: true },
                    { name: 'command', label: l10n('workbench.ui.workflow-command', 'Command'), wide: true },
                    { name: 'after', label: l10n('workbench.ui.follows', 'Follows'), wide: true },
                    { name: 'surprise', label: l10n('workbench.ui.workflow-surprise', 'Surprise goes to'), type: 'select', options: ['parent', 'agent', 'person'] },
                    { name: 'surpriseTo', label: l10n('workbench.ui.workflow-surprise-to', 'Surprise handler') },
                    // Who may approve the step before it acts: principals, roles (role:<name>) or grants (grant:<address>).
                    { name: 'approval', label: l10n('workbench.ui.workflow-approval', 'Approved by'), wide: true },
                ],
            },
            {
                // What must be observed after a step: `<expect name equals tolerance within>` in a step.
                list: 'expects', in: 'steps', parent: 'step', key: 'name', status: 'flow', title: l10n('workbench.ui.workflow-expectations', 'Expectations'), noun: l10n('workbench.ui.workflow-expectation', 'Expectation'), add: l10n('workbench.ui.workflow-add-expectation', 'Add expectation'),
                fields: [
                    { name: 'step', label: l10n('workbench.ui.step', 'Step'), required: true },
                    { name: 'name', label: l10n('workbench.ui.name', 'Name'), required: true },
                    { name: 'equals', label: l10n('workbench.ui.workflow-equals', 'Equals'), type: 'scalar', required: true },
                    { name: 'tolerance', label: l10n('workbench.ui.workflow-tolerance', 'Tolerance'), type: 'number' },
                    { name: 'within', label: l10n('workbench.ui.workflow-within', 'Within (s)'), type: 'number' },
                ],
            },
            {
                list: 'tools', key: 'id', status: 'flow', title: l10n('workbench.ui.tools', 'Tools'), noun: l10n('workbench.ui.tool', 'Tool'), add: l10n('workbench.ui.add-tool', 'Add tool'),
                fields: [
                    { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'ref', label: l10n('workbench.ui.device-or-item', 'Device or item'), type: 'refs', wide: true },
                    { name: 'name', label: l10n('workbench.ui.name', 'Name') }, { name: 'ratePerHour', label: l10n('workbench.ui.rate-per-hour', 'Rate per hour'), type: 'number' },
                    { name: 'currency', label: l10n('workbench.ui.currency', 'Currency') },
                ],
            },
            {
                list: 'params', in: 'steps', parent: 'step', key: 'name', title: l10n('workbench.ui.recipe-parameters', 'Recipe parameters'), noun: l10n('workbench.ui.parameter', 'Parameter'), add: l10n('workbench.ui.add-parameter', 'Add parameter'),
                fields: [
                    { name: 'step', label: l10n('workbench.ui.step', 'Step'), required: true }, { name: 'name', label: l10n('workbench.ui.name', 'Name'), required: true },
                    { name: 'value', label: l10n('workbench.ui.value', 'Value'), type: 'scalar', required: true }, { name: 'unit', label: l10n('workbench.ui.unit-2', 'Unit') },
                ],
            },
            {
                list: 'measures', in: 'steps', parent: 'step', key: 'id', status: 'flow', title: l10n('workbench.ui.measurements', 'Measurements'), noun: l10n('workbench.ui.measurement', 'Measurement'), add: l10n('workbench.ui.add-measurement', 'Add measurement'),
                fields: [
                    { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'step', label: l10n('workbench.ui.step', 'Step'), required: true },
                    { name: 'name', label: l10n('workbench.ui.name', 'Name') }, { name: 'nominal', label: l10n('workbench.ui.nominal', 'Nominal'), type: 'number' },
                    { name: 'plus', label: l10n('workbench.ui.plus', 'Plus'), type: 'number' }, { name: 'minus', label: l10n('workbench.ui.minus', 'Minus'), type: 'number' },
                    { name: 'min', label: l10n('workbench.ui.min', 'Min'), type: 'number' }, { name: 'max', label: l10n('workbench.ui.max', 'Max'), type: 'number' },
                    { name: 'unit', label: l10n('workbench.ui.unit-2', 'Unit') }, { name: 'method', label: l10n('workbench.ui.method', 'Method') },
                    { name: 'acceptance', label: l10n('workbench.ui.acceptance', 'Acceptance'), wide: true },
                ],
            },
            {
                // A step's <visit>: one more tool the step goes to (LABS-24); a step may visit one tool more than once.
                list: 'visits', in: 'steps', parent: 'step', key: 'tool', repeats: true, title: l10n('workbench.ui.tool-visits', 'Tool visits'), noun: l10n('workbench.ui.visit', 'Visit'), add: l10n('workbench.ui.add-visit', 'Add visit'),
                fields: [
                    { name: 'step', label: l10n('workbench.ui.step', 'Step'), required: true }, { name: 'tool', label: l10n('workbench.ui.tool', 'Tool'), type: 'suggest', options: doc => (doc?.tools ?? []).map(t => t.id), required: true },
                    { name: 'minutes', label: l10n('workbench.ui.minutes', 'Minutes'), type: 'number' }, { name: 'setupMinutes', label: l10n('workbench.ui.setup-minutes', 'Setup minutes'), type: 'number' },
                    { name: 'ratePerHour', label: l10n('workbench.ui.rate-per-hour', 'Rate per hour'), type: 'number' }, { name: 'currency', label: l10n('workbench.ui.currency', 'Currency') },
                    { name: 'instruction', label: l10n('workbench.ui.instruction', 'Instruction'), wide: true },
                ],
            },
        ],
        interface: [
            {
                list: 'pins', key: 'number', title: l10n('workbench.ui.pins', 'Pins'), noun: l10n('workbench.ui.pin', 'Pin'), add: l10n('workbench.ui.add-pin', 'Add pin'),
                fields: [
                    { name: 'number', label: l10n('workbench.ui.number', 'Number'), type: 'number', required: true }, { name: 'signal', label: l10n('workbench.ui.signal', 'Signal'), required: true },
                    { name: 'dir', label: l10n('workbench.ui.direction', 'Direction') }, { name: 'gpio', label: l10n('workbench.ui.gpio', 'GPIO'), type: 'number' },
                    { name: 'at', label: l10n('workbench.ui.at-x-y-mm', 'At (x, y mm)'), type: 'xy' }, { name: 'required', label: l10n('workbench.ui.required', 'Required'), type: 'bool' },
                ],
            },
            { list: 'holes', key: 'id', title: l10n('workbench.ui.mating-holes', 'Mating holes'), noun: l10n('workbench.ui.hole', 'Hole'), add: l10n('workbench.ui.add-hole', 'Add hole'), fields: [{ name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'at', label: l10n('workbench.ui.at-x-y-mm', 'At (x, y mm)'), type: 'xy', required: true }, { name: 'diameter', label: l10n('workbench.ui.diameter-mm', 'Diameter (mm)'), type: 'number' }] },
            {
                list: 'params', key: 'id', title: l10n('workbench.ui.parameters', 'Parameters'), noun: l10n('workbench.ui.parameter', 'Parameter'), add: l10n('workbench.ui.add-parameter', 'Add parameter'),
                fields: [{ name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'value', label: l10n('workbench.ui.value', 'Value'), type: 'scalar', required: true }, { name: 'unit', label: l10n('workbench.ui.unit-2', 'Unit') }],
            },
            {
                list: 'messages', key: 'id', title: l10n('workbench.ui.messages', 'Messages'), noun: l10n('workbench.ui.message', 'Message'), add: l10n('workbench.ui.add-message', 'Add message'),
                fields: [{ name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'text', label: l10n('workbench.ui.text', 'Text') }, { name: 'code', label: l10n('workbench.ui.code', 'Code'), type: 'number' }, { name: 'define', label: l10n('workbench.ui.define', 'Define') }],
            },
            {
                // The link's own channel: what a definition or a unit side's channel is held to (systems.js).
                list: 'channel', single: true, key: 'format', title: l10n('workbench.ui.channel', 'Channel'), noun: l10n('workbench.ui.channel', 'Channel'), add: l10n('workbench.ui.set-the-channel', 'Set the channel'),
                fields: [
                    { name: 'format', label: l10n('workbench.ui.format', 'Format'), required: true }, { name: 'dir', label: l10n('workbench.ui.direction', 'Direction') },
                    { name: 'medium', label: l10n('workbench.ui.medium', 'Medium') }, { name: 'transport', label: l10n('workbench.ui.transport', 'Transport') },
                    { name: 'dialect', label: l10n('workbench.ui.dialect', 'Dialect') },
                ],
            },
            {
                list: 'sides', key: 'id', status: 'side', title: l10n('workbench.ui.sides', 'Sides'), noun: l10n('workbench.ui.side', 'Side'), add: l10n('workbench.ui.add-side', 'Add side'),
                fields: [
                    { name: 'id', label: l10n('workbench.ui.id', 'ID'), required: true }, { name: 'ref', label: l10n('workbench.ui.file', 'File'), type: 'refs', required: true, wide: true },
                    { name: 'part', label: l10n('workbench.ui.part', 'Part') }, { name: 'parts', label: l10n('workbench.ui.parts', 'Parts'), type: 'list' },
                    { name: 'channel', label: l10n('workbench.ui.channel', 'Channel') },
                    { name: 'origin', label: l10n('workbench.ui.origin-mm', 'Origin (mm)'), type: 'xy' },
                    { name: 'rotation', label: l10n('workbench.ui.rotation-deg', 'Rotation / deg'), type: 'number' }, { name: 'face', label: l10n('workbench.ui.face', 'Face') },
                    { name: 'defines', label: l10n('workbench.ui.defines', 'Defines'), type: 'json' },
                    { name: 'pins', label: l10n('workbench.ui.pins-by-define', 'Pins by define'), type: 'json' }, { name: 'params', label: l10n('workbench.ui.parameters-by-define', 'Parameters by define'), type: 'json' },
                ],
            },
        ],
    };
}

/** A field's value as the input shows it. */
function shown(field, v) {
    if (v === undefined || v === null)
        return '';
    if (field.type === 'refs' || field.type === 'list' || field.type === 'xy')
        return Array.isArray(v) ? v.join(', ') : String(v);
    if (field.type === 'json')
        return JSON.stringify(v);
    return String(v);
}
/** What the input says, as the field's value (undefined: the field is not said); throws a sentence when it cannot be. */
function parsed(field, text) {
    const t = String(text ?? '').trim();
    if (field.type === 'bool')
        return text ? true : undefined;
    if (!t)
        return undefined;
    if (field.type === 'scalar')
        return t === 'true' ? true : t === 'false' ? false : Number.isFinite(Number(t)) ? Number(t) : t;
    if (field.type === 'number') {
        const n = Number(t);
        if (!Number.isFinite(n))
            throw Error(l10n('workbench.ui.label-is-a-number', '{label} is a number', { label: field.label }));
        return n;
    }
    if (field.type === 'refs' || field.type === 'list') {
        const items = t.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
        return field.type === 'refs' && items.length === 1 ? items[0] : items;
    }
    if (field.type === 'xy') {
        const items = t.split(',').map(s => Number(s.trim()));
        if (items.some(n => !Number.isFinite(n)))
            throw Error(l10n('workbench.ui.label-is-numbers-x-y', '{label} is numbers: x, y', { label: field.label }));
        return items;
    }
    if (field.type === 'json') {
        try {
            return JSON.parse(t);
        }
        catch {
            throw Error(l10n('workbench.ui.label-is-json-as-example', '{label} is JSON, as {example}', { label: field.label, example: '{"NAME": 1}' }));
        }
    }
    return t;
}

/**
 * The door that runs `commandagi check` on a file of a drive → the report, or null when there is none: the platform's
 * for an account's home (`source.systemsCheck`), this computer's host for its drives.
 */
async function hostCheck(ctx) {
    if (typeof ctx.source?.systemsCheck === 'function' && ctx.path)
        return ctx.source.systemsCheck(ctx.path);
    const mount = ctx.source?.mount;
    if (!mount || !ctx.path)
        return null;
    const token = ctx.source.token ?? document.querySelector('meta[name="commandagi-window"]')?.content ?? '';
    const r = await fetch('/systems/check', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', 'x-commandagi-window': token }, body: JSON.stringify({ mount, path: ctx.path }) });
    const body = await r.json().catch(() => null);
    // i18n-ignore: the host's own sentence, shown as it said it
    if (!r.ok) throw Error(body?.error ?? `HTTP ${r.status}`);
    return body;
}

const STATUS_WORD = () => ({
    pass: l10n('workbench.ui.pass', 'Pass'), fail: l10n('workbench.ui.fail', 'Fail'), unknown: l10n('workbench.ui.unknown', 'Unknown'),
    verified: l10n('workbench.ui.verified', 'Verified'), failed: l10n('workbench.ui.failed', 'Failed'), untested: l10n('workbench.ui.untested', 'Untested'),
});
const badge = status => h('span', { class: `sy-badge sy-${status}`, 'data-status': status }, STATUS_WORD()[status] ?? status);

/** What a record's status column shows, from the last report. */
function statusCell(table, rec, report) {
    if (!report || !table.status)
        return null;
    if (table.status === 'requirement') {
        const row = report.requirements?.find(r => r.id === rec.id);
        if (!row)
            return null;
        return h('div', { class: 'sy-status' }, badge(row.status),
            ...row.verification.map(v => h('div', { class: 'sy-evidence' }, badge(v.status), ' ', h('code', {}, v.ref), ' ', v.detail)),
            ...(row.verification.length ? [] : [h('div', { class: 'sy-evidence' }, l10n('workbench.ui.nothing-verifies-it-yet', 'Nothing verifies it yet.'))]),
            ...row.problems.map(p => h('div', { class: 'sy-evidence sy-problem' }, p)));
    }
    if (table.status === 'budget') {
        const b = report.budgets?.find(x => x.id === rec.id);
        if (!b)
            return null;
        return h('div', { class: 'sy-status' }, badge(b.status), ' ', b.message ?? b.reason ?? '',
            ...(b.contributors ?? []).slice(0, 4).map(c => h('div', { class: 'sy-evidence' }, `${c.part}: ${c.value} ${b.unit}`, c.source ? h('span', { class: 'st-hint' }, ` (${c.source})`) : '')),
            ...(b.missing ?? []).map(m => h('div', { class: 'sy-evidence sy-problem' }, `${m.part}: ${m.reason}`)));
    }
    if (table.status === 'flow') {
        const where = table.list === 'steps' ? 'step' : table.list === 'tools' ? 'tool' : 'measure';
        const mine = (report.findings ?? []).filter(f => f[where] === rec.id && (where !== 'step' || !f.measure));
        const visit = table.list === 'tools' ? report.rollup?.toolVisits?.find(v => v.tool === rec.id) : null;
        return h('div', { class: 'sy-status' }, badge(mine.some(f => f.severity === 'error') ? 'fail' : mine.some(f => f.severity === 'unknown') ? 'unknown' : 'pass'),
            visit ? ` ${l10n('workbench.ui.visits-n-minutes-m', '{n} visit(s), {m} min', { n: visit.visits, m: visit.minutes })}` : '',
            ...mine.map(f => h('div', { class: `sy-evidence${f.severity === 'error' ? ' sy-problem' : ''}` }, `${f.rule}: ${f.message}`)));
    }
    if (table.status === 'check') {
        const c = report.checks?.find(x => x.id === rec.id);
        return c ? h('div', { class: 'sy-status' }, badge(c.status), c.reason ? ` ${c.reason}` : '') : null;
    }
    const s = report.sides?.find(x => x.id === rec.id);
    if (!s)
        return null;
    return h('div', { class: 'sy-status' }, badge(s.status), ` ${s.kind}`,
        ...s.findings.filter(f => f.severity !== 'info').map(f => h('div', { class: `sy-evidence${f.severity === 'error' ? ' sy-problem' : ''}` }, `${f.rule}: ${f.message}`)));
}

/**
 * The suggestions a ref field offers: the files of the folder, and each budget, check, side and requirement in them;
 * a requirements document's "verified by" also each test plan and its steps (a step's physical runs are a test's evidence).
 */
async function refSuggestions(ctx, kind) {
    const dir = (ctx.path ?? '').split('/').slice(0, -1).join('/');
    const source = ctx.source;
    if (!source?.list)
        return [];
    const entries = await source.list(dir).catch(() => []);
    const out = [];
    const m = await codeDocuments().catch(() => null);
    for (const e of entries.filter(e => e.kind !== 'directory')) {
        const name = e.name, k = kindOf(name);
        if (/\.(csv|study\.[a-z]+|3d\.[a-z]+|circuit\.[a-z]+|h|c|cpp)$/i.test(name))
            out.push(name);
        if (/\.(sch|pcb)\.[a-z]+$/i.test(name))
            out.push(`${name}#erc`);
        const plan = kind === 'requirements' && PLAN.test(name);
        if (plan)
            out.push(name);
        if ((!k && !plan) || !m)
            continue;
        if (k === 'interface' || k === 'flow')
            out.push(name);
        try {
            const f = await source.read(dir ? `${dir}/${name}` : name);
            const doc = (await m.runCodeDocument(name, dec.decode(f.bytes))).doc ?? {};
            for (const r of [...(doc.budgets ?? []), ...(doc.checks ?? []), ...(doc.sides ?? []), ...(kind === 'requirements' ? [...(doc.requirements ?? []), ...(doc.steps ?? []), ...(doc.steps ?? []).flatMap(s => s.measures ?? [])] : [])])
                if (r.id)
                    out.push(`${name}#${r.id}`);
        }
        catch { /* a file that does not run offers its name only */ }
    }
    return [...new Set(out)].sort();
}

function mountSystems(container, file, ctx) {
    const path = ctx.path ?? file.name, kind = kindOf(path);
    const root = h('div', { class: 'ev ev-systems sy-root', 'data-systems': kind });
    container.append(root);
    let doc = null, session = null, report = null, checking = 0, stopped = false, timer = null;
    // What a person types into a new record's row stays while the view draws again; a check's answer only fills the
    // status cells, so it never takes a field from under the person typing in it.
    const drafts = {}, cells = new Map();
    const datalist = h('datalist', { id: `sy-refs-${Math.random().toString(36).slice(2)}` });
    const status = h('div', { class: 'sy-head-status', 'aria-live': 'polite' });
    const overall = h('div', { class: 'sy-overall' });
    const nameInput = h('input', {
        type: 'text', onChange: e => {
            const next = structuredClone(doc ?? {});
            if (e.target.value.trim())
                next.name = e.target.value.trim();
            else
                delete next.name;
            write(next);
        },
    });
    const say = (text, tone = 'muted') => { status.replaceChildren(...(text ? [notice(text, tone)] : [])); };
    let text = dec.decode(file.bytes);
    const io = {
        read: async () => text,
        write: async next => {
            const r = await ctx.save(enc.encode(next), { type: 'text/plain' });
            if (!r?.written)
                throw Error(l10n('workbench.ui.the-file-was-not-saved', 'The file was not saved'));
            text = next;
        },
    };
    const body = h('div', { class: 'sy-body' });
    // A workflow's own surface (docs/workflows.md § the app) shares this file's code session: the tables edit the
    // document, and the surface shows the graph and runs the file.
    const workflow = kind === 'flow' ? workflowSurface({ ctx, getDocument: () => doc, settled: () => session?.settled() }) : null;
    const check = async () => {
        const mine = ++checking;
        root.dataset.busy = 'check';
        say(l10n('workbench.ui.checking', 'Checking…'));
        try {
            const r = await hostCheck(ctx);
            if (mine !== checking || stopped)
                return;
            report = r;
            say(r ? '' : l10n('workbench.ui.the-checks-run-on-a-local', 'The checks run on a local host: commandagi check {file}', { file: path.split('/').pop() }));
        }
        catch (e) {
            if (mine === checking)
                say(e.message, 'bad');
        }
        // `data-busy` is absent once the file is written and checked: what a person, or a recorded journey, waits for.
        if (mine === checking)
            delete root.dataset.busy;
        drawStatus();
    };
    const recheck = () => { root.dataset.busy = 'write'; clearTimeout(timer); timer = setTimeout(async () => { await session?.settled(); check(); }, 250); };
    const write = next => {
        const why = session.refusal(next);
        if (why) {
            ctx.toast?.(why, true);
            draw();
            return false;
        }
        doc = next;
        session.write(next);
        draw();
        recheck();
        return true;
    };
    function table(spec) {
        const list = rowsOf(spec, doc);
        // A record held in a step whose key is its name (a param) is named within its step: `<step>/<name>`.
        const plainKey = r => spec.in && spec.key !== 'id' ? `${r[spec.parent]}/${r[spec.key]}` : String(r[spec.key]);
        // A list whose key may repeat (a step's visits) names a later one by its place among its namesakes: `gate/coat#2`.
        const keyOf = (r, i = list.indexOf(r)) => {
            const k = plainKey(r), n = spec.repeats && i > 0 ? list.slice(0, i).filter(o => plainKey(o) === k).length : 0;
            return n ? `${k}#${n + 1}` : k;
        };
        // A change of the records: put back into the document (a held list into its steps), or refused by a toast.
        const commit = (next, rows) => {
            try {
                putRows(spec, next, rows);
            }
            catch (e) {
                ctx.toast?.(e.message, true);
                draw();
                return false;
            }
            return write(next);
        };
        // `live`: the value is kept at every keystroke (a new record's draft), so a redraw while typing keeps the words.
        const input = (field, value, label, onChange, { live = false } = {}) => {
            if (field.type === 'select')
                return h('select', { 'aria-label': label, onChange: e => onChange(e.target.value) }, h('option', { value: '' }, ''), ...field.options.map(o => h('option', { value: o, selected: o === value }, o)));
            if (field.type === 'bool')
                return checkbox({ 'aria-label': label, checked: value === true, onChange: e => onChange(e.target.checked) });
            const el = h('input', { type: 'text', 'aria-label': label, value: shown(field, value), class: field.wide ? 'sy-wide' : '', onChange: e => onChange(e.target.value), ...(live ? { onInput: e => onChange(e.target.value) } : {}) });
            if (field.type === 'refs')
                el.setAttribute('list', datalist.id);
            // A field whose usual values are offered and whose other values are typed (a budget's quantity).
            if (field.type === 'suggest') {
                const options = typeof field.options === 'function' ? field.options(doc) : field.options;
                const own = h('datalist', { id: `sy-${field.name}-${Math.random().toString(36).slice(2)}` }, ...options.map(o => h('option', { value: o })));
                el.setAttribute('list', own.id);
                return h('span', {}, el, own);
            }
            return el;
        };
        const statusTd = rec => {
            const td = h('td', { class: 'sy-status-cell' });
            cells.set(`${spec.list}\u0000${keyOf(rec)}`, { td, spec, rec });
            return td;
        };
        // A table whose records are checked shows each one's status second, beside its key: what a person reads first.
        const placed = (fieldCells, statusCellTd) => spec.status ? [fieldCells[0], statusCellTd, ...fieldCells.slice(1)] : fieldCells;
        const rows = list.map((rec, i) => h('tr', { 'data-record': keyOf(rec) },
            ...placed(spec.fields.map(f => h('td', {}, input(f, rec[f.name], l10n('workbench.ui.label-of-key', '{label} of {key}', { label: f.label, key: keyOf(rec) }), v => {
                let value;
                try {
                    value = parsed(f, v);
                }
                catch (e) {
                    ctx.toast?.(e.message, true);
                    return draw();
                }
                if (value === undefined && f.required) {
                    ctx.toast?.(l10n('workbench.ui.a-noun-has-its-label', 'A {noun} has its {label}', { noun: inLine(spec.noun), label: f.label }), true);
                    return draw();
                }
                const next = structuredClone(doc), rows = structuredClone(list), r = rows[i];
                if (value === undefined)
                    delete r[f.name];
                else
                    r[f.name] = value;
                commit(next, rows);
            }))), spec.status ? statusTd(rec) : null),
            h('td', {}, button(l10n('workbench.ui.remove', 'Remove'), () => {
                const next = structuredClone(doc), rows = structuredClone(list);
                rows.splice(i, 1);
                commit(next, rows);
            }, { 'aria-label': l10n('workbench.ui.remove-noun-key', 'Remove {noun} {key}', { noun: inLine(spec.noun), key: keyOf(rec) }) }))));
        // The new record's row: its required fields first, then Add.
        const fresh = (drafts[spec.list] ??= {});
        const addRow = h('tr', { class: 'sy-add' }, ...placed(spec.fields.map(f => h('td', {}, input(f, f.type === 'bool' ? fresh[f.name] === true || undefined : fresh[f.name], l10n('workbench.ui.new-noun-label', 'New {noun}: {label}', { noun: inLine(spec.noun), label: f.label }), v => { fresh[f.name] = v; }, { live: true }))), h('td', {})),
            h('td', {}, button(spec.add, () => {
                const rec = {};
                try {
                    for (const f of spec.fields) {
                        const v = parsed(f, fresh[f.name]);
                        if (v === undefined && f.required)
                            throw Error(l10n('workbench.ui.a-noun-has-its-label', 'A {noun} has its {label}', { noun: inLine(spec.noun), label: f.label }));
                        if (v !== undefined)
                            rec[f.name] = v;
                    }
                }
                catch (e) {
                    return ctx.toast?.(e.message, true);
                }
                if (!spec.repeats && list.some(r => keyOf(r) === keyOf(rec)))
                    return ctx.toast?.(l10n('workbench.ui.there-is-a-noun-key-already', 'There is a {noun} {key} already.', { noun: inLine(spec.noun), key: String(rec[spec.key]) }), true);
                const next = structuredClone(doc ?? {});
                if (commit(next, [...structuredClone(list), rec]))
                    delete drafts[spec.list];
                draw();
            }, { class: 'primary' })));
        return h('section', { class: 'sy-section', 'aria-label': spec.title },
            h('h3', {}, spec.title, h('span', { class: 'st-hint' }, ` ${list.length}`)),
            h('div', { class: 'sy-scroll' }, h('table', { class: 'sy-table' },
                h('thead', {}, h('tr', {}, ...placed(spec.fields.map(f => h('th', {}, f.label)), h('th', {}, l10n('workbench.ui.status', 'Status'))), h('th', {}))),
                h('tbody', {}, ...rows, ...(spec.single && list.length ? [] : [addRow])))));
    }
    /** The tables, from the document as it is now. */
    function draw() {
        if (stopped)
            return;
        cells.clear();
        nameInput.value = doc?.name ?? '';
        // A change redraws the tables. The control that had the focus keeps it (found again by its label): a keyboard
        // person stepping a select with the arrows writes each option, and the next arrow must reach the same select.
        const was = body.contains(document.activeElement) ? document.activeElement : null, focused = was?.getAttribute('aria-label');
        const caret = was?.type === 'text' ? [was.selectionStart, was.selectionEnd] : null;
        // Each table keeps where it was scrolled to: a redraw under a pointer must not move the control it aims at.
        const scrolled = new Map([...body.querySelectorAll('.sy-section')].map(sec => [sec.getAttribute('aria-label'), sec.querySelector('.sy-scroll')?.scrollLeft ?? 0]));
        body.replaceChildren(...specs()[kind].map(table));
        for (const sec of body.querySelectorAll('.sy-section')) {
            const left = scrolled.get(sec.getAttribute('aria-label')), box = sec.querySelector('.sy-scroll');
            if (left && box)
                box.scrollLeft = left;
        }
        const now = focused ? body.querySelector(`[aria-label="${CSS.escape(focused)}"]`) : null;
        now?.focus();
        if (caret && now?.type === 'text' && now.value === was.value)
            now.setSelectionRange(...caret);
        workflow?.update();
        drawStatus();
    }
    /** The last check's answer: the overall verdict and each record's status cell. */
    function drawStatus() {
        if (stopped)
            return;
        const counts = report?.counts ? h('span', { class: 'st-hint' }, ` ${Object.entries(report.counts).filter(([, n]) => n).map(([s, n]) => `${n} ${STATUS_WORD()[s] ?? s}`).join(', ')}`)
            : report?.rollup ? h('span', { class: 'st-hint', 'data-rollup': '' }, ` ${l10n('workbench.ui.flow-rollup', '{steps} step(s), {minutes} min, labour {cost}', { steps: report.rollup.steps, minutes: report.rollup.minutes, cost: Object.entries(report.rollup.cost).map(([c, v]) => `${v} ${c}`).join(' + ') || '—' })}`) : '';
        overall.dataset.overall = report?.status ?? '';
        overall.replaceChildren(report?.status ? badge(report.status) : '', counts, ' ', button(l10n('workbench.ui.check-again', 'Check again'), () => check()));
        for (const { td, spec, rec } of cells.values())
            td.replaceChildren(statusCell(spec, rec, report) ?? '');
    }
    const title = kind === 'requirements' ? l10n('workbench.ui.requirements', 'Requirements') : kind === 'system' ? l10n('workbench.ui.system', 'System') : kind === 'flow' ? l10n('workbench.ui.workflows', 'Workflows') : l10n('workbench.ui.interface', 'Interface');
    root.append(h('header', { class: 'sy-head' },
        h('h2', {}, title, ' ', h('span', { class: 'st-hint' }, path.split('/').pop())),
        h('label', { class: 'sy-name' }, l10n('workbench.ui.name', 'Name'), nameInput),
        overall, status), workflow?.element, body, datalist);
    (async () => {
        await ensureEditorStyles();
        const m = await codeDocuments();
        session = m.documentSession(path, io, { shown: () => doc, onRefused: reason => { ctx.toast?.(reason, true); draw(); }, onProblem: message => { if (message) say(message, 'bad'); } });
        doc = (await session.open()) ?? { name: path.split('/').pop().replace(/\.(req|system|interface|flow)\.[a-z]+$/i, '') };
        if (stopped)
            return;
        draw();
        check();
        const suggestions = await refSuggestions(ctx, kind);
        if (!stopped)
            datalist.replaceChildren(...suggestions.map(s => h('option', { value: s })));
    })().catch(e => say(e.message, 'bad'));
    return () => { stopped = true; clearTimeout(timer); workflow?.dispose(); };
}

const editor = (id, name, test) => ({
    id, name, icon: 'check', extensions: [], match: path => test.test(String(path ?? '')), defaults: true, capabilities: { edit: true }, keepAlive: true,
    mount: (container, file, ctx) => mountSystems(container, file, ctx),
});
export const requirementsEditor = editor('requirements', 'requirements', REQ);
export const systemEditor = editor('system', 'system', SYSTEM);
export const interfaceEditor = editor('interface', 'interface', INTERFACE);
// The flow editor is the workflows app (docs/workflows.md § the app): a new file is a blank `.flow.tsx`.
export const flowEditor = {
    id: 'flow', name: 'Workflows', icon: 'branch', extensions: [], match: path => FLOW.test(String(path ?? '')),
    defaults: true, capabilities: { edit: true }, keepAlive: true, untitled: '.flow.tsx',
    mount: (container, file, ctx) => mountSystems(container, file, ctx),
};
