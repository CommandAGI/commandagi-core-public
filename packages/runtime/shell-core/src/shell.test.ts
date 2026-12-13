// shell.test.ts — behavioral tests for the interpreter, driven ENTIRELY through the public entry
// (`runOnce` → `runShellLine`) so they survive any internal refactor. A shell is a compiler + runtime;
// these test it like one: grammar (quoting/splitting), expansion (params/cmdsub/arith/globs), and
// control flow (if/for/while/case/functions, set -e/-u/pipefail), each with at least one adversarial
// case and a control that must fail if the pipeline is broken.
//
// The coreutils are tested SEPARATELY against the real system utilities in coreutils-oracle.test.ts —
// that file is the independent ground truth; this file pins the shell language itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runOnce, type ShellHooks } from "./index";

async function out(
  line: string,
  seed: Record<string, string> = {},
  hooks: ShellHooks = {},
): Promise<string> {
  return (await runOnce(line, seed, hooks)).stdout;
}
async function run(line: string, seed: Record<string, string> = {}, hooks: ShellHooks = {}) {
  return runOnce(line, seed, hooks);
}

// ─── pipelines ────────────────────────────────────────────────────────────────

test("pipeline: stdout of each stage feeds the next", async () => {
  assert.equal(await out("echo hello | tr a-z A-Z | rev"), "OLLEH");
});

test("pipeline: three real filters compose", async () => {
  assert.equal(await out("printf 'c\\nb\\na\\nb\\n' | sort | uniq | tr a-z A-Z"), "A\nB\nC");
});

test("pipeline: exit status is the LAST stage's by default", async () => {
  assert.equal((await run("false | true")).status, 0);
  assert.equal((await run("true | false")).status, 1);
});

test("pipeline: pipefail reports the first failing stage", async () => {
  assert.equal((await run("set -o pipefail; false | true")).status, 1);
});

test("pipeline: negation flips the status", async () => {
  assert.equal((await run("! true")).status, 1);
  assert.equal((await run("! false")).status, 0);
});

// ─── list operators + $? ────────────────────────────────────────────────────────

test("&& runs the right side only on success; || only on failure", async () => {
  assert.equal(await out("true && echo yes"), "yes");
  assert.equal(await out("false && echo yes"), "");
  assert.equal(await out("false || echo recovered"), "recovered");
  assert.equal(await out("true || echo nope"), "");
});

test("; sequences unconditionally and $? tracks the last command", async () => {
  assert.equal(await out("false; echo $?"), "1");
  assert.equal(await out("true; echo $?"), "0");
});

test("adversarial: && / || chain associates left-to-right like bash", async () => {
  // false && X || Y  →  X skipped, Y runs (because status is still non-zero after the skipped &&).
  assert.equal(await out("false && echo A || echo B"), "B");
  assert.equal(await out("true && echo A || echo B"), "A");
});

// ─── quoting + word splitting ────────────────────────────────────────────────────

test("single quotes are literal; double quotes expand; escapes work", async () => {
  assert.equal(await out("x=world; echo '$x'"), "$x");
  assert.equal(await out('x=world; echo "$x"'), "world");
  assert.equal(await out("echo \\$x"), "$x");
});

test("unquoted expansion word-splits; quoted keeps one field", async () => {
  assert.equal(await out('v="a b c"; printf "[%s]" $v'), "[a][b][c]");
  assert.equal(await out('v="a b c"; printf "[%s]" "$v"'), "[a b c]");
});

test("adversarial: empty unquoted expansion vanishes but quoted empty is a field", async () => {
  assert.equal(await out('printf "<%s>" $empty'), "<>"); // one render, no arg → empty
  assert.equal(await out('printf "[%s]" "$empty"'), "[]");
});

test("control (must fail if quoting is broken): single quotes do NOT expand", async () => {
  assert.notEqual(await out("x=SECRET; echo '$x'"), "SECRET");
});

// ─── parameter expansion — every operator ────────────────────────────────────────

test("parameter operators :- - := :+ + and length", async () => {
  assert.equal(await out("echo ${u:-default}"), "default");
  assert.equal(await out("x=; echo ${x:-def}"), "def"); // :- treats empty as unset
  assert.equal(await out("x=; echo ${x-def}"), ""); // - only treats truly-unset
  assert.equal(await out("echo ${u:=assigned}-${u}"), "assigned-assigned"); // := assigns
  assert.equal(await out("x=v; echo ${x:+set}"), "set");
  assert.equal(await out("echo ${u:+set}"), "");
  assert.equal(await out("x=hello; echo ${#x}"), "5");
});

test("parameter :? asserts and fails when unset", async () => {
  const r = await run("echo ${missing:?was required}");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /was required/);
});

test("prefix/suffix strip # ## % %% and substring", async () => {
  assert.equal(await out("f=a.b.c; echo ${f#*.}"), "b.c"); // shortest prefix
  assert.equal(await out("f=a.b.c; echo ${f##*.}"), "c"); // longest prefix
  assert.equal(await out("f=a.b.c; echo ${f%.*}"), "a.b"); // shortest suffix
  assert.equal(await out("f=a.b.c; echo ${f%%.*}"), "a"); // longest suffix
  assert.equal(await out("s=hello; echo ${s:1:3}"), "ell"); // substring offset:len
});

