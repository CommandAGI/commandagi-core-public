// The NLE's "should a global shortcut yield to the focused control?" rule.
//
// This used to be a local copy of the same eight-line predicate the DAW also carried — two definitions
// of one rule, free to drift. It is now the shared transport's rule
// (`@commandagi/appkit-ui` → `isTransportBlockingTarget`), re-exported under the name this package's
// call sites already use so there is exactly ONE place the answer lives.

import { isTransportBlockingTarget } from "@commandagi/appkit-ui/transportKeys";

/** Whether a global NLE shortcut should yield to the currently focused control. */
export const isInteractiveKeyboardTarget = isTransportBlockingTarget;
