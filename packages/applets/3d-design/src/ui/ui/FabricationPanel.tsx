"use client";

// The 3D editor's "Make" panel — where the part becomes a physical thing. 3D stays the COORDINATING
// source of truth: a part carries links to its downstream fabrication OUTPUTS (a sliced `.gcode`, an
// exported mesh, a `.cam.tsx`), and can kick off slicing here. It never imports the manufacturing tool's
// state — it links the output back. Links live on the document (@commandagi/app-3d-design/model/
// fabrication) and resolve through the References system, so they travel with the document.
//
// PART-LEVEL: outputs bind to the SELECTED body (store `selectedBody`) via the link's `partId`. Select a
// body in the viewport → Slice/Attach target just that body (its mesh alone is sliced); select nothing →
// the whole model. Every link shows its scope chip (the body name, or "model").

import { useCallback, useMemo, useState } from "react";
import { Icons } from "@commandagi/ui";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import type { ThreeDHost } from "./host";
import { meshesToStl, exportStepBodies } from "../model/io";
import {
  addFabricationLink,
  removeFabricationLink,
  fabricationLinks,
  type FabricationKind,
  type FabricationLink,
} from "@commandagi/3d-core/fabrication";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { RefFileMeta } from "@commandagi/document/references";
import type { RebuildResult } from "../model/rebuild";
import type { ShapeHandle } from "../kernel/occ/api";
import { FAB_OPERATIONS, operationById, runFabrication, type FabOperation } from "./fabApi";
import { cutFaceGcode, cutEdgesGcode } from "./planarCam";
import { useTranslations } from "../../messages";
import { CODE_CAM } from "../../fab/code";
import { effectiveBodyMeta } from "../model/body-meta";

// Resolve a selection ref → kernel handle (a face/edge is the Nth of its body's faces/edges).
function faceHandle(r: RebuildResult, bodyId: string, index: number): ShapeHandle | null {
  const body = r.bodies.find((b) => b.id === bodyId);
  return body ? (r.occ.getFaces(body.shape)[index] ?? null) : null;
}
function edgeHandle(r: RebuildResult, bodyId: string, index: number): ShapeHandle | null {
  const body = r.bodies.find((b) => b.id === bodyId);
  return body ? (r.occ.getEdges(body.shape)[index] ?? null) : null;
}

const FAB_EXTS = new Set([
  "gcode",
  "gco",
  "nc",
  "ngc",
  "tap",
  "cnc",
  "stl",
  "obj",
  "3mf",
  "glb",
  "gltf",
  "ply",
  "step",
  "stp",
  "iges",
  "igs",
  "cam.tsx",
]);

/** A file's extension; a machining setup in code (`.cam.tsx`, `.cam.py`, `.cam.rs`) is `cam.tsx` whatever its language. */
const extOf = (name: string) => (CODE_CAM.test(name) ? "cam.tsx" : (name.toLowerCase().split(".").pop() ?? ""));

function kindForName(name: string): FabricationKind {
  const ext = extOf(name);
  if (["gcode", "gco", "nc", "ngc", "tap", "cnc"].includes(ext)) return "gcode";
  if (["stl", "obj", "3mf", "glb", "gltf", "ply", "step", "stp", "iges", "igs"].includes(ext))
    return "mesh";
  if (ext === "cam.tsx") return "cam";
  return "other";
}

function newId(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `fab_${Math.random().toString(36).slice(2)}`;
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "part"
  );
}

// Operation groups, in the order the selector shows them (additive first, then subtractive, then cutting).
const GROUP_ORDER: FabOperation["group"][] = ["Print", "Drill", "Mill", "Cut"];

