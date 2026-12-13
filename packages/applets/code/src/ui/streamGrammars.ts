import { StreamLanguage, type StreamParser, type StringStream } from "@codemirror/language";

// ── Shared helpers ───────────────────────────────────────────────────────────────────────────

function readQuoted(stream: StringStream, quote: '"' | "'", escapes: boolean): void {
  stream.next(); // consume opening quote
  while (!stream.eol()) {
    const ch = stream.next();
    if (escapes && ch === "\\") {
      stream.next();
      continue;
    }
    if (ch === quote) return;
  }
}

function readMultilineBasic(stream: StringStream, delim: '"""' | "'''", escapes: boolean): boolean {
  const re = delim === '"""' ? /^"{3,5}/ : /^'{3,5}/;
  while (!stream.eol()) {
    if (escapes && stream.peek() === "\\") {
      stream.next();
      stream.next();
      continue;
    }
    if (stream.match(re)) return true;
    stream.next();
  }
  return false;
}

function wordSet(words: readonly string[]): ReadonlySet<string> {
  return new Set(words);
}

// ── 1. TOML ──────────────────────────────────────────────────────────────────────────────────

interface TomlState {
  mlQuote: '"""' | "'''" | null;
  inHeader: boolean;
  containers: Array<"[" | "{">;
  expecting: "key" | "value";
}

