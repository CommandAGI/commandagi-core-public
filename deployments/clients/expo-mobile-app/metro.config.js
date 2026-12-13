// Monorepo-aware Metro: watch the workspace root so the @commandagi/host-core package resolves, and
// let Metro pick up its `react-native` export condition (the built dist/, not the TS source).
const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../../..");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
config.resolver.unstable_enablePackageExports = true;
config.resolver.unstable_conditionNames = ["react-native", "require", "default"];

// Workspace TS sources written for NodeNext spell a relative import of `wgs84.ts` as `./wgs84.js`
// (packages/domain/geo-core, reached through @commandagi/core and src/jobs.ts). tsc maps that; Metro does not,
// and fails the bundle with "Unable to resolve module ./wgs84.js". Only on a FAILED relative `.js`
// resolution, retry without the extension so Metro's own sourceExts (.ts/.tsx/…) take over — a real
// `.js` file still resolves on the first attempt, and anything else still throws.
const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstreamResolve ?? context.resolveRequest;
  try {
    return resolve(context, moduleName, platform);
  } catch (err) {
    if (/^\.{1,2}\/.+\.js$/.test(moduleName)) {
      return resolve(context, moduleName.slice(0, -3), platform);
    }
    throw err;
  }
};

module.exports = config;
