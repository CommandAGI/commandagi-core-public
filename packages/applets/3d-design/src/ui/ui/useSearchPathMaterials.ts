import { useEffect, useMemo, useState } from "react";
import { useDocumentStore } from "../store/context";
import { materialRows, shippedMaterialTables, type TableMaterial } from "../model/search-path";

/**
 * The rows of the materials tables along the document's search path (its folder's `materials/*.csv`, each folder above
 * it, the user level's: the host's `materialTables`), nearest first, read again when `key` changes. Empty where the
 * host cannot read them: then only the shipped table is known.
 */
export function useSearchPathMaterials(key: unknown): TableMaterial[] {
  const useStore = useDocumentStore();
  const [rows, setRows] = useState<TableMaterial[]>([]);
  useEffect(() => {
    let live = true;
    const tables = useStore.hostBridge.get()?.materialTables;
    if (tables)
      void tables().then(
        (t) => live && setRows(materialRows(t).rows),
        () => live && setRows([]),
      );
    return () => {
      live = false;
    };
  }, [useStore, key]);
  return rows;
}

/**
 * The rows a cloth's fabric is read from: the tables along the search path, then the ones that ship
 * (`cloud://home/user-commandagi/global/materials/fabrics.csv` among them), nearest first.
 */
export function useClothMaterials(key: unknown): TableMaterial[] {
  const along = useSearchPathMaterials(key);
  const [shipped, setShipped] = useState<TableMaterial[]>([]);
  useEffect(() => {
    let live = true;
    void shippedMaterialTables().then(
      (t) => live && setShipped(materialRows(t).rows),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return useMemo(() => [...along, ...shipped], [along, shipped]);
}
