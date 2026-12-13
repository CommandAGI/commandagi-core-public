# @commandagi/host — the CommandAGI local host and the `commandagi` command

```bash
npm install -g @commandagi/host    # Node 22 or later
commandagi help
```

This is the program the CommandAGI desktop app runs: the workbench in your browser, the files of the folder you open,
the devices on this computer, the MCP host your CLI agents connect to, the 3D design service and the link to your
CommandAGI account. It needs no checkout of the CommandAGI repository.

The library (the typed client and the design primitives) is another package, `commandagi`
(`npm install commandagi`). The `commandagi` command has its surface too: `commandagi whoami`, `commandagi threads …`,
`commandagi call <tool>`, and with no arguments in a terminal the interactive session. Those commands need
`COMMANDAGI_API_KEY`.

## Host this computer

```bash
commandagi daemon start     # host this computer; returns at once, keeps running in the background
commandagi daemon status    # who hosts it (the daemon, the desktop app or a checkout) and how
commandagi daemon logs      # the background host's log
commandagi daemon stop
commandagi daemon run       # the same host in the foreground (what `start` runs detached)
```

`start` and `run` take `--port N` (the workbench's port), `--project DIR` (the folder to open), `--name X` (this
computer's name on your account), `--monetize` (offer it for rent) and `--no-platform` (host locally, with no account
link). The account key is in `~/.commandagi/host.json` (a sign-in in the desktop app or the workbench puts it there;
`COMMANDAGI_API_KEY` also works). The user folder is `~/.commandagi` (`COMMANDAGI_USER_DIR`).

One process hosts one computer, found through `~/.commandagi/daemon.json`. The desktop app takes over hosting when it
starts, and `daemon status` shows that. The native modules of the account link (screen capture and input) are
`optionalDependencies`. They load only when the host starts that link.

## The other commands

- `commandagi mcp`: the stdio MCP relay a CLI agent starts.
- `commandagi grant …`: standing grants for agents and people (an owner's explicit act).
- `commandagi agents …`: your Claude Code, Codex and Gemini CLI as agents. `commandagi agents` alone in a terminal is
  the agent command center of your account.
- `commandagi code eval <path>`: evaluate a code part headless (no network, bounded time and memory).
- `commandagi threed install | status | serve`: the 3D design service (OpenCascade) on this computer, offline. The SDKs'
  `Kernel` uses it for its local place. `install` downloads OpenCascade once (about 130 MB).
- `commandagi platform install | start | stop | status`: the platform's services on this computer.
- `commandagi sync`, `vpn`, `web`, `stream`, `secret`, `check`, `kicad`: `commandagi help` lists them all.

A command of the host wins over a platform tool group of the same name (`web`, `vpn`). Call those tools by name:
`commandagi call web_search --json '{…}'`.

## Versions

Pin an exact version: `npm install -g @commandagi/host@0.6.9`. After an upgrade, run `commandagi --version`: it
says the version and commit that runs, with no account (a shell can keep an older `commandagi` earlier on its PATH).
The Python SDK installs with `pip install commandagi==0.6.9`, or in a virtual environment uv made (it has no pip)
`uv pip install --python .venv/bin/python commandagi==0.6.9`. A version promises nothing about the next one. The host carries the SDK of its commit; it does not depend on the
`commandagi` package.

## Licence

MIT (`LICENSE`).
