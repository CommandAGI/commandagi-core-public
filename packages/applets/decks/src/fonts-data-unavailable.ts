// Browser exports use the app's assets; Node exports read the installed font package.
export function readScriptFaceData(_weight: 400 | 700): ArrayBuffer {
  throw new Error("bundled font data is available only in workerd");
}
