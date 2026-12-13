/**
 * WHAT THIS PLATFORM CAN DRIVE — the controllers, as rows rather than as a switch statement.
 *
 * The host runtime grew from one machine driver to a fleet of them in a day, and every consumer that
 * wanted to ask a question about them had to import the daemon to find out. The web app cannot: nothing
 * in `deployments/platform/cloudflare/web-app-worker` may import `deployments/clients/computer-host-daemon`, so a "what kind of machine is this?" picker had no
 * data to render and the fleet pages could not say what a machine was even after it connected.
 *
 * So the CATALOG lives here, beside `EMBODIMENT_KINDS` and `HID_RELAY_PROVIDERS`, for the same reason
 * those do: it is a fact about the platform that several deployables need and none of them owns. The
 * IMPLEMENTATIONS are the one driver catalog (`packages/domain/world/drivers.js`): each id here maps to a catalog driver
 * and channel in `packages/domain/world/embodiments.js` (MACHINE_DRIVERS), and the daemon drives it through that
 * catalog (`WorldMachine`). `tests/workbench/embodiments.test.mjs` keeps the two id lists in step
 * (docs/devices.md § from old commandagi).
 *
 * ## `verified` is a field, not a comment
 *
 * Every driver in this tree was written against a protocol grammar and a loopback fake, and not one of
 * them has been on a machine. That has been true since the first one and it is recorded in each file as
 * a `⟨needs real host⟩` comment — which is the right thing to write for a reader of the source and the
 * wrong thing to rely on for a person about to send G-code to a spindle.
 *
 * Making it DATA means a picker can show it, a fleet page can badge it, and — the part that matters —
 * promoting a driver to `hardware` is a deliberate edit somebody has to justify, rather than a comment
 * quietly rotting into a claim nobody re-checked. It is the same argument as `HidRelaySupport`'s
 * `blocked` vs `unbuilt`: two states that look alike from outside and mean different things.
 */

/** How the host reaches the controller. Decides what a connect form has to ask for. */
export type MachineTransport = "serial" | "http" | "tcp";

/** What the machine is FOR. A controller may serve more than one — RepRapFirmware is all three. */
export type MachineFamily = "fdm" | "laser" | "cnc";

/**
 * How far a driver has actually been proven.
 *
 * - `loopback` — exercised against a fake that speaks the protocol's real grammar. Every driver here is
 *   at least this, and it is a real bar: it catches the wrong endpoint, the wrong units, the wrong
 *   handshake order. It does not catch a firmware that answers differently from its own documentation.
 * - `hardware` — somebody has run a job on the machine and the part came out. Nothing is here yet, and
 *   moving a row into it is a claim with a person's name behind it.
 */
export type MachineVerification = "loopback" | "hardware";

/** One field a connect form has to collect before this driver can be built. */
export interface MachineDriverField {
  /** Key on the host's printer declaration (`HostPrinterDecl` in background-service). */
  key: string;
  kind: "text" | "number" | "password" | "select";
  /** Required fields are what "this machine is not configured" means. */
  required: boolean;
  /** For `select` — the values, as ids. Words live in the catalogs, not here. */
  options?: readonly string[];
}

export interface MachineDriverDef {
  /** The `driver` value on a host declaration. Stable; it is stored in a config file. */
  id: string;
  /** The firmware or server this speaks to, as its own project spells it. Not a translated label —
   *  "GRBL" and "Klipper" are proper nouns and stay proper nouns in every locale. */
  product: string;
  transport: MachineTransport;
  /** Every family this controller is used for. Order is not significance. */
  families: readonly MachineFamily[];
  /**
   * Setpoints a machine on this driver MAY have. Not what it does have — several of these learn their
   * capabilities from the machine at connect time (RepRapFirmware reads its own `machineMode`), so this
   * is the ceiling a UI can offer, and the driver's own declaration at runtime is the truth.
   */
  mayHave: readonly ("temp" | "spindle" | "laser" | "feed_override")[];
  fields: readonly MachineDriverField[];
  verified: MachineVerification;
}

