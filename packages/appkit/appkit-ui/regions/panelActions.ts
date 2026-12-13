// ─────────────────────────────────────────────────────────────────────────────
// PANEL ACTIONS — the controls that belong to a panel, rendered in the row its REGION already has.
//
// ── Why this exists ─────────────────────────────────────────────────────────────────────────────
//
// Every region already draws exactly one control row: the tab strip (left rail, right dock, bottom
// pane), and in the bottom pane that row also carries the maximize button. A panel that needs tools of
// its own used to grow a SECOND row inside itself — the node editor's toolbar was one, docked directly
// under the shell's strip, so a pane 240px tall spent ~36 of them saying "here are two toolbars". The
// first row is the answer; a panel's tools belong IN it.
//
// ── Why the panel's BODY publishes them, and not its contributor ────────────────────────────────
//
// The obvious shape is a static `actions` field beside `content` on the panel a contributor registers.
// It does not survive contact with the only panel that has tools: the node editor's controls are its
// camera zoom, its overview-map toggle, its wire-colour mode, its add palette — state that lives inside
// `NodeGraphEditor` and has no business being lifted into the 30-line `GraphTab` that mounts it. Lifting
// it would move a component's private view state into its host purely so the host could re-publish it.
//
// So actions are published from INSIDE the panel body, and the panel they belong to is read from WHERE
// that body is mounted — the same trick this module's neighbour already uses for panel SCOPE
// (`PanelScopeContext`: a panel's scope comes from its position in the tree, never from a per-call
// flag). `RegionBodies` provides the identity; `usePanelActions` claims it.
//
// PURE: no React, no DOM. The widths are the renderer's constants, stated here so the fit is decidable
// without rendering anything.
// ─────────────────────────────────────────────────────────────────────────────

import type { ReactNode } from "react";

/**
 * Everything every control carries, whatever shape it renders as.
 *
 * DATA, not a `ReactNode`, for one reason: a row too narrow to hold every control has to put the rest
 * somewhere, and "somewhere" is a menu — which needs each control's label, its current value and its
 * handler as separate facts. A pre-rendered node can be placed or dropped and nothing in between.
 *
 * The same four fields are also the reason a control is DESCRIBABLE (see {@link describeAction}): an id
 * to name it by, a label to read, a hint that says what it does, and whether it is reachable at all.
 * Every kind below adds its own "and what is it set to" — and no kind may add a render escape hatch,
 * because a control whose state is a closure inside a node is a control an agent cannot read.
 */
export interface PanelControlBase {
  /** Stable id — React key, analytics property, and what a test names. */
  id: string;
  /** Short name. The overflow menu's row, and the accessible name when there is no {@link hint}. */
  label: string;
  /** The longer sentence for the tooltip / aria-label ("Reset zoom to 100%"). */
  hint?: string;
  disabled?: boolean;
  /**
   * Which controls survive a narrow row. Lower stays inline longer; defaults to declaration order.
   *
   * Separate from declaration order on purpose: the order controls are READ in and the order they may
   * be TAKEN AWAY in are different judgements. A graph's add-node button is last to go and sits fourth.
   */
  priority?: number;
  /**
   * Which CLUSTER this control belongs to. Adjacent controls sharing a group render together; where the
   * group changes, a menu draws a hairline, and a non-empty group name becomes its heading.
   *
   * This is the descriptor's answer to the two rows a hand-built menu grows that are not controls at
   * all — a separator and a section heading. Modelling them as ROWS would have meant a "control" with
   * no id, no label and nothing to invoke, i.e. exactly the thing the union above makes untypeable. A
   * group is a property OF the controls instead, so the structure survives without inventing a row that
   * describes as nothing. Purely presentational, like {@link priority}: it says how the rows cluster,
   * never what any of them is set to.
   */
  group?: string;
}

/** One member of a closed set — a {@link PanelChoice}'s options, and a split button's menu rows. */
export interface PanelOption {
  value: string;
  label: string;
  hint?: string;
  /** Optional glyph. When EVERY option has one, the segmented control renders icon-only (and narrow). */
  icon?: ReactNode;
  disabled?: boolean;
}

