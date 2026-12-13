/**
 * Expo config plugin — adds the iOS ReplayKit **Broadcast Upload Extension** (system-wide screen
 * capture) target to the generated Xcode project, plus the shared App Group. This is the piece an Expo
 * app can't express in app.json alone — a second Xcode target with its own bundle id, entitlements, and
 * an "Embed App Extensions" copy phase. The extension writes frames into the App Group shared buffer the
 * main app reads (see modules/commandagi-sensors/ios/ScreenCapture.swift + targets/ScreenBroadcast/).
 *
 * ALWAYS INJECTED. It used to self-gate on EXPO_PUBLIC_MOBILE_CONTROL=1, matching a runtime flag that no
 * longer exists (docs/product/FLAGS.md) — which meant the extension was never in a real bundle, so iOS
 * screen capture could not work even when someone asked for it, and the failure was silent. Now the
 * capability is genuinely present and the RUNTIME checks decide (is the native module linked? is a relay
 * paired?) — a build where it's missing falls back to human-surfacing on its own.
 *
 * NOTE — the first real EAS build of this (v0.3.253) failed LOUDLY in `pod install`, as predicted: see the
 * embedding comment below. Verify any change with
 * `npx expo prebuild -p ios --clean` and open the workspace to check the target, its App Group entitlement,
 * and the embed phase. If node-xcode's target API drifts, `@bacons/apple-targets` is the maintained
 * alternative (drop an expo-target.config.js in the target dir).
 */
const APP_GROUP = "group.com.commandagi.mobile.screencapture";
const EXT_NAME = "ScreenBroadcast";
const EXT_BUNDLE = "com.commandagi.mobile.ScreenBroadcast";
const EXT_FILES = ["SampleHandler.swift", "SharedFrameBuffer.swift", "Info.plist", "ScreenBroadcast.entitlements"];

