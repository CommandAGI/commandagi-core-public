/**
 * A semantic diff of a design (packages/domain/world/design-diff.js) in the words of the shown locale: the git tab's
 * "what the change does" beside the text diff, and a change proposal's review. Plain items (`{ text, kind }`), so the
 * shell's DOM and a React page draw the same words. The numbers and the names are data; only the sentences are
 * translated (docs/regions.md § labels).
 */
import { l10n } from './i18n.js';
import { signed } from '../../domain/world/design-diff.js';
import { DOCUMENT_FORMATS, changeFields, singular } from '../../domain/world/document-diff.js';

const num = (n, d = 2) => Number(Number(n).toFixed(d)).toString();
const val = v => (typeof v === 'string' ? v : JSON.stringify(v));
const sizeText = s => s.map(v => num(v)).join(' × ');
/** A signed change with no trailing zeros: a flow's +20 min, not +20.00. */
const delta = n => signed(n).replace(/\.?0+$/, '');

/** The diff's headline: what an engineer reads first (mass, faces moved, cost; parts and pins moved). */
export function diffHeadline(d) {
    if (!d)
        return '';
    if (d.same)
        return l10n('workbench.ui.no-semantic-change', 'No semantic change');
    const bits = [];
    if (DOCUMENT_FORMATS.includes(d.kind)) {
        // A flow, a system, requirements or an interface (packages/domain/world/document-diff.js).
        bits.push(l10n('workbench.ui.count-records-changed', '{count, plural, one {# record changed} other {# records changed}}', { count: d.changes.filter(c => !c.reordered).length }));
        if (d.rollup?.minutes)
            bits.push(l10n('workbench.ui.time-delta-min', 'Time {delta} min', { delta: delta(d.rollup.minutes.to - d.rollup.minutes.from) }));
        for (const [currency, c] of Object.entries(d.rollup?.cost ?? {}))
            bits.push(l10n('workbench.ui.labour-delta-currency', 'Labour {delta} {currency}', { delta: delta(Number((c.to - c.from).toFixed(4))), currency }));
        return bits.join(' · ');
    }
    if (d.kind === '3d') {
        if (d.totals.massG.delta)
            bits.push(l10n('workbench.ui.mass-delta-g', 'Mass {delta} g', { delta: signed(d.totals.massG.delta) }));
        else if (d.totals.volumeMm3.delta)
            bits.push(l10n('workbench.ui.volume-delta-mm3', 'Volume {delta} mm³', { delta: signed(d.totals.volumeMm3.delta) }));
        if (d.totals.facesMoved)
            bits.push(l10n('workbench.ui.count-faces-moved', '{count, plural, one {# face moved} other {# faces moved}}', { count: d.totals.facesMoved }));
        if (d.bodies.added.length)
            bits.push(l10n('workbench.ui.count-bodies-added', '{count, plural, one {# body added} other {# bodies added}}', { count: d.bodies.added.length }));
        if (d.bodies.removed.length)
            bits.push(l10n('workbench.ui.count-bodies-removed', '{count, plural, one {# body removed} other {# bodies removed}}', { count: d.bodies.removed.length }));
        for (const [currency, c] of Object.entries(d.bom?.cost ?? {}))
            if (c.delta)
                bits.push(l10n('workbench.ui.cost-delta-currency', 'Cost {delta} {currency}', { delta: signed(c.delta), currency }));
        if (d.parameters.changed.length)
            bits.push(l10n('workbench.ui.count-parameters-changed', '{count, plural, one {# parameter changed} other {# parameters changed}}', { count: d.parameters.changed.length }));
        const counted = g => (g ? g.added.length + g.removed.length + g.changed.length : 0);
        if (counted(d.logistics?.parts))
            bits.push(l10n('workbench.ui.count-parts-logistics-changed', '{count, plural, one {logistics of # part changed} other {logistics of # parts changed}}',{ count: counted(d.logistics.parts) }));
        if (counted(d.logistics?.steps))
            bits.push(l10n('workbench.ui.count-assembly-steps-changed', '{count, plural, one {# assembly step changed} other {# assembly steps changed}}', { count: counted(d.logistics.steps) }));
        if (counted(d.logistics?.fasteners))
            bits.push(l10n('workbench.ui.count-fasteners-changed', '{count, plural, one {# fastener changed} other {# fasteners changed}}', { count: counted(d.logistics.fasteners) }));
    }
    else {
        const parts = d.parts.added.length + d.parts.removed.length + d.parts.changed.length;
        if (parts)
            bits.push(l10n('workbench.ui.count-parts-changed', '{count, plural, one {# part changed} other {# parts changed}}', { count: parts }));
        if (d.connections.moved.length)
            bits.push(l10n('workbench.ui.count-pins-moved', '{count, plural, one {# pin moved to another net} other {# pins moved to another net}}', { count: d.connections.moved.length }));
        if (d.parts.moved.length)
            bits.push(l10n('workbench.ui.count-parts-moved-on-the-board', '{count, plural, one {# part moved on the board} other {# parts moved on the board}}', { count: d.parts.moved.length }));
        if (d.copper.changed.length)
            bits.push(l10n('workbench.ui.copper-changed-on-count-nets', '{count, plural, one {copper changed on # net} other {copper changed on # nets}}', { count: d.copper.changed.length }));
    }
    return bits.join(' · ') || l10n('workbench.ui.no-semantic-change', 'No semantic change');
}