// ─── command substitution, nested ────────────────────────────────────────────────

test("$(...) substitutes and strips trailing newlines", async () => {
  assert.equal(await out("echo [$(echo hi)]"), "[hi]");
});

test("command substitution nested two deep", async () => {
  assert.equal(await out("echo $(echo $(echo $(echo deep)))"), "deep");
});

test("backticks work and interoperate with $()", async () => {
  assert.equal(await out("echo `echo $(echo x)`"), "x");
});

// ─── arithmetic ──────────────────────────────────────────────────────────────────

test("$((...)) arithmetic: precedence, vars, comparisons", async () => {
  assert.equal(await out("echo $((2 + 3 * 4))"), "14");
  assert.equal(await out("echo $(( (2 + 3) * 4 ))"), "20");
  assert.equal(await out("a=5; b=3; echo $((a * b + 1))"), "16");
  assert.equal(await out("echo $((2 ** 10))"), "1024");
  assert.equal(await out("echo $((7 / 2)) $((7 % 2))"), "3 1"); // truncating integer division
  assert.equal(await out("echo $((3 > 2)) $((2 > 3))"), "1 0");
});

test("arithmetic: assignment, increment, ternary", async () => {
  assert.equal(await out("echo $((x = 10)); echo $x"), "10\n10");
  assert.equal(await out("i=5; echo $((i++)) $((i)) $((++i))"), "5 6 7");
  assert.equal(await out("echo $((1 ? 42 : 99))"), "42");
});

test("adversarial: arithmetic does NOT eval arbitrary JS (Function is disallowed in a Worker)", async () => {
  // If the old Function()-based evaluator were still here this would leak; it must be a plain number.
  assert.equal(await out("echo $((1+1))"), "2");
  const r = await run('echo $(("foo".length))');
  assert.notEqual(r.status, 0); // rejected as a bad expression, not evaluated
});

// ─── globbing ────────────────────────────────────────────────────────────────────

const globSeed = { "a.txt": "1", "b.txt": "2", "c.md": "3", "ab.txt": "4", ".hidden": "5" };

test("glob * ? and [charclass] match files on the fs", async () => {
  assert.equal(await out("echo *.txt", globSeed), "a.txt ab.txt b.txt");
  assert.equal(await out("echo ?.txt", globSeed), "a.txt b.txt");
  assert.equal(await out("echo [ab].txt", globSeed), "a.txt b.txt");
});

test("glob: unquoted dotfiles are not matched by a leading *", async () => {
  assert.equal(await out("echo *", globSeed), "a.txt ab.txt b.txt c.md");
});

test("control: a non-matching glob stays literal (nullglob off)", async () => {
  assert.equal(await out("echo *.zzz", globSeed), "*.zzz");
});

// ─── control flow ────────────────────────────────────────────────────────────────

test("if / elif / else on command status", async () => {
  assert.equal(await out("if true; then echo A; else echo B; fi"), "A");
  assert.equal(await out("if false; then echo A; elif true; then echo C; else echo B; fi"), "C");
});

test("for over a word list, and for over $@", async () => {
  assert.equal(await out("for x in a b c; do echo $x; done"), "a\nb\nc");
  assert.equal(await out("set -- p q; for x; do echo $x; done"), "p\nq");
});

test("while loop with arithmetic condition", async () => {
  assert.equal(await out("i=0; while [ $i -lt 3 ]; do echo $i; i=$((i+1)); done"), "0\n1\n2");
});

test("until loop", async () => {
  assert.equal(await out("i=0; until [ $i -ge 3 ]; do echo $i; i=$((i+1)); done"), "0\n1\n2");
});

test("case with glob patterns and alternation", async () => {
  assert.equal(await out("case hello in h*) echo starts-h;; *) echo other;; esac"), "starts-h");
  assert.equal(await out("case bar in foo|bar) echo matched;; esac"), "matched");
});

test("functions: definition, positional params, return status", async () => {
  assert.equal(await out("greet() { echo hi $1; }; greet world"), "hi world");
  assert.equal((await run("f() { return 3; }; f")).status, 3);
});

test("break and continue in loops", async () => {
  assert.equal(
    await out("for i in 1 2 3 4; do if [ $i = 3 ]; then break; fi; echo $i; done"),
    "1\n2",
  );
  assert.equal(
    await out("for i in 1 2 3; do if [ $i = 2 ]; then continue; fi; echo $i; done"),
    "1\n3",
  );
});

// ─── set -e / -u / pipefail ──────────────────────────────────────────────────────

test("set -e stops the script at the first failing command", async () => {
  assert.equal(await out("set -e; echo before; false; echo after"), "before");
});

test("set -u makes referencing an unset variable an error", async () => {
  const r = await run("set -u; echo $definitely_unset");
  assert.notEqual(r.status, 0);
});

