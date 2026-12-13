import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { createDocumentStore, type DocumentStore } from "./document";

const DocumentStoreContext = createContext<DocumentStore | null>(null);

/** Keep document history, derived results and host requests inside the owning pane. */
export function DocumentStoreProvider({
  children,
  store,
}: {
  children: ReactNode;
  store?: DocumentStore;
}) {
  const ownedStore = useRef<DocumentStore | null>(null);
  if (!store && !ownedStore.current) ownedStore.current = createDocumentStore();
  useEffect(() => () => ownedStore.current?.dispose(), []);

  return (
    <DocumentStoreContext.Provider value={store ?? ownedStore.current}>
      {children}
    </DocumentStoreContext.Provider>
  );
}

export function useDocumentStore(): DocumentStore {
  const store = useContext(DocumentStoreContext);
  if (!store) throw new Error("A 3D surface must have a DocumentStoreProvider");
  return store;
}
