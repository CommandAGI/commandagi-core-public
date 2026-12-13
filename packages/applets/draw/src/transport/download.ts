/** Trigger a browser download of a data URL / text blob. */
export function download(data: string, fileName: string, mime?: string): void {
  const a = document.createElement("a");
  if (mime && !data.startsWith("data:")) {
    const blob = new Blob([data], { type: mime });
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  } else {
    a.href = data;
    a.download = fileName;
    a.click();
  }
}

