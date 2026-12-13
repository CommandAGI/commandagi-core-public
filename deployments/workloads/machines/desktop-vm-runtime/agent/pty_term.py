"""True PTY sessions for the IDE's interactive terminal.

The IDE's *exec* shell (computer.run_shell_session) is a one-shot, blocking round-trip: it `cd`s,
runs ONE command, captures merged stdout/stderr, and returns. That cannot run anything interactive —
no `vim`/`htop`/`less`, no REPL, no `npm run dev` with live logs, no `Ctrl-C`, no cursor control —
because there is no terminal device behind it, just a captured pipe.

This module gives the IDE a REAL pseudo-terminal. `PtyProcess` forks a login shell attached to a PTY
master/slave pair (`pty.fork`), so the child believes it is talking to a genuine TTY: it runs in
raw/cooked mode, emits ANSI escape sequences, honours window size (`TIOCSWINSZ` → `SIGWINCH`), and
delivers signals from control characters (`\x03` → `SIGINT`). We stream the master's raw bytes to the
browser (xterm.js renders them) and write the browser's keystrokes straight back — a faithful remote
terminal, the spine of real remote development.

The class is deliberately transport-agnostic and dependency-free (Python stdlib only) so it is unit-
testable on any Linux box without X11, the websocket, or the runtime loop — see
`deployments/workloads/machines/desktop-vm-runtime/tests/pty_poc.py`. `main.py` owns the asyncio pump + control wiring around it.
"""

from __future__ import annotations

import fcntl
import os
import pty
import signal
import struct
import termios

# Sane ceiling on a single non-blocking read of the PTY master. Terminal bursts (a `cat` of a big
# file, a build's output) are chunked at this size; the pump coalesces naturally via its interval.
_READ_CHUNK = 65536


class PtyProcess:
    """A login shell running on its own pseudo-terminal.

    Lifecycle: construct → (read_nonblocking / write / resize)* → close. `alive` reaps the child
    without blocking so the pump can notice an exited shell and tear the surface down.
    """

    def __init__(
        self,
        cols: int = 80,
        rows: int = 24,
        cwd: str | None = None,
        shell: str | None = None,
        env: dict[str, str] | None = None,
    ) -> None:
        self.cols = max(1, int(cols))
        self.rows = max(1, int(rows))
        self.pid = -1
        self.fd = -1
        self._closed = False

        sh = shell or os.environ.get("SHELL") or "/bin/bash"
        # A *login*, *interactive* shell so ~/.profile + ~/.bashrc load and the user gets their real
        # prompt/aliases/PATH — what "ssh into the box" feels like.
        argv = [sh, "-il"]
        home = os.path.expanduser("~")
        target = cwd if (cwd and os.path.isdir(cwd)) else home

        pid, fd = pty.fork()
        if pid == 0:  # ── child: become the shell ───────────────────────────────────────────────
            try:
                os.chdir(target)
            except OSError:
                try:
                    os.chdir(home)
                except OSError:
                    pass
            child_env = dict(os.environ)
            # A real terminal type so curses apps (vim/htop/less) drive the cursor + colour correctly,
            # and an honest COLUMNS/LINES seed (the kernel winsize below is authoritative once set).
            child_env["TERM"] = child_env.get("TERM") or "xterm-256color"
            child_env["COLUMNS"] = str(self.cols)
            child_env["LINES"] = str(self.rows)
            child_env.pop("PWD", None)
            if env:
                child_env.update({str(k): str(v) for k, v in env.items()})
            try:
                os.execvpe(argv[0], argv, child_env)
            except OSError:
                try:
                    os.execvpe("/bin/sh", ["/bin/sh", "-i"], child_env)
                except OSError:
                    os._exit(127)
            os._exit(127)  # unreachable

        # ── parent: own the master fd ──────────────────────────────────────────────────────────────
        self.pid = pid
        self.fd = fd
        self._set_winsize(self.rows, self.cols)
        # Non-blocking master: the asyncio pump polls it, never blocks the event loop waiting on output.
        flags = fcntl.fcntl(fd, fcntl.F_GETFL)
        fcntl.fcntl(fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

    # ── window size ────────────────────────────────────────────────────────────────────────────────
    def _set_winsize(self, rows: int, cols: int) -> None:
        if self.fd < 0:
            return
        try:
            # struct winsize { ushort ws_row, ws_col, ws_xpixel, ws_ypixel; }
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        except OSError:
            pass

    def resize(self, cols: int, rows: int) -> None:
        """Resize the terminal — the kernel raises SIGWINCH in the child so apps reflow."""
        self.cols = max(1, int(cols))
        self.rows = max(1, int(rows))
        self._set_winsize(self.rows, self.cols)

    # ── io ───────────────────────────────────────────────────────────────────────────────────────
    def write(self, data: bytes) -> None:
        """Write raw keystroke bytes to the shell (control chars, arrows, paste — all verbatim)."""
        if self.fd < 0 or self._closed:
            return
        try:
            os.write(self.fd, data)
        except OSError:
            pass

    def read_nonblocking(self, max_bytes: int = _READ_CHUNK) -> bytes:
        """Drain whatever the shell has emitted right now. b"" when nothing is pending OR the shell
        has exited (the master returns EIO/EOF on the slave's last close — `alive` disambiguates)."""
        if self.fd < 0:
            return b""
        try:
            return os.read(self.fd, max_bytes)
        except BlockingIOError:
            return b""
        except OSError:
            # EIO: the slave side closed (shell exited). Surface as EOF; the pump checks `alive`.
            return b""

    # ── lifecycle ──────────────────────────────────────────────────────────────────────────────────
    @property
    def alive(self) -> bool:
        """True while the shell process is still running (non-blocking reap)."""
        if self.pid < 0 or self._closed:
            return False
        try:
            wpid, _ = os.waitpid(self.pid, os.WNOHANG)
            return wpid == 0
        except ChildProcessError:
            return False
        except OSError:
            return False

    def close(self) -> None:
        """Kill the shell and release the master fd. Idempotent."""
        if self._closed:
            return
        self._closed = True
        if self.pid > 0:
            try:
                os.kill(self.pid, signal.SIGHUP)
            except ProcessLookupError:
                pass
            try:
                os.kill(self.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                os.waitpid(self.pid, 0)
            except (ChildProcessError, OSError):
                pass
        if self.fd >= 0:
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = -1
