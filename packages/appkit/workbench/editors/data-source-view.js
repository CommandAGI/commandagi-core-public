/** A source/account's evidence and declared coverage, read from its real file, never inferred from a connection.
 * Opening a link uses the ordinary file door: this view neither fetches provider data nor grants account access. */
import { h, button, notice } from '../dom.js';
import { l10n } from '../i18n.js';
import { address, isAddress, parseAddress, resolveRef } from '../../../domain/world/addresses.js';
import { dataSourceOf, dataSourceProblems, dataSourceRefs } from '../../../domain/world/data-sources.js';

const decode = bytes => new TextDecoder().decode(bytes);
const unknown = () => l10n('workbench.ui.data-source-unknown', 'Unknown');
const shown = value => value === null || value === undefined || value === '' ? unknown() : String(value);
const phaseName = phase => ({
    acquisition: l10n('workbench.ui.data-source-acquisition', 'Acquisition'),
    processing: l10n('workbench.ui.data-source-processing', 'Processing'),
    indexing: l10n('workbench.ui.data-source-indexing', 'Indexing'),
})[phase];
const stateName = state => ({
    unknown: unknown(), partial: l10n('workbench.ui.data-source-partial', 'Partial'),
    complete: l10n('workbench.ui.data-source-complete', 'Complete'),
    blocked: l10n('workbench.ui.data-source-blocked', 'Blocked'),
})[state] ?? shown(state);
const roleName = role => ({
    subject: l10n('workbench.ui.data-source-subject', 'Subject'),
    script: l10n('workbench.ui.data-source-script', 'Script'),
    input: l10n('workbench.ui.data-source-input', 'Input'),
    manifest: l10n('workbench.ui.data-source-manifest', 'Manifest'),
    run: l10n('workbench.ui.data-source-run', 'Run'),
    output: l10n('workbench.ui.data-source-output', 'Output'),
    account: l10n('workbench.ui.data-source-account', 'Account'),
    transcript: l10n('workbench.ui.data-source-transcript', 'Transcript'),
    connection: l10n('workbench.ui.data-source-connection', 'Connection'),
})[role] ?? shown(role);
const sourceSection = (key, title, ...children) => h('section', { class: 'tp-section', 'data-source-section': key }, h('h3', {}, title), ...children);
const facts = entries => h('dl', { class: 'ds-facts' }, entries.flatMap(([label, value]) => [h('dt', {}, label), h('dd', { style: { overflowWrap: 'anywhere' } }, shown(value))]));
const provenanceFacts = p => facts([
    [l10n('workbench.ui.data-source-source', 'Source'), p.source_ref],
    [l10n('workbench.ui.data-source-kind', 'Kind'), p.source_kind],
    [l10n('workbench.ui.data-source-reader', 'Recorded by'), p.recorded_by],
    [l10n('workbench.ui.data-source-recorded-at', 'Recorded at'), p.recorded_at],
]);

/** The file's own drive resolves its refs; nothing makes a linked file readable on this view's behalf. */
function fileTarget(path, ref, ctx) {
    try {
        const from = isAddress(path) ? path : address(ctx.source.id, path);
        // Source declarations also permit Drive-root refs. Resolve from the root using the same path normalizer.
        if (ref.startsWith('/')) return resolveRef(address(parseAddress(from).drive, 'source.source.json'), ref.slice(1));
        return resolveRef(from, ref);
    } catch { return null; }
}

