/**
 * Encrypted token store. The OAuth access token IS the API key fed to HostManager, so it must not
 * sit in plaintext config. We persist it (plus the refresh token + expiry) to `tokens.enc` under
 * `app.getPath('userData')`, encrypted with Electron `safeStorage` (OS keychain / DPAPI / libsecret).
 *
 * WHY a separate file from host.json: host.json is the host daemon's plaintext config (shared with
 * the headless CLI); credentials belong in an OS-encrypted blob the renderer can never read.
 *
 * Fallback: if `safeStorage.isEncryptionAvailable()` is false (e.g. headless Linux with no keyring),
 * we write plaintext JSON and log a one-time warning — the app still works, but at reduced at-rest
 * security. Encrypted blobs are tagged "enc:" so we can tell the two formats apart on read.
 */
import { safeStorage } from "electron";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface StoredTokens {
  /** `cagi_…` access token — used as the HostManager API key. */
  accessToken: string;
  /** `cagirefresh_…` token — used to mint a new access token on expiry. */
  refreshToken?: string;
  /** Absolute epoch-ms the access token expires (from `expires_in`). */
  expiresAt?: number;
  scope?: string;
}

const PLAINTEXT_PREFIX = "plain:";
const ENCRYPTED_PREFIX = "enc:";

export class TokenStore {
  private filePath: string;
  private warnedPlaintext = false;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  load(): StoredTokens | null {
    let raw: Buffer;
    try {
      raw = readFileSync(this.filePath);
    } catch {
      return null; // first run / never signed in
    }
    try {
      const text = raw.toString("utf8");
      if (text.startsWith(ENCRYPTED_PREFIX)) {
        if (!safeStorage.isEncryptionAvailable()) return null; // keyring went away — force re-auth
        const cipher = Buffer.from(text.slice(ENCRYPTED_PREFIX.length), "base64");
        return JSON.parse(safeStorage.decryptString(cipher)) as StoredTokens;
      }
      if (text.startsWith(PLAINTEXT_PREFIX)) {
        return JSON.parse(text.slice(PLAINTEXT_PREFIX.length)) as StoredTokens;
      }
      return null;
    } catch {
      return null; // corrupt / unreadable — treat as signed out
    }
  }

  save(tokens: StoredTokens): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const json = JSON.stringify(tokens);
    if (safeStorage.isEncryptionAvailable()) {
      const cipher = safeStorage.encryptString(json);
      writeFileSync(this.filePath, ENCRYPTED_PREFIX + cipher.toString("base64"), {
        mode: 0o600,
      });
      return;
    }
    if (!this.warnedPlaintext) {
      this.warnedPlaintext = true;
      // eslint-disable-next-line no-console
      console.warn(
        "[token-store] safeStorage encryption unavailable (no OS keyring?) — persisting tokens in PLAINTEXT.",
      );
    }
    writeFileSync(this.filePath, PLAINTEXT_PREFIX + json, { mode: 0o600 });
  }

  clear(): void {
    try {
      rmSync(this.filePath, { force: true });
    } catch {
      /* nothing to remove */
    }
  }
}
