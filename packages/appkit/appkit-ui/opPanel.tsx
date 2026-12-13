/**
 * An operation's panel: a one-shot operation's parameters in a small form that stays until it is applied or closed.
 * Its button toggles it. The panel drags by its header (mouse, pen or touch) and stays in the visible part of the
 * editor; minimize parks it in a dock along the editor's bottom edge and keeps the form's state. At phone width it is
 * a bottom sheet instead.
 *
 * THE PANEL IS THE CONTROLLER'S (./operations/panel.ts, which the plain-JavaScript shell uses too): the store per
 * editor, where a panel opens, the cascade, the stacking, the clamp, the sheet, the dock, the drag, the keys and where
 * focus goes are written there once. This component is the React side only: it names its button as a source of the
 * operation's panel, draws that button, and portals the title and the form into the frame the controller builds.
 *
 * ONE PANEL PER OPERATION AND EDITOR. The editor is the nearest element with `data-op-root`. A ribbon draws a group
 * twice (the row and its "More tools" menu): both buttons are sources of the same panel, and the first one mounted
 * draws its form. The row's copy is never unmounted on a resize (the row hides it), so a resize that moves the group
 * never remounts the form; minimizing never remounts it either (the frame stays in the dock).
 *
 * ONE AT A TIME, WHERE THE OPERATIONS SAY SO. `exclusive` names a group (`Operation.exclusive`): opening a panel of the
 * group closes the open or minimized panel of another operation of it, and its form's values go with it.
 *
 * THE PALETTE. The panel's button lists the operation in the shell's command palette (one entry per operation, from
 * the button that draws the panel); `openOpPanel(root, id)` opens it from anywhere else, such as an editor's own
 * `useDeclaredCommands` entry.
 *
 * OPENED FROM ELSEWHERE. `open`/`onOpenChange` let an editor hold a panel's open state (a menu item, a header
 * button, a list): the store follows `open`, and every change of the store (Apply, Escape, the close button,
 * `openOpPanel`) is told through `onOpenChange`. `button={false}` draws no button of its own: an editor without a
 * ribbon opens the panel that way, and it appears at `at` (the editor's coordinates), else at the editor's top
 * right. `root` names the editor when the panel is mounted outside its `data-op-root`. `icon` draws the button as an
 * icon in a bar, with `label` as its name.
 *
 * TWO WORDINGS. `label` is the button's content and the panel's title. A label may hold `<span data-op-short>` and
 * `<span data-op-full>`: the button shows the short one (a tile's caption), the title the full one.
 *
 * A form keeps its values as plain fields of its own state and runs its operation from an Apply button
 * (`[data-apply]`, or the body's `button.primary`) that calls `close()` after it. The `.cagi-op-*` styles are in
 * packages/appkit/ui/src/styles/tokens.css, loaded globally like `.cagi-ribbon*`.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "./messages";
import { usePaneChrome } from "./paneChrome";
import { addPanelSource, closePanel, openPanel, openPanelFromSource, panelStore, isShown, subscribePanels, visibleArea, type PanelSource, type PanelWords } from "./operations/panel";

export { visibleArea };

/**
 * Open the panel of operation `id` in the editor `root` (the element with `data-op-root`, or an element in it): from
 * the palette, a shortcut or a menu. An open panel comes to the front and is restored. False when the editor draws
 * no button for that operation now.
 */
export function openOpPanel(root: Element | null | undefined, id: string): boolean {
  const el = root?.closest<HTMLElement>("[data-op-root]");
  return !!el && openPanelFromSource(panelStore(el), id);
}

