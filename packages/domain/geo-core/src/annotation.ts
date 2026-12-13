/**
 * **AN ANNOTATION — a mark a PERSON made on the map.**
 *
 * ## The distinction this module is for
 *
 * An annotation is not an observation, and no annotation may ever back a layer. That is enforced by
 * the types, not by convention: a {@link GeoAnnotation} carries an `author` and no
 * `ObservationProvenance` — no source, no raw digest, no normalization version — so it structurally
 * cannot be handed to `projectLayer`, and {@link annotationsAreNotObservations} exists as a named
 * assertion for the one place a reviewer might be tempted.
 *
 * Why it matters: a drawn circle labelled "suspected transfer zone" looks exactly like a detected one
 * once both are yellow rings on a globe. The first is a hypothesis; the second is an instrument
 * reading. A system that lets an analyst's guess flow into a layer, get aggregated, get exported, and
 * come back as data is a system that manufactures evidence. The way to stop that is for the guess to
 * be a different type all the way down.
 *
 * An annotation that SHOULD become data has a path: a person's report is a legitimate
 * `kind: "human"` source (`source.ts`), with its own stream, its own licence and observations graded
 * `estimated`. That conversion is deliberate, auditable, and somebody's name is on it — which is
 * exactly the difference.
 */

import type { GeoEntityRef } from "./entity.js";
import type { BoundingBox, GeoPoint, LinearRing } from "./wgs84.js";
import { assertGeoPoint, assertRing, bboxOf } from "./wgs84.js";

/** What shape the mark is. Deliberately the small set a person can draw with a pointer. */
export type AnnotationGeometry =
  | { readonly kind: "point"; readonly point: GeoPoint }
  | { readonly kind: "line"; readonly points: readonly GeoPoint[] }
  | { readonly kind: "polygon"; readonly ring: LinearRing }
  | { readonly kind: "circle"; readonly center: GeoPoint; readonly radiusM: number }
  /** A mark with no extent — a label pinned at a place. */
  | { readonly kind: "label"; readonly point: GeoPoint };

/** THROW unless the geometry is well-formed. */
export function assertAnnotationGeometry(g: AnnotationGeometry): void {
  switch (g.kind) {
    case "point":
    case "label":
      assertGeoPoint(g.point, `${g.kind} geometry`);
      return;
    case "line":
      if (g.points.length < 2) throw new Error(`line geometry: needs at least 2 points, got ${g.points.length}`);
      for (const p of g.points) assertGeoPoint(p, "line vertex");
      return;
    case "polygon":
      assertRing(g.ring, "annotation ring");
      return;
    case "circle":
      assertGeoPoint(g.center, "circle center");
      if (!(g.radiusM > 0)) throw new Error(`circle geometry: radiusM must be > 0 (got ${g.radiusM})`);
      return;
  }
}

/**
 * A USER MARK.
 *
 * `author` is required and is an account principal or an agent id — whoever is answerable for the
 * claim. An annotation with no author is an anonymous assertion on a shared map, which is the exact
 * artefact that later gets mistaken for data.
 */
export interface GeoAnnotation {
  readonly id: string;
  /** Who made this mark. Required. */
  readonly author: string;
  readonly createdAt: number;
  readonly updatedAt?: number;
  readonly geometry: AnnotationGeometry;
  /** What the author wrote. */
  readonly text?: string;
  readonly tags: readonly string[];
  /** The entity this mark is ABOUT, when it is about one. Still not an observation of it. */
  readonly about?: GeoEntityRef;
  /**
   * Whether this mark is a QUESTION or an ASSERTION. Not decoration: a "suspected" mark rendered
   * identically to a confident one is the conflation this module exists to prevent, and a renderer
   * cannot distinguish them without being told.
   */
  readonly confidence: "asserted" | "suspected" | "question";
}

/** The extent of an annotation, for hit-testing and for fitting a view to it. */
export function annotationBounds(a: GeoAnnotation): BoundingBox {
  assertAnnotationGeometry(a.geometry);
  const g = a.geometry;
  switch (g.kind) {
    case "point":
    case "label":
      return bboxOf([g.point]);
    case "line":
      return bboxOf(g.points);
    case "polygon":
      return bboxOf([...g.ring]);
    case "circle": {
      // A degree of latitude is ~111.32 km everywhere; longitude shrinks with cos(lat).
      const dLat = g.radiusM / 111320;
      const lonScale = Math.max(Math.cos((g.center.lat * Math.PI) / 180), 1e-6);
      const dLon = g.radiusM / (111320 * lonScale);
      return {
        west: g.center.lon - dLon,
        east: g.center.lon + dLon,
        south: Math.max(-90, g.center.lat - dLat),
        north: Math.min(90, g.center.lat + dLat),
      };
    }
  }
}

/**
 * A NAMED ASSERTION, not a runtime check.
 *
 * `GeoAnnotation` has no `provenance` field, so passing one where a `GeoObservation` is expected does
 * not compile. This function exists so that a reviewer looking for "what stops an annotation becoming
 * data" finds a definite answer with a definite name, and so that a future field addition that would
 * break it fails a test rather than a code review.
 */
export function annotationsAreNotObservations(a: GeoAnnotation): true {
  if ("provenance" in (a as object)) {
    throw new Error(
      `annotation ${a.id} carries a "provenance" field — an annotation is a person's mark and must never ` +
        `be mistakable for an instrument reading. Publish it as a "human" source instead.`,
    );
  }
  return true;
}

/** Annotations by an author, newest first. */
export function annotationsBy(author: string, all: readonly GeoAnnotation[]): GeoAnnotation[] {
  return all
    .filter((a) => a.author === author)
    .sort((x, y) => (y.updatedAt ?? y.createdAt) - (x.updatedAt ?? x.createdAt));
}

/** Annotations carrying every one of these tags. */
export function annotationsTagged(tags: readonly string[], all: readonly GeoAnnotation[]): GeoAnnotation[] {
  return all.filter((a) => tags.every((t) => a.tags.includes(t)));
}
