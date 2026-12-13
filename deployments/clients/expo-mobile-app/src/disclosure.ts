import { l10n } from "./i18n";
/**
 * Prominent disclosure: before the app sends the person to an Android settings screen that grants access to other
 * apps' data, it says in the app what it reads and why, and goes on only when the person taps Allow (Google Play's
 * User Data policy; `store/privacy-and-ratings.md` B5).
 */
export type Disclosure = { title: string; body: string };

export const NOTIFICATION_ACCESS: Disclosure = {
  title: l10n("phone.ui.allow-commandagi-to-read-notifications", "Allow CommandAGI to read notifications?"),
  body: l10n("phone.ui.commandagi-reads-the-notifications-that-other", "CommandAGI reads the notifications that other apps on this phone show (WhatsApp, SMS and others), and gives their text to your agent so it can answer and act for you. It reads them only while you allow it, never for ads, and does not sell or share them. You can turn this off at any time here or in Android's notification access settings. Tap Allow to open those settings."),
};

export const MEDIA_SESSIONS: Disclosure = {
  title: l10n("phone.ui.allow-commandagi-to-see-what-is", "Allow CommandAGI to see what is playing?"),
  body: l10n("phone.ui.commandagi-reads-which-media-other-apps", "CommandAGI reads which media other apps on this phone are playing (title, app and play state) and lets your agent pause or skip it for you. Android grants this through notification access, so CommandAGI can also read notifications while it is on. It is used only for your agent, never for ads, and is not sold or shared. You can turn it off at any time. Tap Allow to open Android's notification access settings."),
};

type Button = { text: string; style?: "cancel"; onPress: () => void };
/** The dialog: React Native's `Alert.alert` in the app. */
export type Ask = (title: string, body: string, buttons: Button[], options: { cancelable: boolean; onDismiss: () => void }) => void;

/** Ask for consent; resolves true only on Allow. */
export function confirmDisclosure(d: Disclosure, ask: Ask): Promise<boolean> {
  return new Promise((resolve) => {
    ask(
      d.title,
      d.body,
      [
        { text: l10n("phone.ui.not-now", "Not now"), style: "cancel", onPress: () => resolve(false) },
        { text: l10n("phone.ui.allow", "Allow"), onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