test("control: WITHOUT set -u an unset variable is just empty", async () => {
  const r = await run("echo [$definitely_unset]");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "[]");
});

// ─── redirections ────────────────────────────────────────────────────────────────

test("> writes, >> appends, < reads a file", async () => {
  const r = await run("echo one > f; echo two >> f; cat f");
  assert.equal(r.stdout, "one\ntwo");
  assert.equal(await runOnce("wc -l < f", { f: "a\nb\nc\n" }).then((x) => x.stdout.trim()), "3");
});

test("here-string <<< and here-doc <<", async () => {
  assert.equal(await out("cat <<< hello"), "hello");
  assert.equal(await out("cat <<EOF\nline1\nline2\nEOF"), "line1\nline2");
});

test("2> captures stderr; 2>&1 folds it into stdout", async () => {
  // `ls` of a missing path writes to stderr; redirecting it away leaves stdout empty.
  const r = await run("ls nope 2> err; cat err");
  assert.match(r.stdout, /No such file/);
  const merged = await run("ls nope 2>&1");
  assert.match(merged.stdout, /No such file/);
});

test("adversarial: > truncates, it does not append", async () => {
  const r = await run("echo first > f; echo second > f; cat f");
  assert.equal(r.stdout, "second");
});

// ─── code-runtime hook (node/python/js) ──────────────────────────────────────────

test("node/python/js route source to the exec hook", async () => {
  const seen: Array<[string, string]> = [];
  const hooks: ShellHooks = {
    exec: async (lang, src) => {
      seen.push([lang, src]);
      return { stdout: `ran ${lang}\n`, stderr: "", status: 0 };
    },
  };
  assert.equal(await out("node -c 'console.log(1)'", {}, hooks), "ran node");
  assert.equal(await out("python -c 'print(1)'", {}, hooks), "ran python");
  assert.equal(await out("python3 -c 'x'", {}, hooks), "ran python");
  assert.equal(await out("js -c '1+1'", {}, hooks), "ran javascript");
  assert.deepEqual(
    seen.map((s) => s[0]),
    ["node", "python", "python", "javascript"],
  );
});

test("code runtimes read a script from stdin when no -c is given", async () => {
  const hooks: ShellHooks = { exec: async (_l, src) => ({ stdout: src, stderr: "", status: 0 }) };
  assert.equal(await out("echo 'print(42)' | python", {}, hooks), "print(42)");
});

test("without an exec hook the code runtimes fail cleanly (never crash)", async () => {
  const r = await run("python -c 'print(1)'");
  assert.equal(r.status, 127);
  assert.match(r.stderr, /no code runtime is wired/);
});

// ─── strftime %A and LC_TIME ──────────────────────────────────────────────────

// The C-locale default is oracle-checked in coreutils-oracle.test.ts against the real `date` under
// `LC_ALL=C`. This is the other half: POSIX says `%A` follows `LC_TIME`, so exporting a locale must
// actually change the name. Asserted against the CLDR Spanish weekday names written out here — a list
// this repo did not derive — rather than against whatever our formatter returns, so the test cannot
// pass by agreeing with a bug (docs/operations/ENGINEERING_LESSONS.md: "a test written from current output
// locks the bug in").
const ES_WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const C_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

test("date +%A: unset LC_TIME is the C locale, not the machine's", async () => {
  const got = (await out("date +%A")).trim();
  assert.ok(C_WEEKDAYS.includes(got), got);
});

test("date +%A: LC_ALL / LC_TIME / LANG select the weekday names, in POSIX precedence", async () => {
  const es = (await out("LC_ALL=es_ES.UTF-8 date +%A")).trim();
  assert.ok(ES_WEEKDAYS.includes(es), es);
  assert.ok(ES_WEEKDAYS.includes((await out("LC_TIME=es-ES date +%A")).trim()));
  assert.ok(ES_WEEKDAYS.includes((await out("LANG=es_MX date +%A")).trim()));
  // LC_ALL wins over both, and LC_TIME wins over LANG.
  assert.ok(C_WEEKDAYS.includes((await out("LC_ALL=C LANG=es_ES.UTF-8 date +%A")).trim()));
  assert.ok(C_WEEKDAYS.includes((await out("LC_TIME=POSIX LANG=es_ES.UTF-8 date +%A")).trim()));
});

test("date +%A: a locale name Intl cannot parse degrades to C, it does not throw", async () => {
  const r = await run("LC_ALL=nonsense_locale.WEIRD date +%A");
  assert.equal(r.status, 0);
  assert.ok(C_WEEKDAYS.includes(r.stdout.trim()), r.stdout);
});

test("date: %A agrees with the day %d numbers", async () => {
  // The name and the number must come from the same calendar. Formatting `d` in some other zone to get
  // its name is how they drift; both here read the host-local day.
  const [day, name] = (await out("LC_ALL=es_ES.UTF-8 date '+%d %A'")).trim().split(" ");
  const d = new Date();
  assert.equal(day, String(d.getDate()).padStart(2, "0"));
  assert.equal(name, ES_WEEKDAYS[d.getDay()]);
});
