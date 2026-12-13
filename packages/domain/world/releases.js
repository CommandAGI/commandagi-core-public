/**
 * HARDWARE RELEASES (docs/formats.md § a hardware release): the step between a design and a shop. A release freezes
 * the files of a product's folder by their content ids (SHA-256), with the verdict of every check its designs declare
 * at those contents, and the outputs made from them (STEP, drawings, Gerbers, bills of materials). It is a plain folder,
 * `releases/<rev>/`: the frozen copies at their paths, `outputs/`, a release note and `<rev>.release.tsx`, the record
 * in code. A shop reads the frozen copy, never the file as it is now; a unit built from it names the release
 * (`<unit release>`, `<instance release>`).
 *
 *   releasedPath(path)          whether a path of the folder is frozen (not a release, a proposal, a run, a dotfile or a
 *                               sync conflict copy)
 *   isDesign(path)              a design whose checks the release runs: a 3D document or a circuit in code
 *   isAcceptance(path)          requirements, a system, an interface or a process flow: checked by the release too, no
 *                               outputs
 *   releaseIgnore(text)         the paths a folder's `.releaseignore` leaves out of its releases
 *   verdictsOf(file, report)    a check report (`commandagi check`'s) as the release's check verdicts
 *   releaseRefusal(verdicts)    why a release cannot be made (a check failed or could not run), or null
 *   releaseStatus(release, now) the folder now against the release: files changed, removed and added since
 *   frozenFolder(paths, folder) where the frozen copy of the folder stands in the release (`files`, or deeper when a
 *                               design reads a file outside the folder by a `../` path)
 *   outsidePaths(release)       the frozen files that are outside the released folder
 *   releaseStanding(release)    whether a unit may be built from a release: a record that reads, every check passed or
 *                               accepted (the instance ledger's check of a `manufacture` event)
 *
 * Pure: no files, no network.
 */
/** Folders of a product folder that a release never freezes: releases, proposals, runs. */
export const NOT_RELEASED = Object.freeze(['releases', 'proposals', 'runs']);
/** A revision's name: a folder name and a file name (`A`, `B2`, `1.0.3`). */
export const REV = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const DIGEST = /^[0-9a-f]{64}$/;
const DESIGN = /\.(?:3d|sch|pcb)\.(?:[jt]sx|py|rs)$/i;
const ACCEPTANCE = /\.(?:req|system|interface|flow)\.(?:[jt]sx|py|rs)$/i;

/** Whether a path of a product folder (relative, `/`-separated) is frozen by a release of it. */
export function releasedPath(path) {
    const parts = String(path).split('/');
    return !parts.some(p => !p || p.startsWith('.') || p === 'node_modules') && !NOT_RELEASED.includes(parts[0]);
}
/** Whether a path is a design whose declared checks a release runs: a 3D document or a circuit in code. */
export const isDesign = path => DESIGN.test(String(path));
/**
 * Whether a path states what the product must meet: requirements, a system's budgets, an interface, the process flow
 * that makes it. A release runs its checks too (a frozen subpanel that does not carry its load, a recipe in a unit
 * nobody knows, is not a release); it makes no output of one.
 */
export const isAcceptance = path => ACCEPTANCE.test(String(path));

/**
 * The paths a folder's `.releaseignore` leaves out of its releases (not frozen, not checked): one pattern a line, `#`
 * a comment. A pattern with no `/` matches a name anywhere (`*.log`); one with a `/` matches from the folder
 * (`tests/*defect*.3d.tsx`); a trailing `/` matches a folder and all it holds; `*` is any text in one name, `**` any
 * text across folders. → (path) => true when it is left out.
 */
