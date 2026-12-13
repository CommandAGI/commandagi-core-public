/**
 * The Node major this repository runs on (package.json `devEngines.runtime`, which vite-plus's pnpm reads; CI uses 24 too).
 * A host on another major warns and still starts: the desktop app embeds its own Node.
 * tests/workbench/node-pin.test.mjs holds this number to package.json.
 */
export const PINNED_NODE_MAJOR = 24;

export function nodePinWarning(version = process.versions.node) {
    const major = Number(String(version).split('.')[0]);
    if (major === PINNED_NODE_MAJOR)
        return null;
    return `WARNING: running on Node ${version}, but this repository is pinned to Node ${PINNED_NODE_MAJOR} (package.json devEngines.runtime). Other majors leak memory and fail tests that pass on ${PINNED_NODE_MAJOR}. Start it with \`pnpm <script>\` from the repository so the pin applies.`;
}
