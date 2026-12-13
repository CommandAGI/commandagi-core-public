/**
 * The location permissions are declared once, for every SDK. react-native-ble-plx (neverForLocation) adds them again
 * as <uses-permission-sdk-23 android:maxSdkVersion="30">, while expo-location and app.json declare them with no bound;
 * Play refuses a bundle whose manifest has both ("Duplicate declarations ... with different maxSdkVersions").
 */
// @expo/config-plugins is not hoisted in this pnpm monorepo: it is resolved through expo's own dependencies.
const { withAndroidManifest } = require(require.resolve("@expo/config-plugins", { paths: [require.resolve("expo/package.json")] }));

const LOCATION = new Set(["android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"]);

module.exports = function withLocationOnce(config) {
  return withAndroidManifest(config, (cc) => {
    const m = cc.modResults.manifest;
    if (m["uses-permission-sdk-23"]) m["uses-permission-sdk-23"] = m["uses-permission-sdk-23"].filter((p) => !LOCATION.has(p.$["android:name"]));
    return cc;
  });
};
