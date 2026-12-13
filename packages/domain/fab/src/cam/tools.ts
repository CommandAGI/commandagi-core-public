/**
 * THE CNC APP'S OWN AGENT INTERFACE — three verbs, and like the laser's they are DESIGN verbs: `fab_feeds`,
 * `fab_mill_region` (a flat region, planned here) and `fab_cam` (a solid, on the CAM service).
 *
 * `packages/applets/printers` owns the machine lifecycle for all three fabricators, because start/pause/
 * resume/cancel/status are identical whichever machine is on the end. What differs is the craft, and a
 * mill's craft is choosing feeds and speeds: the numbers that decide whether a toolpath cuts, rubs, or
 * snaps the tool. `/fab/cam` produces the path and bakes those numbers into an opaque profile id, so
 * without this an agent could generate a toolpath and had no way to reason about whether the machine in
 * front of it could run one.
 *
 * The engines are `./feeds` and `./job` — the latter being the 2D half of the CAM boundary
 * (`docs/records/decisions/2026-08-20-two-adaptive-clearers-is-one-boundary-not-a-duplicate.md`): a region and
 * a loop are planned here in milliseconds, and a SOLID goes to `/fab/cam` and FreeCAD. `fab_mill_region`
 * says so in its own description rather than silently doing the wrong one, because an agent handed a
 * `.step` and a tool that answers anyway is how a part gets cut from its own shadow.
 */
