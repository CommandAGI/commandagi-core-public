import { randomBytes } from "node:crypto";

import sharp from "sharp";

export const DESKTOP_PHOTO_PICK_PROPOSAL_TTL_MS = 5 * 60 * 1_000;
export const DESKTOP_PHOTO_SELECTION_GRANT_TTL_MS = 5 * 60 * 1_000;
export const MAX_DESKTOP_PHOTO_BYTES = 512 * 1_024;
export const MAX_DESKTOP_PHOTO_DIMENSION = 2_048;
export const MAX_DESKTOP_PHOTO_SOURCE_BYTES = 64 * 1_024 * 1_024;

const MAX_SOURCE_PIXELS = 64 * 1_024 * 1_024;
const OPAQUE_ID = /^[a-z0-9-]{1,128}$/u;

export type DesktopPhotoPickerPlatform = "macos" | "windows" | "linux" | "unsupported";

export interface DesktopPhotoSelection {
  bytes: Uint8Array;
  width: number;
  height: number;
  mediaType: "image/jpeg";
}

/**
 * Deliberately path-free seam between the provider and Electron.
 *
 * The Electron adapter owns the native file dialog and consumes its selected path locally. Nothing
 * above this seam can observe a filename, path, URI, bookmark, EXIF record, or library identifier.
 */
export interface DesktopPhotoPickerBackend {
  available(): boolean;
  selectPhoto(): Promise<DesktopPhotoSelection | null>;
}

export interface DesktopPhotoPickProposalMetadata {
  id: string;
  createdAt: number;
  expiresAt: number;
}

export interface DesktopPhotoSelectionGrantMetadata {
  id: string;
  createdAt: number;
  expiresAt: number;
  width: number;
  height: number;
  sizeBytes: number;
  mediaType: "image/jpeg";
}

export interface DesktopPhotoPickerStatus {
  provider: "electron-desktop-photo-picker";
  platform: DesktopPhotoPickerPlatform;
  pickerAvailable: boolean;
  pickerBusy: boolean;
  selectionMode: "single-photo";
  grantMode: "memory-only-single-use";
  outputMediaType: "image/jpeg";
  maxPhotoBytes: number;
  maxDimension: number;
  pendingProposal: DesktopPhotoPickProposalMetadata | null;
  grant: DesktopPhotoSelectionGrantMetadata | null;
}

export interface DesktopPhotoPickerProviderOptions {
  backend: DesktopPhotoPickerBackend | null;
  platform?: DesktopPhotoPickerPlatform;
  now?: () => number;
  secureRandomBytes?: (length: number) => Uint8Array;
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  onStatusChanged?: () => void;
}

interface DesktopPhotoPickProposal extends DesktopPhotoPickProposalMetadata {}

interface DesktopPhotoGrant extends DesktopPhotoSelectionGrantMetadata {
  base64: string;
}

interface EdgeEvent {
  event: string;
  payload: Record<string, unknown>;
  observedAt?: number;
  id?: string;
}

/**
 * Owner-consented one-shot desktop photo picker.
 *
 * Remote code may stage a content-free proposal and consume the exact resulting grant once. It can
 * never open the dialog: `pickLocal` is intentionally a separate method called only by the native
 * tray click handler. Every lifecycle reset advances an epoch so a dialog completing after sign-out,
 * lock, disconnect, replacement, or disposal cannot create authority in a later owner session.
 */
export class DesktopPhotoPickerProvider {
  readonly id = "camera-photo-library";
  readonly shim = "camera/desktop-photo-picker";
  readonly events = ["photo-selected"] as const;

