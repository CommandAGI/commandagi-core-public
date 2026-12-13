"use client";
/**
 * The strip panel: one strip's graph, floating beside it. Select a strip (or rest the pointer on one) and a panel opens
 * near the point, above the timeline, showing that strip's chain first to last (../../strip-graph.ts `stripChain`):
 * the source file and the script that made it, the speaker turns and the script that found them, the clip, every audio
 * effect of the clip, the track and the master with the engine that runs it, the fader, and the program out. Each
 * parameter is edited in place; the edit goes through the store, which writes it back into the `.vid.tsx`.
 *
 * Its placement is computatrum's cursor pane (ComputaCo, src/main/cursor.mjs `placePane`): beside the point, flipped
 * at an edge, held inside the view, and here never over the playhead. A hover opens it after a short rest and closes it
 * after a grace when the pointer has left both the strip and the panel; a selection holds it open. Escape, or its close
 * icon, dismisses it until the selection changes.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { useEditor } from "../state/store";
import { placeStripPanel, provenanceOf, stripChain, stripNodeFamily, type StripNode, type StripParam, type StripTarget } from "../../strip-graph";
import type { AudioEffectInstance } from "../../types";
import { useTranslations } from "../../messages";

/** The rest before a hover opens the panel, and the grace before it closes (computatrum's 900 ms). */
const HOVER_MS = 450;
const GRACE_MS = 900;
const WIDTH = 340;

type Open = { clipId: string; x: number; top: number; bottom: number; via: "select" | "hover" };

