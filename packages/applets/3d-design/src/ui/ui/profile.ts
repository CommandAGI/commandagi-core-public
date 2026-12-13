/**
 * THE 3D SURFACE PROFILE — the modes and capabilities the one 3D editor exposes, as data.
 *
 * ## Why a profile names its modes instead of reading the registry
 *
 * `editorDescriptor(id).modes` already decides what the mode SWITCHER offers, and `useEditorModes`
 * seeds from it — so a `?mode=sculpt` deep link into 3D Design already resolves to `object`, because
 * `sculpt` is not a declared 3D Design mode. That is one gate, in one place, and it is not enough: a
 * store value that outlives a mode's removal, an internal `setMode` call from a ribbon button, or a
 * future descriptor edit all reach `App` without passing through the seed. So the profile carries its
 * OWN reachable-mode set and `App` re-checks every mode it renders against it. The two must agree, and
 * `profile.test.ts` asserts that against the registry rather than against this file.
 */

/** The editor-level 3D modes. `sketch` is a sub-state of Object; `sculpt`/`paint` replace the surface. */
export type ThreeDMode = "object" | "sketch" | "sculpt" | "paint";

export interface ThreeDSurfaceProfile {
  /**
   * The EDITOR/APP id this mount is. Not decoration: `useEditorModes` reads the descriptor under this
   * id for the mode vocabulary and its localized labels, so a wrong id here silently offers another
   * surface's modes.
   */
  id: "3d-design";
  /**
   * The modes this surface can actually be in — the authoritative gate inside `App`, checked on every
   * render and on every `setMode`, so no seed, store value or programmatic call can land outside it.
   */
  modes: readonly ThreeDMode[];
  /**
   * Whether ANIMATION is exposed: the shared Timeline in the bottom pane AND the armature/rig panel in
   * the right dock. One flag, because they are one capability — a rig with no timeline is a skeleton
   * you cannot pose over time, and a timeline with no rig cannot key a character.
   */
  animation: boolean;
  /** The FocusFrame `kind` badge. An axis/product name, like the nav-cube faces — not translated. */
  kind: string;
  /**
   * Whether the editor says that the code file is the source of the document (the `</>` mark or line). Absent: it
   * does. A product whose people never see the code (VibeCAD) sets false; the refusals of an edit still show.
   */
  codeSource?: boolean;
  /**
   * Whether a walk of the Matrix joins the presence rooms through the host's own doors and shows its own people chip
   * (walk/WalkTogether). Absent: it does. The Matrix app sets false: its People panel carries presence, one client a
   * page (docs/matrix/together.md); a second client would hold its own sockets and draw an empty crowd over the first.
   */
  presence?: boolean;
}

/**
 * THE 3D APP - every mode of the one 3D surface: Object and Sketch (parametric and scene modelling), Sculpt and Paint
 * (the creative half), and animation. The file decides the mode it opens in.

 */
export const DESIGN_PROFILE: ThreeDSurfaceProfile = {
  id: "3d-design",
  modes: ["object", "sketch", "sculpt", "paint"],
  animation: true,
  kind: "3D",
};