  private readonly backend: DesktopPhotoPickerBackend | null;
  private readonly platform: DesktopPhotoPickerPlatform;
  private readonly now: () => number;
  private readonly secureRandomBytes: (length: number) => Uint8Array;
  private readonly setTimer: (
    callback: () => void,
    delayMs: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly onStatusChanged?: () => void;
  private readonly listeners = new Set<(event: EdgeEvent) => void>();
  private proposal: DesktopPhotoPickProposal | null = null;
  private proposalTimer: ReturnType<typeof setTimeout> | null = null;
  private grant: DesktopPhotoGrant | null = null;
  private grantTimer: ReturnType<typeof setTimeout> | null = null;
  private epoch = 0;
  private activePick: object | null = null;
  private disposed = false;

  constructor(options: DesktopPhotoPickerProviderOptions) {
    this.backend = options.backend;
    this.platform = options.platform ?? desktopPhotoPickerPlatform();
    const clock = options.now ?? Date.now;
    this.now = () => {
      const value = clock();
      return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    };
    this.secureRandomBytes =
      options.secureRandomBytes ?? ((length) => new Uint8Array(randomBytes(length)));
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
    this.onStatusChanged = options.onStatusChanged;
  }

  async available(): Promise<boolean> {
    return !this.disposed && this.platform !== "unsupported" && this.safeBackendAvailable();
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.disposed) throw new Error("desktop_photo_picker_disposed");
    switch (operation) {
      case "status":
        rejectExactArguments(args, []);
        return this.status();
      case "propose-pick": {
        rejectExactArguments(args, []);
        if (!(await this.available())) throw new Error("desktop_photo_picker_unavailable");
        const proposal = this.stageProposal();
        return {
          state: "pending-user-confirmation",
          proposal: { ...proposal },
        };
      }
      case "pick":
        throw new Error("user_initiated_operation_required");
      case "read-selection":
        rejectExactArguments(args, ["grantId"]);
        return this.consumeSelection(opaqueIdentifier(args.grantId));
      default:
        throw new Error(`unsupported_desktop_photo_picker_operation:${operation}`);
    }
  }

