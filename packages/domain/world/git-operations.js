/**
 * THE GIT TAB'S FORMS, declared once (docs/operations-and-tools.md § the shell): a new branch at the current commit,
 * a named remote, and a fork (a cloud folder's). Their op panels open from the git tab (and the palette); the MCP tools
 * of both doors are `git_create_branch`, `git_remote_add` and `git_fork`. Switching, merging, deleting, fetching,
 * pulling, pushing and checking out take a branch, a remote or a commit that exists: they are picks and buttons in the
 * tab (one click each), not forms.
 *
 *   ctx.createBranch(name)  makes the branch in the repository the folder is in and switches to it
 *                           → { branches: [{ name, current }] } (the drive's own git door: the local host's
 *                           /fs/git/branch, or the cloud repository's)
 *   ctx.addRemote({ name, url, account? })   → { remotes: [{ name, url, account }] }
 *   ctx.fork(to)            a copy of the repository in folder `to` of the same home, with this one as its origin
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */
export const GIT_ROOT = 'workbench.git';

export const GIT_MESSAGES = {
    operations: {
        createBranch: {
            label: 'New branch',
            description: 'Make a branch at the current commit and switch to it. The files stay as they are.',
            params: { name: 'Name' },
        },
        addRemote: {
            label: 'Add remote',
            description: 'Name a remote repository to fetch from, pull from and push to. Its URL has no password in it.',
            params: { name: 'Name', url: 'URL', account: 'Account' },
        },
        fork: {
            label: 'Fork',
            description: 'Make a copy of this repository in another folder of this home. The copy names this one as its remote origin.',
            params: { to: 'Folder' },
        },
    },
};

export const createBranchOperation = Object.freeze({
    id: 'createBranch',
    label: `${GIT_ROOT}.operations.createBranch.label`,
    icon: 'git-branch',
    params: {
        type: 'object',
        // What git refuses in any ref name; git's own check (check-ref-format) has the last word in `run`.
        properties: { name: { type: 'string', pattern: '^[^-\\s][^\\s]*$', description: 'The branch\'s name, as git takes it: no spaces, not starting with "-".' } },
        required: ['name'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const r = await ctx.createBranch(p.name);
        return { branch: p.name, branches: (r?.branches ?? []).map(b => b.name) };
    },
});

/**
 * A named remote. Its forms in an agent's hands are the MCP tools `git_remote_add` (the local host's and the
 * platform's), so this declaration has no agent entry of its own.
 */
export const addRemoteOperation = Object.freeze({
    id: 'addRemote',
    label: `${GIT_ROOT}.operations.addRemote.label`,
    icon: 'git-branch',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$', default: 'origin', description: 'The remote\'s name: letters, digits, ".", "_" and "-".' },
            url: { type: 'string', pattern: '^\\S+$', description: 'https://…, ssh://…, user@host:path, or a folder of this computer. Never a password: the account below holds the credential.' },
            account: { type: 'string', 'x-pick': 'gitAccount', description: 'Optional. On this computer: a service account of the host\'s secret store, as <service>/<account> (github/main). In the cloud: a connected account.' },
        },
        required: ['name', 'url'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const r = await ctx.addRemote({ name: p.name, url: p.url, ...(p.account ? { account: p.account } : {}) });
        return { remote: p.name, remotes: (r?.remotes ?? []).map(x => x.name) };
    },
});

/** A fork of the repository into another folder of the same cloud home (the cloud's operation; `git_fork` for agents). */
export const forkRepositoryOperation = Object.freeze({
    id: 'fork',
    label: `${GIT_ROOT}.operations.fork.label`,
    icon: 'git-branch',
    params: {
        type: 'object',
        properties: { to: { type: 'string', pattern: '^\\S', description: 'The folder of the copy, a path of this home.' } },
        required: ['to'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        return { fork: p.to, answer: await ctx.fork(p.to) };
    },
});

const GIT_TARGET = { properties: {} };
export const GIT_AGENT = { prefix: 'git', root: GIT_ROOT, messages: GIT_MESSAGES, target: GIT_TARGET, note: 'It acts in the repository the call\'s folder is in.' };

/** This module as the shell's index lists it (./declared.js). */
export const GIT = { root: GIT_ROOT, messages: GIT_MESSAGES, operations: [createBranchOperation, addRemoteOperation, forkRepositoryOperation], agents: [{ op: createBranchOperation, agent: GIT_AGENT, host: 'git' }] };
