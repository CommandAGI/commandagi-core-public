/**
 * The coordination contract editor: one `.rfc.tsx` or `.case.tsx` file in a workbench pane (apps.json → bundled
 * `contract`), arranged like any other editor — split, moved, its panels docked wherever the person puts them. The file
 * is code (./code-source.ts): it runs in the sandbox and declares the draft.
 *
 *   a draft      the code IS the draft (an RFC being written, a filing being written): each edit is written into the
 *                code as it is made; Submit sends it to the contract and, once the contract accepts it, the id it
 *                gives is written as the root's `id` attribute (`<Rfc id="rfc_…">`), keeping the draft.
 *   an id        the RFC or case itself, read live from the contract each time it is opened: its clocks, the
 *                response or evidence the person may still give, and after the fact the tally, the interpretation
 *                of their response, the judgments and every determination round by round. Nothing the contract
 *                decides is ever written into the file (docs/formats.md § RFCs and cases).
 *
 * Panels (FocusFrame → the shell's docks): first what needs the person's voice (./NeedsPanel.tsx), then the RFCs and
 * the person's cases on the left (picking one opens it — in
 * this file while it is an untouched draft, else in a new file beside it); the person's voice, their contract inbox
 * (notices), credit (mandates, facilities, bonds), the law, the engine and the kernel on the right. The menu makes a new `.rfc.tsx` or `.case.tsx` beside this
 * one.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { FocusFrame } from "@commandagi/appkit-ui/frame";
import { CodeSourceBanners, LoadingScreen, refusalWords } from "@commandagi/appkit-ui";
import { Inspector, InspectorEmpty } from "@commandagi/appkit-ui/studio/creative";
import { useCodeSession, useCodeWatch } from "@commandagi/appkit-ui/codeSession";
import type { ProtectedInterest } from "@commandagi/primitives/contract";
import { useTranslations } from "./intl";
import {
  fileCase,
  listMyCases,
  listRfcs,
  loadAwaiting,
  loadCase,
  loadMe,
  loadOverview,
  loadRfc,
  openRfc,
  type Awaiting,
  type CaseDetail,
  type CaseRow,
  type ContractOverview,
  type Me,
  type Refusal,
  type RfcDetail,
  type RfcRow,
} from "./api";
import {
  blankCaseDraft,
  blankRfcDraft,
  caseRequest,
  isBlankDraft,
  kindOfName,
  optionSlug,
  readBundles,
  rfcRequest,
  type CaseDraft,
  type ContractFile,
  type FileKind,
  type RfcDraft,
} from "./files";
import { money } from "./fmt";
import { CaseForm } from "./CaseForm";
import { CaseView } from "./CaseView";
import { CaseListPanel, EnginePanel, KernelPanel, LawPanel, NoticesPanel, RfcListPanel, VoicePanel } from "./Overview";
import { AnonymityPanel } from "./AnonymityPanel";
import { NeedsPanel, needsCount } from "./NeedsPanel";
import { CreditPanel } from "./Credit";
import { RfcForm } from "./RfcForm";
import { RfcView } from "./RfcView";
import type { FolderFiles } from "./StreamAttach";
import { runInWorker } from "@commandagi/document/code";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import { CODE_CONTRACT, contractMeaning, contractOf, fileOf, lockedFields, writeBackContract, type CodeContract, type DeclaredContract } from "./code-source";

type Surface = EditorSurfaceProps & { untitled?: boolean };

/** The record a pane's starting view names (`{ record: { kind, id } }`), or null. */
function recordOf(view: unknown): ContractFile | null {
  const r = (view as { record?: { kind?: unknown; id?: unknown } } | null)?.record;
  if (!r || typeof r.id !== "string" || !r.id) return null;
  return r.kind === "case" ? { kind: "case", id: r.id } : r.kind === "rfc" ? { kind: "rfc", id: r.id } : null;
}
const CODE_TYPE = "text/plain";

