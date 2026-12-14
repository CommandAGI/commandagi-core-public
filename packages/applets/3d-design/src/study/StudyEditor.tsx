"use client";
/**
 * THE 3D APP'S STUDY MODE — a study of a part in code, `<name>.study.tsx` (docs/formats.md § studies): the part it
 * names, built as the 3D editor builds it; what holds it and what loads it, picked on its faces; its material, mesh and
 * criteria; and, after a run, the answers beside it.
 *
 * The study is code: the mode opens the file with the one session loop (`useCodeSession`, as the CAM and slicing modes
 * do), and every edit in the tree or in the view is written into the file at once. A file the mode cannot read, or an
 * edit the code cannot say, is refused with the reason.
 *
 * **Run** runs the sweep in the page: a structural study's (adapters/study-run.js `runStudy`) exports the part as STEP
 * by the 3D service and solves each mesh level of each load case by the fea kernel; a flow study's
 * (adapters/flow-run.js `runFlowSweep`) cuts the part into its inlets, outlets and walls by the 3D service and solves
 * every level by the flow kernel (OpenFOAM), both through the local host. The runs are written beside the study through
 * this document's folder (`writeSibling`). The view then shows the newest sweep's verdict, checks and convergence, and
 * the finest level's field: on the part (stress, displacement), or on the plane through the fluid (pressure, speed). A
 * run names the person signed in here and this page's replica.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icons } from "@commandagi/ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { CodeSourceBanners, FocusFrame, LoadingScreen } from "@commandagi/appkit-ui";
import { useCodeSession, useCodeWatch } from "@commandagi/appkit-ui/codeSession";
import { runInWorker } from "@commandagi/document/code";
import type { Declared } from "@commandagi/document/code/documents";
import type { PanelControl } from "@commandagi/appkit-ui/regions/panelActions";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { studyProblems, type CheckRecord } from "@commandagi/world/studies.js";
import { runStudy } from "@commandagi/adapters/study-run.js";
import { runFlowSweep, surfacesRequest } from "@commandagi/adapters/flow-run.js";
import { kernelFile } from "@commandagi/world/kernels.js";
import { CODE_STUDY, fabCode } from "../fab/code";
import { CODE_THREED } from "../ui/model/code-source";
import { facePickProblem } from "../ui/model/face-picks";
import { gradeRow, materialRows, studyMaterialTables } from "../ui/model/search-path";
import {
  ARM_DESIGN,
  coarseCells,
  emptyStudy,
  studyOfKind,
  isEmptyStudy,
  STEP_RESPONSE,
  fieldRange,
  fieldValues,
  heat,
  newestSweep,
  nextEndId,
  nextId,
  parseStudy,
  FLOW_QUANTITIES,
  QUANTITY_UNITS,
  STRUCTURAL_QUANTITIES,
  studyIds,
  surfaceFileOf,
  partDiagonal,
  partBounds,
  pickKey,
  pickOf,
  type FacePick,
  type PickAnswer,
  type Picked,
  type Field,
  type FieldQuantity,
  type PartBody,
  type PartFace,
  type RunJson,
  type Study,
  type Vec3,
} from "./model";
import { buildPart, type BuiltPart } from "./part";
import { StudyPanel, addLoad } from "./StudyPanel";
import { FlowPanel } from "./FlowPanel";
import { StepResponseStudy } from "./StepResponseStudy";
import { ArmDesignStudy } from "./ArmDesignStudy";
import { StudyResults, type LevelProgress, type SweepEvidence } from "./StudyResults";
import { StudyView, ROLE_COLORS, type FaceRole, type ShownField, type ViewDirection } from "./StudyView";
import { useTranslations } from "./messages";
import { studySink } from "./sink";

/** The host's door for studies (react/host.jsx `studies`): the fea and flow kernels, who runs a study and this page's replica. */
export interface StudiesDoor {
  solve(op: string, files: Record<string, string>, params: Record<string, unknown>, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }>;
  flow?(op: string, files: Record<string, string>, params: Record<string, unknown>, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }>;
  principal(): string;
  replica: string;
}
type StudyProps = EditorSurfaceProps & { studies?: StudiesDoor };

type LoadState = { phase: "loading" } | { phase: "error"; message: string } | { phase: "ready"; study: Study };
type PartState = { phase: "none" } | { phase: "building" } | { phase: "error"; message: string } | { phase: "ready"; part: BuiltPart };
interface Chosen {
  body: string;
  index: number;
  pick: FacePick;
  planar: boolean;
  normal: Vec3;
}
interface Shown {
  sweep: SweepEvidence;
  id: string;
}

