/**
 * The pairing panel, shared by the popup and the options page — one control surface, rendered twice,
 * rather than two that drift.
 *
 * Plain DOM on purpose. `@commandagi/ui` is a React design system built for the web app's Tailwind
 * preset and its token stylesheet; pulling React plus a Tailwind build into a 300-line extension
 * popup would cost more than the whole extension. What it DOES honour is the design language's
 * substance: strict monochrome driven by one accent value, no colour except for status, and no
 * emoji — the house icon set is React, so status here is a word and a dot, never a symbol.
 */
import type { ExtensionResponse, ExtensionRequest, ExtensionState } from "./messages.js";
import type { RuntimeApi } from "./chrome-api.js";
import { t } from "./i18n.js";

/** Ask the service worker to do something and render whatever it says. */
export async function call(
  runtime: RuntimeApi,
  request: ExtensionRequest,
): Promise<ExtensionState> {
  const res = (await runtime.sendMessage(request)) as ExtensionResponse | undefined;
  if (!res) throw new Error(t("panelNoAnswer"));
  if (!res.ok) throw new Error(res.error);
  return res.state;
}

/** One line of the status block: a label, a value, and a tone that only ever colours status. */
export interface StatusLine {
  label: string;
  value: string;
  tone: "good" | "warn" | "bad" | "neutral";
}

/**
 * The state, as lines to render. Pure — this is the part of the UI worth testing, because it is
 * where "paired but not live" and "live but nothing to look at" are told apart, and both are states
 * an operator hits on the first run.
 */
export function statusLines(state: ExtensionState): StatusLine[] {
  const lines: StatusLine[] = [];

  switch (state.role) {
    case "defer":
      lines.push({ label: t("statusRole"), value: t("statusRoleDefer"), tone: "good" });
      break;
    case "register":
      lines.push({ label: t("statusRole"), value: t("statusRoleRegister"), tone: "good" });
      break;
    default:
      lines.push({ label: t("statusRole"), value: t("statusRoleChecking"), tone: "neutral" });
  }

  if (state.role === "defer") {
    // Nothing else on this branch is meaningful: pairing, target tab and host status all describe
    // the machine this extension is NOT running.
    lines.push({ label: t("statusWhy"), value: state.roleReason, tone: "neutral" });
    return lines;
  }

  lines.push(
    state.paired
      ? { label: t("statusPaired"), value: state.signedIn ? t("statusSignedIn", state.hostName ?? "") : state.hostName ?? t("statusPairedYes"), tone: "good" }
      : { label: t("statusPaired"), value: t("statusPairedNot"), tone: "warn" },
  );

  lines.push({
    label: t("statusStatus"),
    value: state.status,
    tone: state.status === "live" ? "good" : state.status === "off" ? "neutral" : "warn",
  });

  lines.push(
    state.targetTabId === null
      ? {
          label: t("statusScreen"),
          value: t("statusScreenNone"),
          tone: "warn",
        }
      : {
          label: t("statusScreen"),
          value:
            state.targetReason === "pinned"
              ? t("statusScreenPinned", state.targetTitle || t("statusUntitled"))
              : state.targetTitle || t("statusUntitled"),
          tone: "good",
        },
  );

  if (state.error) lines.push({ label: t("statusLastError"), value: state.error, tone: "bad" });
  return lines;
}

/** Render the lines into a container. Kept apart from {@link statusLines} so the decisions above are
 *  testable without a DOM. */
export function renderStatus(root: HTMLElement, state: ExtensionState): void {
  root.replaceChildren(
    ...statusLines(state).map((line) => {
      const row = document.createElement("div");
      row.className = "row";
      const dot = document.createElement("span");
      dot.className = `dot dot-${line.tone}`;
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = line.label;
      const value = document.createElement("span");
      value.className = "value";
      value.textContent = line.value;
      row.append(dot, label, value);
      return row;
    }),
  );
}