interface PanelActionCore extends PanelControlBase {
  /** Optional, and only on this kind: a bare `{ id, label, icon, onSelect }` is still a button. */
  kind?: "action";
  /** The house glyph (`Icons.*`). Rendered inline; also the menu row's icon. */
  icon: ReactNode;
  /** A toggle that is currently ON — inked inline, checked in the menu. */
  pressed?: boolean;
  /**
   * A live READOUT that is itself the button (the graph's zoom percentage, which doubles as
   * reset-to-100%). Rendered instead of the glyph, and appended to the label in the overflow menu — a
   * number the reader wants to SEE is not served by hiding it behind an icon.
   *
   * A readout that is NOT clickable is a {@link PanelReadout}, not this.
   */
  text?: string;
  /**
   * **The emphasis axis** — three rungs of loudness, and the missing axis that kept a page's main
   * affordance on the opaque channel.
   *
   * - `"normal"` (default) — a ghost glyph. Every panel tool, and most header controls.
   * - `"labeled"` — an act whose consequence you should not have to infer from a triangle (pausing an
   *   agent named this rung): a ghost glyph whose tooltip leads with its word.
   * - `"primary"` — a page's ONE main affordance ("New event", "New training run"): the glyph on the
   *   brand fill, as a square.
   *
   * Every rung is a glyph with its words in the tooltip and the accessible name, never words in the bar
   * (owner 2026-10-28, docs/regions.md § toolbars are icons).
   *
   * It is an axis on the descriptor rather than a second descriptor because nothing else about the
   * control changes: same id, same label, same handler, same overflow row. What changes is how loudly
   * the row says it. In a region tab strip loudness means nothing and the renderer may treat every
   * rung as `"normal"` — a panel's tools are all the same rank by construction — so declaring it costs
   * a panel nothing and buys the app header the control it was missing.
   */
  emphasis?: "normal" | "labeled" | "primary";
  /**
   * `"danger"` marks a DESTRUCTIVE action (Delete). It renders in the destructive tone and describes as
   * such, because "this one does not come back" is precisely the fact a reader — or an agent — must not
   * have to infer from the word in the label.
   */
  tone?: "default" | "danger";
}

/**
 * The alternates behind a control's own chevron.
 *
 * A control must DO something: it invokes, or it opens a menu, or both (a split button — a default
 * click plus a chevron of variants). The union below is what makes "neither" untypeable, which is the
 * type-level half of the rule {@link describeAction}'s must-fail test enforces at runtime.
 *
 * The menu holds any {@link PanelControl}, not only actions, because real menus are not all buttons:
 * the Code app's Run menu ends in a disabled "open .cagi/run.json to add configurations" line, which is
 * a {@link PanelReadout} and would otherwise have had to masquerade as a disabled button that does
 * nothing. Same descriptor, same projection, one level down.
 */
type PanelInvocable =
  | { onSelect: () => void; menu?: readonly PanelControl[] }
  | { onSelect?: () => void; menu: readonly PanelControl[] };

/**
 * ONE button a surface contributes to its row — the overwhelmingly common control, and the kind that
 * needs no `kind`.
 */
export type PanelAction = PanelActionCore & PanelInvocable;

/**
 * A CLOSED SET with exactly one member selected — a segmented pill (list/grid, full/compact, 1x1/2x2)
 * or a dropdown, which are the same fact wearing two widths.
 *
 * One descriptor for both on purpose. The DATA is identical — options, which one is on, how to change
 * it — and the only difference is how much room the row has; a segmented control with nine options is
 * a select whether or not anyone said so. So the caller states a preference at most, and the shell
 * decides, exactly as it already decides overflow. `display` is a floor, not a guarantee: a segmented
 * control too wide for the row still sheds into the menu as a submenu of checked rows.
 */
