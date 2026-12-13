/**
 * The simulation engine's Rapier for this host: the app bundle's dist-apps/sim/rapier.js (scripts/workbench/bundle.mjs
 * bundleSimEngine), so the host keeps no runtime dependency. Loaded once, on the first scene that needs it.
 */
let loading = null;
export function simRapier() {
    loading ??= (async () => {
        const mod = await import(new URL('../../appkit/workbench/dist-apps/sim/rapier.js', import.meta.url).href).catch(() => null);
        if (!mod) {
            loading = null;
            throw Error('the simulation engine (Rapier) is bundled with the apps: run pnpm workbench:bundle');
        }
        const rapier = mod.default ?? mod;
        await rapier.init();
        return rapier;
    })();
    return loading;
}
