/**
 * What a world's or a device definition's file declares, for an editor that reads one (the simulation and trials
 * editors). The file is code (docs/formats.md § the ontology's files): it runs in the page's sandbox
 * (dist-apps/code/documents.js) and the document it declares is returned; null when it declares nothing yet.
 */
import { codeDocuments } from '../apps.js';
/** `name` is the file's name or path (`world.tsx`), which says what it declares. */
export async function declaredDocument(name, bytes) {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
    return (await (await codeDocuments()).runCodeDocument(String(name).split('/').pop(), text)).doc;
}
