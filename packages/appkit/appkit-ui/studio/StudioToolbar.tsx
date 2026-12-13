"use client";

/**
 * The studio's display controls, rendered as ONE cluster in the **app header** — not a bar of its own
 * (docs/product/EXPERIMENT_STUDIOS.md, law 1).
 *
 * Two things happened here. First, the bar had drifted back into being a settings panel: a representation
 * segment, five or six flag chips, a projection toggle and a grid-density picker all sat permanently
 * across the top of the picture they were describing, and almost none of them is touched twice in a
 * session. Second, once that list was cut to the three controls you genuinely reach for WHILE looking, a
 * whole second full-width bar to hold three pills was more chrome than the controls it carried — a
 * horizontal rule and 40px of panel between the document title and the experiment, for nothing.
 *
 * So the survivors ride in the header's own right-hand cluster, beside the file name:
 *
 *  - the **playback speed**, because it is the transport,
 *  - one-shot **actions**, because they are read at a glance,
 *  - and **⋯ → View**, which opens everything else in one modal.
 *
 * Every other display control — the mode segment, the flags, the second axes, lighting, skybox, grid
 * density — lives in that modal.
 *
 * **Compare and Graph are not here, deliberately.** They are tabs in the bottom region, which now always
 * carries its tab strip. A header button that only selects a tab that is already sitting there is a
 * second control for one thing — two places to look, two states to keep in step, and no answer to which
 * one is pressed. The bottom pane's own toggle opens the hood; the strip picks what is under it.
 */
import { useMemo, useState } from "react";
import { useTranslations } from "../messages";
import { Icons } from "@commandagi/ui";
import { DEFAULT_RATE_PRESETS } from "../_shared/transport/TransportBar";
import type { StudioView } from "@commandagi/primitives";
import { fmtNumber, track } from "../host";
import type { PanelControl } from "../regions/panelActions";
import type { StudioDisplayControl } from "./types";

/**
 * What stays in the header: one-shot ACTIONS only.
 *
 * `multi` used to live here too, back when a layer set was a chip with a count on it. Layer sets are the
 * Parameters panel's now, and leaving them here as well put the same control in two places — the header
 * chip and the tab both claiming to own "Anatomy systems".
 */
export function isBarControl(control: StudioDisplayControl): boolean {
  return (control.kind ?? "action") === "action";
}

/**
 * The studio's header cluster as {@link PanelControl} DESCRIPTORS.
 *
 * This used to be markup — three chip `<button>`s, a `RateControl`, and a hand-rolled ⋯ popover — pushed
 * into the app header through the opaque `ReactNode` channel. Every part of it turned out to be
 * expressible (docs/architecture/platform/APPLET_SPEC.md §8), and the speed pill is the case worth naming: it is a
 * SPLIT BUTTON. Its primary click pauses or resumes at the speed you were last at, its chevron is a
 * closed set of presets, and its custom entry is a live numeric field — an action with a `menu` holding
 * a choice's worth of actions and one `field`, which is exactly what the descriptor already says.
 *
 * The shared `RateControl` component stays where it belongs, on the four bars that drive an AUTHORED
 * timeline (video, 3D, the DAW, Draw). A studio has no authored duration to scrub — its only temporal
 * fact is how fast wall clock advances — so it does not lose a scrub rail here; it never had one.
 */
