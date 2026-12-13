import * as React from "react";
import { cn } from "../cn";

/**
 * THE FIELD (docs/regions.md § naked components; docs/wave-j.md §2): text over a hairline.
 *
 * A field is one look, the shell's (`style.css` `input`: transparent, no box, a bottom hairline that takes
 * the accent on focus). It used to be three — `shape="box"`, `shape="pill"` and `shape="flat"` — which is
 * one idea written three ways and chosen again at every call site; every dialog in the old pages was a
 * stack of boxed pills because of it (docs/next.md § 15). The height stays 44px (a thumb's target) and
 * the padding stays, so no layout moved: only the box is gone.
 */
const FIELD =
  "text-text placeholder:text-muted h-11 w-full rounded-none border-x-0 border-t-0 border-b border-line bg-transparent px-4 text-base transition focus:border-accent focus:outline-none";

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn(FIELD, className)} {...props} />
  ),
);
Input.displayName = "Input";

export interface InputWithActionProps extends InputProps {
  /** A trailing control rendered *inside* the field's right end — a naked icon or label button.
   *  Use this instead of placing a separate pill button beside the input (avoids the height mismatch
   *  of two differently-sized pills sitting side by side). */
  action?: React.ReactNode;
}

/**
 * A text field with a trailing action tucked inside its right end (e.g. a "Save" label or a submit
 * arrow). The container carries the hairline and the focus accent; the input itself draws nothing and the
 * action sits flush-right, so the control reads as one field.
 */
export const InputWithAction = React.forwardRef<HTMLInputElement, InputWithActionProps>(
  ({ className, action, ...props }, ref) => (
    <div
      className={cn(
        "focus-within:border-accent flex h-11 w-full items-center border-x-0 border-t-0 border-b border-line bg-transparent pl-4 pr-1.5 transition",
        className,
      )}
    >
      <input
        ref={ref}
        className="text-text placeholder:text-muted h-full min-w-0 flex-1 border-0 bg-transparent text-base focus:outline-none focus:ring-0"
        {...props}
      />
      {action && <div className="shrink-0 pl-1.5">{action}</div>}
    </div>
  ),
);
InputWithAction.displayName = "InputWithAction";

/** The naked label/icon button styled to sit inside an {@link InputWithAction}'s right end. */
export const InputAction = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    className={cn(
      "rounded-pill text-accent hover:bg-panel-2 inline-flex h-8 items-center gap-1.5 px-3 text-sm font-medium transition disabled:opacity-40",
      className,
    )}
    {...props}
  />
));
InputAction.displayName = "InputAction";

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

/** A textarea KEEPS its edge (docs/regions.md § naked components): several lines of body text have no
 *  silhouette of their own to be read against the page. */
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        "text-text placeholder:text-muted w-full rounded-md border border-line bg-transparent px-4 py-3 text-base",
        "focus:border-accent resize-none transition focus:outline-none",
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";
