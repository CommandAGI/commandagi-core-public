/**
 * One firmware, opened from its file (docs/firmware-updates.md, docs/devices.md § firmware). The SDK's `<firmware>` is
 * one of two things, and the surface shows the one its file is:
 *   a release   `<name>.firmware.tsx`: one built image by ref, its SHA-256, its size, its SBOM, the device it is for and
 *               the hardware revisions it supports. The surface reads the image beside it and says whether its bytes
 *               have the digest and the size the release states (a unit reports that digest when it runs it), the other
 *               releases in its folder, and the rollouts near it that push it.
 *   a project   `firmware/firmware.tsx`: what a firmware's source gives, its channels as a definition writes them and
 *               the revisions it supports; `commandagi check <definition.tsx>` holds a definition that names the folder
 *               to these channels.
 * Every edit is written into the firmware's code at once as the smallest edit (surface-kit.js codeSurface); its code
 * is "View code" in the pane's ⋯. A release's digest, image and size are what the build wrote: they are shown, never
 * typed over, so a release cannot say a digest its image does not have.
 */
import { h, tool } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { codeSurface, surfaceHead, chip, card, field, table, removeTool, addRow, fileLink, none, unknown, foldersUp, refFrom } from './surface-kit.js';
import { dirOf } from './plan-shared.js';

const FIRMWARE = codeFile('((^|/)firmware|\\.firmware)', 'i');
const RELEASE = codeFile('\\.firmware', 'i'), ROLLOUT = codeFile('\\.rollout', 'i');
/** Bytes read to check an image's digest; a larger image is said unknown, not read into the page. */
const MAX_CHECK = 64 * 1024 * 1024;
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const bytesWords = n => l10n('workbench.ui.firmware-bytes', '{n, plural, one {# byte} other {# bytes}}', { n: Number(n) });

