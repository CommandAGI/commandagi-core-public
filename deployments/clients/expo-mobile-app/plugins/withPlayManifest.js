/**
 * The Play build's manifest leaves out the two services that Play reviews with a video each: the "CommandAGI control"
 * accessibility service (modules/commandagi-a11y) and the mediaProjection screen-capture service
 * (modules/commandagi-sensors), with the media-projection foreground-service permission. Owner decision 2026-10-12
 * (docs/intentions.md): no Android phone is here to record the videos, so the Play build ships without both.
 *
 * Only the Play build sets COMMANDAGI_DISTRIBUTION=play (eas.json, profile `production`, android env). Every other
 * build (development, preview: the APKs installed directly) keeps both services. The native modules read their own
 * manifest, so the app needs no second flag: a service that is not declared is reported as not available.
 */
// @expo/config-plugins is not hoisted in this pnpm monorepo: it is resolved through expo's own dependencies.
const { withAndroidManifest } = require(require.resolve("@expo/config-plugins", { paths: [require.resolve("expo/package.json")] }));

const PLAY_LEAVES_OUT = {
  services: ["com.commandagi.a11y.CommandagiA11yService", "com.commandagi.sensors.ScreenCaptureService"],
  permissions: ["android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION"],
};

/** The manifest (xml2js shape) with removal markers that the manifest merger applies to the modules' manifests. */
function leaveOut(manifest, { services, permissions }) {
  manifest.$ = { ...manifest.$, "xmlns:tools": "http://schemas.android.com/tools" };
  const application = (manifest.application ??= [{ $: {} }])[0];
  application.service = [
    ...(application.service ?? []).filter((s) => !services.includes(s.$?.["android:name"])),
    ...services.map((name) => ({ $: { "android:name": name, "tools:node": "remove" } })),
  ];
  manifest["uses-permission"] = [
    ...(manifest["uses-permission"] ?? []).filter((p) => !permissions.includes(p.$?.["android:name"])),
    ...permissions.map((name) => ({ $: { "android:name": name, "tools:node": "remove" } })),
  ];
  return manifest;
}

module.exports = function withPlayManifest(config) {
  if (process.env.COMMANDAGI_DISTRIBUTION !== "play") return config;
  return withAndroidManifest(config, (cc) => {
    leaveOut(cc.modResults.manifest, PLAY_LEAVES_OUT);
    return cc;
  });
};
module.exports.leaveOut = leaveOut;
module.exports.PLAY_LEAVES_OUT = PLAY_LEAVES_OUT;
