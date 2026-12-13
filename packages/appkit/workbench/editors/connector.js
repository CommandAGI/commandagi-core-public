/**
 * One connector, opened from its file (`<name>.connector.tsx`, `.py`, `.rs`; docs/formats.md § a connector,
 * docs/namespace.md § connectors): a remote API declared as a folder tree, so a mount lists it and reads its files.
 * The surface reads it as a person asks about a source: whose it is and under which terms, how politely it is read (its
 * rate, how long a listing is kept, the hosts it may reach, the credential it sends), how each licence the API writes
 * is named, the folders it makes and what each one lists, and where it is mounted.
 *
 * Every edit is written into the connector's code at once as the smallest edit (surface-kit.js codeSurface); its code
 * is "View code" in the pane's ⋯. The folder tree is shown, not edited here: each level is a request and templates
 * over its answer, which is the code's to say. A credential is named by its service account's field, never its value
 * (docs/services.md): the surface shows the name only.
 */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { CONNECTED_SOURCES, connectedMount, connectorAddress } from '../../../domain/world/asset-sources.js';
import { addressIn } from './plan-shared.js';
import { codeSurface, surfaceHead, chip, card, field, table, removeTool, addRow, none } from './surface-kit.js';

const CONNECTOR = codeFile('\\.connector', 'i');
const PROVENANCE = ['title', 'author', 'licence', 'source', 'credit'];
const seconds = n => {
    const v = Number(n);
    return v % 86400 === 0 ? l10n('workbench.ui.connector-days', '{n, plural, one {# day} other {# days}}', { n: v / 86400 })
        : v % 3600 === 0 ? l10n('workbench.ui.connector-hours', '{n, plural, one {# hour} other {# hours}}', { n: v / 3600 })
            : l10n('workbench.ui.connector-seconds', '{n, plural, one {# second} other {# seconds}}', { n: v });
};
const hostOf = url => { try { return new URL(url).host; } catch { return String(url ?? ''); } };
const link = (url, text = null) => (url ? h('a', { href: url, target: '_blank', rel: 'noreferrer', title: url }, text ?? hostOf(url)) : null);

/** One producer of a level (`<each>`, `<dir>`, `<file>`), as a line, its children under it. */
function producer(p) {
    if (p.kind === 'each')
        return h('li', { 'data-produce': 'each' }, icon('loop', 12), ' ',
            l10n('workbench.ui.connector-each', 'For each {as} in {in}', { as: p.as, in: p.in }),
            p.where ? h('span', { class: 'muted' }, ` · ${p.where} ${p.not !== undefined ? '≠' : '='} ${String(p.is ?? p.not)}`) : null,
            h('ul', { class: 'ds-list ds-nest' }, (p.produce ?? []).map(producer)));
    const said = PROVENANCE.filter(k => p[k]);
    return h('li', { 'data-produce': p.kind }, icon(p.kind === 'dir' ? 'folder' : 'file', 12), ' ', h('code', {}, p.kind === 'dir' ? p.name : p.path),
        p.zip ? chip(l10n('workbench.ui.connector-zip', 'In an archive'), { glyph: 'box' }) : null,
        said.length ? h('span', { class: 'muted' }, ` · ${said.join(', ')}`) : null);
}

