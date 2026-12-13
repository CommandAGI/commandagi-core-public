// babel-preset-expo is a dependency of `expo`, not of this package, and pnpm's isolated node_modules do not expose a
// dependency's dependencies: resolve the preset from where `expo` can see it (Gradle's bundling step and Metro's
// workers run Babel with this file as the root config, and a bare "babel-preset-expo" fails there).
const path = require("node:path");
const preset = require.resolve("babel-preset-expo", { paths: [path.dirname(require.resolve("expo/package.json"))] });

module.exports = function (api) {
  api.cache(true);
  return { presets: [preset] };
};
