// The work of native calls, counted as interrupt checks (docs/code-sandbox.md § the cloud).
//
// QuickJS makes one interrupt check per 10,000 counted operations, and a call to a builtin is one operation however much
// it does. Where the clock does not move (Cloudflare), a loop whose body is `JSON.stringify(big)` made so few checks that
// it ran until the Worker's CPU limit (300 s) ended the request, with no answer (measured on dev 2026-10-31). This script
// runs in the context after the SDK and before the file. It wraps the builtins that cost by the size of their data and
// tells the host how many bytes they handled; the host adds one check per {@link NATIVE_UNIT_BYTES}.

/** The data one interrupt check stands for. 2,000 checks are then 64 MB of native work (a Worker has 128 MB), well under a second. */
export const NATIVE_UNIT_BYTES = 32 * 1024;

/** `charge(units)` is the host's function: it adds `units` checks and, past the bound, throws. */
export const NATIVE_METER_SOURCE = `(function (charge) {
  "use strict";
  var UNIT = ${NATIVE_UNIT_BYTES}, pending = 0;
  var size = function (v) { return typeof v === "string" || (v && typeof v === "object" && typeof v.length === "number") ? v.length : 0; };
  var add = function (n) {
    pending += n;
    if (pending >= UNIT) { var u = Math.floor(pending / UNIT); pending -= u * UNIT; charge(u); }
  };
  var wrap = function (target, name, cost) {
    var original = target[name];
    if (typeof original !== "function") return;
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      value: function () {
        var out = original.apply(this, arguments);
        add(cost(this, arguments, out));
        return out;
      },
    });
  };
  var ofResult = function (t, a, r) { return size(r); };
  var ofThis = function (t) { return size(t); };
  var ofArgument = function (t, a) { return size(a[0]); };
  // A list's slot is 8 bytes or more. QuickJS's own memory limit does not count a large list (1,900 lists of 100,000 slots
  // were made under a 32 MB limit, 1.5 GB), so the meter holds what a Worker cannot: 128 MB for the isolate.
  var ofSlots = function (t) { return size(t) * 8; };
  // A copy's work is the list it makes: eight numbers sliced from a list of 20,000 are 64 bytes, not 160 KB (a care
  // unit's packed waypoints were refused for 168 MB of such slices, 2026-11-06).
  var ofMade = function (t, a, r) { return size(r) * 8; };
  wrap(JSON, "stringify", ofResult);
  wrap(JSON, "parse", ofArgument);
  var S = String.prototype;
  ["repeat", "padStart", "padEnd", "concat", "slice", "substring", "substr"].forEach(function (n) { wrap(S, n, ofResult); });
  ["replace", "replaceAll", "split", "match", "matchAll", "search", "normalize", "toLowerCase", "toUpperCase", "indexOf", "lastIndexOf", "includes", "trim", "localeCompare"].forEach(function (n) { wrap(S, n, ofThis); });
  var A = Array.prototype;
  ["join", "splice", "reverse", "fill", "indexOf", "lastIndexOf", "includes", "copyWithin"].forEach(function (n) { wrap(A, n, ofSlots); });
  ["concat", "slice", "flat"].forEach(function (n) { wrap(A, n, ofMade); });
  wrap(A, "sort", function (t) { return size(t) * 16; });
  wrap(RegExp.prototype, "exec", function (t, a) { return size(a[0]); });
  wrap(RegExp.prototype, "test", function (t, a) { return size(a[0]); });
})`;