// `host` is passed as a PROP (not via useThreeDHost): FocusFrame renders left/right/bottom panels in the
// app-shell dock region, OUTSIDE the ThreeDHostProvider subtree, so the context isn't reachable here — App
// (which IS inside the provider) reads the host and threads it down, exactly like ProjectFilesPanel.
export function FabricationPanel({ host }: { host: ThreeDHost }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.fabrication");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const resolvedBodyMeta = useMemo(
    () => effectiveBodyMeta(doc, rebuildResult),
    [doc, rebuildResult],
  );
  const selectedBody = useStore((s) => s.selectedBody);
  const selFaces = useStore((s) => s.selFaces);
  const selEdges = useStore((s) => s.selEdges);
  const links = useMemo(() => fabricationLinks(doc), [doc]);
  const stem = host.fileName.replace(/\.[^.]+$/, "") || host.fileName;

  const bodyName = useCallback(
    (id: string | null | undefined): string | null =>
      id ? resolvedBodyMeta[id]?.name || t("outputs.defaultBodyName") : null,
    [resolvedBodyMeta, t],
  );
  // The fabrication TARGET depends on the engine: planar (laser/plasma/waterjet) cuts the SELECTED
  // face/edges; everything else works on the selected body (else the whole model).
  const hasSelection = selFaces.length > 0 || selEdges.length > 0;
  const planarTargetName = selFaces.length
    ? t("target.selectedFace")
    : selEdges.length
      ? t("target.edgesCount", { count: selEdges.length })
      : null;
  const targetName = bodyName(selectedBody);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "run" | "attach">(null);
  const [opId, setOpId] = useState(FAB_OPERATIONS[0]!.id);
  const op = operationById(opId) ?? FAB_OPERATIONS[0]!;
  const [profileId, setProfileId] = useState(op.profiles[0]!.id);
  const [candidates, setCandidates] = useState<RefFileMeta[] | null>(null);

  const GROUP_LABELS: Record<FabOperation["group"], string> = {
    Print: t("groups.print"),
    Drill: t("groups.drill"),
    Mill: t("groups.mill"),
    Cut: t("groups.cut"),
  };

  // Switching operation resets the profile to that operation's first (profiles are op-specific).
  const changeOp = useCallback((id: string) => {
    setOpId(id);
    const next = operationById(id);
    if (next) setProfileId(next.profiles[0]!.id);
  }, []);

  // Commit a document mutation and wait for it to be written into the code, so links are durable (a sliced output
  // shouldn't need a manual Ctrl+S to survive).
  const persist = useCallback(
    async (next: ThreeDDocument) => {
      useStore.getState().commitDoc(next, "fabrication");
      if (host.canEdit) await host.onSave().catch(() => setError(t("errors.saveLinkFailed")));
    },
    [host, t],
  );

  const detach = useCallback(
    (id: string) => void persist(removeFabricationLink(useStore.getState().doc, id)),
    [persist],
  );

  // Link a file as an output, bound by default to the CURRENT target (the selected body, else the doc).
  const linkFile = useCallback(
    (f: { id: string; name: string }, extra?: Partial<FabricationLink>) => {
      const partId =
        "partId" in (extra ?? {}) ? extra!.partId : (useStore.getState().selectedBody ?? undefined);
      const link: FabricationLink = {
        id: newId(),
        fileId: f.id,
        fileName: f.name,
        kind: kindForName(f.name),
        partId,
        createdAt: Date.now(),
        ...extra,
      };
      return persist(addFabricationLink(useStore.getState().doc, link));
    },
    [persist],
  );

  // ── Attach an existing Drive file as an output ──────────────────────────────────
  const openAttach = useCallback(async () => {
    if (!host.listFiles) return;
    setBusy("attach");
    setError(null);
    try {
      const all = await host.listFiles("accessible");
      const linked = new Set(fabricationLinks(useStore.getState().doc).map((l) => l.fileId));
      setCandidates(
        all.filter(
          (f) => FAB_EXTS.has(extOf(f.name)) && !linked.has(f.id),
        ),
      );
    } catch {
      setError(t("errors.listFilesFailed"));
    } finally {
      setBusy(null);
    }
  }, [host, t]);

  // ── Run the operation on the target → G-code → save + link ────
  // Planar (laser/plasma/waterjet) needs a face/edge selection; server ops need a solid body.
  const canProduce =
    !!rebuildResult &&
    host.canEdit &&
    !!host.onExportFile &&
    (op.engine === "planar" ? hasSelection : rebuildResult.bodies.length > 0);
  const produce = useCallback(async () => {
    const rr = useStore.getState().rebuildResult;
    if (!rr) {
      setError(t("errors.modelNotReady"));
      return;
    }

    // ── Planar 2D cut (laser / plasma / waterjet): generated IN-BROWSER from the selected face/edges. ──
    if (op.engine === "planar") {
      const faces = useStore.getState().selFaces;
      const edges = useStore.getState().selEdges;
      if (!faces.length && !edges.length) {
        setError(t("hints.selectFace"));
        return;
      }
      const profile = op.profiles.find((p) => p.id === profileId);
      if (!profile?.cut) {
        setError(t("errors.noProfileParams"));
        return;
      }
      setBusy("run");
      setError(null);
      try {
        const header = `${op.label} · ${profile.label}`;
        let gcode: string | null = null;
        let partId: string | undefined;
        if (faces.length) {
          const f = faces[0]!;
          partId = f.bodyId;
          const fh = faceHandle(rr, f.bodyId, f.faceIndex);
          gcode = fh ? cutFaceGcode(rr.occ, fh, profile.cut, header) : null;
        } else {
          partId = edges[0]?.bodyId;
          const ehs = edges
            .map((e) => edgeHandle(rr, e.bodyId, e.edgeIndex))
            .filter((x): x is ShapeHandle => !!x);
          gcode = ehs.length ? cutEdgesGcode(rr.occ, ehs, profile.cut, header) : null;
        }
        if (!gcode) {
          setError(t("errors.no2dProfile"));
          return;
        }
        const created = host.onExportFile
          ? await host.onExportFile(gcode, `${stem}-${op.id}.nc`, "text/x.gcode")
          : null;
        if (!created) {
          setError(t("errors.cutSaveFailed"));
          return;
        }
        await linkFile(created, {
          kind: "gcode",
          partId,
          operation: op.id,
          source: "cam",
          machine: profile.machine,
          material: profile.material,
          profile: profile.label,
        });
        host.onOpenPart?.(created.id);
      } catch (e) {
        setError(e instanceof Error ? e.message : t("errors.cutFailedFallback"));
      } finally {
        setBusy(null);
      }
      return;
    }

    // ── Server engines (slicer / cam) — export STL/STEP of the target body and POST it. ──
    const target = useStore.getState().selectedBody;
    if (rr.bodies.length === 0) {
      setError(t("errors.nothingToMake"));
      return;
    }
    // Export the target geometry: a mesh (STL) for additive, exact B-rep (STEP) for subtractive/cutting.
    let geometry: Uint8Array | string;
    if (op.geometry === "stl") {
      const meshes = target ? rr.meshes.filter((m) => m.id === target) : rr.meshes;
      if (meshes.length === 0) {
        setError(t("errors.noMesh"));
        return;
      }
      geometry = meshesToStl(meshes);
    } else {
      const step = exportStepBodies(rr, target);
      if (!step) {
        setError(t("errors.stepExportFailed"));
        return;
      }
      geometry = step;
    }
    setBusy("run");
    setError(null);
    try {
      const result = await runFabrication(op, geometry, profileId);
      if (!result.ok || !result.gcode) {
        const envVar = op.method === "additive" ? "SLICER_URL" : "CAM_URL";
        setError(
          result.notConfigured
            ? t("errors.notConfigured", { label: op.label, envVar })
            : (result.error ?? t("errors.verbFailedFallback", { verb: op.verb })),
        );
        return;
      }
      const profile = op.profiles.find((p) => p.id === profileId);
      const tName = target ? resolvedBodyMeta[target]?.name || t("outputs.defaultBodyName") : null;
      const ext = op.method === "additive" ? "gcode" : "nc";
      const opSlug = op.id.replace(/_/g, "-");
      const outName = tName
        ? `${stem}-${slug(tName)}-${opSlug}.${ext}`
        : `${stem}-${opSlug}.${ext}`;
      const created = host.onExportFile
        ? await host.onExportFile(result.gcode, outName, "text/x.gcode")
        : null;
      if (!created) {
        setError(t("errors.gcodeSaveFailed", { verb: op.verb }));
        return;
      }
      await linkFile(created, {
        kind: "gcode",
        partId: target ?? undefined,
        operation: op.id,
        source: op.method === "additive" ? "slicer" : "cam",
        machine: profile?.machine,
        material: profile?.material,
        profile: profile?.label,
      });
      host.onOpenPart?.(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("errors.verbFailedFallback", { verb: op.verb }));
    } finally {
      setBusy(null);
    }
  }, [op, profileId, stem, host, linkFile, resolvedBodyMeta, t]);

  const iconFor = (kind: FabricationKind) =>
    kind === "gcode" || kind === "mesh" ? (
      <Icons.Box className="h-4 w-4" />
    ) : (
      <Icons.FileText className="h-4 w-4" />
    );

  return (
    // Flows in-line like the other Studio sections (a full-height flex child among natural-height
    // siblings collapsed the shared scroll column and overlapped the next panel).
    <Section id="fabrication" title={t("title")} defaultOpen={false}>
      <div className="border-line flex flex-col border-b text-sm">
        {error && (
          <div className="border-line bg-panel text-warn flex items-start gap-2 border-b px-3 py-2 text-xs">
            <Icons.Info className="mt-px h-4 w-4 shrink-0" />
            <span className="flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label={t("error.dismissLabel")}
              className="text-text-soft hover:text-text"
            >
              <Icons.X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Target — planar cuts the selected face/edges; other ops work on the selected body (else model). */}
        <div className="border-line flex items-center gap-1.5 border-b px-3 py-2 text-[12px]">
          <Icons.Box className="text-muted h-3.5 w-3.5 shrink-0" />
          <span className="text-text-soft">{t("making.label")}</span>
          <span className="text-text min-w-0 flex-1 truncate font-medium">
            {op.engine === "planar"
              ? (planarTargetName ?? t("making.selectPrompt"))
              : (targetName ?? t("making.wholeModel"))}
          </span>
        </div>

        {/* Fabricate — pick an operation (print / drill / mill / cut) + a profile, then run it. */}
        <div className="border-line border-b px-3 py-3">
          <select
            value={opId}
            onChange={(e) => changeOp(e.target.value)}
            disabled={busy !== null}
            className="border-line bg-panel text-text focus:border-accent mb-2 w-full rounded-md border px-2 py-1.5 text-[13px] outline-none"
            aria-label={t("operationSelect.ariaLabel")}
          >
            {GROUP_ORDER.map((g) => (
              <optgroup key={g} label={GROUP_LABELS[g]}>
                {FAB_OPERATIONS.filter((o) => o.group === g).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <select
            value={profileId}
            onChange={(e) => setProfileId(e.target.value)}
            disabled={busy !== null}
            className="border-line bg-panel text-text focus:border-accent mb-2 w-full rounded-md border px-2 py-1.5 text-[13px] outline-none"
            aria-label={t("profileSelect.ariaLabel")}
          >
            {op.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void produce()}
            disabled={!canProduce || busy !== null}
            className="bg-accent text-accent-on inline-flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-[13px] font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy === "run" ? (
              <Icons.Spinner className="h-4 w-4 animate-spin" />
            ) : (
              <Icons.Box className="h-4 w-4" />
            )}
            {busy === "run"
              ? t("produceButton.running", { verb: op.verb })
              : op.engine === "planar"
                ? hasSelection
                  ? t("produceButton.cutSelection", {
                      verb: op.verb,
                      target: planarTargetName ?? t("making.selectPrompt"),
                    })
                  : t("produceButton.selectFaceToCut")
                : targetName
                  ? t("produceButton.produceBody", { verb: op.verb })
                  : t("produceButton.produceWhole", { verb: op.verb })}
          </button>
          {!canProduce &&
            (op.engine === "planar" ? (
              <p className="text-text-soft mt-1.5 text-[11px]">{t("hints.selectFace")}</p>
            ) : (
              <p className="text-text-soft mt-1.5 text-[11px]">{t("hints.needsGeometry")}</p>
            ))}
          {op.engine === "cam" && (
            <p className="text-text-soft mt-1.5 text-[11px]">{t("hints.camServer")}</p>
          )}
          {op.engine === "planar" && (
            <p className="text-text-soft mt-1.5 text-[11px]">{t("hints.planarNote")}</p>
          )}
        </div>

        {/* Linked outputs */}
        <div className="cagi-scroll">
          <div className="flex items-center justify-between px-3 py-2">
            <span className="text-text-soft text-[11px] font-semibold uppercase tracking-wide">
              {t("outputs.header")}
            </span>
            {host.listFiles && (
              <button
                type="button"
                onClick={() => void openAttach()}
                disabled={busy !== null}
                className="text-muted hover:bg-panel-2 hover:text-text inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] transition"
              >
                <Icons.Plus className="h-3.5 w-3.5" /> {t("outputs.attachButton")}
              </button>
            )}
          </div>

          {links.length === 0 && candidates === null && (
            <p className="text-text-soft px-3 pb-3 text-[12px]">{t("outputs.empty")}</p>
          )}

          {links.map((l) => {
            const scope = l.partId ? bodyName(l.partId) : t("outputs.scopeModel");
            const isTarget = (l.partId ?? null) === (selectedBody ?? null);
            return (
              <div
                key={l.id}
                className="hover:bg-panel-2 group flex items-center gap-2 px-3 py-1.5"
              >
                <span className="text-muted shrink-0">{iconFor(l.kind)}</span>
                <button
                  type="button"
                  onClick={() => host.onOpenPart?.(l.fileId)}
                  disabled={!host.onOpenPart}
                  title={host.onOpenPart ? t("outputs.openTitle") : undefined}
                  className="text-text min-w-0 flex-1 truncate text-left text-[13px] enabled:hover:underline disabled:cursor-default"
                >
                  {l.fileName ?? l.fileId}
                  {(l.machine || l.profile) && (
                    <span className="text-text-soft ml-1 text-[11px]">
                      {t("outputs.profileSuffix", { value: l.profile ?? l.machine ?? "" })}
                    </span>
                  )}
                </button>
                <span
                  className={`rounded-pill shrink-0 px-1.5 py-0.5 text-[10px] ${isTarget ? "bg-accent-soft text-accent" : "bg-panel-2 text-text-soft"}`}
                  title={l.partId ? t("outputs.scopeBoundTitle") : t("outputs.scopeWholeTitle")}
                >
                  {scope}
                </span>
                {host.canEdit && (
                  <button
                    type="button"
                    onClick={() => detach(l.id)}
                    aria-label={t("outputs.detachLabel")}
                    className="text-text-soft hover:text-bad shrink-0 opacity-0 transition group-hover:opacity-100"
                  >
                    <Icons.X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}

          {/* Attach picker — the picked file binds to the current target (selected body / model). */}
          {candidates !== null && (
            <div className="border-line mx-3 my-2 rounded-md border">
              <div className="border-line text-text-soft flex items-center justify-between border-b px-2.5 py-1.5 text-[11px]">
                <span>
                  {t("attachPicker.linkTo", { target: targetName ?? t("attachPicker.theModel") })}
                </span>
                <button
                  type="button"
                  onClick={() => setCandidates(null)}
                  aria-label={t("attachPicker.closeLabel")}
                  className="hover:text-text"
                >
                  <Icons.X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="cagi-scroll max-h-48 overflow-y-auto">
                {candidates.length === 0 ? (
                  <p className="text-text-soft px-2.5 py-2 text-[12px]">{t("attachPicker.empty")}</p>
                ) : (
                  candidates.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setCandidates(null);
                        void linkFile({ id: f.id, name: f.name });
                      }}
                      className="text-text hover:bg-panel-2 flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[13px]"
                    >
                      {iconFor(kindForName(f.name))}
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}