export function releaseIgnore(text) {
    const rules = String(text ?? '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(line => {
        const folder = line.endsWith('/'), body = line.replace(/^\/|\/$/g, '');
        const re = body.split(/(\*\*\/|\*\*|\*)/).map(t => (t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : t === '*' ? '[^/]*' : t.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('');
        const anywhere = !body.includes('/');
        return new RegExp(`^${anywhere ? '(?:.*/)?' : ''}${re}${folder ? '/.*' : '(?:/.*)?'}$`);
    });
    return path => rules.some(r => r.test(String(path)));
}

/**
 * The verdicts of one design's checks, from its `commandagi check` report (./check-cli.mjs): a 3D document's
 * `checks` with their findings, or a circuit's `erc` and `drc`. A check whose every error an `<accept>` or a
 * `<permitted>` in the design covers is `accepted` (with how many), never `passed`. A report that did not run is one
 * `skipped` verdict with its reason.
 */
export function verdictsOf(file, report) {
    if (!report || report.error)
        return [{ file, id: 'build', kind: 'build', status: 'skipped', reason: typeof report?.error === 'string' ? report.error : JSON.stringify(report?.error ?? 'no report') }];
    // Requirements, a system's budgets and checks, an interface's sides: pass, fail, or unknown (not shown: refused).
    const judged = (id, kind, status, reason) => ({ file, id, kind, status: status === 'pass' ? 'passed' : status === 'fail' ? 'failed' : 'skipped', ...(status !== 'pass' && reason ? { reason: String(reason) } : {}) });
    if (report.kind === 'requirements')
        return [judged('trace', 'requirements', report.status, Object.entries(report.counts ?? {}).filter(([s, n]) => n && s !== 'verified').map(([s, n]) => `${n} ${s}`).join(', ') || report.reason)];
    if (report.kind === 'system') {
        const all = [...(report.budgets ?? []).map(b => judged(b.id, 'budget', b.status, b.message ?? b.reason)), ...(report.checks ?? []).map(c => judged(c.id, c.kind ?? 'check', c.status, c.reason))];
        return all.length ? all : [judged('system', 'system', report.status, report.reason)];
    }
    if (report.kind === 'flow')
        return [judged('flow', 'flow', report.status, (report.findings ?? []).filter(f => f.severity === 'error' || f.severity === 'unknown').map(f => f.message).join('; ') || report.reason)];
    if (report.kind === 'interface')
        return (report.sides ?? []).length ? report.sides.map(sd => judged(sd.id, 'interface', sd.status, sd.findings?.filter(f => f.severity !== 'info').map(f => f.message).join('; '))) : [judged('interface', 'interface', report.status, report.reason)];
    if (report.kind === '3d') {
        return (report.checks ?? []).map(c => {
            const findings = (report.findings ?? []).filter(f => f.check === c.id);
            const covered = findings.filter(f => f.suppressedBy || f.permittedBy).length;
            const status = c.status === 'failed' ? 'failed' : c.status === 'skipped' ? 'skipped' : covered ? 'accepted' : 'passed';
            return { file, id: c.id, kind: c.kind, status, ...(covered ? { accepted: covered } : {}), ...(c.reason ? { reason: String(c.reason) } : {}) };
        });
    }
    const one = (id, r) => {
        if (!r)
            return [];
        if (r.error)
            return [{ file, id, kind: id, status: 'skipped', reason: typeof r.error === 'string' ? r.error : JSON.stringify(r.error) }];
        const skipped = r.skipped?.length ?? 0;
        const status = r.errors > 0 ? 'failed' : skipped ? 'skipped' : r.suppressed > 0 ? 'accepted' : 'passed';
        return [{ file, id, kind: id, status, ...(r.suppressed > 0 ? { accepted: r.suppressed } : {}), ...(r.errors > 0 ? { reason: `${r.errors} error(s)` } : skipped ? { reason: `${skipped} rule(s) could not run` } : {}) }];
    };
    return [...one('erc', report.erc), ...one('drc', report.drc), ...(report.parts ?? []).map(r => partsVerdict(file, r))];
}

/**
 * A circuit's pinout or footprint check (docs/eda-authoring.md § datasheet-checked parts) as a release reads it. A
 * release makes the board's fabrication files, so a part whose pinout or land pattern is from memory, or a warning the
 * check gives (a pad count or a pitch that differs, a package nobody declared), keeps it from release: `unverified`.
 * The design may still declare the check as a warning while the board is a prototype.
 */
function partsVerdict(file, r) {
    const id = r.check?.id ?? r.check?.kind ?? 'parts', kind = r.check?.kind ?? id;
    if (r.error)
        return { file, id, kind, status: 'skipped', reason: typeof r.error === 'string' ? r.error : JSON.stringify(r.error) };
    if (r.errors > 0)
        return { file, id, kind, status: 'failed', reason: `${r.errors} error(s)` };
    const memory = (r.parts ?? []).filter(p => !p.verified || p.verified.state === 'memory').map(p => p.ref);
    const open = (r.findings ?? []).filter(f => f.severity === 'warning').length;
    if (memory.length || open) {
        const shown = memory.slice(0, 6).join(', ') + (memory.length > 6 ? ', …' : '');
        return { file, id, kind, status: 'unverified', reason: [memory.length ? `${memory.length} part(s) not checked against a datasheet or measured: ${shown}` : '', open ? `${open} warning(s)` : ''].filter(Boolean).join('; ') };
    }
    return { file, id, kind, status: r.suppressed > 0 ? 'accepted' : 'passed', ...(r.suppressed > 0 ? { accepted: r.suppressed } : {}) };
}

/** Why a release of these verdicts cannot be made: each check that failed, could not run or is unverified, or null. */
export function releaseRefusal(verdicts) {
    const bad = verdicts.filter(v => v.status === 'failed' || v.status === 'skipped' || v.status === 'unverified');
    if (!bad.length)
        return null;
    const said = { failed: 'failed', skipped: 'could not run', unverified: 'is not verified' };
    return bad.map(v => `${v.file}: check ${v.id} (${v.kind}) ${said[v.status]}${v.reason ? `: ${v.reason}` : ''}`).join('; ');
}

/** How many folders above the released folder a path of a release goes (`../../x` is 2; `cad/x` is 0). */
const upOf = p => {
    let n = 0;
    for (const part of String(p).split('/')) {
        if (part !== '..')
            break;
        n++;
    }
    return n;
};
/**
 * Where the frozen copy of the released folder stands in the release: `files`, or, when a design reads a file outside
 * the folder (`../modules/arm/cad/Arm.3d.tsx`), `files/<the names of the folder up to the highest such file>`, so each
 * frozen copy is at `<frozen>/<path>` and a design's `../` paths read the frozen copies, never the files as they are
 * now. `paths`: the frozen paths (relative to the folder, `/`); `folder`: the folder's path (`/`-separated names).
 */
export function frozenFolder(paths, folder) {
    const up = Math.max(0, ...paths.map(upOf));
    if (!up)
        return 'files';
    const names = String(folder).split('/').filter(Boolean);
    if (names.length < up)
        throw Error(`a frozen path goes ${up} folders above ${folder}, which has ${names.length}`);
    return ['files', ...names.slice(names.length - up)].join('/');
}
/** The files a release froze that are outside the released folder (a module's part a design reads by `../`). */
export const outsidePaths = release => (release.files ?? []).map(f => f.path).filter(p => upOf(p) > 0);
/** A path joined to a folder, `/`-separated, with `.` and `..` resolved: null when it leaves the top. */
const joined = (folder, p) => {
    const out = [];
    for (const part of `${folder}/${p}`.split('/')) {
        if (!part || part === '.')
            continue;
        if (part === '..') {
            if (!out.length)
                return null;
            out.pop();
        }
        else
            out.push(part);
    }
    return out.join('/');
};

/** Check a release record (what its `.release.tsx` declares). Throws the first problem. */
export function validateRelease(r) {
    if (!r || typeof r !== 'object')
        throw Error('a release is a record');
    if (typeof r.rev !== 'string' || !REV.test(r.rev))
        throw Error(`a release's rev is a short name (letters, digits, . _ -), not ${JSON.stringify(r.rev)}`);
    if (typeof r.of !== 'string' || !r.of)
        throw Error('a release names the folder it froze: of, a ref');
    if (typeof r.frozen !== 'string' || !r.frozen || r.frozen.split('/').some(p => !p || p === '.' || p === '..'))
        throw Error(`a release names the folder beside it that holds the frozen copies: frozen, not ${JSON.stringify(r.frozen)}`);
    // Every frozen copy is inside the release's frozen folder, whatever `../` its path holds.
    const top = r.frozen.split('/')[0];
    for (const f of r.files ?? []) {
        const at = joined(r.frozen, f.path);
        if (!at || at.split('/')[0] !== top)
            throw Error(`${f.path}: its frozen copy would be outside ${top}/ (frozen="${r.frozen}")`);
    }
    for (const f of [...(r.files ?? []), ...(r.outputs ?? [])])
        if (!DIGEST.test(f.digest ?? ''))
            throw Error(`${f.path}: digest is a SHA-256 in hex`);
    return r;
}

/**
 * Whether a unit may be built from this release (what the instance ledger asks of the release a unit names): the record
 * is a release (`validateRelease`) and every check it recorded passed or was accepted in the design. `commandagi
 * release` never writes another, but a release is a file a person can edit. → { ok: true, rev } or { ok: false,
 * problems: [why, …] }.
 */
export function releaseStanding(release) {
    try {
        validateRelease(release);
    }
    catch (e) {
        return { ok: false, problems: [e.message] };
    }
    const bad = (release.checks ?? []).filter(c => c.status !== 'passed' && c.status !== 'accepted');
    return bad.length ? { ok: false, problems: bad.map(c => `${c.file}: check ${c.id} (${c.kind}) is ${c.status}${c.reason ? `: ${c.reason}` : ''}`) } : { ok: true, rev: release.rev };
}

/**
 * The folder now against a release: `now` maps each released path of the folder as it is now to its content id.
 * → { same, changed: [path], removed: [path], added: [path] } (`added`: files the release did not freeze).
 */
export function releaseStatus(release, now) {
    const frozen = new Map((release.files ?? []).map(f => [f.path, f.digest]));
    const changed = [], removed = [], added = [];
    for (const [path, digest] of frozen) {
        if (!(path in now))
            removed.push(path);
        else if (now[path] !== digest)
            changed.push(path);
    }
    for (const path of Object.keys(now))
        if (!frozen.has(path) && releasedPath(path))
            added.push(path);
    const sort = xs => xs.sort((a, b) => a.localeCompare(b));
    return { same: !changed.length && !removed.length && !added.length, changed: sort(changed), removed: sort(removed), added: sort(added) };
}
