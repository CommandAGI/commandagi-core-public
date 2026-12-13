// The mesh booleans' worker: dist-apps/3d/booleans.js (scripts/workbench/bundle.mjs), asked by
// `./mesh-boolean-thread.ts`. It loads Manifold from the runtime files' folder the page sends first, and makes each chain
// it is asked. The asks waiting when it turns to them are read together: only the newest edit's run, the older ones are
// answered as stale. A chain's triangles go back as transfers.
import { loadMeshBooleans } from "./mesh-boolean";
import { STALE, type BooleansAsk, type BooleansAnswer } from "./mesh-boolean-thread";

const scope = self as unknown as { onmessage: ((e: MessageEvent<BooleansAsk>) => void) | null; postMessage(m: BooleansAnswer, transfer: Transferable[]): void };
const queue: Extract<BooleansAsk, { id: number }>[] = [];
/** How many steps of a build's chain are made a turn while nothing else is asked. */
const WARM_STEPS = 4;
let draining = false;

async function drain(): Promise<void> {
  draining = true;
  try {
    while (queue.length) {
      const newest = Math.max(...queue.map((a) => a.generation));
      const asks = queue.splice(0);
      let booleans;
      try {
        booleans = await loadMeshBooleans();
      } catch (e) {
        // Manifold did not load here: the page takes its chains back (`./mesh-boolean-thread.ts`).
        scope.postMessage({ id: -1, error: `Manifold did not load in the booleans' worker: ${e instanceof Error ? e.message : String(e)}` }, []);
        for (const ask of asks) scope.postMessage({ id: ask.id, error: "the booleans' worker has no Manifold" }, []);
        continue;
      }
      for (const ask of asks) {
        if (ask.generation < newest) {
          if (!ask.warm) scope.postMessage({ id: ask.id, error: STALE }, []);
          continue;
        }
        if (ask.warm) {
          // A build's chain made while nothing else is asked: its steps are kept, and nothing is answered. It is made a
          // few steps a turn (each turn resumes from the steps kept), so an edit asked meanwhile waits a few steps at
          // most and the rest is not made.
          const edited = () => queue.some((a) => !a.warm);
          if (edited()) continue;
          try {
            let done = true;
            for (let n = Math.min(WARM_STEPS, ask.steps.length); ; n = Math.min(n + WARM_STEPS, ask.steps.length)) {
              booleans.chain(ask.steps.slice(0, n), ask.body);
              if (n === ask.steps.length) break;
              await new Promise((r) => setTimeout(r, 0));
              if (edited()) {
                done = false;
                break;
              }
            }
            if (done && ask.last) {
              booleans.prepare(ask.last);
              for (const r of ask.rounds ?? []) {
                await new Promise((t) => setTimeout(t, 0));
                if (edited()) break;
                booleans.prepare(ask.last, ask.body, [r]);
              }
            }
          } catch {
            // The edit's own chain will say why.
          }
          await new Promise((r) => setTimeout(r, 0));
          continue;
        }
        try {
          const mesh = ask.window ? booleans.local(ask.steps, ask.window) : booleans.chain(ask.steps, ask.body, ask.last);
          scope.postMessage({ id: ask.id, mesh }, mesh ? [mesh.positions.buffer, mesh.normals.buffer, mesh.indices.buffer] as ArrayBuffer[] : []);
        } catch (e) {
          scope.postMessage({ id: ask.id, error: e instanceof Error ? e.message : String(e) }, []);
        }
        // An ask that came in while this one ran makes the rest of this turn's asks stale if it is newer.
        await new Promise((r) => setTimeout(r, 0));
        const later = Math.max(0, ...queue.map((a) => a.generation));
        if (later > ask.generation) {
          for (const rest of asks.splice(asks.indexOf(ask) + 1)) scope.postMessage({ id: rest.id, error: STALE }, []);
          break;
        }
      }
    }
  } finally {
    draining = false;
  }
}

scope.onmessage = ({ data }) => {
  if ("base" in data) {
    (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE = data.base;
    return;
  }
  queue.push(data);
  // The asks already sent are read before the drain starts, so a drag's frames are read as one turn.
  if (!draining) setTimeout(() => void drain(), 0);
};