export interface PanelChoice extends PanelControlBase {
  kind: "choice";
  icon?: ReactNode;
  options: readonly PanelOption[];
  /** The selected option's `value`. A value matching no option is a legal (and describable) state. */
  value: string;
  onChange: (value: string) => void;
  /** Preferred inline shape; omitted lets {@link choiceDisplay} pick by width. */
  display?: "segmented" | "select";
  /**
   * SIDE-BY-SIDE COLUMNS over `options`, for a set whose members are different KINDS of thing.
   *
   * The studios' reference picker is the case: the trials of this experiment on one side, and the
   * comparisons that are not a trial at all — a declared band, the cohort's own spread, a mounted
   * dataset, none — on the other. Stacked into one list they read as one ranked menu in which the
   * eighth trial and "Upload dataset…" are peers.
   *
   * It is a PRESENTATION grouping and nothing more: `options` remains the flat truth and `value` still
   * names the selection, so {@link describeAction} reads this control exactly as it reads any other and
   * an agent never has to understand a layout to know what is set. A column names option VALUES; a
   * value listed in no column simply does not appear, which is how a caller hides one without lying
   * about the set.
   */
  columns?: readonly PanelChoiceColumn[];
}

/** One column of a {@link PanelChoice.columns} menu. */
export interface PanelChoiceColumn {
  /** Section label at the top of the column. */
  heading?: string;
  /** Option values, in order. */
  options: readonly string[];
  /**
   * How many rows stay inline before the rest move into a submenu. A cohort can be forty trials and a
   * menu is a pointing device, not a browser — past roughly ten, scanning turns into reading.
   */
  inlineLimit?: number;
  /** The submenu row's label. Required to be useful whenever `inlineLimit` can bite; already translated. */
  moreLabel?: string;
}

/**
 * A LIVE TEXT INPUT — a search-as-you-type field (the graph's search-to-focus), which is a control the
 * row genuinely holds and no button can stand in for.
 *
 * Describable because the descriptor holds the CURRENT VALUE: "search: Search nodes [pump] (text
 * input)" answers what is typed there right now, which is exactly what a rendered `<input>` cannot be
 * asked. The handler is `onChange`, so an agent reading this knows the field filters live rather than
 * on submit; `onSubmit` says the opposite when it is set.
 */
export interface PanelField extends PanelControlBase {
  kind: "field";
  icon?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  /** Placeholder text. Already translated by the caller — this module never reaches a translator. */
  placeholder?: string;
  /** Enter commits (a field that searches on submit rather than filtering as you type). */
  onSubmit?: () => void;
  /**
   * LIVE RESULTS under the field — a type-ahead (the graph's search-to-focus, which jumps the camera to
   * whichever node you pick).
   *
   * They are on the descriptor rather than in a node the caller renders because they are the half that
   * matters most: "what is on this screen right now" for a search box is its RESULTS, and a popover
   * built inside a `ReactNode` is exactly the state an agent cannot read. Listed as options, picked by
   * value, described as sub-lines — the same shape as a {@link PanelChoice}'s options, except the set
   * is live rather than closed.
   */
  suggestions?: readonly PanelOption[];
  onPickSuggestion?: (value: string) => void;
  /** A query is in flight. Renders the spinner, and describes as "searching" rather than "no matches". */
  pending?: boolean;
  /** What the results popover says when a query matched nothing. Already translated by the caller. */
  emptyLabel?: string;
  /** How wide the input wants to be inline, px. Defaults to {@link ACTION_FIELD_W}. */
  width?: number;
}

/**
 * A control that is NOT clickable — a live status word ("Unsaved", "Saving…", the node-graph's current
 * selection). {@link PanelActionCore.text} is a readout that is ITSELF a button; this is the other one,
 * and conflating them is how "Saved" became something you could press.
 *
 * It is a control rather than a note in the title slot because it competes for the same pixels and must
 * shed by the same rule. It has no handler, and the type says so.
 */
export interface PanelReadout extends PanelControlBase {
  kind: "readout";
  icon?: ReactNode;
  text: string;
  /** Semantic status only (`good`/`warn`/`bad` are the only colours the design language allows). */
  tone?: "default" | "good" | "warn" | "bad";
}

