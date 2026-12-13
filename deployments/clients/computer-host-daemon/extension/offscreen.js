const MAX_CLIPBOARD_CODE_POINTS = 4000;
const MAX_CLIPBOARD_UTF8_BYTES = 12288;
const DANGEROUS_CLIPBOARD_CONTROLS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;

function clipboardUtf8Length(value) {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint == null || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return Infinity;
    if (codePoint <= 0x7f) length += 1;
    else if (codePoint <= 0x7ff) length += 2;
    else if (codePoint <= 0xffff) length += 3;
    else length += 4;
  }
  return length;
}

function normalizeClipboardText(value) {
  if (typeof value !== "string") throw new Error("clipboard_text_invalid");
  const text = value.replace(/\r\n?/gu, "\n").normalize("NFC");
  if (
    !text.trim() ||
    DANGEROUS_CLIPBOARD_CONTROLS.test(text) ||
    Array.from(text).length > MAX_CLIPBOARD_CODE_POINTS ||
    clipboardUtf8Length(text) > MAX_CLIPBOARD_UTF8_BYTES
  ) {
    throw new Error("clipboard_text_invalid");
  }
  return text;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "cagi.offscreen.clipboard") return undefined;
  if (sender.id !== chrome.runtime.id || sender.tab != null) return undefined;
  void (async () => {
    if (message.operation === "read") {
      if (Object.keys(message).some((key) => !["type", "operation"].includes(key))) {
        throw new Error("clipboard_payload_unsupported");
      }
      return normalizeClipboardText(await navigator.clipboard.readText());
    }
    if (message.operation === "write") {
      if (Object.keys(message).some((key) => !["type", "operation", "text"].includes(key))) {
        throw new Error("clipboard_payload_unsupported");
      }
      await navigator.clipboard.writeText(normalizeClipboardText(message.text));
      return true;
    }
    throw new Error("unknown clipboard operation");
  })().then(
    (result) => sendResponse({ result }),
    (cause) => sendResponse({ error: String(cause?.message || cause) }),
  );
  return true;
});