export function StripGraphPanel({ readSibling }: { readSibling?: ((path: string) => Promise<ArrayBuffer | null>) | null }): React.ReactElement | null {
  const t = useTranslations("editors.video.stripGraph");
  const tl = useTranslations("editors.video.library");
  const project = useEditor((s) => s.project);
  const assets = useEditor((s) => s.assets);
  const selected = useEditor((s) => s.selectedClipIds);
  const editClip = useEditor((s) => s.editClip);
  const editTrackEffects = useEditor((s) => s.editTrackEffects);
  const editMasterEffects = useEditor((s) => s.editMasterEffects);
  const setTrackProp = useEditor((s) => s.setTrackProp);
  const [chosen, setChosen] = useState<Open | null>(null);
  const [hovered, setHovered] = useState<Open | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [provenance, setProvenance] = useState<Record<string, string | undefined>>({});

  const stripRect = (id: string) =>
    [...document.querySelectorAll<HTMLElement>("[data-clip-id]")].find((el) => el.dataset.clipId === id)?.getBoundingClientRect() ?? null;

  // A selection of one strip opens its panel at the strip, where the pointer was over it (else its middle).
  const only = selected.length === 1 ? selected[0]! : null;
  useEffect(() => {
    setDismissed(null);
    setHovered(null);
    if (!only) return setChosen(null);
    const r = stripRect(only);
    const p = pointer.current;
    const x = r ? (p && p.x >= r.left && p.x <= r.right ? p.x : r.left + r.width / 2) : (p?.x ?? 0);
    setChosen({ clipId: only, x, top: r?.top ?? p?.y ?? 0, bottom: r?.bottom ?? p?.y ?? 0, via: "select" });
  }, [only]);
  const onlyRef = useRef(only);
  onlyRef.current = only;

  // A hover: rest on another strip for HOVER_MS and its panel opens at the pointer; leave both the strip and the
  // panel for GRACE_MS and it closes (the selected strip's panel, if any, shows again).
  useEffect(() => {
    let rest: ReturnType<typeof setTimeout> | null = null;
    let grace: ReturnType<typeof setTimeout> | null = null;
    let over: string | null = null;
    const move = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      const el = e.target instanceof Element ? e.target : null;
      const onPanel = !!(el && panel.current?.contains(el));
      const strip = el?.closest<HTMLElement>("[data-clip-id]")?.dataset.clipId ?? null;
      if (onPanel || strip) {
        if (grace) clearTimeout(grace);
        grace = null;
      }
      if (strip !== over) {
        over = strip;
        if (rest) clearTimeout(rest);
        rest = null;
        if (strip && strip !== onlyRef.current)
          rest = setTimeout(() => {
            const r = stripRect(strip);
            const p = pointer.current!;
            setHovered({ clipId: strip, x: p.x, top: r?.top ?? p.y, bottom: r?.bottom ?? p.y, via: "hover" });
          }, HOVER_MS);
      }
      if (!onPanel && !strip && !grace)
        grace = setTimeout(() => {
          grace = null;
          setHovered(null);
        }, GRACE_MS);
    };
    window.addEventListener("pointermove", move, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      if (rest) clearTimeout(rest);
      if (grace) clearTimeout(grace);
    };
  }, []);

  const open = hovered ?? chosen;
  const shown = open && open.clipId !== dismissed ? open : null;

  // Escape dismisses it (the editor's own Escape, which clears the selection, still runs).
  useEffect(() => {
    if (!shown) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDismissed(shown.clipId);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [shown]);

  // The source's provenance.json (footage/ and stems/ hold one): the script and the model that made the file.
  const found = shown ? project.tracks.flatMap((tr) => tr.clips).find((c) => c.id === shown.clipId) : undefined;
  const path = found?.assetId ? (assets[found.assetId]?.path ?? null) : null;
  useEffect(() => {
    if (!path || !readSibling || path in provenance) return;
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
    let alive = true;
    readSibling(`${dir}provenance.json`)
      .then((b) => (b ? JSON.parse(new TextDecoder().decode(b)) : null))
      .catch(() => null)
      .then((json) => alive && setProvenance((p) => ({ ...p, [path]: provenanceOf(json, path.slice(dir.length)) })));
    return () => {
      alive = false;
    };
  }, [path, readSibling, provenance]);

  const nodes = useMemo(() => (shown ? stripChain(project, assets, shown.clipId, path ? provenance[path] : undefined) : []), [shown, project, assets, path, provenance]);

  // Placed after it is drawn (its height is its content's), beside the point, never over the playhead.
  useLayoutEffect(() => {
    if (!shown || !panel.current) {
      setBox(null);
      return;
    }
    const h = Math.min(panel.current.scrollHeight, Math.round(window.innerHeight * 0.7));
    const playhead = document.querySelector(".playhead")?.getBoundingClientRect();
    const b = placeStripPanel({ x: shown.x, top: shown.top, bottom: shown.bottom }, { width: WIDTH, height: h }, { width: window.innerWidth, height: window.innerHeight }, playhead ? playhead.left : null);
    setBox((o) => (o && o.left === b.left && o.top === b.top ? o : { left: b.left, top: b.top }));
  }, [shown, nodes]);

  if (!shown || !nodes.length) return null;

  const apply = (target: StripTarget, change: (fx: AudioEffectInstance) => AudioEffectInstance, value?: number) => {
    const each = (id: string) => (list: AudioEffectInstance[]) => list.map((fx) => (fx.id === id ? change(fx) : fx));
    if (target.kind === "clip") editClip(target.clipId, (c) => void (c.volume = value!));
    else if (target.kind === "fader") setTrackProp(target.trackId, { volume: value! });
    else if (target.kind === "clipEffect") editClip(target.clipId, (c) => void (c.audioEffects = each(target.effectId)(c.audioEffects ?? [])));
    else if (target.kind === "trackEffect") editTrackEffects(target.trackId, each(target.effectId));
    else editMasterEffects(each(target.effectId));
  };
  const setParam = (n: StripNode, p: StripParam, v: number) => {
    if (!n.target || !Number.isFinite(v)) return;
    const value = Math.min(p.max, Math.max(p.min, v));
    apply(n.target, (fx) => ({ ...fx, params: { ...fx.params, [p.key]: value } }), value);
  };
  const opName = (n: StripNode) => {
    const family = stripNodeFamily(n);
    return family === "own" ? t(`ops.${n.op}`) : family === "picture" ? tl(`effects.names.${n.op}`) : tl(`audioEffects.names.${n.op}`);
  };
  const paramName = (key: string) => (key === "volume" ? t("volume") : tl(`audioEffects.params.${key}`));
  const clipName = found?.name ?? "";

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={t("label", { name: clipName })}
      className="vedit-strip-panel"
      data-strip-panel={shown.clipId}
      style={{ left: box?.left ?? -9999, top: box?.top ?? -9999, width: WIDTH }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="vedit-strip-head">
        <span className="vedit-strip-title" title={clipName}>
          {clipName}
        </span>
        <button type="button" className="vedit-strip-icon" aria-label={t("close")} title={t("close")} onClick={() => setDismissed(shown.clipId)}>
          <KitIcon.X size={12} />
        </button>
      </header>
      <ol className="vedit-strip-chain">
        {nodes.map((n) => (
          <li key={n.id} className="vedit-strip-node" data-op={n.op} data-scope={n.scope} data-enabled={n.enabled === false ? "false" : undefined}>
            <div className="vedit-strip-node-head">
              <span className="vedit-strip-op">{opName(n)}</span>
              {n.subject && <span className="vedit-strip-subject">{n.subject}</span>}
              {n.offline && (
                <span className="vedit-strip-badge" title={t("offlineHint")}>
                  {t("offline")}
                </span>
              )}
              {n.enabled !== undefined && n.target && n.target.kind !== "clip" && n.target.kind !== "fader" && (
                <button
                  type="button"
                  className="vedit-strip-icon"
                  data-toggle={n.id}
                  aria-pressed={n.enabled}
                  aria-label={n.enabled ? t("turnOff", { name: opName(n) }) : t("turnOn", { name: opName(n) })}
                  title={n.enabled ? t("turnOff", { name: opName(n) }) : t("turnOn", { name: opName(n) })}
                  onClick={() => apply(n.target!, (fx) => ({ ...fx, enabled: !fx.enabled }))}
                >
                  <KitIcon.Power size={12} />
                </button>
              )}
            </div>
            {n.engine && (
              <div className="vedit-strip-engine" data-engine="">
                <span>{n.scope === "source" || n.op === "turns" ? t("madeBy") : t("runs")}</span> <code>{n.engine}</code>
              </div>
            )}
            {n.facts.length > 0 && (
              <dl className="vedit-strip-facts">
                {n.facts.map(([k, v]) => (
                  <React.Fragment key={k}>
                    <dt>{t(`facts.${k}`)}</dt>
                    <dd>{v}</dd>
                  </React.Fragment>
                ))}
              </dl>
            )}
            {n.params.length > 0 && (
              <div className="vedit-strip-params">
                {n.params.map((p) => (
                  <label key={p.key} className="vedit-strip-param">
                    <span>{paramName(p.key)}</span>
                    <input
                      type="number"
                      data-param={`${n.id}.${p.key}`}
                      value={Math.round(p.value * 10000) / 10000}
                      min={p.min}
                      max={p.max}
                      step={p.step}
                      onChange={(e) => setParam(n, p, e.currentTarget.valueAsNumber)}
                    />
                    {p.unit && <span className="vedit-strip-unit">{p.unit}</span>}
                  </label>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