const PATH: MachineDriverField = { key: "path", kind: "text", required: true };
const BAUD: MachineDriverField = { key: "baud", kind: "number", required: false };
const URL_FIELD: MachineDriverField = { key: "url", kind: "text", required: true };
const API_KEY: MachineDriverField = { key: "apiKey", kind: "password", required: false };

/**
 * THE CONTROLLERS.
 *
 * A row per driver the host can build. Adding one is a row here and an implementation there; the guard
 * that keeps the two in step is `scripts/checks/check-machine-drivers.mjs`, which fails when a row names a
 * driver `buildPrinter` cannot construct or when `buildPrinter` handles one nobody declared.
 */
export const MACHINE_DRIVERS: readonly MachineDriverDef[] = [
  {
    // Marlin over a USB serial line — the firmware on most consumer FDM printers.
    id: "fdm-serial",
    product: "Marlin",
    transport: "serial",
    families: ["fdm"],
    mayHave: ["temp"],
    fields: [PATH, BAUD],
    verified: "loopback",
  },
  {
    // GRBL over serial. The tool is asked rather than guessed: the firmware is identical for a laser
    // and a mill, and only a person knows which is bolted to the gantry.
    id: "grbl",
    product: "GRBL",
    transport: "serial",
    families: ["laser", "cnc"],
    mayHave: ["laser", "spindle", "feed_override"],
    fields: [
      PATH,
      BAUD,
      { key: "tool", kind: "select", required: true, options: ["laser", "spindle"] },
      { key: "maxSpindleSpeed", kind: "number", required: false },
    ],
    verified: "loopback",
  },
  {
    // FluidNC and grblHAL, over telnet. The SAME dialect as `grbl` — verified against both firmwares at
    // HEAD, and the driver overrides no dialect hook at all — so this row exists for the transport and
    // for nothing else. A network machine that called itself `grbl` would be indistinguishable from a
    // cabled one in every log and every status line, which is the reverse of what an id is for.
    id: "grbl-network",
    product: "FluidNC / grblHAL",
    transport: "tcp",
    families: ["laser", "cnc"],
    mayHave: ["laser", "spindle", "feed_override"],
    fields: [
      { key: "host", kind: "text", required: true },
      { key: "port", kind: "number", required: false },
      { key: "tool", kind: "select", required: true, options: ["laser", "spindle"] },
      { key: "maxSpindleSpeed", kind: "number", required: false },
    ],
    verified: "loopback",
  },
  {
    // Repetier-Server. `slug` is required and not guessed: it is the server's internal per-printer
    // directory name, and a Repetier server routinely drives several machines at once — so there is no
    // "the printer" for a default to mean.
    id: "repetier",
    product: "Repetier-Server",
    transport: "http",
    families: ["fdm"],
    mayHave: ["temp"],
    fields: [URL_FIELD, API_KEY, { key: "slug", kind: "text", required: true }],
    verified: "loopback",
  },
  {
    // Smoothieware over serial. Close to GRBL and not the same: `!` is USB-only and config-gated, a
    // halt clears with `M999` rather than `$X`, and a laser build has no `M3`/`M5` at all.
    id: "smoothie",
    product: "Smoothieware",
    transport: "serial",
    families: ["fdm", "laser", "cnc"],
    mayHave: ["temp", "laser", "spindle", "feed_override"],
    fields: [
      PATH,
      BAUD,
      { key: "tool", kind: "select", required: true, options: ["laser", "spindle", "fdm"] },
    ],
    verified: "loopback",
  },
  {
    // The OctoPrint REST API in front of a printer. NOT Moonraker: its compatibility shim answers only
    // part of this surface, which is why Klipper has its own row.
    id: "octoprint",
    product: "OctoPrint",
    transport: "http",
    families: ["fdm"],
    mayHave: ["temp"],
    fields: [URL_FIELD, API_KEY, { key: "tool", kind: "text", required: false }],
    verified: "loopback",
  },
  {
    // Klipper, through Moonraker — and its own row rather than a note on OctoPrint's, because
    // Moonraker's OctoPrint-compatibility shim answers only part of that surface. A Klipper machine
    // configured as `octoprint` starts a job successfully and then finds pause and cancel do nothing.
    // One row covers Mainsail and Fluidd too: both are front ends over the same Moonraker.
    id: "moonraker",
    product: "Klipper",
    transport: "http",
    families: ["fdm"],
    mayHave: ["temp"],
    fields: [URL_FIELD, API_KEY, { key: "storage", kind: "text", required: false }],
    verified: "loopback",
  },
  {
    // PrusaLink — and the `line` field is not a convenience. The MK3-plus-Pi runs the Python server
    // and has motion and temperature control; the MK4/MK3.9/XL/MINI run Buddy firmware, whose entire
    // HTTP surface has no printhead, tool or bed route at all. Same product name, different machine,
    // and the driver declares different capabilities for each — so a person has to say which.
    id: "prusalink",
    product: "PrusaLink",
    transport: "http",
    families: ["fdm"],
    // The ceiling, reached only on the Python line, whose deprecated `web/controls.py` really does take
    // a nozzle and a bed target. A Buddy machine declares no setpoints AT ALL and still reports both
    // temperatures on every poll — measured and commandable are two axes, and this row is the second.
    mayHave: ["temp"],
    fields: [
      URL_FIELD,
      { key: "line", kind: "select", required: true, options: ["buddy", "prusalink-python"] },
      { key: "username", kind: "text", required: false },
      { key: "password", kind: "password", required: false },
      API_KEY,
      { key: "storage", kind: "text", required: false },
    ],
    verified: "loopback",
  },
  {
    // RepRapFirmware on a Duet. Its capabilities are LEARNED — `machineMode` is FFF, CNC or Laser and
    // `M452` is an ordinary G-code — so `mayHave` here is the ceiling across all three modes.
    // `rrf` and not `duet`: the firmware is what this speaks to, and RepRapFirmware runs on boards
    // that are not Duets. The id is stored in a config file, so it names the protocol.
    id: "rrf",
    product: "RepRapFirmware",
    transport: "http",
    families: ["fdm", "laser", "cnc"],
    mayHave: ["temp", "laser", "spindle", "feed_override"],
    fields: [URL_FIELD, { key: "password", kind: "password", required: false }],
    verified: "loopback",
  },
  {
    // LinuxCNC over its remote shell. The only driver here that reaches a real machine tool, and the
    // one whose state model maps least well — see the driver for what does not map.
    id: "linuxcnc",
    product: "LinuxCNC",
    transport: "tcp",
    families: ["cnc"],
    mayHave: ["spindle", "feed_override"],
    fields: [
      { key: "host", kind: "text", required: true },
      { key: "port", kind: "number", required: false },
      { key: "password", kind: "password", required: false },
      // Required with no default: linuxcncrsh has no upload verb in its entire vocabulary, so a shared
      // filesystem is the only way a program reaches the machine, and a guessed path writes to the
      // wrong disk.
      { key: "programDir", kind: "text", required: true },
    ],
    verified: "loopback",
  },
  {
    // A transport-free loopback. Present so a host with no hardware can still be exercised end to end.
    id: "mock",
    product: "Mock",
    transport: "serial",
    families: ["fdm"],
    mayHave: ["temp"],
    fields: [],
    verified: "loopback",
  },
];

