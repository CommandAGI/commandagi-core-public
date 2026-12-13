"use client";
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslations as useFullKeys } from "../i18n";
import { editorSetting, onEditorSettings, updateEditorSetting } from "../host";
import { OptionField, OptionsBar } from "../studio/creative/bars";
import { ColorField, NumberField, SegmentedField, SelectField } from "../studio/creative/fields";
import { displayOf, documentOption, resolve, shown, typeOf, type JsonSchema } from "./schema";
import { validate } from "./validate";
import { toolMessages, toolSettingKey, valueKey, type Params, type Tool } from "./define";

/**
 * A tool's options as the settings model holds them: each option's merged settings.json value (`<app>.tools.<tool>.
 * <option>`), or its default when it is unset or does not fit the option. `read` is the settings reader. An option of
 * the open document (`documentOption`) starts at its default.
 */
export function toolOptions<O extends object>(tool: Tool<O>, read: (key: string) => unknown = (key) => editorSetting<unknown>(key, undefined)): O {
  const out: Params = {};
  for (const [option, raw] of Object.entries(tool.options.properties ?? {})) {
    const s = resolve(raw, tool.options.$defs);
    const v = documentOption(s) ? undefined : read(toolSettingKey(tool, option));
    out[option] = v !== undefined && validate(s, v, tool.options.$defs).length === 0 ? v : s.default;
  }
  return out as O;
}

/**
 * A tool's options as editor state: `[options, set]`. A change shows at once and is written to the person's level of
 * settings.json; a change at any level (another pane, the settings page) reaches it. With no settings (a standalone
 * mount) a change lasts while the editor is open. An option of the open document (`documentOption`) is only state.
 */
export function useToolOptions<O extends object>(tool: Tool<O>): [O, (option: keyof O & string, value: unknown) => void] {
  const [options, setOptions] = useState<O>(() => toolOptions(tool));
  useEffect(
    () =>
      onEditorSettings(() =>
        setOptions((held) => {
          const next = toolOptions(tool) as Params;
          for (const [option, raw] of Object.entries(tool.options.properties ?? {}))
            if (documentOption(resolve(raw, tool.options.$defs))) next[option] = (held as Params)[option];
          return next as O;
        }),
      ),
    [tool],
  );
  const set = useCallback(
    (option: keyof O & string, value: unknown) => {
      setOptions((o) => ({ ...o, [option]: value }));
      const raw = tool.options.properties?.[option];
      if (raw && !documentOption(resolve(raw, tool.options.$defs))) updateEditorSetting(toolSettingKey(tool, option), value).catch(() => {});
    },
    [tool],
  );
  return [options, set];
}

/**
 * The active tool's options strip (OptionsBar, Photoshop's options bar): one OptionField per option the tool declares,
 * drawn with the controls the editors' strips use. A choice is segmented (a select past four, or with `x-widget:
 * "select"`; a number choice reads with its unit, "0.2 mm"); a number shows its unit (a `%` option, stored as a
 * fraction, in percent); a switch is a pressed button; a colour is a ColorField. An option with `x-showIf` shows only
 * while its condition holds. `icons` gives a choice's values icons (the editor's icon set); `choices` gives an option the
 * values the open document has (its layers, its nets), drawn as a select; `notes` puts a note right after an option (a
 * rule that overrides it); `children` comes after the options (an action of the tool).
 */
