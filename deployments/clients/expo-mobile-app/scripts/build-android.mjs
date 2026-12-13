#!/usr/bin/env node
/**
 * A local Android APK of the phone app, from a checkout, without an Expo account or EAS:
 *
 *   node scripts/build-android.mjs [--release|--debug] [--abi=arm64-v8a,x86_64] [--no-prebuild]
 *
 * expo prebuild generates android/ (continuous native generation: android/ and ios/ are ignored files, never committed), then
 * Gradle builds app-<variant>.apk under android/app/build/outputs/apk/<variant>/. The release variant is signed with the
 * debug keystore the Expo template names (an installable test build, not a store build: the Play upload key and EAS are in
 * mobile-build.yml / BUILDS.md). Needs: JDK 17, the Android SDK (ANDROID_HOME) with platform 35, build-tools 35.0.0,
 * NDK 26.1.10909125 and CMake 3.22.1 (`sdkmanager "platforms;android-35" "build-tools;35.0.0" "ndk;26.1.10909125"
 * "cmake;3.22.1"`), and the host-core package built (`pnpm --filter @commandagi/host-core build`).
 *
 * On an aarch64 Linux machine the SDK's build tools (aapt2, CMake, the NDK's clang) are x86_64 programs: set QEMU_LD_PREFIX
 * to a directory holding an x86_64 glibc (Ubuntu's amd64 libc6, zlib1g and libstdc++6 packages extracted with dpkg -x) and
 * qemu-user's binfmt handler runs them; this script passes the environment through and points AGP at the SDK's aapt2.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const variant = args.includes('--debug') ? 'debug' : 'release';
const abi = args.find(a => a.startsWith('--abi='))?.slice(6) ?? 'arm64-v8a,x86_64';
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
if (!sdk || !existsSync(sdk)) { console.error('ANDROID_HOME is not set to an Android SDK'); process.exit(2); }
for (const need of ['platforms/android-35', 'build-tools/35.0.0', 'ndk/26.1.10909125', 'cmake/3.22.1'])
    if (!existsSync(path.join(sdk, need))) { console.error(`the SDK has no ${need}: sdkmanager "${need.replace('/', ';')}"`); process.exit(2); }
if (!existsSync(path.join(root, '..', '..', '..', 'packages', 'runtime', 'host-core', 'dist'))) { console.error('build host-core first: pnpm --filter @commandagi/host-core build'); process.exit(2); }

const run = (cmd, argv, opts = {}) => {
    console.log(`$ ${cmd} ${argv.join(' ')}`);
    const r = spawnSync(cmd, argv, { cwd: root, stdio: 'inherit', ...opts, env: { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ...(opts.env ?? {}) } });
    if (r.status !== 0) { console.error(`${cmd} exited ${r.status}`); process.exit(r.status ?? 1); }
};
if (!args.includes('--no-prebuild') || !existsSync(path.join(root, 'android')))
    run('npx', ['expo', 'prebuild', '--platform', 'android', '--no-install', '--clean']);
const aapt2 = path.join(sdk, 'build-tools', '35.0.0', 'aapt2');
// React Native's Gradle plugin picks its prebuilt Hermes compiler only on Linux amd64 ("OS not recognized" elsewhere). The
// prebuilt is an x86_64 static binary, so an aarch64 Linux host runs it through qemu-user: point the plugin at it.
const extra = [];
if (process.platform === 'linux' && process.arch !== 'x64') {
    const rn = path.dirname(createRequire(path.join(root, 'package.json')).resolve('react-native/package.json'));
    const init = path.join(mkdtempSync(path.join(tmpdir(), 'commandagi-gradle-')), 'hermesc.init.gradle');
    writeFileSync(init, `allprojects { p -> p.afterEvaluate { if (p.extensions.findByName('react') != null) p.extensions.getByName('react').hermesCommand.set('${path.join(rn, 'sdks', 'hermesc', 'linux64-bin', 'hermesc')}') } }\n`);
    extra.push('-I', init);
}
run(path.join(root, 'android', 'gradlew'), [
    `assemble${variant === 'debug' ? 'Debug' : 'Release'}`, '--no-daemon', '--console=plain',
    ...extra, `-PreactNativeArchitectures=${abi}`, `-Pandroid.aapt2FromMavenOverride=${aapt2}`, '-Dorg.gradle.jvmargs=-Xmx6g -XX:MaxMetaspaceSize=1g'
], { cwd: path.join(root, 'android') });
const apk = path.join(root, 'android', 'app', 'build', 'outputs', 'apk', variant, `app-${variant}.apk`);
if (!existsSync(apk)) { console.error(`no ${apk}`); process.exit(1); }
console.log(JSON.stringify({ apk, bytes: statSync(apk).size, variant, abi, version: JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8')).expo.version }));
