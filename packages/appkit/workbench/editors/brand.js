/**
 * One brand, opened from its file (`<Name>.brand.tsx`, `.py`, `.rs`; docs/formats.md § brands): its name, tagline,
 * about and voice, its other names, its logos and design system (the system's colours and type when it is a JSON
 * brand book), its domains with their registrar and renewal, its sites, mailboxes, handles and marks, and the company
 * that names it, with a link to it. Every edit is written into the brand's code at once as the smallest edit, in the
 * file's language (plan-shared.js openCode, the SDK's `brand` vocabulary); its code is "View code" in the pane's ⋯.
 *
 * Why an editor of its own and not the company app's brands section: a brand file opens alone, and the company app
 * opens a company (every brand it names, the deadlines, the check against DNS and the registries, the operations that
 * also write the company's code). This surface needs no company and no app bundle, so it opens at once wherever the
 * file is. The rules are the company app's (packages/domain/world/company-brand.js): one reading of a brand.
 *
 * A fact the file does not know is said to be unknown (`{ unknown: "<why>" }`, or a domain's registrar or renewal that
 * the file does not state), never left blank as if it were fine.
 */
import { h, tool, notice, button } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { isUnknown, unknownWhy, isAbout } from '../../../domain/world/facts.js';
import { brandRef, brandFiles, designColours, designType, profileUrl, mailboxesAt, validateBrand } from '../../../domain/world/company-brand.js';
import { openCode, put, dirOf } from './plan-shared.js';

const BRAND = codeFile('\\.brand', 'i'), COMPANY = codeFile('\\.company', 'i');
const dec = new TextDecoder();
const IMAGE = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** A fact as a person reads it: its value, "about <value>", or "unknown" (why, as its tooltip). */
function fact(v, { unknown = null } = {}) {
    if (isUnknown(v))
        return h('span', { class: 'brand-unknown', 'data-unknown': '', title: unknownWhy(v) }, l10n('workbench.ui.brand-unknown', 'Unknown'));
    if (isAbout(v))
        return h('span', {}, l10n('workbench.ui.brand-about-value', 'About {value}', { value: String(v.about) }));
    if (v === undefined || v === null || v === '')
        return unknown ? h('span', { class: 'brand-unknown', 'data-unknown': '', title: unknown }, l10n('workbench.ui.brand-unknown', 'Unknown')) : null;
    return h('span', {}, String(v));
}
/** A text field of the brand: its value (an unknown fact reads empty, its reason the placeholder), written on change. */
function textField(label, value, onChange, { long = false, data } = {}) {
    const why = isUnknown(value) ? unknownWhy(value) : null, shown = why ? '' : isAbout(value) ? String(value.about) : String(value ?? '');
    const input = h(long ? 'textarea' : 'input', { 'aria-label': label, value: shown, ...(why ? { placeholder: l10n('workbench.ui.brand-unknown-why', 'Unknown: {why}', { why }) } : {}), ...(long ? { rows: 2 } : {}), ...(data ? { 'data-brand-field': data } : {}) });
    if (long)
        input.textContent = shown;
    input.addEventListener('change', () => onChange(input.value.trim()));
    return h('label', { class: 'tp-field' }, label, input);
}

