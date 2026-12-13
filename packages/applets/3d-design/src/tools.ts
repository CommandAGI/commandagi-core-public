/**
 * THE APP'S OWN AGENT INTERFACE — the tools this app offers an agent, owned by the app.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically. Before this file
 * the platform had two mechanisms for the same sentence: a declarative one for strangers, and a
 * 12.5k-line catalog inside the api Worker for our own applets. There is one now.
 *
 * The DECLARATION moved; the I/O did not. Each verb's handler still runs in the api Worker, because
 * it needs the Worker's env, its Drive bytes and its per-request auth — none of which is portable.
 * So the split is deliberate: the app says what it offers, the Worker performs it. See the splice
 * site in `deployments/platform/cloudflare/api-worker/src/routes/mcp.ts`.
 *
 * The parametric feature tree plus the dynamics/measurement verbs: an agent edits a 3D document in code (`.3d.tsx`) by
 * naming features and parameters, which is the model this package owns.
 *
 * `generate_3d_model` is deliberately NOT here. It is the platform's generative-model router (gen3d
 * → fal.ai) writing a NEW Drive file; it happens to produce something this editor can open, which
 * is not the same as being this editor's verb.
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * Adding a feature is one tool per feature type, `threed_add_<type>`, made from the operation that
 * declares it (`./operations.ts`, docs/operations-and-tools.md): its schema is the feature's fields as
 * `@commandagi/3d-core/types` declares them, which are the attributes the SDK's element takes. The
 * tools below are the document's other verbs; `as const` gives their literal types, and
 * `@commandagi/apps-registry` types the array at the composition site. `action` travels with each tool
 * for the same reason its schema does: a verb's permission is part of what the verb IS, and a
 * parallel map keyed by name is a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { THREED_AGENT, THREED_OPERATIONS, threeDEditorAgent } from "./operations";
import { THREED_EDITOR_OPERATIONS } from "./editor-operations";

/** How a measurement names a body, or one face, edge or vertex of it. */
const ENTITY = {
  type: "object",
  description: "A body, or one face, edge or vertex of it",
  properties: {
    body: { type: "string", description: "The body's id in the build (the feature that made it, or a placed part's id)" },
    kind: { type: "string", enum: ["body", "face", "edge", "vertex"] },
    index: { type: "integer", minimum: 0, description: "Which face, edge or vertex of the body (not for kind body)" },
  },
  required: ["body", "kind"],
  additionalProperties: false,
} as const;

