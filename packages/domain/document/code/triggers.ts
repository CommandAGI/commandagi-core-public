// A THREAD'S TRIGGERS IN CODE — `triggers.tsx` in the thread's run folder (docs/sync.md § S4; the model is a script,
// `<name>.script.tsx`, docs/scripts.md). The file declares one `<triggers>`, and each `<trigger>` is one record of it, its
// fields the element's attributes verbatim:
//
//   // <runs folder>/thread-<id>/triggers.tsx
//   export default () => (
//     <triggers>
//       <trigger label="morning check" when={{ kind: "cron", everySeconds: 86400 }} then={{ kind: "wake_agent", prompt: "Check the desk." }} />
//       <trigger label="door bell" when={{ kind: "webhook" }} then={{ kind: "wake_agent", prompt: "Someone rang." }} enabled={false} />
//     </triggers>
//   );
//
// `label` names the trigger in its thread (it is unique there, and the same at every replica: a firing names its
// trigger by it); `when` is its condition and `then` its effect, in the platform's trigger shapes
// (`@commandagi/core` `TriggerCondition`, `TriggerEffect`); `enabled` is true when absent. A webhook's secret is never
// in the file: the platform keeps it with the trigger's index row. Writing the file applies it, as writing a
// `<name>.script.tsx` applies a script.
//
// The vocabulary is in this package and joins the SDK's registry where every run declares a file (`./declare.ts`): the
// SDK repositories (TypeScript, Python, Rust) take it in their next release (docs/next.md § sync and the local platform).

import type { DocTree, Vocabulary } from "commandagi/src/design/documents";

/** A thread's trigger file: `triggers.tsx` (or `.jsx`; `.py` and `.rs` are refused by name) in its run folder. */
export const TRIGGER_FILE = /^triggers\.(?:[jt]sx|py|rs)$/i;
export const TRIGGER_FIELDS = ["label", "when", "then", "enabled"] as const;

export interface DeclaredTrigger {
  label: string;
  when: Record<string, unknown>;
  then: Record<string, unknown>;
  enabled?: boolean;
}
export interface TriggersDoc {
  triggers: DeclaredTrigger[];
}

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function triggerOf(t: DocTree): DeclaredTrigger {
  const { label, when, then, enabled } = t.attrs as Record<string, unknown>;
  if (typeof label !== "string" || !label.trim() || label.length > 200) throw new Error(`<trigger> label is a short text that names it in its thread, not ${JSON.stringify(label)}`);
  if (!plainObject(when) || typeof when.kind !== "string") throw new Error(`<trigger label="${label}"> when is a condition ({ kind: "cron", everySeconds: 3600 }), not ${JSON.stringify(when)}`);
  if (!plainObject(then) || typeof then.kind !== "string") throw new Error(`<trigger label="${label}"> then is an effect ({ kind: "wake_agent", prompt: "…" }), not ${JSON.stringify(then)}`);
  if (enabled !== undefined && typeof enabled !== "boolean") throw new Error(`<trigger label="${label}"> enabled is true or false`);
  if (when.kind === "webhook" && when.secret !== undefined) throw new Error(`<trigger label="${label}"> a webhook's secret is never in a file: the platform keeps it`);
  return { label, when, then, ...(enabled !== undefined ? { enabled } : {}) };
}

export const triggersVocabulary: Vocabulary<TriggersDoc> = {
  format: "triggers",
  noun: "a thread's triggers",
  root: "triggers",
  tags: {
    triggers: { parents: [], attrs: [] },
    trigger: { parents: ["triggers"], key: "label", required: ["label", "when", "then"], attrs: TRIGGER_FIELDS },
  },
  fromTree(t) {
    const triggers = t.children.filter((c) => c.tag === "trigger").map(triggerOf);
    const seen = new Set<string>();
    for (const x of triggers) {
      if (seen.has(x.label)) throw new Error(`two triggers are labelled ${JSON.stringify(x.label)}: a label names one trigger in its thread`);
      seen.add(x.label);
    }
    return { triggers };
  },
  toTree(d) {
    return {
      tag: "triggers",
      attrs: {},
      children: (d.triggers ?? []).map((x) => ({
        tag: "trigger",
        attrs: { label: x.label, when: x.when, then: x.then, ...(x.enabled === false ? { enabled: false } : {}) },
        children: [],
      })),
    };
  },
  empty: () => ({ triggers: [] }),
};

/** The vocabulary of a thread's triggers, by format. */
export const TRIGGERS = { triggers: triggersVocabulary } as const;