module.exports = function withScreenBroadcast(config) {
  // @expo/config-plugins isn't hoisted in this pnpm monorepo; resolve it via expo's own dep tree so the
  // plugin works without adding a direct dependency (which would touch the lockfile).
  const cpPath = require.resolve("@expo/config-plugins", { paths: [require.resolve("expo/package.json")] });
  const { withXcodeProject, withEntitlementsPlist, withDangerousMod } = require(cpPath);
  const fs = require("fs");
  const path = require("path");

  // Add the App Group to the MAIN app entitlements (the reader side needs it too).
  const withAppGroup = (c) =>
    withEntitlementsPlist(c, (cc) => {
      const key = "com.apple.security.application-groups";
      const groups = new Set(cc.modResults[key] || []);
      groups.add(APP_GROUP);
      cc.modResults[key] = Array.from(groups);
      return cc;
    });

  // Copy the extension sources into ios/ScreenBroadcast/ during prebuild so the pbxproj can reference them.
  const withCopiedSources = (c) =>
    withDangerousMod(c, [
      "ios",
      async (cc) => {
        const dest = path.join(cc.modRequest.platformProjectRoot, EXT_NAME);
        fs.mkdirSync(dest, { recursive: true });
        const src = path.join(cc.modRequest.projectRoot, "targets", EXT_NAME);
        for (const f of EXT_FILES) fs.copyFileSync(path.join(src, f), path.join(dest, f));
        // App Store validation requires an extension's version + build to MATCH its app's. The source
        // plist says 1.0 / 1; write the values prebuild gives the app itself (EAS then re-stamps every
        // provisioned target — the extension is one, via extra.eas.build.experimental.ios.appExtensions).
        const plistPath = path.join(dest, "Info.plist");
        const setKey = (xml, key, value) =>
          xml.replace(
            new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`),
            (_, open, close) => `${open}${value}${close}`,
          );
        let plist = fs.readFileSync(plistPath, "utf8");
        plist = setKey(plist, "CFBundleShortVersionString", cc.version ?? "1.0.0");
        plist = setKey(plist, "CFBundleVersion", cc.ios?.buildNumber ?? "1");
        fs.writeFileSync(plistPath, plist);
        return cc;
      },
    ]);

  // Create the app-extension target, wire its files/build settings, and embed it in the app.
  const withExtensionTarget = (c) =>
    withXcodeProject(c, (cc) => {
      const proj = cc.modResults;
      if (proj.pbxTargetByName(`"${EXT_NAME}"`)) return cc; // idempotent (node-xcode stores the name it adds quoted)

      const target = proj.addTarget(EXT_NAME, "app_extension", EXT_NAME, EXT_BUNDLE);
      proj.addBuildPhase([], "PBXSourcesBuildPhase", "Sources", target.uuid);
      proj.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
      proj.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

      // The group's path is the extension's folder, so its files are named relative to it; the Swift files join
      // the group through addSourceFile, which also puts them in the target's Sources phase.
      const group = proj.addPbxGroup(EXT_FILES.filter((f) => !f.endsWith(".swift")), EXT_NAME, EXT_NAME);
      const groups = proj.hash.project.objects.PBXGroup;
      Object.keys(groups).forEach((key) => {
        const g = groups[key];
        if (g && g.isa && g.name === undefined && g.path === undefined) proj.addToPbxGroup(group.uuid, key);
      });

      for (const f of EXT_FILES.filter((f) => f.endsWith(".swift"))) {
        if (!proj.addSourceFile(f, { target: target.uuid }, group.uuid)) throw new Error(`withScreenBroadcast: ${f} is already in the project`);
      }

      const configs = proj.pbxXCBuildConfigurationSection();
      for (const key in configs) {
        const bc = configs[key];
        if (typeof bc.buildSettings !== "object") continue;
        if (bc.buildSettings.PRODUCT_NAME === `"${EXT_NAME}"`) {
          bc.buildSettings.PRODUCT_BUNDLE_IDENTIFIER = `"${EXT_BUNDLE}"`;
          bc.buildSettings.INFOPLIST_FILE = `"${EXT_NAME}/Info.plist"`;
          bc.buildSettings.CODE_SIGN_ENTITLEMENTS = `"${EXT_NAME}/${EXT_NAME}.entitlements"`;
          bc.buildSettings.IPHONEOS_DEPLOYMENT_TARGET = '"15.1"';
          bc.buildSettings.SWIFT_VERSION = '"5.0"';
          bc.buildSettings.TARGETED_DEVICE_FAMILY = '"1,2"';
          bc.buildSettings.SKIP_INSTALL = '"YES"';
        }
      }

      // EMBEDDING IS ALREADY DONE. node-xcode's `addTarget(…, "app_extension")` creates a Copy Files phase
      // on the main app (dstSubfolderSpec 13 = PlugIns) holding the .appex. This plugin used to add a
      // SECOND "Embed App Extensions" phase for the same product, which left the .appex file reference
      // with two build-file referrers and no group — and CocoaPods' xcodeproj refuses to save that
      // ("Consistency issue: no parent for object `ScreenBroadcast.appex`"), failing `pod install` on
      // the first real EAS build (v0.3.253). What the product does lack is a group: give it Products,
      // where Xcode itself keeps every target's product.
      // …and node-xcode 3.x does NOT make the app depend on the extension (its own code comments the
      // step out). Without a PBXTargetDependency the app scheme never builds ScreenBroadcast, and the
      // Copy Files phase then has no .appex to copy. It also writes NOTHING, silently, unless both
      // object sections already exist — and the Expo template has neither.
      const objects = proj.hash.project.objects;
      objects.PBXTargetDependency = objects.PBXTargetDependency || {};
      objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};
      proj.addTargetDependency(proj.getFirstTarget().uuid, [target.uuid]);

      const productRef = target.pbxNativeTarget.productReference;
      // node-xcode writes `fileEncoding = undefined; lastKnownFileType = undefined;` onto the product's
      // file reference — the literal word, which Xcode reads as a string value. Drop them.
      const productFile = proj.pbxFileReferenceSection()[productRef];
      for (const k of Object.keys(productFile)) if (productFile[k] === undefined) delete productFile[k];
      const products = proj.pbxGroupByName("Products");
      if (!products) throw new Error("withScreenBroadcast: the Xcode project has no Products group");
      if (!products.children.some((c) => c.value === productRef)) {
        products.children.push({ value: productRef, comment: `${EXT_NAME}.appex` });
      }
      return cc;
    });

  return withExtensionTarget(withCopiedSources(withAppGroup(config)));
};