export function machineDriver(id: string): MachineDriverDef | undefined {
  return MACHINE_DRIVERS.find((d) => d.id === id);
}


/**
 * Fields a declaration is missing, in the order the form asks for them.
 *
 * Returns ids rather than sentences: this is core, which has no request context and must never import a
 * translator. A surface resolves `core.machineDriver.<id>.field.<key>`.
 */
export function missingDriverFields(
  id: string,
  decl: Record<string, unknown>,
): MachineDriverField[] {
  const driver = machineDriver(id);
  if (!driver) return [];
  return driver.fields.filter((f) => {
    if (!f.required) return false;
    const v = decl[f.key];
    return v === undefined || v === null || v === "";
  });
}


// ─── Which machine a declaration describes ──────────────────────────────────

/**
 * THE FABRICATOR KINDS — the connect vocabulary and the embodiment kinds, spelled the same way for
 * these three (unlike `simulation`→`sim`; see `byoEmbodimentMapping`). Not artifact kinds: every
 * machine browses at the one devices page; these name which craft a controller machine belongs to.
 */
export type FabricatorKind = "printer" | "laser" | "cnc";

/**
 * FAMILY ↔ FABRICATOR KIND.
 *
 * They differ in exactly one place — a printer is `printer` and the family is `fdm` — which is what
 * makes the mismatch easy to miss and expensive: `driversForFamily("printer")` returns an empty array
 * rather than throwing, so a bad cast renders a picker with nothing in it and no error anywhere. One
 * map, here, because the web form, the server action and the daemon all need the same translation and
 * a second copy is how they stop agreeing.
 */
