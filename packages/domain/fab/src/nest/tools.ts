/**
 * THE LASER APP'S OWN AGENT INTERFACE — one verb, and it is a DESIGN verb rather than a machine one.
 *
 * `packages/applets/printers` owns the machine lifecycle for all three fabricators, because start/pause/
 * resume/cancel/status are identical for a printer, a cutter and a mill and declaring them three times
 * would be three surfaces that drift. That argument does not extend here. Nesting is not a way of
 * driving a machine; it is the laser's CRAFT — the thing a cutter's operator actually spends their time
 * on, the way slicing is the printer's and toolpathing is the mill's — and it belongs to the app whose
 * craft it is.
 *
 * The engine is `./nest`. The I/O half stays in the api Worker, as for every applet tool.
 */
export const TOOLS = [
  {
    name: "fab_nest",
    // `view`: nesting reads geometry and returns an arrangement. It moves nothing and writes nothing —
    // the caller decides whether to turn the answer into a toolpath.
    action: "view",
    description:
      "Arrange flat parts on sheet stock so the offcut is small — the layout step before cutting on a laser, plasma or waterjet. Takes part outlines in millimetres (with holes, so small parts can nest inside big ones) and a sheet size, and returns a placement per part: a translation, a rotation, and which sheet. Reserves the beam's kerf on both sides of every cut and honours a per-part rotation list, because grain direction is a property of the material. Reports anything that would not fit rather than dropping it, and spills onto further sheets when one is not enough.",
    inputSchema: {
      type: "object",
      properties: {
        parts: {
          type: "array",
          description: "The parts to place.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              outline: {
                type: "array",
                description:
                  "Closed outline as [[x,y], …] in mm. The first and last points are joined implicitly.",
                items: { type: "array", items: { type: "number" } },
              },
              holes: {
                type: "array",
                description:
                  "Interior boundaries. Another part may be nested inside one — usually the biggest material saving available.",
                items: { type: "array", items: { type: "array", items: { type: "number" } } },
              },
              quantity: { type: "number", description: "How many of this part. Default 1." },
              rotations: {
                type: "array",
                description:
                  "Rotations in degrees this part may be placed at. Default [0,90,180,270]. Use [0] to pin a part whose material has a grain.",
                items: { type: "number" },
              },
            },
            required: ["id", "outline"],
            additionalProperties: false,
          },
        },
        sheet: {
          type: "object",
          description: "The stock, in mm.",
          properties: {
            widthMm: { type: "number" },
            heightMm: { type: "number" },
            marginMm: { type: "number", description: "Unusable border. Default 0." },
          },
          required: ["widthMm", "heightMm"],
          additionalProperties: false,
        },
        kerfMm: {
          type: "number",
          description:
            "Beam or tool width. Half is reserved on each side of every cut — this is the part's real footprint, not a safety margin. Default 0.",
        },
        spacingMm: {
          type: "number",
          description:
            "Additional clear gap between neighbouring parts, on top of the kerf. Default 0.",
        },
        resolutionMm: {
          type: "number",
          description:
            "Grid pitch the layout is quantized to. Smaller is tighter and slower — halving it quadruples the work. Default 0.5.",
        },
        maxSheets: { type: "number", description: "Stop after this many sheets. Default 8." },
        materialId: {
          type: "string",
          enum: [
            "plywood",
            "mdf",
            "hardwood",
            "cardstock",
            "acrylic",
            "delrin",
            "hdpe",
            "leather",
            "felt",
            "rubber",
          ],
          description:
            "What is on the bed. Given with `thicknessMm` and `machineWatts`, the kerf is DERIVED from the material and the beam rather than typed — a kerf that disagrees with the material cuts every part the wrong size. PVC, polycarbonate, ABS and composites are deliberately absent: they must never be lasered, and asking for one is refused with the reason.",
        },
        thicknessMm: {
          type: "number",
          description: "Stock thickness, mm. Used with `materialId`.",
        },
        machineWatts: {
          type: "number",
          description:
            "Tube or diode rating, watts. Kerf and the recommended feed both scale with it — a 5W diode and a 100W tube are not the same machine.",
        },
      },
      required: ["parts", "sheet"],
      additionalProperties: false,
    },
  },
] as const;
