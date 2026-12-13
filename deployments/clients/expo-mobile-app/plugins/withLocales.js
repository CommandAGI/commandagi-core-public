/**
 * The app's languages, declared to each OS so its per-app language setting lists CommandAGI: iOS Settings reads
 * CFBundleLocalizations, Android 13+ reads the manifest's localeConfig. The list is English plus `expo.locales`
 * (app.json): the workbench's locales, whose permission prompts and app name are in locales/<locale>.json.
 *
 * Arabic reads right to left: Android's supportsRtl lets the system mirror the native screens, and the workbench in the
 * web view sets its own `dir`.
 */
// @expo/config-plugins is not hoisted in this pnpm monorepo: it is resolved through expo's own dependencies.
const { withAndroidManifest, withDangerousMod, withInfoPlist } = require(
  require.resolve("@expo/config-plugins", { paths: [require.resolve("expo/package.json")] }),
);
const fs = require("fs");
const path = require("path");

function appLocales(config) {
  return ["en", ...Object.keys(config.locales ?? {})];
}

/** res/xml/locales_config.xml: one <locale> per language, BCP 47 tags as Android 13 reads them. */
function localeConfigXml(locales) {
  const lines = locales.map((l) => `  <locale android:name="${l}" />`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<locale-config xmlns:android="http://schemas.android.com/apk/res/android">\n${lines.join("\n")}\n</locale-config>\n`;
}

module.exports = function withLocales(config) {
  const locales = appLocales(config);
  config = withInfoPlist(config, (cc) => {
    cc.modResults.CFBundleDevelopmentRegion = "en";
    cc.modResults.CFBundleLocalizations = locales;
    return cc;
  });
  config = withAndroidManifest(config, (cc) => {
    const application = (cc.modResults.manifest.application ??= [{ $: {} }])[0];
    application.$ = { ...application.$, "android:localeConfig": "@xml/locales_config", "android:supportsRtl": "true" };
    return cc;
  });
  return withDangerousMod(config, [
    "android",
    async (cc) => {
      const dir = path.join(cc.modRequest.platformProjectRoot, "app/src/main/res/xml");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "locales_config.xml"), localeConfigXml(locales));
      return cc;
    },
  ]);
};
module.exports.appLocales = appLocales;
module.exports.localeConfigXml = localeConfigXml;
