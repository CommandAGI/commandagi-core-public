"use client";
import * as React from "react";
import { cn } from "../cn";
import { activeToken, replaceToken, type ComposerToken } from "../composerToken";
import { Waveform } from "./Waveform";
import { Menu, type MenuItem } from "./Menu";
import { Icons } from "./icons";
import { EYEBROW_CLS } from "./Eyebrow";

export type VoiceMode = "off" | "push-to-talk" | "open-mic";

/** One row in the composer's trigger palette. The owner supplies these; the bar renders and drives them. */
export interface PalettePick {
  id: string;
  label: string;
  /** Secondary line — a description, a path, a model name. */
  hint?: string;
  icon?: React.ReactNode;
  /** Right-aligned status word: "Added", "Invite", "In thread". */
  badge?: string;
  /** Section heading. Consecutive items sharing one are rendered under a single header. */
  group?: string;
  disabled?: boolean;
}

/**
 * The composer's trigger palettes (`/`, `@`). The bar owns everything caret-shaped — detecting the token,
 * keyboard navigation, tab completion, substituting the accepted text — and the owner owns what the
 * matches ARE and what accepting one does. That split is why the marketing hero can use the same
 * component with no palette at all.
 */
export interface ComposerPalette {
  /** Characters that open a palette when typed at a word boundary. */
  triggers: readonly string[];
  /** Matches for the CURRENT token. The owner filters — it knows what "matching" means for its data. */
  items: PalettePick[];
  /** The token under the caret changed (null when the caret left it). Drives the owner's filtering. */
  onQuery: (token: { trigger: string; query: string } | null) => void;
  /**
   * An item was accepted (Tab / Enter / click). Return the text to substitute for the token — or nothing
   * to just delete it, which is what a `/` item does: it changed the thread, not the sentence.
   */
  onAccept: (item: PalettePick) => string | void;
  /**
   * Shown in place of the list when a token is open but nothing matches. Required — a palette is
   * optional, but once you have one this state is reachable on the very first keystroke that misses,
   * and `packages/appkit/ui` cannot translate a default for you.
   */
  empty: React.ReactNode;
}

/**
 * Every word {@link PromptBar} renders that isn't the user's own text.
 *
 * A bundle rather than ten sibling props because they are one editorial unit — the composer's voice —
 * and because a bundle makes "you missed one" a compile error at the single place they're written.
 * None of them have defaults: `packages/appkit/ui` is presentation-only and can never reach a translator, so
 * a baked-in English string would render untranslated in every locale, and most of these are
 * ARIA-only, where nothing on screen would ever show the mistake.
 */
export interface PromptBarLabels {
  /** The field's placeholder AND its accessible name, e.g. "Message your agent…". */
  placeholder: string;
  /** Overlaid on the waveform while realtime voice is still connecting, e.g. "Connecting…". */
  connecting: string;
  /** Accessible name for the red control that ends a live voice session, e.g. "End voice session". */
  endVoice: string;
  /** The microphone button of the voice face while the microphone is open, e.g. "Mute the microphone". */
  mute: string;
  /** The same button while the microphone is muted, e.g. "Unmute the microphone". */
  unmute: string;
  /** The mic that dictates into the field, e.g. "Dictate". */
  dictate: string;
  /** The same mic while it listens, e.g. "Stop dictation". */
  stopDictation: string;
  /** Under the bar while the speech model downloads, with `{percent}` filled in, e.g. "Loading the speech model… 40%". */
  loadingSpeech: (percent: number | null) => string;
  /** Under the bar while it listens, e.g. "Listening… press the mic again to stop". */
  listening: string;
  /** Under the bar when dictation cannot run, e.g. "Dictation failed: {message}". */
  dictationFailed: (message: string) => string;
  /** The `+` button that opens the `@` palette, e.g. "Attach". */
  attach: string;
  /** The tools button that opens the `/` palette, e.g. "Tools". */
  tools: string;
  /** The options menu button (⋯), e.g. "Options". */
  more: string;
  /** Shown in an options submenu that turned out empty, e.g. "Nothing here yet". */
  emptySubmenu: string;
  /** Accessible name for the trigger palette listbox, e.g. "Insert into message". */
  palette: string;
  /** The palette's keyboard hint, e.g. "↑↓ to move · Tab to complete · Esc to dismiss". */
  paletteHint: string;
  /** Accessible name for the Stop square that interrupts a working agent, e.g. "Stop the agent". */
  stopAgent: string;
  /** Tooltip on that same Stop square, e.g. "Stop". */
  stopAgentTitle: string;
  /** Accessible name for the submit button, e.g. "Send". */
  send: string;
}