export function ToolOptionsBar<O extends object>({
  tool,
  value,
  onChange,
  icons,
  choices,
  notes,
  className,
  lead,
  children,
}: {
  tool: Tool<O>;
  value: O;
  onChange: (option: keyof O & string, value: unknown) => void;
  icons?: Partial<Record<keyof O & string, Readonly<Record<string, ReactNode>>>>;
  choices?: Partial<Record<keyof O & string, readonly { value: string; label: string }[]>>;
  notes?: Partial<Record<keyof O & string, ReactNode>>;
  className?: string;
  /** Before the options (the name of the task the tool belongs to). */
  lead?: ReactNode;
  children?: ReactNode;
}) {
  const t = useFullKeys("");
  // A number typed in the bar takes effect on Enter or blur. A click on the canvas is that blur, but the canvas gets
  // the click first: so the typed value is committed (and rendered) before the click reaches the canvas.
  useEffect(() => {
    const commitTyped = (e: PointerEvent) => {
      const typing = document.activeElement;
      if (!(typing instanceof HTMLInputElement) || !typing.closest("[data-options-bar]")) return;
      if (e.target instanceof Node && typing.closest("[data-options-bar]")!.contains(e.target)) return;
      flushSync(() => typing.blur());
    };
    document.addEventListener("pointerdown", commitTyped, true);
    return () => document.removeEventListener("pointerdown", commitTyped, true);
  }, []);
  const { root, prefix } = toolMessages(tool);
  const values = value as Record<string, unknown>;
  return (
    <OptionsBar label={t(tool.label)} className={className}>
      {lead}
      {Object.entries(tool.options.properties ?? {}).map(([option, raw]) => {
        if (!shown(raw, values, tool.options)) return null;
        const label = t(`${prefix}.options.${option}`);
        const s = resolve(raw, tool.options.$defs);
        const listed = choices?.[option as keyof O & string];
        const control = listed ? (
          <SelectField value={String(values[option])} options={listed} onChange={(v) => onChange(option as keyof O & string, v)} label={label} />
        ) : (
          <OptionControl
            schema={s}
            value={values[option]}
            label={label}
            onChange={(v) => onChange(option as keyof O & string, v)}
            valueLabel={(v) => t(valueKey(root, prefix, option, raw, v))}
            icons={icons?.[option as keyof O & string]}
          />
        );
        // A switch names itself; every other control sits after its label.
        const field = typeOf(s) === "boolean" ? <span>{control}</span> : <OptionField label={label}>{control}</OptionField>;
        return (
          <Fragment key={option}>
            {field}
            {notes?.[option as keyof O & string]}
          </Fragment>
        );
      })}
      {children}
    </OptionsBar>
  );
}

function OptionControl({
  schema: s,
  value,
  label,
  onChange,
  valueLabel,
  icons,
}: {
  schema: JsonSchema;
  value: unknown;
  label: string;
  onChange: (v: unknown) => void;
  valueLabel: (v: unknown) => string;
  icons?: Readonly<Record<string, ReactNode>>;
}) {
  const type = typeOf(s);
  const { scale, unit } = displayOf(s);
  if (s.enum) {
    const options = s.enum.map((v) => ({
      value: String(v),
      label: typeof v === "string" ? valueLabel(v) : `${String(v)}${unit ? ` ${unit}` : ""}`,
      ...(icons?.[String(v)] ? { icon: icons[String(v)] } : {}),
    }));
    const pickValue = (v: string) => onChange(s.enum!.find((e) => String(e) === v));
    return s["x-widget"] === "select" || (options.length > 4 && s["x-widget"] !== "segmented") ? (
      <SelectField value={String(value)} options={options} onChange={pickValue} label={label} />
    ) : (
      <SegmentedField value={String(value)} options={options} onChange={pickValue} label={label} />
    );
  }
  if (type === "boolean")
    return (
      <button
        type="button"
        aria-pressed={value === true}
        onClick={() => onChange(value !== true)}
        className={value === true ? "bg-accent-soft text-text-strong h-6 rounded-sm px-2 text-[11.5px]" : "text-text-soft hover:bg-panel-3 h-6 rounded-sm px-2 text-[11.5px]"}
      >
        {label}
      </button>
    );
  if (type === "number" || type === "integer") {
    const integer = type === "integer";
    const bound = (b: number | undefined) => (b === undefined ? undefined : b * scale);
    return (
      <NumberField
        aria-label={label}
        value={typeof value === "number" ? Math.round(value * scale * 1e6) / 1e6 : 0}
        onChange={(v) => onChange(integer ? Math.round(v) : v / scale)}
        min={bound(s.minimum ?? s.exclusiveMinimum)}
        max={bound(s.maximum ?? s.exclusiveMaximum)}
        step={s["x-step"] !== undefined ? s["x-step"] * scale : integer ? 1 : 0.1}
        unit={unit}
        // Room for the number beside its unit ("0.40 mm").
        width={unit ? 72 : undefined}
      />
    );
  }
  if (s["x-widget"] === "color") return <ColorField value={typeof value === "string" ? value : "#000000"} onChange={onChange} label={label} />;
  return (
    <input
      type="text"
      aria-label={label}
      value={typeof value === "string" ? value : ""}
      onChange={(e) => onChange(e.target.value)}
      className="border-line text-text h-6 w-[120px] rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none"
    />
  );
}
