/**
 * THE PDF OPERATIONS AS TOOLS OF THE LOCAL HOST (docs/operations-and-tools.md § pdf): `pdf_split`, `pdf_compress`,
 * `pdf_protect`, `pdf_ocr`, `pdf_export`, `pdf_header_footer`, `pdf_bates`, `pdf_watermark`, `pdf_transitions`,
 * `pdf_delete_layer`, `pdf_merge_layer` and `pdf_create`, each made from its declaration (`declarations.ts`) and run by the declaration's own `run`, the one the
 * editor's op panel applies. The context here is a `.pdf` of a drive: a change is the file's next version, and a new
 * file is written beside it. Create a PDF has no file: it writes into the folder its call is about.
 *
 * Pure, as `declarations.ts` is: the engine comes from the host (`io.pdfEngine`), which loads it with pdf.js,
 * Tesseract and a canvas. Bundled into the code sandbox as `code/pdf-operation-tools.js`
 * (scripts/workbench/bundle.mjs).
 */
import { messageIn, operationToolName, readOperationCall, type AgentSurface } from "@commandagi/appkit-ui/operations/define";
import { englishMessage, fileStem, folderTool, hostTool, textBytes, type HostFile, type HostIO, type HostOutcome, type HostTool, type HostWrite } from "@commandagi/appkit-ui/operations/host";
import { PDF_AGENT, PDF_FOLDER_AGENT, PDF_FOLDER_OPERATION_IDS, PDF_OPERATIONS, type PdfEngine, type PdfOperation, type PdfOperationContext } from "./declarations.ts";
import type { Pdf } from "./document.ts";
import type * as Engine from "./index.ts";

/** The engine as the host loads it: what the declarations name, and what this context does itself for a file. */
type HostEngine = PdfEngine & Pick<typeof Engine, "setHeaderFooter" | "removePagination" | "layerInfo">;

const failed = (message: string, detail?: Record<string, unknown>): HostOutcome => ({ result: { error: message, ...(detail ? { detail } : {}) }, error: true });

/** One call: read as the op panel reads its form, run with a context of `file` (null: no open document). */
async function run(op: PdfOperation, agent: AgentSurface, file: HostFile | null, args: Readonly<Record<string, unknown>>, io: HostIO): Promise<HostOutcome> {
  const name = operationToolName(op, agent);
  const call = readOperationCall(op, agent, args);
  if (!call.ok) return failed(`${name}: ${call.message}`, { issues: call.issues });
  if (file && !/\.pdf$/i.test(file.name)) return failed(`${name}: ${file.name} is not a .pdf (a PDF in code is built into its .pdf by pdf_build first)`);
  try {
    const engine = (await io.pdfEngine()) as HostEngine;
    const password = call.target.password;
    const opened = file ? await engine.openPdf(file.bytes, typeof password === "string" ? { password } : {}) : null;
    let version = opened;
    let changed = false;
    const writes: HostWrite[] = [];
    const apply: PdfOperationContext["apply"] = async (_label, change) => {
      if (!version) throw new Error(`${name} has no open PDF`);
      version = await change(version);
      changed = true;
    };
    const ctx: PdfOperationContext = {
      pdf: opened,
      isCode: false,
      stem: file ? fileStem(file.name) : "",
      current: 0,
      engine,
      apply,
      paginate: {
        headerFooter: (spec) => apply("Header & footer", (pdf) => (spec ? engine.setHeaderFooter(pdf, spec) : engine.removePagination(pdf, "header-footer"))),
        bates: (spec) => apply("Bates numbering", async (pdf) => (spec ? (await engine.addBates(pdf, spec)).pdf : engine.removePagination(pdf, "bates"))),
      },
      layers: opened ? await engine.layerInfo(opened) : [],
      readFile: (ref) => io.read(ref),
      // Another file of the folder, written in its place (Bates numbers running on into more files).
      writeFile: async (ref, bytes) => void writes.push({ path: ref, bytes }),
      // Nothing is shown here: the answer names the file.
      openFile: () => {},
      writeNew: async (bytes, as) => {
        writes.push({ path: as, bytes: typeof bytes === "string" ? textBytes(bytes) : bytes, made: true });
        return as;
      },
      createTranslator: (namespace) => (key, values) => englishMessage(messageIn(agent.messages, agent.root, `${namespace}.${key}`) ?? key, values),
      // The answer carries what was done as data (the size, the pages, the files).
      notify: () => {},
    };
    if (op.when && !op.when(ctx)) return failed(`${name}: this PDF cannot take it now (${file ? file.name : "no file"})`);
    const result = (await op.run(call.params, ctx)) as Record<string, unknown>;
    const now = version as Pdf | null;
    return {
      result: { ok: true, ...result, ...(changed && now ? { pageCount: now.pageCount, size: now.bytes.length } : {}) },
      writes: [...writes, ...(changed && now && file ? [{ path: file.name, bytes: now.bytes }] : [])],
    };
  } catch (e) {
    return failed(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export const TOOLS: readonly HostTool[] = PDF_OPERATIONS.map((op) =>
  PDF_FOLDER_OPERATION_IDS.has(op.id) ? folderTool(op, PDF_FOLDER_AGENT, (args, io) => run(op, PDF_FOLDER_AGENT, null, args, io)) : hostTool(op, PDF_AGENT, (file, args, io) => run(op, PDF_AGENT, file, args, io)),
);