export default function ContractEditor(props: Surface) {
  return <ContractSurface key={props.url} surface={props} />;
}

type RightTab = "voice" | "notices" | "credit" | "law" | "engine" | "kernel";

function ContractSurface({ surface }: { surface: Surface }) {
  const t = useTranslations("app.contract.editor");
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const canEdit = surface.canEdit !== false;

  const [file, setFile] = useState<ContractFile | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [pending, setPending] = useState(false);
  const [refusals, setRefusals] = useState<Refusal[]>([]);

  const [overview, setOverview] = useState<ContractOverview | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [awaiting, setAwaiting] = useState<Awaiting | null>(null);
  const [awaitingLoaded, setAwaitingLoaded] = useState(false);
  const [rfcs, setRfcs] = useState<RfcRow[]>([]);
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [rfc, setRfc] = useState<RfcDetail | null>(null);
  const [kase, setKase] = useState<CaseDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [right, setRight] = useState<RightTab>("voice");
  // The document's folder, by paths from it: proof bundles for stream evidence are picked and read here.
  const files = useMemo<FolderFiles>(
    () => ({
      list: async () => (surfaceRef.current.listFiles ? (await surfaceRef.current.listFiles("project")).map((m) => m.id) : []),
      read: (ref) => surfaceRef.current.readSibling(ref),
    }),
    [],
  );

  // The file runs in the sandbox and declares the draft; each edit is written back into the code as it is made, and the
  // code runs again, in the one session loop (`useCodeSession`). What it declared is null for an empty file.
  const codeKind = kindOfName(surface.fileName) ?? "rfc";
  const codeName = surface.fileName.split("/").pop()!.replace(CODE_CONTRACT, "");
  const codeLanguage = sourceLanguage(surface.fileName) ?? "tsx";
  const blankContract = (): CodeContract => ({ kind: codeKind, id: null, draft: codeKind === "rfc" ? blankRfcDraft() : blankCaseDraft() });
  /** The contract the form shows now, as code: what the session compares an edit and a run with. */
  const codeShown = useRef<CodeContract | null>(null);
  const [codeOpened, setCodeOpened] = useState(false);
  const codeDoc = useCodeSession<CodeContract, DeclaredContract | null>({
    enabled: true,
    fileName: surface.fileName,
    read: (path) => surfaceRef.current.readSibling(path),
    write: (_path, text) => surfaceRef.current.onSave(text, "text/plain"),
    watchFile: surface.watchFile,
    /** Run the code: what it declares, or why it declares nothing this editor opens. */
    run: async (text) => {
      if (!text.trim()) return null;
      const ran = await runInWorker({ path: surface.fileName, source: text, inputs: {} }), out = ran.document;
      if (out?.format !== codeKind) throw new Error(t("codeKind", { kind: out?.format ?? "graph" }));
      return { format: codeKind, document: out.document, sources: out.sources, map: ran.graph.meta?.sourceMap };
    },
    view: (declared) => (declared ? contractOf(declared) : blankContract()),
    writeBack: (text, before, after) => writeBackContract(text, before, after, codeName, { language: codeLanguage }),
    same: (a, b) => contractMeaning(a) === contractMeaning(b),
    shown: () => codeShown.current,
    show: (doc) => {
      codeShown.current = doc;
      setFile(fileOf(doc));
    },
  });
  useCodeWatch(codeDoc.session, codeOpened);
  // The fields the code computes, and the fields of a part it runs more than once, for the draft shown now: the form
  // shows them read-only and says where (an edit of either is refused, so typing there writes nothing).
  const locked = useMemo(() => {
    const now = codeDoc.session?.current();
    const fields = now ? lockedFields(now.text, now.declared, { language: codeLanguage }) : new Map<string, never>();
    return (path: string) => {
      const c = fields.get(path);
      if (!c) return null;
      return c.kind === "computed" ? t("computed", { expr: c.expr, line: c.line }) : refusalWords({ key: "loop", values: { what: c.what, tag: c.tag, line: c.line, times: c.times } });
    };
    // The form shows a new draft when the file runs again (`file`): that is when what the code computes may change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, codeDoc.session]);
  /** Write `next` into the code (true once written and run again, false when refused). */
  const writeCode = useCallback(
    async (next: CodeContract): Promise<boolean> => {
      if (codeDoc.refusal(next)) {
        if (codeShown.current) setFile(fileOf(codeShown.current));
        return false;
      }
      codeShown.current = next;
      codeDoc.edited(next);
      await codeDoc.settled();
      return true;
    },
    [codeDoc],
  );

  // The file: a draft or the id it names.
  useEffect(() => {
    let active = true;
    // A deep link (`/app/contract?rfc=<id>`, docs/vibegov.md) opens an untitled document on that record: shown, not
    // written, so following a link leaves no file behind.
    const linked = surface.untitled ? recordOf((surface as { view?: unknown }).view) : null;
    const opened: Promise<ContractFile> = codeDoc.open().then((c) => {
      codeShown.current = c;
      setCodeOpened(true);
      return linked ?? fileOf(c);
    });
    void opened
      .then((f) => active && setFile(f))
      .catch((e) => active && setOpenError(e instanceof Error ? e.message : String(e)));
    return () => {
      active = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surface.url]);

  // The contract around it: what it is, who the person is to it, what there is to open.
  const refreshContract = useCallback(() => {
    void Promise.all([loadOverview(), loadMe(), listRfcs(), listMyCases(), loadAwaiting()]).then(([o, m, r, c, a]) => {
      setOverview(o);
      setMe(m);
      setRfcs(r);
      setCases(c);
      setAwaiting(a);
      setAwaitingLoaded(true);
    });
  }, []);
  useEffect(refreshContract, [refreshContract]);

  // The record the file names, live.
  const fileId = file && "id" in file ? file.id : null;
  const refreshRecord = useCallback(() => {
    if (!file || !("id" in file)) return;
    setMissing(false);
    if (file.kind === "rfc") void loadRfc(file.id).then((d) => (d ? setRfc(d) : setMissing(true)));
    else void loadCase(file.id).then((d) => (d ? setKase(d) : setMissing(true)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.kind, fileId]);
  useEffect(refreshRecord, [refreshRecord]);
  const refresh = useCallback(() => {
    refreshContract();
    refreshRecord();
  }, [refreshContract, refreshRecord]);

  // A submitted RFC or case keeps its draft: the id is written as the root's `id` attribute.
  const write = useCallback(async (next: ContractFile) => {
    setSaveState("saving");
    const draft = file && "draft" in file ? file.draft : (codeShown.current?.draft ?? null);
    if (!draft) return false;
    const ok = await writeCode({ kind: next.kind, id: "id" in next ? next.id : null, draft: "draft" in next ? next.draft : draft });
    setSaveState(ok ? "saved" : "idle");
    return ok;
  }, [file, writeCode]);

  const onDraft = (draft: RfcDraft | CaseDraft) => {
    if (!file || "id" in file) return;
    setFile(file.kind === "rfc" ? { kind: "rfc", draft: draft as RfcDraft } : { kind: "case", draft: draft as CaseDraft });
    // Each edit is written as it is made: there is nothing to save.
    if (canEdit) void writeCode({ kind: file.kind, id: null, draft });
  };

  // Submit: the contract decides; only what it accepted rewrites the file.
  const submit = async () => {
    if (!file || "id" in file) return;
    setPending(true);
    setRefusals([]);
    try {
      let result: { ok: true; id: string } | { ok: false; refusals: Refusal[] };
      if (file.kind === "rfc") {
        const req = rfcRequest(file.draft, Date.now());
        result = "refusal" in req ? { ok: false, refusals: [{ code: req.refusal }] } : await openRfc(req.request);
      } else {
        const read = await readBundles(file.draft.media, files.read);
        result = "refusal" in read ? { ok: false, refusals: [read.refusal] } : await fileCase(caseRequest(file.draft, Date.now(), read.bundles));
      }
      if (!result.ok) {
        setRefusals(result.refusals);
        return;
      }
      const next: ContractFile = file.kind === "rfc" ? { kind: "rfc", id: result.id } : { kind: "case", id: result.id };
      setFile(next);
      await write(next);
      refreshContract();
    } finally {
      setPending(false);
    }
  };

  // Open an existing RFC or case: here while this file is an untouched draft of that kind, else in a new file.
  const openRecord = async (kind: FileKind, id: string, title: string) => {
    const next: ContractFile = kind === "rfc" ? { kind: "rfc", id } : { kind: "case", id };
    if (file && file.kind === kind && isBlankDraft(file) && canEdit) {
      setFile(next);
      await write(next);
      return;
    }
    await newFile(kind, id, optionSlug(title, 0));
  };

  /**
   * A new file beside this one, in this one's language: an empty one (a blank draft), or one that names an existing
   * RFC or case by its id.
   */
  const newFile = async (kind: FileKind, id?: string, stem = "untitled") => {
    const s = surfaceRef.current;
    let text = "";
    if (id) {
      const written = writeBackContract("", null, { kind, id, draft: {} as CodeContract["draft"] }, stem, { language: codeLanguage });
      if (written.kind !== "ok") return;
      text = written.text;
    }
    const made = await s.onExportFile?.(text, `${stem}.${kind}.${codeLanguage}`, CODE_TYPE);
    if (made) s.onOpenPart?.(made.id);
  };

  const leftPanels = useMemo(
    () => [
      {
        id: "contract-needs",
        label: needsCount(awaiting) ? t("panelNeedsCount", { count: needsCount(awaiting) }) : t("panelNeeds"),
        icon: "flag",
        content: (
          <div className="px-3 py-2">
            <NeedsPanel awaiting={awaiting} loaded={awaitingLoaded} onOpen={(kind, id, title) => void openRecord(kind, id, title)} onSeen={refreshContract} />
          </div>
        ),
      },
      { id: "contract-rfcs", label: t("panelRfcs"), icon: "scroll", content: <div className="px-3 py-2"><RfcListPanel rfcs={rfcs} onPick={(r) => void openRecord("rfc", r.id, r.title)} /></div> },
      { id: "contract-cases", label: t("panelCases"), icon: "briefcase", content: <div className="px-3 py-2"><CaseListPanel cases={cases} me={me?.entity ?? null} onPick={(c) => void openRecord("case", c.id, `case-${c.id.slice(0, 8)}`)} /></div> },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rfcs, cases, me, awaiting, awaitingLoaded, file, canEdit, t],
  );

  const rightTabs: { id: RightTab; label: string }[] = [
    { id: "voice", label: t("panelVoice") },
    { id: "notices", label: me?.unreadNotices ? t("panelNoticesUnread", { count: me.unreadNotices }) : t("panelNotices") },
    { id: "credit", label: t("panelCredit") },
    { id: "law", label: t("panelLaw") },
    { id: "engine", label: t("panelEngine") },
    { id: "kernel", label: t("panelKernel") },
  ];
  const rightContent = (
    <Inspector label={rightTabs.find((x) => x.id === right)?.label}>
      {right === "voice" ? (
        <>
          <VoicePanel me={me} />
          <AnonymityPanel me={me} />
        </>
      ) : null}
      {right === "notices" ? <NoticesPanel /> : null}
      {right === "credit" ? <CreditPanel me={me?.entity ?? null} /> : null}
      {right === "law" ? (overview ? <LawPanel law={overview.law} /> : <Unavailable />) : null}
      {right === "engine" ? (overview ? <EnginePanel engine={overview.engine} hash={overview.engineHash} /> : <Unavailable />) : null}
      {right === "kernel" ? (overview ? <KernelPanel kernel={overview.kernel} /> : <Unavailable />) : null}
    </Inspector>
  );

  const menu = [
    { label: t("newRfc"), onSelect: () => void newFile("rfc") },
    { label: t("newCase"), onSelect: () => void newFile("case") },
    { label: t("refresh"), onSelect: refresh },
  ];

  const isDraft = !!file && !("id" in file);
  const body = openError ? (
    <p role="alert" className="text-bad text-sm">{t("openFailed", { error: openError })}</p>
  ) : !file ? (
    <LoadingScreen />
  ) : "id" in file ? (
    missing ? (
      <p className="text-text-soft text-sm">{t("notFound", { id: file.id })}</p>
    ) : file.kind === "rfc" ? (
      rfc ? <RfcView data={rfc} onChanged={refresh} /> : <LoadingScreen />
    ) : kase ? (
      <CaseView data={kase} onChanged={refresh} files={files} />
    ) : (
      <LoadingScreen />
    )
  ) : file.kind === "rfc" ? (
    <>
      <h1 className="text-text-strong mb-1 text-lg font-medium">{t("draftRfcTitle")}</h1>
      <p className="text-muted mb-4 text-xs">{t("codeNote")}</p>
      <RfcForm
        draft={file.draft}
        onChange={onDraft}
        onSubmit={() => void submit()}
        pending={pending}
        refusals={refusals}
        dutyIds={overview?.law.duties.map((d) => d.id) ?? []}
        interests={(overview?.kernel.interests ?? []) as ProtectedInterest[]}
        depositLabel={overview ? money(overview.law.parameters.rfcDepositCents) : null}
        readOnly={!canEdit}
        locked={locked}
      />
    </>
  ) : (
    <>
      <h1 className="text-text-strong mb-1 text-lg font-medium">{t("draftCaseTitle")}</h1>
      <p className="text-muted mb-4 text-xs">{t("codeNote")}</p>
      <CaseForm
        draft={file.draft}
        onChange={onDraft}
        onSubmit={() => void submit()}
        pending={pending}
        refusals={refusals}
        duties={overview?.law.duties.map((d) => ({ id: d.id, title: d.title, criminal: d.criminal })) ?? []}
        articles={overview?.kernel.articles.map((a) => ({ id: a.id, title: a.title })) ?? []}
        interests={(overview?.kernel.interests ?? []) as ProtectedInterest[]}
        limits={overview ? { penaltyMultiplePermille: overview.law.parameters.penaltyMultiplePermille, exclusionMaxMs: overview.law.parameters.exclusionMaxMs } : null}
        readOnly={!canEdit}
        files={files}
        locked={locked}
      />
    </>
  );

  return (
    <FocusFrame
      fileName={surface.fileName}
      kind={file?.kind === "case" ? t("kindCase") : t("kindRfc")}
      onExit={surface.onClose}
      saveState={isDraft ? saveState : undefined}
      menu={menu}
      leftPanels={leftPanels}
      right={rightContent}
      rightTabs={rightTabs}
      rightActiveTab={right}
      onRightTabChange={(id) => setRight(id as RightTab)}
    >
      <div className="h-full overflow-auto">
        <div className="mx-auto max-w-3xl px-4 py-6">
          <div className="mb-3">
            <CodeSourceBanners
              file={surface.fileName}
              problem={codeDoc.problem}
              problemKind={codeDoc.problemKind}
              blocked={codeDoc.blocked}
              onOpen={surface.onOpenPart ? () => surface.onOpenPart?.(surface.fileName, "code") : undefined}
              onDismissProblem={codeDoc.dismissProblem}
              onDismissBlocked={codeDoc.dismissBlocked}
            />
          </div>
          {body}
        </div>
      </div>
    </FocusFrame>
  );
}

function Unavailable() {
  const t = useTranslations("app.contract.editor");
  return <InspectorEmpty>{t("unavailable")}</InspectorEmpty>;
}
