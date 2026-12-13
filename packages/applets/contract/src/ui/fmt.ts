/** Dates and money in the viewer's locale and time zone (the host's format context; this browser's otherwise). */
import { formatContext } from "@commandagi/appkit-ui/host";
import { formatDate as coreDate, formatMoney as coreMoney, type FormatContext } from "@commandagi/primitives/format";

function ctx(): FormatContext {
  const c = formatContext();
  if (c) return c;
  let timeZone = "UTC";
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    /* UTC */
  }
  return { locale: typeof navigator !== "undefined" ? navigator.language || "en" : "en", timeZone };
}

export const when = (ms: number | null | undefined): string => (ms ? coreDate(ms, ctx(), "dateTime") : "—");
export const day = (ms: number): string => coreDate(ms, ctx(), "date");
export const money = (cents: number): string => coreMoney((cents ?? 0) / 100, "USD", ctx(), 2);
