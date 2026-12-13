"use client";
/**
 * THE ONE 3D APP'S ENTRY (docs/wave-g.md §4 and owner decision 2): the file decides the mode it opens in.
 *
 *   `.cam.tsx`               CAM mode      stock, fixtures and the workplate; toolpaths from the CAM engines; the program
 *                                          simulated on the digital twin, and the live twin during a job (`../fab/cam`)
 *   `.slice.tsx`             slicing mode  the mesh on the build plate; the sliced layers; live print progress (`../fab/slice`)
 *   `.study.tsx`             study mode    the part a study names, what holds and loads it, its runs and their field (`../study`)
 *   otherwise                the scene     object, sketch, sculpt and paint modes over a `.3d.tsx` (`./ThreeDEditor`)
 *
 * The shell's `mode` (apps.json `opens` rows) names it when the host passes one; the extension decides otherwise.
 */
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import CamEditor from "../fab/cam/CamEditor";
import { CODE_CAM, CODE_SLICE, CODE_STUDY } from "../fab/code";
import SliceEditor from "../fab/slice/SliceEditor";
import StudyEditor from "../study/StudyEditor";
import ThreeDEditor from "./ThreeDEditor";

/** The mode a 3D file opens in (pure): `cam` | `slice` | `study` | `scene`. */
export function threeDModeOf(fileName: string | undefined, mode?: string): "cam" | "slice" | "study" | "scene" {
  if (mode === "cam" || mode === "slice" || mode === "study") return mode;
  if (CODE_CAM.test(fileName ?? "")) return "cam";
  if (CODE_SLICE.test(fileName ?? "")) return "slice";
  if (CODE_STUDY.test(fileName ?? "")) return "study";
  return "scene";
}

export default function ThreeDApp(props: EditorSurfaceProps) {
  const mode = threeDModeOf(props.fileName, props.mode);
  if (mode === "cam") return <CamEditor {...props} />;
  if (mode === "slice") return <SliceEditor {...props} />;
  if (mode === "study") return <StudyEditor {...props} />;
  return <ThreeDEditor {...props} />;
}
