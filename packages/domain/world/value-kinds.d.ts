/** Canonical registry of CommandAGI value kinds (including `commandagi.process`) and fast module manifest extractor. */
export type ThumbnailMode = "plain" | "browser" | "solids" | "none";

export interface ValueKindDefinition {
  readonly kind: string;
  readonly label: string;
  readonly ontologyFormat?: string;
  readonly previewId: string | null;
  readonly defaultSurface: string | null;
  readonly surfaces: readonly string[];
  readonly thumbnailMode: ThumbnailMode;
  readonly jsxRoots: readonly string[];
  readonly sdkImports: readonly string[];
  readonly legacySuffixes: readonly string[];
  readonly legacyNames: readonly string[];
  readonly builders?: readonly string[];
  readonly mimePrefixes?: readonly string[];
  readonly mimes?: readonly string[];
  readonly plain?: boolean;
}

export interface ExportDescriptor {
  readonly kind: string | null;
  readonly name: string;
}

export interface DependencyImport {
  readonly target: string;
  readonly symbols: readonly string[];
  readonly via: "import" | "jsx";
}

export interface ModuleManifest {
  readonly filePath: string;
  readonly language: string | null;
  readonly isCodeFile: boolean;
  readonly isCodeAsData: boolean;
  readonly defaultKind: string | null;
  readonly exports: Record<string, ExportDescriptor>;
  readonly deps: readonly string[];
  readonly depImports: readonly DependencyImport[];
  readonly sourceHash: string;
}

export interface CodeClassification {
  readonly filePath: string;
  readonly language: string | null;
  readonly isCodeAsData: boolean;
  readonly defaultKind: string | null;
  readonly valueKind: ValueKindDefinition | null;
  readonly exports: Record<string, ExportDescriptor>;
  readonly deps: readonly string[];
  readonly sourceHash: string;
}

export declare const VALUE_KINDS: readonly ValueKindDefinition[];
export declare const VALUE_KIND_BY_ID: Map<string, ValueKindDefinition>;
export declare function valueKindById(kind: string | null | undefined): ValueKindDefinition | null;
export declare function valueKindByOntologyFormat(format: string | null | undefined): ValueKindDefinition | null;
export declare function codeFileLanguage(filePath: string): string | null;
export declare function isCodeFilePath(filePath: string): boolean;
export declare function valueKindForLegacyPath(filePath: string): ValueKindDefinition | null;
export declare function valueKindForPlainFile(filePath: string, mime?: string): ValueKindDefinition | null;
export declare function fastSourceHash(input: string): string;
export declare function resolveDependencyPath(filePath: string, spec: string): string | null;
export declare function classifyCodeModule(source: string | null | undefined, filePath?: string, evalGraph?: Record<string, unknown> | null): CodeClassification;
export declare function extractModuleManifest(
  source: string | null | undefined,
  filePath?: string,
  evalGraph?: Record<string, unknown> | null,
  opts?: { mime?: string },
): ModuleManifest;
