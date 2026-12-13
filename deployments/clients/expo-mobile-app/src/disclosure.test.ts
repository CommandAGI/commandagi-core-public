import { confirmDisclosure, NOTIFICATION_ACCESS } from "./disclosure";

type Button = { text: string; onPress?: () => void };
const dialog = (tap: string | null) =>
  jest.fn((_t: string, _b: string, buttons: Button[], options: { onDismiss?: () => void }) => {
    if (tap === null) options.onDismiss?.();
    else buttons.find((b) => b.text === tap)?.onPress?.();
  });

test("the settings screen goes on only when the person taps Allow", async () => {
  const allow = dialog("Allow");
  expect(await confirmDisclosure(NOTIFICATION_ACCESS, allow as never)).toBe(true);
  expect(allow.mock.calls[0][1]).toMatch(/other apps/);
  expect(await confirmDisclosure(NOTIFICATION_ACCESS, dialog("Not now") as never)).toBe(false);
  expect(await confirmDisclosure(NOTIFICATION_ACCESS, dialog(null) as never)).toBe(false);
});
