import { Euler, Quaternion, Vector3, CylinderGeometry } from "three";
import { assemblyCableSegments } from "../../model/assembly-cables";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ExternalPartRef, Placement, ThreeDDocument } from "@commandagi/3d-core/types";
import { ThreeDScene, type ThreeDSceneProps } from "@commandagi/app-3d-design/ui/ThreeDScene";
import { threeDCode } from "@commandagi/app-3d-design/ui/model/data-files";
import { runThreeD, threeDStem } from "@commandagi/app-3d-design/ui/model/run-threed";
import type { EdaDocument } from "../../model/package";
import { readParts } from "../../model/circuit";
import { resolveRelative } from "../../model/files";
import { decodeLinkedBoard } from "../../lib/model/linked-board";
import {
  newPcbAssembly,
  addAssemblyBoard,
  removeAssemblyBoard,
  setBoardPlacement,
  connectAssemblyPins,
  removeAssemblyConnection,
  resolveAssemblyBoards,
  checkAssembly,
  simulateAssembly,
} from "../../model/pcb-assembly";
import { createAssemblyHistory, type AssemblyHistory } from "../lib/assembly-history";
import { runInWorker } from "@commandagi/document/code";
import type { CodeDeps } from "../../model/code-document";

/** A placed board in code runs in the page's sandbox (a fresh worker per run). */
const boardRun: CodeDeps["run"] = async (path, source, inputs) => (await runInWorker({ path, source, inputs: inputs ?? {} })).graph;
import { useTranslations } from "../../messages";
import { FilePlus, FolderOpen, Redo2, Save, Undo2 } from "lucide-react";
import "./PcbAssemblyEditor.css";

export interface PcbAssemblyDraft {
  document: ThreeDDocument;
  filename: string;
  dirty: boolean;
  history: AssemblyHistory;
}

export interface PcbAssemblyEditorProps {
  initialDraft?: PcbAssemblyDraft;
  onDraftChange?: (draft: PcbAssemblyDraft) => void;
  initialDocument?: ThreeDDocument;
  initialFilename?: string;
  onDocumentChange?: (document: ThreeDDocument) => void;
  onSaveDocument?: (document: ThreeDDocument) => Promise<void>;
  readSibling: (path: string) => Promise<ArrayBuffer | null>;
  writeSibling?: (path: string, bytes: Uint8Array, mime: string) => Promise<unknown>;
  observeThreeD?: ThreeDSceneProps["observe"];
  canEdit: boolean;
  /** Shell-owned left dock portal target. When supplied (even if null while the dock mounts), the assembly controls
   *  portal into the global LHS dock instead of rendering a second left sidebar inside the main pane. */
  leftTarget?: HTMLElement | null;
}

type Endpoint = { component: string; ref: string; pin: string };
const control = "eda-assembly-control";

