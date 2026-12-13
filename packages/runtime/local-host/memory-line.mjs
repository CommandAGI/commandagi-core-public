/**
 * The host's memory in its log (2026-11-04: a dev host grew about 200 MB a minute to 96 GB and was killed, and its log
 * did not say where the memory was). Each minute the host looks at its memory; when its resident size, with its child
 * processes', has grown by `stepBytes` since the last line, it writes one line with the JavaScript heap, the memory
 * outside it (`external`, of which `arrayBuffers`: buffers, file and network bytes), the sync rounds asked of each pair,
 * and each child's resident size by its name (the app bundler's esbuild service, a CLI's usage probe). A heap that grows
 * is objects kept; `arrayBuffers` that grow are bytes kept; a resident size that grows with neither is the allocator; a
 * child that grows is that child (2026-11-04: the dev host's esbuild held 3.3 GB, more than the host itself).
 *
 * `heap` counts garbage that V8 has not collected yet, so it also says what the last full collection kept: the objects
 * that are live (2026-11-04: a view host's heap went from 164 to 377 MB in its first five minutes, read as a leak of
 * 70 MB a minute; a host with copies of its folders kept 427 to 433 MB after each full collection, minutes 6 to 27).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { PerformanceObserver, constants } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import path from 'node:path';
export const MEMORY_EVERY_MS = 60_000, MEMORY_STEP_BYTES = 512 * 2 ** 20;
const mb = x => `${Math.round(x / 2 ** 20)} MB`;

/** This process's child processes and their resident sizes, from /proc (Linux; elsewhere none): → [{ pid, name, rss }]. */
export function childProcesses({ pid = process.pid, proc = '/proc' } = {}) {
    const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
    let threads;
    try { threads = readdirSync(path.join(proc, String(pid), 'task')); } catch { return []; }
    const pids = new Set(threads.flatMap(t => read(path.join(proc, String(pid), 'task', t, 'children')).split(/\s+/).filter(Boolean)));
    return [...pids].flatMap(c => {
        // Named by its program's file, not its `Name:` (Node names its main thread `MainThread`).
        const status = read(path.join(proc, c, 'status')), argv0 = read(path.join(proc, c, 'cmdline')).split('\0')[0];
        const name = argv0 ? path.basename(argv0) : /^Name:\s*(.+)$/m.exec(status)?.[1], kb = /^VmRSS:\s*(\d+) kB$/m.exec(status)?.[1];
        return name && kb ? [{ pid: Number(c), name, rss: Number(kb) * 1024 }] : [];
    });
}
/** The children by name, largest first: `esbuild 3384 MB, claude 2 × 214 MB` (pure). */
export function childrenWords(children) {
    const by = new Map();
    for (const c of children) by.set(c.name, [...(by.get(c.name) ?? []), c.rss]);
    return [...by].map(([name, sizes]) => ({ name, sizes, total: sizes.reduce((a, b) => a + b, 0) })).sort((a, b) => b.total - a.total)
        .map(({ name, sizes, total }) => sizes.length === 1 ? `${name} ${mb(total)}` : `${name} ${sizes.length} × ${mb(total / sizes.length)}`).join(', ');
}
/** → { kept() → the heap's used bytes after its last full collection, or null before the first; close() }. */
export function keptHeap() {
    let kept = null;
    const observer = new PerformanceObserver(list => {
        if (list.getEntries().some(e => e.detail?.kind === constants.NODE_PERFORMANCE_GC_MAJOR))
            kept = getHeapStatistics().used_heap_size;
    });
    observer.observe({ entryTypes: ['gc'] });
    return { kept: () => kept, close: () => observer.disconnect() };
}
/** → { close() }. `extra()`: words to add to the line (the sync runner's rounds asked). */
export function watchMemory({ log, extra = () => '', everyMs = MEMORY_EVERY_MS, stepBytes = MEMORY_STEP_BYTES, usage = () => process.memoryUsage(), children = () => childProcesses() } = {}) {
    const heap = keptHeap();
    const total = (m, kids) => m.rss + kids.reduce((s, c) => s + c.rss, 0);
    let said = total(usage(), children());
    const timer = setInterval(() => {
        const m = usage(), kids = children(), all = total(m, kids);
        if (all - said < stepBytes)
            return;
        said = all;
        const more = extra();
        const kept = heap.kept();
        log(`[memory] rss ${mb(m.rss)}, heap ${mb(m.heapUsed)} of ${mb(m.heapTotal)}${kept === null ? '' : ` (${mb(kept)} live at the last full collection)`}, external ${mb(m.external)} (buffers ${mb(m.arrayBuffers)})${kids.length ? `; with its children ${mb(all)}: ${childrenWords(kids)}` : ''}${more ? `, ${more}` : ''}`);
    }, everyMs);
    timer.unref?.();
    return { close: () => { clearInterval(timer); heap.close(); } };
}
