/**
 * Tasks and projects whose source of truth is code (`.task.tsx`, `.project.tsx`; docs/formats.md § tasks and projects
 * in code), on the shared layer: `read` runs the file in the code sandbox (`domain/document/code/documents.ts`
 * `runCodeDocument`, the page's worker by default) and `write` writes the edited record back into its text as the
 * smallest edit (`writeBackDocument` → `writeBackTree`), or refuses by name and line. task-files.js and task-server.js
 * take this as their `code`.
 *
 * A run is kept per path while the text is the same: the board lists every record on each load.
 */
import { codeFormatOf, codeStem, runCodeDocument, writeBackDocument } from '../../../../domain/document/code/documents.ts';
import { sourceLanguage } from '../../../../domain/document/code/source-map.ts';

/** `run`: the sandbox (default: a Web Worker; the host and tests pass their own). */
export function taskCode({ run } = {}) {
    const runs = new Map();
    return {
        async read(path, text) {
            const hit = runs.get(path);
            if (hit && hit.text === text)
                return hit.declared;
            const declared = await runCodeDocument(path, text, run);
            runs.set(path, { text, declared });
            return declared;
        },
        write(path, text, declared, doc) {
            return writeBackDocument(declared?.format ?? codeFormatOf(path), text, declared, doc, codeStem(path), declared?.language ?? sourceLanguage(path) ?? 'tsx');
        }
    };
}