function mountBrand(container, file, ctx) {
    const path = ctx.path ?? file.path;
    let doc = {}, code = null, stopped = false, company = null, design = null;
    const urls = [];
    const notes = h('div', { class: 'ed-notes', 'data-brand-notes': '' });
    const say = (text, tone = 'muted') => put(notes, text ? notice(text, tone) : null);
    const root = h('div', { class: 'ev-flow tp-plan brand-view', 'data-brand': 'loading' });
    container.append(notes, root);

    const list = k => Array.isArray(doc[k]) ? doc[k] : [];
    function write(next) {
        const refused = code?.session.refusal(next);
        if (refused) {
            say(refused, 'error');
            draw();
            return false;
        }
        doc = next;
        code?.session.write(next);
        const problems = validateBrand(next);
        say(problems.length ? problems.join(' ') : '', problems.length ? 'warn' : 'muted');
        draw();
        return true;
    }
    const setField = (k, v) => { const next = { ...doc }; if (v === '' || v === undefined) delete next[k]; else next[k] = v; write(next); };
    const setRecord = (k, i, field, v) => write({ ...doc, [k]: list(k).map((r, j) => { if (j !== i) return r; const n = { ...r }; if (v === '' || v === undefined) delete n[field]; else n[field] = v; return n; }) });
    const remove = (k, i, what) => tool('trash', l10n('workbench.ui.brand-remove-what', 'Remove {what}', { what }), () => write({ ...doc, [k]: list(k).filter((_, j) => j !== i) }));
    const ref = r => (typeof r === 'string' ? brandRef(path, r)?.path ?? null : null);
    const open = p => p && ctx.openFile?.(p);

    /** The picture of a logo by its ref, read from the brand's drive. */
    function picture(refPath, alt) {
        const img = h('img', { alt, class: 'brand-logo', 'data-logo': refPath });
        const type = IMAGE[refPath.split('.').pop().toLowerCase()];
        if (type && typeof URL.createObjectURL === 'function')
            void ctx.source.read(refPath).then(f => { if (stopped || !f?.bytes) return; const u = URL.createObjectURL(new Blob([f.bytes], { type })); urls.push(u); img.src = u; }, () => { img.replaceWith(h('span', { class: 'muted' }, l10n('workbench.ui.brand-logo-not-found', '{file} is not there', { file: refPath }))); });
        return img;
    }

    /** The company whose `<Brand file>` names this file: the nearest one in this folder or a folder above it. */
    async function findCompany() {
        let d = dirOf(path);
        for (let up = 0; up < 8; up++) {
            const entries = await ctx.source.list(d).catch(() => []);
            for (const e of entries.filter(x => x.kind !== 'directory' && COMPANY.test(x.name))) {
                const at = d ? `${d}/${e.name}` : e.name;
                const f = await ctx.source.read(at).catch(() => null);
                // A company is not an ontology document: its run declares { format: 'company', document }.
                const out = f ? await code.declare(at, dec.decode(f.bytes)).catch(() => null) : null, c = out?.format === 'company' ? out.document : null;
                if (c && brandFiles(c).some(b => brandRef(at, b)?.path === path))
                    return { path: at, name: isUnknown(c.name) ? e.name : c.name };
            }
            if (!d)
                break;
            d = dirOf(d);
        }
        return null;
    }
    /** The design system's colours and type, when it is a JSON file of this drive. */
    async function readDesign() {
        const p = ref(doc.designSystem);
        if (!p || !/\.json$/i.test(p))
            return design = null;
        const f = await ctx.source.read(p).catch(() => null);
        try {
            const json = f ? JSON.parse(dec.decode(f.bytes)) : null;
            design = json ? { path: p, colours: designColours(json), type: designType(json) } : { path: p, missing: true };
        }
        catch {
            design = { path: p, colours: [], type: [] };
        }
    }

    function section(id, title, ...body) {
        return h('section', { class: 'tp-section', 'aria-label': title, 'data-brand-section': id }, h('h3', {}, title), ...body.flat().filter(Boolean));
    }
    function addRow(label, fields, onAdd) {
        const inputs = fields.map(([name, placeholder]) => h('input', { 'aria-label': name, placeholder }));
        const form = h('form', { class: 'tp-row brand-add' }, ...inputs, h('div', { class: 'toolbar' }, tool('row-plus', label, null, { type: 'submit' })));
        form.addEventListener('submit', ev => { ev.preventDefault(); const values = inputs.map(i => i.value.trim()); if (values[0]) onAdd(values); });
        return form;
    }

    function draw() {
        if (stopped)
            return;
        root.dataset.brand = 'ready';
        const name = isUnknown(doc.name) ? '' : String(doc.name ?? '');
        const first = list('logos').map(l => ref(l.file)).find(Boolean);
        const head = h('header', { class: 'brand-head' },
            first ? picture(first, name) : h('span', { class: 'brand-mark' }, icon('flag', 28)),
            h('div', { class: 'brand-names' },
                h('h2', { 'data-brand-name': '' }, name || l10n('workbench.ui.brand-unnamed', 'A brand with no name yet')),
                doc.tagline ? h('p', { class: 'muted' }, fact(doc.tagline)) : null,
                company ? h('p', {}, l10n('workbench.ui.brand-of-company', 'A brand of'), ' ', button([icon('briefcase', 14), ' ', company.name], () => open(company.path), { class: 'quiet brand-company', 'data-brand-company': company.path, title: l10n('workbench.ui.brand-open-company', 'Open the company') }))
                    : h('p', { class: 'muted', 'data-brand-company': '' }, l10n('workbench.ui.brand-no-company', 'No company names this brand yet: a company names it with a Brand of its own.'))));
        const about = section(l10n('workbench.ui.about', 'About'), l10n('workbench.ui.brand-section-about', 'Name and voice'),
            h('div', { class: 'tp-row' },
                textField(l10n('workbench.ui.brand-name', 'Name'), doc.name, v => setField('name', v), { data: 'name' }),
                textField(l10n('workbench.ui.brand-tagline', 'Tagline'), doc.tagline, v => setField('tagline', v), { data: 'tagline' })),
            textField(l10n('workbench.ui.brand-about', 'About'), doc.about, v => setField('about', v), { long: true, data: 'about' }),
            textField(l10n('workbench.ui.brand-voice', 'Voice (words, with commas between them)'), Array.isArray(doc.voice) ? doc.voice.join(', ') : doc.voice, v => setField('voice', v ? v.split(',').map(x => x.trim()).filter(Boolean) : undefined), { data: 'voice' }),
            list('aliases').length ? h('ul', { class: 'brand-list' }, list('aliases').map((a, i) => h('li', { 'data-alias': a.name }, fact(a.name), a.kind ? h('span', { class: 'muted' }, ` · ${a.kind}`) : null, remove('aliases', i, a.name)))) : null,
            addRow(l10n('workbench.ui.brand-add-alias', 'Add another name'), [[l10n('workbench.ui.brand-alias', 'Another name'), l10n('workbench.ui.brand-alias-hint', 'Northwind Survey LLC')], [l10n('workbench.ui.brand-alias-kind', 'Kind'), l10n('workbench.ui.brand-alias-kind-hint', 'Legal, short, trading …')]], ([n, kind]) => write({ ...doc, aliases: [...list('aliases'), { name: n, ...(kind ? { kind } : {}) }] })));
        const assets = section(l10n('workbench.ui.assets', 'Assets'), l10n('workbench.ui.brand-section-assets', 'Logos and design'),
            h('div', { class: 'brand-logos' }, list('logos').map((l, i) => { const p = ref(l.file); return h('figure', { class: 'brand-logo-card', 'data-logo-ref': l.file }, p ? picture(p, l.kind ?? name) : h('span', { class: 'muted' }, l.file), h('figcaption', {}, [l.kind, l.background].filter(Boolean).join(' · ') || l.file), remove('logos', i, l.file)); })),
            !list('logos').length ? h('p', { class: 'muted' }, l10n('workbench.ui.brand-no-logo', 'No logo yet.')) : null,
            doc.designSystem ? h('p', {}, l10n('workbench.ui.brand-design-system', 'Design system:'), ' ', button(String(doc.designSystem), () => open(ref(doc.designSystem)), { class: 'quiet', 'data-design-system': '' })) : h('p', { class: 'muted' }, l10n('workbench.ui.brand-no-design-system', 'No design system yet.')),
            design?.missing ? notice(l10n('workbench.ui.brand-design-missing', '{file} is not there', { file: design.path }), 'warn') : null,
            design?.colours?.length ? h('div', { class: 'brand-colours', 'aria-label': l10n('workbench.ui.brand-colours', 'Colours') }, design.colours.map(c => h('span', { class: 'brand-swatch', 'data-colour': c.value, title: `${c.name} ${c.value}` }, h('span', { class: 'brand-swatch-chip', style: { background: c.value } }), h('small', {}, c.name.split('.').pop())))) : null,
            design?.type?.length ? h('div', { class: 'brand-type', 'aria-label': l10n('workbench.ui.brand-type', 'Type') }, design.type.map(t => h('p', { 'data-type': t.value }, h('span', { class: 'brand-type-sample', style: { fontFamily: `"${t.value}", serif` } }, t.value), h('small', { class: 'muted' }, ` ${t.name.split('.').pop()}`)))) : null,
            addRow(l10n('workbench.ui.brand-add-logo', 'Add a logo'), [[l10n('workbench.ui.brand-logo-file', 'Logo file'), l10n('workbench.ui.brand-logo-file-hint', 'logo.svg, a path from this folder')], [l10n('workbench.ui.brand-logo-kind', 'Kind'), l10n('workbench.ui.brand-logo-kind-hint', 'Mark, wordmark, icon …')]], ([f, kind]) => write({ ...doc, logos: [...list('logos'), { file: f, ...(kind ? { kind } : {}) }] })));
        const renewal = d => d.expires ? h('span', {}, l10n('workbench.ui.brand-renews', 'Renews by'), ' ', fact(d.expires)) : h('span', {}, l10n('workbench.ui.brand-renewal', 'Renewal'), ' ', fact(undefined, { unknown: l10n('workbench.ui.brand-no-expiry', 'The file states no expiry: a check of the registry reads it') }));
        const domains = section(l10n('workbench.ui.domains', 'Domains'), l10n('workbench.ui.brand-section-domains', 'Domains'),
            list('domains').length ? h('table', { class: 'ev-trials-table tp-table' },
                h('thead', {}, h('tr', {}, [l10n('workbench.ui.brand-domain', 'Domain'), l10n('workbench.ui.brand-registrar', 'Registrar'), l10n('workbench.ui.brand-renewal', 'Renewal'), l10n('workbench.ui.brand-auto-renew', 'Renews itself'), ''].map(c => h('th', {}, c)))),
                h('tbody', {}, list('domains').map((d, i) => h('tr', { 'data-domain': typeof d.name === 'string' ? d.name : '' },
                    h('td', {}, fact(d.name), mailboxesAt(doc, d.name).length ? h('small', { class: 'muted' }, ` · ${l10n('workbench.ui.brand-receives-mail', 'Receives mail')}`) : null),
                    h('td', { 'data-registrar': '' }, fact(d.registrar, { unknown: l10n('workbench.ui.brand-no-registrar', 'The file names no registrar') })),
                    h('td', { 'data-renewal': '' }, renewal(d)),
                    h('td', {}, (() => { const box = h('input', { type: 'checkbox', 'aria-label': l10n('workbench.ui.brand-auto-renew-of', '{domain} renews itself', { domain: String(d.name) }), checked: d.autoRenew === true }); box.addEventListener('change', () => setRecord('domains', i, 'autoRenew', box.checked || undefined)); return box; })()),
                    h('td', {}, remove('domains', i, String(d.name))))))) : h('p', { class: 'muted' }, l10n('workbench.ui.brand-no-domain', 'No domain yet.')),
            addRow(l10n('workbench.ui.brand-add-domain', 'Add a domain'), [[l10n('workbench.ui.brand-domain', 'Domain'), 'northwind.example'], [l10n('workbench.ui.brand-registrar', 'Registrar'), l10n('workbench.ui.brand-registrar-hint', 'Porkbun LLC')], [l10n('workbench.ui.brand-expires', 'Expires'), 'YYYY-MM-DD']], ([n, registrar, expires]) => write({ ...doc, domains: [...list('domains'), { name: n.toLowerCase(), ...(registrar ? { registrar } : {}), ...(expires ? { expires } : {}) }] })));
        const sites = list('sites').length || list('mailboxes').length ? section(l10n('workbench.ui.sites', 'Sites'), l10n('workbench.ui.brand-section-sites', 'Sites and mail'),
            h('ul', { class: 'brand-list' },
                list('sites').map((s, i) => h('li', { 'data-site': s.folder ?? s.url ?? '' }, s.folder !== undefined ? button(String(s.folder), () => open(ref(String(s.folder).replace(/\/?$/, '/')) + 'site.json'), { class: 'quiet' }) : h('span', {}, [s.url, s.host, s.project].filter(Boolean).join(' · ')), remove('sites', i, String(s.folder ?? s.url ?? s.project)))),
                list('mailboxes').map((m, i) => h('li', { 'data-mailbox': m.address }, icon('mail', 14), ' ', fact(m.address), m.kind ? h('span', { class: 'muted' }, ` · ${m.kind}`) : null, remove('mailboxes', i, String(m.address)))))) : null;
        const handles = section(l10n('workbench.ui.handles', 'Handles'), l10n('workbench.ui.brand-section-handles', 'Social handles'),
            list('handles').length ? h('ul', { class: 'brand-list' }, list('handles').map((x, i) => { const url = profileUrl(x); return h('li', { 'data-handle': `${x.platform}:${x.handle}` }, h('span', { class: 'muted' }, `${x.platform} `), url ? h('a', { href: url, target: '_blank', rel: 'noreferrer' }, `@${x.handle}`) : `@${x.handle}`, remove('handles', i, `@${x.handle}`)); })) : h('p', { class: 'muted' }, l10n('workbench.ui.brand-no-handle', 'No handle yet.')),
            addRow(l10n('workbench.ui.brand-add-handle', 'Add a handle'), [[l10n('workbench.ui.brand-platform', 'Platform'), 'x, github, linkedin …'], [l10n('workbench.ui.brand-handle', 'Handle'), 'northwind']], ([platform, handle]) => handle && write({ ...doc, handles: [...list('handles'), { platform: platform.toLowerCase(), handle: handle.replace(/^@/, '') }] })));
        const marks = list('marks').length ? section(l10n('workbench.ui.marks', 'Marks'), l10n('workbench.ui.brand-section-marks', 'Trademarks'),
            h('ul', { class: 'brand-list' }, list('marks').map((m, i) => h('li', { 'data-mark': m.title }, fact(m.title), h('span', { class: 'muted' }, ` ${[m.jurisdiction, m.number].filter(Boolean).join(' ')}`), remove('marks', i, String(m.title)))))) : null;
        put(root, head, about, assets, domains, sites, handles, marks);
    }

    (async () => {
        try {
            code = await openCode(ctx, file, {
                shown: () => doc,
                outside: next => { if (stopped) return; doc = next ?? {}; say(''); void readDesign().then(draw); },
                refused: (reason, declared) => { if (declared) doc = declared; say(reason, 'error'); draw(); },
                problem: message => { if (message) say(message, 'error'); },
            });
            if (stopped)
                return code.stop();
            doc = code.doc ?? {};
            await readDesign();
            draw();
            company = await findCompany().catch(() => null);
            draw();
        }
        catch (e) {
            root.dataset.brand = 'failed';
            say(e.message, 'error');
        }
    })();
    return () => { stopped = true; code?.stop(); for (const u of urls) URL.revokeObjectURL(u); };
}

export default {
    id: 'brand', name: 'Brand', icon: 'flag', extensions: [], match: path => BRAND.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountBrand(container, file, ctx),
};
