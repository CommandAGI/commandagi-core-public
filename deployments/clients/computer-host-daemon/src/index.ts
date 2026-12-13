export { HostManager, type HostState } from "./host.js";
export { DesktopComputer, type DesktopComputerOptions, type ComputerLink } from "./computer.js";
export {
  DesktopAudioSource,
  AudioCliBackend,
  type AudioCaptureOptions,
} from "./adapters/audio-capture.js";
export { DesktopDepthSource, type DepthCaptureOptions } from "./adapters/depth-capture.js";
export {
  DesktopForceSource,
  coerceForceSample,
  type ForceCaptureOptions,
} from "./adapters/force-capture.js";
export {
  NativeSensorBridge,
  NativeSensorBackend,
  parseHelperSpec,
  type SensorBackend,
  type SensorKind,
  type BackendSample,
  type NativeBridgeOptions,
} from "./native/bridge.js";
export {
  MockPrinter,
  WorldMachine,
  buildPrinter,
  type HostPrinterDecl,
  type MockPrinterOptions,
  type WorldMachineOptions,
  type GrblTool,
  type SmoothieTool,
  type PrusaLinkLine,
} from "./printer.js";
export {
  submitPrintBounty,
  runPrintJobForBounty,
  type PrintDelivery,
  type SubmitPrintBountyOptions,
  type RunPrintJobOptions,
} from "./printjob.js";
export { startControlServer } from "./control-server.js";
export {
  loadConfig,
  saveConfig,
  configPath,
  DEFAULT_MOUNT_ID,
  type HostConfig,
  type NamedMountDecl,
} from "./config.js";
export { SystemTerminals, tmuxKey, rawKey } from "./terminals.js";
export {
  ExtensionBridge,
  ExtensionTabProvider,
  ExtensionUserNotificationsProvider,
  defaultSocketPath,
} from "./extension/bridge.js";
export {
  registerNativeHost,
  buildManifest,
  writeLauncher,
  NATIVE_HOST_NAME,
  type RegisterOptions,
  type RegisterReport,
} from "./extension/install.js";
export { encodeFrame, FrameDecoder, MAX_OUT_BYTES } from "./extension/framing.js";
export {
  DesktopClipboardProvider,
  desktopClipboardPlatform,
  normalizeDesktopClipboardText,
  DESKTOP_CLIPBOARD_GRANT_TTL_MS,
  MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
  MAX_DESKTOP_CLIPBOARD_UTF8_BYTES,
  type DesktopClipboardBackend,
  type DesktopClipboardGrantMetadata,
  type DesktopClipboardPlatform,
  type DesktopClipboardPolicy,
  type DesktopClipboardProviderOptions,
  type DesktopClipboardStatus,
} from "./edge/desktop-clipboard.js";
export {
  UserNotificationsProvider,
  normalizeUserNotificationText,
  MAX_USER_NOTIFICATION_TITLE_CODE_POINTS,
  MAX_USER_NOTIFICATION_TITLE_UTF8_BYTES,
  MAX_USER_NOTIFICATION_BODY_CODE_POINTS,
  MAX_USER_NOTIFICATION_UTF8_BYTES,
  MAX_ACTIVE_USER_NOTIFICATIONS,
  USER_NOTIFICATION_MINUTE_LIMIT,
  USER_NOTIFICATION_HOUR_LIMIT,
  type UserNotificationBackend,
  type UserNotificationBackendHandlers,
  type UserNotificationBackendInput,
  type UserNotificationHandle,
  type UserNotificationMetadata,
  type UserNotificationPolicy,
  type UserNotificationPreviewMode,
  type UserNotificationsProviderOptions,
  type UserNotificationsStatus,
} from "./edge/user-notifications.js";