function mountConnector(container, file, ctx) {
    function render(s) {
        const d = s.doc, list = s.list, name = s.path.split('/').pop();
        const here = addressIn(ctx, s.path), mounted = CONNECTED_SOURCES.find(c => connectorAddress(c) === here);
        const head = surfaceHead({
            glyph: 'cloud', title: d.name || name.replace(/\.connector\.[a-z]+$/i, ''), data: { 'data-connector-name': '' },
            sub: d.base ? l10n('workbench.ui.connector-sub', 'A folder tree over {host}', { host: hostOf(d.base) }) : null,
            chips: [
                d.licence ? chip(d.licence, { glyph: 'scroll', title: l10n('workbench.ui.connector-licence-why', 'The licence of every entry, unless a nearer one says otherwise') }) : null,
                list('licences').length ? chip(l10n('workbench.ui.connector-n-licences', '{count, plural, one {# licence} other {# licences}}', { count: list('licences').length }), { glyph: 'scroll' }) : null,
                chip(l10n('workbench.ui.connector-read-only', 'Read-only'), { glyph: 'eye', title: l10n('workbench.ui.connector-read-only-why', 'A write under a connector mount is refused: nothing is copied, every listing is the API\'s answer') }),
                d.credential ? chip(l10n('workbench.ui.connector-needs-key', 'Needs a key'), { glyph: 'log-in' }) : null,
            ],
            tools: [d.home ? h('a', { class: 'tool', href: d.home, target: '_blank', rel: 'noreferrer', title: d.home, 'aria-label': l10n('workbench.ui.connector-open-home', 'Open the source\'s site'), 'data-icon': 'external' }, icon('external')) : null],
        });

        const about = card('about', 'cloud', l10n('workbench.ui.connector-section-about', 'The source'),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.connector-name', 'Name'), d.name, v => v && s.set('name', v), { data: 'name' }),
                field(l10n('workbench.ui.connector-credit', 'Credit'), d.credit, v => s.set('credit', v), { data: 'credit' }),
                field(l10n('workbench.ui.connector-licence', 'Licence of every entry'), d.licence, v => s.set('licence', v), { data: 'licence', placeholder: 'CC0-1.0' }),
                field(l10n('workbench.ui.connector-author', 'Author of every entry'), d.author, v => s.set('author', v), { data: 'author' })),
            h('dl', { class: 'ds-facts' },
                h('dt', {}, l10n('workbench.ui.connector-base', 'API')), h('dd', {}, h('code', {}, d.base ?? '')),
                d.home ? [h('dt', {}, l10n('workbench.ui.connector-home', 'Site')), h('dd', {}, link(d.home))] : null,
                d.terms ? [h('dt', {}, l10n('workbench.ui.connector-terms', 'Terms')), h('dd', { 'data-terms': '' }, link(d.terms))] : null,
                d.robots ? [h('dt', {}, l10n('workbench.ui.connector-robots', 'Robots')), h('dd', {}, link(d.robots))] : null));

        const hosts = Array.isArray(d.hosts) ? d.hosts : [];
        const access = card('access', 'network', l10n('workbench.ui.connector-section-access', 'How it is read'),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.connector-rate', 'Requests a second (at most 10)'), d.rate, v => s.set('rate', v), { kind: 'number', data: 'rate' }),
                field(l10n('workbench.ui.connector-cache', 'Seconds a listing is kept (at least 60)'), d.cache, v => s.set('cache', v), { kind: 'number', data: 'cache' })),
            h('p', { class: 'muted' }, l10n('workbench.ui.connector-polite', 'At most {rate} a second, each listing kept {kept}; a refusal is reported in the source\'s words and never retried.', { rate: d.rate ?? '?', kept: d.cache ? seconds(d.cache) : '?' })),
            h('div', { class: 'ds-line' }, icon('network', 12), l10n('workbench.ui.connector-hosts', 'Hosts it may reach:'), ' ',
                h('span', { class: 'ds-chips', 'data-hosts': '' }, [hostOf(d.base), ...hosts].filter(Boolean).map(x => chip(x)))),
            d.credential ? h('p', { class: 'ds-line', 'data-credential': `${d.credential.service}.${d.credential.field}` }, icon('log-in', 12),
                d.credential.header
                    ? l10n('workbench.ui.connector-credential-header', 'Sends {key} in the header {header}', { key: `${d.credential.service}.${d.credential.field}`, header: d.credential.header })
                    : l10n('workbench.ui.connector-credential-query', 'Sends {key} as the query parameter {query}', { key: `${d.credential.service}.${d.credential.field}`, query: d.credential.query ?? '?' }),
                d.credential.optional ? h('span', { class: 'muted' }, ` · ${l10n('workbench.ui.connector-credential-optional', 'Without it, the requests go without it')}`) : null)
                : null);

        const licences = card('licences', 'scroll', l10n('workbench.ui.connector-section-licences', 'How its licences are named'),
            list('licences').length ? table([l10n('workbench.ui.connector-licence-value', 'The API writes'), l10n('workbench.ui.connector-licence-spdx', 'Its name'), ''],
                list('licences').map((x, i) => ({ data: { 'data-licence': x.value }, cells: [h('code', {}, x.value),
                    field(l10n('workbench.ui.connector-spdx-of', 'The name of {value}', { value: x.value }), x.spdx, v => v && s.setIn('licences', i, 'spdx', v), { data: `licences.${i}.spdx` }),
                    removeTool(x.value, () => s.remove('licences', i))] })))
                : none(l10n('workbench.ui.connector-no-licences', 'It names no licence of its own: each entry\'s licence is shown as the API writes it.')),
            addRow(l10n('workbench.ui.connector-add-licence', 'Add a licence'), [[l10n('workbench.ui.connector-licence-value', 'The API writes'), 'by'], [l10n('workbench.ui.connector-licence-spdx', 'Its name'), 'CC-BY-4.0']],
                ([value, spdx]) => spdx && !list('licences').some(x => x.value === value) && s.add('licences', { value, spdx })));

        const tree = card('folders', 'folder', l10n('workbench.ui.connector-section-folders', 'The folders it makes'),
            list('folders').length ? h('ul', { class: 'ds-list', 'data-folders': '' }, list('folders').map(f => h('li', { class: 'ds-sub', 'data-folder': f.path },
                h('div', { class: 'ds-line' }, icon('folder', 14), h('strong', {}, f.path === '' ? l10n('workbench.ui.connector-root', 'The top') : f.path),
                    f.get ? h('code', { class: 'muted', title: l10n('workbench.ui.value-get', '{value}{get}', { value: d.base ?? '', get: f.get }) }, `GET ${f.get}`) : chip(l10n('workbench.ui.connector-written-out', 'Written out')),
                    f.decode ? chip(f.decode) : null, f.page ? chip(l10n('workbench.ui.connector-paged', 'Paged by {page}', { page: f.page })) : null),
                (f.produce ?? []).length ? h('ul', { class: 'ds-list ds-nest' }, f.produce.map(producer)) : null)))
                : none(l10n('workbench.ui.connector-no-folders', 'It declares no folder: a connector lists at least its top.')));

        const where = card('mounted', 'library', l10n('workbench.ui.connector-section-mounted', 'Where it is mounted'),
            mounted ? h('div', { 'data-mounted': connectedMount(mounted) },
                h('p', { class: 'ds-line' }, icon('library', 12), l10n('workbench.ui.connector-mounted-at', 'Every Library has it: the base account mounts it at {at}, public and read-only.', { at: connectedMount(mounted) })),
                h('div', { class: 'ds-chips' }, Object.values(mounted.pins).map(label => chip(label, { glyph: 'pin' }))),
                h('p', { class: 'muted' }, l10n('workbench.ui.connector-counted', 'Read on {date}: {counts}.', { date: mounted.observed_at, counts: mounted.counts })))
                : h('p', { class: 'muted' }, l10n('workbench.ui.connector-mount-how', 'A mount names it by its address: a folder\'s connected drive on the platform, or host.mounts on this computer, with a name and this connector\'s address.')));

        return [head, about, where, access, licences, tree];
    }

    return codeSurface(container, file, ctx, { id: 'connector', render });
}

export default {
    id: 'connector', name: 'Connector', icon: 'cloud', extensions: [], match: path => CONNECTOR.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountConnector(container, file, ctx),
};