const DOCUMENT_TOOLS = [
  {
    name: "threed_import_blend",
    action: "configure",
    description:
      "Import a supported Blender file from Drive into a NEW editable 3D document in code (.3d.tsx). Uses the authorized sandboxed evaluator and preserves separate source meshes and native modifier nodes. Unsupported units, attributes or modifiers refuse; the original file is unchanged. Returns the new file and explicit omission warnings.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the source .blend file" },
        name: { type: "string", description: "Name for the new .3d.tsx file" },
        path: { type: "string", description: "Destination folder path on your Drive" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_export_sketch",
    action: "configure",
    description:
      "Export one sketch of a .3d.tsx part as a 2D CAD file saved to your Drive. " +
      'format "dxf" (default) writes DXF R2000 with each segment as its exact entity — LINE, CIRCLE, ARC, ELLIPSE, SPLINE — on PROFILE / CONSTRUCTION / PROJECTED layers; add curves:"polyline" for laser cutters and CAM that cannot read splines or ellipses (arcs stay exact as bulges; ellipses and splines are sampled, and reported as approximations). ' +
      'format "svg" writes the sketch as a drawing in millimetres, with constraint glyphs and dimensions. ' +
      "Constraints and dimensions do not travel in DXF (it has no constraint model) — the result says so. " +
      "`sketchId` is the sketch FEATURE id (threed_list_features); it may be omitted when the part has exactly one sketch. Returns the new file, the segment count and everything that could not be exported. The .3d.tsx is not modified.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        sketchId: {
          type: "string",
          description: "The sketch feature's id. Optional when the part has exactly one sketch.",
        },
        format: {
          type: "string",
          enum: ["dxf", "svg"],
          description: "Output format (default dxf)",
        },
        curves: {
          type: "string",
          enum: ["exact", "polyline"],
          description: "DXF only: exact entities (default) or LWPOLYLINE everywhere",
        },
        name: { type: "string", description: "Name for the new file (extension added)" },
        path: { type: "string", description: "Destination folder path on your Drive" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_list_features",
    action: "view",
    description:
      "List the parametric feature graph of a .3d.tsx 3D part (its features in a topological reading order, plus parameters). Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .3d.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_update_feature",
    action: "configure",
    description:
      "Merge a partial patch into an existing feature of a .3d.tsx part (e.g. change an extrude distance or a fillet radius). " +
      "NO geometry is rebuilt server-side — only the feature graph is edited; the 3D kernel rebuilds on open.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        featureId: {
          type: "string",
          description: "Id of the feature to update (see threed_list_features)",
        },
        patch: {
          type: "object",
          description: "Fields to merge into the feature",
          additionalProperties: true,
        },
      },
      required: ["fileId", "featureId", "patch"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_remove_feature",
    action: "configure",
    description:
      "Remove a feature from a .3d.tsx part's timeline by id. NO geometry is rebuilt server-side; the kernel rebuilds on open.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        featureId: {
          type: "string",
          description: "Id of the feature to remove (see threed_list_features)",
        },
      },
      required: ["fileId", "featureId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_set_parameter",
    action: "configure",
    description:
      "Set (or create) a named numeric design parameter on a .3d.tsx part (drives parametric dimensions). " +
      "NO geometry is rebuilt server-side; the kernel re-evaluates parameters on open.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        name: { type: "string", description: "Parameter name" },
        value: { type: "number", description: "Parameter value" },
        unit: { type: "string", description: "Optional unit label" },
        comment: { type: "string", description: "Optional comment" },
      },
      required: ["fileId", "name", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_drawing",
    action: "configure",
    description:
      "Draw an engineering drawing sheet of a .3d.tsx part and save it to your Drive as SVG (default), DXF or PDF. " +
      "The sheet is a <sheet id size scale projection views> element of the part: standard views (front, top, right, left, bottom, back, iso) projected from the rebuilt geometry with hidden edges dashed, the overall size of each view, a hole table (each hole tagged, located from the view's lower left corner, and called out from its hole feature: count, diameter, tolerance, THRU or depth, counterbore or countersink, FAR SIDE, and the standard size it names, e.g. \"M4 normal fit\"), edge breaks as a note, the part's own dimensions (its annotations on the shown bodies), and a title block read from the part's engineering data (part number, material, finish, mass). " +
      "The sheet holds no number of the model: it is drawn from this rebuild, so it follows the part. A part that does not rebuild draws no sheet. " +
      "Returns the new file, every dimension with its measured value, the title block's fields and any warning (views that do not fit the sheet, a dimension that lies in no view). The .3d.tsx is not modified. Nobody has checked the drawing: its \"checked by\" is empty unless the sheet says who.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        sheet: { type: "string", description: "The sheet's id. Optional: the part's first sheet." },
        format: { type: "string", enum: ["svg", "dxf", "pdf"], description: "Output format (default svg)" },
        name: { type: "string", description: "Name of the new file (default: the part's name and the sheet's id)" },
        path: { type: "string", description: "Drive folder to save in (default: the Drive's root)" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_bom",
    action: "view",
    description:
      "The bill of materials of a .3d.tsx part or assembly, from the HEADLESS OCC kernel: one line per part with its engineering data (part number, standard designation, material grade, process, finish, vendor and vendor part number, unit cost with its currency, source and date) and its mass in grams (the exact volume × the density of its engineering material; empty when the part declares no material). " +
      "Identical parts are one line with a quantity. An assembly's placed files are read from the Drive, as the interference check reads them: each placed 3D document is the lines of its own parts, and a file that was not found is a line with its name. Returns the lines and the same table as CSV. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .3d.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_measure",
    action: "view",
    description:
      "Exact geometry measurement of a .3d.tsx part or assembly from the HEADLESS OCC kernel — the true rebuilt geometry, not the parametric estimate. " +
      "With no `measures`: the bounding box and volume of the whole build. " +
      "With `measures`: each one measured on ONE build, in order (distance and closest points between two entities, the angle between two faces, a radius); an entity is a body, or a face, edge or vertex of a body by its index in the build (threed_interference lists the bodies). " +
      "A build in which a feature failed has no measurement: the answer is an error with `failures`, the list of what failed. Read-only. Requires the 3d-design-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        measures: {
          type: "array",
          minItems: 1,
          maxItems: 2000,
          description: "What to measure, each on the same build",
          items: {
            type: "object",
            properties: {
              quantity: { type: "string", enum: ["distance", "angle", "radius", "closest"], description: "distance (mm) and closest (the nearest point of each) take a and b; angle (rad) takes two faces; radius (mm) takes a" },
              a: ENTITY,
              b: ENTITY,
            },
            required: ["quantity", "a"],
            additionalProperties: false,
          },
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_interference",
    action: "view",
    description:
      "Interference and clearance between the bodies of a .3d.tsx part or assembly, from the HEADLESS OCC kernel: every pair of bodies, in one build. " +
      "`clashes`: pairs that occupy the same space, with the shared volume (mm3) and its box. " +
      "`engagements`: pairs whose shared volume all lies in a declared thread (a screw in a tapped hole: a `thread` feature on the hole or on the screw says so; without it the same overlap is a clash). " +
      "`close`: with `clearance`, pairs that share no volume and are nearer than it, with the distance and the nearest points (distance 0: they touch). " +
      "Each body is named by its part (`bodies` lists id, name and volume). An assembly's placed files are read beside it. " +
      "A build in which a feature failed has no report: the answer is an error with `failures`. Read-only. Requires the 3d-design-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        clearance: { type: "number", minimum: 0, description: "Also report pairs nearer than this (mm)" },
        bodies: { type: "array", items: { type: "string" }, description: "Compare only these bodies: each by its id in the code, its name, its part number or the rebuild's id. Omit for every body" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_check",
    action: "view",
    description:
      "Run the checks a .3d.tsx part or assembly declares (`<check kind=… />`: interference, clearance, holes, fasteners, edges, symmetry, printability and mill (judged by the process limits of the device definition the check names, `options={{ device }}`, read beside the file), or a registered kind) on one build of the HEADLESS OCC kernel. " +
      "Each finding names its check, its rule, its severity, the body (id, name, part number), its world location and its location in the body's own frame. " +
      "The document's `<accept>` (bounded regions with a reason) and `<permitted>` entries are applied: a covered finding stays in the list with `suppressedBy` or `permittedBy` and severity `suppressed` (its own in `coveredSeverity`). " +
      "Each check has a status (passed, warned, failed, or skipped with its reason: never passed when it did not run) and `limits`, what it does not catch. `problems` counts standing errors and skipped checks. " +
      "A document that declares no check gets the interference check (and the fastener check when it places `<fastener>` stacks). A build in which a feature failed has no report: the answer is an error with `failures`. Read-only. Requires the 3d-design-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        only: { type: "array", items: { type: "string" }, minItems: 1, description: "Run only these checks (their ids); the others are not measured. Omit for every check" },
        raw: { type: "boolean", description: "Also list the clashes the document's accepts and permits hide (`raw`): what the design accepts, at the severity it would have. The verdict does not change" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_dfm",
    action: "view",
    description:
      "Can this machine make this part: the manufacturability checks of a .3d.tsx part on one build of the HEADLESS OCC kernel, judged by a device's declared process limits (its definition's process.print or process.mill, each number with its source). " +
      "print (FDM): build volume, a closed surface, overhangs flatter than the slicing profile's support threshold (each with its area and reach), bridges (only where the device declares a measured max_bridge_mm), walls under min_wall_mm, vertical holes under min_hole_mm. " +
      "mill (3-axis from +Z): travel, a closed surface, faces the tool cannot reach from +Z, inside corners tighter than the smallest tool's radius, the deepest floor in tool diameters, walls under min_wall_mm. " +
      "Each finding is pass, fail or unknown (a limit the device does not declare, no tool named: never pass) with its value, its limit, and where: the body, the B-rep face indices the editor paints, and a point. The verdict is fail when any finding fails, else unknown when any is unknown, else pass. " +
      "The part is checked as it stands in the model: Z is the build or spindle axis. A build in which a feature failed has no report: the answer is an error with `failures`. Read-only. Requires the 3d-design-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        process: { type: "string", enum: ["print", "mill"], description: "print (FDM) or mill (3-axis, from +Z)" },
        device: { type: "string", description: "The device definition whose process limits judge the part: a path relative to the part's folder, or an address (cloud://home/user-commandagi/global/devices/creality-ender3-v3-se/definition.tsx, cloud://home/user-commandagi/global/devices/cnc-3018-montaj/definition.tsx)" },
        limits: { type: "object", description: "Process limits over the device's, key by key (overhang_deg, min_wall_mm, max_bridge_mm, travel_mm …). Without a device these are the limits" },
        tools: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, minItems: 1, description: "mill: the setup's tool diameters (mm); the smallest makes the corners. Without one, the corner and depth checks are unknown" },
        setups: { type: "array", items: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, minItems: 1, description: "mill: the setups, each its spindle axis in the part's frame, in the order they are cut ([[0, 0, 1], [0, 0, -1]]: top, then flip). Default: the fewest of the part's six sides that reach every face" },
        stockTopZ: { type: "number", description: "mill: the stock's top (mm, model Z). Default: the part's top" },
        bodies: { type: "array", items: { type: "string" }, description: "Check only these bodies (ids). Omit for every body" },
        faces: { type: "boolean", description: "Also return `tessellation`: each checked body's triangles with its `faceGroups` (the span of `indices` of each B-rep face, by face index), so a finding's `faces` can be painted on the part without a kernel" },
      },
      required: ["fileId", "process"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_export",
    action: "configure",
    description:
      "Export a .3d.tsx part or assembly as exact CAD interchange (STEP or IGES) or as a mesh a slicer reads (STL or 3MF), built by the HEADLESS OCC kernel and saved beside it. " +
      "A STEP file names its parts: each body is a product of its part's name, and an assembly is a product whose components they are. " +
      "STL and 3MF are the kernel's tessellation at `deflection` (chord tolerance, mm; default 0.05), as the part stands in the model (mm): STL holds every body's triangles in one mesh, 3MF keeps each body a named object. " +
      "quad is a quad mesh made from the exact B-rep by Gmsh's quasi-structured quad mesher in the fea kernel: an OBJ (quads, one group a CAD face) and a GLB (the same mesh as triangles, one node a CAD face) beside the part, and the mesh's numbers (quadShare, singularities, scaledJacobian, closed, volumeError against the B-rep). `quadMode` quad gives every element a quad; quad-dominant leaves a triangle where a quad does not fit. `edgeSize` (mm) or `density` (edges along the part's diagonal, default 40) sets the size. " +
      "A build in which a feature failed is NOT exported: the answer is an error with `failures`, the list of what failed, and no file is written. The .3d.tsx is not modified. Requires the 3d-design-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        format: { type: "string", enum: ["step", "iges", "stl", "3mf", "quad"], description: "Output format (default step)" },
        deflection: { type: "number", exclusiveMinimum: 0, description: "stl and 3mf: the chord tolerance of the tessellation, mm (default 0.05)" },
        quadMode: { type: "string", enum: ["quad", "quad-dominant"], description: "quad: every element a quad (default); quad-dominant: a triangle where a quad does not fit" },
        edgeSize: { type: "number", exclusiveMinimum: 0, description: "quad: the target edge length, mm. Give this or density" },
        density: { type: "number", exclusiveMinimum: 0, description: "quad: edges along the part's bounding-box diagonal (default 40). Give this or edgeSize" },
        bodies: { type: "array", items: { type: "string" }, description: "Export only these bodies: each by its id in the code, its name, its part number or the rebuild's id. Omit for the whole document" },
        name: { type: "string", description: "Name for the new file (extension added)" },
        path: { type: "string", description: "Destination folder path on your Drive" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_scene_constraints",
    action: "configure",
    description:
      "Inspect authored scene targets, capture an exact reference, set a complete bounded sceneConstraints spec, or solve it through the shared geometry evaluator. Supports same-part mesh vertices/edges/triangles, datum-based sketch points/lines, datums and whole planar route anchors. Generated B-rep identities and linked-part geometry are unsupported. Set validates without solving; solve saves only when every relation passes and the source revision is unchanged.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string" },
        operation: { type: "string", enum: ["inspect", "capture", "set", "solve"] },
        sourceId: { type: "string", description: "Feature id or plane:<datum id> from inspect" },
        targetKey: { type: "string", description: "Exact lightweight target key from inspect" },
        spec: {
          type: ["object", "null"],
          description:
            "Complete version1 spec: variables[{featureId,field,min,max}], constraints[{id,kind,a,b,value?,tolerance}]. Use capture refs; null removes the spec.",
        },
      },
      required: ["fileId", "operation"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_optimize",
    action: "configure",
    description:
      "Run the .3d.tsx document's parametric optimization spec HEADLESS (real OCC rebuild loop): tunes the declared feature-field parameters to satisfy the declared objectives (volume/mass/bbox/area/expression). Writes the tuned part back. Requires the document to carry an `optimization` spec + the 3d-design-eval service.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .3d.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_simulate",
    action: "configure",
    description:
      "Launch a .3d.tsx design as a running physics SIMULATION — headless, no browser needed. A simulation IS the design with a different set of solver families live (Studio → Dynamics): assembly constraints hold while editing, collision and the rest switch on at simulation. The document is rebuilt with the same OCC kernel and compiled by the same code the editor's Launch button uses, so the sim is what a user would have launched. Returns the sim thread to watch. Fails with nothing_to_simulate if the document rebuilds to zero bodies.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file to simulate" },
        phase: {
          type: "string",
          enum: ["edit", "animation", "simulation"],
          description:
            "Which solver families run. Default `simulation` (everything the document authored up to that level).",
        },
        title: { type: "string", description: "Optional title for the sim thread" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_optics_measure",
    action: "view",
    description:
      "Read what the optics solver measured in a .3d.tsx: per-detector irradiance (W/m2), illuminance (lux), incident power and spot geometry, plus which RUNG of the light-transport ladder the scene resolved to. The rung is derived from scene content, never authored — 0 is closed-form free-space irradiance with occlusion (exact there, not an approximation), 1 adds sequential ray transport when the scene contains an optical element, 2 adds an in-scattered volume when it contains a participating medium. Incident power is ABSENT unless the detector declared both an area and a normal: irradiance is a property of the field and always defined, power needs an orientation nobody stated. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        detector: {
          type: "string",
          description:
            "Restrict to one detector by its feature id. Omit for every detector in the scene.",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_add_light",
    action: "configure",
    description:
      "Add a light emitter to a .3d.tsx. The SPECTRUM is authored as scalars because a spectrum is a function of frequency, not a colour: `line` with a wavelength is a laser, `blackbody` with a temperature is a lamp or a burning star, `flame` with a metal salt is a pyrotechnic. Colour is DERIVED from that — nothing is told what strontium looks like. Profile `point` is isotropic and needs no aim; `collimated` and `gaussian` are beams and require a direction.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .3d.tsx file" },
        at: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description: "World position of the emitter (mm)",
        },
        dir: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description:
            "Beam axis. Required for collimated and gaussian profiles; omit for a point source.",
        },
        powerW: { type: "number", description: "Total radiant power in watts" },
        profile: { type: "string", enum: ["point", "collimated", "gaussian"] },
        spectrumKind: { type: "string", enum: ["line", "blackbody", "flame"] },
        nm: { type: "number", description: "Vacuum wavelength in nm, for spectrumKind `line`" },
        temperatureK: {
          type: "number",
          description: "Temperature in K, for `blackbody` and optionally `flame`",
        },
        species: {
          type: "string",
          description:
            "Metal salt for `flame`: Na, Sr, Ba, Cu or K. Its emission lines set the colour.",
        },
        beamRadiusMm: { type: "number", description: "Beam radius for a collimated profile" },
        waistMm: { type: "number", description: "Beam waist w0 for a gaussian profile" },
      },
      required: ["fileId", "at", "powerW"],
      additionalProperties: false,
    },
  },
  {
    name: "threed_check_show",
    action: "view",
    description:
      "Verify a drone-fleet choreography in a .3d.tsx before it flies: certifies the minimum separation between every pair over CONTINUOUS time (not merely at waypoints — drones cross between them), plus floor, ceiling, geofence and the speed and acceleration limits. Returns every violation with the pair, the time and the distance. A show that cannot be certified is REPORTED AS UNCERTIFIED rather than passing quietly. This is a design and rehearsal check, not an airworthiness assessment: it models no aerodynamics and in particular no downwash, so the authored separation must carry that margin itself. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .3d.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
] as const;

/** The document verbs, then one `threed_add_<type>` per feature type. */
export const TOOLS = [
  ...DOCUMENT_TOOLS,
  ...THREED_OPERATIONS.map((op) => operationAppTool(op, THREED_AGENT)),
  ...THREED_EDITOR_OPERATIONS.map((op) => operationAppTool(op, threeDEditorAgent(op.id))),
];
