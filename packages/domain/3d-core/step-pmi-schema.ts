/**
 * THE AP242 ENTITIES OF SEMANTIC PMI, DECODED (docs/engineering.md § PMI in STEP): each entity by the attribute names
 * ISO 10303-242 gives it, so a simple instance and the complex instance of the same types read the same; and the
 * supplemental geometry PMI names (points, lines, circles), in millimetres. What `./step-pmi.ts` reads and writes and
 * `./step-pmi-graph.ts` compares.
 *
 * Pure: no kernel.
 */
import type { Vec3 } from "./kernel/geom";
import type { StepEntity, StepModel, StepValue } from "./step-pmi";

/** Supertype and own attribute names of the AP242 entity types the semantic PMI uses. */
const SCHEMA: Record<string, [string | null, string[]]> = {
  SHAPE_ASPECT: [null, ["name", "description", "of_shape", "product_definitional"]],
  COMPOSITE_SHAPE_ASPECT: ["SHAPE_ASPECT", []],
  COMPOSITE_GROUP_SHAPE_ASPECT: ["COMPOSITE_SHAPE_ASPECT", []],
  COMPOSITE_UNIT_SHAPE_ASPECT: ["COMPOSITE_SHAPE_ASPECT", []],
  CONTINUOUS_SHAPE_ASPECT: ["COMPOSITE_SHAPE_ASPECT", []],
  ALL_AROUND_SHAPE_ASPECT: ["CONTINUOUS_SHAPE_ASPECT", []],
  BETWEEN_SHAPE_ASPECT: ["CONTINUOUS_SHAPE_ASPECT", []],
  DERIVED_SHAPE_ASPECT: ["SHAPE_ASPECT", []],
  CENTRE_OF_SYMMETRY: ["DERIVED_SHAPE_ASPECT", []],
  APEX: ["DERIVED_SHAPE_ASPECT", []],
  GEOMETRIC_ALIGNMENT: ["DERIVED_SHAPE_ASPECT", []],
  PERPENDICULAR_TO: ["DERIVED_SHAPE_ASPECT", []],
  EXTENSION: ["DERIVED_SHAPE_ASPECT", []],
  TANGENT: ["DERIVED_SHAPE_ASPECT", []],
  PARALLEL_OFFSET: ["DERIVED_SHAPE_ASPECT", ["offset"]],
  DATUM_FEATURE: ["SHAPE_ASPECT", []],
  DATUM: ["SHAPE_ASPECT", ["identification"]],
  DATUM_TARGET: ["SHAPE_ASPECT", ["target_id"]],
  PLACED_DATUM_TARGET_FEATURE: ["DATUM_TARGET", []],
  DATUM_SYSTEM: ["SHAPE_ASPECT", ["constituents"]],
  GENERAL_DATUM_REFERENCE: ["SHAPE_ASPECT", ["base", "modifiers"]],
  DATUM_REFERENCE_COMPARTMENT: ["GENERAL_DATUM_REFERENCE", []],
  DATUM_REFERENCE_ELEMENT: ["GENERAL_DATUM_REFERENCE", []],
  DATUM_REFERENCE_MODIFIER_WITH_VALUE: [null, ["modifier_type", "modifier_value"]],
  TOLERANCE_ZONE: ["SHAPE_ASPECT", ["defining_tolerance", "form"]],
  TOLERANCE_ZONE_FORM: [null, ["name"]],
  TOLERANCE_ZONE_DEFINITION: [null, ["zone", "boundaries"]],
  PROJECTED_ZONE_DEFINITION: ["TOLERANCE_ZONE_DEFINITION", ["projection_end", "projected_length"]],
  RUNOUT_ZONE_DEFINITION: ["TOLERANCE_ZONE_DEFINITION", ["orientation"]],
  RUNOUT_ZONE_ORIENTATION: [null, ["angle"]],
  GEOMETRIC_TOLERANCE: [null, ["name", "description", "magnitude", "toleranced_shape_aspect"]],
  GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE: ["GEOMETRIC_TOLERANCE", ["datum_system"]],
  GEOMETRIC_TOLERANCE_WITH_MODIFIERS: ["GEOMETRIC_TOLERANCE", ["modifiers"]],
  GEOMETRIC_TOLERANCE_WITH_MAXIMUM_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_MODIFIERS", ["maximum_upper_tolerance"]],
  GEOMETRIC_TOLERANCE_WITH_DEFINED_UNIT: ["GEOMETRIC_TOLERANCE", ["unit_size"]],
  GEOMETRIC_TOLERANCE_WITH_DEFINED_AREA_UNIT: ["GEOMETRIC_TOLERANCE_WITH_DEFINED_UNIT", ["area_type", "second_unit_size"]],
  UNEQUALLY_DISPOSED_GEOMETRIC_TOLERANCE: ["GEOMETRIC_TOLERANCE", ["displacement"]],
  STRAIGHTNESS_TOLERANCE: ["GEOMETRIC_TOLERANCE", []],
  FLATNESS_TOLERANCE: ["GEOMETRIC_TOLERANCE", []],
  ROUNDNESS_TOLERANCE: ["GEOMETRIC_TOLERANCE", []],
  CYLINDRICITY_TOLERANCE: ["GEOMETRIC_TOLERANCE", []],
  LINE_PROFILE_TOLERANCE: ["GEOMETRIC_TOLERANCE", []],
  SURFACE_PROFILE_TOLERANCE: ["GEOMETRIC_TOLERANCE", []],
  POSITION_TOLERANCE: ["GEOMETRIC_TOLERANCE", []],
  ANGULARITY_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  PARALLELISM_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  PERPENDICULARITY_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  CIRCULAR_RUNOUT_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  TOTAL_RUNOUT_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  COAXIALITY_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  CONCENTRICITY_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  SYMMETRY_TOLERANCE: ["GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE", []],
  GEOMETRIC_TOLERANCE_RELATIONSHIP: [null, ["name", "description", "relating_geometric_tolerance", "related_geometric_tolerance"]],
  SHAPE_ASPECT_RELATIONSHIP: [null, ["name", "description", "relating_shape_aspect", "related_shape_aspect"]],
  SHAPE_ASPECT_DERIVING_RELATIONSHIP: ["SHAPE_ASPECT_RELATIONSHIP", []],
  FEATURE_FOR_DATUM_TARGET_RELATIONSHIP: ["SHAPE_ASPECT_RELATIONSHIP", []],
  DIMENSIONAL_LOCATION: ["SHAPE_ASPECT_RELATIONSHIP", []],
  DIRECTED_DIMENSIONAL_LOCATION: ["DIMENSIONAL_LOCATION", []],
  ANGULAR_LOCATION: ["DIMENSIONAL_LOCATION", ["angle_selection"]],
  DIMENSIONAL_LOCATION_WITH_PATH: ["DIMENSIONAL_LOCATION", ["path"]],
  DIMENSIONAL_SIZE: [null, ["applies_to", "name"]],
  ANGULAR_SIZE: ["DIMENSIONAL_SIZE", ["angle_selection"]],
  DIMENSIONAL_SIZE_WITH_PATH: ["DIMENSIONAL_SIZE", ["path"]],
  DIMENSIONAL_SIZE_WITH_DATUM_FEATURE: ["DIMENSIONAL_SIZE", []],
  COMPOUND_REPRESENTATION_ITEM: ["REPRESENTATION_ITEM", ["item_element"]],
  INTEGER_REPRESENTATION_ITEM: ["REPRESENTATION_ITEM", ["the_value"]],
  REAL_REPRESENTATION_ITEM: ["REPRESENTATION_ITEM", ["the_value"]],
  DIMENSIONAL_CHARACTERISTIC_REPRESENTATION: [null, ["dimension", "representation"]],
  PLUS_MINUS_TOLERANCE: [null, ["range", "toleranced_dimension"]],
  TOLERANCE_VALUE: [null, ["lower_bound", "upper_bound"]],
  LIMITS_AND_FITS: [null, ["form_variance", "zone_variance", "grade", "source"]],
  ITEM_IDENTIFIED_REPRESENTATION_USAGE: [null, ["name", "description", "definition", "used_representation", "identified_item"]],
  GEOMETRIC_ITEM_SPECIFIC_USAGE: ["ITEM_IDENTIFIED_REPRESENTATION_USAGE", []],
  REPRESENTATION: [null, ["name", "items", "context_of_items"]],
  SHAPE_REPRESENTATION: ["REPRESENTATION", []],
  SHAPE_DIMENSION_REPRESENTATION: ["SHAPE_REPRESENTATION", []],
  SHAPE_REPRESENTATION_WITH_PARAMETERS: ["SHAPE_REPRESENTATION", []],
  SURFACE_TEXTURE_REPRESENTATION: ["REPRESENTATION", []],
  REPRESENTATION_ITEM: [null, ["name"]],
  MEASURE_WITH_UNIT: [null, ["value_component", "unit_component"]],
  LENGTH_MEASURE_WITH_UNIT: ["MEASURE_WITH_UNIT", []],
  PLANE_ANGLE_MEASURE_WITH_UNIT: ["MEASURE_WITH_UNIT", []],
  RATIO_MEASURE_WITH_UNIT: ["MEASURE_WITH_UNIT", []],
  MEASURE_REPRESENTATION_ITEM: ["REPRESENTATION_ITEM", ["value_component", "unit_component"]],
  QUALIFIED_REPRESENTATION_ITEM: ["REPRESENTATION_ITEM", ["qualifiers"]],
  DESCRIPTIVE_REPRESENTATION_ITEM: ["REPRESENTATION_ITEM", ["description"]],
  TYPE_QUALIFIER: [null, ["name"]],
  VALUE_FORMAT_TYPE_QUALIFIER: [null, ["format_type"]],
  PROPERTY_DEFINITION: [null, ["name", "description", "definition"]],
  PROPERTY_DEFINITION_REPRESENTATION: [null, ["definition", "used_representation"]],
  GENERAL_PROPERTY: [null, ["id", "name", "description"]],
  GENERAL_PROPERTY_ASSOCIATION: [null, ["name", "description", "base_definition", "derived_definition"]],
  SHAPE_DEFINITION_REPRESENTATION: ["PROPERTY_DEFINITION_REPRESENTATION", []],
  AXIS2_PLACEMENT_3D: ["REPRESENTATION_ITEM", ["location", "axis", "ref_direction"]],
  CARTESIAN_POINT: ["REPRESENTATION_ITEM", ["coordinates"]],
  DIRECTION: ["REPRESENTATION_ITEM", ["direction_ratios"]],
};

