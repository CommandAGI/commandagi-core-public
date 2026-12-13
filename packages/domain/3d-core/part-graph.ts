/**
 * A PART IN THE SDK'S CALL FORM (docs/formats.md § code nodes: a part declared by calls).
 *
 * `commandagi/design` `part(name, () => subtract(box(…), cylinder(…)))` (and the JSCAD, replicad and CadQuery
 * importers over it) declares the 3D feature graph as an op graph of its own shape: a node per feature, its type the
 * feature type, its literal ports the feature's fields, and its references WIRES between features:
 *
 *   profile, path          the sketch an extrude, a revolve or a sweep uses      → `{ sketch }`
 *   profiles.N             a loft's sections, in order                           → `profiles: [{ sketch }]`
 *   plane                  the datum plane a sketch sits on                      → `{ type: "datum", plane }`
 *   basePlane              the plane a datum plane is offset from                → `base`
 *   seed                   what a pattern, a copy or a mirror repeats            → `seedFeature`
 *   base.N, on.N, refs.N   the bodies it acts on, and what must run first        → `consumes`, in channel order
 *
 * The graph's `meta.domain` is `"cad"`. This module is the one reading of that form: a whole part read as a document
 * (`threeDFromPartGraph`: what the 3D service is sent when a part's graph is built on its own), and one node read as
 * a feature (`featureOfPartNode`: what a `code` feature of a document puts in its place, `app-3d-design`
 * `model/code-parts.ts`). The document form (`./graph-body.ts`) has no wire between features, so the two are told
 * apart by the domain, never guessed.
 *
 * Pure: no kernel, no DOM.
 */
import { isWire, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { basePlanes } from "./document";
import type { Feature, ThreeDDocument } from "./types";

/** Whether an op graph is a part in the SDK's call form. */
export function isPartGraph(graph: unknown): graph is OpGraph {
  const g = graph as OpGraph | null;
  return !!g && typeof g === "object" && typeof g.nodes === "object" && g.nodes !== null && g.meta?.domain === "cad";
}

const CHANNEL = /^(base|on|refs)\.(\d+)$/;

/**
 * The feature one node of a part's graph declares, its references named through `idOf` (a node's id in the document
 * the feature goes into). `source` names the part in a refusal. A `code` or `input` node is not a feature: the
 * caller reads those.
 */
export function featureOfPartNode(node: GraphNode, idOf: (nodeId: string) => string, source: string): Feature {
  const f: Record<string, unknown> = { id: idOf(node.id), name: node.label ?? node.type, type: node.type };
  const consumes: [number, string][] = [];
  const profiles: [number, string][] = [];
  let regions: unknown;
  for (const [port, v] of Object.entries(node.inputs)) {
    if (isWire(v)) {
      const target = idOf(v.wire.node);
      const ch = CHANNEL.exec(port);
      if (ch) consumes.push([Number(ch[2]) + (ch[1] === "refs" ? 1e6 : 0), target]);
      else if (/^profiles\.[1-9]\d*$/.test(port)) profiles.push([Number(port.slice(9)), target]);
      else if (port === "profile") f.profile = { sketch: target };
      else if (port === "path") f.path = { sketch: target };
      else if (port === "seed") f.seedFeature = target;
      else if (port === "plane") f.plane = { type: "datum", plane: target };
      else if (port === "basePlane") f.base = target;
      else throw new Error(`${source}: ${node.id}.${port} is a wire the 3D feature graph does not read`);
    } else if (port === "regions") regions = v;
    else if (v !== null && v !== undefined) f[port] = v;
  }
  if (profiles.length) f.profiles = profiles.sort((a, b) => a[0] - b[0]).map(([, sketch]) => ({ sketch }));
  if (regions !== undefined && f.profile) (f.profile as { regions?: unknown }).regions = regions;
  if (consumes.length) f.consumes = consumes.sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  if (node.disabled) f.suppressed = true;
  return f as unknown as Feature;
}

/**
 * The document a part's graph is, on its own: each node a feature under its own id, on the three base planes. A
 * `code` node (a part placed by its file) stays a `code` feature, which builds nothing until a host with the files
 * runs it; an `input` node is refused, as in a document's code part.
 */
export function threeDFromPartGraph(graph: OpGraph): ThreeDDocument {
  if (!isPartGraph(graph)) throw new Error('3D part: the graph is not a part in the SDK\'s call form (its meta.domain is "cad")');
  const name = typeof graph.meta?.name === "string" && graph.meta.name ? graph.meta.name : graph.id;
  const source = `the part "${name}"`;
  const features: Record<string, Feature> = {};
  for (const [key, node] of Object.entries(graph.nodes) as [string, GraphNode][]) {
    if (!node || node.id !== key) throw new Error(`${source}: the node under "${key}" has the id "${node?.id}"`);
    if (node.type === "input") throw new Error(`${source}: a part takes its values as the file's params, not graph inputs (${node.id})`);
    if (node.type === "code") {
      const { source: file, ...inputs } = node.inputs as Record<string, unknown>;
      if (typeof file !== "string") throw new Error(`${source}: code node ${node.id} names no source`);
      const literal = Object.fromEntries(Object.entries(inputs).filter(([, v]) => !isWire(v)));
      features[key] = { id: key, name: node.label ?? file, type: "code", source: file, ...(Object.keys(literal).length ? { inputs: literal } : {}) } as unknown as Feature;
      continue;
    }
    features[key] = featureOfPartNode(node, (id) => id, source);
  }
  return {
    id: graph.id,
    name,
    units: "mm",
    planes: basePlanes(),
    features,
    parameters: {},
    bodyMeta: {},
    ...(graph.meta?.assembly === true ? { isAssembly: true } : {}),
  } as ThreeDDocument;
}