const decode = (b: ArrayBuffer | null) => (b ? new TextDecoder().decode(b) : null);

export default function StudyEditor({
  url,
  fileName,
  canEdit: canEditFile,
  onRename,
  onClose,
  onReady,
  fileId,
  readSibling,
  siblingAddress,
  siblingVersion,
  writeSibling,
  appendSibling,
  watchFile,
  onOpenPart,
  listFiles,
  readFileById,
  listFolder,
  observeThreeD,
  threeDOp,
  studies,
}: StudyProps) {
  const t = useTranslations("editors.study.studyEditor");
  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [part, setPart] = useState<PartState>({ phase: "none" });
  const [tables, setTables] = useState<{ address: string; text: string }[]>([]);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [view, setView] = useState<{ direction: ViewDirection; nonce: number }>({ direction: "iso", nonce: 0 });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<LevelProgress[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [surfaces, setSurfaces] = useState<{ phase: "making" } | { phase: "made"; files: string[] } | null>(null);
  const [field, setField] = useState<Field | null>(null);
  const [fieldCase, setFieldCase] = useState<string | null>(null);
  const [quantity, setQuantity] = useState<FieldQuantity>("vonMises");
  const [showField, setShowField] = useState(true);
  const readySignalled = useRef(false);

  const study = state.phase === "ready" ? state.study : null;
  // A flow study (kind="flow") picks an inlet and an outlet on the fluid's body; a structural study fixes and loads its part.
  const flow = study?.kind === "flow";
  const onlyBody = flow ? study?.fluid?.body : study?.material?.body;
  const studyRef = useRef<Study | null>(null);
  studyRef.current = study;

  // ─── The study is code: the one session loop opens, refuses, writes, runs again, watches ─────────────────────────
  const codeFile = CODE_STUDY.test(fileName);
  const canEdit = canEditFile && codeFile && !!writeSibling;
  const fab = useMemo(() => fabCode("study", fileName, parseStudy, emptyStudy, runInWorker), [fileName]);
  const code = useCodeSession<Study, Declared>({
    enabled: codeFile,
    fileName,
    read: async (name) => (await readSibling(name).catch(() => null)) ?? (await fetch(url).then((r) => r.text())),
    write: writeSibling,
    watchFile,
    run: fab.run,
    view: fab.view,
    writeBack: fab.writeBack,
    same: fab.same,
    shown: () => studyRef.current,
    show: (next) => {
      studyRef.current = next;
      setState({ phase: "ready", study: next });
    },
  });
  const codeRef = useRef(code);
  codeRef.current = code;
  useCodeWatch(code.session, codeFile && state.phase === "ready");

  useEffect(() => {
    let live = true;
    setState({ phase: "loading" });
    const opened: Promise<Study> = codeFile ? codeRef.current.open() : Promise.reject(new Error(t("notAStudy")));
    opened.then(
      (s) => live && setState({ phase: "ready", study: s }),
      (err: unknown) => live && setState({ phase: "error", message: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, codeFile]);

  useEffect(() => {
    if (state.phase === "loading" || readySignalled.current) return;
    readySignalled.current = true;
    onReady?.();
  }, [state.phase, onReady]);

  // ─── The materials tables along the study's search path: its folder's, each above it, the user level's, then shipped
  useEffect(() => {
    let live = true;
    void studyMaterialTables({ listFolder, readSibling }).then((found) => live && setTables(found));
    return () => {
      live = false;
    };
  }, [listFolder, readSibling]);
  // The rows of those tables, nearest first: the grade list and the row the panel shows come from the same reading the
  // runner uses, so a quoted id or a table's own column order cannot make the panel and a run differ.
  const rows = useMemo(() => materialRows(tables).rows, [tables]);
  const grades = useMemo(() => [...new Set(rows.map((r) => r.id))], [rows]);

  // ─── The part the study names, built by the 3D service ──────────────────────────────────────────────────────────
  const partName = study?.part ?? "";
  const observe = useMemo(
    () =>
      observeThreeD
        ? (docText: string, digest: string, signal?: AbortSignal) =>
            observeThreeD(partName, docText, digest, signal) as Promise<{ observation: DocumentObservation; meshes: BodyMeshTransfer[] } | null>
        : undefined,
    [observeThreeD, partName],
  );
  // A step-response or an arm-design study's part is a machine, not a 3D document: ./StepResponseStudy and
  // ./ArmDesignStudy read it.
  const stepResponse = study?.kind === STEP_RESPONSE || study?.kind === ARM_DESIGN;
  useEffect(() => {
    let live = true;
    setChosen(null);
    if (!partName || stepResponse) return setPart({ phase: "none" });
    if (!CODE_THREED.test(partName)) return setPart({ phase: "error", message: t("partNotThreeD", { name: partName }) });
    setPart({ phase: "building" });
    void (async () => {
      const text = decode(await readSibling(partName).catch(() => null));
      if (!live) return;
      if (text === null) return setPart({ phase: "error", message: t("partNotFound", { name: partName }) });
      try {
        const built = await buildPart(partName, text, readSibling, observe, { addressOf: siblingAddress, versionOf: siblingVersion });
        if (!live) return;
        if (!built.bodies.length) return setPart({ phase: "error", message: built.errors.length ? built.errors.join("; ") : t("partHasNoSolid", { name: partName }) });
        setPart({ phase: "ready", part: built });
      } catch (e) {
        if (live) setPart({ phase: "error", message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      live = false;
    };
  }, [partName, stepResponse, readSibling, siblingAddress, siblingVersion, observe, t]);
  const bodies = useMemo(() => (part.phase === "ready" ? part.part.bodies : []), [part]);

  // ─── Edits ──────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Take an edit. The code is asked first: an edit it cannot say is never taken, and a taken one is written into the file. */
  const patch = useCallback((update: (s: Study) => Study) => {
    const current = studyRef.current;
    if (!current) return;
    const next = update(current);
    if (codeRef.current.refusal(next)) return;
    studyRef.current = next;
    setState({ phase: "ready", study: next });
    codeRef.current.edited(next);
  }, []);

  const onPick = useCallback(
    (body: PartBody, face: PartFace, point: Vec3) => {
      setShowField(false);
      setChosen((c) => (c?.body === body.id && c.index === face.index ? null : { body: body.id, index: face.index, pick: pickOf(body, face, point, partDiagonal(bodies)), planar: face.planar, normal: face.normal }));
    },
    [bodies],
  );

  // ─── Which faces each pick finds: the 3D kernel answers (its `faces` op), the view draws that ───────────────────
  const [answers, setAnswers] = useState<{ part: BuiltPart; byPick: Map<string, PickAnswer> } | null>(null);
  const picks = useMemo(() => {
    const out = new Map<string, FacePick>();
    for (const f of study?.fixtures ?? []) if (f.faces) out.set(pickKey(f.faces), f.faces);
    for (const c of study?.loadCases ?? []) for (const l of c.loads ?? []) if (l.faces) out.set(pickKey(l.faces), l.faces);
    for (const e of [...(study?.inlets ?? []), ...(study?.outlets ?? [])]) if (e.faces) out.set(pickKey(e.faces), e.faces);
    return out;
  }, [study]);
  const built = part.phase === "ready" ? part.part : null;
  // The picks as one text: an edit of anything else in the study asks nothing.
  const picksSig = [...picks.keys()].join("\u0000");
  useEffect(() => {
    if (!built || !picks.size) return;
    const keys = [...picks.keys()];
    const answer = (list: PickAnswer[]) => setAnswers((a) => ({ part: built, byPick: new Map([...(a?.part === built ? a.byPick : []), ...keys.map((k, i) => [k, list[i]!] as const)]) }));
    if (!threeDOp) return answer(keys.map(() => ({ refused: t("noFacesService") })));
    const controller = new AbortController();
    // An edit of a pick (a typed number, a drag) settles before the kernel is asked.
    const timer = setTimeout(() => {
      void built
        .request()
        .then((request) => threeDOp("faces", { ...request, picks: [...picks.values()], ...(onlyBody ? { bodies: [onlyBody] } : {}) }, controller.signal) as Promise<{ picks?: PickAnswer[] }>)
        .then(
          (r) => !controller.signal.aborted && answer(Array.isArray(r?.picks) ? r.picks : keys.map(() => ({ refused: t("noFacesService") }))),
          (e: unknown) => !controller.signal.aborted && answer(keys.map(() => ({ refused: e instanceof Error ? e.message : String(e) }))),
        );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, picksSig, threeDOp, onlyBody, t]);
  const answerOf = useCallback((pick: FacePick | undefined) => (pick && answers?.part === built ? answers.byPick.get(pickKey(pick)) : undefined), [answers, built]);

  /** Which faces each record picks, as the kernel answered: the view colours them. */
  const roles = useMemo(() => {
    const out = new Map<string, FaceRole>();
    if (!study || !bodies.length) return out;
    const mark = (pick: FacePick | undefined, role: FaceRole) => {
      const a = answerOf(pick);
      for (const f of a && "faces" in a ? a.faces : []) {
        const key = `${f.body}#${f.index}`, was = out.get(key);
        out.set(key, was && was !== role ? "both" : role);
      }
    };
    for (const f of study.fixtures ?? []) mark(f.faces, "fixture");
    for (const c of study.loadCases ?? []) for (const l of c.loads ?? []) mark(l.faces, "load");
    for (const i of study.inlets ?? []) mark(i.faces, "inlet");
    for (const o of study.outlets ?? []) mark(o.faces, "outlet");
    if (chosen) out.set(`${chosen.body}#${chosen.index}`, "selected");
    return out;
  }, [study, bodies, chosen, answerOf]);
  const pickedCount = useCallback((pick: FacePick | undefined): Picked => {
    const a = answerOf(pick);
    return !a ? null : "refused" in a ? { refused: a.refused } : { count: a.faces.length };
  }, [answerOf]);

  const lastCase = (s: Study) => (s.loadCases ?? []).at(-1)?.id;
  const addOnChosen = useCallback(
    (what: "fixture" | "force" | "pressure") => {
      if (!chosen) return;
      patch((s) => {
        if (what === "fixture") return { ...s, fixtures: [...(s.fixtures ?? []), { id: nextIdOf("fixture", s), type: "fixed", faces: chosen.pick }] };
        const withCase = lastCase(s) ? s : { ...s, loadCases: [...(s.loadCases ?? []), { id: nextIdOf("case", s) }] };
        return addLoad(withCase, lastCase(withCase)!, what, chosen.pick);
      });
      setChosen(null);
    },
    [chosen, patch],
  );
  /** A new inlet or outlet of a flow study on the face chosen; an inlet starts at 0.5 m/s until the person says otherwise. */
  const flowOnChosen = useCallback(
    (what: "inlet" | "outlet") => {
      if (!chosen) return;
      patch((s) =>
        what === "inlet"
          ? { ...s, inlets: [...(s.inlets ?? []), { id: nextEndId("inlet", s), faces: chosen.pick, velocity: 0.5 }] }
          : { ...s, outlets: [...(s.outlets ?? []), { id: nextEndId("outlet", s), faces: chosen.pick }] },
      );
      setChosen(null);
    },
    [chosen, patch],
  );
  const endsPicked = !!study?.inlets?.length && !!study?.outlets?.length && [...(study?.inlets ?? []), ...(study?.outlets ?? [])].every((e) => !!e.faces);

  // ─── A flow study's surfaces: the 3D kernel cuts the fluid's body into inlet, outlet and walls, as STL beside it ──
  const makeSurfaces = useCallback(async () => {
    const s = studyRef.current;
    if (!s?.inlets?.length || !s.outlets?.length || part.phase !== "ready") return;
    if (!threeDOp || !writeSibling) {
      setFailure(t("surfacesUnavailable"));
      return;
    }
    setFailure(null);
    setSurfaces({ phase: "making" });
    try {
      await codeRef.current.settled();
      const request = await part.part.request();
      const r = (await threeDOp("surfaces", { ...request, ...surfacesRequest(s) })) as { patches?: { name: string; stl: string }[]; bounds?: [Vec3, Vec3] } | null;
      if (!Array.isArray(r?.patches) || !r.bounds) throw new Error(t("noSurfaces"));
      const name = fileName.split("/").pop() ?? fileName;
      const files: string[] = [];
      for (const p of r.patches) {
        const file = surfaceFileOf(name, p.name);
        await writeSibling(file, p.stl, "model/stl");
        files.push(file);
      }
      // The block's cells follow the part's size until the person says them.
      const bounds = r.bounds;
      if (!s.flowMesh?.cells) patch((x) => ({ ...x, flowMesh: { ...x.flowMesh, cells: coarseCells(bounds) } }));
      setSurfaces({ phase: "made", files });
    } catch (e) {
      setSurfaces(null);
      setFailure(t("surfacesFailed", { reason: e instanceof Error ? e.message : String(e) }));
    }
  }, [part, threeDOp, writeSibling, fileName, patch, t]);

  // ─── Results: the newest sweep beside the study, and its finest level's field ───────────────────────────────────
  const loadSweep = useCallback(async () => {
    const runs: RunJson[] = [];
    for (const f of (await listFiles?.("project").catch(() => [])) ?? []) {
      if (!/^runs\/[^/]+\/run\.json$/.test(f.id)) continue;
      try {
        const r = JSON.parse(decode((await readFileById?.(f.id).catch(() => null)) ?? null) ?? "null") as RunJson | null;
        if (r) runs.push(r);
      } catch {
        // A run.json that does not parse is not a sweep of this study.
      }
    }
    const newest = newestSweep(runs, fileName.split("/").pop() ?? fileName);
    if (!newest) return setShown(null);
    const text = decode(await readSibling(`runs/${newest.id}/evidence/checks.json`).catch(() => null));
    if (!text) return setShown(null);
    setShown({ sweep: JSON.parse(text) as SweepEvidence, id: newest.id });
  }, [listFiles, readFileById, readSibling, fileName]);
  useEffect(() => {
    if (state.phase === "ready") void loadSweep();
    // The newest sweep is read when the study opens and after each run, not on each edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase === "ready", loadSweep]);

  const cases = useMemo(() => (study?.loadCases ?? []).map((c) => c.id), [study]);
  const finest = shown?.sweep.levels.at(-1) ?? null;
  const caseShown = fieldCase && cases.includes(fieldCase) ? fieldCase : (cases[0] ?? null);
  // A structural sweep's field is its finest level's, per load case; a flow sweep's is the sweep's own, on its plane.
  const fieldFile = flow ? (shown && (shown.sweep as { field?: string }).field ? `runs/${shown.id}/evidence/field.json` : null) : finest && caseShown ? `runs/${finest}/evidence/${caseShown}/field.json` : null;
  const quantities = flow ? FLOW_QUANTITIES : STRUCTURAL_QUANTITIES;
  const quantityShown = quantities.includes(quantity) ? quantity : quantities[0]!;
  useEffect(() => {
    let live = true;
    setField(null);
    if (!fieldFile) return;
    void readSibling(fieldFile)
      .catch(() => null)
      .then((b) => {
        const text = decode(b ?? null);
        if (!live || !text) return;
        setField(JSON.parse(text) as Field);
        setShowField(true);
      });
    return () => {
      live = false;
    };
  }, [fieldFile, readSibling]);
  const shownField: ShownField | null = useMemo(() => {
    if (!field || !showField) return null;
    const values = fieldValues(field, quantityShown);
    return { positions: field.positions, triangles: field.triangles, values, ...fieldRange(values) };
  }, [field, quantityShown, showField]);

  // ─── Run ────────────────────────────────────────────────────────────────────────────────────────────────────────
  // The part's bounds are read from the rebuild, so a fixture or criterion region that lies outside the part is caught
  // here rather than by the level, after meshing and a solve.
  const bounds = useMemo(() => (part.phase === "ready" ? partBounds(part.part.bodies) : null), [part]);
  // The faces the kernel answered are the second reading a fixture's region is judged by: a region inside the part's
  // bounds that reaches none of its own faces holds no node either, and the runner refuses it before any level is meshed.
  const problems: CheckRecord[] = useMemo(
    () => (study ? studyProblems(study, tables, { facePick: facePickProblem, bounds: bounds ?? undefined, faces: (pick) => answerOf(pick as FacePick) }) : []),
    [study, tables, bounds, answerOf],
  );
  const blocking = problems.some((p) => p.status === "fail") || part.phase !== "ready";

  const run = useCallback(async () => {
    const s = studyRef.current;
    if (!s || part.phase !== "ready") return;
    const isFlow = s.kind === "flow";
    if (!studies || !threeDOp || !writeSibling || (isFlow && !studies.flow)) {
      setFailure(t(isFlow ? "runUnavailableFlow" : "runUnavailable"));
      return;
    }
    setRunning(true);
    setFailure(null);
    setProgress([]);
    try {
      await codeRef.current.settled();
      const name = fileName.split("/").pop() ?? fileName;
      // The part with the files it places: what both the STEP export and the face picks are asked of.
      const request = await part.part.request();
      // The folder that holds runs/: this study's, written through the document's own door. A host that can append
      // grows each stream's records.jsonl in place; one that cannot gets the whole file on every record (./sink).
      const sink = studySink({ writeSibling, ...(appendSibling ? { appendSibling } : {}) });
      const inputs = { study: { ref: name, id: (await kernelFile(codeRef.current.text())).id }, part: { ref: s.part, id: (await kernelFile(part.part.text)).id } };
      if (isFlow) {
        // The kernel solves every level in one call: the levels arrive together, with the verdict.
        await runFlowSweep(sink, {
          study: s,
          studyRef: `../../${name}`,
          name,
          inputs,
          surfaces: (asked) => threeDOp("surfaces", { ...request, ...asked }),
          solve: (files, params) => studies.flow!("solve", files, params),
          principal: studies.principal(),
          replica: studies.replica,
        });
        await loadSweep();
        return;
      }
      await runStudy(sink, {
        study: s,
        studyRef: `../../${name}`,
        name,
        materials: tables,
        inputs,
        // Decks and raw results can exceed the host's JSON response limit; the view reads the finest field.
        keep: "field",
        exportStep: async ({ bodies: only }) => {
          const r = (await threeDOp("export", { ...request, format: "step", ...(only ? { bodies: only } : {}) })) as { content?: string } | null;
          if (typeof r?.content !== "string" || !r.content) throw new Error(t("noStep"));
          return { text: r.content };
        },
        faces: async (asked, { bodies: only }) => {
          const r = (await threeDOp("faces", { ...request, picks: asked, ...(only ? { bodies: only } : {}) })) as { picks?: PickAnswer[] } | null;
          if (!Array.isArray(r?.picks)) throw new Error(t("noFacesService"));
          return r.picks as never;
        },
        solve: ({ step, study: studyText, params }) => studies.solve("solve", { step, study: studyText }, params),
        principal: studies.principal(),
        replica: studies.replica,
        onLevel: (lv, loadCase, entry) =>
          setProgress((p) => [
            ...p,
            {
              level: lv.level,
              size: lv.size,
              loadCase,
              ...(entry.result ? { nodes: entry.result.level?.nodes, seconds: entry.result.solver?.seconds } : { refusal: String(entry.refusal?.reason ?? entry.refusal?.error ?? "") }),
            },
          ]),
      });
      await loadSweep();
    } catch (e) {
      setFailure(t("runFailed", { reason: e instanceof Error ? e.message : String(e) }));
    } finally {
      setRunning(false);
    }
  }, [part, studies, threeDOp, writeSibling, appendSibling, fileName, tables, loadSweep, t]);

  const headerActions: PanelControl[] = useMemo(() => {
    if (!canEdit) return [];
    // A flow study's surfaces come first: until they set the block's cells, Run is blocked and Make surfaces is the
    // main control.
    const meshed = !flow || !!study?.flowMesh?.cells;
    const runAction: PanelControl = {
      id: "run",
      label: running ? t("running") : t("run"),
      hint: flow ? t("runHintFlow") : t("runHint"),
      icon: <Icons.Play className="h-4 w-4" />,
      emphasis: meshed ? "primary" : "normal",
      disabled: running || blocking,
      onSelect: () => void run(),
    };
    if (!flow) return [runAction];
    return [
      {
        id: "surfaces",
        label: surfaces?.phase === "making" ? t("makingSurfaces") : t("makeSurfaces"),
        hint: t("makeSurfacesHint"),
        emphasis: meshed ? "normal" : "primary",
        icon: <Icons.Download className="h-4 w-4" />,
        disabled: surfaces?.phase === "making" || part.phase !== "ready" || !endsPicked,
        onSelect: () => void makeSurfaces(),
      },
      runAction,
    ];
  }, [canEdit, flow, surfaces, part.phase, endsPicked, study?.flowMesh?.cells, makeSurfaces, running, blocking, run, t]);

  if (state.phase === "loading") return <LoadingScreen label={t("loading")} />;
  if (state.phase === "error")
    return (
      <FocusFrame fileName={fileName} kind={t("kind")} onExit={onClose}>
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <Icons.Alert className="text-bad h-8 w-8" />
          <p className="text-text text-[15px] font-medium">{t("loadFailedTitle")}</p>
          <p className="text-muted max-w-[42ch] text-[13px] leading-5">{state.message}</p>
        </div>
      </FocusFrame>
    );

  const banners = (
    <CodeSourceBanners
      file={fileName}
      problem={code.problem}
      problemKind={code.problemKind}
      blocked={code.blocked}
      onOpen={onOpenPart ? () => onOpenPart(fileId, "code") : undefined}
      onDismissProblem={code.dismissProblem}
      onDismissBlocked={code.dismissBlocked}
    />
  );
  if (state.study.kind === STEP_RESPONSE)
    return (
      <StepResponseStudy
        study={state.study}
        fileName={fileName}
        canEdit={canEdit}
        patch={patch}
        onClose={onClose}
        onRename={onRename}
        readSibling={readSibling}
        writeSibling={writeSibling}
        appendSibling={appendSibling}
        studies={studies}
        code={code}
        banners={banners}
        sweep={shown}
        loadSweep={loadSweep}
      />
    );
  // An empty study (a blank file) may still be any kind: the kind is the first thing it says.
  const kindChooser = canEdit && isEmptyStudy(state.study) && (
    <label className="border-line flex flex-col gap-0.5 border-b px-3 py-2.5 text-[11.5px]" data-study-kind-chooser="">
      <span className="text-muted">{t("studyKind")}</span>
      <select
        aria-label={t("studyKind")}
        className="border-line bg-panel text-text rounded border px-2 py-1 text-[12.5px]"
        value={state.study.kind}
        onChange={(e) => {
          const kind = e.target.value;
          patch(() => studyOfKind(kind));
        }}
      >
        <KindOptions t={t} />
      </select>
    </label>
  );

  if (state.study.kind === ARM_DESIGN)
    return (
      <ArmDesignStudy
        study={state.study}
        fileName={fileName}
        canEdit={canEdit}
        patch={patch}
        onClose={onClose}
        onRename={onRename}
        readSibling={readSibling}
        writeSibling={writeSibling}
        appendSibling={appendSibling}
        studies={studies}
        threeDOp={threeDOp}
        materialTables={tables}
        code={code}
        banners={banners}
        sweep={shown}
        loadSweep={loadSweep}
        kindChooser={kindChooser || null}
      />
    );
  const views: [ViewDirection, string][] = [
    ["iso", t("viewIso")],
    ["front", t("viewFront")],
    ["right", t("viewRight")],
    ["left", t("viewLeft")],
    ["top", t("viewTop")],
  ];
  const fmt = (v: Vec3) => v.map((x) => +x.toFixed(3)).join(", ");

  return (
    <FocusFrame
      fileName={fileName}
      kind={t("kind")}
      onExit={onClose}
      onRename={canEdit ? onRename : undefined}
      headerActions={headerActions}
      left={
        <div className="flex h-full min-h-0 flex-col">
          {kindChooser}
          <div className="min-h-0 flex-1">
            {flow ? (
              <FlowPanel study={state.study} canEdit={canEdit} chosen={chosen?.pick ?? null} pickedCount={pickedCount} patch={patch} />
            ) : (
              <StudyPanel
                study={state.study}
                canEdit={canEdit}
                grades={grades}
                material={gradeRow(rows, state.study.material?.grade)}
                chosen={chosen?.pick ?? null}
                pickedCount={pickedCount}
                patch={patch}
              />
            )}
          </div>
        </div>
      }
      leftLabel={t("studyRail")}
      leftIcon="flask"
      right={
        <div className="flex h-full min-h-0 flex-col">
          {field && (
            <div className="border-line flex shrink-0 flex-col gap-1.5 border-b p-3 text-[12px]" data-field-legend="">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={showField} onChange={(e) => setShowField(e.target.checked)} aria-label={t("showField")} />
                <span>{t("showField")}</span>
              </label>
              <label className="flex items-center gap-1.5">
                <span className="text-muted">{t("quantity")}</span>
                <select aria-label={t("quantity")} className="border-line bg-panel rounded border px-1 py-0.5" value={quantityShown} onChange={(e) => setQuantity(e.target.value as FieldQuantity)} data-field-quantity={quantityShown}>
                  {quantities.map((q) => (
                    <option key={q} value={q}>
                      {t(`${q}`)}
                    </option>
                  ))}
                </select>
              </label>
              {!flow && cases.length > 1 && (
                <label className="flex items-center gap-1.5">
                  <span className="text-muted">{t("loadCase")}</span>
                  <select aria-label={t("loadCase")} className="border-line bg-panel rounded border px-1 py-0.5" value={caseShown ?? ""} onChange={(e) => setFieldCase(e.target.value)}>
                    {cases.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
              )}
              {shownField && (
                <div className="flex flex-col gap-0.5">
                  <div className="h-2.5 w-full rounded-sm" style={{ background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((x) => `rgb(${heat(x).map((c) => Math.round(c * 255)).join(",")})`).join(", ")})` }} />
                  <div className="text-muted flex justify-between text-[11px]" data-field-range={`${shownField.min}:${shownField.max}`}>
                    <span>{shownField.min.toPrecision(3)}</span>
                    <span>{QUANTITY_UNITS[quantityShown]}</span>
                    <span>{shownField.max.toPrecision(3)}</span>
                  </div>
                  <p className="text-muted m-0 text-[11px]">{flow ? t("fieldOfFlow") : t("fieldOf", { level: shown?.sweep.levels.length ?? 0, loadCase: caseShown ?? "" })}</p>
                </div>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1">
            <StudyResults problems={problems} progress={progress} running={running} sweep={shown?.sweep ?? null} sweepId={shown?.id ?? null} />
          </div>
        </div>
      }
    >
      <div className="flex h-full min-h-0 flex-col" data-mode="study">
        {banners}
        {failure && (
          <div role="alert" className="border-line bg-bad-soft/40 text-bad flex shrink-0 items-start gap-2 border-b px-3 py-2 text-[13px] leading-5">
            <Icons.Alert className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1" data-run-failure="">{failure}</span>
            <button type="button" onClick={() => setFailure(null)} className="text-bad/70 hover:text-bad shrink-0" aria-label={t("dismiss")}>
              <Icons.X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="border-line flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5 text-[12.5px]">
          {views.map(([d, label]) => (
            <button key={d} type="button" data-view={d} className="text-text-soft hover:bg-panel-2 rounded px-2 py-0.5" onClick={() => setView((v) => ({ direction: d, nonce: v.nonce + 1 }))}>
              {label}
            </button>
          ))}
          <span className="bg-line mx-1 h-4 w-px" />
          {chosen ? (
            <span className="flex flex-wrap items-center gap-1.5" data-chosen-face={`${chosen.body}#${chosen.index}`}>
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: ROLE_COLORS.selected }} />
              <span className="text-text">{chosen.planar ? t("chosenPlanar", { normal: fmt(chosen.normal) }) : t("chosenCurved")}</span>
              {canEdit && flow && (
                <>
                  <button type="button" data-add="inlet" className="bg-panel-2 hover:bg-line rounded px-2 py-0.5" onClick={() => flowOnChosen("inlet")}>{t("asInlet")}</button>
                  <button type="button" data-add="outlet" className="bg-panel-2 hover:bg-line rounded px-2 py-0.5" onClick={() => flowOnChosen("outlet")}>{t("asOutlet")}</button>
                </>
              )}
              {canEdit && !flow && (
                <>
                  <button type="button" data-add="fixture" className="bg-panel-2 hover:bg-line rounded px-2 py-0.5" onClick={() => addOnChosen("fixture")}>{t("asFixture")}</button>
                  <button type="button" data-add="force" className="bg-panel-2 hover:bg-line rounded px-2 py-0.5" onClick={() => addOnChosen("force")}>{t("asForce")}</button>
                  <button type="button" data-add="pressure" className="bg-panel-2 hover:bg-line rounded px-2 py-0.5" onClick={() => addOnChosen("pressure")}>{t("asPressure")}</button>
                </>
              )}
            </span>
          ) : (
            <span className="text-muted">{part.phase === "ready" ? (flow ? t("clickAFaceFlow") : t("clickAFace")) : part.phase === "building" ? t("building", { name: partName }) : part.phase === "none" ? t("noPart") : ""}</span>
          )}
        </div>
        {surfaces?.phase === "made" && (
          <div className="border-line bg-panel-2/60 text-text-soft flex shrink-0 items-start gap-2 border-b px-3 py-2 text-[13px] leading-5" data-surfaces-made={surfaces.files.join(" ")}>
            <Icons.CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">{t("surfacesMade", { files: surfaces.files.join(", "), name: fileName.split("/").pop() ?? fileName })}</span>
          </div>
        )}
        {part.phase === "error" && (
          <div role="alert" className="border-line bg-bad-soft/40 text-bad shrink-0 border-b px-3 py-2 text-[13px] leading-5" data-part-error="">
            {part.message}
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          <StudyView bodies={bodies} roles={roles} field={shownField} view={view} onPick={onPick} label={t("viewLabel", { name: partName })} />
        </div>
      </div>
    </FocusFrame>
  );
}

const nextIdOf = (prefix: string, s: Study) => nextId(prefix, studyIds(s));

/** The kinds a blank study may become. */
export function KindOptions({ t }: { t: (key: string) => string }) {
  return (
    <>
      <option value="structural">{t("kindStructural")}</option>
      <option value="flow">{t("kindFlow")}</option>
      <option value={STEP_RESPONSE}>{t("kindStepResponse")}</option>
      <option value={ARM_DESIGN}>{t("kindArmDesign")}</option>
    </>
  );
}
