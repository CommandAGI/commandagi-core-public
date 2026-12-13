/**
 * Credential + endpoint storage. The API key (a `cagi_…` key or OAuth access token) lives in the
 * embodiment keychain via expo-secure-store; the base URL is a plain preference.
 *
 * OAuth uses two distinct origins: the **API** host (token exchange, `api.commandagi.com`) and the
 * **WEB** host (the in-browser authorize page, `app.commandagi.com`). They are stored independently so a
 * dev can repoint either at the dev stack without coupling them.
 *
 * The **WORKBENCH** host is what the home WebView shows (the CommandAGI workbench, served statically); it is
 * independent of the web host because the sign-in page and the workbench are separate deployments.
 *
 * The **STATUS** host (`status.commandagi.com`) is a third, stored the same way and for a stronger
 * version of the same reason: it is a separate deployment on purpose, so that it stays up when the
 * product it reports on does not. Deriving it from the web host would re-couple exactly what the
 * separation exists to break.
 */
import * as SecureStore from "expo-secure-store";

const KEY_API = "commandagi.apiKey";
const KEY_REFRESH = "commandagi.refreshToken";
const KEY_BASE = "commandagi.baseUrl";
const KEY_WEB = "commandagi.webUrl";
const KEY_STATUS = "commandagi.statusUrl";
const KEY_WORKBENCH = "commandagi.workbenchUrl";

export const DEFAULT_BASE_URL = "https://api.commandagi.com";
export const DEFAULT_WEB_URL = "https://app.commandagi.com";
export const DEFAULT_STATUS_URL = "https://status.commandagi.com";
/** The hosted workbench the home WebView loads (deployments/platform/cloudflare/workbench-web). app.config.ts puts
 *  `COMMANDAGI_WORKBENCH_URL` (or this) into `expo.extra.workbenchUrl`; a URL saved in Settings wins over both. */
export const DEFAULT_WORKBENCH_URL = "https://app.commandagi.com";

export async function getApiKey(): Promise<string | null> {
  return SecureStore.getItemAsync(KEY_API);
}

export async function setApiKey(key: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_API, key);
}

export async function clearApiKey(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_API);
}

/** The OAuth refresh token (`cagirefresh_…`), kept in the keychain alongside the access token. */
export async function getRefreshToken(): Promise<string | null> {
  return SecureStore.getItemAsync(KEY_REFRESH);
}

export async function setRefreshToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_REFRESH, token);
}

export async function clearRefreshToken(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_REFRESH);
}

export async function getBaseUrl(): Promise<string> {
  return (await SecureStore.getItemAsync(KEY_BASE)) ?? DEFAULT_BASE_URL;
}

export async function setBaseUrl(url: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_BASE, url);
}

export async function getWebUrl(): Promise<string> {
  return (await SecureStore.getItemAsync(KEY_WEB)) ?? DEFAULT_WEB_URL;
}

export async function setWebUrl(url: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_WEB, url);
}

/** The public status page this phone links out to (Settings → About → Service status). */
export async function getStatusUrl(): Promise<string> {
  return (await SecureStore.getItemAsync(KEY_STATUS)) ?? DEFAULT_STATUS_URL;
}

export async function setStatusUrl(url: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_STATUS, url);
}

/** The workbench the home WebView loads: the Settings override, else the build's `extra.workbenchUrl`, else the default. */
export async function getWorkbenchUrl(configured?: string | null): Promise<string> {
  return (await SecureStore.getItemAsync(KEY_WORKBENCH)) ?? (configured || DEFAULT_WORKBENCH_URL);
}

export async function setWorkbenchUrl(url: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_WORKBENCH, url);
}

/** Clear every stored credential — used by "Sign out". Endpoints (base/web/status/workbench) are preferences, kept. */
export async function clearSession(): Promise<void> {
  await Promise.all([clearApiKey(), clearRefreshToken()]);
}
