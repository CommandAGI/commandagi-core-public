/**
 * Mechanical standard-part metadata embedded in ordinary 3D documents (`.3d.tsx`).
 *
 * Geometry remains the normal feature graph. This identity rides beside it so an inserted public-library
 * part keeps its standard designation, mating interfaces, provenance, and BOM identity after feature ids
 * and parameter names are namespaced into the host document.
 */
import type { Id } from "./ids";
import type { ThreeDDocument } from "./types";

export interface MechanicalStandardReference {
  organization: string;
  number: string;
  edition?: string;
  title?: string;
  url?: string;
}

export interface MechanicalPartInterface {
  id: string;
  kind: "axis" | "seat" | "thread" | "bore" | "grip" | "pitch" | "envelope";
  originMm: [number, number, number];
  axis?: [number, number, number];
  designation?: string;
  diameterMm?: number;
  attributes: Record<string, string | number | boolean | null>;
}

export interface MechanicalStandardPartIdentity {
  schema: "commandagi.mechanical-standard-part/v1";
  id: string;
  catalogId: "commandagi-public-standard-parts";
  catalogVersion: string;
  owner: "org-commandagi";
  visibility: "public";
  group: string;
  family: string;
  name: string;
  designation: string;
  designationTemplate?: string;
  description?: string;
  standards: MechanicalStandardReference[];
  representation: "simplified" | "nominal" | "manufacturing";
  conformance: "reference-only";
  unit: "mm";
  parameters: Record<string, string | number | boolean | null>;
  /** Standard-part parameter key -> parameter name in the owning document. */
  documentParameters: Record<string, string>;
  interfaces: MechanicalPartInterface[];
  material?: string;
  grade?: string;
  finish?: string;
  sourcePath: string;
  provenance: {
    publisher: "CommandAGI";
    generatedBy: string;
    license: string;
    notice: string;
  };
  approvedManufacturerPartIds: string[];
  attributes: Record<string, string | number | boolean | null>;
}

/**
 * Carry a sub-document's standard-part roots into a host after feature ids and parameter names change.
 * Pure and deliberately independent of the library UI.
 */
export function mergeStandardPartIdentities(
  host: ThreeDDocument,
  subdoc: ThreeDDocument,
  featureIds: Record<Id, Id>,
  parameterNames: Record<string, string>,
): ThreeDDocument {
  if (!subdoc.standardParts || Object.keys(subdoc.standardParts).length === 0) return host;
  const standardParts = { ...(host.standardParts ?? {}) };
  for (const [sourceRoot, identity] of Object.entries(subdoc.standardParts)) {
    const root = featureIds[sourceRoot];
    if (!root) continue;
    standardParts[root] = {
      ...identity,
      documentParameters: Object.fromEntries(
        Object.entries(identity.documentParameters ?? {}).map(([key, name]) => [
          key,
          parameterNames[name] ?? name,
        ]),
      ),
    };
  }
  return { ...host, standardParts };
}

/** A standard part's designation with its document's parameter values in place of its `{name}` holes. */
export function standardDesignation(id: MechanicalStandardPartIdentity, doc: ThreeDDocument): string {
  if (!id.designationTemplate) return id.designation;
  return id.designationTemplate.replace(/\{(\w+)\}/g, (hole, key: string) => {
    const param = id.documentParameters?.[key];
    const value = param ? doc.parameters?.[param]?.value : undefined;
    return value === undefined ? String(id.parameters?.[key] ?? hole) : String(value);
  });
}
