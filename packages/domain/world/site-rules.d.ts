export interface RedirectRules { rules: { from: string; to: string; status: number }[]; errors: string[] }
export interface HeaderRules { rules: { pattern: string; set: [string, string][]; remove: string[] }[]; errors: string[] }
export function parseRedirects(text: string): RedirectRules;
export function parseHeaders(text: string): HeaderRules;
export function redirectFor(redirects: RedirectRules, pathname: string, search?: string): { location: string; status: number } | null;
export function applyHeaders(headers: HeaderRules, pathname: string, target: Headers): Headers;
