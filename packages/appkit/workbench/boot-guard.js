/**
 * The page's start that never spins for good (docs/regions.md § a page that did not load). A classic script, loaded
 * before the shell's module, so it runs when the shell's modules cannot: on 2026-11-24 Chrome failed every request in
 * flight on a change of network (`net::ERR_NETWORK_CHANGED`), one of the shell's static imports among them, and the page
 * stayed at "opening workspace…": a module graph that fails to load never runs, and a browser keeps the failure for
 * the page's life, so only a new page loads it.
 *
 * A failed load of the shell's module graph (the `error` event of its `<script type="module">`) loads the page again
 * after 0.4 s, then after 1.6 s; a third failure, or a shell that has not started 120 s after the page did, shows the
 * page's plain error (`#boot-failed` in index.html) with a reload button. The shell says it started
 * (`window.commandagiBoot.started()`, app.js), which stands the guard down. The count of loads lives in
 * sessionStorage, for this tab only; where it cannot be kept, the page asks no more than once.
 */
(function () {
    'use strict';
    var KEY = 'commandagi.boot-retries', DELAYS = [400, 1600], WATCH_MS = 120000, done = false;
    function tries() { try { return Number(sessionStorage.getItem(KEY)) || 0; } catch (e) { return DELAYS.length; } }
    function keep(n) { try { if (n) sessionStorage.setItem(KEY, String(n)); else sessionStorage.removeItem(KEY); } catch (e) { /* a page without storage asks once */ } }
    function show() {
        if (done) return;
        done = true;
        keep(0);
        var app = document.getElementById('app'), box = document.getElementById('boot-failed');
        if (app) app.hidden = true;
        if (box) box.hidden = false;
        var again = document.getElementById('boot-reload');
        if (again) again.addEventListener('click', function () { location.reload(); });
    }
    function failed() {
        if (done) return;
        var n = tries();
        if (n >= DELAYS.length) return show();
        done = true;
        keep(n + 1);
        setTimeout(function () { location.reload(); }, DELAYS[n]);
    }
    window.addEventListener('error', function (e) {
        var t = e.target;
        if (t && t.tagName === 'SCRIPT' && t.type === 'module') failed();
    }, true);
    var watch = setTimeout(show, WATCH_MS);
    window.commandagiBoot = { started: function () { done = true; clearTimeout(watch); keep(0); } };
})();
