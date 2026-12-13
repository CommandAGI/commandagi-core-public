"use client";
import { useEffect, useRef, useState } from "react";
import { Sheet, Button, Textarea, cn } from "@commandagi/ui";
import { genModelsForTask, type GenInputSpec } from "@commandagi/document/genmodels";
import { useDocumentStore } from "../store/context";
import { useThreeDHost } from "./host";
import { importCadBuffer } from "./importFile";

import { useTranslations } from "../../messages";

type Val = string | number | boolean;

/**
 * The ONE data-driven "Generate" dialog. Given a task key, it renders the declared inputs of the chosen
 * model from the creative-model registry (`host.genModels`, sourced from `@commandagi/core`), runs it
 * through the host's generic dispatch (`runGenModel`), then decodes the returned Drive asset (`.ply`
 * splat / `.glb` mesh) with the same importer the file-open path uses and inserts it as the matching
 * op-graph node (`addSciFeature`). No per-model UI — a new model is a registry row. Keep/Discard, like
 * the built-in mesh flow.
 */
export function ModelGenerateDialog({
  open,
  task,
  title,
  onClose,
}: {
  open: boolean;
  task: string;
  title: string;
  onClose: () => void;
}) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.modelGenerateDialog");
  const host = useThreeDHost();
  const addSciFeature = useStore((s) => s.addSciFeature);
  const deleteFeature = useStore((s) => s.deleteFeature);

  const models = genModelsForTask(host.genModels ?? [], task);
  const [modelId, setModelId] = useState(models[0]?.id ?? "");
  const model = models.find((m) => m.id === modelId) ?? models[0];

  const [values, setValues] = useState<Record<string, Val>>({});
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ generationId: string; featureId: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const targetInputKey = useRef<string | null>(null);

  const available = !!host.runGenModel;
  const setVal = (key: string, v: Val | undefined) =>
    setValues((prev) => {
      const next = { ...prev };
      if (v === undefined || v === "") delete next[key];
      else next[key] = v;
      return next;
    });

  // Seed enum/number defaults + auto-capture the viewport for a meshRender input when the model changes.
  useEffect(() => {
    if (!open || !model) return;
    const seeded: Record<string, Val> = {};
    for (const inp of model.inputs) {
      if ((inp.type === "enum" || inp.type === "number") && inp.default !== undefined)
        seeded[inp.key] = inp.default as Val;
    }
    setValues(seeded);
    setFileNames({});
    setError(null);
    setPending(null);
    const render = model.inputs.find((i) => i.type === "meshRender");
    if (render) {
      const png = useStore.viewport.get()?.capturePng();
      if (png) {
        setValues((p) => ({ ...p, [render.key]: png }));
        setFileNames((p) => ({ ...p, [render.key]: "current view" }));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, model?.id]);

  const pickImage = async (key: string, file?: File) => {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
    setVal(key, `data:${file.type || "image/png"};base64,${btoa(bin)}`);
    setFileNames((p) => ({ ...p, [key]: file.name }));
  };

  const captureView = (key: string) => {
    const png = useStore.viewport.get()?.capturePng();
    if (!png) {
      setError(t("captureFailed"));
      return;
    }
    setVal(key, png);
    setFileNames((p) => ({ ...p, [key]: "current view" }));
  };

  const missingRequired = (model?.inputs ?? []).some(
    (i) => i.required && values[i.key] === undefined,
  );

  const reset = () => {
    setPending(null);
    setError(null);
  };
  const closeAll = () => {
    reset();
    setValues({});
    setFileNames({});
    onClose();
  };

  const run = async () => {
    if (!host.runGenModel || !model) return;
    if (missingRequired) {
      setError(t("fillRequired"));
      return;
    }
    if (pending) {
      deleteFeature(pending.featureId);
      setPending(null);
    }
    setBusy(true);
    setError(null);
    try {
      const res = await host.runGenModel({ modelId: model.id, inputs: values });
      if (!res) {
        setError(t("notConfigured"));
        return;
      }
      const bytes = host.readFileById ? await host.readFileById(res.file.id) : null;
      if (!bytes) {
        setError(t("loadResultFailed"));
        return;
      }
      const imported = await importCadBuffer(bytes, res.file.name);
      if (imported.kind !== "feature") {
        setError(imported.kind === "unsupported" ? imported.message : t("cantPlace"));
        return;
      }
      const featureId = addSciFeature(imported.feature);
      setPending({ generationId: res.generationId, featureId });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("generationFailed"));
    } finally {
      setBusy(false);
    }
  };

  const keep = () => closeAll();
  const discard = () => {
    if (pending) deleteFeature(pending.featureId);
    reset();
  };

  const renderInput = (inp: GenInputSpec) => {
    const v = values[inp.key];
    switch (inp.type) {
      case "prompt":
        return (
          <label key={inp.key} className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted">
              {inp.label}
              {inp.required ? "" : t("optionalSuffix")}
            </span>
            <Textarea
              rows={3}
              placeholder={inp.help ?? ""}
              value={typeof v === "string" ? v : ""}
              onChange={(e) => setVal(inp.key, e.target.value)}
              disabled={busy}
            />
          </label>
        );
      case "image":
      case "mesh":
      case "meshRender": {
        const isRender = inp.type === "meshRender";
        return (
          <div key={inp.key} className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted">
              {inp.label}
              {inp.required ? "" : t("optionalSuffix")}
            </span>
            <div className="flex items-center gap-2">
              {isRender ? (
                <Button variant="secondary" onClick={() => captureView(inp.key)} disabled={busy}>
                  {fileNames[inp.key] ? t("recaptureViewButton") : t("captureViewButton")}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => {
                    targetInputKey.current = inp.key;
                    fileRef.current?.click();
                  }}
                  disabled={busy}
                >
                  {fileNames[inp.key] ? t("changeImageButton") : t("addImageButton")}
                </Button>
              )}
              {fileNames[inp.key] && (
                <span className="text-muted truncate text-xs" title={fileNames[inp.key]}>
                  {fileNames[inp.key]}
                </span>
              )}
              {fileNames[inp.key] && !isRender && (
                <button
                  type="button"
                  className="text-muted text-xs underline"
                  onClick={() => {
                    setVal(inp.key, undefined);
                    setFileNames((p) => {
                      const n = { ...p };
                      delete n[inp.key];
                      return n;
                    });
                  }}
                  disabled={busy}
                >
                  {t("removeButton")}
                </button>
              )}
            </div>
            {inp.help && <span className="text-muted text-xs">{inp.help}</span>}
          </div>
        );
      }
      case "enum":
        return (
          <div key={inp.key} className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted">{inp.label}</span>
            <div className="flex flex-wrap gap-1.5">
              {(inp.options ?? []).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => setVal(inp.key, o.value)}
                  disabled={busy}
                  className={cn(
                    "rounded-full px-3 py-1 text-sm transition",
                    v === o.value
                      ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                      : "bg-panel text-muted hover:text-text",
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        );
      case "number":
      case "seed":
        return (
          <label key={inp.key} className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted">
              {inp.label}
              {inp.required ? "" : t("optionalSuffix")}
            </span>
            <input
              type="number"
              className="bg-panel w-40 rounded-lg px-3 py-1.5 text-sm"
              min={inp.min}
              max={inp.max}
              step={inp.step}
              placeholder={inp.type === "seed" ? t("seedPlaceholder") : ""}
              value={typeof v === "number" ? v : ""}
              onChange={(e) =>
                setVal(inp.key, e.target.value === "" ? undefined : Number(e.target.value))
              }
              disabled={busy}
            />
            {inp.help && <span className="text-muted text-xs">{inp.help}</span>}
          </label>
        );
      case "toggle":
        return (
          <label key={inp.key} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={v === true}
              onChange={(e) => setVal(inp.key, e.target.checked)}
              disabled={busy}
            />
            <span>{inp.label}</span>
          </label>
        );
      default:
        return null;
    }
  };

  return (
    <Sheet closeLabel={t("close")} open={open} onClose={busy ? () => {} : closeAll} title={title}>
      <div className="flex flex-col gap-4 p-1">
        {!available && (
          <div className="bg-panel text-muted rounded-lg px-3 py-2 text-sm">
            {t("unavailableNotice")}
          </div>
        )}

        {models.length > 1 && (
          <div className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted">{t("modelLabel")}</span>
            <div className="flex flex-wrap gap-1.5">
              {models.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setModelId(m.id)}
                  disabled={busy}
                  title={m.desc}
                  className={cn(
                    "rounded-full px-3 py-1 text-sm transition",
                    m.id === model?.id
                      ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                      : "bg-panel text-muted hover:text-text",
                  )}
                >
                  {m.short ?? m.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {model && <p className="text-muted text-xs">{model.desc}</p>}
        {model && !model.commercialOk && (
          <div className="bg-panel text-warn rounded-lg px-3 py-2 text-xs">
            {t("nonCommercialNotice")}
          </div>
        )}

        {(model?.inputs ?? []).map(renderInput)}

        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const key = targetInputKey.current;
            if (key) void pickImage(key, e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        {error && <div className="bg-panel text-bad rounded-lg px-3 py-2 text-sm">{error}</div>}

        {pending && !busy && (
          <div className="bg-panel rounded-lg px-3 py-2 text-sm">{t("placedResult")}</div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          {pending ? (
            <>
              <Button variant="ghost" onClick={discard} disabled={busy}>
                {t("discard")}
              </Button>
              <Button variant="secondary" onClick={run} disabled={busy || !available}>
                {t("regenerate")}
              </Button>
              <Button onClick={keep} disabled={busy}>
                {t("keep")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={closeAll} disabled={busy}>
                {t("cancel")}
              </Button>
              <Button onClick={run} disabled={busy || !available || missingRequired}>
                {busy ? t("generating") : t("generate")}
              </Button>
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}
