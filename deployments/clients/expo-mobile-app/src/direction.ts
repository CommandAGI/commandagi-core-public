/**
 * The native screens' direction follows the app's locale (src/i18n.ts): ar is right to left. React Native mirrors the
 * screens from I18nManager, which it sets at launch from the device's language, so an English screen on a Hebrew device
 * would mirror and an app locale that differs from the device's would not. A change made here takes effect at the next
 * launch (React Native reads the direction once, before the first screen).
 */
import { I18nManager } from "react-native";
import { isRTL } from "./i18n";

export function applyDirection(): void {
  I18nManager.allowRTL(isRTL);
  if (I18nManager.isRTL !== isRTL) I18nManager.forceRTL(isRTL);
}
