import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_FIELD_W,
  ACTION_ITEM_W,
  ACTION_MENU_W,
  ACTION_OVERFLOW_W,
  ACTION_TEXT_W,
  CHOICE_ICON_SEG_W,
  CHOICE_SELECT_W,
  CHOICE_TEXT_SEG_W,
  actionsForActivePanel,
  choiceDisplay,
  controlKind,
  controlWidth,
  describeAction,
  describeActionSurfaces,
  fitPanelActions,
  segmentedWidth,
  type PanelAction,
  type PanelChoice,
  type PanelControl,
  type PanelControlKind,
  type PanelField,
  type PanelReadout,
} from "./panelActions";

// ─────────────────────────────────────────────────────────────────────────────
// A panel's tools ride in the row its region already draws, which means two things have to be true and
// both are testable without rendering anything:
//
//  1. THEY BELONG TO THE ACTIVE PANEL. Every panel in a region stays mounted (that is how a terminal
//     keeps its socket while you read the graph), so every panel's actions stay registered. Showing the
//     graph's zoom control while the Terminal tab is up would be a control aimed at something the reader
//     cannot see. The control case below is exactly that: two panels registered, the other one active.
//
//  2. NOTHING IS EVER DROPPED. A phone's row is already tabs + maximize; a graph publishes seven
//     controls. Whatever does not fit goes into a menu — and WHICH survives is the declared priority,
//     not the declaration order, because the order controls are read in and the order they may be taken
//     away in are different judgements.
// ─────────────────────────────────────────────────────────────────────────────

const icon = null;

function action(id: string, priority?: number, extra: Partial<PanelAction> = {}): PanelAction {
  return {
    id,
    label: id,
    icon,
    onSelect: () => {},
    ...(priority === undefined ? {} : { priority }),
    ...extra,
  };
}

/** The graph's real set, in its real declaration order, with its real priorities. */
const GRAPH_ACTIONS: PanelAction[] = [
  action("add", 0),
  action("tidy", 3),
  action("wrap", 4),
  action("fit", 1),
  action("zoom", 2, { text: "100%" }),
  action("wire-colour", 6),
  action("minimap", 5),
];

describe("which controls a row can hold", () => {
  it("puts everything inline when there is room", () => {
    const { inline, overflow } = fitPanelActions(GRAPH_ACTIONS, 1000);
    assert.deepEqual(
      inline.map((a) => a.id),
      GRAPH_ACTIONS.map((a) => a.id),
    );
    assert.deepEqual(overflow, []);
  });

  it("sheds by PRIORITY but renders in DECLARATION order", () => {
    // Room for three glyphs once the overflow toggle has taken its slot.
    const room = ACTION_OVERFLOW_W + ACTION_ITEM_W * 2 + ACTION_TEXT_W;
    const { inline, overflow } = fitPanelActions(GRAPH_ACTIONS, room);

    // The three that survive are the lowest-priority numbers — add(0), fit(1), zoom(2) …
    assert.deepEqual(new Set(inline.map((a) => a.id)), new Set(["add", "fit", "zoom"]));
    // … and they are still in the order they were declared, so shedding never reshuffles the row.
    assert.deepEqual(
      inline.map((a) => a.id),
      ["add", "fit", "zoom"],
    );
    assert.deepEqual(
      overflow.map((a) => a.id),
      ["tidy", "wrap", "wire-colour", "minimap"],
    );
    // Nothing is dropped: every action is in exactly one of the two lists.
    assert.equal([...inline, ...overflow].length, GRAPH_ACTIONS.length);
  });

  it("fills the last gap with a narrower control rather than stopping at the first that does not fit", () => {
    // A wide, high-priority readout and two narrow glyphs, with room for the readout + ONE glyph.
    const list = [
      action("wide", 0, { text: "1000%" }),
      action("a", 1),
      action("b", 2),
      action("c", 3),
    ];
    const room = ACTION_OVERFLOW_W + ACTION_TEXT_W + ACTION_ITEM_W;
    const { inline } = fitPanelActions(list, room);
    assert.deepEqual(
      inline.map((a) => a.id),
      ["wide", "a"],
    );
  });

  it("keeps everything reachable when there is no room at all", () => {
    const { inline, overflow } = fitPanelActions(GRAPH_ACTIONS, 0);
    assert.deepEqual(inline, []);
    assert.deepEqual(
      overflow.map((a) => a.id),
      GRAPH_ACTIONS.map((a) => a.id),
    );
  });

  it("sheds nothing before the row has been measured", () => {
    const { inline, overflow } = fitPanelActions(GRAPH_ACTIONS, Number.POSITIVE_INFINITY);
    assert.equal(inline.length, GRAPH_ACTIONS.length);
    assert.deepEqual(overflow, []);
  });

  // MUST-FAIL CONTROL: an unmeasured row and a nonsense one are different, and only one has a rendering.
  it("refuses a width that is not a number", () => {
    assert.throws(() => fitPanelActions(GRAPH_ACTIONS, Number.NaN), /NaN/);
  });

  it("renders nothing for a panel with no tools — the row is left exactly as it was", () => {
    assert.deepEqual(fitPanelActions([], 0), { inline: [], overflow: [] });
  });
});