/** Every change of the diff, one item each: `{ text, kind, key }` (`kind`: what the item is about). */
export function diffItems(d) {
    const out = [];
    const add = (kind, key, text) => out.push({ kind, key, text });
    if (!d || d.same)
        return out;
    if (DOCUMENT_FORMATS.includes(d.kind)) {
        // The record's kind and id are the document's words (step, budget, requirement); the fields are its data.
        for (const c of d.changes) {
            if (c.reordered)
                add('order', 'steps', l10n('workbench.ui.steps-reordered-order', 'Steps reordered: {order}', { order: c.reordered.to.join(', ') }));
            else if (!c.list)
                add('field', c.path, l10n('workbench.ui.field-from-to', '{field}: {from} → {to}', { field: c.path, from: c.from === undefined ? '—' : val(c.from), to: c.to === undefined ? '—' : val(c.to) }));
            else if (c.how === 'added')
                add(singular(c.list), c.key, l10n('workbench.ui.record-key-added', '{record} {key} added', { record: singular(c.list), key: c.key }));
            else if (c.how === 'removed')
                add(singular(c.list), c.key, l10n('workbench.ui.record-key-removed', '{record} {key} removed', { record: singular(c.list), key: c.key }));
            else
                add(singular(c.list), c.key, l10n('workbench.ui.record-key-fields', '{record} {key}: {fields}', { record: singular(c.list), key: c.key, fields: changeFields(c.changes) }));
        }
        for (const v of d.rollup?.toolVisits ?? [])
            add('tool', v.tool, l10n('workbench.ui.tool-visits-from-to', 'Tool {tool}: {from} → {to} visits, {minutesFrom} → {minutesTo} min', { tool: v.tool, from: v.visits.from, to: v.visits.to, minutesFrom: num(v.minutes.from), minutesTo: num(v.minutes.to) }));
        return out;
    }
    if (d.kind === '3d') {
        for (const p of d.parameters.changed)
            add('parameter', p.name, l10n('workbench.ui.parameter-name-from-to', 'Parameter {name}: {from} → {to} {unit}', { name: p.name, from: num(p.from, 4), to: num(p.to, 4), unit: p.unit ?? '' }));
        for (const p of d.parameters.added)
            add('parameter', p.name, l10n('workbench.ui.parameter-name-added', 'Parameter {name} added', { name: p.name }));
        for (const p of d.parameters.removed)
            add('parameter', p.name, l10n('workbench.ui.parameter-name-removed', 'Parameter {name} removed', { name: p.name }));
        for (const f of d.features.added)
            add('feature', f.id, l10n('workbench.ui.feature-name-type-added', 'Feature {name} ({type}) added', { name: f.name ?? f.id, type: f.type }));
        for (const f of d.features.removed)
            add('feature', f.id, l10n('workbench.ui.feature-name-type-removed', 'Feature {name} ({type}) removed', { name: f.name ?? f.id, type: f.type }));
        for (const f of d.features.changed)
            add('feature', f.id, l10n('workbench.ui.feature-name-type-fields', 'Feature {name} ({type}): {fields}', { name: f.name ?? f.id, type: f.type, fields: f.fields.map(c => `${c.field} ${c.from === undefined ? '—' : val(c.from)} → ${c.to === undefined ? '—' : val(c.to)}`).join('; ') }));
        for (const b of d.bodies.added)
            add('body', b.key, l10n('workbench.ui.body-name-added-volume', 'Body {name} added: {volume} mm³', { name: b.name, volume: num(b.volumeMm3) }));
        for (const b of d.bodies.removed)
            add('body', b.key, l10n('workbench.ui.body-name-removed-volume', 'Body {name} removed: {volume} mm³', { name: b.name, volume: num(b.volumeMm3) }));
        for (const b of d.bodies.changed) {
            if (b.massG)
                add('mass', b.key, l10n('workbench.ui.body-name-mass-from-to-delta', 'Body {name}: mass {from} → {to} g ({delta} g)', { name: b.name, from: num(b.massG.from), to: num(b.massG.to), delta: signed(b.massG.delta) }));
            add('volume', b.key, l10n('workbench.ui.body-name-volume-from-to-delta', 'Body {name}: volume {from} → {to} mm³ ({delta})', { name: b.name, from: num(b.volumeMm3.from), to: num(b.volumeMm3.to), delta: signed(b.volumeMm3.delta) }));
            if (sizeText(b.bounds.size.from) !== sizeText(b.bounds.size.to))
                add('size', b.key, l10n('workbench.ui.body-name-size-from-to', 'Body {name}: size {from} → {to} mm', { name: b.name, from: sizeText(b.bounds.size.from), to: sizeText(b.bounds.size.to) }));
            const f = b.faces;
            if (f.moved.length || f.reshaped.length || f.turned?.length || f.added.length || f.removed.length)
                add('faces', b.key, l10n('workbench.ui.body-name-faces-moved-reshaped-added', 'Body {name}: faces {moved} moved, {reshaped} reshaped, {added} added, {removed} removed', { name: b.name, moved: f.moved.length, reshaped: f.reshaped.length, added: f.added.length, removed: f.removed.length }));
            for (const m of f.moved)
                add('face', `${b.key}:${m.b}`, l10n('workbench.ui.face-index-moved-offset-mm', 'Face {index} moved {offset} mm along its normal', { index: m.b, offset: signed(m.offset) }));
            for (const m of f.turned ?? [])
                add('face', `${b.key}:${m.b}`, l10n('workbench.ui.face-index-of-feature-turned-angle', 'Face {index} of {feature} turned {angle}°', { index: m.b, feature: m.madeBy, angle: num(m.angle) }));
            if (b.material)
                add('material', b.key, l10n('workbench.ui.body-name-material-from-to', 'Body {name}: material {from} → {to}', { name: b.name, from: b.material.from ?? '—', to: b.material.to ?? '—' }));
        }
        for (const [currency, c] of Object.entries(d.bom?.cost ?? {}))
            if (c.delta)
                add('cost', currency, l10n('workbench.ui.cost-from-to-currency-delta', 'Cost {from} → {to} {currency} ({delta})', { from: num(c.from), to: num(c.to), currency, delta: signed(c.delta) }));
        for (const l of d.bom?.added ?? [])
            add('bom', l.part, l10n('workbench.ui.bill-of-materials-quantity-part-added', 'Bill of materials: {quantity} × {part} added', { quantity: l.quantity, part: l.part }));
        for (const l of d.bom?.removed ?? [])
            add('bom', l.part, l10n('workbench.ui.bill-of-materials-quantity-part-removed', 'Bill of materials: {quantity} × {part} removed', { quantity: l.quantity, part: l.part }));
        const fields = cs => cs.map(c => `${c.field} ${c.from === undefined ? '—' : val(c.from)} → ${c.to === undefined ? '—' : val(c.to)}`).join('; ');
        for (const [kind, g] of [['part', d.logistics?.parts], ['step', d.logistics?.steps], ['fastener', d.logistics?.fasteners]]) {
            const what = x => (kind === 'part' ? `${x.id.replace(/^(body|item):/, '$1 ')}${x.name ? ` (${x.name})` : ''}` : x.id);
            for (const x of g?.added ?? [])
                add(kind, x.id, l10n('workbench.ui.logistics-kind-added', '{kind, select, part {} step {assembly step } other {fastener }}{what} added', { kind, what: what(x) }));
            for (const x of g?.removed ?? [])
                add(kind, x.id, l10n('workbench.ui.logistics-kind-removed', '{kind, select, part {} step {assembly step } other {fastener }}{what} removed', { kind, what: what(x) }));
            for (const x of g?.changed ?? [])
                add(kind, x.id, l10n('workbench.ui.logistics-kind-fields', '{kind, select, part {} step {assembly step } other {fastener }}{what}: {fields}', { kind, what: what(x), fields: fields(x.fields) }));
        }
        if (d.errors && Object.keys(d.errors.to).length)
            add('error', 'build', l10n('workbench.ui.the-version-after-does-not-build-whole', 'The version after does not build whole: {errors}', { errors: Object.entries(d.errors.to).map(([k, v]) => `${k}: ${v}`).join('; ') }));
        return out;
    }
    for (const p of d.parts.added)
        add('part', p.ref, l10n('workbench.ui.part-ref-added-value', 'Part {ref} added ({value})', { ref: p.ref, value: [p.value, p.footprint].filter(Boolean).join(', ') || '—' }));
    for (const p of d.parts.removed)
        add('part', p.ref, l10n('workbench.ui.part-ref-removed', 'Part {ref} removed', { ref: p.ref }));
    for (const p of d.parts.changed)
        add('part', p.ref, l10n('workbench.ui.part-ref-fields', 'Part {ref}: {fields}', { ref: p.ref, fields: p.fields.map(c => `${c.field} ${c.from ?? '—'} → ${c.to ?? '—'}`).join('; ') }));
    for (const p of d.parts.moved)
        add('placement', p.ref, p.distance !== undefined
            ? l10n('workbench.ui.part-ref-moved-distance-mm-on-the-board', 'Part {ref} moved {distance} mm on the board', { ref: p.ref, distance: num(p.distance) })
            : l10n('workbench.ui.part-ref-placed-or-taken-off-the-board', 'Part {ref} {placed, select, yes {placed on} other {taken off}} the board', { ref: p.ref, placed: p.to ? 'yes' : 'no' }));
    for (const n of d.nets.added)
        add('net', n.name, l10n('workbench.ui.net-name-added-pins', 'Net {name} added: {pins}', { name: n.name, pins: n.pins.join(', ') }));
    for (const n of d.nets.removed)
        add('net', n.name, l10n('workbench.ui.net-name-removed', 'Net {name} removed', { name: n.name }));
    for (const n of d.nets.renamed)
        add('net', n.to, l10n('workbench.ui.net-from-renamed-to', 'Net {from} renamed {to}', { from: n.from, to: n.to }));
    for (const n of d.nets.changed)
        add('net', n.name, l10n('workbench.ui.net-name-pins', 'Net {name}: {pins}', { name: n.name, pins: [...n.added.map(p => `+${p}`), ...n.removed.map(p => `−${p}`)].join(', ') }));
    for (const c of d.connections.moved)
        add('pin', c.pin, l10n('workbench.ui.pin-pin-from-to', 'Pin {pin}: {from} → {to}', { pin: c.pin, from: c.from ?? l10n('workbench.ui.no-net', 'No net'), to: c.to ?? l10n('workbench.ui.no-net', 'No net') }));
    for (const c of d.copper.changed)
        add('copper', c.net, l10n('workbench.ui.copper-on-net-from-to-mm-delta', 'Copper on {net}: {from} → {to} mm ({delta} mm)', { net: c.net || l10n('workbench.ui.no-net', 'No net'), from: num(c.lengthMm.from), to: num(c.lengthMm.to), delta: signed(c.lengthMm.delta) }));
    return out;
}