/**
 * A CONTINUOUS SETTING — a value on a range, with a unit. The Files tile-size zoom is the one that
 * named it, and it is the last shape the four kinds above could not hold: a `choice` needs a closed
 * set, and this one has 225 legal values.
 *
 * Describable for the same reason {@link PanelField} is: the descriptor carries the CURRENT value and
 * its bounds, so "tile size: 180 (96–320 px)" answers what the control is set to right now — which a
 * rendered `<input type="range">` cannot be asked, and which is the whole difference between a toolbar
 * an agent can read and a picture of one.
 *
 * `step` is a preference, not a claim about the value: a range that steps by 8 still accepts 181 from a
 * caller that computed it, and the descriptor describes what it HAS.
 */
export interface PanelRange extends PanelControlBase {
  kind: "range";
  icon?: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  /** Already translated by the caller — this module never reaches a translator. `"px"`, `"%"`, `"×"`. */
  unit?: string;
}

/** THE control descriptor — every shape a row may hold, and there is no other. */
export type PanelControl = PanelAction | PanelChoice | PanelField | PanelReadout | PanelRange;

/** The discriminant, normalized (a bare {@link PanelAction} omits it). */
export type PanelControlKind = "action" | "choice" | "field" | "readout" | "range";

/** What KIND a control is, with the button kind's optional discriminant resolved. */
export function controlKind(control: PanelControl): PanelControlKind {
  return control.kind ?? "action";
}

/** Inline width of one glyph control (`IconButton size="sm"` = 36px, plus the row's `gap-0.5`), in px. */
export const ACTION_ITEM_W = 38;
/** Inline width of a {@link PanelActionCore.text} readout control, in px. */
export const ACTION_TEXT_W = 46;
/** Extra width the chevron half of a split button takes beside its default half. */
export const ACTION_MENU_W = 16;
/** One segment of an icon-only segmented control. */
export const CHOICE_ICON_SEG_W = 32;
/** One segment of a segmented control whose options are words. */
export const CHOICE_TEXT_SEG_W = 72;
/** Inline width of a choice rendered as a dropdown. */
export const CHOICE_SELECT_W = 148;
/** Default inline width of a {@link PanelField}. */
export const ACTION_FIELD_W = 176;
/** Per-character width used to size a {@link PanelReadout}, and the bounds it is held between. */
export const READOUT_CHAR_W = 6;
export const READOUT_MIN_W = 44;
export const READOUT_MAX_W = 168;
/** Inline width of a {@link PanelRange} — a slider needs a usable track, so it is the widest control. */
export const ACTION_RANGE_W = 168;
/** Width reserved for the overflow toggle once anything has to overflow, in px. */
export const ACTION_OVERFLOW_W = 38;
/**
 * The width the tab strip is never squeezed below before actions start shedding.
 *
 * The strip is how a person gets BETWEEN panels; the actions belong to one of them. If the two ever
 * compete for the last pixels, navigation wins — a tool you cannot reach is one tool, a tab you cannot
 * reach is a whole surface. ~104px is two icon-only tabs plus the overflow chevron, which is the point
 * `OverflowTabs` itself has already shed everything it can.
 */
export const ACTION_TABS_MIN_W = 104;
/**
 * The width the APP HEADER's title/slot is never squeezed below before its actions start shedding.
 *
 * The header's analogue of {@link ACTION_TABS_MIN_W}, and the same judgement: the left of that row is
 * how you know WHERE YOU ARE (the page title, a breadcrumb, an editable file name), and the right of it
 * is what you can DO here. When the two compete for the last pixels, identity wins — a tool that has
 * shed into the menu is still one tap away, whereas a truncated-to-nothing title leaves the row
 * anonymous. ~120px is about twenty characters of the 15px semibold title before the ellipsis, which is
 * where a file name stops being recognisable.
 */
export const HEADER_TITLE_MIN_W = 120;