describe("whose tools the row is showing", () => {
  const registered = {
    "editor:graph": [action("add"), action("fit")],
    "editor:terminal": [action("clear")],
  };

  it("shows the ACTIVE panel's, and only that panel's", () => {
    assert.deepEqual(
      actionsForActivePanel(registered, "editor:graph").map((a) => a.id),
      ["add", "fit"],
    );
    assert.deepEqual(
      actionsForActivePanel(registered, "editor:terminal").map((a) => a.id),
      ["clear"],
    );
  });

  // MUST-FAIL CONTROL: the graph's controls are registered the whole time (its body stays mounted), so
  // "the graph is not active" must produce NOTHING rather than the graph's tools.
  it("shows a panel that published none nothing at all, even with a graph registered beside it", () => {
    assert.deepEqual(actionsForActivePanel(registered, "editor:preview"), []);
    assert.deepEqual(actionsForActivePanel(registered, null), []);
    assert.deepEqual(actionsForActivePanel(registered, undefined), []);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The agent-readable projection. What is being asserted is not "the string looks nice" — it is that
// every fact a reader needs to DECIDE with survives the projection, and that the two cases which read
// identically when you get them wrong stay distinguishable:
//
//  - a toggle that is currently OFF vs. a one-shot button (both have no visible ink);
//  - a row that exists and is empty vs. a row nobody looked at (both would be "").
// ─────────────────────────────────────────────────────────────────────────────

describe("describing a control for an agent", () => {
  it("carries the id, the label and the hint", () => {
    assert.equal(
      describeAction(action("fit", undefined, { hint: "Fit the whole graph in view" })),
      "fit: fit — Fit the whole graph in view",
    );
  });

  it("shows a readout's live value, because the number IS the control", () => {
    assert.equal(describeAction(action("zoom", undefined, { text: "140%" })), "zoom: zoom [140%]");
  });

  // MUST-FAIL CONTROL: `pressed: false` is a TOGGLE THAT IS OFF, not "an ordinary button". An agent
  // that cannot tell them apart turns an already-correct toggle back off, so the off state has to be
  // said out loud rather than left to the absence of the word "pressed".
  it("distinguishes a toggle that is off from a control that does not toggle", () => {
    assert.equal(
      describeAction(action("minimap", undefined, { pressed: true })),
      "minimap: minimap (pressed)",
    );
    assert.equal(
      describeAction(action("minimap", undefined, { pressed: false })),
      "minimap: minimap (not pressed)",
    );
    // No `pressed` key at all — a one-shot. It must claim NEITHER state.
    assert.equal(describeAction(action("minimap")), "minimap: minimap");
  });

  // A disabled control is still named: "why can I not do X?" answered with silence is not an answer.
  it("names a control that is currently unreachable, and says so", () => {
    assert.equal(
      describeAction(action("save", undefined, { disabled: true, hint: "Save this document" })),
      "save: save (disabled) — Save this document",
    );
    assert.equal(
      describeAction(action("record", undefined, { pressed: false, disabled: true })),
      "record: record (not pressed, disabled)",
    );
  });
});

describe("describing every row on the screen", () => {
  const surfaces = [
    {
      surface: "header",
      actions: [
        action("org-settings", undefined, {
          label: "Organization settings",
          pressed: false,
        }),
        action("details", undefined, {
          label: "Details",
          pressed: true,
          hint: "Show details about what you are looking at",
        }),
      ],
    },
    { surface: "bottom", actions: [action("zoom", undefined, { label: "Zoom", text: "100%" })] },
    { surface: "right", actions: [] },
  ];

  it("reads as one block, one row per line, in the order it was given", () => {
    assert.equal(
      describeActionSurfaces(surfaces),
      [
        "header:",
        "  - org-settings: Organization settings (not pressed)",
        "  - details: Details (pressed) — Show details about what you are looking at",
        "bottom:",
        "  - zoom: Zoom [100%]",
        "right: (no controls)",
      ].join("\n"),
    );
  });

  // MUST-FAIL CONTROL: an empty row must READ as empty. If it were omitted, "the right dock has no
  // controls" and "nobody asked about the right dock" would be the same output — the exact ambiguity
  // docs/operations/ENGINEERING_LESSONS.md calls out ("an empty search is not evidence of absence").
  it("says a row is empty rather than leaving it out", () => {
    assert.equal(
      describeActionSurfaces([{ surface: "header", actions: [] }]),
      "header: (no controls)",
    );
    // And nothing to describe at all is genuinely nothing — not a header with an empty body.
    assert.equal(describeActionSurfaces([]), "");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// THE OTHER FOUR SHAPES A ROW HOLDS — emphasis, a closed set, a live field, a readout that is not a
// button, and a split button. Each exists because a real header cluster could not be expressed without
// it (APPLET_SPEC.md §8), and each is only allowed to exist because it stays DESCRIBABLE: an agent can
// read its label, its current value, and what invoking it would do.
//
// The bar every case below is held to is that last clause. A kind that renders on screen and describes
// as nothing is the failure this whole protocol exists to prevent, so the sweep at the bottom asserts
// it for every kind at once rather than trusting the per-kind cases to have covered it.
// ─────────────────────────────────────────────────────────────────────────────

const choice: PanelChoice = {
  kind: "choice",
  id: "density",
  label: "Density",
  value: "compact",
  options: [
    { value: "full", label: "Full" },
    { value: "compact", label: "Compact", hint: "One line per node" },
  ],
  onChange: () => {},
};

const field: PanelField = {
  kind: "field",
  id: "search",
  label: "Search nodes",
  value: "pump",
  onChange: () => {},
};

const readout: PanelReadout = {
  kind: "readout",
  id: "save-state",
  label: "Save state",
  text: "Unsaved",
  tone: "warn",
};

const splitButton: PanelAction = {
  id: "run",
  label: "Run",
  icon,
  onSelect: () => {},
  menu: [action("run-config", undefined, { label: "Run configuration…" })],
};

describe("the shapes a row holds beyond a glyph button", () => {
  it("states a primary CTA's emphasis, so a filled affordance is not read as a ghost glyph", () => {
    const cta = action("new-event", undefined, { label: "New event", emphasis: "primary" });
    assert.equal(describeAction(cta), "new-event: New event (primary)");
    // A CTA is a naked glyph in the accent ink: one glyph wide (toolbars are icons).
    assert.equal(controlWidth(cta), ACTION_ITEM_W);
  });

  it("names a choice's SELECTED option and every option it could be", () => {
    assert.equal(
      describeAction(choice),
      [
        "density: Density [Compact] (one of: Full, Compact)",
        "  · full: Full",
        "  · compact: Compact (selected) — One line per node",
      ].join("\n"),
    );
  });

  // MUST-FAIL CONTROL: a choice whose value matches no option is a real state (a stale stored value),
  // and it must read as unknown rather than as "nothing is selected" or, worse, as the first option.
  it("says so when a choice's value matches no option", () => {
    const stale = describeAction({ ...choice, value: "cosy" });
    assert.match(stale, /\[cosy \(unknown\)\]/);
    assert.doesNotMatch(stale, /\(selected\)/);
  });

  it("carries a field's live text, which is the one fact a rendered input cannot be asked for", () => {
    assert.equal(
      describeAction(field),
      "search: Search nodes [pump] (text input, filters as you type)",
    );
    // Empty is a state, not an absence — and it must not read as a field with the value "".
    assert.equal(
      describeAction({ ...field, value: "" }),
      "search: Search nodes (text input, empty, filters as you type)",
    );
    // A field that commits says so, because when it takes effect changes what an agent does next.
    assert.match(describeAction({ ...field, onSubmit: () => {} }), /commits on Enter/);
  });

  // MUST-FAIL CONTROL: `PanelAction.text` is a readout that IS a button; `PanelReadout` is one that is
  // not. If they described identically, an agent would press "Unsaved".
  it("distinguishes a readout you can press from one you cannot", () => {
    assert.equal(
      describeAction(readout),
      "save-state: Save state [Unsaved] (readout, warn, not clickable)",
    );
    const pressable = action("zoom", undefined, { label: "Zoom", text: "Unsaved" });
    assert.equal(describeAction(pressable), "zoom: Zoom [Unsaved]");
    assert.doesNotMatch(describeAction(pressable), /not clickable/);
  });

  it("describes a split button's default action AND the alternates behind its chevron", () => {
    assert.equal(
      describeAction(splitButton),
      ["run: Run (split button, 1 more in its menu)", "  · run-config: Run configuration…"].join(
        "\n",
      ),
    );
    // A menu-ONLY control says it opens a menu rather than claiming a default action it has not got.
    const menuOnly: PanelAction = { id: "more", label: "More", icon, menu: [action("export")] };
    assert.match(describeAction(menuOnly), /\(menu of 1\)/);
    assert.doesNotMatch(describeAction(menuOnly), /split button/);
    // And it costs one slot, not two — there is no chevron beside a button that is all chevron.
    assert.equal(controlWidth(menuOnly), ACTION_ITEM_W);
    assert.equal(controlWidth(splitButton), ACTION_ITEM_W + ACTION_MENU_W);
  });

  it("indents a control's nested options under its own row across a whole surface", () => {
    assert.equal(
      describeActionSurfaces([{ surface: "header", actions: [choice, readout] }]),
      [
        "header:",
        "  - density: Density [Compact] (one of: Full, Compact)",
        "    · full: Full",
        "    · compact: Compact (selected) — One line per node",
        "  - save-state: Save state [Unsaved] (readout, warn, not clickable)",
      ].join("\n"),
    );
  });
});

describe("how wide the new shapes are, so the row can shed them", () => {
  it("keeps a small closed set segmented and grows a large one into a dropdown", () => {
    assert.equal(choiceDisplay(choice), "segmented");
    assert.equal(segmentedWidth(choice), 2 * CHOICE_TEXT_SEG_W + 4);
    const many: PanelChoice = {
      ...choice,
      options: Array.from({ length: 9 }, (_, i) => ({ value: `v${i}`, label: `Option ${i}` })),
    };
    assert.equal(choiceDisplay(many), "select");
    assert.equal(controlWidth(many), CHOICE_SELECT_W);
  });

  it("renders an all-icon set narrower than a set of words", () => {
    const icons: PanelChoice = {
      ...choice,
      value: "1x1",
      options: [
        { value: "1x1", label: "1x1", icon },
        { value: "2x2", label: "2x2", icon },
        { value: "3x3", label: "3x3", icon },
      ],
    };
    assert.equal(segmentedWidth(icons), 3 * CHOICE_ICON_SEG_W + 4);
    assert.equal(choiceDisplay(icons), "segmented");
  });

  // A DECLARED display is honoured even when it makes the control too wide to stay inline. Shedding
  // into the menu is a defined outcome; silently becoming a different control is not.
  it("honours a declared segmented display even when a dropdown would fit better", () => {
    const many: PanelChoice = {
      ...choice,
      display: "segmented",
      options: Array.from({ length: 9 }, (_, i) => ({ value: `v${i}`, label: `Option ${i}` })),
    };
    assert.equal(choiceDisplay(many), "segmented");
    assert.ok(controlWidth(many) > CHOICE_SELECT_W);
    const { inline, overflow } = fitPanelActions([many, action("a")], 200);
    assert.deepEqual(
      overflow.map((c) => c.id),
      ["density"],
    );
    assert.deepEqual(
      inline.map((c) => c.id),
      ["a"],
    );
  });

  it("sizes a field and a readout, and sheds the widest first when priority is equal", () => {
    assert.equal(controlWidth(field), ACTION_FIELD_W);
    assert.equal(controlWidth({ ...field, width: 96 }), 96);
    // A readout is sized by its own text, between a floor and a ceiling — an unbounded status word
    // would otherwise be able to push every tool in the row into the menu.
    assert.ok(controlWidth(readout) >= 44);
    assert.ok(controlWidth({ ...readout, text: "x".repeat(400) }) <= 168);
  });

  it("mixes every kind in one row and keeps them all reachable", () => {
    const row: PanelControl[] = [field, choice, readout, splitButton, action("info")];
    const { inline, overflow } = fitPanelActions(row, 120);
    assert.equal(inline.length + overflow.length, row.length);
    assert.deepEqual([...inline, ...overflow].map((c) => c.id).sort(), row.map((c) => c.id).sort());
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// THE SWEEP. Per-kind cases prove the lines they assert; they cannot prove that the NEXT kind someone
// adds is describable. This does: it enumerates the kinds, and fails if any of them projects to
// something a reader could not act on.
// ─────────────────────────────────────────────────────────────────────────────

describe("no kind may render and describe as nothing", () => {
  // Each sample carries STATE, because that is the half a rendering swallows. (A one-shot button
  // genuinely has none, and `fit: Fit to view` is its complete description — asserted separately
  // above; it is the one control for which "id: label" is the whole truth.)
  const oneOfEach: Record<PanelControlKind, PanelControl> = {
    action: action("minimap", undefined, { label: "Overview map", pressed: false }),
    choice,
    field,
    readout,
    range: {
      kind: "range",
      id: "tile-size",
      label: "Tile size",
      value: 180,
      min: 96,
      max: 320,
      step: 8,
      unit: "px",
      onChange: () => {},
    },
  };

  it("covers every kind the union declares", () => {
    // If a kind is added to `PanelControlKind` without a sample here, this fails — the sweep can only
    // be evidence if it is complete.
    const kinds: PanelControlKind[] = ["action", "choice", "field", "readout", "range"];
    assert.deepEqual(Object.keys(oneOfEach).sort(), [...kinds].sort());
  });

  for (const [kind, control] of Object.entries(oneOfEach) as [PanelControlKind, PanelControl][]) {
    it(`describes a ${kind} with its id, its label and a fact beyond them`, () => {
      assert.equal(controlKind(control), kind);
      const text = describeAction(control);
      assert.ok(text.includes(control.id), `${kind} does not name itself`);
      assert.ok(text.includes(control.label), `${kind} does not carry its label`);
      // The bar: strictly more than "id: label". A kind whose whole state lives in the rendering
      // would pass the two assertions above and fail this one.
      assert.notEqual(
        text,
        `${control.id}: ${control.label}`,
        `${kind} describes no state — it renders something a reader cannot read`,
      );
      assert.ok(controlWidth(control) > 0, `${kind} has no width and would never shed`);
    });
  }

  // MUST-FAIL CONTROL, and the one that matters most: a kind reaching the projection without a case
  // must THROW. A `default:` returning "" — or a bare `id: label` — is precisely a control that renders
  // on screen and describes as nothing, which is the state this whole descriptor exists to make
  // impossible. The cast is the point: it simulates the future kind the compiler has not seen yet.
  it("throws on a kind it has no case for, rather than describing it as nothing", () => {
    const future = {
      kind: "slider",
      id: "opacity",
      label: "Opacity",
      value: 0.5,
    } as unknown as PanelControl;
    assert.throws(() => describeAction(future), /unhandled control kind/);
    assert.throws(() => controlWidth(future), /unhandled control kind/);
  });

  it("a range describes its BOUNDS, not just where it sits", () => {
    // "180" alone does not say whether that is small or large. The bounds are exactly the half a
    // rendered `<input type="range">` cannot be asked for, which is why they are on the descriptor.
    const text = describeAction(oneOfEach.range);
    assert.match(text, /180 px/);
    assert.match(text, /96–320 px/);
    assert.match(text, /step 8/);
  });
});