function mountFirmware(container, file, ctx) {
    // What is beside it: the image's check, the other releases, the rollouts. null: being read.
    let image = null, releases = null, rollouts = null;

    async function check(s) {
        const d = s.doc, at = refFrom(s.path, d.image);
        if (!at)
            image = d.image ? { state: 'unknown', why: l10n('workbench.ui.firmware-image-elsewhere', 'The image is at an address this page does not read.') } : null;
        else {
            const f = await ctx.source?.read?.(at).catch(() => null);
            if (!f)
                image = { state: 'missing', at };
            else if (f.bytes.byteLength > MAX_CHECK || !globalThis.crypto?.subtle)
                image = { state: 'unknown', at, size: f.bytes.byteLength, why: l10n('workbench.ui.firmware-image-too-big', 'The image is too large to check in the page: the build checks it.') };
            else {
                const sha = hex(await crypto.subtle.digest('SHA-256', f.bytes));
                const size = f.bytes.byteLength;
                image = { state: sha === d.sha256 && (d.size === undefined || Number(d.size) === size) ? 'matches' : 'differs', at, sha, size };
            }
        }
        s.draw();
    }

    async function findNear(s) {
        await check(s);
        const found = [], plans = [];
        for (const d of foldersUp(s.path, 3)) {
            const entries = await ctx.source?.list?.(d).catch(() => []) ?? [];
            for (const e of entries.filter(x => x.kind !== 'directory')) {
                const at = d ? `${d}/${e.name}` : e.name;
                if (d === dirOf(s.path) && RELEASE.test(e.name))
                    found.push(at);
                else if (ROLLOUT.test(e.name))
                    plans.push(at);
            }
        }
        const read = [];
        for (const p of found.slice(0, 40)) {
            const out = p === s.path ? { format: 'firmware', document: s.doc } : await s.declared(p);
            if (out?.format === 'firmware' && out.document.version)
                read.push({ path: p, version: out.document.version, sha256: out.document.sha256 });
        }
        releases = read.sort((a, b) => String(b.version).localeCompare(String(a.version), undefined, { numeric: true }));
        s.draw();
        const using = [];
        for (const p of plans.slice(0, 40)) {
            const out = await s.declared(p);
            if (out?.format === 'rollout' && refFrom(p, out.document.firmware) === s.path)
                using.push({ path: p, rollout: out.document });
        }
        rollouts = using;
        s.draw();
    }

    function render(s) {
        const d = s.doc, list = s.list, release = !!d.version;
        const stem = s.path.split('/').pop().replace(/\.firmware\.[a-z]+$/i, '').replace(/^firmware\.[a-z]+$/i, '');
        const title = d.title || d.name || stem || dirOf(dirOf(s.path)).split('/').pop() || s.path;
        const head = surfaceHead({
            glyph: 'cpu', title, data: { 'data-firmware-title': '' },
            sub: release ? l10n('workbench.ui.firmware-sub-release', 'A firmware release: version {version}', { version: d.version })
                : l10n('workbench.ui.firmware-sub-project', 'A firmware\'s project: what its source gives'),
            chips: [
                release ? chip(d.version, { glyph: 'tag', title: l10n('workbench.ui.firmware-version', 'Version'), data: { 'data-version': d.version } }) : null,
                d.securityVersion !== undefined ? chip(l10n('workbench.ui.firmware-security-n', 'Security {n}', { n: d.securityVersion }), { glyph: 'checks', title: l10n('workbench.ui.firmware-security-why', 'A unit refuses an image with a lower security version than the one it runs') }) : null,
                image?.state === 'matches' ? chip(l10n('workbench.ui.firmware-image-ok', 'Image matches'), { glyph: 'check-mark', tone: 'good', data: { 'data-image-chip': 'matches' } }) : null,
                image?.state === 'differs' || image?.state === 'missing' ? chip(image.state === 'missing' ? l10n('workbench.ui.firmware-image-missing-chip', 'Image missing') : l10n('workbench.ui.firmware-image-differs-chip', 'Image differs'), { glyph: 'info', tone: 'warn', data: { 'data-image-chip': image.state } }) : null,
            ],
            tools: [release && d.sha256 ? tool('copy', l10n('workbench.ui.firmware-copy-digest', 'Copy the digest'), () => navigator.clipboard?.writeText(d.sha256).catch(() => {})) : null],
        });

        const about = card('about', 'doc', l10n('workbench.ui.firmware-section-about', 'The firmware'),
            h('div', { class: 'tp-row' },
                release ? field(l10n('workbench.ui.firmware-title', 'Title'), d.title, v => s.set('title', v), { data: 'title' })
                    : field(l10n('workbench.ui.firmware-name', 'Name'), d.name, v => v && s.set('name', v), { data: 'name' }),
                field(l10n('workbench.ui.firmware-security', 'Security version'), d.securityVersion, v => s.set('securityVersion', v), { kind: 'number', data: 'securityVersion' })),
            field(l10n('workbench.ui.firmware-note', 'Note'), d.note, v => s.set('note', v), { kind: 'long', data: 'note' }),
            d.device ? h('p', { class: 'ds-line', 'data-device': '' }, l10n('workbench.ui.firmware-for-device', 'For the device'), ' ', refFrom(s.path, d.device) ? fileLink(s, refFrom(s.path, d.device)) : h('code', {}, d.device)) : null);

        const imageCard = !release ? null : card('image', 'box', l10n('workbench.ui.firmware-section-image', 'Its image'),
            h('dl', { class: 'ds-facts' },
                h('dt', {}, l10n('workbench.ui.firmware-image', 'Image')), h('dd', {}, refFrom(s.path, d.image) ? fileLink(s, refFrom(s.path, d.image), d.image) : h('code', {}, d.image)),
                h('dt', {}, l10n('workbench.ui.firmware-size', 'Size')), h('dd', {}, d.size !== undefined ? bytesWords(d.size) : unknown(l10n('workbench.ui.firmware-size-unsaid', 'The release does not state its size'))),
                h('dt', {}, l10n('workbench.ui.firmware-digest', 'SHA-256')), h('dd', {}, h('code', { class: 'ds-digest', 'data-digest': d.sha256 }, d.sha256)),
                h('dt', {}, l10n('workbench.ui.firmware-sbom', 'SBOM')), h('dd', {}, refFrom(s.path, d.sbom) ? fileLink(s, refFrom(s.path, d.sbom), d.sbom) : h('code', {}, d.sbom))),
            image === null ? none(l10n('workbench.ui.firmware-checking', 'Reading the image to check its digest…'))
                : h('p', { class: 'ds-line', 'data-image': image.state, title: image.why ?? '' },
                    icon(image.state === 'matches' ? 'check-mark' : 'info', 12),
                    image.state === 'matches' ? l10n('workbench.ui.firmware-image-matches', 'The image\'s bytes have this digest and size: a unit that runs it reports this digest.')
                        : image.state === 'differs' ? l10n('workbench.ui.firmware-image-differs', 'The image beside it is not what the release states: its SHA-256 is {sha} and its size {size}. Build the release again.', { sha: image.sha.slice(0, 12), size: bytesWords(image.size) })
                            : image.state === 'missing' ? l10n('workbench.ui.firmware-image-missing', 'No image is at {at}: a rollout of this release has nothing to send.', { at: image.at })
                                : unknown(image.why)));

        const revisions = card('supports', 'checks', l10n('workbench.ui.firmware-section-supports', 'Hardware revisions it supports'),
            list('supports').length ? h('div', { class: 'ds-chips', 'data-supports': '' }, list('supports').map((r, i) => h('span', { class: 'ds-chip-row', 'data-revision': r.revision },
                chip(l10n('workbench.ui.firmware-revision', 'Revision {r}', { r: r.revision }), { glyph: 'cpu' }), removeTool(l10n('workbench.ui.firmware-revision', 'Revision {r}', { r: r.revision }), () => s.remove('supports', i)))))
                : none(l10n('workbench.ui.firmware-no-supports', 'It names no revision: a unit of any revision may take it.')),
            addRow(l10n('workbench.ui.firmware-add-revision', 'Add a revision'), [[l10n('workbench.ui.firmware-revision-name', 'Revision'), 'C']],
                ([revision]) => !list('supports').some(r => r.revision === revision) && s.add('supports', { revision })));

        const channels = release && !list('channels').length ? null : card('channels', 'channels', l10n('workbench.ui.firmware-section-channels', 'Channels it gives'),
            list('channels').length ? table([l10n('workbench.ui.firmware-channel', 'Channel'), l10n('workbench.ui.firmware-dir', 'Direction'), l10n('workbench.ui.firmware-medium', 'Medium'), l10n('workbench.ui.firmware-format', 'Format'), l10n('workbench.ui.firmware-transport', 'Transport'), l10n('workbench.ui.firmware-seals', 'Sealed by')],
                list('channels').map(c => ({ data: { 'data-channel': c.id }, cells: [h('code', {}, c.id), c.dir ?? '', c.medium ?? '', c.format ?? '', c.transport ?? '', c.seals ?? ''] })))
                : none(l10n('workbench.ui.firmware-no-channels', 'It declares no channel: a definition that names it is held to none.')),
            h('p', { class: 'muted' }, l10n('workbench.ui.firmware-channels-why', 'The firmware\'s source gives these channels; a definition that names this folder as its firmware is held to them.')));

        const others = !release ? null : card('releases', 'history', l10n('workbench.ui.firmware-section-releases', 'Releases beside it'),
            releases === null ? none(l10n('workbench.ui.firmware-finding-releases', 'Reading the releases beside it…'))
                : h('ul', { class: 'ds-list', 'data-releases': '' }, releases.map(r => h('li', { 'data-release': r.version },
                    r.path === s.path ? h('strong', {}, r.version) : fileLink(s, r.path, r.version),
                    h('code', { class: 'muted' }, String(r.sha256 ?? '').slice(0, 12)),
                    r.path === s.path ? chip(l10n('workbench.ui.firmware-this-one', 'This one'), { tone: 'good' }) : null))));

        const pushes = !release ? null : card('rollouts', 'upload', l10n('workbench.ui.firmware-section-rollouts', 'Rollouts that push it'),
            rollouts === null ? none(l10n('workbench.ui.firmware-finding-rollouts', 'Reading the rollouts near this file…'))
                : rollouts.length ? h('ul', { class: 'ds-list', 'data-rollouts': '' }, rollouts.map(r => h('li', { 'data-rollout': r.path },
                    fileLink(s, r.path, r.rollout.title ?? null),
                    h('span', { class: 'muted' }, l10n('workbench.ui.firmware-rollout-stages', 'Canary {canary}%, then {waves}', { canary: r.rollout.canary, waves: (r.rollout.waves ?? []).map(w => `${w}%`).join(', ') })),
                    refFrom(r.path, r.rollout.world) ? fileLink(s, refFrom(r.path, r.rollout.world)) : null)))
                    : none(l10n('workbench.ui.firmware-no-rollouts', 'No rollout near this file pushes it: a rollout names it with firmware="<this file>".')));

        return [head, about, imageCard, revisions, channels, others, pushes];
    }

    return codeSurface(container, file, ctx, { id: 'firmware', render, ready: findNear });
}

export default {
    id: 'firmware', name: 'Firmware', icon: 'cpu', extensions: [], match: path => FIRMWARE.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountFirmware(container, file, ctx),
};
