type JsonObject = Record<string, unknown>;

export interface CodeNotebookOutput {
  kind: "text" | "image" | "error" | "rich";
  value: string;
  /** MIME rendered for a rich output. The complete MIME bundle remains in `raw`. */
  mime?: string;
  /** Original Jupyter output, retained so saving never drops unknown fields or MIME types. */
  raw?: JsonObject;
}

/**
 * A kernel reply's outputs as the notebook shows them: an error, a picture (base64, its MIME), a rich value (its
 * MIME), and anything else — stdout and the last expression's value — as text.
 */
export function kernelReplyOutputs(
  outputs: { kind: string; value: string; mime?: string }[],
): CodeNotebookOutput[] {
  return outputs.map((o) => {
    if (o.kind === "error") return { kind: "error", value: o.value };
    if (o.kind === "image")
      return { kind: "image", value: o.value, mime: o.mime || "image/png" };
    if (o.kind === "rich") return { kind: "rich", value: o.value, ...(o.mime ? { mime: o.mime } : {}) };
    return { kind: "text", value: o.value };
  });
}

export interface CodeNotebookCell {
  id: string;
  type: "code" | "markdown" | "raw";
  source: string;
  outputs: CodeNotebookOutput[];
  executionCount?: number | null;
  running?: boolean;
  /** Original Jupyter cell, retained so metadata, attachments, and extension fields survive edits. */
  raw?: JsonObject;
}

export interface CodeNotebookDocument {
  cells: CodeNotebookCell[];
  metadata: JsonObject;
  nbformat: number;
  nbformatMinor: number;
  /** Original top-level object, retained so notebook-extension fields survive edits. */
  raw: JsonObject;
}

export class CodeNotebookParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodeNotebookParseError";
  }
}

let cellSequence = 0;

export function nextNotebookCellId(): string {
  cellSequence++;
  const uuid = globalThis.crypto?.randomUUID?.().replace(/-/g, "");
  return uuid
    ? `cell-${uuid.slice(0, 32)}`
    : `cell-${Date.now().toString(36)}-${cellSequence.toString(36)}`;
}

function isObject(value: unknown): value is JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function joinedText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string"))
    return value.join("");
  return "";
}

function sourceText(value: unknown, index: number): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((item) => typeof item === "string"))
    return value.join("");
  throw new CodeNotebookParseError(`Cell ${index + 1} has an invalid source field.`);
}

function outputView(raw: JsonObject, noDisplayableDataLabel: string): CodeNotebookOutput {
  const outputType = typeof raw.output_type === "string" ? raw.output_type : "";
  if (outputType === "stream") return { kind: "text", value: joinedText(raw.text), raw };
  if (outputType === "error") {
    const traceback = Array.isArray(raw.traceback)
      ? raw.traceback.filter((line): line is string => typeof line === "string")
      : [];
    const fallback = [raw.ename, raw.evalue]
      .filter((part): part is string => typeof part === "string")
      .join(": ");
    return { kind: "error", value: traceback.join("\n") || fallback, raw };
  }

  const data = isObject(raw.data) ? raw.data : {};
  const image = joinedText(data["image/png"]).replace(/\s+/g, "");
  if (image) return { kind: "image", value: image, mime: "image/png", raw };
  const plain = joinedText(data["text/plain"]);
  if (plain) return { kind: "text", value: plain, mime: "text/plain", raw };

  const mime = Object.keys(data)[0];
  if (!mime) return { kind: "rich", value: noDisplayableDataLabel, raw };
  const mimeValue = data[mime];
  const value =
    typeof mimeValue === "string" || Array.isArray(mimeValue)
      ? joinedText(mimeValue)
      : JSON.stringify(mimeValue, null, 2);
  return { kind: "rich", value: value || `Output available as ${mime}.`, mime, raw };
}

/** Parse and validate a Jupyter document without discarding extension data. Invalid JSON and invalid
 * notebook structure throw: callers must never mistake corruption for an intentionally empty file.
 * @param noDisplayableDataLabel - Message to show when notebook output has no displayable data
 */