  subscribe(emit: (event: EdgeEvent) => void): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(emit);
    return () => this.listeners.delete(emit);
  }

  status(): DesktopPhotoPickerStatus {
    return {
      provider: "electron-desktop-photo-picker",
      platform: this.platform,
      pickerAvailable:
        !this.disposed && this.platform !== "unsupported" && this.safeBackendAvailable(),
      pickerBusy: this.activePick !== null,
      selectionMode: "single-photo",
      grantMode: "memory-only-single-use",
      outputMediaType: "image/jpeg",
      maxPhotoBytes: MAX_DESKTOP_PHOTO_BYTES,
      maxDimension: MAX_DESKTOP_PHOTO_DIMENSION,
      pendingProposal: proposalMetadata(this.currentProposal()),
      grant: grantMetadata(this.currentGrant()),
    };
  }

  /**
   * Open the system dialog from a fresh native owner click.
   *
   * The proposal id is captured from the tray menu that rendered the pending request. A replacement
   * proposal therefore cannot cause an older menu item to approve a newer request by accident.
   */
  async pickLocal(proposalId: string): Promise<DesktopPhotoSelectionGrantMetadata | null> {
    if (this.disposed) throw new Error("desktop_photo_picker_disposed");
    if (!(await this.available())) throw new Error("desktop_photo_picker_unavailable");
    if (this.activePick) throw new Error("desktop_photo_picker_busy");
    const expected = opaqueIdentifier(proposalId);
    const proposal = this.currentProposal();
    if (!proposal || proposal.id !== expected) {
      throw new Error("desktop_photo_pick_proposal_missing_or_expired");
    }

    this.clearProposal(proposal.id, false);
    this.clearGrant(undefined, false);
    const operationEpoch = ++this.epoch;
    const operation = {};
    this.activePick = operation;
    this.notifyStatusChanged();

    let selection: DesktopPhotoSelection | null;
    try {
      selection = await this.backend!.selectPhoto();
    } catch {
      if (operationEpoch !== this.epoch) return null;
      throw new Error("desktop_photo_picker_failed");
    } finally {
      if (this.activePick === operation) {
        this.activePick = null;
        this.notifyStatusChanged();
      }
    }
    if (operationEpoch !== this.epoch) return null;
    if (selection === null) return null;

    const normalized = normalizeBackendSelection(selection);
    const createdAt = this.now();
    const base64 = Buffer.from(normalized.bytes).toString("base64");
    normalized.bytes.fill(0);
    // Backend selections transfer byte ownership to the provider. Erase that original allocation as
    // well when normalization had to copy it, leaving only the bounded grant string in memory.
    selection.bytes.fill(0);
    const grant: DesktopPhotoGrant = {
      id: this.mintId("photo-grant"),
      createdAt,
      expiresAt: createdAt + DESKTOP_PHOTO_SELECTION_GRANT_TTL_MS,
      width: normalized.width,
      height: normalized.height,
      sizeBytes: normalized.bytes.byteLength,
      mediaType: "image/jpeg",
      base64,
    };
    this.grant = grant;
    this.grantTimer = this.setTimer(
      () => this.clearGrant(grant.id),
      DESKTOP_PHOTO_SELECTION_GRANT_TTL_MS,
    );
    this.grantTimer.unref?.();
    const metadata = grantMetadata(grant)!;
    this.emit({
      event: "photo-selected",
      payload: { grant: metadata },
      observedAt: metadata.createdAt,
      id: `photo-selected:${metadata.id}`,
    });
    this.notifyStatusChanged();
    return metadata;
  }

  /** Invalidate every private capability and any in-flight native completion. */
  clearPrivateState(): void {
    this.epoch += 1;
    const proposalChanged = this.clearProposal(undefined, false);
    const grantChanged = this.clearGrant(undefined, false);
    if (proposalChanged || grantChanged) this.notifyStatusChanged();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPrivateState();
    this.listeners.clear();
  }

  private stageProposal(): DesktopPhotoPickProposalMetadata {
    // Replacing a proposal invalidates a picker that may still be resolving for the older request.
    this.epoch += 1;
    this.clearProposal(undefined, false);
    const createdAt = this.now();
    const proposal: DesktopPhotoPickProposal = {
      id: this.mintId("photo-pick"),
      createdAt,
      expiresAt: createdAt + DESKTOP_PHOTO_PICK_PROPOSAL_TTL_MS,
    };
    this.proposal = proposal;
    this.proposalTimer = this.setTimer(
      () => this.clearProposal(proposal.id),
      DESKTOP_PHOTO_PICK_PROPOSAL_TTL_MS,
    );
    this.proposalTimer.unref?.();
    this.notifyStatusChanged();
    return { ...proposal };
  }

  private consumeSelection(
    grantId: string,
  ): DesktopPhotoSelectionGrantMetadata & { base64: string } {
    const grant = this.currentGrant();
    if (!grant || grant.id !== grantId) {
      throw new Error("desktop_photo_selection_grant_missing_or_expired");
    }
    const result = {
      ...grantMetadata(grant)!,
      base64: grant.base64,
    };
    this.clearGrant(grant.id);
    return result;
  }

  private currentProposal(): DesktopPhotoPickProposal | null {
    if (this.proposal && this.now() >= this.proposal.expiresAt) {
      this.clearProposal(this.proposal.id);
    }
    return this.proposal;
  }

  private currentGrant(): DesktopPhotoGrant | null {
    if (this.grant && this.now() >= this.grant.expiresAt) this.clearGrant(this.grant.id);
    return this.grant;
  }

  private clearProposal(expectedId?: string, notify = true): boolean {
    if (expectedId !== undefined && this.proposal?.id !== expectedId) return false;
    const changed = this.proposal !== null || this.proposalTimer !== null;
    this.proposal = null;
    if (this.proposalTimer) this.clearTimer(this.proposalTimer);
    this.proposalTimer = null;
    if (changed && notify) this.notifyStatusChanged();
    return changed;
  }

  private clearGrant(expectedId?: string, notify = true): boolean {
    if (expectedId !== undefined && this.grant?.id !== expectedId) return false;
    const changed = this.grant !== null || this.grantTimer !== null;
    if (this.grant) this.grant.base64 = "";
    this.grant = null;
    if (this.grantTimer) this.clearTimer(this.grantTimer);
    this.grantTimer = null;
    if (changed && notify) this.notifyStatusChanged();
    return changed;
  }

  private safeBackendAvailable(): boolean {
    try {
      return this.backend?.available() === true;
    } catch {
      return false;
    }
  }

  private emit(event: EdgeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A remote subscriber cannot turn a successful foreground selection into a failed action.
      }
    }
  }

  private notifyStatusChanged(): void {
    try {
      this.onStatusChanged?.();
    } catch {
      // Tray refresh is observational and cannot mutate the provider's consent state.
    }
  }

  private mintId(prefix: "photo-pick" | "photo-grant"): string {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let bytes: Uint8Array;
      try {
        bytes = this.secureRandomBytes(16);
      } catch {
        throw new Error("desktop_photo_picker_secure_random_unavailable");
      }
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16) {
        throw new Error("desktop_photo_picker_secure_random_unavailable");
      }
      const id = `${prefix}-${[...bytes.slice(0, 16)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("")}`;
      if (id !== this.proposal?.id && id !== this.grant?.id) return id;
    }
    throw new Error("desktop_photo_picker_secure_random_unavailable");
  }
}

