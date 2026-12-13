export const PRODUCTION: 'production';
export const PREVIEW: 'preview';
export type DeployTarget = 'production' | 'preview';
export interface Framework { id: string; dependency: string; command: string; output: string; spa: boolean }
export const FRAMEWORKS: readonly Framework[];
export interface DeclaredBuild { framework?: string; command?: string; output?: string; install?: string }
export interface BuildPlan {
    framework: string;
    needsBuild: boolean;
    install: string | null;
    command: string | null;
    output: string;
    spaFallback: boolean;
}
export function notServed(path: string): boolean;
export function detectBuild(input?: { paths?: string[]; packageJson?: any; declared?: DeclaredBuild | null }): BuildPlan;
export function deployTarget(branch: string, productionBranch: string): DeployTarget;
export const LABEL_MAX: number;
export function branchLabel(slug: string, branch: string): string | null;
export function envFiles(target?: DeployTarget | null): string[];
export const TEMPLATES_DIR: string;
export const TEMPLATE_POSTER: string;
export function isTemplateName(name: unknown): boolean;
export interface TemplateFolder { name: string; folder: string; files: string[] }
export function templatesIn(listing: Array<{ path?: string }> | null | undefined): TemplateFolder[];
