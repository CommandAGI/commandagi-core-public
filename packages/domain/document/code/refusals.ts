// WHAT THE CODE CANNOT SAY, IN WORDS A PERSON READS — the shared write-back's refusals and each adapter's own as
// messages, by key, with their values (docs/formats.md § code as the source of truth). The engine and the adapters
// throw a `CodeRefusal` that holds its message
// (`said`) and its English; an editor words it in its viewer's language (`@commandagi/appkit-ui` `refusalWords`, the
// kit catalog's `editors.kit.code.refusal.<key>`). The English here is that catalog's English: a test holds the two
// equal. A value may be a message itself (a part's name in a refusal of its attribute). PURE: no resolver here.

/** The English of each refusal (ICU: `{name}` is a value; an apostrophe before a letter is a letter). */
export const REFUSALS = {
  notAnElement: "{what} is not written as an element of the file, so this edit cannot be written there",
  moved: "the file changed since it ran ({what} is not where it was); wait for it to run again",
  loop: "{what} comes from the {tag} in line {line}, which runs {times} times (a loop): an edit to one of them would change all of them. Edit the code there",
  computedAttribute: "{what}'s {name} is computed by `{expr}` in line {line}; change it in the code",
  spreadAttribute: "{what}'s {name} may come from {spread} in line {line}; change it in the code",
  placeOnly: "{what}'s {name} is written by its place in {tag} in line {line}; it is not removed alone. Edit it in the code",
  spreadContent: "{what} takes {spread} in line {line}; change it in the code",
  computedContent: "{what} is computed by `{expr}` in line {line}; change it in the code",
  computedChildAttribute: "{what}'s {tag} {name} is computed by `{expr}` in line {line}; change it in the code",
  computedChild: "{what}'s {tag} is computed by `{expr}` in line {line}; change it in the code",
  twoWays: "this edit changes one element of the file in two ways at once; make it in two steps",
  insideRemoving: "{what} is written inside an expression in line {line} ({where}): removing it would change that code. Edit it there",
  insideWritingBefore: "{what} is written inside an expression in line {line} ({where}): writing an element before it would change that code. Edit it there",
  passedOn: "{tag}, whose value the code passes on",
  elementInLine: "the {tag} in line {line}",
  part: "the {tag}",
  nothingRead: "the file declares nothing this editor reads; edit it in the code",
  noAttributes: "{what} holds {fields} with no attribute in code yet",
  noAttributesNamed: "{what} holds fields with no attribute in code yet",
  restChanged: "a change to {what} that has no attribute in code is not written there yet",
  noRoot: "the file has no {tag} to write into",
  moveComputedAttribute: "moving {what} would write its element again, and its {name} is computed by `{expr}` in line {line}; move it in the code",
  moveComputed: "moving {what} would write its element again, and its argument is computed by `{expr}` in line {line}; move it in the code",
  moveSpread: "moving {what} would write its element again without {spread} in line {line}; move it in the code",
  moveUnsaid: "moving {what} would write its element again without its {name} in line {line}; move it in the code",
  besideExpression: "{what} would be written beside the {tag} in line {line}, which is inside an expression; write it in the code",
  outsideParent: "{what} is written by the {tag} in line {line}, outside the element that holds it (a helper): removing it would change that code. Edit it there",
  besideOutsideParent: "{what} would be written beside the {tag} in line {line}, which is outside the element that holds it (a helper); write it in the code",
  notImported: "the file does not import {names} from {module}; import {count, plural, one {it} other {them}} there first",
  childrenExpression: "the children of the {tag} in line {line} are one expression, not a list: write them as a list ([…]) in the code",
  notAChild: "the {tag} in line {line} is not a child of an element",
  notRun: "the file has not run, so where its elements are is not known; wait for it to run",
  changedSinceRun: "the file changed since it ran; wait for it to run again",
  stale: "the file changed outside this editor before the edit was written; the editor shows the file now, so make the edit again",
  broken: "the file does not run ({error}); change it in the code",

  // An element a shared helper made (`./helper-calls.ts`): only a number its call writes as a literal is edited.
  helperMade: "{what} is made by {callee} of {module}, called in line {line}: only a number written in that call is edited here. Change it in the code",
  helperComputed: "{what}'s {name} is made by {callee} (line {line}) from `{expr}`, which the file computes; change it in the code",
  helperInside: "{what}'s {name} is made inside {callee} of {module} (called in line {line}); no number of that call sets it. Change it in {module}",
  helperShared: "{what}'s {name} is set by the {value} in line {line}, which sets {count} values; change it in the code",
  helperNotProportional: "{what}'s {name} does not change in proportion to the {value} in line {line}; change it in the code",
  // A number of the file's own (`./file-numbers.ts`) that sets more than the edited value, or numbers that set it together.
  numberShared: "{what}'s {name} is set by the {value} in line {line}, which sets {count} values of {parts}; change all of them in the code",
  numbersTogether: "{what}'s {name} is set by {count} numbers of the file together: {numbers}; change it in the code",
  numbersKept: "{what}'s {name} is set by numbers of the file that set only {what}, and no change of them keeps its {kept}; change it in the code",
  // A value the file computes, edited through the file held open (`./value-sources.ts`): the number that moves it.
  traceNone: "{what}'s {name} is computed by the file, and no number of the file moves it; change it in the code",
  traceShared: "{what}'s {name} is computed from the {value} in line {line}, which changes other values too ({count}); change it in the code",
  traceNotExact: "{what}'s {name} cannot be made {now} by the {value} in line {line}, the number that moves it; change it in the code",
  traceShape: "{what}'s {name} is computed from the {value} in line {line}, and changing it changes what the file makes; change it in the code",
  traceFollows: "{what}'s {name} is computed from the {value} in line {line}. Changing it also changes {count} other values: {also}. Change all of them?",
  traceLiteral: "{what}'s {name} is computed by the file, and no number of the file moves it. Write it as a number of its own?",
  // A part's drag or turn (`./part-motion.ts`): the numbers that move the whole part.
  partShared: "{what} is placed by the {value} in line {line}, which places {count} parts: {parts}; change all of them in the code",
  partComputed: "{what} is placed by numbers other parts share or by what the file computes ({callee}, line {line}), and no number of the file moves it alone; change it in the code",
  turnNoNumber: "{what} is turned by no angle of the file that turns all of it about that axis; turn it in the code",
  turnAxis: "{what} turns about the axis through ({at}) that the {value} in line {line} turns it about, and no number of the file moves it by the rest of this turn; turn it about that axis, or change it in the code",
  turnShared: "{what}'s turn is set by the {value} in line {line}, which turns {count} parts: {parts}; change all of them in the code",

  // THE ADAPTERS' OWN: what a format's code cannot say (docs/formats.md § code as the source of truth). An adapter
  // says what it cannot write with these, so a person reads it in their language like the engine's.

  // A document in the SDK's call form (`./call-source.ts`): only a literal of a call is written.
  callField: "{what}'s {name} has no key of the {tag} call in line {line}; change it in the code",
  callNoOptions: "the {tag} in line {line} has no object of keys to write {name} into; change it in the code",
  callNew: "{what} is not declared by a call of the file; write it in the code",
  callRemoved: "{what} comes from the {tag} in line {line}; a call is not removed from here, since the code may use it. Remove it in the code",
  callUsed: "{what} comes from the {tag} in line {line}, and `{name}` is used in line {used}; removing the call would change that code. Remove it in the code",
  callInFunction: "{what} comes from the {tag} in line {line}, inside the function `{name}`: removing or moving it would change what every call of `{name}` makes. Do it in the code",
  callBesideFunction: "{what} would be moved beside the {tag} in line {line}, inside the function `{name}`; move it in the code",
  callBuilder: "the {tag} in line {line} holds no block of statements to write a call into; write it in the code",
  callOneBuilder: "the file declares {count} {tag}; write the call in the code",
  callTarget: "{what} acts on a body, and the file does not say which one; write it in the code",
  callNewField: "{what}'s {name} has no key of the {tag} call; write it in the code",
  callNoVariable: "{what} uses {other}, which the file holds in no variable; write it in the code",
  callNoFootprint: "{what} has no footprint of the SDK's to write; write it in the code",
  callOrder: "{what} uses `{name}` from line {line}, so it cannot be written before it; move it in the code",
  callPlaced: "{what} is written inside the expression in line {line}, so its call is not moved alone; move it in the code",
  callSketchDraws: "{what} draws what no call of a sketch says: each piece must be a point, a chain of lines (open or closed) or a circle. Draw it in the code",
  callSketch: "{what}'s points and lines are what the calls of its sketch in line {line} draw; change them in the code",
  callDocument: "a change outside the features is not written into a part of calls; change it in the code",

  // A schematic in code (the EDA editor).
  edaDeclaresMany: "the {tag} in line {line} declares {count} {kind}; removing {what} alone would change the others. Edit it in the code",
  edaGroundNoFields: "{ref} is a ground symbol, which has no fields",
  edaFieldsNotWritten: "{ref}'s {fields} {count, plural, one {is} other {are}} not written into a schematic in code",
  edaNoSymbol: "{ref} has no symbol (a part a board or a netlist brought in, with no sheet); a schematic in code names each part's symbol",
  edaLibraryNotAFile: "{ref} is the library symbol {symbol} from a library that is not a file in the drive; a schematic in code names a library part's .kicad_sym by its path. Open the library from the drive and add the part again",
  edaRemoveNotWritten: "removing {what} is not written into code yet",
  edaChangeNotWritten: "a change to {what} is not written into code yet",
  edaAddNotWritten: "adding {what} is not written into code yet",
  edaNetIsBoard: "net {name}'s code is the board's; it is not written into a schematic",
  edaSymbolNotWritten: "{ref}'s symbol is not written into code yet",
  edaNotADeclaredPart: "{ref} ({symbol}) is not a part a schematic in code declares",
  edaNoValueToWrite: "{ref} has no value to write (a ground symbol's value is its net)",
  edaIdealOneUnit: "{ref} is an ideal part, which has one unit",
  edaExcitationOnLibrary: "{ref}'s excitation is said on an ideal source, not a library part",
  edaCarriedNoFile: "{name} is carried with no file in the drive; a KiCad drawing or project is attached by opening its file",
  edaNetUnknownPin: "net {name} names a pin of no part a schematic in code lists",

  // A workbook in code (the sheets editor).
  sheetsDataSource: "{name}'s data source is not written into code yet (a file beside the workbook, an http(s) URL or a surface with no parameters)",

  // A page in code (the docs editor).
  docsImageInline: "an image held in the page (pasted or dropped) is not written into code: put the image file beside the page and name it in an image's src",

  // A 3D document in code (the 3D design editor).
  threeFeatureIssue: "{name}'s {issue}",
  threeRootMissing: "the file has no {part} or {assembly} to write the document into",
  threeTagChanged: "{what} changed from {from} to {to}, which is not written into code yet",
  threeSketchProp: "{what}'s {prop} is not written into code yet",
  threeFieldChanged: "{what} changed its field",
  threeOrder: "the order of the feature list is the order of the elements in the file; move the element in the code",

  // A deck in code (the decks editor).
  decksProp: "{what}'s {prop} is not written into code yet",
  decksNodeKind: "{what} is a {kind}; a deck in code declares text, shapes and images",
  decksSlideTransition: "slide {n}'s transition is not written into code yet",
  decksOwnLayout: "a layout of its own ({name}) is not written into code yet",
  decksLayouts: "a layout added or removed is not written into code yet",
  decksPlaceholderRemoved: "a placeholder removed from the layout {name} is not written into code yet",
  decksOwnTheme: "a theme of its own is not written into code yet: pick one of the deck's styles",
  decksKindChanged: "{what} changed its kind; delete it and add the other",

  // A song in code (the music studio).
  musicMoveAndReorder: "moving a clip and reordering its track in one edit is not written; make them one at a time",
  musicKindChange: "{what} cannot change from {from} to {to} in code; make a new track",
  musicNoPath: "{what} is a generated file with no path beside the song, which is not written into code yet",
  musicComputed: "{what} is computed from the song's structure (the voices of the player \"{player}\"); change the voice in the code",
  musicStructure: "{what} is not written into the song's structure; write it in the code",
  musicNoInstrument: "the track \"{name}\" has no instrument and no audio clips to write",

  // A video in code (the video editor).
  videoArtboardNoDrawing: "the artboard \"{name}\" names no drawing; choose a .draw.tsx beside the code",
  videoCompositionNotFile: "the composition \"{name}\" is not a file beside the code; put the video in the folder and add it from the Project panel",
  videoCompositionItself: "the composition \"{name}\" is this video ({src}): a composition that includes itself is refused",
  videoOtherMedia: "{what} now shows other media, which is not written into code yet",
  videoUnsaid: "{what}'s {field} is not written into code yet",
  videoLutNoFile: "{what}: a LUT names its .cube file",
  videoLutChoice: "a LUT names its .cube file; choose one beside the code",
  videoNoSound: "{what} has no sound to put audio effects on",
  videoTransition: "the clip \"{name}\"'s transition {transition} is not written into code yet",
  videoClipKind: "the {kind} clip \"{name}\" is not written into code yet (a video in code holds media clips and titles)",
  videoClipMedia: "the clip \"{name}\"'s media is not a file beside the code; put the file in the folder and add it from the media panel",
  videoTrackKind: "a {kind} track is not written into code yet",
} as const;

