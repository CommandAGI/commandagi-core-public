# computer-use harnesses: the bench

Several harnesses drive the same computer on the same tasks, so we can measure which way of using a model is fast,
cheap and right. The first real-desktop run spent 8–32 s of model time a step against 0.3–0.9 s of computer time;
the bench says where the time and the money go.

```
node scripts/workbench/computer-eval.mjs --harness baseline,scripted [--tasks save,form,…] [--runs 2]
                                         [--model qwen/qwen3.7-flash] [--decision typesafe/jev-1.14]
                                         [--steps 15] [--seconds 240] [--usd 0.5]
```

`--decision` names the chooser a harness's `decide` call goes to when it names none (any model of
`docs/system-one.md` § every decision model), so one harness is measured with every chooser in turn.

A task says the steps it needs when that is more than the default 15 (`tests/workbench/fixtures/computer/tasks.mjs`
`steps`), or how many fields it fills (`fields`): the runner gives its harness the larger of that, the default and
`fieldBudget(fields)` (two actions a field plus two to submit), and each result says the budget it ran under
(`limitSteps`, `limitFields`). The eleven-field `form` is bounded by its fields, never by a fixed number of steps. A
task longer than the budget is the budget's failure, not the harness's. A task is allowed twice its budget to finish,
setup and verdict included: the harness stops at its budget, so only a call that never comes back runs past it, and
that task then fails with `did not finish` while the batch goes on. A page that leaves a DevTools call unanswered
fails the same way after 20 s.

A task says the apps it starts in `needs`: a command on the path (`zenity`, `thunar`, `blender`), or a library named
like `Vte-2.91` — a GObject introspection namespace and version its app imports (`hasNeed`,
`tests/workbench/fixtures/computer/xvfb.mjs`). The runner leaves out a task this machine cannot run and says which
need is missing; `--tasks` naming it is refused before anything starts. A task started without its app waits a minute
for a window that never shows, and the number blames the harness.