const FABRICATOR_BY_FAMILY: Readonly<Record<MachineFamily, FabricatorKind>> = {
  fdm: "printer",
  laser: "laser",
  cnc: "cnc",
};
const FAMILY_BY_FABRICATOR: Readonly<Record<string, MachineFamily>> = {
  printer: "fdm",
  laser: "laser",
  cnc: "cnc",
};

export function fabricatorKindForFamily(family: MachineFamily): FabricatorKind {
  return FABRICATOR_BY_FAMILY[family];
}

/** The family a fabricator kind belongs to, or `null` for a kind with no controller behind it
 *  (a computer, phone, camera or simulation — none of which is driven by a machine driver). */
export function machineFamilyForFabricator(fabricatorKind: string): MachineFamily | null {
  return FAMILY_BY_FABRICATOR[fabricatorKind] ?? null;
}

/** The fields {@link resolveMachineKind} reads. A structural subset of the daemon's `HostPrinterDecl`
 *  — core cannot import the daemon, and the daemon must not import a second copy of this rule. */
export interface MachineKindInput {
  driver?: string;
  /** `grbl`/`grbl-network`/`smoothie`: what is bolted to the gantry. Overloaded on `octoprint`, where
   *  it is a tool NAME (`tool0`) — harmless here only because that driver serves one family, so the
   *  single-family rule answers before this one is consulted. Ordering, not luck; see below. */
  tool?: string;
  /** An explicit answer for a controller whose declaration cannot imply one (RepRapFirmware). */
  machineKind?: string;
}

export type MachineKindResolution =
  | {
      ok: true;
      kind: FabricatorKind;
      /** Where the answer came from, so a surface can say so and a test can pin the rule that fired. */
      from: "declared" | "driver" | "tool";
    }
  | {
      ok: false;
      reason: "unknown_driver" | "contradiction" | "ambiguous";
      /** For `ambiguous`, every kind this controller could be. Empty for `unknown_driver`. */
      candidates: readonly FabricatorKind[];
    };

/**
 * WHAT KIND OF MACHINE IS THIS? — answered from the declaration, not from the page it was typed on.
 *
 * This exists because the two obvious answers are both wrong. **The driver does not know**: GRBL is
 * character-identical on a laser and a mill, and Smoothieware and RepRapFirmware serve all three
 * families, so `driver` alone resolves 8 of the 11 controllers and guesses at the rest. **The page does
 * not know either**, and that is the sharper failure: the Add-a-machine sheet filters its picker by the
 * page's family but renders the driver's own `tool` options unfiltered, so a Smoothieboard declared
 * `tool: "spindle"` on the LASER page registered as a laser while the host drove a spindle. The
 * embodiment then lived on the wrong fleet, and every capability question about it was answered about
 * the wrong machine.
 *
 * The rules, in the order they fire — and the order is load-bearing:
 *
 *  1. **An explicit `machineKind` wins**, but only if the controller can actually be that (a `linuxcnc`
 *     declared as a printer is a `contradiction`, not a preference). This is the escape hatch for
 *     RepRapFirmware, whose mode is `M452`/`M453`/`M451` at runtime and unknowable from a config file.
 *  2. **A single-family controller answers itself.** This must precede the tool rule, because `tool`
 *     means something entirely different on `octoprint` (a hotend name).
 *  3. **`tool` disambiguates a multi-family controller** — laser→laser, spindle→cnc, fdm→printer.
 *  4. Otherwise `ambiguous`, with the candidates, so a caller can ASK rather than pick.
 *
 * There is no default branch and there deliberately is not one: the failure it would cause is a spindle
 * command sent to a machine somebody registered as a printer.
 */
