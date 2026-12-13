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
 * The largest agent surface any applet owns: the board (`pcb_*`), the schematic (`sch_*`) and the
 * SPICE run. The worker already imports this package's package model to read and write those
 * documents.
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * The board operations (DRC, autoroute, fill zones, diff pair, tune length, the optimizers, fabricate, plot) are
 * one tool each, `pcb_<id>`, and the schematic operations (an analysis, a source's excitation, a new board, a part's
 * footprint, copper on CAD faces) one `sch_<id>` each, made from the operations that declare them (`./operations.ts`,
 * docs/operations-and-tools.md): their schemas are the engines' own options types. The tools below
 * are the circuit's other verbs; `as const` gives their literal types, and `@commandagi/apps-registry`
 * types the array at the composition site. `action` travels with each tool for the same reason its
 * schema does: a verb's permission is part of what the verb IS, and a parallel map keyed by name is
 * a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { EDA_AGENT, EDA_OPERATIONS, SHEET_AGENT, SHEET_OPERATIONS } from "./operations";
import { KICAD_LIBRARY_TOOLS } from "@commandagi/world/kicad-refs.js";

const CIRCUIT_TOOLS = [
  // KiCad's libraries by ref. Declared once for every host (`@commandagi/world/kicad-refs.js`): the local host's MCP
  // offers the same two tools with the same arguments and answers. Here the folder to copy into is a circuit's, or a
  // path of the caller's Drive.
  {
    name: "kicad_library",
    action: "view",
    description: KICAD_LIBRARY_TOOLS.find.description,
    inputSchema: { type: "object", properties: KICAD_LIBRARY_TOOLS.find.properties, required: KICAD_LIBRARY_TOOLS.find.required, additionalProperties: false },
  },
  {
    name: "kicad_library_copy",
    action: "configure",
    description: KICAD_LIBRARY_TOOLS.copy.description,
    inputSchema: {
      type: "object",
      properties: {
        ...KICAD_LIBRARY_TOOLS.copy.properties,
        fileId: { type: "string", description: "Drive id of the circuit (its schematic or its board): the copy goes in its folder" },
        into: { type: "string", description: "with no fileId, the folder of your Drive to copy into (default: its root); with one, a folder under the circuit's" },
      },
      required: KICAD_LIBRARY_TOOLS.copy.required,
      additionalProperties: false,
    },
  },
  {
    // A layout too large for the platform's Worker is a job (docs/eda-layout.md § where a layout runs): `pcb_layout`
    // answers `{ job, state }` and this follows it. The local host lays every board out in place and has no jobs.
    name: "pcb_layout_status",
    action: "configure",
    description:
      "Follow a layout job: pcb_layout answers { job, state: \"queued\" } when the board or the budget is too large to lay out in place. Ask again every pollSeconds while state is queued or running; when the job is done this answers what pcb_layout answers in place (complete, drcErrors, unrouted, score, failing, steps, best) with `written`: the board files written into the Drive (your access is checked now), or why not (a file changed since the job started is not written over). A failed job is an error that says why.",
    inputSchema: {
      type: "object",
      properties: { job: { type: "string", description: "The job id pcb_layout answered (lj_…)" } },
      required: ["job"],
      additionalProperties: false,
    },
  },
  {
    name: "eda_simulate",
    action: "view",
    description:
      "Simulate the schematic in a circuit with REAL SPICE (native ngspice) via the HEADLESS eda-eval service — operating point / DC sweep / transient / AC sweep. Returns node voltages / branch currents / sweep vectors from the same deck the browser editor runs. Read-only. Requires the eda-eval service.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" },
        analysis: {
          type: "string",
          enum: ["op", "dc", "tran", "ac"],
          description: "Analysis type (default op)",
        },
        params: {
          type: "object",
          description:
            "Per-analysis params. dc:{source,start,stop,step}; tran:{tstep,tstop,tstart?,tmax?}; ac:{variation:'dec'|'oct'|'lin',points,fstart,fstop}. Values accept SPICE/metric tokens ('1k','1u','1MEG').",
        },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "pcb_render3d",
    action: "view",
    description:
      "Render the board in a circuit to a 3D GLB preview: the board's STEP is built here, with each part's 3D model read beside the board or from the shipped KiCad library, and the 3d-design-eval / OpenCASCADE kernel meshes it to GLB — the 3D board render integrated with the ONE 3D system. The answer names each body as pcb_model3d does. Read-only. Requires the 3d-design-eval service.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "sch_netlist",
    action: "view",
    description:
      "Read the schematic netlist of a circuit. Native sheets read authored bindings and also return exact placeable part IDs, unit ranges, placements and terminal positions for editing. Attached KiCad schematics retain their import-derived netlist summary. A pin wired to nothing is listed under unconnected, not as a net of its own. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "pcb_add_track",
    action: "configure",
    description:
      "Add a copper run to the board in a circuit — a centreline of two {x,y} points (mm) given a finished width on a copper layer, optionally bound to a named net.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" },
        // THE CENTRELINE, not a start and an end. A conductor is a run of points with a width
        // applied to it; `{start, end, width, layer}` is the shape the planar extraction stack was
        // built on and it is what `scripts/checks/check-copper-representation.mjs` exists to keep out of
        // this repo — including out of the wire format, which is the surface an agent learns the
        // model from. See `EdaConductor` in `model/circuit.ts`.
        points: {
          type: "array",
          description: "The run's centreline in board mm — exactly two {x,y} points",
          minItems: 2,
          maxItems: 2,
          items: {
            type: "object",
            properties: { x: { type: "number" }, y: { type: "number" } },
            required: ["x", "y"],
            additionalProperties: false,
          },
        },
        widthMm: { type: "number", description: "Finished track width in mm (default 0.25)" },
        layer: { type: "string", description: "Copper layer (default F.Cu)" },
        net: {
          type: "string",
          description: "Net name (created if it doesn't exist; default: no net)",
        },
      },
      required: ["fileId", "points"],
      additionalProperties: false,
    },
  },
  {
    name: "pcb_add_via",
    action: "configure",
    description:
      "Add a via to the board in a circuit at an {x,y} point (mm), spanning two copper layers, optionally on a named net.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" },
        at: {
          type: "object",
          properties: { x: { type: "number" }, y: { type: "number" } },
          required: ["x", "y"],
          additionalProperties: false,
        },
        size: { type: "number", description: "Via pad diameter in mm (default 0.8)" },
        drill: { type: "number", description: "Drill diameter in mm (default 0.4)" },
        layers: {
          type: "array",
          items: { type: "string" },
          description: "The two copper layers (default [F.Cu, B.Cu])",
        },
        net: {
          type: "string",
          description: "Net name (created if it doesn't exist; default: no net)",
        },
      },
      required: ["fileId", "at"],
      additionalProperties: false,
    },
  },
  {
    name: "pcb_place_footprint",
    action: "configure",
    description:
      "Place a footprint on the board in a circuit. NOTE: not available server-side (needs the footprint library, which only loads in the browser editor) — returns an honest error.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "sch_add_wire",
    action: "configure",
    description:
      "Add schematic wiring through an ordered list of {x,y} points (mm). On a native sheet the first and last points must resolve to existing pins/junctions; intermediate bends create grid-snapped junctions and the whole operation commits only if every connection binds. Native buses are explicitly refused. Attached KiCad schematics retain wire/bus drawing semantics.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" },
        points: {
          type: "array",
          items: {
            type: "object",
            properties: { x: { type: "number" }, y: { type: "number" } },
            required: ["x", "y"],
            additionalProperties: false,
          },
          description: "≥2 points",
        },
        bus: { type: "boolean", description: "Draw a bus instead of a wire (default false)" },
      },
      required: ["fileId", "points"],
      additionalProperties: false,
    },
  },
  {
    name: "sch_place_symbol",
    action: "configure",
    description:
      "Place a declared part unit on a native schematic. Use sch_netlist to discover exact partId/unit choices and terminal positions; no library symbol or pin identity is guessed. Existing units cannot be duplicated. Attached KiCad symbol placement still requires the browser's library consumer and is refused here.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" },
        partId: {
          type: "string",
          description: "Exact part node ID from sch_netlist.placeableParts",
        },
        unit: {
          type: "integer",
          minimum: 1,
          description: "Explicit 1-based unit declared by the part",
        },
        x: {
          type: "number",
          description: "Placement x in mm; authored origin snaps to the sheet grid",
        },
        y: { type: "number", description: "Placement y in mm" },
        rotation: { type: "number", enum: [0, 90, 180, 270] },
        mirror: { type: "string", enum: ["", "x", "y"] },
      },
      required: ["fileId", "partId", "unit", "x", "y"],
      additionalProperties: false,
    },
  },
  {
    name: "eda_bind_spice_model",
    action: "configure",
    description:
      "Save explicit vendor .SUBCKT instances on one native part. Choose exact partId and pin IDs from sch_netlist; package numbers are not library terminal order. Each instance maps every library formal to an exact native pin ID. Multiple units can reuse supply pins, but all connected package pins must be covered. The complete package is validated against the separately authorized spiceLibraryFileId before any save. Unsupported cards, unconnected/missing pins, ambiguous identities and incomplete mappings refuse the entire edit. Pass instances: [] to remove the binding. Simulation must still supply a readable library; a declared binding never silently selects a curated replacement.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string" },
        partId: { type: "string" },
        spiceLibraryFileId: {
          type: "string",
          description:
            "Readable Drive library required for nonempty instances; use the same intended model library when simulating.",
        },
        instances: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                pattern: "^[A-Za-z0-9_-]+$",
                description: "Unique package-local instance name, e.g. A or B",
              },
              model: { type: "string", description: "Exact .SUBCKT name in the supplied library" },
              terminals: {
                type: "object",
                additionalProperties: { type: "string" },
                description: "Library formal name → exact native pin ID",
              },
            },
            required: ["id", "model", "terminals"],
            additionalProperties: false,
          },
        },
      },
      required: ["fileId", "partId", "instances"],
      additionalProperties: false,
    },
  },
  {
    name: "eda_simulate_board",
    action: "view",
    description:
      "Simulate the BOARD of a circuit — the circuit as laid out, not as drawn. Extracts each track's resistance and inductance and each via's inductance from the real copper and the real layer stack, cuts every net into the graph its tracks actually form, and solves that. Returns each net's schematic voltage beside its board voltage RANGE and the IR drop along its copper, so the interesting number is the DIFFERENCE. This answers a question `eda_simulate` structurally cannot: that one runs SPICE on the schematic, where every net is an equipotential by definition and no track has resistance. Needs a layer stack that states conductor thicknesses and a dielectric constant — a stack missing them is REFUSED rather than given assumed values, and any net with an unplaced part, a copper pour, or an unextractable segment is reported unspliced rather than approximated. Pass `impedanceNets` to also get supply impedance vs frequency, which is where a track's inductance and its capacitance to the plane actually show up. Shunt capacitance is wired to the plane's own net when a zone identifies it and reported unapplied otherwise — a split plane is refused rather than guessed. Coupled-line CROSSTALK is extracted and spliced: parallel runs on one layer become a four-terminal coupled inductor plus a coupling capacitance, reported under `crosstalk` with every pair that was found and NOT modelled — too far apart, or beaten by a stronger aggressor, since a segment carries at most one mutual term. Design guidance, not sign-off: no plane meshing, no discontinuity modelling at bends or pads, far-end crosstalk is exactly zero (the medium is treated as homogeneous), and there is no small-signal model for transistors or opamps (those parts are named in `unmodelled` and left out of the AC network). Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the circuit: its schematic (.sch.tsx) or its board (.pcb.tsx)" },
        referencePlaneLayer: {
          type: "string",
          description:
            "Which copper layer the return current flows in (e.g. `In1.Cu`, `B.Cu`). REQUIRED — capacitance and impedance both depend on it, so guessing would give a two-layer and a four-layer board different answers for identical tracks.",
        },
        frequencyHz: {
          type: "number",
          description:
            "Frequency the extraction is done at, and it decides TWO things rather than one. The skin effect: below ~1 MHz a track's AC resistance equals its DC resistance, and at 1 GHz copper's skin depth is 2 um against 35 um of foil. AND ADMISSIBILITY: every closed form here is quasi-static, so a run longer than a tenth of a wavelength at this frequency is REFUSED (`electrically-short`) and its whole net is reported unspliced — a lumped R/L/C is not a coarser model of a distributed line, it is a different one. A 50 mm run on FR-4 flips at ~3e8 Hz, so 1e9 refuses it while 1e8 does not. Ask at the frequency you actually care about; raising it to 1 GHz to 'be safe' silently removes long nets from the answer. Default 1e6.",
        },
        dk: {
          type: "number",
          description:
            "Dielectric constant, when the stack's laminate does not state one. Recorded as an assumption in the result rather than absorbed.",
        },
        impedanceNets: {
          type: "array",
          items: { type: "string" },
          description:
            "Also report SUPPLY IMPEDANCE across a band for these nets, schematic beside board. This is the question a DC answer structurally cannot have: a track's inductance and its capacitance to the plane are stored energy, and stored energy is invisible at DC. A name may carry a `#` suffix naming which end of the copper to probe (the `nets` list in the DC result shows them) — the impedance a part sees is at the PART'S end, and the source end has whatever impedance the source has, which on a schematic with an ideal supply is exactly zero.",
        },
        impedanceStartHz: {
          type: "number",
          description: "Bottom of the impedance sweep. Default 1e3.",
        },
        impedanceStopHz: {
          type: "number",
          description: "Top of the impedance sweep. Default 1e9.",
        },
        spiceLibraryFileId: {
          type: "string",
          description:
            "Drive id of a VENDOR SPICE LIBRARY (`.lib`, `.sub`, `.mod`) to simulate this board with. This is what makes a part nobody hand-entered simulable: a `.MODEL` card becomes the diode/BJT/MOSFET parameter set the kernel already takes, and a `.SUBCKT` is FLATTENED into the netlist with its internal nodes renamed per instance — so an opamp, a regulator, an optocoupler or a power-MOSFET module comes from the manufacturer's own file rather than from a 37-part curated table. Precedence differs by KIND because the two sources answer different questions: for a `.MODEL` the curated table WINS (its parts carry published anchors a card carries none of), and for a `.SUBCKT` the vendor's circuit wins (a curated opamp is a behavioural stand-in for exactly that circuit) — either way the substitution is named in `unsupportedParts` rather than being silent. A card naming a model level or a parameter this kernel does not implement (BSIM, LEVEL=2/3, a JFET, a parameterised subcircuit) is REFUSED under its own name and listed in `spiceLibrary.refused`, never best-effort parsed; a refused part is a different answer from an unknown one. Numbers in the file are read in SPICE, where `M` is MILLI and mega is `MEG` — the opposite of the schematic's own convention, and a factor of 1e9 if they are ever crossed.",
        },
        spiceVendor: {
          type: "string",
          description:
            "Who published the library named by `spiceLibraryFileId`, e.g. `Texas Instruments`. Give this AND `spiceDocument` and every card in the file is `datasheet` confidence BY CONSTRUCTION — the provenance is where the file came from, not a citation someone typed. Omit either and the origin is undeclared, so every card comes back at the weakest confidence the scale has, said out loud on each part that used it. There is no third state.",
        },
        spiceDocument: {
          type: "string",
          description:
            "Which published document the library is, e.g. `LM358 PSpice model, rev C`. Paired with `spiceVendor` — see it.",
        },
      },
      required: ["fileId", "referencePlaneLayer"],
      additionalProperties: false,
    },
  },
  {
    name: "eda_solver_methods",
    action: "view",
    description:
      "WHICH ALGORITHM would answer, and WHAT HAS TO BE TRUE before it may. Reports three things a number's derivation depends on and which were previously readable only in a debugger: the verb each authored SPICE analysis asks for (.op is a solve, .tran an advance, .ac and .dc are sweeps over a solve — three protocols over one netlist, chosen by a string the document writes); every simulation kernel registered in the process answering, with the method it declares and the precondition clauses that must hold; and the applet's own specialised closed forms — Hammerstad-Jensen microstrip, the narrow-stripline form, the via barrel — each with the clauses `eda_simulate_board` will REFUSE on rather than answer outside. WHICH of the first two answers is decided by the STACK, not by an option: a track with copper on only one side is a microstrip, one buried between two conductor layers is a stripline (homogeneous medium, epsEff exactly epsR), and naming a reference plane that is not the nearest conductor is refused. Use it before trusting an extracted R/L/C, and to check what a design's analysis string actually asked the plan for. A specialised method must earn its use: a 3D solve over the real geometry is the baseline, a closed form is an optimisation, and one applied outside its published window returns a confident answer to a different problem. The kernel list is honest about its process and SAYS SO in `registry`: `populated` is false where the answering process has registered none, which is a fact about that process and never a claim that no kernels exist. The api Worker loads the kernel set, so it answers this half for real, and that now includes the `circuit` family: a 3D document carrying conductor bodies with electrical material properties (W5) is the consumer that earned its registration, and `model/methods.ts` registers it (a bare `import \"./kernels\"`) on the same path this tool's own report is computed from — `circuit.registeredMethods` in the JSON this tool returns is non-empty in this process, not just under a test runner. Read-only, and reads no document.",
    inputSchema: {
      type: "object",
      properties: {
        analysis: {
          type: "string",
          description:
            "An authored analysis card (`.op`, `.tran 1u 5m`, `.ac dec 10 1 1G`, `.dc V1 0 5 0.1`) to resolve — exactly the string a circuit stores. Reports which verb it asks for and whether the plan can serve it. Anything unrecognised resolves to NOTHING rather than to a guess.",
        },
      },
      additionalProperties: false,
    },
  },
] as const;

/** The circuit's verbs, then one `pcb_<id>` per board operation and one `sch_<id>` per schematic operation. */
export const TOOLS = [
  ...CIRCUIT_TOOLS,
  ...EDA_OPERATIONS.map((op) => operationAppTool(op, EDA_AGENT)),
  ...SHEET_OPERATIONS.map((op) => operationAppTool(op, SHEET_AGENT)),
];
