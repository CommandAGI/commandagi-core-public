import type { Extension } from "@uiw/react-codemirror";

/**
 * Map a file extension (or full filename) → the CodeMirror 6 language extension, lazy-loaded so only the
 * grammars actually opened ship to the client. Shared by {@link CodeMirrorEditor} (the Drive text editor)
 * and the serverless REPL input, so both highlight a language exactly the same way. Unknown → `null`
 * (still a perfectly good plain-text editor).
 */
export async function loadLanguage(langKey: string): Promise<Extension | null> {
  // Normalize: take the basename first so directory dots don't confuse extension detection.
  const raw = langKey.trim().toLowerCase();
  if (!raw) return null;
  const base = raw.split(/[\\/]/).pop() ?? raw;
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : base;

  // Filename-based rules first so files like `.env.local`, `Dockerfile.prod`, or `Makefile.in`
  // match their real grammar instead of falling through on `.local` / `.prod` / `.in`.
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return (await import("./streamGrammars")).dockerfileLanguage();
  }
  if (base === "makefile" || base === "gnumakefile" || base.startsWith("makefile.")) {
    return (await import("./streamGrammars")).makefileLanguage();
  }
  if (
    base === ".env" ||
    base.startsWith(".env.") ||
    base === ".bashrc" ||
    base === ".zshrc" ||
    base === ".bash_profile" ||
    base === ".zprofile" ||
    base === ".profile"
  ) {
    return (await import("./streamGrammars")).shellLanguage();
  }
  if (base === ".gitconfig" || base === ".editorconfig") {
    return (await import("./streamGrammars")).iniLanguage();
  }
  if (base === "gemfile" || base === "rakefile") {
    return (await import("./streamGrammars")).rubyLanguage();
  }

  switch (ext) {
    case "js":
    case "mjs":
    case "cjs":
    case "jsx":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
    case "ts":
    case "mts":
    case "cts":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
    case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({
        typescript: true,
        jsx: true,
      });
    case "py":
      return (await import("@codemirror/lang-python")).python();
    case "json":
    case "jsonl":
    case "ndjson":
      return (await import("@codemirror/lang-json")).json();
    case "css":
    case "scss":
      return (await import("@codemirror/lang-css")).css();
    case "html":
    case "htm":
    case "vue":
    case "svelte":
    case "astro":
      return (await import("@codemirror/lang-html")).html();
    case "md":
    case "markdown":
    case "mdx":
      return (await import("@codemirror/lang-markdown")).markdown();
    case "sql":
      return (await import("@codemirror/lang-sql")).sql();
    case "yaml":
    case "yml":
      return (await import("@codemirror/lang-yaml")).yaml();
    case "toml":
      return (await import("./streamGrammars")).tomlLanguage();
    case "rs":
      return (await import("@codemirror/lang-rust")).rust();
    case "go":
      return (await import("@codemirror/lang-go")).go();
    case "c":
    case "cc":
    case "cpp":
    case "h":
    case "hpp":
      return (await import("@codemirror/lang-cpp")).cpp();
    case "java":
      return (await import("@codemirror/lang-java")).java();
    case "xml":
    case "svg":
    case "csproj":
    case "vbproj":
    case "vcxproj":
    case "fsproj":
    case "props":
    case "targets":
      return (await import("@codemirror/lang-xml")).xml();
    case "sh":
    case "bash":
    case "zsh":
    case "env":
      return (await import("./streamGrammars")).shellLanguage();
    case "ini":
    case "cfg":
    case "conf":
    case "properties":
    case "gitconfig":
      return (await import("./streamGrammars")).iniLanguage();
    case "dockerfile":
      return (await import("./streamGrammars")).dockerfileLanguage();
    case "mk":
      return (await import("./streamGrammars")).makefileLanguage();
    case "kt":
    case "kts":
      return (await import("./streamGrammars")).kotlinLanguage();
    case "swift":
      return (await import("./streamGrammars")).swiftLanguage();
    case "cs":
      return (await import("./streamGrammars")).csharpLanguage();
    case "rb":
    case "rake":
    case "gemspec":
      return (await import("./streamGrammars")).rubyLanguage();
    case "lua":
      return (await import("./streamGrammars")).luaLanguage();
    case "php":
      return (await import("./streamGrammars")).phpLanguage();
    case "scad":
      return (await import("./streamGrammars")).openscadLanguage();
    case "hcl":
    case "tf":
    case "tfvars":
      return (await import("./streamGrammars")).hclLanguage();
    default:
      break;
  }

  // Unknown → plain text editing (no language extension).
  return null;
}