/** The caret's offset in `root`, measured in the same units as `textContent`. -1 when it isn't inside. */
function caretOffset(root: HTMLElement): number {
  const sel = typeof window === "undefined" ? null : window.getSelection();
  if (!sel || sel.rangeCount === 0) return -1;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return -1;
  const pre = range.cloneRange();
  pre.selectNodeContents(root);
  pre.setEnd(range.startContainer, range.startOffset);
  return pre.toString().length;
}

/** Put the caret at `offset` characters into `root` (clamped), walking its text nodes. */
function placeCaret(root: HTMLElement, offset: number): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let target: Text | null = null;
  let local = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (seen + node.data.length >= offset) {
      target = node;
      local = offset - seen;
      break;
    }
    seen += node.data.length;
  }
  const range = document.createRange();
  if (target) range.setStart(target, Math.max(0, Math.min(local, target.data.length)));
  else {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/**
 * Is the bar open (the rounded pill with its controls) or resting (the small pill)? Pure, so the rule is
 * asserted rather than reviewed. Open while the pointer is on it or focus is in it — and also while it
 * holds something a person would lose sight of if it shrank: a draft, a live voice session, an open
 * palette or menu. A caller whose bar is the column's one input (the agent tab) pins it open: `alwaysOpen`.
 */
export function promptBarOpen(s: {
  alwaysOpen?: boolean;
  hovering: boolean;
  focused: boolean;
  draft: string;
  voice: boolean;
  menu: boolean;
}): boolean {
  return !!s.alwaysOpen || s.hovering || s.focused || s.voice || s.menu || s.draft.trim().length > 0;
}

/** How long the pointer may be off the bar before it rests again (so crossing a gap does not flicker it). */
const REST_DELAY_MS = 220;

/**
 * THE PROMPT BAR — one component, the same in every app and pane (docs/wave-i.md §1).
 *
 * At rest it is a small pill, 5 × 100 px, centred at the foot of its column. On hover or focus it opens
 * into a rounded pill: `+` (attach: the caller's `leading` control, else the `@` palette), tools (the `/`
 * palette; `slashButton`), the field, the caller's `trailing` control (a thread's agent chip), the mic, the options menu (⋯) and a round send button, with a soft glow. It is opaque
 * while focus is in it and a little transparent otherwise. The bar is in flow: it takes its resting
 * height while it rests and its open height while it is open, so what is above it is never covered and a
 * page that pads by the bar's measured height (`--cagi-composer-h`) keeps its last rows reachable.
 *
 * Two faces when open:
 *  - text: a contenteditable field (Enter submits, Shift+Enter newlines) with `/` and `@` palettes;
 *  - voice: a live waveform with a stop control.
 *
 * The mic dictates into the field, at the caret (the workbench's dictation module, dist-apps/speech: Moonshine
 * in the page; audio never leaves it); the words stay editable and nothing is sent until Send. The mic is the
 * bar's one voice control. The options menu (⋯) holds what the caller passes as `menu` (which agent answers,
 * its effort, a live voice session with the agent …); without items there is no ⋯. `bare` drops the docked
 * padding and the chat measure, for a bar placed by its caller (a rail, a dock, a stage). `alwaysOpen` keeps
 * the open face at all times (no resting pill), for a bar that is its column's input: the agent tab's, a thread's,
 * and the one at the foot of a page (HomeComposer). A bar over an editor's canvas rests, so the canvas stays clear.
 */
export function PromptBar({
  voiceMode = "off",
  onSubmit,
  onInterrupt,
  onToggleVoice,
  muted = false,
  onToggleMute,
  analyser,
  connecting = false,
  busy = false,
  labels,
  placeholderTyped,
  placeholderCaret = false,
  disabled,
  bare = false,
  alwaysOpen = false,
  autoFocus = false,
  leading,
  trailing,
  slashButton = true,
  fill,
  palette,
  onTextChange,
  onOpenChange,
  menu,
  className,
}: {
  voiceMode?: VoiceMode;
  onSubmit?: (text: string) => void;
  /** Esc in the composer force-interrupts whatever the agent(s) are doing — a hard stop the human
   *  reaches for to hush a talking/streaming agent. Only meaningful in a live thread. */
  onInterrupt?: () => void;
  /** Ends a live voice session (the voice face's stop control); the caller starts one from its `menu`. */
  onToggleVoice?: (next: VoiceMode) => void;
  /** The microphone of a live voice session is muted: no sound is sent while it is. */
  muted?: boolean;
  /** Mutes or unmutes the microphone, like a phone call's mute button; absent where a session cannot mute. */
  onToggleMute?: () => void;
  analyser?: AnalyserNode | null;
  /** Realtime voice is still establishing its connection — show a "Connecting…" hint so the user
   *  doesn't talk before the mic is actually carrying audio (the first utterance would be lost). */
  connecting?: boolean;
  /** The agent is working (streaming / running tools) right now. With an EMPTY field the send button
   *  morphs into a Stop square (pressing it fires `onInterrupt`). The moment the user types, it
   *  morphs back to Send — submitting while the agent works IS the interrupt (the server preempts the
   *  in-flight turn on message intake), so the user never has to stop first. */
  busy?: boolean;
  /** Every word the bar renders. See {@link PromptBarLabels} — required, and deliberately undefaulted. */
  labels: PromptBarLabels;
  /**
   * The prefix of `labels.placeholder` typed so far, when the placeholder types itself out. The ghost lays out
   * the whole phrase and draws only this prefix (the rest invisible), so the box keeps the phrase's height while
   * it types. Omitted: the whole placeholder is shown.
   */
  placeholderTyped?: string;
  /** The typewriter's block caret, after the typed prefix. */
  placeholderCaret?: boolean;
  disabled?: boolean;
  bare?: boolean;
  /** Never rest: the open bar, with its controls, shows whether or not it is hovered, focused or filled. */
  alwaysOpen?: boolean;
  /** Focus the field on mount so the user can type immediately. Gated to fine-pointer (desktop) so it
   *  never force-opens the on-screen keyboard on touch embodiments. */
  autoFocus?: boolean;
  /** The attach control in the `+` place (e.g. a thread's attach menu). Omitted ⇒ `+` opens the `@`
   *  palette when there is one, and is not shown when there is nothing to attach. */
  leading?: React.ReactNode;
  /** A control after the field, before the mic (a thread's agent chip: who answers, on which model). */
  trailing?: React.ReactNode;
  /** Show the tools button that types `/` (default). A caller whose `/` holds only keyboard shortcuts turns it off. */
  slashButton?: boolean;
  /** Put `text` in the field, replacing the draft, each time `key` changes (a menu that starts a sentence for the
   *  person to finish: a thread's "Create an output"). The caret goes to its end and the field takes focus. */
  fill?: { text: string; key: number };
  /** Trigger palettes (`/` context, `@` mentions). Omitted ⇒ the field is a plain composer. */
  palette?: ComposerPalette;
  /** The live draft, on every edit. The thread composer watches it to notice when you've addressed
   *  someone who isn't in the room yet — a question about the TEXT, which only this field holds. */
  onTextChange?: (text: string) => void;
  /** The bar opened or came to rest (a caller that fetches something costly on first contact). */
  onOpenChange?: (open: boolean, focused: boolean) => void;
  /** The options menu (⋯): the caller's choices for this conversation. Omitted or empty ⇒ no ⋯. */
  menu?: MenuItem[];
  className?: string;
}) {
  const [text, setText] = React.useState("");
  const [multiline, setMultiline] = React.useState(false);
  const [hovering, setHovering] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [dictation, setDictation] = React.useState<{ state: "off" | "loading" | "listening" | "error"; detail?: number | string | null }>({ state: "off" });
  const rootRef = React.useRef<HTMLDivElement>(null);
  const edRef = React.useRef<HTMLDivElement>(null);
  const dictationRef = React.useRef<{ session?: { stop(): Promise<void> } } | null>(null);
  const restTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Where focus was before the field took it, so Esc can put it back. */
  const returnFocus = React.useRef<HTMLElement | null>(null);

  // The token under the caret (`/skil`, `@ad`) and which match is highlighted. Held here rather than by
  // the owner because it is a fact about the CARET, which only this component has.
  const [token, setToken] = React.useState<ComposerToken | null>(null);
  const [active, setActive] = React.useState(0);
  // Escape dismisses the palette for THIS token only, so it doesn't spring back on the next keystroke;
  // moving off the token (or deleting past its trigger) clears the dismissal.
  const dismissedRef = React.useRef<string | null>(null);
  // The palette prop is rebuilt on every render by the owner; read it through a ref so the caret
  // machinery below doesn't churn its callbacks (and re-fire onQuery) on unrelated re-renders.
  const paletteRef = React.useRef(palette);
  paletteRef.current = palette;
  const rowRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  // The field's box and the placeholder drawn in it (the typewriter's phrase while the field is empty).
  const boxRef = React.useRef<HTMLDivElement>(null);
  const ghostRef = React.useRef<HTMLSpanElement>(null);

  const sync = React.useCallback(() => {
    const ed = edRef.current;
    if (!ed) return;
    // One line is 24px of text plus the field's padding; anything taller has wrapped.
    setMultiline(ed.scrollHeight > 40);
  }, []);

  /** Re-read the token under the caret. Cheap and idempotent — safe to call on input, keyup and click. */
  const syncToken = React.useCallback(() => {
    const ed = edRef.current;
    const p = paletteRef.current;
    if (!ed || !p) return;
    const caret = caretOffset(ed);
    const next = caret < 0 ? null : activeToken(ed.textContent ?? "", caret, p.triggers);
    if (!next) dismissedRef.current = null;
    setToken((prev) => {
      const resolved =
        next && dismissedRef.current === `${next.start}:${next.trigger}` ? null : next;
      if (!prev && !resolved) return prev;
      // `query` is compared explicitly, not inferred from the offsets: typing over a selection replaces
      // characters without moving either end, so identical bounds can still mean a different query.
      if (
        prev &&
        resolved &&
        prev.start === resolved.start &&
        prev.end === resolved.end &&
        prev.trigger === resolved.trigger &&
        prev.query === resolved.query
      )
        return prev;
      return resolved;
    });
  }, []);

  const changeRef = React.useRef(onTextChange);
  changeRef.current = onTextChange;

  const readText = React.useCallback(() => {
    const ed = edRef.current;
    if (!ed) return;
    const t = ed.textContent ?? "";
    setText(t);
    changeRef.current?.(t);
    sync();
    syncToken();
  }, [sync, syncToken]);

  // Tell the owner what to filter on, and restart the highlight whenever the query changes.
  const tokenTrigger = token?.trigger ?? null;
  const tokenQuery = token?.query ?? null;
  React.useEffect(() => {
    paletteRef.current?.onQuery(
      tokenTrigger == null ? null : { trigger: tokenTrigger, query: tokenQuery ?? "" },
    );
    setActive(0);
  }, [tokenTrigger, tokenQuery]);

  const paletteItems = token ? (paletteRef.current?.items ?? []) : [];
  const activeIndex = Math.min(active, Math.max(0, paletteItems.length - 1));
  const paletteOpen = !!token && !disabled;

  // Keep the highlighted row visible while arrowing through a long list.
  React.useEffect(() => {
    if (paletteOpen) rowRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [paletteOpen, activeIndex, paletteItems.length]);

  /** Accept a match: let the owner act, then substitute whatever text it asked for and move the caret. */
  const acceptPick = (item: PalettePick) => {
    const ed = edRef.current;
    const p = paletteRef.current;
    if (!ed || !p || !token || item.disabled) return;
    const insert = p.onAccept(item) || "";
    const next = replaceToken(ed.textContent ?? "", token, insert);
    ed.textContent = next.text;
    // A row accepted by CLICK left focus on the button; the caret can only be placed in a focused field.
    ed.focus();
    placeCaret(ed, next.caret);
    dismissedRef.current = null;
    readText();
  };

  /** Type a palette trigger at the caret (the `+` and tools buttons), opening that palette. */
  const insertTrigger = (trigger: string) => {
    const ed = edRef.current;
    if (!ed || disabled) return;
    ed.focus();
    const current = ed.textContent ?? "";
    let at = caretOffset(ed);
    if (at < 0) at = current.length;
    const before = current.slice(0, at);
    const pad = before && !/\s$/.test(before) ? " " : "";
    ed.textContent = `${before}${pad}${trigger}${current.slice(at)}`;
    placeCaret(ed, at + pad.length + trigger.length);
    dismissedRef.current = null;
    readText();
  };

  const clear = () => {
    const ed = edRef.current;
    if (ed) ed.textContent = "";
    setText("");
    changeRef.current?.("");
    setToken(null);
    dismissedRef.current = null;
    requestAnimationFrame(sync);
  };

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    onSubmit?.(t);
    clear();
  };

  const caretToEnd = () => {
    const ed = edRef.current;
    if (!ed) return;
    const r = document.createRange();
    r.selectNodeContents(ed);
    r.collapse(false);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  };

  const fillKey = fill?.key;
  React.useEffect(() => {
    const ed = edRef.current;
    if (fillKey === undefined || !ed || disabled) return;
    ed.textContent = fill?.text ?? "";
    ed.focus();
    caretToEnd();
    dismissedRef.current = null;
    readText();
    // Only a new key fills: the text of the same fill is not put back over what the person typed since.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillKey]);

  /**
   * Dictation into the field (dist-apps/speech/dictation.js, the module the shell's prompt bars use too). The
   * words go in at the caret, between what was before and after it.
   */
  const startDictation = async () => {
    const base = (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;
    const ed = edRef.current;
    if (!ed || !base) return setDictation({ state: "error", detail: "no dictation in this build" });
    const all = ed.textContent ?? "";
    const at = caretOffset(ed) < 0 ? all.length : caretOffset(ed);
    const before = all.slice(0, at), after = all.slice(at);
    const spaced = (a: string, b: string) => (!a || !b || /\s$/.test(a) || /^[\s.,;:!?]/.test(b) ? a + b : `${a} ${b}`);
    setDictation({ state: "loading", detail: null });
    let mod: { startDictation: (o: object) => { stop(): Promise<void> } };
    try {
      mod = await import(/* webpackIgnore: true */ /* @vite-ignore */ `${base}/speech/dictation.js`);
    } catch (e) {
      return setDictation({ state: "error", detail: (e as Error).message });
    }
    // The session's own token: its callbacks start before startDictation returns.
    const me: { session?: { stop(): Promise<void> } } = {};
    dictationRef.current = me;
    me.session = mod.startDictation({
      base: `${base}/speech/`,
      onText: (words: string) => {
        const el = edRef.current;
        if (!el) return;
        const middle = spaced(before, words);
        el.textContent = spaced(middle, after);
        placeCaret(el, middle.length);
        readText();
      },
      onState: (state: string, detail?: unknown) => {
        if (dictationRef.current !== me && state !== "error") return;
        if (state === "idle") setDictation({ state: "off" });
        else if (state === "error") setDictation({ state: "error", detail: (detail as Error)?.message ?? String(detail) });
        else setDictation({ state: state as "loading" | "listening", detail: typeof detail === "number" ? detail : null });
      },
    });
  };
  const stopDictation = () => {
    const me = dictationRef.current;
    dictationRef.current = null;
    setDictation({ state: "off" });
    void me?.session?.stop();
  };

  React.useEffect(() => () => stopDictation(), []); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(
    () => () => {
      if (restTimer.current) clearTimeout(restTimer.current);
    },
    [],
  );

  // Land in the field ready to type. Desktop-only (pointer:fine) so we never pop the mobile keyboard
  // on page load. Runs once when enabled and not disabled.
  React.useEffect(() => {
    if (!autoFocus || disabled) return;
    if (typeof window !== "undefined" && !window.matchMedia("(pointer: fine)").matches) return;
    edRef.current?.focus();
  }, [autoFocus, disabled]);

  const menuRef = React.useRef<HTMLButtonElement>(null);
  const dictating = dictation.state === "loading" || dictation.state === "listening";
  const dictationNote =
    dictation.state === "loading"
      ? labels.loadingSpeech(typeof dictation.detail === "number" ? Math.round(dictation.detail * 100) : null)
      : dictation.state === "listening"
        ? labels.listening
        : dictation.state === "error"
          ? labels.dictationFailed(String(dictation.detail ?? ""))
          : "";

  const inVoice = voiceMode !== "off";
  const liveAnalyser = analyser ?? null;
  const endVoice = () => onToggleVoice?.("off");

  const open = promptBarOpen({
    alwaysOpen,
    hovering,
    focused,
    draft: text,
    voice: inVoice || dictating,
    menu: menuOpen || paletteOpen,
  });
  const openChange = React.useRef(onOpenChange);
  openChange.current = onOpenChange;
  React.useEffect(() => {
    openChange.current?.(open, focused);
  }, [open, focused]);

  // The placeholder WRAPS in the field's own box, and the open field grows to its measured height: a narrow bar
  // shows the whole phrase (an ellipsis used to cut it, "Get the gar…"). The ghost lays out the whole phrase
  // from its first character, so the box keeps one height while the typewriter types and only a new phrase moves it.
  // The measured height plus 8px (the phrase's 4px top
  // offset and 4px under it) is the field's own one-line height, 24px of text in a 32px box. At rest the pill is
  // 5px and the ghost is hidden: it is not measured there, where it would wrap in the pill's own 100px.
  React.useLayoutEffect(() => {
    const g = ghostRef.current, box = boxRef.current;
    if (!g || !box || !open) return;
    const publish = () => { box.style.minHeight = g.offsetHeight ? `${g.offsetHeight + 8}px` : ""; };
    publish();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(publish);
    ro.observe(g);
    return () => { ro.disconnect(); box.style.minHeight = ""; };
  }, [open, !!text]);

  const typedPrefix = placeholderTyped ?? labels.placeholder;
  const untyped = placeholderTyped !== undefined && labels.placeholder.startsWith(placeholderTyped) ? labels.placeholder.slice(placeholderTyped.length) : "";

  // Hover opens at once and rests after a short grace, so moving between the bar and its menu, or
  // brushing past its edge, does not make it flicker. Touch has no hover: a tap focuses the field.
  const onPointerEnter = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    if (restTimer.current) clearTimeout(restTimer.current);
    setHovering(true);
  };
  const onPointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    if (restTimer.current) clearTimeout(restTimer.current);
    restTimer.current = setTimeout(() => setHovering(false), REST_DELAY_MS);
  };
  // Focus anywhere in the bar counts, and so does focus that moved into a menu the bar opened (a
  // caller's `+` menu is portalled onto the page).
  const onFocusIn = (e: React.FocusEvent) => {
    if (!focused && e.target === edRef.current) {
      const from = e.relatedTarget as HTMLElement | null;
      returnFocus.current = from && !rootRef.current?.contains(from) ? from : null;
    }
    setFocused(true);
  };
  const onFocusOut = (e: React.FocusEvent) => {
    const to = e.relatedTarget as HTMLElement | null;
    if (to && (rootRef.current?.contains(to) || to.closest?.('[role="menu"],[role="dialog"]'))) return;
    setFocused(false);
    setMenuOpen(false);
  };
  // The whole bar is the field's target: pressing the resting pill (a tap on a phone, where there is no hover) or the
  // open bar's empty parts puts the caret in the field. Its controls keep their own presses.
  const onBarClick = (e: React.MouseEvent) => {
    if (disabled || (e.target as HTMLElement).closest?.('button,a,[contenteditable],[role="menu"],[role="dialog"]')) return;
    edRef.current?.focus();
  };
  const leave = () => {
    const back = returnFocus.current;
    returnFocus.current = null;
    setMenuOpen(false);
    if (back?.isConnected) back.focus();
    else edRef.current?.blur();
  };

  const at = palette?.triggers.includes("@");
  const slash = palette?.triggers.includes("/");
  const tab = open ? undefined : -1;
  const iconBtn =
    "cagi-prompt-icon relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-soft transition before:absolute before:-inset-1.5 before:content-[''] hover:bg-panel-2 hover:text-text active:scale-95 disabled:opacity-40";
  const sendBtn =
    "relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition before:absolute before:-inset-1.5 before:content-[''] active:scale-95";

  const palettePanel = paletteOpen && (
    // Anchored above the bar so it never covers what you're typing, and mouse-down-guarded so
    // clicking a row doesn't blur the composer out from under the click.
    <div
      role="listbox"
      aria-label={labels.palette}
      onMouseDown={(e) => e.preventDefault()}
      // A true float: the shadow is its one depth cue (no hairline), and `.cagi-prompt-menu` matches the
      // command bar's rounded radius (--radius-prompt) with inset row highlights that never clip at the corners.
      className="cagi-scroll cagi-prompt-menu animate-pop bg-panel shadow-pop absolute bottom-full left-0 right-0 z-30 mb-2 max-h-[min(60vh,17.5rem)] overflow-y-auto overscroll-contain"
    >
      {paletteItems.length === 0 ? (
        <div className="text-muted px-3 py-2.5 text-sm">{paletteRef.current?.empty}</div>
      ) : (
        paletteItems.map((item, i) => (
          <React.Fragment key={item.id}>
            {item.group && item.group !== paletteItems[i - 1]?.group && (
              <div className={cn(EYEBROW_CLS, "px-3 pb-1 pt-2 first:pt-1")}>{item.group}</div>
            )}
            <button
              ref={(el) => {
                rowRefs.current[i] = el;
              }}
              type="button"
              role="option"
              aria-selected={i === activeIndex}
              disabled={item.disabled}
              onMouseEnter={() => setActive(i)}
              onClick={() => acceptPick(item)}
              className={cn(
                "cagi-prompt-menu-item flex min-h-11 w-full items-center gap-2.5 px-3 py-1.5 text-left transition-colors",
                i === activeIndex ? "bg-panel-2" : "hover:bg-panel-2/60",
                item.disabled && "opacity-40",
              )}
            >
              {item.icon && (
                <span className="text-text-soft flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                  {item.icon}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="cagi-prompt-menu-label text-text-strong block truncate text-base font-medium">
                  {item.label}
                </span>
                {item.hint && <span className="text-muted block truncate text-xs">{item.hint}</span>}
              </span>
              {item.badge && (
                <span className="rounded-pill border-line text-muted shrink-0 border px-1.5 py-0.5 text-xs font-medium">
                  {item.badge}
                </span>
              )}
            </button>
          </React.Fragment>
        ))
      )}
      {paletteItems.length > 0 && (
        <div className="border-line/60 text-muted mt-1 hidden border-t px-3 pb-1 pt-1.5 text-xs sm:block">
          {labels.paletteHint}
        </div>
      )}
    </div>
  );

  const voiceFace = (
    // The input bar has dissolved into the shared sound space: a borderless, single-line-height
    // live waveform with the mic swapped for a red stop control.
    <div className="relative flex w-full items-center gap-2 px-3 py-1.5">
      <div className="relative flex-1">
        <Waveform
          analyser={liveAnalyser}
          bars={56}
          className={cn("h-8 w-full justify-between transition-opacity", connecting && "opacity-30")}
        />
        {connecting && (
          <span
            className={cn(
              EYEBROW_CLS,
              "pointer-events-none absolute inset-0 flex items-center justify-center",
            )}
          >
            {labels.connecting}
          </span>
        )}
      </div>
      {onToggleMute && (
        <button
          type="button"
          onClick={onToggleMute}
          className={cn(sendBtn, muted ? "bg-bad/15 text-bad" : "text-muted hover:text-ink")}
          aria-label={muted ? labels.unmute : labels.mute}
          aria-pressed={muted}
        >
          {muted ? <Icons.MicOff className="h-[18px] w-[18px]" /> : <Icons.Mic className="h-[18px] w-[18px]" />}
        </button>
      )}
      <button
        type="button"
        onClick={endVoice}
        className={cn(sendBtn, "bg-bad text-white")}
        aria-label={labels.endVoice}
      >
        <Icons.Stop className="h-[18px] w-[18px]" />
      </button>
    </div>
  );

  const textFace = (
    <div className={cn("cagi-prompt-row", multiline ? "items-end" : "items-center")}>
      {leading ? (
        <div className="flex shrink-0 items-center" inert={open ? undefined : true}>
          {leading}
        </div>
      ) : at ? (
        <button
          type="button"
          tabIndex={tab}
          disabled={disabled}
          onClick={() => insertTrigger("@")}
          className={iconBtn}
          aria-label={labels.attach}
          title={labels.attach}
        >
          <Icons.Plus className="h-[18px] w-[18px]" />
        </button>
      ) : null}
      {slash && slashButton && (
        <button
          type="button"
          tabIndex={tab}
          disabled={disabled}
          onClick={() => insertTrigger("/")}
          className={iconBtn}
          aria-label={labels.tools}
          title={labels.tools}
        >
          <Icons.Tools className="h-[18px] w-[18px]" />
        </button>
      )}
      <div ref={boxRef} className={cn("relative min-w-0 flex-1", !(leading || at || slash) && "pl-2.5")}>
        <div
          ref={edRef}
          role="textbox"
          aria-multiline="true"
          aria-label={labels.placeholder}
          contentEditable={disabled ? false : "plaintext-only"}
          suppressContentEditableWarning
          onInput={readText}
          onScroll={sync}
          onKeyUp={syncToken}
          onMouseUp={syncToken}
          onBlur={() => setToken(null)}
          aria-expanded={paletteOpen}
          onKeyDown={(e) => {
            // Enter/Escape select or cancel an IME candidate. Safari may only expose keyCode 229.
            // Check before palettes too: composition must never complete a token or send a message.
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            // The palette owns the arrows, Tab, Enter and Escape while it's open — every one of them means
            // something different with a list on screen, and Enter especially must complete rather than send.
            if (paletteOpen) {
              if (e.key === "ArrowDown" && paletteItems.length) {
                e.preventDefault();
                setActive((i) => (i + 1) % paletteItems.length);
                return;
              }
              if (e.key === "ArrowUp" && paletteItems.length) {
                e.preventDefault();
                setActive((i) => (i - 1 + paletteItems.length) % paletteItems.length);
                return;
              }
              if (e.key === "Escape") {
                // Dismiss the list, NOT the agents: Esc interrupting a thread while a picker is open would
                // be a hard stop the human never asked for.
                e.preventDefault();
                if (token) dismissedRef.current = `${token.start}:${token.trigger}`;
                setToken(null);
                return;
              }
              const pick = paletteItems[activeIndex];
              if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && pick && !pick.disabled) {
                e.preventDefault();
                acceptPick(pick);
                return;
              }
              if (e.key === "Tab") {
                // A token is open with nothing to complete — don't tab out of the composer mid-word.
                e.preventDefault();
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              // Esc = hard stop in a live thread: interrupt every agent talking/streaming, right now.
              // Anywhere else it puts focus back where it was, and the bar rests.
              if (onInterrupt) onInterrupt();
              else leave();
            }
          }}
          className="ca-composer text-text max-h-40 min-h-8 overflow-y-auto py-1 text-left text-base leading-6"
        />
        {!text && (
          // WRAPPED, inside the field's own box, in the field's own line box: it never spills under the
          // buttons or out of the bar, and the box grows to the phrase's measured height (above).
          <span ref={ghostRef} className="cagi-prompt-ghost text-muted pointer-events-none absolute inset-x-0 top-1 pl-[inherit] text-left text-base leading-6">
            {typedPrefix}
            {placeholderTyped !== undefined ? (placeholderCaret ? "▍" : "\u00a0") : null}
            <span className="invisible">{untyped}</span>
          </span>
        )}
      </div>
      {trailing ? (
        // At most 40% of the bar, whatever the viewport: in a pane beside a file the bar is narrow, and a chip sized by
        // the viewport left the field a word wide.
        <div className="flex min-w-0 max-w-[40%] shrink items-center" inert={open ? undefined : true}>
          {trailing}
        </div>
      ) : null}
      <button
        type="button"
        tabIndex={tab}
        disabled={disabled}
        onClick={() => (dictating ? stopDictation() : void startDictation())}
        className={cn(iconBtn, dictation.state === "listening" && "bg-bad/15 text-bad")}
        aria-label={dictating ? labels.stopDictation : labels.dictate}
        title={dictating ? labels.stopDictation : labels.dictate}
        aria-pressed={dictating}
        data-dictation={dictation.state}
      >
        {dictating ? <Icons.Stop className="h-[18px] w-[18px]" /> : <Icons.Mic className="h-[18px] w-[18px]" />}
      </button>
      {menu && menu.length > 0 && (
        <>
          <button
            ref={menuRef}
            type="button"
            tabIndex={tab}
            onClick={() => setMenuOpen((v) => !v)}
            className={iconBtn}
            aria-label={labels.more}
            title={labels.more}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <Icons.MoreVertical className="h-[18px] w-[18px]" />
          </button>
          <Menu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            anchor={{ kind: "element", el: menuRef.current, align: "right" }}
            items={menu}
            emptySubmenuLabel={labels.emptySubmenu}
          />
        </>
      )}
      {busy && !text.trim() && onInterrupt ? (
        // Agent is working and the field is empty: the send button is a Stop square (interrupt).
        // Typing anything morphs it back to Send — submitting while busy interrupts AND sends.
        <button
          type="button"
          tabIndex={tab}
          onClick={onInterrupt}
          className={cn(sendBtn, "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:opacity-90")}
          aria-label={labels.stopAgent}
          title={labels.stopAgentTitle}
        >
          <Icons.Stop className="h-[18px] w-[18px]" />
        </button>
      ) : (
        <button
          type="button"
          tabIndex={tab}
          onClick={submit}
          disabled={disabled || !text.trim()}
          className={cn(
            sendBtn,
            "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:opacity-90 disabled:bg-panel-2 disabled:text-muted",
          )}
          aria-label={labels.send}
        >
          <Icons.ArrowUp className="h-[18px] w-[18px]" />
        </button>
      )}
    </div>
  );

  // The docked bar sits on the CHAT MEASURE — the same column the transcript, the prompt cards and
  // the openers use (`--chat-measure` in tokens.css) — so the composer and the words above it share one
  // left edge.
  return (
    <div
      className={cn(
        bare ? "w-full" : "w-full pb-[calc(env(safe-area-inset-bottom)+8px)] pt-1",
        className,
      )}
    >
      <div className={bare ? undefined : "mx-auto w-full max-w-[var(--chat-measure)] px-4"}>
        <div
          ref={rootRef}
          className="cagi-prompt"
          data-state={open ? "open" : "rest"}
          data-focused={focused ? "true" : undefined}
          data-multiline={multiline ? "true" : undefined}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          onFocus={onFocusIn}
          onBlur={onFocusOut}
          onClick={onBarClick}
        >
          <div className="cagi-prompt-bar">
            {palettePanel}
            <div className="cagi-prompt-face">
              {inVoice ? voiceFace : textFace}
            </div>
            {dictationNote && (
              <div role="status" aria-live="polite" className={cn("px-4 pb-1 text-left text-xs", dictation.state === "error" ? "text-bad" : "text-muted")}>
                {dictationNote}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
