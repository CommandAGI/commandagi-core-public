"use client";
import { buildFailures, describeBuildFailures } from "@commandagi/3d-core/build-status";
import { useMemo, useState } from "react";
import { Sheet, Button, cn } from "@commandagi/ui";
import { useDocumentStore } from "../store/context";
import { useThreeDHost } from "./host";
import { meshesToStl, meshesToObj, meshesToGltf } from "../model/io";
import type { MeshData, ShapeHandle } from "../kernel/occ/api";
import { exportIges } from "../model/io/iges";
import { meshesTo3mf } from "../../../../../domain/world/mesh-files.js";
import { buildRequest } from "../store/hostBridge";
import { decodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { productName, track } from "@commandagi/appkit-ui";
import { useTranslations } from "../../messages";
import { sketchDxf, sketchSvg, type SketchExport } from "@commandagi/3d-core/sketch/export";
import { svgToPdf } from "./svgToPdf";
import { effectiveBodyMeta } from "../model/body-meta";
import { designUrdf, urdfName } from "@commandagi/3d-core/urdf";
import { bodyMass } from "@commandagi/3d-core/engineering";
import { zipFiles } from "../../../../../domain/world/zip.js";
import { massProperties } from "../model/measure";
import { useSearchPathMaterials } from "./useSearchPathMaterials";
import { quadAnswer, quadFileNames, quadParams, type QuadMode } from "@commandagi/3d-core/quad-export";

// One format list: 3D model files, and (opened on a sketch) a sketch as a 2D file. A drawing of the part is a sheet in
// the Drawing tab, never an export.
// Suffix-only ids — labels/hints resolved at the render site via t(`formats.${f.id}.label`) /
// t(`formats.${f.id}.hint`). Format abbreviations (STEP, STL, OBJ, glTF, GLB, IGES, SVG)
// stay untranslated as file-format notation; only the surrounding descriptive words are localized.
const FORMATS = [
  { id: "step", kind: "model" },
  { id: "stl", kind: "model" },
  { id: "3mf", kind: "model" },
  { id: "obj", kind: "model" },
  { id: "gltf", kind: "model" },
  { id: "glb", kind: "model" },
  { id: "iges", kind: "model" },
  // A robot description: a link per body, the document's joints, a mesh per link (`@commandagi/3d-core/urdf`).
  { id: "urdf", kind: "model" },
  // Quads from the exact B-rep, by the fea kernel's Gmsh (`@commandagi/3d-core/quad-export`): offered where the host
  // runs the fea kernel.
  { id: "quad", kind: "model" },
  // A SKETCH as a 2D file. Offered only when the modal is opened on one sketch (sketch mode, the 2D
  // sketch view) — the formats above describe bodies, and a sketch is not one.
  { id: "dxf", kind: "sketch" },
  { id: "dxfLines", kind: "sketch" },
  { id: "sketchSvg", kind: "sketch" },
  { id: "sketchPdf", kind: "sketch" },
] as const;

type Fmt = (typeof FORMATS)[number]["id"];

/**
 * Export modal — the 3D model files (and one sketch as a 2D file). Opened from the right-dock Object / Scene tabs
 * (scope = which parts) in model mode. The output FORMAT is chosen here (not as a row of buttons on the panel), along
 * with which parts to include. A drawing of the part is made in the Drawing tab.
 */
export function ExportModal() {
  const useStore = useDocumentStore();
  const state = useStore((s) => s.exportModal);
  const close = useStore((s) => s.closeExportModal);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const selectedBody = useStore((s) => s.selectedBody);
  const doc = useStore((s) => s.doc);
  const host = useThreeDHost();
  const t = useTranslations("editors.3d-design.exportModal");
  // A URDF link's mass: its volume × its grade's density, from the tables along the document's search path.
  const tables = useSearchPathMaterials(doc.id);

  // The exportable parts: solid B-rep bodies (id + shape + tessellated mesh — serve exact STEP/IGES/SVG
  // AND mesh STL/OBJ/glTF) PLUS imported/generated meshBodies (mesh only — no B-rep, so exact formats
  // skip them). `shape` is undefined for mesh-only parts.
  const meta = useMemo(() => effectiveBodyMeta(doc, rebuildResult), [doc, rebuildResult]);
  const parts = useMemo(() => {
    const r = rebuildResult;
    if (!r) return [] as { id: string; name: string; mesh: MeshData; shape?: ShapeHandle }[];
    const solids = r.meshes.map((m, i) => ({
      id: m.id,
      name: meta[m.id]?.name ?? t("parts.defaultBodyName", { number: i + 1 }),
      mesh: m.mesh,
      shape: m.shape as ShapeHandle | undefined,
    }));
    const meshBodies = r.meshBodies.map((mb, i) => ({
      id: mb.id,
      name: doc.features?.[mb.featureId]?.name ?? t("parts.defaultMeshName", { number: i + 1 }),
      // Read when exported: a placed model's vertices where it stands are made from its file's arrays when read
      // (`../model/mesh-instance.ts`), and the panel is mounted with the editor (135 MB of the 1970s office, 2026-11-21).
      mesh: { get positions() { return mb.positions; }, get normals() { return mb.normals; }, indices: mb.indices } as MeshData,
      shape: undefined as ShapeHandle | undefined,
    }));
    return [...solids, ...meshBodies];
  }, [rebuildResult, meta, doc.features, t]);
  // A 3D document in code is `<stem>.3d.tsx` (or .jsx, .py, .rs): its exports are `<stem>.step`, never `<stem>.3d.step`.
  const stem = (/\.3d\.(?:[jt]sx|py|rs)$/i.test(host.fileName) ? host.fileName.replace(/\.3d\.(?:[jt]sx|py|rs)$/i, "") : host.fileName.replace(/\.[^.]+$/, "")) || host.fileName;

  // Default the part selection from the scope: the selected body, or everything.
  const initialSel = useMemo(() => {
    const set = new Set<string>();
    if (state && state.mode !== "sketch" && state.scope === "selected" && selectedBody)
      set.add(selectedBody);
    else parts.forEach((p) => set.add(p.id));
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state && state.mode !== "sketch" ? state.scope : null, selectedBody, parts.length]);

  const [sel, setSel] = useState<Set<string>>(initialSel);
  const [fmt, setFmt] = useState<Fmt>("step");
  const [quality, setQuality] = useState<"draft" | "standard" | "fine">("standard");
  // The quad mesh's mode and size: a density relative to the part (edges along its diagonal), or an edge length (mm).
  const [quadMode, setQuadMode] = useState<QuadMode>("quad");
  const [quadSize, setQuadSize] = useState<"coarse" | "medium" | "fine" | "edge">("medium");
  const [edgeSize, setEdgeSize] = useState("2");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Re-seed the selection + default format whenever the modal (re)opens with a new scope/mode.
  const [seededFor, setSeededFor] = useState<string | null>(null);
  const scopeKey = state
    ? state.mode === "sketch"
      ? `sketch:${state.sketchId}`
      : `${state.mode}:${state.scope}`
    : null;
  if (state && scopeKey !== seededFor) {
    setSel(new Set(initialSel));
    setFmt(state.mode === "sketch" ? "dxf" : "step");
    setSeededFor(scopeKey);
    setError(null);
  }

  if (!state) return null;
  const sketchMode = state.mode === "sketch";
  const sketchFeature = sketchMode ? doc.features[state.sketchId] : undefined;
  const sketch = sketchFeature && sketchFeature.type === "sketch" ? sketchFeature.sketch : null;
  const formats = FORMATS.filter((f) => (f.kind === "sketch") === sketchMode && (f.id !== "quad" || !!host.quadMesh));
  const QUAD_DENSITY = { coarse: 20, medium: 40, fine: 80 } as const;
  // Mesh formats re-tessellate solids at the chosen quality (deflection, mm); meshBodies keep their mesh.
  const isMeshFmt = fmt === "stl" || fmt === "3mf" || fmt === "obj" || fmt === "gltf" || fmt === "glb" || fmt === "urdf";
  const DEFLECTION = { draft: 0.5, standard: 0.1, fine: 0.02 } as const;

  const chosen = parts.filter((p) => sel.has(p.id));
  const toggle = (id: string) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** Write one sketch as DXF / SVG / PDF. No rebuild is needed: the sketch document is the source. */
  async function runSketchExport() {
    if (!sketch || !sketchFeature) {
      setError(t("errors.noSketch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const base = `${stem} ${sketchFeature.name}`.trim();
      let out: SketchExport;
      if (fmt === "dxf" || fmt === "dxfLines") {
        out = sketchDxf(sketch, { curves: fmt === "dxfLines" ? "polyline" : "exact", application: productName() });
        await host.onExport(out.text, `${base}.dxf`, out.mime);
      } else if (fmt === "sketchPdf") {
        out = sketchSvg(sketch);
        const pdf = await svgToPdf(out.text, { title: sketchFeature.name });
        await host.onExport(pdf, `${base}.pdf`, "application/pdf");
      } else {
        out = sketchSvg(sketch);
        await host.onExport(out.text, `${base}.svg`, out.mime);
      }
      track("sketch_exported", {
        format: fmt,
        segments: out.segments,
        degradations: out.degradations.length,
        dropped: out.degradations.filter(
          (d) => d.severity === "dropped" || d.severity === "refused",
        ).length,
      });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runExport() {
    if (sketchMode) return runSketchExport();
    if (!rebuildResult) return;
    if (chosen.length === 0) {
      setError(t("errors.selectPart"));
      return;
    }
    // A BUILD THAT IS NOT WHOLE IS NOT EXPORTED, in any format: the bodies on screen are the part without the features
    // that failed, and a file of them says nothing of what is missing (`@commandagi/3d-core/build-status`). The
    // feature list marks each one; this names them where the export was asked for.
    const failures = buildFailures(doc, rebuildResult.errors as Record<string, string>);
    if (failures.length) {
      setError(describeBuildFailures(failures));
      return;
    }
    // AN EXPORT IS MADE FROM THE EXACT BUILD of the document on screen, never from a body drawn before it (a
    // provisional draw, a mesh boolean, the last good build kept while the next one fails): `@commandagi/3d-core/result-contract`.
    const state = useStore.getState();
    if (chosen.some((p) => !state.exactFor({ product: "export", body: p.id }).ok)) {
      setError(t("errors.notExact"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const occ = rebuildResult.occ;
      // The exact paths need B-rep shapes; mesh-only (imported) parts have none.
      const shapes = chosen.map((p) => p.shape).filter((s): s is ShapeHandle => !!s);
      const needsShapes = fmt === "step" || fmt === "iges" || fmt === "quad";
      if (needsShapes && shapes.length === 0) {
        throw new Error(t("errors.needsBrepBodies"));
      }
      // The exact formats need the b-rep kernel, which runs in the 3D service: they go
      // through the host's named operation (`eval/src/kernel-ops.ts`), addressed by body id. A host without one (a
      // test with a real kernel in process) answers from `occ` as before.
      // An assembly's placed files go with it (`buildRequest`), so its linked parts are exported.
      const bridged = useStore.hostBridge.get();
      const op = bridged?.op;
      const bodyIds = chosen.filter((p) => p.shape).map((p) => p.id);
      if (fmt === "quad") {
        // The part's exact STEP, then its quads from the fea kernel: an OBJ (quads, a group a CAD face) and a GLB.
        const step = op
          ? ((await op("export", { ...(await buildRequest(bridged, doc)), format: "step", bodies: bodyIds })) as { content?: string })?.content
          : occ.exportSTEP(shapes, true);
        if (!step || !host.quadMesh) throw new Error(t("errors.nothingToExport"));
        const params = quadParams(quadSize === "edge" ? { quadMode, edgeSize: Number(edgeSize) } : { quadMode, density: QUAD_DENSITY[quadSize] }, stem);
        if ("refused" in params) throw new Error(t("errors.quadSize"));
        const answer = await host.quadMesh(step, { ...params });
        const quad = quadAnswer(answer.status, answer.body);
        if ("error" in quad) throw new Error(t("errors.quadFailed", { reason: quad.error }));
        const names = quadFileNames(stem);
        await host.onExport(quad.obj, names.obj, "model/obj");
        await host.onExport(quad.glb, names.glb, "model/gltf-binary");
        track("quad_mesh_exported", { mode: quad.result.mode, faces: quad.result.faces, quadShare: quad.result.quadShare, singularities: quad.result.singularities, seconds: quad.result.seconds });
      } else if ((fmt === "step" || fmt === "iges") && op) {
        const out = (await op("export", { ...(await buildRequest(bridged, doc)), format: fmt, bodies: bodyIds })) as { content?: string };
        if (!out?.content) throw new Error(t("errors.nothingToExport"));
        if (fmt === "step") await host.onExport(out.content, `${stem}.step`, "application/step");
        else await host.onExport(out.content, `${stem}.igs`, "model/iges");
      } else if (fmt === "step") {
        const step = occ.exportSTEP(shapes, true);
        if (!step) throw new Error(t("errors.nothingToExport"));
        await host.onExport(step, `${stem}.step`, "application/step");
      } else if (fmt === "iges") {
        const iges = exportIges(occ, shapes);
        if (!iges) throw new Error(t("errors.nothingToExport"));
        await host.onExport(iges, `${stem}.igs`, "model/iges");
      } else {
        // Re-tessellate solids at the chosen quality; meshBodies (no shape) keep their existing mesh. The kernel runs in
        // the 3D service, so its `tessellate` op makes the mesh (addressed by body id, the build sent whole); a host
        // without one (a test with a real kernel in process) meshes from `occ`.
        const solids = chosen.filter((p) => p.shape).map((p) => p.id);
        const tessellated = new Map<string, MeshData>();
        if (op && solids.length) {
          const out = (await op("tessellate", { ...(await buildRequest(bridged, doc)), deflection: DEFLECTION[quality], bodies: solids })) as { bodies?: { id: string; mesh: BodyMeshTransfer }[] };
          for (const b of out?.bodies ?? []) tessellated.set(b.id, decodeMesh(b.mesh) as MeshData);
        }
        const meshParts = chosen.map((p) => {
          const mesh = !p.shape ? p.mesh : op ? tessellated.get(p.id) : occ.mesh(p.shape, DEFLECTION[quality]);
          if (!mesh) throw new Error(t("errors.nothingToExport"));
          return { name: p.name, mesh };
        });
        if (fmt === "urdf") {
          // One STL per link (the body's own mesh at the chosen quality) beside the description, in one archive.
          const files: Record<string, Uint8Array | string> = {};
          const bodies = chosen.map((p, i) => {
            const mesh = `meshes/${urdfName(p.name)}_${i + 1}.stl`;
            files[mesh] = new Uint8Array(meshesToStl([meshParts[i]!]));
            const mp = p.shape ? massProperties(occ, p.shape) : null;
            const body = rebuildResult.bodies.find((b) => b.id === p.id);
            const w = body && mp?.volume != null ? bodyMass(doc, { id: body.id, featureIds: body.featureIds, mass: { volume: mp.volume } }, tables) : null;
            const mass = w && "grams" in w && mp?.centerOfMass && mp.bbox ? { kg: w.grams / 1000, centre: mp.centerOfMass, size: mp.bbox.size } : undefined;
            return { id: p.id, name: p.name, mesh, ...(mass ? { mass } : {}) };
          });
          files[`${urdfName(stem)}.urdf`] = designUrdf(stem, bodies, (doc.dynamics?.joints ?? []).filter((j) => bodies.some((b) => b.id === j.a)));
          await host.onExport(zipFiles(files), `${stem} URDF.zip`, "application/zip");
        } else if (fmt === "stl") {
          await host.onExport(meshesToStl(meshParts), `${stem}.stl`, "model/stl");
        } else if (fmt === "3mf") {
          // Each body stays a named object of the package (packages/domain/world/mesh-files.js, as `threed_export` writes it).
          await host.onExport(meshesTo3mf(meshParts.map((p) => ({ name: p.name, ...p.mesh })), { title: stem }), `${stem}.3mf`, "model/3mf");
        } else if (fmt === "obj") {
          await host.onExport(meshesToObj(meshParts), `${stem}.obj`, "text/plain");
        } else if (fmt === "gltf") {
          const out = await meshesToGltf(meshParts, false);
          await host.onExport(JSON.stringify(out), `${stem}.gltf`, "model/gltf+json");
        } else {
          const out = await meshesToGltf(meshParts, true);
          await host.onExport(
            new Uint8Array(out as ArrayBuffer),
            `${stem}.glb`,
            "model/gltf-binary",
          );
        }
      }
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      closeLabel={t("close")}
      open={!!state}
      onClose={busy ? () => {} : close}
      title={t("title")}
      size="md"
    >
      <div className="flex flex-col gap-5 px-1 pb-1">
        {/* Parts to include (bodies — a sketch export has none to choose). */}
        {!sketchMode && (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="text-muted text-xs font-semibold uppercase tracking-wide">
                {t("sections.parts")}
              </h3>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  className="text-muted hover:text-text"
                  onClick={() => setSel(new Set(parts.map((p) => p.id)))}
                >
                  {t("parts.selectAll")}
                </button>
                <button
                  type="button"
                  className="text-muted hover:text-text"
                  onClick={() => setSel(new Set())}
                >
                  {t("parts.selectNone")}
                </button>
              </div>
            </div>
            <div className="cagi-scroll border-line max-h-40 overflow-y-auto rounded-xl border">
              {parts.length === 0 ? (
                <p className="text-muted px-3 py-4 text-center text-sm">{t("parts.empty")}</p>
              ) : (
                parts.map((p) => (
                  <label
                    key={p.id}
                    className="hover:bg-panel-2 flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm"
                  >
                    <input type="checkbox" checked={sel.has(p.id)} onChange={() => toggle(p.id)} />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {!p.shape && (
                      <span className="rounded-pill bg-panel-2 text-muted shrink-0 px-1.5 py-0.5 text-[10px]">
                        {t("parts.meshBadge")}
                      </span>
                    )}
                  </label>
                ))
              )}
            </div>
          </section>
        )}

        {/* Format. */}
        <section className="flex flex-col gap-2">
          <h3 className="text-muted text-xs font-semibold uppercase tracking-wide">
            {t("sections.format")}
          </h3>
          <div className="flex flex-col gap-1.5">
            {formats.map((f) => (
              <label
                key={f.id}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2 transition-colors",
                  fmt === f.id ? "border-accent bg-panel-2" : "border-line hover:bg-panel-2",
                )}
              >
                <input
                  type="radio"
                  name="cad-export-format"
                  className="mt-0.5"
                  checked={fmt === f.id}
                  onChange={() => setFmt(f.id)}
                />
                <span className="min-w-0">
                  <span className="text-text-strong block text-sm font-medium">
                    {t(`formats.${f.id}.label`)}
                  </span>
                  <span className="text-muted block text-xs">{t(`formats.${f.id}.hint`)}</span>
                </span>
              </label>
            ))}
          </div>
        </section>

        {/* The quad mesh: its mode and its size. */}
        {fmt === "quad" && (
          <section className="flex flex-col gap-2">
            <h3 className="text-muted text-xs font-semibold uppercase tracking-wide">{t("sections.quad")}</h3>
            <div className="flex gap-1.5">
              {(["quad", "quad-dominant"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setQuadMode(m)}
                  className={cn(
                    "rounded-pill flex-1 px-3 py-1.5 text-sm transition-colors",
                    quadMode === m ? "bg-accent text-[var(--accent-on)]" : "bg-panel-2 text-muted hover:text-text",
                  )}
                >
                  {t(m === "quad" ? "quad.allQuads" : "quad.quadDominant")}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5">
              {(["coarse", "medium", "fine", "edge"] as const).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuadSize(q)}
                  className={cn(
                    "rounded-pill flex-1 px-3 py-1.5 text-sm transition-colors",
                    quadSize === q ? "bg-accent text-[var(--accent-on)]" : "bg-panel-2 text-muted hover:text-text",
                  )}
                >
                  {t(`quad.${q}`)}
                </button>
              ))}
            </div>
            {quadSize === "edge" && (
              <label className="text-muted flex items-center gap-2 text-sm">
                {t("quad.edgeLength")}
                <input
                  type="number"
                  min={0.01}
                  step={0.1}
                  value={edgeSize}
                  onChange={(e) => setEdgeSize(e.target.value)}
                  className="border-line bg-panel w-24 rounded-lg border px-2 py-1 text-sm"
                />
                {t("quad.mm")}
              </label>
            )}
            <p className="text-muted text-xs">{t("quad.hint")}</p>
          </section>
        )}

        {/* Mesh quality — re-tessellation fineness (solids only). */}
        {isMeshFmt && (
          <section className="flex flex-col gap-2">
            <h3 className="text-muted text-xs font-semibold uppercase tracking-wide">
              {t("sections.quality")}
            </h3>
            <div className="flex gap-1.5">
              {(["draft", "standard", "fine"] as const).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuality(q)}
                  className={cn(
                    "rounded-pill flex-1 px-3 py-1.5 text-sm transition-colors",
                    quality === q
                      ? "bg-accent text-[var(--accent-on)]"
                      : "bg-panel-2 text-muted hover:text-text",
                  )}
                >
                  {t(`quality.${q}`)}
                </button>
              ))}
            </div>
            <p className="text-muted text-xs">{t("quality.hint")}</p>
          </section>
        )}

        {error && <p className="text-bad text-sm">{error}</p>}

        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={close} disabled={busy}>
            {t("actions.cancel")}
          </Button>
          <Button
            onClick={() => void runExport()}
            disabled={busy || (sketchMode ? !sketch : chosen.length === 0)}
          >
            {busy ? t("actions.exporting") : t("actions.export")}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
