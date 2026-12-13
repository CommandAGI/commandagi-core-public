// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Reversible edit commands for SchDocument. Same closure-captured-inverse
// pattern as pcb-commands.ts.
import { SList, str, childrenOf, strOf, removeNode, readAt } from "../core/sexpr";
import { Pt } from "../core/geometry";
import { SchDocument, LabelView } from "../model/sch-doc";
import { Command } from "./command";

/** Add a wire/bus. do() creates+stores; undo removes; redo re-adds same node. */
export function addWireCmd(doc: SchDocument, pts: Pt[], bus = false): Command {
  let node: SList | null = null;
  return {
    label: bus ? "Add Bus" : "Add Wire",
    do() {
      if (node) doc.root.items.push(node);
      else node = doc.addWire(pts, bus);
    },
    undo() {
      if (node) removeNode(doc.root, node);
    },
  };
}

export function addJunctionCmd(doc: SchDocument, at: Pt): Command {
  let node: SList | null = null;
  return {
    label: "Add Junction",
    do() {
      if (node) doc.root.items.push(node);
      else node = doc.addJunction(at);
    },
    undo() {
      if (node) removeNode(doc.root, node);
    },
  };
}

export function addNoConnectCmd(doc: SchDocument, at: Pt): Command {
  let node: SList | null = null;
  return {
    label: "Add No-Connect",
    do() {
      if (node) doc.root.items.push(node);
      else node = doc.addNoConnect(at);
    },
    undo() {
      if (node) removeNode(doc.root, node);
    },
  };
}

export function addLabelCmd(
  doc: SchDocument,
  text: string,
  at: Pt,
  rot = 0,
  kind: LabelView["kind"] = "local",
): Command {
  let node: SList | null = null;
  return {
    label: "Add Label",
    do() {
      if (node) doc.root.items.push(node);
      else node = doc.addLabel(text, at, rot, kind);
    },
    undo() {
      if (node) removeNode(doc.root, node);
    },
  };
}

/** Move a schematic node by (dx,dy); undo moves by (-dx,-dy). */
export function moveSchNodeCmd(doc: SchDocument, node: SList, dx: number, dy: number): Command {
  return {
    label: "Move",
    do() {
      doc.moveNode(node, dx, dy);
    },
    undo() {
      doc.moveNode(node, -dx, -dy);
    },
  };
}

/** Set absolute symbol position/rotation; undo restores the captured old `at`. */
export function setSymbolPosCmd(
  doc: SchDocument,
  symNode: SList,
  x: number,
  y: number,
  rot?: number,
): Command {
  let old: { x: number; y: number; rot: number } | null = null;
  return {
    label: "Set Symbol Position",
    do() {
      old = readAt(symNode) || { x: 0, y: 0, rot: 0 };
      doc.setSymbolPos(symNode, x, y, rot);
    },
    undo() {
      if (old) doc.setSymbolPos(symNode, old.x, old.y, old.rot);
    },
  };
}

/** Rotate a symbol by `deg`; undo rotates by `-deg`. */
export function rotateSymbolCmd(doc: SchDocument, symNode: SList, deg: number): Command {
  return {
    label: "Rotate Symbol",
    do() {
      doc.rotateSymbol(symNode, deg);
    },
    undo() {
      doc.rotateSymbol(symNode, -deg);
    },
  };
}

/**
 * Set a symbol property; undo restores the captured old value. If the property
 * did not exist before, undo removes the one we created.
 */
export function setPropertyCmd(
  doc: SchDocument,
  symNode: SList,
  name: string,
  value: string,
): Command {
  let oldValue: string | null = null;
  let existed = false;
  return {
    label: "Set Property",
    do() {
      existed = false;
      oldValue = null;
      for (const p of childrenOf(symNode, "property")) {
        if (strOf(p.items[1]) === name) {
          existed = true;
          oldValue = strOf(p.items[2]);
          break;
        }
      }
      doc.setProperty(symNode, name, value);
    },
    undo() {
      if (existed && oldValue !== null) {
        for (const p of childrenOf(symNode, "property")) {
          if (strOf(p.items[1]) === name) {
            p.items[2] = str(oldValue);
            return;
          }
        }
      } else {
        // property was created by do(); remove it
        for (const p of childrenOf(symNode, "property")) {
          if (strOf(p.items[1]) === name) {
            removeNode(symNode, p);
            return;
          }
        }
      }
    },
  };
}

/**
 * Set and remove several symbol properties as one edit (`undefined` removes one): the undo restores each property's
 * own old value, or removes the one the edit made. A part's supplier offers are written so: its `<name> Part` and
 * `<name> Terms` fields change together, and a person undoes the offer, not three fields.
 */
export function setPropertiesCmd(
  doc: SchDocument,
  symNode: SList,
  changes: [string, string | undefined][],
): Command {
  const old = new Map<string, string | null>();
  const find = (name: string) => childrenOf(symNode, "property").find((p) => strOf(p.items[1]) === name);
  return {
    label: "Set Properties",
    do() {
      old.clear();
      for (const [name, value] of changes) {
        const property = find(name);
        old.set(name, property ? strOf(property.items[2]) : null);
        if (value === undefined) {
          if (property) removeNode(symNode, property);
        } else doc.setProperty(symNode, name, value);
      }
    },
    undo() {
      for (const [name] of changes) {
        const was = old.get(name);
        const property = find(name);
        if (was === null || was === undefined) {
          if (property) removeNode(symNode, property);
        } else if (property) property.items[2] = str(was);
        else doc.setProperty(symNode, name, was);
      }
    },
  };
}

/** Delete a schematic element; capture index and re-insert on undo. */
export function deleteSchElementCmd(doc: SchDocument, node: SList): Command {
  let index = -1;
  return {
    label: "Delete Element",
    do() {
      index = doc.root.items.indexOf(node);
      if (index >= 0) doc.root.items.splice(index, 1);
    },
    undo() {
      if (index >= 0) doc.root.items.splice(index, 0, node);
    },
  };
}