export const TOOLS = [
  {
    name: "fab_feeds",
    // `view`: it computes a recommendation. Moving a machine with it is `fab_run_job`'s job.
    action: "view",
    description:
      "Work out the spindle speed and feed rate for a milling or routing cut, given the tool, the material and the machine's limits. Returns rpm, feed, chip load, material removal rate and cutting power, plus what a machinist would say out loud — a chip too thin to cut (which rubs and work-hardens instead), a cut deeper than the tool can take, or a cut the spindle has no power for. When the machine's maximum rpm is lower than the material wants, the feed is recomputed from the speed the machine will actually run, so chip load is preserved; leaving the feed where it was is how endmills break.",
    inputSchema: {
      type: "object",
      properties: {
        diameterMm: { type: "number", description: "Cutter diameter, mm." },
        flutes: { type: "number", description: "Number of cutting edges." },
        toolMaterial: {
          type: "string",
          enum: ["carbide", "hss"],
          description: "Carbide runs roughly 2.5x the surface speed of HSS. Default carbide.",
        },
        materialId: {
          type: "string",
          enum: [
            "aluminium",
            "brass",
            "mild-steel",
            "stainless",
            "hardwood",
            "plywood",
            "acrylic",
            "hdpe",
          ],
          description: "The stock being cut.",
        },
        depthOfCutMm: { type: "number", description: "Axial depth of cut, mm." },
        widthOfCutMm: {
          type: "number",
          description:
            "Radial width of cut, mm. Defaults to the full cutter diameter — a slot, which is the hardest case.",
        },
        surfaceSpeedMPerMin: {
          type: "number",
          description:
            "Override the material table with the tooling manufacturer's cutting speed, m/min.",
        },
        chipLoadMm: {
          type: "number",
          description: "Override the computed chip load, mm per tooth.",
        },
        maxSpindleRpm: { type: "number", description: "The machine's top spindle speed." },
        minSpindleRpm: {
          type: "number",
          description: "The machine's lowest usable spindle speed.",
        },
        maxFeedMmPerMin: { type: "number", description: "The machine's fastest move under feed." },
        spindlePowerKw: { type: "number", description: "Continuous spindle power, kW." },
      },
      required: ["diameterMm", "flutes", "materialId", "depthOfCutMm"],
      additionalProperties: false,
    },
  },
  {
    name: "fab_mill_region",
    // `view`: it produces a program. Putting that program on a machine is `fab_run_job`'s job, and
    // keeping the two apart is what makes it safe for an agent to plan a cut it has not been asked
    // to make.
    action: "view",
    description:
      "Plan a 2D milling operation and get the G-code, without a solid model. Two operations: `pocket` clears material inside an outline using constant-engagement (adaptive) clearing, so the cut can be deep and fast instead of shallow and slow, and it reports the radial engagement it actually achieved rather than the one it aimed at; `profile` cuts a part free along an outline and can leave holding tabs so the part does not come loose into the cutter on the last pass. Feeds and speeds are worked out for the width the path actually cuts. Use this for a nest, a face selection or an imported outline — anything already flat. A job that starts from a solid (.step, a 3D body) needs the CAM service instead, and this tool will not substitute for it.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["pocket", "profile"], description: "Which operation." },
        boundary: {
          type: "array",
          description:
            "The outline, as [x, y] points in millimetres. Closed implicitly. For `pocket` this is what gets cleared; for `profile` it is the line the cutter follows — already offset, because this tool cuts ON the line it is given.",
          items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
        },
        islands: {
          type: "array",
          description:
            "`pocket` only: regions to go AROUND — a boss left standing, an existing hole, a clamp.",
          items: {
            type: "array",
            items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
          },
        },
        diameterMm: { type: "number", description: "Cutter diameter, mm." },
        flutes: { type: "number", description: "Number of cutting edges." },
        toolMaterial: { type: "string", enum: ["carbide", "hss"], description: "Default carbide." },
        materialId: {
          type: "string",
          enum: [
            "aluminium",
            "brass",
            "mild-steel",
            "stainless",
            "hardwood",
            "plywood",
            "acrylic",
            "hdpe",
          ],
          description: "The stock being cut.",
        },
        thicknessMm: { type: "number", description: "Stock thickness, mm." },
        depthMm: {
          type: "number",
          description: "`pocket` only: how deep to clear. Defaults to the full thickness.",
        },
        engagementFrac: {
          type: "number",
          description:
            "`pocket` only: target radial engagement as a fraction of cutter diameter. 0.05-0.15 is the usual window; 0.1 is the default.",
        },
        stepdownMm: { type: "number", description: "Axial depth per pass, mm." },
        tabCount: {
          type: "number",
          description:
            "`profile` only: how many holding tabs. Omit for none — correct only when the stock is clamped or taped down.",
        },
        tabLengthMm: {
          type: "number",
          description: "`profile` only: tab length along the path, mm.",
        },
        tabHeightMm: {
          type: "number",
          description:
            "`profile` only: stock left UNDER each tab, measured up from the bottom of the cut, mm.",
        },
        spindleRpm: {
          type: "number",
          description: "Use this speed instead of the recommendation.",
        },
        feedMmPerMin: {
          type: "number",
          description: "Use this feed instead of the recommendation.",
        },
        maxSpindleRpm: { type: "number", description: "The machine's top spindle speed." },
        maxFeedMmPerMin: { type: "number", description: "The machine's fastest move under feed." },
        spindlePowerKw: { type: "number", description: "Continuous spindle power, kW." },
      },
      required: ["op", "boundary", "diameterMm", "flutes", "materialId", "thicknessMm"],
      additionalProperties: false,
    },
  },
  {
    name: "fab_cam",
    // `configure`: it writes a G-code file to the Drive. Putting it on a machine is `fab_run_job`'s job.
    action: "configure",
    description:
      "Make a CNC toolpath from a SOLID with FreeCAD's CAM (Path) workbench on the CAM service (cam-eval), and save the G-code to the Drive. " +
      "The part is a STEP file on the Drive, or a 3D document (.3d.tsx) that the 3D service exports as STEP first. One operation per call: drill, mill_face, mill_pocket, mill_contour, mill_helix, mill_adaptive, engrave, chamfer or laser, each on a profile of its own (drill_std, pocket_alu, contour_wood …). " +
      "Name the material and the machine's ceilings and the feeds engine fills in the spindle speed and feed for the tool (honouring the machine), or says where your numbers and its recommendation disagree. `post` names the controller (grbl for a 3018; an unknown one is refused with the list). " +
      "Returns the new file, its line count, the machining numbers used, the notes and `unvalidated: true` (no part has been cut with it on a real machine). A region already flat (a nest, an outline) is fab_mill_region's, and neither substitutes for the other. Where the CAM service has no place, the answer says so and nothing is written.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the part: a .step/.stp, or a 3D document (.3d.tsx)" },
        op: { type: "string", enum: ["drill", "mill_face", "mill_pocket", "mill_contour", "mill_helix", "mill_adaptive", "engrave", "chamfer", "laser"], description: "The operation (default mill_contour)" },
        profile: { type: "string", description: "The operation's profile (drill_std, drill_peck, face_alu, face_wood, pocket_alu, pocket_wood, contour_alu (default), contour_wood, helix_alu, helix_wood, adaptive_alu, adaptive_wood, engrave_wood, engrave_alu, chamfer_alu, chamfer_wood, laser_3mm_ply, laser_1mm_acrylic)" },
        post: { type: "string", description: "The post-processor, i.e. the controller: grbl, linuxcnc, mach3_mach4, marlin … Default: the service's" },
        material: { type: "string", enum: ["aluminium", "brass", "mild-steel", "stainless", "hardwood", "plywood", "acrylic", "hdpe"], description: "The stock: lets the feeds engine fill in or check the speed and feed" },
        toolDiameter: { type: "number", description: "Cutter diameter, mm" },
        flutes: { type: "integer", description: "Cutting edges (derives a feed; not sent to FreeCAD)" },
        feed: { type: "number", description: "Cutting feed, mm/min" },
        plunge: { type: "number", description: "Plunge rate, mm/min" },
        rpm: { type: "number", description: "Spindle speed, rpm" },
        stepdown: { type: "number", description: "Depth per pass, mm" },
        stepover: { type: "number", description: "Radial engagement as a fraction of the tool diameter, 0-1" },
        safeZ: { type: "number", description: "Clearance height above the stock, mm" },
        peck: { type: "number", description: "drill: peck depth, mm (absent: a straight plunge)" },
        maxRpm: { type: "number", description: "The machine's top spindle speed" },
        maxFeed: { type: "number", description: "The machine's fastest feed, mm/min" },
        spindleKw: { type: "number", description: "Continuous spindle power, kW" },
        name: { type: "string", description: "Name of the G-code file (default: the part's name and the operation, .nc)" },
        path: { type: "string", description: "Drive folder to save in (default: the Drive's root)" },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
] as const;
