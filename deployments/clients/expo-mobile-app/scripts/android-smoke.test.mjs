// node --test scripts/android-smoke.test.mjs — the parsers of what adb prints (real device output shapes)
import test from 'node:test';
import assert from 'node:assert/strict';
import { resumedActivity, webviewSockets, resolvesTo, PACKAGE } from './android-smoke.mjs';

test('the resumed activity is read from dumpsys in the shapes Android 12–15 print', () => {
    assert.equal(resumedActivity('  mResumedActivity: ActivityRecord{1a2b3c u0 com.commandagi.mobile/.MainActivity t42}'), 'com.commandagi.mobile/.MainActivity');
    assert.equal(resumedActivity('  topResumedActivity=ActivityRecord{9f u0 com.commandagi.mobile/com.commandagi.mobile.MainActivity t7}'), 'com.commandagi.mobile/com.commandagi.mobile.MainActivity');
    assert.equal(resumedActivity('  ResumedActivity: ActivityRecord{aa u0 com.android.launcher3/.Launcher t1}'), 'com.android.launcher3/.Launcher');
    assert.equal(resumedActivity('nothing here'), null);
});
test('the WebView DevTools sockets are the abstract unix sockets named for the process', () => {
    const unix = 'Num RefCount Protocol Flags Type St Inode Path\n0000: 00000002 00000000 00010000 0001 01 1234 @webview_devtools_remote_4321\n0000: 00000002 00000000 00010000 0001 01 1235 @chrome_devtools_remote\n';
    assert.deepEqual(webviewSockets(unix), [{ socket: 'webview_devtools_remote_4321', pid: 4321 }]);
    assert.deepEqual(webviewSockets(''), []);
});
test('a package-manager resolution names the app for the scheme', () => {
    assert.equal(resolvesTo(`1 activities found:\n  priority=0 preferredOrder=0 match=0x600000 specificIndex=-1 isDefault=false\n  ${PACKAGE}/.MainActivity`), true);
    assert.equal(resolvesTo('No activity found'), false);
    assert.equal(resolvesTo('com.commandagi.mobilefake/.X'), false);
});