/** Every attribute name of a simple instance of `type`: its supertypes' first. */
export function attributesOf(type: string): string[] | undefined {
  // SUBTYPE OF (datum_feature, dimensional_size): the shape aspect's attributes, then the size's (its applies_to is itself).
  if (type === "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE") return ["name", "description", "of_shape", "product_definitional", "applies_to", "size_name"];
  const s = SCHEMA[type];
  if (!s) return undefined;
  return [...(s[0] ? (attributesOf(s[0]) ?? []) : []), ...s[1]];
}

/** Whether `type` is `of` or one of its subtypes. */
export function isA(type: string, of: string): boolean {
  // SUBTYPE OF (datum_feature, dimensional_size): a size that is a datum feature is a shape aspect too.
  if (type === "DIMENSIONAL_SIZE_WITH_DATUM_FEATURE" && (of === "DATUM_FEATURE" || of === "SHAPE_ASPECT")) return true;
  for (let t: string | null = type; t; t = SCHEMA[t]?.[0] ?? null) if (t === of) return true;
  return false;
}

/** An entity decoded: its type names (sorted) and its attributes by name. A type the table does not know keeps its parameters by position. */
export interface PmiRecord {
  id: number;
  types: string[];
  attrs: Record<string, StepValue>;
}

export function decode(e: StepEntity): PmiRecord {
  const attrs: Record<string, StepValue> = {};
  const put = (names: string[] | undefined, args: StepValue[], type: string) =>
    args.forEach((v, i) => {
      attrs[names?.[i] ?? `${type}.${i}`] = v;
    });
  if (e.parts.length === 1) put(attributesOf(e.parts[0]!.type), e.parts[0]!.args, e.parts[0]!.type);
  else for (const p of e.parts) put(SCHEMA[p.type]?.[1] ?? (p.args.length ? undefined : []), p.args, p.type);
  return { id: e.id, types: e.parts.map((p) => p.type).sort(), attrs };
}