/**
 * HostManager reuses embedded integration hooks when desktop availability is toggled. Each
 * HostClient registration is nevertheless terminal: this bridge disposes its concrete provider and
 * rotates to a new one before a later HostClient can subscribe. No listener, epoch, proposal, grant,
 * or in-flight completion crosses that registration boundary.
 */
export class DesktopPhotoPickerSessionBridge {
  readonly id = "camera-photo-library";
  readonly shim = "camera/desktop-photo-picker";
  readonly events = ["photo-selected"] as const;

  private readonly providerOptions: DesktopPhotoPickerProviderOptions;
  private provider: DesktopPhotoPickerProvider;
  private nativeDialogBusy = false;

  constructor(options: DesktopPhotoPickerProviderOptions) {
    const sourceBackend = options.backend;
    const backend: DesktopPhotoPickerBackend | null = sourceBackend
      ? {
          available: () => sourceBackend.available(),
          selectPhoto: async () => {
            if (this.nativeDialogBusy) throw new Error("desktop_photo_picker_busy");
            this.nativeDialogBusy = true;
            this.notifyStatusChanged(options);
            try {
              return await sourceBackend.selectPhoto();
            } finally {
              this.nativeDialogBusy = false;
              this.notifyStatusChanged(options);
            }
          },
        }
      : null;
    this.providerOptions = { ...options, backend };
    this.provider = new DesktopPhotoPickerProvider(this.providerOptions);
  }

  available(): Promise<boolean> {
    return this.provider.available();
  }

  call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    return this.provider.call(operation, args);
  }

  subscribe(emit: (event: EdgeEvent) => void): () => void {
    return this.provider.subscribe(emit);
  }

  status(): DesktopPhotoPickerStatus {
    const status = this.provider.status();
    return this.nativeDialogBusy && !status.pickerBusy ? { ...status, pickerBusy: true } : status;
  }

  pickLocal(proposalId: string): Promise<DesktopPhotoSelectionGrantMetadata | null> {
    if (this.nativeDialogBusy && !this.provider.status().pickerBusy) {
      return Promise.reject(new Error("desktop_photo_picker_busy"));
    }
    return this.provider.pickLocal(proposalId);
  }

  clearPrivateState(): void {
    this.provider.clearPrivateState();
  }

  dispose(): void {
    const terminal = this.provider;
    terminal.dispose();
    this.provider = new DesktopPhotoPickerProvider(this.providerOptions);
    this.notifyStatusChanged(this.providerOptions);
  }

  private notifyStatusChanged(options: DesktopPhotoPickerProviderOptions): void {
    try {
      options.onStatusChanged?.();
    } catch {
      // Native-dialog status is observational and cannot alter the consent boundary.
    }
  }
}

/**
 * Decode, orient, bound, and re-render an image as a fresh JPEG.
 *
 * The raw intermediate contains pixels only. Every output encode starts from it rather than the
 * source container, so EXIF/GPS/XMP/ICC/comment blocks, the source filename, and provider-specific
 * identifiers cannot cross the boundary.
 */
