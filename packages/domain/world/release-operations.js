/**
 * A HARDWARE RELEASE'S OPERATION, declared once (docs/operations-and-tools.md § the shell; docs/formats.md § a
 * hardware release): release the focused pane's folder. Its op panel opens from the palette ("release this folder…");
 * the page's own host makes the release (POST /fs/release, local-host/release.mjs), the person's act, recorded with
 * the page's person as `by`. The command line does the same (`commandagi release <folder> --rev <rev>`).
 *
 *   ctx.makeRelease(rev, note)   releases the folder → { file, rev, files, checks, outputs }; throws the host's reason
 *                                (a check that fails or cannot run refuses it, and names each)
 *
 * No agent tool is made from it: a release is a person's statement that this is what a shop makes. An agent proposes
 * a change (`propose_change`), and a person releases.
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */
export const RELEASE_ROOT = 'workbench.release';

export const RELEASE_MESSAGES = {
    operations: {
        makeRelease: {
            label: 'Release this folder',
            description: 'Freeze this folder\'s files with the verdict of every check its designs declare and the outputs made from them (STEP, drawings, bills of materials, fabrication files), in releases/<revision>/. A check that fails or cannot run refuses the release.',
            params: { rev: 'Revision', note: 'Release note' },
        },
    },
};

export const makeReleaseOperation = Object.freeze({
    id: 'makeRelease',
    label: `${RELEASE_ROOT}.operations.makeRelease.label`,
    icon: 'package',
    params: {
        type: 'object',
        properties: {
            // The same rule as releases.js REV: a folder name and a file name.
            rev: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$', description: 'The revision\'s name: letters, digits, . _ - (A, B2, 1.0.3).' },
            note: { type: 'string', maxLength: 4000, description: 'What this release is for and what changed, in the person\'s words. The release adds what changed since the last release in the designs\' own terms.' },
        },
        required: ['rev'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const r = await ctx.makeRelease(p.rev, p.note ?? '');
        return { release: r.file, files: r.files, checks: r.checks?.length ?? 0, outputs: r.outputs?.length ?? 0 };
    },
});

/** This module as the shell's index lists it (./declared.js). */
export const RELEASE = { root: RELEASE_ROOT, messages: RELEASE_MESSAGES, operations: [makeReleaseOperation], agents: [] };