/** How wide a segmented rendering of this choice would be. */
export function segmentedWidth(choice: PanelChoice): number {
  const iconOnly =
    choice.options.length > 0 && choice.options.every((option) => option.icon !== undefined);
  return choice.options.length * (iconOnly ? CHOICE_ICON_SEG_W : CHOICE_TEXT_SEG_W) + 4;
}

/**
 * Segmented or dropdown — decided HERE so the measurement and the rendering can never disagree.
 *
 * A declared `display` wins (a three-way icon picker stays segmented even where a select would fit),
 * and is honoured even when it makes the control too wide to stay inline: shedding into the menu is a
 * defined outcome, silently becoming a different control is not.
 */
export function choiceDisplay(choice: PanelChoice): "segmented" | "select" {
  if (choice.display) return choice.display;
  return segmentedWidth(choice) <= CHOICE_SELECT_W ? "segmented" : "select";
}

/** How wide one control renders inline. */
export function controlWidth(control: PanelControl): number {
  switch (control.kind) {
    case undefined:
    case "action": {
      // Every rung is one glyph wide: toolbars are icons (docs/regions.md § toolbars are icons).
      const base = control.text != null ? ACTION_TEXT_W : ACTION_ITEM_W;
      // A split button pays for its chevron; a menu-ONLY button is one button and does not.
      const split = control.onSelect !== undefined && (control.menu?.length ?? 0) > 0;
      return base + (split ? ACTION_MENU_W : 0);
    }
    case "choice":
      return choiceDisplay(control) === "select" ? CHOICE_SELECT_W : segmentedWidth(control);
    case "field":
      return control.width ?? ACTION_FIELD_W;
    case "readout":
      return Math.min(
        READOUT_MAX_W,
        Math.max(READOUT_MIN_W, control.text.length * READOUT_CHAR_W + 12),
      );
    case "range":
      return ACTION_RANGE_W;
    default: {
      // A kind added to the union without a width is a kind that would render at zero px and quietly
      // never shed. Fail loudly instead — the same rule as `describeAction`'s must-fail case.
      const unreachable: never = control;
      throw new Error(`controlWidth: unhandled control kind ${JSON.stringify(unreachable)}`);
    }
  }
}

/** The inline controls and the ones behind the overflow menu. */
export interface PanelActionFit {
  inline: PanelControl[];
  overflow: PanelControl[];
}

/**
 * Decide which actions render inline in a row `available` px wide, and which go behind the menu.
 *
 * `available` is what is left for the ACTIONS after the tab strip's floor (see
 * {@link ACTION_TABS_MIN_W}); it may be `Infinity`, which means the row has not been measured yet and
 * nothing sheds. It may not be `NaN` — an unmeasured row and a nonsense row are different things and
 * only one of them has a sane rendering.
 *
 * The rule: if everything fits, everything is inline. Otherwise the overflow toggle takes its own slot
 * and the remaining budget is filled in PRIORITY order — but the survivors are rendered in DECLARATION
 * order, so shedding a control never reshuffles the ones beside it. The loop does not stop at the first
 * control that does not fit: a narrow one after a wide one still slots in, which is what "shed the
 * least" means.
 */
export function fitPanelActions(
  actions: readonly PanelControl[],
  available: number,
): PanelActionFit {
  if (Number.isNaN(available)) {
    throw new Error(
      "fitPanelActions: `available` must be a number of pixels (or Infinity when unmeasured), got NaN",
    );
  }
  if (actions.length === 0) return { inline: [], overflow: [] };
  const total = actions.reduce((sum, a) => sum + controlWidth(a), 0);
  if (total <= available) return { inline: [...actions], overflow: [] };

  const budget = available - ACTION_OVERFLOW_W;
  const ranked = actions
    .map((action, index) => ({ action, index }))
    .sort(
      (a, b) =>
        (a.action.priority ?? a.index) - (b.action.priority ?? b.index) || a.index - b.index,
    );
  const keep = new Set<number>();
  let used = 0;
  for (const { action, index } of ranked) {
    const w = controlWidth(action);
    if (used + w <= budget) {
      used += w;
      keep.add(index);
    }
  }
  return {
    inline: actions.filter((_, i) => keep.has(i)),
    overflow: actions.filter((_, i) => !keep.has(i)),
  };
}