export function resolveMachineKind(decl: MachineKindInput): MachineKindResolution {
  const driver = machineDriver(decl.driver ?? "");
  if (!driver) return { ok: false, reason: "unknown_driver", candidates: [] };
  const candidates = driver.families.map(fabricatorKindForFamily);

  if (decl.machineKind) {
    const declared = decl.machineKind as FabricatorKind;
    if (!candidates.includes(declared)) return { ok: false, reason: "contradiction", candidates };
    return { ok: true, kind: declared, from: "declared" };
  }
  if (candidates.length === 1) return { ok: true, kind: candidates[0]!, from: "driver" };

  const byTool: Readonly<Record<string, FabricatorKind>> = {
    laser: "laser",
    spindle: "cnc",
    fdm: "printer",
  };
  const fromTool = decl.tool ? byTool[decl.tool] : undefined;
  if (fromTool && candidates.includes(fromTool)) return { ok: true, kind: fromTool, from: "tool" };

  return { ok: false, reason: "ambiguous", candidates };
}

/**
 * The options for one field, narrowed to the fleet the form is on.
 *
 * The Add-a-machine sheet filters its DRIVER picker by the page's family and then rendered each
 * driver's own field options unfiltered — so the Laser page offered `tool: "spindle"`, which is a mill.
 * Picking it produced a declaration that contradicted the page it was typed on, and the contradiction
 * was resolved by whichever of the two the reader happened to trust.
 *
 * Narrowing is derived, not listed: an option survives when a declaration carrying it resolves to this
 * fleet. So it holds for a field this function has never heard of, and a driver added later needs no
 * edit here. Fields that do not decide the kind (`path`, `baud`, an OctoPrint hotend name) are returned
 * untouched — the filter applies to the kind-deciding select and nothing else.
 */
export function machineFieldOptions(
  driverId: string,
  field: MachineDriverField,
  fabricatorKind: FabricatorKind,
): readonly string[] | undefined {
  if (!field.options?.length) return field.options;
  const narrowed = field.options.filter((option) => {
    const r = resolveMachineKind({ driver: driverId, [field.key]: option });
    // An option that does not decide the kind cannot be filtered by it — keep it.
    return !r.ok || r.kind === fabricatorKind;
  });
  // A filter that removes everything is a bug in the caller (a driver that cannot serve this fleet
  // should not have been offered), and an empty select is the least useful way to say so.
  return narrowed.length ? narrowed : field.options;
}

/** Every controller whose declaration can never imply its kind — the ones a form has to ASK. Derived,
 *  so adding a three-family driver puts it here without an edit. */
export function driversNeedingDeclaredKind(): MachineDriverDef[] {
  return MACHINE_DRIVERS.filter(
    (d) => !resolveMachineKind({ driver: d.id, tool: undefined }).ok && d.families.length > 1,
  ).filter((d) => !d.fields.some((f) => f.key === "tool"));
}

// ─── Reading a machine declaration from outside ─────────────────────────────

/**
 * READING A MACHINE DECLARATION FROM THE OUTSIDE — the far end of "Add a machine".
 *
 * The platform half of connecting a fabricator was always real: the sheet builds a declaration from
 * {@link MACHINE_DRIVERS}, `POST /threads/:id/connect-embodiment` mints the embodiment and its token,
 * and the row is in the fleet before the sheet closes. The half that did not exist was telling the
 * MACHINE: `HostConfig.printer` was read once at daemon start and had no writer anywhere — no control
 * verb, no host-config endpoint, no env override — so the flow ended by printing JSON and naming a file
 * path for a person to go and edit.
 *
 * **That gap is CLOSED and this paragraph is history, not status** (it read as status until 2026-09-11).
 * `COMMANDAGI_PRINTER` is parsed into `cfg.printer` at daemon start
 * (`deployments/clients/computer-host-daemon/src/config.ts`), the api hands it to the operator inside the install
 * snippet, and the desktop app writes it through `manager.apply({ printer })`.
 *
 * This is the validator that closes it, and it lives beside the catalog because three deployables need
 * it and none of them owns it: the api Worker (which now takes the declaration in the connect body and
 * must not accept one it cannot run), the web action, and the daemon — which reaches it through
 * `@commandagi/host-core`, since `deployments/clients/computer-host-daemon` deliberately depends on no `@commandagi/core`.
 *
 * ## Everything here throws
 *
 * The daemon's neighbouring env overrides (`COMMANDAGI_PORTS`, `COMMANDAGI_EXPORTS`) swallow a
 * malformed value, and that is right for them: the cost is one dev port that quietly is not exposed.
 * It is the wrong shape here, and the difference is worth stating because "make it consistent" is the
 * obvious future edit. A machine declaration that is silently dropped produces a daemon that starts
 * cleanly, registers as an ordinary computer on the wrong fleet, announces no machine-status channel,
 * and answers every fabrication verb with "no printer" — with nothing, anywhere, saying why. The
 * failure being guarded is somebody standing next to a spindle wondering why the button does nothing.
 */
