"use client";
/**
 * A schematic part's BOM identity, edited where a person selects the part: the part number, manufacturer, MPN and
 * rating, and the free attributes (`attrs` in code). Enter or the check button sets one field; an empty value removes
 * it. The sheet in code writes the field back as that one attribute of the part's element (docs/eda-authoring.md § a
 * part's engineering data); the rest of the file is not formatted.
 */
import { useEffect, useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { logisticsOfFields } from "@commandagi/world/logistics.js";
import { IconAction, InspectorSubhead } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages";
import { NAMED_FIELDS, OWN_FIELDS } from "../../lib/model/kicad-forms";

const IDENTITY = ["partNumber", "manufacturer", "mpn", "rating"] as const;
type Identity = (typeof IDENTITY)[number];

/** The fields of a part that are the free `attrs`: not an argument of their own, not logistics. */
export function freeAttributes(fields: ReadonlyMap<string, string>): [string, string][] {
  const named = new Set<string>(Object.values(NAMED_FIELDS));
  const { rest } = logisticsOfFields(Object.fromEntries([...fields].filter(([name]) => !named.has(name))));
  return Object.entries(rest as Record<string, string>);
}

/** Why a free attribute cannot be called `name`, or null: it is an argument of its own, or the part's own field. */
export function attributeNameRefusal(name: string): string | null {
  if (Object.values(NAMED_FIELDS).includes(name)) return `"${name}" has its own field above.`;
  if (OWN_FIELDS.has(name)) return `"${name}" is the part's own field.`;
  return null;
}

export function PartIdentity({ part, fields, onSet, onRefuse }: { part: string; fields: ReadonlyMap<string, string>; onSet(name: string, value: string): void; onRefuse(reason: string): void }) {
  const t = useTranslations("editors.eda.sheetView");
  const held = (field: Identity) => fields.get(NAMED_FIELDS[field]) ?? "";
  const heldKey = IDENTITY.map(held).join("\u0000");
  const [drafts, setDrafts] = useState<Record<Identity, string>>(() => Object.fromEntries(IDENTITY.map((f) => [f, held(f)])) as Record<Identity, string>);
  useEffect(() => setDrafts(Object.fromEntries(IDENTITY.map((f) => [f, held(f)])) as Record<Identity, string>), [part, heldKey]);
  const attrs = freeAttributes(fields);
  const attrsKey = JSON.stringify(attrs);
  const [attrDrafts, setAttrDrafts] = useState<Record<string, string>>(() => Object.fromEntries(attrs));
  useEffect(() => setAttrDrafts(Object.fromEntries(attrs)), [part, attrsKey]);
  const [added, setAdded] = useState({ name: "", value: "" });
  useEffect(() => setAdded({ name: "", value: "" }), [part]);
  const addAttr = () => {
    const name = added.name.trim();
    if (!name) return;
    const refusal = attributeNameRefusal(name);
    if (refusal) return onRefuse(refusal);
    onSet(name, added.value);
    setAdded({ name: "", value: "" });
  };
  return (
    <>
      {IDENTITY.map((field) => (
        <label key={field} data-field={field}>
          {t(`${field}`)}
          <span className="eda-value-act">
            <input
              aria-label={t(`${field}`)}
              value={drafts[field]}
              onChange={(e) => setDrafts({ ...drafts, [field]: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && onSet(NAMED_FIELDS[field], drafts[field])}
            />
            <IconAction label={`${t("applyField")}: ${t(`${field}`)}`} onClick={() => onSet(NAMED_FIELDS[field], drafts[field])}>
              <Check size={14} />
            </IconAction>
          </span>
        </label>
      ))}
      <InspectorSubhead>{t("attrs")}</InspectorSubhead>
      {attrs.map(([name]) => (
        <label key={name} data-attr={name}>
          {name}
          <span className="eda-value-act">
            <input
              aria-label={name}
              value={attrDrafts[name] ?? ""}
              onChange={(e) => setAttrDrafts({ ...attrDrafts, [name]: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && onSet(name, attrDrafts[name] ?? "")}
            />
            <IconAction label={`${t("applyField")}: ${name}`} onClick={() => onSet(name, attrDrafts[name] ?? "")}>
              <Check size={14} />
            </IconAction>
            <IconAction label={`${t("removeAttr")}: ${name}`} onClick={() => onSet(name, "")}>
              <Trash2 size={14} />
            </IconAction>
          </span>
        </label>
      ))}
      <label data-attr-new>
        <input aria-label={t("attrName")} placeholder={t("attrName")} value={added.name} onChange={(e) => setAdded({ ...added, name: e.target.value })} />
        <span className="eda-value-act">
          <input
            aria-label={t("attrValue")}
            placeholder={t("attrValue")}
            value={added.value}
            onChange={(e) => setAdded({ ...added, value: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && addAttr()}
          />
          <IconAction label={t("addAttr")} onClick={addAttr}>
            <Plus size={14} />
          </IconAction>
        </span>
      </label>
    </>
  );
}