/**
 * The actions of the ACTIVE panel, and only it.
 *
 * Every panel in a region stays mounted (that is how a terminal keeps its socket while you read the
 * graph), so every panel's actions stay REGISTERED. Showing them all would put a graph's zoom control
 * in the row while the Terminal tab is on screen — a control aimed at something the reader cannot see.
 * A region's row belongs to whatever the region is currently showing.
 */
export function actionsForActivePanel(
  byPanel: Readonly<Record<string, PanelControl[]>>,
  activeId: string | null | undefined,
): PanelControl[] {
  if (!activeId) return [];
  return byPanel[activeId] ?? [];
}

// ─────────────────────────────────────────────────────────────────────────────
// THE AGENT-READABLE HALF — *render for humans, text for agents* (docs/architecture/platform/SURFACES.md), applied
// to an app's own chrome.
//
// This is the reason the descriptor is data and not a `ReactNode`, restated as a function. A rendered
// cluster of icon buttons is PIXELS: to answer "what can I do on this screen right now, and which
// toggles are already on?" from a `ReactNode` you would have to rasterise it and look. A described
// control already carries every fact — an id to name it by, a label to read, a hint that says what it
// actually does, whether it is a toggle and which way it is set, and whether it is reachable at all.
//
// Deliberately NOT wired into anything. There is no tool, no agent-loop call and no transport here:
// what an agent is *allowed* to see and drive is a separate decision from whether the surface is
// describable at all, and conflating the two is how a projection ends up shaped by one caller. This is
// the projection; where it is consumed is somebody else's call.
//
// PURE, like everything else in this file — a string in, a string out, no React and no DOM, so it can
// run in the api worker, in an eval Lambda, or in a test.
// ─────────────────────────────────────────────────────────────────────────────

/** One named row of controls — a region's strip (`"left"`, `"bottom"`) or the app header (`"header"`). */
export interface ActionSurface {
  /** What this row IS, in the reader's terms. Not an id to be resolved — a name to be read. */
  surface: string;
  actions: readonly PanelControl[];
}

/** `id: Label [value] (state) — hint`, with every part after the label present only when it is a fact. */
function line(control: PanelControl, value: string | null, state: readonly string[]): string {
  let out = `${control.id}: ${control.label}`;
  if (value != null) out += ` [${value}]`;
  const all = control.disabled ? [...state, "disabled"] : state;
  if (all.length > 0) out += ` (${all.join(", ")})`;
  return control.hint ? `${out} — ${control.hint}` : out;
}

/**
 * ONE control as text — one line, plus one indented line per nested option when it has any.
 *
 * The invariants, all of them learned from a control that read as nothing:
 *
 * - **A toggle that is OFF still says so** (`(not pressed)`), because `pressed: false` and "this is a
 *   one-shot button" are different controls and an agent that cannot tell them apart will press an
 *   already-correct toggle back off. That is why the test is `pressed !== undefined`, not `pressed`.
 * - **A disabled control is still listed.** Hiding it would answer "why can I not do X?" with silence;
 *   naming it and saying it is disabled is the answer.
 * - **A control with a current VALUE always states it** — the selected option, the typed query, the
 *   status word. A kind whose state lived only in the rendering is precisely the kind this descriptor
 *   exists to prevent, so every kind below puts its value in the `[...]` slot.
 * - **A closed set names its options.** "one of: full, compact" is what makes a choice invokable rather
 *   than merely observable; a line that said only which one was on would describe a readout.
 * - **An unknown kind THROWS.** A `default:` that returned `""` — or, worse, a bare `id: Label` — is the
 *   exact failure this projection is for: a control that renders on screen and describes as nothing.
 *   The `never` binding makes it a compile error too, and the test asserts the throw.
 */