export function OpPanel(props: {
  /** The operation's id (`extrude`, `fillZones`): the key of its one panel in the editor. Default: its name. */
  id?: string;
  label: ReactNode;
  /** The operation's name for the palette and screen readers. Default: the button's text. */
  name?: string;
  disabled?: boolean;
  title?: string;
  render: (close: () => void) => ReactNode;
  /** Held by the editor: the panel follows `open`, and every change is told through `onOpenChange`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The button drawn as an icon in a bar; `label` is then its name. */
  icon?: ReactNode;
  buttonClassName?: string;
  /** False: no button of its own; `open` or `openOpPanel` opens it. */
  button?: false;
  /** The editor's `data-op-root`, for a panel mounted outside it. */
  root?: () => HTMLElement | null;
  /** Where a panel with no button opens, in the editor's coordinates. Absent: the editor's top right. */
  at?: { x: number; y: number };
  /** The operation's exclusive group (`op.exclusive`): opening this panel closes the open one of the same group. */
  exclusive?: string;
}) {
  const t = useTranslations("editors.kit.opPanel");
  const chrome = usePaneChrome();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const markRef = useRef<HTMLSpanElement>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [text, setText] = useState("");
  useLayoutEffect(() => {
    setRoot((buttonRef.current ?? markRef.current)?.closest<HTMLElement>("[data-op-root]") ?? props.root?.() ?? null);
    setText(buttonRef.current?.textContent?.trim() ?? "");
  });
  const name = props.name ?? (typeof props.label === "string" ? props.label : text || props.title || "");
  const id = props.id ?? name;
  const store = root ? panelStore(root) : null;

  useSyncExternalStore(
    useCallback((l: () => void) => (store ? subscribePanels(store, l) : () => {}), [store]),
    () => store?.version ?? 0,
    () => 0,
  );

  // What the controller reads of this button when it opens or draws the panel, as it is then.
  const words: PanelWords = { minimize: t("minimize"), restore: t("restore"), close: t("close"), minimizeOp: t("minimizeOp", { name }), restoreOp: t("restoreOp", { name }), closeOp: t("closeOp", { name }) };
  const now = useRef({ at: props.at, exclusive: props.exclusive, words });
  now.current = { at: props.at, exclusive: props.exclusive, words };

  // This button is a source of the operation's panel. The first source draws the form; the panel goes when the last
  // source goes (the operation left the editor's UI).
  const [source, setSource] = useState<PanelSource | null>(null);
  useLayoutEffect(() => {
    if (!store || !id) return;
    const mine: PanelSource = { button: () => buttonRef.current, at: () => now.current.at, exclusive: () => now.current.exclusive, words: () => now.current.words };
    setSource(mine);
    return addPanelSource(store, id, mine);
  }, [store, id]);

  const owner = !!store && !!source && store.sources.get(id)?.[0] === source;
  const panel = store?.panels.get(id);
  // An open panel stays open when its button turns disabled: the form holds what was picked when it opened, and a
  // pick in the viewport while it is open changes the selection the button reads.
  const open = !!panel;
  const minimized = !!panel?.minimized;

  const close = useCallback(() => {
    if (store) closePanel(store, id);
  }, [store, id]);

  // The editor holds `open`: the store follows it, then the editor hears every change of the store. Both read the
  // store as it is now, so a panel the first effect opened is not reported closed by the second.
  const held = props.open;
  const onOpenChange = useRef(props.onOpenChange);
  onOpenChange.current = props.onOpenChange;
  const told = useRef(!!held);
  useEffect(() => {
    if (!owner || !store || held === undefined) return;
    const is = store.panels.has(id);
    if (held && !is && !props.disabled) openPanel(store, id, { anchor: isShown(buttonRef.current) ? buttonRef.current : null });
    else if (!held && is) closePanel(store, id, { restoreFocus: false });
  }, [owner, store, id, held, props.disabled]);
  useEffect(() => {
    if (!owner || !store) return;
    const is = store.panels.has(id);
    if (is !== (held ?? told.current)) onOpenChange.current?.(is);
    told.current = is;
  }, [owner, store, id, held, open]);

  // The palette entry, from the copy that draws the panel. A panel with no button is listed by its editor.
  useEffect(() => {
    if (!chrome || !owner || !store || !root || !name || props.button === false) return;
    const key = `op-panel:${store.key}:${id}`;
    chrome.setCommands(key, props.disabled ? [] : [{ id: `operation.${id}`, label: name, run: () => void openOpPanel(root, id) }]);
    return () => chrome.setCommands(key, []);
  }, [chrome, owner, store, root, id, name, props.disabled, props.button]);

  const toggle = () => {
    if (!store) return;
    if (panel && !panel.minimized) return close();
    // A minimized panel is restored and comes to the front.
    openPanel(store, id, { anchor: buttonRef.current });
  };

  // The frame is the controller's; the title and the form are drawn into it. A panel opened again is another frame.
  const drawn = owner && panel ? [createPortal(props.label, panel.title, `title:${panel.title.id}`), createPortal(props.render(close), panel.body, `body:${panel.title.id}`)] : null;

  if (props.button === false)
    return (
      <span ref={markRef} hidden>
        {drawn}
      </span>
    );
  return (
    <div style={{ position: "relative" }}>
      <button
        ref={buttonRef}
        type="button"
        className={[props.buttonClassName, open ? "active" : ""].filter(Boolean).join(" ") || undefined}
        disabled={props.disabled}
        title={props.title}
        aria-label={props.icon && typeof props.label === "string" ? props.label : undefined}
        aria-haspopup="dialog"
        aria-expanded={open && !minimized}
        // An icon in a bar keeps the page's selection: the panel acts on what is selected.
        onMouseDown={props.icon ? (e) => e.preventDefault() : undefined}
        onClick={toggle}
      >
        {props.icon ?? props.label}
      </button>
      {drawn}
    </div>
  );
}
