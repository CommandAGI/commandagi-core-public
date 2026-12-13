import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { withFileLock } from './versions.mjs';

async function updateJsonFile(file, change) {
    return withFileLock(file, async () => {
        const data = await readFile(file, 'utf8').then(JSON.parse, e => { if (e.code === 'ENOENT') return {}; throw e; });
        const next = change(data);
        if (next === undefined) return;
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        const temporary = `${file}.${randomUUID()}.part`;
        await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
        await rename(temporary, file);
    });
}
import { imposeConstraint, reconcileConstraint, reserveConstraint, settleConstraint } from '../../domain/world/agent-constraints.js';

/** Kept under the host's protected user directory, outside agent-writable drive files. */
export function constraintStore(file) {
    return {
        async inspect(principal) {
            const data = await readFile(file, 'utf8').then(JSON.parse, e => { if (e.code === 'ENOENT') return {}; throw e; });
            return data[principal] ?? { machines: [], pending: null };
        },
        async impose(principal, machine) {
            await updateJsonFile(file, data => ({ ...data, [principal]: imposeConstraint(data[principal], machine) }));
            return this.inspect(principal);
        },
        /** A person's decision about a reservation left pending by a lost dispatch; the decision stays in the file. */
        async reconcile(principal, { token, outcome, evidence }, by) {
            await updateJsonFile(file, data => ({ ...data, [principal]: reconcileConstraint(data[principal], token, outcome, { by, evidence, at: Date.now() }) }));
            return this.inspect(principal);
        },
        async execute(principal, action, payload, send) {
            const token = randomUUID();
            let constrained = false;
            await updateJsonFile(file, data => {
                const result = reserveConstraint(data[principal], action, payload, token);
                constrained = result.constrained;
                return constrained ? { ...data, [principal]: result.state } : undefined;
            });
            const result = await send();
            // `armed: null` is a channel with no arming gate: nothing was armed, so the action earns no transition.
            const outcome = action === 'arm' && result?.armed === null ? 'failure'
                : result?.ok === false || result?.refused || result?.state === 'unknown' || result?.outcome === 'unknown' ? 'unknown' : 'success';
            if (constrained) await updateJsonFile(file, data => ({ ...data, [principal]: settleConstraint(data[principal], token, outcome) }));
            return result;
        },
    };
}