export const is = (r: PmiRecord, of: string) => r.types.some((t) => isA(t, of));


/**
 * Supplemental geometry as shapes in millimetres: a point, a line segment (a TRIMMED_CURVE of a LINE, by its ends), a
 * circle or an arc of one, a set or a chain of them. Undefined for anything else.
 */
export type Shape = { kind: "point"; at: Vec3 } | { kind: "line"; from: Vec3; to: Vec3 } | { kind: "circle"; center: Vec3; normal: Vec3; radius: number; from?: Vec3; to?: Vec3 } | { kind: "curves"; of: Shape[] } | { kind: "axes"; origin: Vec3; axis: Vec3; refDirection: Vec3 };

export function supplementalShapes(E: Map<number, StepEntity>, mm: number): (id: number) => Shape | undefined {
  const only = (id: number | undefined, t: string) => (id === undefined ? undefined : E.get(id)?.parts.find((p) => p.type === t)?.args);
  const point = (id: number | undefined): Vec3 | undefined => {
    const a = only(id, "CARTESIAN_POINT")?.[1];
    return Array.isArray(a) ? ([0, 1, 2].map((i) => (typeof a[i] === "number" ? (a[i] as number) * mm : 0)) as Vec3) : undefined;
  };
  const direction = (id: number | undefined): Vec3 | undefined => {
    const a = only(id, "DIRECTION")?.[1];
    if (!Array.isArray(a)) return undefined;
    const v = [0, 1, 2].map((i) => (typeof a[i] === "number" ? (a[i] as number) : 0)) as Vec3;
    const l = Math.hypot(...v) || 1;
    return v.map((x) => x / l) as Vec3;
  };
  const axes = (id: number | undefined) => {
    const a = only(id, "AXIS2_PLACEMENT_3D");
    if (!a) return undefined;
    const origin = point(refOf(a[1]));
    if (!origin) return undefined;
    return { origin, axis: direction(refOf(a[2])) ?? ([0, 0, 1] as Vec3), refDirection: direction(refOf(a[3])) ?? ([1, 0, 0] as Vec3) };
  };
  const shape = (id: number, depth = 0): Shape | undefined => {
    const e = E.get(id);
    if (!e || depth > 6) return undefined;
    const t = e.parts.length === 1 ? e.parts[0]!.type : "";
    const a = e.parts[0]!.args;
    if (t === "CARTESIAN_POINT") return { kind: "point", at: point(id)! };
    if (t === "AXIS2_PLACEMENT_3D") {
      const x = axes(id);
      return x ? { kind: "axes", ...x } : undefined;
    }
    if (t === "TRIMMED_CURVE") {
      const basis = refOf(a[1]);
      const ends = [a[2], a[3]].map((trim) => trimPoint(basis, Array.isArray(trim) ? trim : [trim ?? null]));
      const b = E.get(basis ?? -1)?.parts[0];
      if (!ends[0] || !ends[1] || !b) return undefined;
      if (b.type === "LINE") return { kind: "line", from: ends[0], to: ends[1] };
      if (b.type === "CIRCLE") {
        const c = axes(refOf(b.args[1]));
        if (!c) return undefined;
        return { kind: "circle", center: c.origin, normal: c.axis, radius: (num0(b.args[2]) ?? 0) * mm, from: ends[0], to: ends[1] };
      }
      return undefined;
    }
    if (t === "CIRCLE") {
      const c = axes(refOf(a[1]));
      return c ? { kind: "circle", center: c.origin, normal: c.axis, radius: (num0(a[2]) ?? 0) * mm } : undefined;
    }
    if (t === "GEOMETRIC_CURVE_SET" || t === "GEOMETRIC_SET") {
      const of = refList(a[1]).map((i) => shape(i, depth + 1));
      return of.every(Boolean) ? { kind: "curves", of: of as Shape[] } : undefined;
    }
    if (t === "COMPOSITE_CURVE") {
      const of = refList(a[1]).map((seg) => shape(refOf(E.get(seg)?.parts[0]?.args[2]) ?? -1, depth + 1));
      return of.every(Boolean) ? { kind: "curves", of: of as Shape[] } : undefined;
    }
    return undefined;
  };
  /** A trim's point: a CARTESIAN_POINT, else a PARAMETER_VALUE along a LINE (its vector's length per unit) or a CIRCLE (radians). */
  const trimPoint = (basis: number | undefined, trims: StepValue[]): Vec3 | undefined => {
    for (const t of trims) if (refOf(t) !== undefined && point(refOf(t))) return point(refOf(t));
    const p = trims.find((t) => t && typeof t === "object" && !Array.isArray(t) && "typed" in t && t.typed === "PARAMETER_VALUE") as { value: StepValue } | undefined;
    const u = typeof p?.value === "number" ? p.value : undefined;
    const b = E.get(basis ?? -1)?.parts[0];
    if (u === undefined || !b) return undefined;
    if (b.type === "LINE") {
      const o = point(refOf(b.args[1]));
      const vec = only(refOf(b.args[2]), "VECTOR");
      const d = direction(refOf(vec?.[1]));
      const magnitude = num0(vec?.[2]) ?? 1;
      if (!o || !d) return undefined;
      return [0, 1, 2].map((k) => o[k]! + d[k]! * u * magnitude * mm) as Vec3;
    }
    if (b.type === "CIRCLE") {
      const c = axes(refOf(b.args[1]));
      if (!c) return undefined;
      const r = (num0(b.args[2]) ?? 0) * mm;
      const y: Vec3 = [c.axis[1] * c.refDirection[2] - c.axis[2] * c.refDirection[1], c.axis[2] * c.refDirection[0] - c.axis[0] * c.refDirection[2], c.axis[0] * c.refDirection[1] - c.axis[1] * c.refDirection[0]];
      const ang = (u * Math.PI) / 180;
      return [0, 1, 2].map((k) => c.origin[k]! + r * (Math.cos(ang) * c.refDirection[k]! + Math.sin(ang) * y[k]!)) as Vec3;
    }
    return undefined;
  };
  return (id) => shape(id);
}

