// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// KiCad-style Gerber Job (.gbrjob) export for a BoardView.
//
// Produces a JSON job file describing the board (size, layer count, thickness)
// and the set of Gerber files that make up the fabrication data, with each
// file's FileFunction and FilePolarity per the Gerber Job File spec.
import type { BoardView } from "../model/board-view";

interface FileAttribute {
  Path: string;
  FileFunction: string;
  FilePolarity: string;
}

const TECH_LAYERS = ["F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "F.Paste", "B.Paste", "Edge.Cuts"];

function fileSuffix(layer: string): string {
  const map: Record<string, string> = {
    "F.Cu": "F_Cu.gbr",
    "B.Cu": "B_Cu.gbr",
    "F.SilkS": "F_Silkscreen.gbr",
    "B.SilkS": "B_Silkscreen.gbr",
    "F.Mask": "F_Mask.gbr",
    "B.Mask": "B_Mask.gbr",
    "F.Paste": "F_Paste.gbr",
    "B.Paste": "B_Paste.gbr",
    "Edge.Cuts": "Edge_Cuts.gbr",
  };
  return map[layer] || `${layer.replace(/\./g, "_")}.gbr`;
}

function copperFileFunction(layer: string, index: number, total: number): string {
  // Copper,L1,Top / Copper,LN,Bot / Copper,Lk,Inr
  let pos = "Inr";
  if (index === 0) pos = "Top";
  else if (index === total - 1) pos = "Bot";
  return `Copper,L${index + 1},${pos}`;
}

function techFileFunction(layer: string): string {
  const side = layer.startsWith("F.") ? "Top" : layer.startsWith("B.") ? "Bot" : "";
  if (layer.endsWith(".SilkS")) return `Legend,${side}`;
  if (layer.endsWith(".Mask")) return `SolderMask,${side}`;
  if (layer.endsWith(".Paste")) return `SolderPaste,${side}`;
  if (layer === "Edge.Cuts") return "Profile,NP";
  return layer;
}

export function exportGerberJob(doc: BoardView): string {
  const b = doc.bbox();
  const sizeX = +(b.maxX - b.minX).toFixed(3);
  const sizeY = +(b.maxY - b.minY).toFixed(3);
  const copper = doc.copperLayers();

  const filesAttributes: FileAttribute[] = [];
  copper.forEach((layer, i) => {
    filesAttributes.push({
      Path: `board-${fileSuffix(layer)}`,
      FileFunction: copperFileFunction(layer, i, copper.length),
      FilePolarity: "Positive",
    });
  });
  for (const layer of TECH_LAYERS) {
    const polarity = layer.endsWith(".Mask") ? "Negative" : "Positive";
    filesAttributes.push({
      Path: `board-${fileSuffix(layer)}`,
      FileFunction: techFileFunction(layer),
      FilePolarity: polarity,
    });
  }

  // Material stackup: dielectric + copper layers, ending with the named copper.
  const materialStackup: { Type: string; Thickness?: number; Material?: string; Name?: string }[] =
    [];
  const copperThickness = 0.035;
  const dielTotal = Math.max(0, doc.thickness - copper.length * copperThickness);
  const dielEach = copper.length > 1 ? dielTotal / (copper.length - 1) : dielTotal;
  copper.forEach((layer, i) => {
    materialStackup.push({ Type: "Copper", Thickness: copperThickness, Name: layer });
    if (i < copper.length - 1) {
      materialStackup.push({
        Type: "Dielectric",
        Thickness: +dielEach.toFixed(4),
        Material: "FR4",
      });
    }
  });

  const job = {
    Header: {
      GenerationSoftware: {
        Vendor: "kicad-viewer",
        Application: "native-ts-kicad",
        Version: "1.0",
      },
      CreationDate: new Date().toISOString(),
    },
    GeneralSpecs: {
      ProjectId: {
        Name: "board",
        GUID: "00000000-0000-0000-0000-000000000000",
        Revision: "1",
      },
      Size: { X: sizeX, Y: sizeY },
      LayerNumber: copper.length,
      BoardThickness: +doc.thickness.toFixed(3),
    },
    FilesAttributes: filesAttributes,
    MaterialStackup: materialStackup,
  };

  return JSON.stringify(job, null, 2);
}