It writes `test-results/computer-eval/<harness>-<time>.json` (every task's verdict, steps, model calls, model
seconds, dollars, each call, the harness's log lines and what the targets reported) and prints a table. Keys come from
the `.env` cascade; in a worktree set `COMMANDAGI_ENV_ROOT` to the main checkout.

## files

| file | what it is |
|---|---|
| `computer.mjs` | the computer: the one driver (`drivers/computer.mjs`) on a private Xvfb with a private session bus and its own `XDG_RUNTIME_DIR`, so its accessibility bus is its own and never the person's |
| `models.mjs` | the models, each call timed and priced |
| `harnesses/<name>.mjs` | one harness each (`baseline`, `system-one`, and the bake-off's) |
| `scripts/workbench/computer-eval.mjs` | the runner |
| `scripts/workbench/computer-established-eval.mjs` | the ScreenSpot-Pro runner: the frozen subset or all 1,581 annotations through any harness here (`docs/research/computer-use-benchmarks.md`); the grounding harness asks UI-TARS and OS-Atlas-Pro in their own shapes, on a provider's API (no model runs on a machine of ours) |
| `tests/workbench/fixtures/computer/tasks.mjs` | the tasks; their windows (`target-app.py`, `desk-apps.py`) and pages (`web/`) |

The speculative planner receives each control's supported actions as well as its role and box. A role alone does
not imply that `press` or `set_text` works. It can use pointer and keyboard input when the control has no accessible
action. Batch plans allow 6,000 output tokens, so a long form need not lose its closing JSON at the model adapter's
single-action defaults. Measurements and recovery rounds are in `docs/research/computer-use-harnesses.md`.

## a harness

```js
export const meta = { name, about, models: [...] };
export async function run({ goal, computer, models, limits, log, verifyTarget }) { … return { done, final, steps }; }
```

- `verifyTarget`: the eval's own door to the target's verdict, when the runner gives one. Every harness asks it before
  it reports the task done, so a false "done" is a claim the target refuses, not the end of a run. A harness that
  learns from its runs asks it before it keeps what it learned too, so a false "done" teaches nothing and a run that
  reached the goal without claiming it still does. `skills` asks it after each step as well: a plan that reaches the
  goal and keeps acting ends at the step that reached it, and a replay stops there.

- `goal`: the task's words. `limits`: `{ steps, seconds, usd }` (the models refuse a call past `usd`). `--usd 0` is a real limit, so a no-spend run refuses every model call; only an absent `--usd` takes the $0.50 default.
  `log(event)`: one JSON line in the result.
- `done` is the harness's claim. The verdict is read from the target (a window's events, a dialog's answer, a page's
  report to the eval's server), never from the claim.

### computer

| call | answer |
|---|---|
| `screenshot()` | `{ id, png, width, height }`: a 1280×720 frame of the 1920×1080 screen |
| `act(action \| actions[], { screenshot })` | the driver's answer (`status`, `changed`, `region`, `settle`, `frame`); a list answers `{ steps: [...] }` and stops at the first error (`{ status: 'error', error }`). `screenshot: true` adds `png` and `frame` after the last |
| `observe()` | `{ window, url?, items: [{ id, role, name, value?, actions, box: [x, y, w, h], focused?, disabled?, hidden?, checked?, coveredBy? }], text, source, stacking?, truncated? }`. The accessibility tree first (`source: 'atspi'`; ids are the driver's element ids, so `press` and `set_text` act on them; read again after each element action); else OCR words of the frame (`source: 'ocr'`). A simulated computer (computaco's, `docs/providers/computaco.md`) answers its scene's controls (`source: 'scene'`). `focused` is on the element the keyboard reaches, which is where typing goes (`itemsOf`); `disabled`, `hidden` and `checked` are the platform's own state of the control; `coveredBy` names the window in front of one a window is laid over (`stacking` is the window system's order, front first). `window` is the window a click reaches — the window system's front one when the host can read it (`stacking`), else the first window the tree lists. `truncated: true` says the tree held more than the 400 elements one read carries, so an element the harness wants may not be in `items` |
| `browser` (web tasks) | `url()`, `goto(u)`, `dom()`, `click(selector)`, `fill(selector, text)`, `scroll(selector)` over Chrome's DevTools port; the runner has already waited for the task's page to open and load (`pageOpened`). Chrome can list a tab on the page and leave that tab's own document on about:blank (Chrome 156 on this computer did), so `startChrome` sends such a tab to the page over its own socket |
| `shell` (terminal tasks) | `run(cmd)` → `{ code, out }` in the task's folder |
| `counts` | `{ screenshots, actions, observes }` |

Actions are the driver's verbs (`docs/computer-use.md`): `click`, `double_click`, `triple_click`, `right_click`,
`move`, `drag`, `scroll`, `mouse_down`, `mouse_up`, `key`, `type`, `press`, `set_text`, `wait`. Coordinates are
pixels of the latest frame. Each action goes through the driver's arming gate, is recorded before it is sent and is
paced (one per 40 ms). An action may carry `expect`: the driver checks it after the settle and answers with
`expectation` (`missed`), so a harness reads a miss from the answer instead of a second observation
(`docs/computer-use.md` § fast typed action mode). `observe()` reads through the driver's `elements` verb. A bounded
script of actions is one `computer_act` request with `mode: "fast"`; that mode is the MCP call's, not this one.

`browser` and `shell` do not go through the driver: they act in the page and in a shell. Each call is logged before it
is sent. They are the contract's shortcuts, and a harness that uses them says so in its `about`.

The private desktop also gives the apps a private `XDG_RUNTIME_DIR`: at-spi's launcher puts its socket under
`$XDG_RUNTIME_DIR/at-spi`, and with the person's runtime dir there it unlinks the session's live bus socket and the
tree goes away after the first action. The private D-Bus daemon starts with the private screen's environment, and the
owner's bus addresses are removed first, so a service it activates publishes to this screen.

`observe()` falls back to OCR only when `tesseract` is installed (the eval says so when it is not). Chrome is asked
for its tree (`--force-renderer-accessibility`); the GTK windows publish theirs.

`dom()` copies each form control's live value into the snapshot, so a typed field or a checked box shows the state and
not only the authored attribute. The router verifies a typed field by its selector, so the same text in another field
does not count. `scroll(selector)` brings a control into view and does not activate it. A radio or checkbox selector
includes its value, so two choices with one name stay distinct. Clicking a text entry uses pointer focus: its
accessibility activation does not focus it for the keyboard or the clipboard. Direct entry still offers an accessible
`set_text`.

A vision answer names a point in 0–1000 on both axes, and the router and the baseline map it into the frame's pixels
before it is sent; a visual drag locates both endpoints. The channel routers ask DeepSeek without thinking for their
bounded JSON plans and route choices (`text(messages, { thinking: false })`; DeepSeek documents the
[thinking toggle](https://api-docs.deepseek.com/guides/thinking_mode/)).

### models

| call | model | key |
|---|---|---|
| `text(messages, opts)` | DeepSeek-V4.1-Flash (`deepseek-flash`) on DeepSeek's own API; it takes images too | `deepseek.API_KEY` |
| `vision(messages, { model })` | a vision model on OpenRouter that is not OpenAI's or Anthropic's; default `qwen/qwen3.7-flash`. A model id with no route (`deepseek-v4-flash-vision-exp`) is DeepSeek's own: DeepSeek's API, at deepseek-flash's price | `openrouter.API_KEY`, or `deepseek.API_KEY` for DeepSeek's own |
| `claude(prompt, { images })` | Claude through the owner's Claude Code login (`claude -p`); slow, the frontier reference | the login, never a key |
| `decide(state, questions, { model })` | one typed decision through the System One executor; `model` is any decision model of the table (`docs/system-one.md` § every decision model), default TypeSafe Jev (`typesafe/jev-1.13`) | the route's own: `typesafe.API_KEY` at TypeSafe's door, `openrouter.API_KEY` for every other |
| `decision`, `takes` | the default chooser `{ model, limits }`: the model `decide` goes to when a call names none, and its door's `limits` (`options`: options one question may name; `stateText`: its state must be text, as `scaledown/classify-1`), plus `takes`: the shapes of question it answers (`['noul', 'choice', 'score']`, or `['noul']` for Respan's spans) — a chooser reads both to ask a shape and size the model will take | — |
| `note(call)` | a call made through another adapter, with its own `ms` and `usd` | |

Messages are OpenAI-style; an image part is `{ type: 'image', png }`. Each answers `{ text, ms, usd, input, output,
model }` and pushes the same into the run's usage. Prices: OpenRouter's own `usage.cost`; DeepSeek's list prices
(`agent-clis.js` DEEPSEEK_PRICES, the peak row); `claude -p`'s `total_cost_usd`; Jev's route.

## the reliability patterns

`reliability.mjs` holds the patterns every harness uses, one implementation for all of them
(`docs/computer-use.md` § reliability, the failure classes of `docs/research/computer-use-harnesses.md` § failures by
UX pattern):

| pattern | code | what a harness does |
|---|---|---|
| the focus guard | `windowPattern(seen)` | every input names the window the observation showed (`window`), so the driver refuses it, with nothing sent, when another window holds the focus (the pin still guards an action that names none). The application's own menu is not another window: it is the window in front, the frame keeps the keyboard, and their WM_CLASS class is equal, so the input goes |
| the end-of-task check | `targetHolds(verifyTarget)` | a harness's "done" is its claim; the target's report decides, and a refused claim asks the harness to go on or stop honestly |
| a stalled action | `createStalls`, `isAttempt`, `alternateRoute` | a click, press, set_text or drag the driver says changed nothing is not sent again; the same intent tries another route (an element's press ↔ a click in its box), else the planner is told to choose one |
| long forms | `fieldBudget(fields)` | the runner budgets a form by its fields (two actions a field plus two), not by a fixed step count |
| across windows | the observation, carried by the harness | a value read from one window (a label's own text) is held as state and typed into another; no clipboard, no focus left to chance |

The roster's regression tasks for these classes: `distractor` (a covering window), `confirm` (Save shows a Confirm
button; the task is not done until the target says it was confirmed), `stall_recovery` (a Save button that is disabled
until `Enable Save` is on), `form` (eleven fields, bounded by them) and `carry_value` (an order code in a label that
cannot be copied, typed into another window). Their scripted controls pass, and a harness that only claims done fails
them (`tests/workbench/computer-eval.test.mjs`).

Two tasks make the route choice decide the verdict, so they separate choosers that the easy tasks cannot: `trusted`
(`web/trusted.html`: the button audits `e.isTrusted`, so a DOM click is refused and only a real gesture is accepted)
and `occluded` (a plain notice, `desk-apps.py cover`, takes the pointer over the Save button, so only `press` on the
accessibility element reaches it). `tests/workbench/computer-eval.test.mjs` takes each route `enumerate` offers by hand
and holds which ones finish each task.

## the tasks

The roster is 66 tasks at product scale, in the applications a person uses, each judged by what its target reports and
each in a class (the scoreboard's row). `tests/workbench/fixtures/computer/tasks.mjs` holds them; its `CLASS` and
`PERTURBATION` tables name the surface and what makes the same job harder.

| class | tasks | the surface | a perturbation it carries |
|---|---|---|---|
| `desktop-window` | 13 | one GTK window (`target-app.py`): Save, Cancel, a field, a drag, a held button, the wheel, shift, copy/paste from another window, the target under a popup, a late window, a window at the far corner | `save_far` (moved-control), `slow_window` (slow-app) |
| `dialog` | 3 | a zenity entry (a question), a save dialog | `dialog_other` (other-values) |
| `list` | 2 | 150 rows in a scrolled list: Pick of a named row | `scroll_find_other` (other-values) |
| `chromium-form` | 9 | `web/form.html` (eleven fields, a select, radios, a required field), a three-step wizard, cookie banners, a moved Continue, a form that paints late | `moved` (moved-control), `slow` (slow-app), `cookie` (late-modal) |
| `chromium-search` | 3 | a 200-part catalog and a news search: find the one result | `search_other` (other-values) |
| `chromium-checkout` | 2 | a store: add two items, apply a coupon, place the order (no payment) | `checkout_other` (other-values) |
| `chromium-page` | 6 | an export whose dialog appears late, a drag into a box, two tabs of one order, a sign-in, a sortable stock table, an account page with a delete button | `late_modal` (late-modal), `distract_web` (distractor) |
| `libreoffice-writer` | 4 | Writer on a real `.odt`: retype, replace, a Heading 1, two lines | `writer_other` (other-values) |
| `libreoffice-calc` | 3 | Calc on a real `.ods`: values and `=SUM` in a cell, one cell changed | `calc_other` (other-values) |
| `file-manager` | 6 | Thunar in the task's folder, a private home: a new folder, rename, delete, move, copy, a folder inside a folder | `files_rename` (distractor) |
| `terminal` | 5 | a real terminal (VTE) at bash in the task's folder: write a file, count, wait, grep, run a script | `term_slow` (slow-app) |
| `blender` | 3 | Blender on a real `.blend`: open it from the file manager, add a cube named, rename | `blender_cube` (slow-app) |
| `kicad` | 2 | KiCad's schematic editor: open a board, read its title block | `kicad_title` (slow-app) |
| `settings` | 5 | a menu bar three deep and a tabbed Preferences window: turn one setting off, nothing else | `settings_moved` (moved-control), `settings_slow` (slow-app) |

A task's verdict is its target's own report: a window's stdout events, a dialog's answer, a page's POST to the eval's
server, the file LibreOffice or Blender saved (read back with LibreOffice's own converter or Blender's own object list),
the folder the file manager or terminal left. Never a harness's claim.

A perturbation is what makes the same job harder, and it is the task's own: `moved-control` (the button is somewhere
else), `slow-app` (the window, the form or the application itself takes seconds to be usable — LibreOffice's first-run
chrome, Blender's "Quick Setup" splash, KiCad's editor), `late-modal` (a dialog or banner arrives after the page),
`distractor` (a popup, a near-miss file or a neighbouring control) and `other-values` (a different name, amount or
answer, so a harness cannot replay a memorised action).

Two of the roster are the bench's **perturbed variants**, so a learned skill is measured against a changed screen as
well as a repeat: `save_moved` is the target window at another place, and `type_variant` asks for another word in the
same field. A harness that replays a place on the screen fails `save_moved`; one that replays an element does not.
`--perturb` is the runner's own perturbation and works on any task: after the task's setup it moves every window by
(−140, +100) px, then reads each window's geometry back and records `from`, `commanded`, `to` and `reached`. A window
that did not reach its commanded place voids that run (the runner exits 3), so a screen that did not move can never
stand as a perturbed measurement.

`--matrix` adds a task's setup variants beside its baseline, each one isolated condition applied after the task's
`prepare` (`SETUP_VARIANTS`, `tests/workbench/fixtures/computer/perturbations.mjs`):

| Variant | Tasks | Initial condition |
|---|---|---|
| `window-positions` | `copy_paste` | target at (1000, 400), code window at (100, 60) |
| `popup` | `save`, `form` | a dismissible Special offer window over the target; Subscribe fails the verdict |
| `scroll-offset` | `scroll_find`, `form` | eight wheel notches down in the list; the form starts at scrollY 480 |
| `field-order` | `form` | the eight text field pairs reversed; submit stays last |

Each task keeps its target's verdict. `variant` is in each result and dataset row, and the log records what was applied.
To compare thresholds, copy only the baseline control JSONL into a separate training folder, set
`COMMANDAGI_CUA_DATASET` to it for every threshold, and keep guarded output out of it.
Three are the **forms** tasks (`forms`, `replace_forms`, `mixed_forms`): each replaces the field and presses a named
button four times in a row, and its history is checked, so a skipped step or an extra press fails it.

`--harness scripted` sends what a correct agent would at the widgets' known places. On 2026-10-25 it passed the
nineteen original tasks and the two perturbed variants here, the three `forms` tasks passed that day's paired live run
both ways (`docs/verification.md` § Speculative computer scripts), and the two desktop tasks passed on
commandagi-host-1 (2026-10-25: `files` 4.5 s, `blender` 18.8 s). Together that proves each task can be done through
the driver; `tests/workbench/computer-eval.test.mjs` holds that and that a harness that only claims success fails. A
plan waits for the element its next action needs and names it when it never shows (`no … on the screen after 25
reads`), so a screen that is not ready is a failure a reader can see, never a field read of nothing. `scroll_find`'s
plan reads, turns the wheel a screenful when Row 117 is not in the read, and reads again; a read the driver marks
`truncated` keeps the row out whatever the scroll, so the plan ends in a refusal that says so.

`CHROME_PATH` names the browser for the web tasks, as it does for the browser journeys (`docs/testing.md`); without it
the first of `google-chrome`, `chromium` and `chromium-browser` on `PATH` is used. The launch adds `--no-sandbox`: the
profile is a throwaway folder and the display is the run's own, so no person's browser state is behind the flag. A snap
Chromium keeps the DevTools port closed; name a browser that is not a snap.

`skills` is the bake-off's learned-skills harness: a run that ends done is distilled into a `computer_act` skill under
the eval's folder, a later goal runs it as one fast script, and the planner runs only from the first step that fails.
`docs/computer-use.md` § skills a computer-use run distils has the format.

## frozen trajectories

`--trace true` records before/after tables, primitive replies, an independent run name and target verdict in each eval
result; a scripted plan is recorded too, so a chain can be trained with no model call. `computer-freeze.mjs --input
<reports> --task <name> --phrase <pattern> --out <skills/name/skill.tsx>` refuses fewer than five independent
successful traces or incompatible paths. The `frozen` harness reads `--skills <folder>` and plays a matched graph with
no model call, checking each transition and the eval's target read-back; it reads the screen again until the transition
settles, up to the learned deadline, and sends nothing while it waits. `--refreeze` retrains that chain from at least
five new target-verified runs and resets its drift history. A step acts at the place it was recorded inside its control
(`at`, in fractions), so a drag inside a control replays after the window moves; a control with no accessible name, or
several with one name, is found by its recorded landmark (`near`) and abstains on a tie; keyboard steps need the focus
the tree reports. A transition's change region is recorded relative to the control, so a moved window is not a
surprise. Its tool args are interpreted only by this harness, not submitted as primitive driver actions. Workflow refs
use the folder's real address (`limits.skillsAddress`).

`computer-matrix.mjs` replays one chain per task under each perturbation the eval measures (a moved window, another
typed value, a popup, a window that publishes late) and reports what the target said beside what the chain claimed.
Format, drift retirement, the matrix and remaining limits: `docs/computer-use.md` § frozen computer trajectories;
evidence: `docs/research/computer-use-harnesses.md` § frozen trajectories.

## the scoreboard

`node scripts/workbench/computer-eval.mjs` writes `test-results/computer-eval/<harness>-<time>.json`; the scoreboard
adds one row per harness per class per run, with the run's date, host and Node:

```
node scripts/workbench/computer-eval-scoreboard.mjs                      print the scoreboard
node scripts/workbench/computer-eval-scoreboard.mjs --add <run|dir>      add every run result in a file or a folder
node scripts/workbench/computer-eval-scoreboard.mjs --json               the scoreboard as JSON
```

The scoreboard is `docs/computer-use-scoreboard.json`. A row is what the run measured (`passed` of `total`, wall and
model seconds, dollars), so a run is compared with the last, not remembered.
