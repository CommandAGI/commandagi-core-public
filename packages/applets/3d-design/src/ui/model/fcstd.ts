// A FREECAD DOCUMENT (`.FCStd`) READ WITHOUT FREECAD.
//
// An FCStd is a zip: `Document.xml` lists the objects and their properties, and each object's shape is an
// OpenCASCADE BRep file beside it (`<Part file="Pad.Shape.brp"/>`), which the b-rep kernel reads as it is (`import`
// with format "brep"). What a person sees in FreeCAD is the visible leaf shapes (solids, and a Draft polygon's face),
// so that is what is taken — the same choice as `scripts/workbench/cad/fcstd_export.py`, which reads documents with
// FreeCAD itself: hidden objects, objects in a hidden group, sketches, datums, origins, image planes and the features
// inside a PartDesign Body (its own shape is the result) are skipped. No recompute: the shapes are the ones FreeCAD
// saved.
//
// Pure: bytes in, BRep texts out.

import { unzipSync, strFromU8 } from "fflate";

export interface FcstdShape {
  /** The object's name in the document, and its label (what FreeCAD shows). */
  name: string;
  label: string;
  /** The BRep text of its saved shape. */
  brep: string;
}

const SKIP = ["Sketcher::", "App::Origin", "App::Line", "App::Plane", "App::Point", "PartDesign::CoordinateSystem", "PartDesign::Plane", "PartDesign::Line", "PartDesign::Point", "Image::", "App::DocumentObjectGroup", "PartDesign::SubShapeBinder", "PartDesign::ShapeBinder"];

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** One property's element of an object's data block, or undefined. */
function property(block: string, name: string): string | undefined {
  const at = block.indexOf(`<Property name="${name}"`);
  if (at < 0) return undefined;
  const end = block.indexOf("</Property>", at);
  return block.slice(at, end < 0 ? undefined : end);
}

/** The visible shapes a FreeCAD document saved, each with its BRep text. Throws when the archive is not an FCStd. */
export function fcstdShapes(bytes: ArrayBuffer | Uint8Array): { shapes: FcstdShape[]; warnings: string[] } {
  const files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const xml = files["Document.xml"];
  if (!xml) throw new Error("not a FreeCAD document: it has no Document.xml");
  const doc = strFromU8(xml), gui = files["GuiDocument.xml"] ? strFromU8(files["GuiDocument.xml"]) : "";
  const types = new Map<string, string>();
  for (const m of doc.matchAll(/<Object\s[^>]*\btype="[^"]*"[^>]*\/?>/g)) {
    const name = attr(m[0], "name"), type = attr(m[0], "type");
    if (name && type) types.set(name, type);
  }
  // Each object's data block (the second <Object name="…"> of a name, under <ObjectData>).
  const data = doc.slice(Math.max(0, doc.indexOf("<ObjectData")));
  const blocks = new Map<string, string>();
  for (const m of data.matchAll(/<Object name="([^"]+)"[^>]*>([\s\S]*?)<\/Object>/g)) blocks.set(m[1]!, m[2]!);
  const guiVisible = (name: string) => {
    const at = gui.indexOf(`<ViewProvider name="${name}"`);
    if (at < 0) return undefined;
    const v = property(gui.slice(at, gui.indexOf("</ViewProvider>", at)), "Visibility");
    return v ? /<Bool value="true"/.test(v) : undefined;
  };
  const visible = (name: string) => {
    const v = property(blocks.get(name) ?? "", "Visibility");
    return v ? /<Bool value="true"/.test(v) : guiVisible(name) ?? true;
  };
  // A hidden group (a group, an App::Part, a Body) hides what it holds.
  const hiddenBy = new Set<string>();
  for (const [name, block] of blocks) {
    if (visible(name)) continue;
    const group = property(block, "Group");
    for (const link of group?.matchAll(/<Link value="([^"]+)"/g) ?? []) hiddenBy.add(link[1]!);
  }
  const shapes: FcstdShape[] = [], warnings: string[] = [];
  for (const [name, type] of types) {
    if (SKIP.some((s) => type.startsWith(s)) || (type.startsWith("PartDesign::") && type !== "PartDesign::Body")) continue;
    if (!visible(name) || hiddenBy.has(name)) continue;
    const block = blocks.get(name) ?? "", shape = property(block, "Shape");
    const file = shape ? attr(shape, "file") : undefined;
    if (!file) continue;
    const bytes = files[file];
    if (!bytes || bytes.length === 0) continue;
    if (!/\.brp$/i.test(file)) {
      warnings.push(`${name}: its shape is saved as ${file}, a binary BRep this reader does not read`);
      continue;
    }
    const label = property(block, "Label");
    shapes.push({ name, label: label ? unescape(attr(label, "value") ?? name) : name, brep: strFromU8(bytes) });
  }
  return { shapes, warnings };
}