export async function rerasterizeDesktopPhoto(source: Uint8Array): Promise<DesktopPhotoSelection> {
  if (
    !(source instanceof Uint8Array) ||
    source.byteLength === 0 ||
    source.byteLength > MAX_DESKTOP_PHOTO_SOURCE_BYTES
  ) {
    throw new Error("desktop_photo_source_size_invalid");
  }

  let raw: Buffer;
  let rawInfo: { width: number; height: number; channels: 1 | 2 | 3 | 4 };
  try {
    const decoded = await sharp(source, {
      failOn: "error",
      limitInputPixels: MAX_SOURCE_PIXELS,
      sequentialRead: true,
    })
      .rotate()
      .resize({
        width: MAX_DESKTOP_PHOTO_DIMENSION,
        height: MAX_DESKTOP_PHOTO_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    raw = decoded.data;
    rawInfo = {
      width: decoded.info.width,
      height: decoded.info.height,
      channels: decoded.info.channels,
    };
  } catch {
    throw new Error("desktop_photo_decode_failed");
  }

  if (
    rawInfo.width < 1 ||
    rawInfo.height < 1 ||
    rawInfo.width > MAX_DESKTOP_PHOTO_DIMENSION ||
    rawInfo.height > MAX_DESKTOP_PHOTO_DIMENSION ||
    rawInfo.channels < 1 ||
    rawInfo.channels > 4
  ) {
    raw.fill(0);
    throw new Error("desktop_photo_dimensions_invalid");
  }

  const dimensionCeilings = [2_048, 1_536, 1_280, 1_024, 768, 512, 384, 256, 128];
  const qualities = [86, 72, 58, 44, 32];
  try {
    for (const ceiling of dimensionCeilings) {
      for (const quality of qualities) {
        const encoded = await sharp(raw, { raw: rawInfo })
          .resize({
            width: ceiling,
            height: ceiling,
            fit: "inside",
            withoutEnlargement: true,
          })
          .jpeg({
            quality,
            chromaSubsampling: "4:2:0",
            mozjpeg: true,
          })
          .toBuffer({ resolveWithObject: true });
        if (encoded.data.byteLength > 0 && encoded.data.byteLength <= MAX_DESKTOP_PHOTO_BYTES) {
          const bytes = new Uint8Array(encoded.data);
          encoded.data.fill(0);
          return {
            bytes,
            width: encoded.info.width,
            height: encoded.info.height,
            mediaType: "image/jpeg",
          };
        }
        encoded.data.fill(0);
      }
    }
  } catch {
    throw new Error("desktop_photo_encode_failed");
  } finally {
    raw.fill(0);
  }
  throw new Error("desktop_photo_encode_failed");
}

export function desktopPhotoPickerPlatform(
  platform: NodeJS.Platform = process.platform,
): DesktopPhotoPickerPlatform {
  switch (platform) {
    case "darwin":
      return "macos";
    case "win32":
      return "windows";
    case "linux":
      return "linux";
    default:
      return "unsupported";
  }
}

function normalizeBackendSelection(value: DesktopPhotoSelection): DesktopPhotoSelection {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("desktop_photo_selection_invalid");
  }
  rejectExactArguments(value as unknown as Record<string, unknown>, [
    "bytes",
    "width",
    "height",
    "mediaType",
  ]);
  if (value.mediaType !== "image/jpeg") {
    throw new Error("desktop_photo_selection_media_type_invalid");
  }
  if (
    !Number.isSafeInteger(value.width) ||
    value.width < 1 ||
    value.width > MAX_DESKTOP_PHOTO_DIMENSION
  ) {
    throw new Error("desktop_photo_selection_width_invalid");
  }
  if (
    !Number.isSafeInteger(value.height) ||
    value.height < 1 ||
    value.height > MAX_DESKTOP_PHOTO_DIMENSION
  ) {
    throw new Error("desktop_photo_selection_height_invalid");
  }
  if (
    !(value.bytes instanceof Uint8Array) ||
    value.bytes.byteLength < 4 ||
    value.bytes.byteLength > MAX_DESKTOP_PHOTO_BYTES ||
    value.bytes[0] !== 0xff ||
    value.bytes[1] !== 0xd8 ||
    value.bytes[value.bytes.byteLength - 2] !== 0xff ||
    value.bytes[value.bytes.byteLength - 1] !== 0xd9
  ) {
    throw new Error("desktop_photo_selection_content_invalid");
  }
  return {
    bytes: new Uint8Array(value.bytes),
    width: value.width,
    height: value.height,
    mediaType: "image/jpeg",
  };
}

function proposalMetadata(
  proposal: DesktopPhotoPickProposal | null,
): DesktopPhotoPickProposalMetadata | null {
  return proposal
    ? {
        id: proposal.id,
        createdAt: proposal.createdAt,
        expiresAt: proposal.expiresAt,
      }
    : null;
}

function grantMetadata(grant: DesktopPhotoGrant | null): DesktopPhotoSelectionGrantMetadata | null {
  return grant
    ? {
        id: grant.id,
        createdAt: grant.createdAt,
        expiresAt: grant.expiresAt,
        width: grant.width,
        height: grant.height,
        sizeBytes: grant.sizeBytes,
        mediaType: grant.mediaType,
      }
    : null;
}

function opaqueIdentifier(value: unknown): string {
  if (typeof value !== "string" || !OPAQUE_ID.test(value)) {
    throw new Error("desktop_photo_picker_identifier_invalid");
  }
  return value;
}

function rejectExactArguments(args: Record<string, unknown>, allowed: readonly string[]): void {
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).some((key) => !allowed.includes(key))
  ) {
    throw new Error("desktop_photo_picker_payload_unsupported");
  }
}
