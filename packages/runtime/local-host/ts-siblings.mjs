/**
 * Lets Node's own type stripping read geo-core's TypeScript, which names its siblings by `.js` (as tsc and the api
 * worker's bundler want): a relative `.js` import with no `.js` beside it, where the `.ts` file is, is the `.ts` file.
 * The host's own modules import geo-core's pending-answer that way: the staged host has the `.js` stage-host.mjs wrote
 * from it (Electron's Node 20 cannot read TypeScript), a checkout has the `.ts`. This
 * adds no dependency; it is a resolve hook, registered once, for TypeScript files only. The desktop app's Electron runs
 * Node 20, which has neither `registerHooks` (Node 22.15) nor type stripping: there the hook goes in by `register` (Node
 * 20.6) so the host starts, and its `.ts` imports answer what they cannot read when they are asked for.
 */
import * as nodeModule from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SIBLING = /^\.\.?\/.*\.js$/;
/** The same rule as an asynchronous loader module, for a Node without `registerHooks`. */
const ASYNC_HOOKS = `import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export async function resolve(specifier, context, next) {
    if (${SIBLING}.test(specifier) && context.parentURL) {
        const ts = new URL(specifier.replace(/\\.js$/, '.ts'), context.parentURL);
        if (!existsSync(fileURLToPath(new URL(specifier, context.parentURL))) && existsSync(fileURLToPath(ts)))
            return next(ts.href, context);
    }
    return next(specifier, context);
}`;

let registered = false;
export function readTypeScriptSiblings() {
    if (registered)
        return;
    registered = true;
    if (!nodeModule.registerHooks) {
        nodeModule.register?.(`data:text/javascript,${encodeURIComponent(ASYNC_HOOKS)}`);
        return;
    }
    nodeModule.registerHooks({
        resolve(specifier, context, next) {
            if (SIBLING.test(specifier) && context.parentURL) {
                const ts = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
                if (!existsSync(fileURLToPath(new URL(specifier, context.parentURL))) && existsSync(fileURLToPath(ts)))
                    return next(ts.href, context);
            }
            return next(specifier, context);
        },
    });
}