export default function PcbAssemblyEditor({
  initialDocument,
  initialFilename,
  initialDraft,
  onDraftChange,
  onDocumentChange,
  onSaveDocument,
  readSibling,
  writeSibling,
  observeThreeD,
  canEdit,
  leftTarget,
}: PcbAssemblyEditorProps) {
  const t = useTranslations("editors.eda.assembly");
  const [document, setDocument] = useState(
    () => initialDraft?.document ?? initialDocument ?? newPcbAssembly("Assembly"),
  );
  const [history] = useState(() => initialDraft?.history ?? createAssemblyHistory(document));
  const [filename, setFilename] = useState(
    initialDraft?.filename ?? initialFilename ?? "assembly.3d.tsx",
  );
  const [boardPath, setBoardPath] = useState("");
  const [selected, setSelected] = useState("");
  const [boards, setBoards] = useState<Map<string, EdaDocument>>(new Map());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [issues, setIssues] = useState<string[] | null>(null);
  const [voltages, setVoltages] = useState<{ name: string; volts: number }[] | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(initialDraft?.dirty ?? false);
  const localDocument = useRef<ThreeDDocument | null>(null);
  const publishDraft = useRef(onDraftChange);
  publishDraft.current = onDraftChange;
  useEffect(() => {
    publishDraft.current?.({ document, filename, dirty, history });
  }, [document, filename, dirty, history]);
  const incomingDocument = initialDraft?.document ?? initialDocument;
  useEffect(() => {
    if (!incomingDocument || incomingDocument === localDocument.current) return;
    let current = true;
    localDocument.current = incomingDocument;
    if (history.current() !== incomingDocument) history.replace(incomingDocument);
    setDocument(incomingDocument);
    setIssues(null);
    setVoltages(null);
    resolveAssemblyBoards(incomingDocument, readSibling, boardRun).then(
      (resolved) => {
        if (current) setBoards(resolved);
      },
      (cause: unknown) => {
        if (current) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      current = false;
    };
  }, [incomingDocument, readSibling, history]);
  const components = Object.values(document.features).filter(
    (f): f is ExternalPartRef => f.type === "externalPart",
  );
  const active = components.find((f) => f.id === selected);
  const endpoints = useMemo(
    () =>
      [...boards].flatMap(([component, graph]) =>
        readParts(graph)
          .filter((part) => !part.params.powerSymbol)
          .flatMap((part) =>
            part.params.pins.map((pin) => ({ component, ref: part.params.ref, pin: pin.number })),
          ),
      ),
    [boards],
  );
  const label = (endpoint: Endpoint) =>
    `${components.find((f) => f.id === endpoint.component)?.name ?? endpoint.component} · ${endpoint.ref}.${endpoint.pin}`;
  const netLabel = (name: string) => {
    const separator = name.indexOf("/");
    if (separator < 0) return name;
    const component = components.find((feature) => feature.id === name.slice(0, separator));
    return component ? `${component.name} · ${name.slice(separator + 1)}` : name;
  };
  const publish = (next: ThreeDDocument) => {
    localDocument.current = next;
    setDocument(next);
    onDocumentChange?.(next);
    setDirty(true);
    setIssues(null);
    setVoltages(null);
    setStatus("");
    setError("");
  };
  const change = (next: ThreeDDocument) => {
    history.change(next);
    publish(next);
  };
  const replace = (next: ThreeDDocument) => {
    history.replace(next);
    publish(next);
  };
  const travel = (direction: "undo" | "redo") => {
    if (busy || !canEdit) return;
    const next = history[direction]();
    publish(next);
    setFrom("");
    setTo("");
    void resolveAssemblyBoards(next, readSibling, boardRun).then(
      (resolved) => {
        if (localDocument.current === next) setBoards(resolved);
      },
      (cause) => {
        if (localDocument.current === next)
          setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };
  const run = async (action: () => Promise<void> | void) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  const file = () => {
    const name = filename.trim();
    // All linked refs remain relative to the assembly's folder, including after a reopen.
    if (!/\.3d\.[jt]sx$/.test(name) || /[/\\]/.test(name)) throw new Error(t("sameFolder"));
    return name;
  };
  const refresh = async (next = document) => {
    const resolved = await resolveAssemblyBoards(next, readSibling, boardRun);
    if (localDocument.current === next) setBoards(resolved);
    return resolved;
  };
  const resolvePart = useCallback(
    (ref: ExternalPartRef) => readSibling(ref.path ?? ref.fileName ?? ""),
    [readSibling],
  );
  const resolveCompanion = useCallback(
    (ref: ExternalPartRef, uri: string) =>
      readSibling(resolveRelative(ref.path ?? ref.fileName ?? "", uri)),
    [readSibling],
  );
  const angles = active
    ? new Euler().setFromQuaternion(new Quaternion(...active.placement.quaternion), "XYZ")
    : new Euler();
  const rotation = [angles.x, angles.y, angles.z].map((angle) => (angle * 180) / Math.PI);
  const move = (position: Placement["position"], axis?: number, degrees?: number) => {
    if (!active) return;
    const changed = [...rotation];
    if (axis !== undefined && degrees !== undefined) changed[axis] = degrees;
    const quaternion =
      axis === undefined
        ? active.placement.quaternion
        : (new Quaternion()
            .setFromEuler(
              new Euler(
                ...(changed.map((value) => (value * Math.PI) / 180) as [number, number, number]),
                "XYZ",
              ),
            )
            .toArray() as Placement["quaternion"]);
    change(setBoardPlacement(document, active.id, { ...active.placement, position, quaternion }));
  };
  const preview = useMemo(() => {
    try {
      const features = { ...document.features };
      const bodyMeta = { ...document.bodyMeta };
      for (const [index, cable] of assemblyCableSegments(document, boards).entries()) {
        const from = new Vector3(...cable.from),
          to = new Vector3(...cable.to);
        const direction = to.clone().sub(from),
          length = direction.length();
        if (length < 1e-8) continue;
        // This thin display tube marks connectivity; it declares no manufactured cable geometry.
        const geometry = new CylinderGeometry(0.18, 0.18, length, 8);
        geometry.applyQuaternion(
          new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), direction.normalize()),
        );
        geometry.translate(
          ...(from.add(to).multiplyScalar(0.5).toArray() as [number, number, number]),
        );
        const id = `assembly_cable_${index}`;
        features[id] = {
          id,
          name: `${t("connections")} ${index + 1}`,
          type: "meshBody",
          positions: Array.from(geometry.getAttribute("position").array),
          indices: Array.from(geometry.getIndex()!.array),
        };
        bodyMeta[id] = {
          material: {
            preset: "custom",
            color: "#eab308",
            metalness: 0,
            roughness: 0.6,
            envIntensity: 1,
          },
        };
        bodyMeta[`mesh_${id}`] = bodyMeta[id]!;
        geometry.dispose();
      }
      return { document: { ...document, features, bodyMeta }, error: "" };
    } catch (cause) {
      return { document, error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [document, boards, t]);
  const locked = busy || !canEdit;
  const save = () => {
    if (locked || (!writeSibling && !onSaveDocument)) return;
    void run(async () => {
      await refresh();
      if (onSaveDocument && filename === initialFilename) await onSaveDocument(document);
      else if (writeSibling) {
        // Another file of the folder: the whole document as code, its data files first.
        const name = file();
        const code = threeDCode(document, threeDStem(name));
        if (code.kind === "refused") throw new Error(code.reason);
        for (const [path, bytes] of Object.entries(code.files)) await writeSibling(path, bytes, "application/octet-stream");
        await writeSibling(name, new TextEncoder().encode(code.text), "text/plain");
      }
      else throw new Error(t("readOnly"));
      if (localDocument.current === document) {
        setDirty(false);
        setStatus(t("saved"));
      }
    });
  };

  const hostedLeft = leftTarget !== undefined;
  const inspector = (
    <div className="eda-assembly-inspector">
          <p className="eda-assembly-description">{t("description")}</p>
          <label className="eda-assembly-field">
            {t("boardPath")}
            <input
              className={`${control} eda-assembly-fill`}
              aria-label={t("boardPath")}
              placeholder="controller.pcb.tsx"
              value={boardPath}
              onChange={(e) => setBoardPath(e.target.value)}
              disabled={locked}
            />
          </label>
          <button
            className={control}
            disabled={locked || !boardPath.trim()}
            onClick={() =>
              run(async () => {
                const next = addAssemblyBoard(document, boardPath.trim());
                const resolved = await resolveAssemblyBoards(next, readSibling, boardRun);
                change(next);
                setBoards(resolved);
                setSelected(
                  Object.values(next.features)
                    .filter((f) => f.type === "externalPart")
                    .at(-1)?.id ?? "",
                );
                setBoardPath("");
              })
            }
          >
            {t("addBoard")}
          </button>
          <label className="eda-assembly-field">
            {t("board")}
            <select
              className={`${control} eda-assembly-fill`}
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
              aria-label={t("board")}
            >
              <option value="">{t("chooseBoard")}</option>
              {components.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} — {f.path}
                </option>
              ))}
            </select>
          </label>
          {active && (
            <fieldset disabled={locked} className="eda-assembly-group">
              <legend>{t("placement")}</legend>
              {([0, 1, 2] as const).map((axis) => (
                <label key={axis} className="eda-assembly-row">
                  {["X", "Y", "Z"][axis]} (mm)
                  <input
                    className={`${control} eda-assembly-number`}
                    type="number"
                    step="1"
                    aria-label={`${t("position")} ${["X", "Y", "Z"][axis]}`}
                    value={active.placement.position[axis]}
                    onChange={(e) => {
                      const value = e.target.valueAsNumber;
                      if (!Number.isFinite(value)) return;
                      const position = [...active.placement.position] as Placement["position"];
                      position[axis] = value;
                      void run(() => move(position));
                    }}
                  />
                </label>
              ))}
              {([0, 1, 2] as const).map((axis) => (
                <label key={`rotation-${axis}`} className="eda-assembly-row">
                  {t("rotationAxis", { axis: ["X", "Y", "Z"][axis]! })}
                  <input
                    className={`${control} eda-assembly-number`}
                    type="number"
                    step="15"
                    aria-label={t("rotationAxis", { axis: ["X", "Y", "Z"][axis]! })}
                    value={Math.round(rotation[axis]! * 1e6) / 1e6}
                    onChange={(event) => {
                      if (Number.isFinite(event.target.valueAsNumber))
                        void run(() =>
                          move(active.placement.position, axis, event.target.valueAsNumber),
                        );
                    }}
                  />
                </label>
              ))}
              <button
                className={control}
                onClick={() =>
                  run(() => {
                    change(removeAssemblyBoard(document, active.id));
                    setBoards(new Map([...boards].filter(([id]) => id !== active.id)));
                    setSelected("");
                    setFrom("");
                    setTo("");
                  })
                }
              >
                {t("removeBoard")}
              </button>
            </fieldset>
          )}
          <fieldset className="eda-assembly-group" disabled={locked}>
            <legend className="eda-assembly-legend">{t("connections")}</legend>
            {(["from", "to"] as const).map((which) => (
              <label className="eda-assembly-field" key={which}>
                {which === "from" ? t("from") : t("to")}
                <select
                  className={`${control} eda-assembly-fill`}
                  aria-label={which === "from" ? t("from") : t("to")}
                  value={which === "from" ? from : to}
                  onChange={(e) => (which === "from" ? setFrom : setTo)(e.target.value)}
                >
                  <option value="">{t("choosePin")}</option>
                  {endpoints.map((endpoint) => (
                    <option key={JSON.stringify(endpoint)} value={JSON.stringify(endpoint)}>
                      {label(endpoint)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <button
              className={control}
              disabled={!from || !to}
              onClick={() =>
                run(() => {
                  change(connectAssemblyPins(document, JSON.parse(from), JSON.parse(to)));
                  setFrom("");
                  setTo("");
                })
              }
            >
              {t("connect")}
            </button>
            <ol className="eda-assembly-connections">
              {document.assembly?.electrical?.connections.map((connection, index) => (
                <li className="eda-assembly-row" key={index}>
                  <span>
                    {label(connection.from)} ↔ {label(connection.to)}
                  </span>
                  <button
                    className={control}
                    aria-label={`${t("removeConnection")} ${index + 1}`}
                    onClick={() => run(() => change(removeAssemblyConnection(document, index)))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ol>
          </fieldset>
          <div className="eda-assembly-actions">
            <button
              className={control}
              disabled={busy || !components.length}
              onClick={() =>
                run(async () => {
                  setIssues(null);
                  setVoltages(null);
                  const resolved = await refresh();
                  if (localDocument.current === document) setIssues(checkAssembly(document, resolved));
                })
              }
            >
              {t("check")}
            </button>
            <button
              className={control}
              disabled={busy || !components.length}
              onClick={() =>
                run(async () => {
                  setIssues(null);
                  setVoltages(null);
                  const resolved = await refresh();
                  if (localDocument.current !== document) return;
                  const result = simulateAssembly(document, resolved);
                  setVoltages(result.voltages);
                })
              }
            >
              {t("simulate")}
            </button>
          </div>
          {issues && (
            <div role="status">
              {issues.length ? (
                <ul>
                  {issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              ) : (
                t("checksPass")
              )}
            </div>
          )}
          {voltages && (
            <table className="eda-assembly-results">
              <caption>{t("voltages")}</caption>
              <thead>
                <tr>
                  <th className="eda-assembly-net">{t("net")}</th>
                  <th>V</th>
                </tr>
              </thead>
              <tbody>
                {voltages.map((row) => (
                  <tr key={row.name}>
                    <td>{netLabel(row.name)}</td>
                    <td className="eda-assembly-voltage">{row.volts.toPrecision(6)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
    </div>
  );

  return (
    <section
      className="eda-assembly"
      aria-label={t("title")}
      tabIndex={-1}
      onPointerDown={(event) => {
        if (event.target instanceof HTMLCanvasElement)
          event.currentTarget.focus({ preventScroll: true });
      }}
      onKeyDown={(event) => {
        const target = event.target;
        const editingText =
          target instanceof HTMLElement &&
          (target.isContentEditable || target.matches("input,textarea,select"));
        if (!editingText && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
          event.preventDefault();
          event.stopPropagation();
          travel(event.shiftKey ? "redo" : "undo");
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          event.stopPropagation();
          save();
        }
      }}
    >
      <div className="eda-assembly-header" role="toolbar" aria-label={t("title")}>
        <strong className="eda-assembly-title">{t("title")}</strong>
        <input
          className={control}
          aria-label={t("filename")}
          value={filename}
          onChange={(e) => setFilename(e.target.value)}
          disabled={busy}
        />
        <button
          className={control}
          aria-label={t("new")}
          title={t("new")}
          disabled={locked}
          onClick={() =>
            run(() => {
              file();
              replace(newPcbAssembly(threeDStem(filename)));
              setBoards(new Map());
              setSelected("");
              setFrom("");
              setTo("");
            })
          }
        >
          <FilePlus size={14} />
        </button>
        <button
          className={control}
          aria-label={t("open")}
          title={t("open")}
          disabled={busy}
          onClick={() =>
            run(async () => {
              const name = file();
              const bytes = await readSibling(name);
              if (!bytes) throw new Error(t("missing"));
              const next = await runThreeD(new TextDecoder().decode(bytes), name, async (path) => {
                const data = await readSibling(path);
                return data ? new Uint8Array(data) : null;
              });
              if (!next.isAssembly) throw new Error(t("notAssembly"));
              const resolved = await resolveAssemblyBoards(next, readSibling, boardRun);
              replace(next);
              setBoards(resolved);
              setSelected("");
              setFrom("");
              setTo("");
              setDirty(false);
              setStatus(t("opened"));
            })
          }
        >
          <FolderOpen size={14} />
        </button>
        <button
          className={control}
          aria-label={t("save")}
          title={`${t("save")} (Ctrl+S)`}
          disabled={locked || (!writeSibling && !onSaveDocument)}
          onClick={save}
        >
          <Save size={14} />
        </button>
        <button
          className={control}
          aria-label={t("undo")}
          title={`${t("undo")} (Ctrl+Z)`}
          disabled={locked || !history.canUndo()}
          onClick={() => travel("undo")}
        >
          <Undo2 size={14} />
        </button>
        <button
          className={control}
          aria-label={t("redo")}
          title={`${t("redo")} (Ctrl+Shift+Z)`}
          disabled={locked || !history.canRedo()}
          onClick={() => travel("redo")}
        >
          <Redo2 size={14} />
        </button>
        <span
          className="eda-assembly-dirty"
          style={{ visibility: dirty ? "visible" : "hidden" }}
          aria-hidden={!dirty}
        >
          {t("unsaved")}
        </span>
      </div>
      {hostedLeft && leftTarget ? createPortal(inspector, leftTarget) : null}
      <div
        className={hostedLeft ? "eda-assembly-body eda-assembly-body--hosted" : "eda-assembly-body"}
        data-hosted-left={hostedLeft ? "true" : undefined}
      >
        {!hostedLeft ? inspector : null}
        <div className="eda-assembly-viewport">
          <ThreeDScene
            document={preview.document}
            resolvePart={resolvePart}
            resolveCompanion={resolveCompanion}
            decodeDocument={decodeLinkedBoard}
            observe={observeThreeD}
            readSibling={readSibling}
            showGrid
            showAxes
            showEdges
            onError={(cause) => setError(cause.message)}
          />
        </div>
      </div>
      <div className="eda-assembly-feedback">
        {(error || preview.error) && (
          <p className="eda-assembly-error" role="alert">
            {error || preview.error}
          </p>
        )}
        {status && (
          <p className="eda-assembly-status" role="status">
            {status}
          </p>
        )}
      </div>
    </section>
  );
}