export function describeAction(control: PanelControl): string {
  switch (control.kind) {
    case undefined:
    case "action": {
      const state: string[] = [];
      if (control.pressed !== undefined) state.push(control.pressed ? "pressed" : "not pressed");
      if (control.emphasis && control.emphasis !== "normal") state.push(control.emphasis);
      if (control.tone === "danger") state.push("destructive");
      const menu = control.menu ?? [];
      if (menu.length > 0) {
        state.push(
          control.onSelect
            ? `split button, ${menu.length} more in its menu`
            : `menu of ${menu.length}`,
        );
      }
      const head = line(control, control.text ?? null, state);
      return menu.length === 0
        ? head
        : [head, ...menu.map((item) => `  · ${describeAction(item)}`)].join("\n");
    }
    case "choice": {
      const selected = control.options.find((option) => option.value === control.value);
      const head = line(control, selected ? selected.label : `${control.value} (unknown)`, [
        `one of: ${control.options.map((option) => option.label).join(", ")}`,
      ]);
      return [
        head,
        ...control.options.map(
          (option) =>
            `  · ${option.value}: ${option.label}${option.value === control.value ? " (selected)" : ""}${
              option.disabled ? " (disabled)" : ""
            }${option.hint ? ` — ${option.hint}` : ""}`,
        ),
      ].join("\n");
    }
    case "field": {
      const state = [
        control.value === "" ? "text input, empty" : "text input",
        control.onSubmit ? "commits on Enter" : "filters as you type",
      ];
      const hits = control.suggestions ?? [];
      // A type-ahead's RESULTS are the half of it worth reading, so "searching" and "no matches" are
      // distinguished — an empty list that could mean either is the failure this file keeps naming.
      if (control.pending) state.push("searching");
      else if (control.suggestions)
        state.push(hits.length === 0 ? "no matches" : `${hits.length} matches`);
      const head = line(control, control.value === "" ? null : control.value, state);
      return hits.length === 0
        ? head
        : [
            head,
            ...hits.map(
              (hit) => `  · ${hit.value}: ${hit.label}${hit.hint ? ` — ${hit.hint}` : ""}`,
            ),
          ].join("\n");
    }
    case "readout":
      return line(control, control.text, [
        control.tone && control.tone !== "default" ? `readout, ${control.tone}` : "readout",
        "not clickable",
      ]);
    case "range": {
      // The BOUNDS are the half a reader cannot infer: "180" alone does not say whether that is small
      // or large, and the whole point of describing a range is that the rendered slider cannot be asked.
      const unit = control.unit ? ` ${control.unit}` : "";
      return line(control, `${control.value}${unit}`, [
        `range ${control.min}–${control.max}${unit}`,
        ...(control.step ? [`step ${control.step}`] : []),
      ]);
    }
    default: {
      const unreachable: never = control;
      throw new Error(
        `describeAction: unhandled control kind — a control that renders and describes as nothing: ${JSON.stringify(unreachable)}`,
      );
    }
  }
}

/**
 * Every registered row of controls, as one block of text.
 *
 * A surface with nothing on it is rendered as `(no controls)` rather than omitted: "this row exists and
 * is empty" and "I did not look at that row" are different answers, and an empty result that could mean
 * either is the failure mode `docs/operations/ENGINEERING_LESSONS.md` names ("an empty search is not evidence
 * of absence"). The caller chooses which rows to pass and in what order; this function never guesses.
 *
 * A control's own nested lines (a choice's options, a split button's menu) are indented under its row
 * rather than flattened into it: the nesting IS the fact that they are reachable only through it.
 */
export function describeActionSurfaces(surfaces: readonly ActionSurface[]): string {
  return surfaces
    .map(({ surface, actions }) =>
      actions.length === 0
        ? `${surface}: (no controls)`
        : [
            `${surface}:`,
            ...actions.map((a) =>
              describeAction(a)
                .split("\n")
                .map((l, i) => (i === 0 ? `  - ${l}` : `  ${l}`))
                .join("\n"),
            ),
          ].join("\n"),
    )
    .join("\n");
}