const TOML_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?(?![A-Za-z0-9_-])/;
const TOML_TIME_RE = /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?![A-Za-z0-9_-])/;
const TOML_NUMBER_RE =
  /^(?:0x[0-9a-fA-F](?:_?[0-9a-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|[+-]?(?:inf|nan)\b|[+-]?\d(?:_?\d)*(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?)/;

const tomlParser: StreamParser<TomlState> = {
  name: "toml",
  languageData: { commentTokens: { line: "#" } },
  startState: () => ({
    mlQuote: null,
    inHeader: false,
    containers: [],
    expecting: "key",
  }),
  copyState: (state) => ({
    ...state,
    containers: state.containers.slice(),
  }),
  blankLine(state) {
    if (!state.mlQuote && state.containers.length === 0) {
      state.inHeader = false;
      state.expecting = "key";
    }
  },
  token(stream, state) {
    if (state.mlQuote) {
      const closed = readMultilineBasic(stream, state.mlQuote, state.mlQuote === '"""');
      if (closed) state.mlQuote = null;
      return "string";
    }

    if (stream.sol()) {
      state.inHeader = false;
      if (state.containers.length === 0) state.expecting = "key";
    }

    if (stream.eatSpace()) return null;

    if (stream.peek() === "#") {
      stream.skipToEnd();
      return "comment";
    }

    // Table header: [tool.pytest.ini_options] or [[project.authors]]
    if (state.containers.length === 0 && !state.inHeader && state.expecting === "key") {
      if (stream.match("[[") || stream.match("[")) {
        state.inHeader = true;
        return "bracket";
      }
    }

    if (state.inHeader) {
      if (stream.match("]]") || stream.match("]")) {
        state.inHeader = false;
        return "bracket";
      }
      if (stream.eat(".")) return "punctuation";
      if (stream.peek() === '"') {
        readQuoted(stream, '"', true);
        return "labelName";
      }
      if (stream.peek() === "'") {
        readQuoted(stream, "'", false);
        return "labelName";
      }
      if (stream.match(/^[A-Za-z0-9_-]+/)) return "labelName";
      stream.next();
      return null;
    }

    // Key position (top-level or inside an inline table `{ ... }`)
    if (state.expecting === "key") {
      if (stream.eat("}")) {
        if (state.containers.at(-1) === "{") state.containers.pop();
        state.expecting = state.containers.length > 0 ? "value" : "key";
        return "bracket";
      }
      if (stream.eat("=")) {
        state.expecting = "value";
        return "operator";
      }
      if (stream.eat(".")) return "punctuation";
      if (stream.peek() === '"') {
        readQuoted(stream, '"', true);
        return "propertyName.definition";
      }
      if (stream.peek() === "'") {
        readQuoted(stream, "'", false);
        return "propertyName.definition";
      }
      if (stream.match(/^[A-Za-z0-9_-]+/)) return "propertyName.definition";
      stream.next();
      return null;
    }

    // Value position
    if (stream.match('"""')) {
      const closed = readMultilineBasic(stream, '"""', true);
      if (!closed) state.mlQuote = '"""';
      return "string";
    }
    if (stream.match("'''")) {
      const closed = readMultilineBasic(stream, "'''", false);
      if (!closed) state.mlQuote = "'''";
      return "string";
    }
    if (stream.peek() === '"') {
      readQuoted(stream, '"', true);
      return "string";
    }
    if (stream.peek() === "'") {
      readQuoted(stream, "'", false);
      return "string";
    }

    if (stream.eat("[")) {
      state.containers.push("[");
      state.expecting = "value";
      return "bracket";
    }
    if (stream.eat("]")) {
      if (state.containers.at(-1) === "[") state.containers.pop();
      return "bracket";
    }
    if (stream.eat("{")) {
      state.containers.push("{");
      state.expecting = "key";
      return "bracket";
    }
    if (stream.eat("}")) {
      if (state.containers.at(-1) === "{") state.containers.pop();
      return "bracket";
    }
    if (stream.eat(",")) {
      state.expecting = state.containers.at(-1) === "{" ? "key" : "value";
      return "punctuation";
    }
    if (stream.eat("=")) return "operator";

    if (stream.match(/^(?:true|false)\b/)) return "bool";
    if (stream.match(TOML_DATE_RE) || stream.match(TOML_TIME_RE)) return "atom";
    if (stream.match(TOML_NUMBER_RE)) return "number";

    stream.next();
    return null;
  },
};

// ── 2. Shell / Dotenv (.sh, .bash, .zsh, .env) ───────────────────────────────────────────────

interface ShellState {
  inQuote: '"' | "'" | null;
}

const SHELL_KEYWORDS = wordSet([
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "for",
  "in",
  "do",
  "done",
  "while",
  "until",
  "case",
  "esac",
  "select",
  "function",
  "return",
  "break",
  "continue",
  "export",
  "local",
  "readonly",
  "declare",
  "typeset",
  "unset",
  "shift",
  "source",
  "eval",
  "exec",
  "trap",
  "set",
  "exit",
]);

const SHELL_BUILTINS = wordSet([
  "echo",
  "printf",
  "cd",
  "pwd",
  "read",
  "test",
  "alias",
  "unalias",
  "command",
  "builtin",
  "type",
  "which",
  "pushd",
  "popd",
  "dirs",
  "umask",
  "wait",
  "kill",
  "jobs",
  "fg",
  "bg",
]);

const SHELL_VAR_RE = /^\$(?:\{[^}]*\}|[A-Za-z_]\w*|[0-9@*?$#!_-])/;

const shellParser: StreamParser<ShellState> = {
  name: "shell",
  languageData: { commentTokens: { line: "#" } },
  startState: () => ({ inQuote: null }),
  token(stream, state) {
    if (state.inQuote === '"') {
      if (stream.peek() === '"') {
        stream.next();
        state.inQuote = null;
        return "string";
      }
      if (stream.peek() === "\\") {
        stream.next();
        stream.next();
        return "string";
      }
      if (stream.match(SHELL_VAR_RE)) return "variableName.special";
      while (!stream.eol()) {
        const ch = stream.peek();
        if (ch === '"' || ch === "\\") break;
        if (ch === "$" && SHELL_VAR_RE.test(stream.string.slice(stream.pos))) break;
        stream.next();
      }
      return "string";
    }

    if (state.inQuote === "'") {
      while (!stream.eol()) {
        if (stream.next() === "'") {
          state.inQuote = null;
          break;
        }
      }
      return "string";
    }

    if (stream.eatSpace()) return null;

    // Shebang or comment (only when at start of line or after whitespace/separator)
    if (stream.peek() === "#") {
      const prev = stream.pos > 0 ? (stream.string[stream.pos - 1] ?? "") : "";
      if (stream.pos === 0 && stream.string.startsWith("#!")) {
        stream.skipToEnd();
        return "meta";
      }
      if (stream.pos === 0 || /[\s;|&(]/.test(prev)) {
        stream.skipToEnd();
        return "comment";
      }
    }

    if (stream.eat('"')) {
      state.inQuote = '"';
      return "string";
    }
    if (stream.eat("'")) {
      state.inQuote = "'";
      return "string";
    }
    if (stream.eat("`")) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === "\\") {
          stream.next();
          continue;
        }
        if (ch === "`") break;
      }
      return "string.special";
    }

    if (stream.match(/^\$\(/)) return "bracket";
    if (stream.match(SHELL_VAR_RE)) return "variableName.special";

    // Key assignment (`FOO=bar` or `export FOO="bar"` — great for .env and shell scripts)
    if (stream.match(/^[A-Za-z_]\w*(?==)/)) return "propertyName.definition";

    // Operators and redirections
    if (stream.match(/^(?:&&|\|\||;;|<<-?|>>|>&|<&|==|!=|=~|[|&;=<>!])/)) return "operator";
    if (stream.match(/^[()[\]{}]/)) return "bracket";

    // CLI flags after whitespace (`--frozen-lockfile`, `-rf`)
    if (
      (stream.pos === 0 || /\s/.test(stream.string[stream.pos - 1] ?? "")) &&
      stream.match(/^--?[A-Za-z][A-Za-z0-9_-]*/)
    ) {
      return "meta";
    }

    // Numbers
    if (stream.match(/^-?\d+(?:\.\d+)?(?=$|[\s;|&)\]}])/)) return "number";

    // Keywords / builtins / booleans
    if (stream.match(/^[A-Za-z_]\w*/)) {
      const word = stream.current();
      if (word === "true" || word === "false") return "bool";
      if (SHELL_KEYWORDS.has(word)) return "keyword";
      if (SHELL_BUILTINS.has(word)) return "variableName.standard";
      return null;
    }

    stream.next();
    return null;
  },
};

