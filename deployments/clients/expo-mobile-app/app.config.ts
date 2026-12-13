import type { ConfigContext, ExpoConfig } from "expo/config";

// app.json holds the defaults; COMMANDAGI_WORKBENCH_URL sets the workbench the home WebView loads at build/start time
// (src/config.ts getWorkbenchUrl: a URL saved in Settings wins, then this, then DEFAULT_WORKBENCH_URL).
export default ({ config }: ConfigContext): ExpoConfig =>
  ({
    ...config,
    extra: {
      ...config.extra,
      workbenchUrl: process.env.COMMANDAGI_WORKBENCH_URL ?? config.extra?.workbenchUrl,
    },
  }) as ExpoConfig;