export function mountDataSource(container, file, ctx) {
    const path = ctx.path ?? file.path ?? file.name;
    const root = h('div', { class: 'ev-flow tp-plan ds-view', 'data-source-view': '', style: { overflowWrap: 'anywhere' } });
    container.append(root);
    let stopped = false, readGeneration = 0;
    const canOpen = typeof ctx.openFile === 'function' || typeof ctx.onOpenPath === 'function';
    const fileLink = (ref, label = ref) => {
        const target = fileTarget(path, ref, ctx);
        if (!target || !canOpen) return h('span', {}, label);
        return button(label, () => ctx.openFile ? ctx.openFile(target) : ctx.onOpenPath(target), { class: 'quiet', 'data-source-ref': ref, title: target });
    };
    const edit = () => ctx.writable && ctx.openWith ? button(l10n('workbench.ui.data-source-edit-file', 'Edit source file'), () => ctx.openWith('text'), { class: 'quiet', 'data-source-edit': '' }) : null;

    function draw(bytes) {
        if (stopped) return;
        const text = decode(bytes), source = dataSourceOf(path, text);
        if (!source) {
            let problems;
            try { problems = dataSourceProblems(JSON.parse(text)); }
            catch { problems = [l10n('workbench.ui.data-source-invalid-json', 'The file is not valid JSON.')]; }
            root.dataset.state = 'invalid';
            root.replaceChildren(h('h2', {}, l10n('workbench.ui.data-source-invalid', 'Source file needs attention')),
                notice(l10n('workbench.ui.data-source-invalid-detail', 'This file does not declare a valid data source.'), 'error'),
                h('ul', {}, (problems.length ? problems : [l10n('workbench.ui.data-source-invalid-kind', 'Use a .source.json file with kind data-source.')]).map(p => h('li', {}, p))), edit());
            return;
        }
        root.dataset.state = 'ready';
        const refs = dataSourceRefs(source);
        const identity = source.identity;
        const coverage = sourceSection('coverage', l10n('workbench.ui.data-source-coverage', 'Coverage'),
            h('p', { class: 'muted' }, l10n('workbench.ui.data-source-coverage-declared', 'Coverage is declared for the scope and date shown. Acquired data may still need processing and indexing.')),
            ...['acquisition', 'processing', 'indexing'].map(phase => {
                const c = source.coverage[phase];
                return h('section', { 'data-source-phase': phase }, h('h4', {}, phaseName(phase), ' · ', stateName(c.status)), facts([
                    [l10n('workbench.ui.data-source-scope', 'Scope'), c.scope],
                    [l10n('workbench.ui.data-source-as-of', 'As of'), c.as_of],
                    [l10n('workbench.ui.data-source-count', 'Count'), c.count === null ? null : `${c.count} ${c.unit ?? ''}`.trim()],
                    [l10n('workbench.ui.data-source-reason', 'Reason'), c.reason],
                ]));
            }));
        const subjects = sourceSection('subjects', l10n('workbench.ui.data-source-subjects', 'Subjects and account holders'),
            h('p', { class: 'muted' }, l10n('workbench.ui.data-source-authority', 'An account identity or ownership claim does not grant permission to read or act as that account.')),
            source.subjects.length ? h('ul', {}, source.subjects.map(s => h('li', {}, fileLink(s.ref), ' · ', s.relationship, ' · ', s.status,
                h('div', { class: 'muted' }, s.source_ref, ' · ', s.observed_at))))
                : h('p', { class: 'muted' }, l10n('workbench.ui.data-source-no-subject', 'No holder or subject has been established.')));
        const links = sourceSection('files', l10n('workbench.ui.data-source-files', 'Related files'), refs.length
            ? h('ul', {}, refs.map(r => h('li', {}, h('span', { class: 'muted' }, roleName(r.role), ' · '), fileLink(r.ref))))
            : h('p', { class: 'muted' }, l10n('workbench.ui.data-source-no-files', 'No related files are declared.')));
        const provenance = sourceSection('provenance', l10n('workbench.ui.data-source-provenance', 'Origin and provenance'),
            h('section', { 'data-source-origin': '' }, h('h4', {}, l10n('workbench.ui.data-source-origin', 'Origin')), provenanceFacts(source.origin)),
            ...source.provenance.map((p, i) => h('section', { 'data-source-provenance': i }, provenanceFacts(p))));
        root.replaceChildren(h('header', {}, h('h2', { 'data-source-name': '' }, source.name), edit()),
            sourceSection('identity', l10n('workbench.ui.data-source-identity', 'Source identity'), facts([
                [l10n('workbench.ui.data-source-kind', 'Kind'), source.source_kind],
                [l10n('workbench.ui.data-source-provider', 'Provider'), source.provider],
                [l10n('workbench.ui.data-source-external-id', 'External identifier'), identity.id],
                [l10n('workbench.ui.data-source-handle', 'Handle'), identity.handle],
                [l10n('workbench.ui.data-source-url', 'Upstream URL'), identity.url],
            ])), coverage, subjects, links,
            sourceSection('rights', l10n('workbench.ui.data-source-rights', 'Source rights'), facts([
                [l10n('workbench.ui.data-source-license', 'License'), source.rights.license],
                [l10n('workbench.ui.data-source-redistribution', 'Redistribution'), source.rights.redistribution],
                [l10n('workbench.ui.data-source-source', 'Source'), source.rights.source_ref],
            ])), provenance);
    }
    draw(file.bytes);
    const stopWatch = ctx.watch?.(async () => {
        const generation = ++readGeneration;
        try { const bytes = await ctx.reread(); if (generation === readGeneration) draw(bytes); }
        catch { if (!stopped && generation === readGeneration) {
            root.dataset.state = 'unavailable';
            root.replaceChildren(notice(l10n('workbench.ui.data-source-read-failed', 'The source file could not be read. Reopen it to try again.'), 'error'));
        } }
    });
    return () => { stopped = true; stopWatch?.(); root.remove(); };
}
