/**
 * THE APP'S OWN AGENT INTERFACE — the tools this app offers an agent, owned by the app.
 *
 * Same shape as `AppToolDef` in `@commandagi/core` (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically. The DECLARATION
 * lives here; the I/O stays in the api Worker, which is the only place with the env, the Drive bytes
 * and the per-request auth.
 *
 * ## Why the PRINTERS app owns the verbs for all three machines
 *
 * There is one driver seam. `PrinterControl` in host-core is what a 3D printer, a laser cutter and a
 * mill are all driven through — the verbs start/pause/resume/cancel/status are identical, because what
 * differs between the three is the toolpath and the material, not the lifecycle of running one. So the
 * tools are named `fab_*` rather than `printer_*`, and they take an embodiment rather than assuming
 * one: declaring the same five verbs three times, once per app, would be three surfaces that drift.
 *
 * That is also why `packages/applets/lasers` and `packages/applets/cnc` declare NO tools. An applet with no
 * agent surface of its own is a normal thing — most of the catalog is — and inventing one so each app
 * "has" tools would put three names in front of the model for one capability.
 *
 * ## What was missing before these
 *
 * Everything except the join. `/fab/slice` and `/fab/cam` already turn a design into G-code and the
 * editor already saves it to Drive; `printer_start` already runs a job. But there was no agent tool for
 * ANY of it — grep `printer_` in the api Worker's tool switch returned zero — so an agent could
 * fabricate nothing, and the two halves could only be joined by a human clicking a panel.
 */
export const TOOLS = [
  {
    name: "fab_run_job",
    // `drive`, not `view`: this MOVES A MACHINE, and `drive` is the platform's own word for exactly
    // that capability. The permission travels with the tool rather than living in a map keyed by name,
    // because a verb's permission is part of what the verb IS.
    action: "drive",
    description:
      "Run a G-code file on a connected fabricator (3D printer, laser cutter or CNC). Takes a Drive file id — the toolpath produced by slicing or CAM — resolves it to a short-lived signed URL and starts the job on the machine. The file must be G-code (.gcode/.gco/.nc/.ngc/.tap/.cnc); a design file is refused, because handing a design to a motion controller is how a machine crashes. Fails loudly if no runtime is connected rather than accepting a job that goes nowhere.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Thread the machine is attached to" },
        fileId: { type: "string", description: "Drive id of the G-code file to run" },
        embodimentId: {
          type: "string",
          description:
            "Which machine, when the thread holds more than one. Omit to address the thread's machine.",
        },
        bountyId: {
          type: "string",
          description: "Bounty this job fulfills, if it is being run to deliver one.",
        },
        designFileId: {
          type: "string",
          description:
            "Drive id of the 3D document (.3d.tsx) this toolpath was made from. A job is a run, and a run is an overlay on a design pinned by digest — so naming it here is what lets the job be recorded as an observed fabrication run (one JSON file) you can open afterwards. Omit only if you genuinely do not know: the job still runs, and the recording is skipped rather than captured against an invented design.",
        },
      },
      required: ["threadId", "fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "fab_status",
    action: "view",
    description:
      "Read a fabricator's current operating state: phase (idle/printing/paused/error), progress percent, the running job id, and the machine's own numbers (nozzle and bed temperature on an FDM printer). Also reports the job's RECORDING — a job is a run, so the machine's status frames are captured into an observed fabrication run (one JSON file): `recording.status` is `recording` while it is being captured, `stored` once written (with `runRef`, the `run:<key>@<record>` address, and `fileId`, the Drive file), or `skipped` with a reason when the job named no design to record against. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Thread the machine is attached to" },
        embodimentId: {
          type: "string",
          description: "Which machine, when the thread holds several",
        },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "fab_pause",
    action: "drive",
    description:
      "Pause the running job. On an FDM printer the heaters stay on so the print can resume; on a laser or mill the motion halts. No-op when nothing is running.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        embodimentId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "fab_resume",
    action: "drive",
    description: "Resume a paused job.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        embodimentId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "fab_slice",
    // `configure`: it writes a G-code file to the Drive. Running it on a printer is `fab_run_job`'s job.
    action: "configure",
    description:
      "Slice a part into FDM G-code with PrusaSlicer on the slicer service and save the G-code to the Drive beside nothing it replaces. " +
      "The part is an STL file on the Drive, or a 3D document (.3d.tsx) that the 3D service tessellates first, as it stands in the model (Z up). " +
      "The printer is the one `device` names, read from its definition (process.print: build volume, nozzle and slicer bundles); without one, the slicer's default printer, the Creality Ender-3 V3 SE, and the answer names it. A resin printer (technology sla) is refused by name: its slice is a layer archive, not G-code. " +
      "Returns the new file, its line count, the printer, the slicer's own print stability warnings as codes (floating-bridge-anchors, low-bed-adhesion, loose-extrusions, long-bridging-extrusions, collapsing-overhang, unstable-object; another is `unknown` with its text), the filament and support material in grams and the print time in seconds read from the G-code, and `unvalidated`. " +
      "A parameter that is absent is the profile's; one outside what the printer can do (a layer taller than 0.8 of the nozzle) is refused by name before anything is sliced. Where the slicer service has no place, the answer says so and nothing is written.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the part: an .stl, or a 3D document (.3d.tsx)" },
        device: { type: "string", description: "The printer's device definition: a ref from the part's folder (definition.tsx, whose process.print names the build volume, nozzle and slicer bundles), or an address such as cloud://home/user-commandagi/global/devices/creality-ender3-v3-se/definition.tsx. Absent: the slicer's default printer." },
        profile: { type: "string", description: "The slicer profile: fdm_pla_0.20_draft (default), fdm_pla_0.12_fine or fdm_petg_0.20" },
        layerHeight: { type: "number", description: "Layer height, mm" },
        infill: { type: "number", description: "Infill density, percent 0-100" },
        nozzleTemp: { type: "number", description: "Hot-end temperature, °C" },
        bedTemp: { type: "number", description: "Bed temperature, °C (0: an unheated bed)" },
        perimeters: { type: "integer", description: "Vertical shells" },
        solidLayers: { type: "integer", description: "Solid layers on the top and bottom surfaces" },
        speed: { type: "number", description: "Print speed, mm/s" },
        nozzleDiameter: { type: "number", description: "Nozzle diameter, mm: the machine fact the layer height is checked against" },
        supports: { type: "boolean", description: "Generate support material" },
        brim: { type: "boolean", description: "Generate a brim" },
        name: { type: "string", description: "Name of the G-code file (default: the part's name, .gcode)" },
        path: { type: "string", description: "Drive folder to save in (default: the Drive's root)" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "fab_cancel",
    action: "drive",
    description:
      "Cancel the running or paused job and return the machine to idle, turning off heaters. This ABANDONS the part — it cannot be resumed afterwards.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        embodimentId: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
] as const;