// ── 3. INI / Config (.ini, .cfg, .conf, .properties, .gitconfig, .editorconfig) ──────────────

interface IniState {
  afterSep: boolean;
  inSection: boolean;
}

const iniParser: StreamParser<IniState> = {
  name: "ini",
  languageData: { commentTokens: { line: "#" } },
  startState: () => ({ afterSep: false, inSection: false }),
  token(stream, state) {
    if (stream.sol()) {
      state.afterSep = false;
      state.inSection = false;
    }

    if (stream.eatSpace()) return null;

    if (stream.peek() === "#" || stream.peek() === ";") {
      const prev = stream.pos > 0 ? (stream.string[stream.pos - 1] ?? "") : "";
      if (stream.pos === 0 || /\s/.test(prev)) {
        stream.skipToEnd();
        return "comment";
      }
    }

    if (!state.afterSep && !state.inSection && stream.eat("[")) {
      state.inSection = true;
      return "bracket";
    }

    if (state.inSection) {
      if (stream.eat("]")) {
        state.inSection = false;
        return "bracket";
      }
      if (stream.peek() === '"') {
        readQuoted(stream, '"', true);
        return "string";
      }
      if (stream.match(/^[^\]"\s]+/)) return "labelName";
      stream.next();
      return null;
    }

    if (!state.afterSep) {
      if (stream.eat("=") || stream.eat(":")) {
        state.afterSep = true;
        return "operator";
      }
      if (stream.match(/^[^=:\s#;]+/)) return "propertyName.definition";
      stream.next();
      return null;
    }

    // Value side
    if (stream.peek() === '"') {
      readQuoted(stream, '"', true);
      return "string";
    }
    if (stream.peek() === "'") {
      readQuoted(stream, "'", false);
      return "string";
    }
    if (stream.match(/^(?:\$\{[^}]*\}|%\([^)]+\)[a-z])/)) return "variableName.special";
    if (stream.match(/^(?:true|false|yes|no|on|off)\b/i)) return "bool";
    if (stream.match(/^[+-]?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/)) return "number";
    if (stream.eat(",")) return "punctuation";

    stream.next();
    return null;
  },
};

// ── 4. Dockerfile ────────────────────────────────────────────────────────────────────────────

interface DockerfileState {
  expectInstruction: boolean;
  continued: boolean;
  inQuote: '"' | "'" | null;
}

const DOCKERFILE_INSTRUCTIONS =
  /^(?:FROM|RUN|CMD|LABEL|MAINTAINER|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)\b/i;

const dockerfileParser: StreamParser<DockerfileState> = {
  name: "dockerfile",
  languageData: { commentTokens: { line: "#" } },
  startState: () => ({ expectInstruction: true, continued: false, inQuote: null }),
  blankLine(state) {
    state.expectInstruction = !state.continued;
    state.continued = false;
  },
  token(stream, state) {
    if (stream.sol()) {
      state.expectInstruction = !state.continued;
      state.continued = false;
    }

    if (state.inQuote === '"') {
      if (stream.peek() === '"') {
        stream.next();
        state.inQuote = null;
        return "string";
      }
      if (stream.peek() === "\\") {
        stream.next();
        stream.next();
        return "string";
      }
      if (stream.match(SHELL_VAR_RE)) return "variableName.special";
      while (!stream.eol()) {
        const ch = stream.peek();
        if (ch === '"' || ch === "\\") break;
        if (ch === "$" && SHELL_VAR_RE.test(stream.string.slice(stream.pos))) break;
        stream.next();
      }
      return "string";
    }

    if (state.inQuote === "'") {
      while (!stream.eol()) {
        if (stream.next() === "'") {
          state.inQuote = null;
          break;
        }
      }
      return "string";
    }

    if (stream.eatSpace()) return null;

    if (stream.peek() === "#") {
      if (stream.pos === 0 && stream.match(/^#\s*(?:syntax|escape|check)\s*=.*/i)) {
        return "meta";
      }
      const prev = stream.pos > 0 ? (stream.string[stream.pos - 1] ?? "") : "";
      if (stream.pos === 0 || /\s/.test(prev)) {
        stream.skipToEnd();
        return "comment";
      }
    }

    if (state.expectInstruction) {
      state.expectInstruction = false;
      if (stream.match(DOCKERFILE_INSTRUCTIONS)) return "keyword";
    }

    if (stream.match(/^\\$/)) {
      state.continued = true;
      return "operator";
    }

    if (stream.eat('"')) {
      state.inQuote = '"';
      return "string";
    }
    if (stream.eat("'")) {
      state.inQuote = "'";
      return "string";
    }

    if (stream.match(SHELL_VAR_RE)) return "variableName.special";
    if (stream.match(/^--[A-Za-z0-9_-]+=?/)) return "propertyName.definition";
    if (stream.match(/^AS\b/i)) return "keyword";
    if (stream.match(/^[A-Za-z_]\w*(?==)/)) return "propertyName.definition";
    if (stream.match(/^(?:&&|\|\||[|;=])/)) return "operator";
    if (stream.match(/^[\[\],]/)) return "bracket";
    if (stream.match(/^\d+(?:\.\d+)?(?=$|[\s,\]/])/)) return "number";

    stream.next();
    return null;
  },
};

// ── 5. Makefile ──────────────────────────────────────────────────────────────────────────────

interface MakefileState {
  inRecipe: boolean;
  recipeStart: boolean;
}

const MAKE_DIRECTIVES =
  /^(?:-?include|sinclude|ifeq|ifneq|ifdef|ifndef|else|endif|define|endef|undefine|override|export|unexport|private|vpath)\b/;
const MAKE_SPECIAL_TARGETS =
  /^\.(?:PHONY|DEFAULT|PRECIOUS|INTERMEDIATE|SECONDARY|SECONDEXPANSION|DELETE_ON_ERROR|IGNORE|LOW_RESOLUTION_TIME|SILENT|EXPORT_ALL_VARIABLES|NOTPARALLEL|ONESHELL|POSIX|SUFFIXES)\b/;
const MAKE_VAR_RE = /^\$(?:\([^)]*\)|\{[^}]*\}|[$@<^*?+|A-Za-z0-9])/;

const makefileParser: StreamParser<MakefileState> = {
  name: "makefile",
  languageData: { commentTokens: { line: "#" } },
  startState: () => ({ inRecipe: false, recipeStart: false }),
  token(stream, state) {
    if (stream.sol()) {
      state.inRecipe = stream.peek() === "\t";
      state.recipeStart = state.inRecipe;
      if (state.inRecipe) {
        stream.eatSpace();
        return null;
      }
    }

    if (stream.eatSpace()) return null;

    if (stream.peek() === "#") {
      stream.skipToEnd();
      return "comment";
    }

    if (state.inRecipe && state.recipeStart) {
      state.recipeStart = false;
      if (stream.match(/^[@+-]+/)) return "meta";
    }

    if (stream.match(MAKE_VAR_RE)) return "variableName.special";

    if (stream.peek() === '"') {
      readQuoted(stream, '"', true);
      return "string";
    }
    if (stream.peek() === "'") {
      readQuoted(stream, "'", false);
      return "string";
    }

    if (!state.inRecipe && stream.pos === 0) {
      if (stream.match(MAKE_DIRECTIVES)) return "keyword";
      if (stream.match(MAKE_SPECIAL_TARGETS)) return "meta";
      if (stream.match(/^[A-Za-z0-9_.-]+(?=\s*(?:::=|:=|\+=|\?=|!=|=))/)) {
        return "propertyName.definition";
      }
      if (stream.match(/^[^\s:#=]+(?=\s*:(?!=))/)) return "labelName";
    }

    if (stream.match(/^(?:::=|:=|\+=|\?=|!=|&&|\|\||[=:;|\\])/)) return "operator";
    if (stream.match(/^[()[\]{}]/)) return "bracket";

    stream.next();
    return null;
  },
};

// ── 6. Shared configurable grammar for C-like & scripting languages ──────────────────────────

interface WordGrammarConfig {
  name: string;
  lineComment: string;
  lineComments: readonly string[];
  blockComment?: readonly [string, string];
  nestBlockComments?: boolean;
  tripleDoubleQuote?: boolean;
  singleQuoteStrings?: boolean;
  luaLongBrackets?: boolean;
  rubyBlockComment?: boolean;
  hashDirectives?: boolean;
  annotations?: boolean;
  dollarVars?: boolean;
  rubyVars?: boolean;
  rubySymbols?: boolean;
  phpTags?: boolean;
  hclAttrs?: boolean;
  keywords: ReadonlySet<string>;
  types?: ReadonlySet<string>;
  atoms: ReadonlySet<string>;
  builtins?: ReadonlySet<string>;
}

interface WordGrammarState {
  blockCommentDepth: number;
  inTripleQuote: boolean;
  luaBracketLevel: number; // -1 when inactive
  luaBracketToken: "string" | "comment" | null;
  inRubyBlockComment: boolean;
}

function matchLuaOpenBracket(stream: StringStream): number {
  const m = stream.match(/^\[(=*)\[/);
  if (!m || typeof m === "boolean") return -1;
  return (m[1] ?? "").length;
}

function scanLuaLongBracket(stream: StringStream, level: number): boolean {
  const closing = "]" + "=".repeat(level) + "]";
  while (!stream.eol()) {
    if (stream.match(closing)) return true;
    stream.next();
  }
  return false;
}

function createWordParser(cfg: WordGrammarConfig): StreamParser<WordGrammarState> {
  const blockOpen = cfg.blockComment?.[0] ?? null;
  const blockClose = cfg.blockComment?.[1] ?? null;
  return {
    name: cfg.name,
    languageData: {
      commentTokens: {
        line: cfg.lineComment,
        ...(cfg.blockComment ? { block: { open: cfg.blockComment[0], close: cfg.blockComment[1] } } : {}),
      },
    },
    startState: () => ({
      blockCommentDepth: 0,
      inTripleQuote: false,
      luaBracketLevel: -1,
      luaBracketToken: null,
      inRubyBlockComment: false,
    }),
    token(stream, state) {
      if (state.inRubyBlockComment) {
        if (stream.sol() && stream.match(/^=end\b/)) {
          state.inRubyBlockComment = false;
        }
        stream.skipToEnd();
        return "comment";
      }

      if (state.luaBracketLevel >= 0) {
        const tok = state.luaBracketToken ?? "string";
        if (scanLuaLongBracket(stream, state.luaBracketLevel)) {
          state.luaBracketLevel = -1;
          state.luaBracketToken = null;
        }
        return tok;
      }

      if (state.blockCommentDepth > 0 && blockOpen && blockClose) {
        while (!stream.eol()) {
          if (cfg.nestBlockComments && stream.match(blockOpen)) {
            state.blockCommentDepth++;
            continue;
          }
          if (stream.match(blockClose)) {
            state.blockCommentDepth--;
            if (state.blockCommentDepth === 0) break;
            continue;
          }
          stream.next();
        }
        return "comment";
      }

      if (state.inTripleQuote) {
        if (readMultilineBasic(stream, '"""', true)) state.inTripleQuote = false;
        return "string";
      }

      if (stream.eatSpace()) return null;

      // PHP open/close tags
      if (cfg.phpTags && (stream.match(/^<\?(?:php|=)?/i) || stream.match(/^\?>/))) {
        return "meta";
      }

      // Ruby =begin ... =end block comment
      if (cfg.rubyBlockComment && stream.sol() && stream.match(/^=begin\b/)) {
        state.inRubyBlockComment = true;
        stream.skipToEnd();
        return "comment";
      }

      // Lua long block comments --[[ ... ]] / --[=[ ... ]=]
      if (cfg.luaLongBrackets && stream.match(/^--(?=\[=*\[)/)) {
        const level = matchLuaOpenBracket(stream);
        if (level >= 0) {
          if (!scanLuaLongBracket(stream, level)) {
            state.luaBracketLevel = level;
            state.luaBracketToken = "comment";
          }
          return "comment";
        }
      }

      // Line comments
      for (const prefix of cfg.lineComments) {
        if (stream.match(prefix)) {
          stream.skipToEnd();
          return "comment";
        }
      }

      // Block comments
      if (blockOpen && blockClose && stream.match(blockOpen)) {
        state.blockCommentDepth = 1;
        while (!stream.eol()) {
          if (cfg.nestBlockComments && stream.match(blockOpen)) {
            state.blockCommentDepth++;
            continue;
          }
          if (stream.match(blockClose)) {
            state.blockCommentDepth--;
            if (state.blockCommentDepth === 0) break;
            continue;
          }
          stream.next();
        }
        return "comment";
      }

      // Preprocessor directives (#if, #region, #available)
      if (cfg.hashDirectives && stream.match(/^#[A-Za-z_]\w*/)) return "meta";

      // Triple-quoted strings
      if (cfg.tripleDoubleQuote && stream.match('"""')) {
        if (!readMultilineBasic(stream, '"""', true)) state.inTripleQuote = true;
        return "string";
      }

      // C# verbatim / interpolated prefixes (@"...", $"...", $@"...")
      if (cfg.name === "csharp" && stream.match(/^(?:@\$|\$@|@|\$)(?=")/)) {
        readQuoted(stream, '"', true);
        return "string";
      }

      // Lua long bracket strings [[ ... ]] / [=[ ... ]=]
      if (cfg.luaLongBrackets && stream.peek() === "[") {
        const level = matchLuaOpenBracket(stream);
        if (level >= 0) {
          if (!scanLuaLongBracket(stream, level)) {
            state.luaBracketLevel = level;
            state.luaBracketToken = "string";
          }
          return "string";
        }
      }

      // Quoted strings
      if (stream.peek() === '"') {
        readQuoted(stream, '"', true);
        return "string";
      }
      if (cfg.singleQuoteStrings !== false && stream.peek() === "'") {
        readQuoted(stream, "'", true);
        return "string";
      }

      // Annotations / decorators (@Override, @MainActor)
      if (cfg.annotations && stream.match(/^@[A-Za-z_]\w*/)) return "meta";

      // Ruby instance/class/global vars (@foo, @@foo, $foo)
      if (cfg.rubyVars && stream.match(/^(?:@@?|[$])[A-Za-z_]\w*/)) return "variableName.special";

      // Ruby symbols (:foo)
      if (cfg.rubySymbols && stream.match(/^:[A-Za-z_]\w*[?!]?/)) return "atom";

      // Dollar variables ($foo, $fn)
      if (cfg.dollarVars && stream.match(/^\$[A-Za-z_]\w*/)) return "variableName.special";

      // Numbers (hex, oct, bin, floats, underscores, numeric suffixes)
      if (
        stream.match(
          /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)(?:[uUlLfFdDmM]+)?/,
        )
      ) {
        return "number";
      }

      // HCL attribute keys before `=` (not `==`)
      if (cfg.hclAttrs && stream.match(/^[A-Za-z_][A-Za-z0-9_-]*(?=\s*=(?!=))/)) {
        return "propertyName.definition";
      }

      // Identifiers, keywords, atoms, types, builtins
      if (stream.match(/^[A-Za-z_]\w*/)) {
        const word = stream.current();
        if (cfg.atoms.has(word)) return "bool";
        if (cfg.keywords.has(word)) return "keyword";
        if (cfg.types?.has(word)) return "typeName";
        if (cfg.builtins?.has(word)) return "typeName";
        if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && cfg.types) return "typeName";
        return "variableName";
      }

      if (stream.match(/^[()[\]{}]/)) return "bracket";
      if (stream.match(/^(?:===|!==|==|!=|<=|>=|&&|\|\||=>|->|\.\.\.|\.\.|::|\+=|-=|\*=|\/=|\?\?|[+\-*/%&|^~!=<>?:])/)) {
        return "operator";
      }
      if (stream.match(/^[,;.]/)) return "punctuation";

      stream.next();
      return null;
    },
  };
}

const kotlinParser = createWordParser({
  name: "kotlin",
  lineComment: "//",
  lineComments: ["//"],
  blockComment: ["/*", "*/"],
  nestBlockComments: true,
  tripleDoubleQuote: true,
  annotations: true,
  keywords: wordSet([
    "fun", "val", "var", "class", "interface", "object", "data", "sealed", "enum", "companion",
    "override", "open", "abstract", "final", "private", "protected", "public", "internal",
    "inline", "noinline", "crossinline", "reified", "suspend", "if", "else", "when", "for",
    "while", "do", "return", "break", "continue", "try", "catch", "finally", "throw", "package",
    "import", "as", "is", "in", "by", "where", "typealias", "init", "constructor", "get", "set",
    "lateinit", "const", "vararg", "tailrec", "operator", "infix", "external", "expect", "actual",
    "this", "super", "out",
  ]),
  types: wordSet([
    "Int", "Long", "Short", "Byte", "Float", "Double", "Boolean", "Char", "String", "Unit",
    "Nothing", "Any", "List", "MutableList", "Map", "MutableMap", "Set", "MutableSet", "Array",
    "Pair", "Triple", "Result", "Sequence",
  ]),
  atoms: wordSet(["true", "false", "null"]),
});

const swiftParser = createWordParser({
  name: "swift",
  lineComment: "//",
  lineComments: ["//"],
  blockComment: ["/*", "*/"],
  nestBlockComments: true,
  tripleDoubleQuote: true,
  hashDirectives: true,
  annotations: true,
  keywords: wordSet([
    "func", "let", "var", "class", "struct", "enum", "protocol", "extension", "actor",
    "typealias", "associatedtype", "init", "deinit", "subscript", "import", "public", "private",
    "fileprivate", "internal", "open", "static", "final", "override", "mutating", "nonmutating",
    "lazy", "weak", "unowned", "async", "await", "throws", "rethrows", "try", "catch", "throw",
    "do", "if", "else", "guard", "switch", "case", "default", "where", "for", "in", "while",
    "repeat", "break", "continue", "fallthrough", "return", "defer", "as", "is", "inout", "some",
    "any", "self", "Self", "super",
  ]),
  types: wordSet([
    "Int", "UInt", "Double", "Float", "Bool", "String", "Character", "Void", "Any", "AnyObject",
    "Array", "Dictionary", "Set", "Optional", "Result", "Error", "Never",
  ]),
  atoms: wordSet(["true", "false", "nil"]),
});

const csharpParser = createWordParser({
  name: "csharp",
  lineComment: "//",
  lineComments: ["//"],
  blockComment: ["/*", "*/"],
  tripleDoubleQuote: true,
  hashDirectives: true,
  keywords: wordSet([
    "namespace", "using", "class", "struct", "record", "interface", "enum", "delegate", "event",
    "public", "private", "protected", "internal", "static", "readonly", "const", "volatile",
    "virtual", "override", "abstract", "sealed", "partial", "extern", "unsafe", "async", "await",
    "void", "var", "dynamic", "new", "this", "base", "if", "else", "switch", "case", "default",
    "for", "foreach", "in", "while", "do", "break", "continue", "return", "yield", "goto", "try",
    "catch", "finally", "throw", "lock", "fixed", "checked", "unchecked", "typeof", "sizeof",
    "nameof", "is", "as", "ref", "out", "params", "where", "get", "set", "init", "add", "remove",
    "from", "select", "orderby", "group", "into", "join", "let", "required", "file",
  ]),
  types: wordSet([
    "bool", "byte", "sbyte", "char", "decimal", "double", "float", "int", "uint", "nint", "nuint",
    "long", "ulong", "short", "ushort", "object", "string", "Task", "List", "Dictionary",
  ]),
  atoms: wordSet(["true", "false", "null"]),
});

const rubyParser = createWordParser({
  name: "ruby",
  lineComment: "#",
  lineComments: ["#"],
  rubyBlockComment: true,
  rubyVars: true,
  rubySymbols: true,
  keywords: wordSet([
    "def", "end", "class", "module", "if", "elsif", "else", "unless", "case", "when", "while",
    "until", "for", "in", "do", "begin", "rescue", "ensure", "retry", "raise", "return", "yield",
    "break", "next", "redo", "super", "self", "and", "or", "not", "then", "alias", "undef",
    "require", "require_relative", "include", "extend", "prepend", "attr_reader", "attr_writer",
    "attr_accessor", "private", "protected", "public", "lambda", "proc",
  ]),
  atoms: wordSet(["true", "false", "nil", "__FILE__", "__LINE__", "__dir__"]),
});

const luaParser = createWordParser({
  name: "lua",
  lineComment: "--",
  lineComments: ["--"],
  luaLongBrackets: true,
  keywords: wordSet([
    "and", "break", "do", "else", "elseif", "end", "for", "function", "goto", "if", "in",
    "local", "not", "or", "repeat", "return", "then", "until", "while",
  ]),
  builtins: wordSet([
    "print", "pairs", "ipairs", "next", "type", "tostring", "tonumber", "require", "pcall",
    "xpcall", "error", "assert", "select", "setmetatable", "getmetatable", "rawget", "rawset",
    "table", "string", "math", "io", "os", "coroutine", "debug", "utf8", "_G",
  ]),
  atoms: wordSet(["true", "false", "nil"]),
});

const phpParser = createWordParser({
  name: "php",
  lineComment: "//",
  lineComments: ["//", "#"],
  blockComment: ["/*", "*/"],
  phpTags: true,
  dollarVars: true,
  keywords: wordSet([
    "function", "fn", "class", "interface", "trait", "enum", "extends", "implements", "namespace",
    "use", "as", "public", "protected", "private", "static", "final", "abstract", "readonly",
    "const", "var", "new", "clone", "instanceof", "if", "elseif", "else", "endif", "switch",
    "case", "default", "endswitch", "match", "for", "endfor", "foreach", "endforeach", "while",
    "endwhile", "do", "break", "continue", "return", "yield", "from", "try", "catch", "finally",
    "throw", "echo", "print", "include", "include_once", "require", "require_once", "global",
    "unset", "isset", "empty", "array", "list", "callable", "declare", "goto", "and", "or", "xor",
  ]),
  types: wordSet([
    "int", "float", "string", "bool", "void", "never", "mixed", "object", "iterable", "self",
    "parent",
  ]),
  atoms: wordSet(["true", "false", "null", "TRUE", "FALSE", "NULL"]),
});

const openscadParser = createWordParser({
  name: "openscad",
  lineComment: "//",
  lineComments: ["//"],
  blockComment: ["/*", "*/"],
  singleQuoteStrings: false,
  dollarVars: true,
  keywords: wordSet([
    "module", "function", "include", "use", "if", "else", "for", "intersection_for", "let",
    "each", "assert", "echo",
  ]),
  builtins: wordSet([
    "cube", "sphere", "cylinder", "polyhedron", "circle", "square", "polygon", "text", "import",
    "surface", "linear_extrude", "rotate_extrude", "translate", "rotate", "scale", "resize",
    "mirror", "multmatrix", "color", "offset", "hull", "minkowski", "union", "difference",
    "intersection", "projection", "render", "children",
  ]),
  atoms: wordSet(["true", "false", "undef", "PI"]),
});

const hclParser = createWordParser({
  name: "hcl",
  lineComment: "#",
  lineComments: ["#", "//"],
  blockComment: ["/*", "*/"],
  hclAttrs: true,
  keywords: wordSet([
    "resource", "data", "variable", "output", "locals", "module", "provider", "terraform",
    "dynamic", "for_each", "count", "lifecycle", "moved", "import", "check", "removed",
    "for", "in", "if", "else", "endif", "endfor",
  ]),
  types: wordSet(["string", "number", "bool", "list", "set", "map", "object", "tuple", "any"]),
  atoms: wordSet(["true", "false", "null"]),
});

// ── Lazy singleton accessors ─────────────────────────────────────────────────────────────────

function cached<S>(parser: StreamParser<S>): () => StreamLanguage<S> {
  let instance: StreamLanguage<S> | null = null;
  return () => (instance ??= StreamLanguage.define(parser));
}

export const tomlLanguage = cached(tomlParser);
export const shellLanguage = cached(shellParser);
export const iniLanguage = cached(iniParser);
export const dockerfileLanguage = cached(dockerfileParser);
export const makefileLanguage = cached(makefileParser);
export const kotlinLanguage = cached(kotlinParser);
export const swiftLanguage = cached(swiftParser);
export const csharpLanguage = cached(csharpParser);
export const rubyLanguage = cached(rubyParser);
export const luaLanguage = cached(luaParser);
export const phpLanguage = cached(phpParser);
export const openscadLanguage = cached(openscadParser);
export const hclLanguage = cached(hclParser);
