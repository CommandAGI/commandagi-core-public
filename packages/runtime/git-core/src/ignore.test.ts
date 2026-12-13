// git's `.gitignore` rules as git documents them (gitignore(5)): the cases the shared scenario
// (tests/workbench/git-scenario.mjs) does not put in a repository, because they are about the matcher alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ignored, parseIgnore, type IgnoreFile } from "./ignore";

const at = (base: string, text: string): IgnoreFile => ({ base, rules: parseIgnore(text) });
const says = (path: string, files: IgnoreFile[], isDir = false) => ignored(path, files, isDir);

test("a name without a slash matches at any level; a pattern with one is anchored to its .gitignore", () => {
    const root = [at("", "*.log\nbuild/\nsub/only.txt\n/docs/")];
    assert.equal(says("debug.log", root), true);
    assert.equal(says("deep/down/debug.log", root), true, "no slash: a file name at any level");
    assert.equal(says("build", root, true), true);
    assert.equal(says("build/out.bin", root), true, "a folder rule excludes what is under it");
    assert.equal(says("x/build/out.bin", root), true);
    assert.equal(says("sub/only.txt", root), true, "anchored: that path below the .gitignore");
    assert.equal(says("deep/sub/only.txt", root), false, "and not the same name deeper");
    assert.equal(says("docs/a.md", root), true);
    assert.equal(says("sub/docs/a.md", root), false, "a leading slash anchors too");
    assert.equal(says("build.bin", root), false, "a trailing slash is a folder only");
});

test("the last matching rule decides, and a deeper .gitignore wins over a shallower one", () => {
    assert.equal(says("keep.log", [at("", "*.log\n!keep.log\n")]), false, "! re-includes");
    assert.equal(says("keep.log", [at("", "!keep.log\n*.log\n")]), true, "the last rule of one file wins");
    const two = [at("", "*.log\n"), at("app", "!keep.log\n")];
    assert.equal(says("app/keep.log", two), false, "a deeper .gitignore re-includes");
    assert.equal(says("keep.log", two), true, "outside the folder, the top's rule still holds");
});

test("a file under an excluded folder stays excluded, whatever a rule inside it says", () => {
    assert.equal(says("build/keep.txt", [at("", "build/\n"), at("build", "!keep.txt\n")]), true, "git never reads the .gitignore inside");
    assert.equal(says("build/keep.txt", [at("", "build/*\n!build/keep.txt\n")]), false, "build/* excludes the entries, not the folder: the file can come back");
});

test("`**` crosses folders, the other wildcards do not", () => {
    assert.equal(says("a/b/c.txt", [at("", "**/c.txt\n")]), true);
    assert.equal(says("c.txt", [at("", "**/c.txt\n")]), true, "**/ is zero or more folders");
    assert.equal(says("a/b/c.txt", [at("", "a/**/c.txt\n")]), true);
    assert.equal(says("a/b/x/c.txt", [at("", "a/**/c.txt\n")]), true);
    assert.equal(says("a/x.txt", [at("", "a/**\n")]), true, "a/** is everything inside a");
    assert.equal(says("a", [at("", "a/**\n")], true), false, "and not a itself");
    assert.equal(says("a/b.txt", [at("", "a/*.txt\n")]), true);
    assert.equal(says("a/b/c.txt", [at("", "a/*.txt\n")]), false, "* stops at a folder");
    assert.equal(says("a/x1.txt", [at("", "a/x?.txt\n")]), true);
    assert.equal(says("a/x12.txt", [at("", "a/x?.txt\n")]), false);
    assert.equal(says("a/b.txt", [at("", "a/[a-c].txt\n")]), true);
    assert.equal(says("a/z.txt", [at("", "a/[!a-c].txt\n")]), true);
});

test("comments, blank lines and trailing spaces are nothing; a backslash quotes the special characters", () => {
    const root = [at("", "# a comment\n\n   \nname.txt   \n\\#hash.txt\n\\!bang.txt\n")];
    assert.equal(says("name.txt", root), true);
    assert.equal(says("name.txt ", root), false, "a trailing space is dropped");
    assert.equal(says("#hash.txt", root), true);
    assert.equal(says("!bang.txt", root), true, "a quoted ! is a name, not a re-include");
    assert.equal(says("a#hash.txt", root), false);
});