export type RefusalKey = keyof typeof REFUSALS;
export type SaidValue = string | number | Said;
/** A refusal as a message: its key and its values. */
export interface Said {
  key: RefusalKey;
  values?: Readonly<Record<string, SaidValue>>;
}
/** A message's words in the viewer's language. */
export type SayRefusal = (said: Said) => string;

/** `message` with its values put in (the plural of `{count, plural, one {…} other {…}}`: English's one and other). */
export function formatEnglish(message: string, values: Readonly<Record<string, string | number>> = {}): string {
  return message
    .replace(/\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g, (_, n: string, one: string, other: string) => (Number(values[n]) === 1 ? one : other))
    .replace(/\{(\w+)\}/g, (all, n: string) => (n in values ? String(values[n]) : all));
}

/** The values of `said` worded by `say` (a value that is a message is worded first). */
export function wordedValues(said: Said, say: SayRefusal): Record<string, string | number> {
  return Object.fromEntries(Object.entries(said.values ?? {}).map(([k, v]) => [k, typeof v === "object" ? say(v) : v]));
}

/** A refusal in English. */
export const english: SayRefusal = (said) => formatEnglish(REFUSALS[said.key], wordedValues(said, english));

/** What the code cannot say: the edit is not written, and the editor shows why (`at`: the part it is about). */
/**
 * What the editor may offer instead of a refusal: a number several parts share is written when the person chooses to
 * change all of them (`parts`, by name), and a part's drag may instead be written as a local offset of that part only
 * (`offset`; kind "offset" when that is the only offer). The edit is then made again with the choice (`changeAll`,
 * `offset`).
 */
export type WriteChoice = { kind: "changeAll"; parts: string[]; offset?: boolean } | { kind: "offset"; parts: string[] } | { kind: "literal"; parts: string[] };

export class CodeRefusal extends Error {
  constructor(
    message: string,
    readonly at?: string,
    /** The message, when the engine said it (an adapter's own refusal is its words only). */
    readonly said?: Said,
    readonly choice?: WriteChoice,
  ) {
    super(message);
  }
}

/** The refusal `key` with `values`. */
export function refuse(key: RefusalKey, values: Said["values"] = {}, at?: string, choice?: WriteChoice): CodeRefusal {
  const said: Said = { key, values };
  return new CodeRefusal(english(said), at, said, choice);
}