/** The subset this module reasons about. The full shape is the daemon's `HostPrinterDecl`; host-core
 *  never builds a driver, so it deliberately knows only the keys the CATALOG names. */
export interface MachineDeclaration {
  driver: string;
  machineKind?: FabricatorKind;
  [key: string]: unknown;
}

/**
 * Parse and VALIDATE a machine declaration supplied as JSON (an env var, a CLI flag, a control
 * payload). `source` names the origin and appears in every message — these are read by a person at a
 * terminal next to the machine, so "COMMANDAGI_PRINTER names an unknown driver" beats "invalid input".
 *
 * Accepts either the bare declaration or the whole `{ "printer": … }` block as it appears in
 * `host.json` and as the connect sheet displays it. Pasting the block into an env var is the expected
 * mistake rather than an exotic one — the sheet shows exactly that text — and refusing it would be
 * pedantry with a machine on the other end.
 */
export function parseMachineDeclaration(raw: string, source: string): MachineDeclaration {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${source} is not valid JSON: ${(err as Error).message}`);
  }
  return validateMachineDeclaration(
    parsed && typeof parsed === "object" && "printer" in (parsed as Record<string, unknown>)
      ? (parsed as { printer: unknown }).printer
      : parsed,
    source,
  );
}

/** The validation half, for a declaration that is already an object (a config file, a test). */
export function validateMachineDeclaration(value: unknown, source: string): MachineDeclaration {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${source} must be a machine declaration object`);
  const decl = value as MachineDeclaration;

  if (!decl.driver) throw new Error(`${source} has no "driver"`);
  if (!machineDriver(decl.driver))
    throw new Error(
      `${source} names an unknown driver "${decl.driver}" — known: ` +
        MACHINE_DRIVERS.map((d) => d.id).join(", "),
    );

  // Required-field checking is `missingDriverFields`, not a list here. The catalog is what the connect
  // form validated against, so the machine now refuses exactly what the form refused — one definition
  // of "not configured", which is the whole reason the catalog was lifted into core.
  const missing = missingDriverFields(decl.driver, decl);
  if (missing.length)
    throw new Error(
      `${source} (${decl.driver}) is missing required field(s): ` +
        missing.map((f) => f.key).join(", "),
    );

  // The kind is DERIVED, and refusing an unresolvable one HERE rather than at registration is the
  // point: by registration time the only thing left to do is guess, and the guess puts a mill on the
  // Printers page.
  const kind = resolveMachineKind(decl);
  if (!kind.ok)
    throw new Error(
      kind.reason === "contradiction"
        ? `${source} declares machineKind "${decl.machineKind}", which a ${decl.driver} cannot be`
        : `${source} (${decl.driver}) does not say which machine it is — add "machineKind": one of ` +
            kind.candidates.join(" | "),
    );
  return decl;
}

/**
 * The fleet a validated declaration belongs to.
 *
 * Separate from the validator so a caller that already holds a declaration does not re-validate to ask
 * one question — and typed as non-null, which it can be only because `validateMachineDeclaration`
 * refused everything that could not answer.
 */
export function machineKindOf(decl: MachineDeclaration): FabricatorKind {
  const kind = resolveMachineKind(decl);
  if (!kind.ok)
    throw new Error(
      `machineKindOf: declaration does not resolve to a machine kind (${kind.reason})`,
    );
  return kind.kind;
}