export function useStudioToolbar({
  view,
  studio,
  controls,
  speedPresets,
  showSpeed,
  speedStatus,
  onSpeed,
  onOpenView,
}: {
  /** The studio's kind ("chemistry", "human-body", "geo") — the analytics surface for the rate control. */
  studio: string;
  /**
   * The document's VIEW, not the document. The header re-registers this cluster whenever its props
   * change, and a studio that advances a solver rewrites `doc` several times a second while leaving
   * `view` untouched — so depending on the whole document would re-render the app header on every tick.
   */
  view: StudioView;
  controls: StudioDisplayControl[];
  speedPresets?: number[];
  /** A studio with no live simulation (a solved, static cohort) hides the speed pill rather than showing
   *  a control that does nothing. */
  showSpeed: boolean;
  /**
   * What the last tick's solver step could not do — a stall a kernel's own stability ceiling produced,
   * not the wall-clock one. `undefined`/`null` is the honest common case: the request was fully met, and
   * the speed pill says nothing more than the rate itself. Present, it adds a `warn` readout beside the
   * pill naming the rate actually achieved, so a preset above what the solver can sustain reads as
   * DIFFERENT from the one below it — never as the same picture twice.
   */
  speedStatus?: { requestedS: number; achievedS: number } | null;
  onSpeed: (speed: number) => void;
  onOpenView: () => void;
}): PanelControl[] {
  const t = useTranslations("editors.kit.transport");
  const tBar = useTranslations("editors.kit.studio.toolbar");
  const [custom, setCustom] = useState("");
  // The speed to resume AT. A studio pauses by setting 0, so the last non-zero value is the only record
  // of where it was — kept in state rather than a ref so the descriptor rebuilds when it changes.
  const [lastRunning, setLastRunning] = useState(view.speed > 0 ? view.speed : 1);
  if (view.speed > 0 && view.speed !== lastRunning) setLastRunning(view.speed);

  const presets = speedPresets ?? DEFAULT_RATE_PRESETS;
  const choose = (value: number) => {
    onSpeed(value);
    track("transport_rate", { surface: `studio:${studio}`, rate: value });
  };

  return useMemo(() => {
    const out: PanelControl[] = [];
    // A studio's own one-shot actions. `isBarControl` still decides which of its display controls reach
    // the header; the survivors ARE `PanelAction`s now, so they need no translation step.
    for (const control of controls) {
      if (isBarControl(control) && (control.kind ?? "action") === "action")
        out.push(control as PanelControl);
    }
    if (showSpeed) {
      out.push({
        id: "speed",
        label: t("speed"),
        hint: view.speed > 0 ? t("runningHint", { rate: fmtNumber(view.speed) }) : t("pausedHint"),
        icon:
          view.speed > 0 ? (
            <Icons.Pause className="h-3.5 w-3.5" />
          ) : (
            <Icons.Play className="h-3.5 w-3.5" />
          ),
        text: view.speed > 0 ? t("rate", { rate: fmtNumber(view.speed) }) : t("paused"),
        priority: 0,
        onSelect: () => choose(view.speed > 0 ? 0 : lastRunning),
        menu: [
          ...presets.map(
            (preset): PanelControl => ({
              id: `speed-${preset}`,
              label: preset === 0 ? t("pauseOption") : t("rate", { rate: fmtNumber(preset) }),
              icon: <Icons.Play className="h-3.5 w-3.5" />,
              group: t("chooseSpeed"),
              pressed: preset === view.speed,
              onSelect: () => choose(preset),
            }),
          ),
          {
            kind: "field",
            id: "speed-custom",
            label: t("customSpeed"),
            placeholder: t("customSpeedPlaceholder"),
            group: "",
            value: custom,
            onChange: setCustom,
            onSubmit: () => {
              const value = Number(custom);
              if (!Number.isFinite(value) || value < 0) return;
              choose(value);
              setCustom("");
            },
          },
        ],
      });
    }
    // A degradation that is not reported is a lie: a preset the live solver cannot sustain must not
    // read as the same picture as the one below it just because both silently landed on the kernel's own
    // ceiling. This is the one line that says so — a non-clickable `warn` readout beside the speed pill,
    // never a substituted rate (the pill itself keeps showing what was ASKED for).
    if (showSpeed && speedStatus && speedStatus.requestedS > 0) {
      const achievedRate = (view.speed * speedStatus.achievedS) / speedStatus.requestedS;
      out.push({
        kind: "readout",
        id: "speed-capped",
        label: tBar("speedCappedLabel"),
        hint: tBar("speedCappedHint", {
          requested: fmtNumber(view.speed),
          achieved: fmtNumber(achievedRate),
        }),
        text: tBar("speedCapped", { achieved: fmtNumber(achievedRate) }),
        tone: "warn",
        priority: 1,
      });
    }
    // The ⋯ seam every later one-off lands in. Menu-only: it has no default action of its own, and the
    // descriptor says so rather than inventing one.
    out.push({
      id: "studio-more",
      label: tBar("moreViewOptions"),
      hint: tBar("more"),
      icon: <Icons.More className="h-4 w-4" />,
      priority: 99,
      menu: [
        {
          id: "studio-view",
          label: tBar("view"),
          icon: <Icons.Settings className="h-3.5 w-3.5" />,
          onSelect: onOpenView,
        },
      ],
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    controls,
    showSpeed,
    speedStatus,
    view.speed,
    lastRunning,
    custom,
    presets,
    studio,
    t,
    tBar,
    onOpenView,
  ]);
}