export function parseCodeNotebook(
  text: string,
  noDisplayableDataLabel: string,
): CodeNotebookDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CodeNotebookParseError(
      `This notebook is not valid JSON${error instanceof Error ? `: ${error.message}` : "."}`,
    );
  }
  if (!isObject(parsed))
    throw new CodeNotebookParseError("This notebook must contain a JSON object.");
  if (!Array.isArray(parsed.cells))
    throw new CodeNotebookParseError("This notebook has no valid cells array.");
  if (!isObject(parsed.metadata)) {
    throw new CodeNotebookParseError("This notebook has an invalid metadata object.");
  }
  if (!Number.isInteger(parsed.nbformat) || !Number.isInteger(parsed.nbformat_minor)) {
    throw new CodeNotebookParseError("This notebook has invalid nbformat version fields.");
  }

  const cellIds = new Set<string>();
  const cells = parsed.cells.map((value, index): CodeNotebookCell => {
    if (!isObject(value))
      throw new CodeNotebookParseError(`Cell ${index + 1} is not a JSON object.`);
    const cellType = value.cell_type;
    if (cellType !== "code" && cellType !== "markdown" && cellType !== "raw") {
      throw new CodeNotebookParseError(
        `Cell ${index + 1} has unsupported type “${String(cellType)}”.`,
      );
    }
    if (value.metadata !== undefined && !isObject(value.metadata)) {
      throw new CodeNotebookParseError(`Cell ${index + 1} has invalid metadata.`);
    }
    const rawOutputs =
      cellType === "code"
        ? value.outputs === undefined
          ? []
          : Array.isArray(value.outputs)
            ? value.outputs
            : null
        : [];
    if (rawOutputs === null)
      throw new CodeNotebookParseError(`Cell ${index + 1} has invalid outputs.`);
    const outputs = rawOutputs.map((output, outputIndex) => {
      if (!isObject(output)) {
        throw new CodeNotebookParseError(
          `Output ${outputIndex + 1} in cell ${index + 1} is invalid.`,
        );
      }
      return outputView(output, noDisplayableDataLabel);
    });
    if (
      value.id !== undefined &&
      (typeof value.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value.id))
    ) {
      throw new CodeNotebookParseError(`Cell ${index + 1} has an invalid id.`);
    }
    let id = typeof value.id === "string" ? value.id : nextNotebookCellId();
    while (cellIds.has(id) && value.id === undefined) id = nextNotebookCellId();
    if (cellIds.has(id))
      throw new CodeNotebookParseError(`Cell ${index + 1} duplicates id “${id}”.`);
    cellIds.add(id);
    return {
      id,
      type: cellType,
      source: sourceText(value.source, index),
      outputs,
      executionCount:
        cellType === "code" &&
        (typeof value.execution_count === "number" || value.execution_count === null)
          ? value.execution_count
          : undefined,
      raw: value,
    };
  });

  return {
    cells,
    metadata: parsed.metadata,
    nbformat: parsed.nbformat as number,
    nbformatMinor: parsed.nbformat_minor as number,
    raw: parsed,
  };
}

function sourceLines(source: string): string[] {
  return source.match(/.*(?:\n|$)/g)?.filter(Boolean) ?? [];
}

function serializeOutput(output: CodeNotebookOutput): JsonObject {
  const raw = output.raw ?? {};
  if (output.kind === "image") {
    const data = isObject(raw.data) ? raw.data : {};
    return {
      ...raw,
      output_type: typeof raw.output_type === "string" ? raw.output_type : "display_data",
      data: { ...data, "image/png": output.value },
      metadata: isObject(raw.metadata) ? raw.metadata : {},
    };
  }
  if (output.kind === "error") {
    return {
      ...raw,
      output_type: "error",
      ename: typeof raw.ename === "string" ? raw.ename : "Error",
      evalue: typeof raw.evalue === "string" ? raw.evalue : "",
      traceback: output.value.split("\n"),
    };
  }
  if (output.kind === "rich") {
    const data = isObject(raw.data) ? raw.data : {};
    return {
      ...raw,
      output_type: typeof raw.output_type === "string" ? raw.output_type : "display_data",
      data: { ...data, [output.mime || "text/plain"]: sourceLines(output.value) },
      metadata: isObject(raw.metadata) ? raw.metadata : {},
    };
  }
  if (raw.output_type === "display_data" || raw.output_type === "execute_result") {
    const data = isObject(raw.data) ? raw.data : {};
    return { ...raw, data: { ...data, "text/plain": sourceLines(output.value) } };
  }
  return {
    ...raw,
    output_type: "stream",
    name: typeof raw.name === "string" ? raw.name : "stdout",
    text: sourceLines(output.value),
  };
}

function serializeCell(cell: CodeNotebookCell, includeId: boolean): JsonObject {
  const raw = { ...(cell.raw ?? {}) };
  if (cell.type === "code") {
    delete raw.attachments;
  } else {
    delete raw.execution_count;
    delete raw.outputs;
  }
  return {
    ...raw,
    ...(includeId ? { id: cell.id } : {}),
    cell_type: cell.type,
    metadata: isObject(cell.raw?.metadata) ? cell.raw.metadata : {},
    source: sourceLines(cell.source),
    ...(cell.type === "code"
      ? {
          execution_count: cell.executionCount ?? null,
          outputs: cell.outputs.map(serializeOutput),
        }
      : {}),
  };
}

/** Serialize edited standard fields over the original notebook objects. Unknown top-level, cell,
 * metadata, attachment, and output fields remain intact. */
export function serializeCodeNotebook(notebook: CodeNotebookDocument): string {
  const includeCellIds =
    notebook.nbformat > 4 || (notebook.nbformat === 4 && notebook.nbformatMinor >= 5);
  return JSON.stringify(
    {
      ...notebook.raw,
      cells: notebook.cells.map((cell) =>
        serializeCell(cell, includeCellIds || typeof cell.raw?.id === "string"),
      ),
      metadata: notebook.metadata,
      nbformat: notebook.nbformat,
      nbformat_minor: notebook.nbformatMinor,
    },
    null,
    1,
  );
}
