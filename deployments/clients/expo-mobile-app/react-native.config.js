// Mobile-scoped autolinking fix for our pnpm-isolated monorepo.
//
// With pnpm's default (symlinked/isolated) node_modules, @react-native-community/cli's Android
// autolinking fails to resolve the `expo` package's own react-native.config.js and falls back to the
// legacy `expo.core.ExpoModulesPackage`, so the generated PackageList.java references a class that
// doesn't exist (the installed expo ships `expo.modules.ExpoModulesPackage`) and the Gradle build
// fails with "cannot find symbol" (expo/eas-cli#2789).
//
// The workspace-wide fix (`node-linker=hoisted` / `shamefully-hoist`) is NOT an option here: web uses
// React 19 and mobile uses React 18.3.1 (RN 0.76), and a hoisted/flat tree collapses them into one
// React and breaks the web build. So we pin the correct expo Android integration here, in the app's
// own RN config (which the CLI always reads), with zero effect on the rest of the monorepo.
module.exports = {
  dependencies: {
    expo: {
      platforms: {
        android: {
          packageImportPath: "import expo.modules.ExpoModulesPackage;",
          packageInstance: "new ExpoModulesPackage()",
        },
      },
    },
  },
};
