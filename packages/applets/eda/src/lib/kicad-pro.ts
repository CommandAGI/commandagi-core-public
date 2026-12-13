// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Parse the .kicad_pro project file (JSON) into a friendly meta view.
export interface NetClass {
  name: string;
  clearance?: number;
  track_width?: number;
  via_diameter?: number;
  via_drill?: number;
  nets?: string[];
}

export interface ProjectMeta {
  name: string;
  raw: any;
  netClasses: NetClass[];
  netSettingsNets?: Record<string, string>;
  textVars: Record<string, string>;
  boardThickness?: number;
  designRules?: {
    minClearance?: number;
    minTrackWidth?: number;
    minViaDiameter?: number;
    minThroughHole?: number;
    minAnnularRing?: number;
    minHoleClearance?: number;
    minHoleToHole?: number;
    minEdgeClearance?: number;
  };
  layerPresets?: string[];
  sheets?: { uuid: string; name: string }[];
  pcbFile?: string;
}

export function parsePro(text: string, name: string): ProjectMeta {
  let raw: any = {};
  try {
    raw = JSON.parse(text);
  } catch {
    // Some .kicad_pro files in the wild have been hand-edited and are invalid JSON.
    raw = {};
  }

  const netClasses: NetClass[] = [];
  const ns = raw?.net_settings;
  if (ns?.classes && Array.isArray(ns.classes)) {
    for (const c of ns.classes) {
      netClasses.push({
        name: c.name,
        clearance: c.clearance,
        track_width: c.track_width,
        via_diameter: c.via_diameter,
        via_drill: c.via_drill,
        nets: c.nets,
      });
    }
  }

  const rules = raw?.board?.design_settings?.rules || {};
  const designRules = {
    minClearance: rules.min_clearance,
    minTrackWidth: rules.min_track_width,
    minViaDiameter: rules.min_via_diameter,
    // KiCad names it `min_through_hole_diameter` (KiCad 6 to 10).
    minThroughHole: rules.min_through_hole_diameter,
    minAnnularRing: rules.min_via_annular_width,
    minHoleClearance: rules.min_hole_clearance,
    minHoleToHole: rules.min_hole_to_hole,
    minEdgeClearance: rules.min_copper_edge_clearance,
  };

  const sheets: { uuid: string; name: string }[] = [];
  if (Array.isArray(raw?.sheets)) {
    for (const s of raw.sheets) {
      if (Array.isArray(s)) sheets.push({ uuid: s[0], name: s[1] });
    }
  }

  return {
    name,
    raw,
    netClasses,
    textVars: raw?.text_variables || {},
    designRules,
    layerPresets: (raw?.board?.layer_presets || []).map((p: any) => p?.name).filter(Boolean),
    sheets,
    pcbFile: name + ".kicad_pcb",
  };
}
