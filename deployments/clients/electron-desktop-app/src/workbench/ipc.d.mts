export function ipcCaller(
  event: {
    sender?: unknown;
    senderFrame?: { url?: string; parent?: unknown; isDestroyed?: () => boolean } | null;
  },
  win: { webContents?: unknown } | null,
  ownOrigin: (url: string | undefined | null) => boolean,
): "trusted" | "gone" | "untrusted";
