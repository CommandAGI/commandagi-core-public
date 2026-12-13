import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import { MAX_BYTES, safeName, type BridgeReply, type OpenRequest, type SaveRequest } from "./bridge";

/** This app's cache folder for files handed to the share sheet. */
const SHARE_DIR = `${FileSystem.cacheDirectory ?? ""}commandagi-share/`;

/**
 * Save: write the bytes to this app's cache, then hand them to the OS share sheet (Files, Drive, AirDrop...).
 * The previous share's copy is removed first rather than right after the sheet: on Android the receiving app may
 * still be reading it when shareAsync resolves.
 */
export async function save(request: SaveRequest): Promise<BridgeReply> {
  if (!FileSystem.cacheDirectory) throw Error("no cache folder on this device");
  if (!(await Sharing.isAvailableAsync())) throw Error("sharing is not available on this device");
  await FileSystem.deleteAsync(SHARE_DIR, { idempotent: true });
  await FileSystem.makeDirectoryAsync(SHARE_DIR, { intermediates: true });
  const uri = SHARE_DIR + request.name;
  await FileSystem.writeAsStringAsync(uri, request.base64, { encoding: FileSystem.EncodingType.Base64 });
  await Sharing.shareAsync(uri, { mimeType: request.mime, dialogTitle: `save ${request.name}` });
  // The sheet closed; neither platform reliably says whether the person saved or dismissed it, so do not claim either.
  return { id: request.id, type: "save", ok: true, completion: "unknown" };
}

/** Open: the OS document picker; the chosen file comes back to the page as base64. */
export async function open(request: OpenRequest): Promise<BridgeReply> {
  const result = await DocumentPicker.getDocumentAsync({
    type: request.accept?.length ? request.accept : "*/*",
    copyToCacheDirectory: true,
    multiple: false,
  });
  const asset = result.canceled ? undefined : result.assets?.[0];
  if (!asset) return { id: request.id, type: "open", ok: true, canceled: true };
  try {
    const info = await FileSystem.getInfoAsync(asset.uri);
    const size = asset.size ?? (info.exists ? info.size : 0);
    if (size > MAX_BYTES) throw Error("file exceeds 32 MiB");
    const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
    return {
      id: request.id,
      type: "open",
      ok: true,
      canceled: false,
      file: { name: safeName(asset.name), mime: asset.mimeType ?? "", size, base64 },
    };
  } finally {
    // The picker's cache copy is ours to remove; the person's original file is never touched.
    await FileSystem.deleteAsync(asset.uri, { idempotent: true }).catch(() => {});
  }
}
