// THE KEPT BUILDS STAY (eval/src/frontier-store.ts): a person who edits a document is asked once per page that the
// browser keep this site's storage (`navigator.storage.persist()`), so the frontier and the built placed files are not
// cleared under storage pressure. Not on a page that only views a document: there is little to keep, and Firefox asks
// the person. Only a window may ask; a worker has no `persist`. Chrome answers by the site's engagement, with no prompt.
type Storage = { persist?: () => Promise<boolean>; persisted?: () => Promise<boolean> };

let asked: Promise<boolean> | null = null;

/** Ask once that the browser keep this site's storage. → whether it does (false where it cannot be asked). */
export function keepStorage(storage: Storage | undefined = (globalThis as { navigator?: { storage?: Storage } }).navigator?.storage): Promise<boolean> {
  if (asked) return asked;
  if (typeof (globalThis as { window?: unknown }).window === "undefined" || !storage?.persist) return Promise.resolve(false);
  asked = (async () => ((await storage.persisted?.()) ? true : storage.persist!()))().catch(() => false);
  return asked;
}