export const num0 = (v: StepValue | undefined): number | undefined => (typeof v === "number" ? v : v && typeof v === "object" && !Array.isArray(v) && "typed" in v && typeof v.value === "number" ? v.value : undefined);

export const refOf = (v: StepValue | undefined): number | undefined => (v && typeof v === "object" && !Array.isArray(v) && "ref" in v ? v.ref : undefined);
export const refList = (v: StepValue | undefined): number[] => (Array.isArray(v) ? v.flatMap((x) => (refOf(x) === undefined ? [] : [refOf(x)!])) : refOf(v) === undefined ? [] : [refOf(v)!]);
/** The items a usage names: one, or the members of a SET_REPRESENTATION_ITEM. */
export const itemsOf = (v: StepValue | undefined): number[] => {
  if (v && typeof v === "object" && !Array.isArray(v) && "typed" in v) return itemsOf(v.value);
  return refList(v);
};
export const str = (v: StepValue | undefined) => (typeof v === "string" ? v : "");

/**
 * Whether a property is a validation property (CAx-IF): a count or a measure a reader checks its import against
 * (`pmi validation property`, `geometric validation property`, `length of #12`), not PMI.
 */
export const isValidationProperty = (name: string) => /validation property/i.test(name) || /^[a-z ]+ of #\d+$/i.test(name);

/** Millimetres in the file's length unit: the unit of its geometry's context. */
export function fileMillimetres(model: StepModel): number {
  const ctx = model.parts.find((p) => p.context !== undefined)?.context;
  const units = ctx === undefined ? [] : (model.entities.get(ctx)?.parts.find((p) => p.type === "GLOBAL_UNIT_ASSIGNED_CONTEXT")?.args[0] ?? []);
  for (const u of Array.isArray(units) ? units : []) {
    const s = model.unitScale.get(refOf(u) ?? -1);
    if (s !== undefined) return s;
  }
  return 1;
}
