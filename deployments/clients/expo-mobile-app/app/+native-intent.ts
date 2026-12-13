import { systemPathToHome } from "@/workbench/deeplink";

/**
 * Every link the operating system opens the app with (a `commandagi://` URL, a notification's link) passes here before
 * expo-router matches it: workbench routes become the home screen's `to=` (src/workbench/deeplink.ts).
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return systemPathToHome(path);
}
