import * as React from "react";
import { cn } from "../cn";

/**
 * The kit's checkbox and radio (docs/regions.md § naked components). A native `<input>` with `.cagi-check`, which
 * tokens.css draws with `appearance: none`: the keyboard (Space), the form value, `required`, a `<label>`'s click and
 * the screen reader's "checkbox, checked / mixed" stay the browser's. The workbench's vanilla code draws the same input
 * with `checkbox()` / `radio()` (packages/appkit/workbench/dom.js).
 */
export const CHECK_CLASS = "cagi-check";

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** The mixed state (some of a group chosen). It is a DOM property only, so it is set after each render. */
  indeterminate?: boolean;
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ className, indeterminate = false, ...props }, ref) => {
    const own = React.useRef<HTMLInputElement | null>(null);
    React.useLayoutEffect(() => {
      if (own.current) own.current.indeterminate = indeterminate;
    }, [indeterminate]);
    const setRef = React.useCallback(
      (node: HTMLInputElement | null) => {
        own.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );
    return <input ref={setRef} type="checkbox" className={cn(CHECK_CLASS, className)} {...props} />;
  },
);
Checkbox.displayName = "Checkbox";

export type RadioProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">;

export const Radio = React.forwardRef<HTMLInputElement, RadioProps>(({ className, ...props }, ref) => (
  <input ref={ref} type="radio" className={cn(CHECK_CLASS, className)} {...props} />
));
Radio.displayName = "Radio";
