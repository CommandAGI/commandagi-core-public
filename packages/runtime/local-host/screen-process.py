"""A screen process ends with its host, including when the host is killed before it can close children."""
import ctypes
import os
import signal
import sys

parent, executable, *arguments = sys.argv[1:]
libc = ctypes.CDLL(None, use_errno=True)
# Linux PR_SET_PDEATHSIG survives exec. Check the parent after setting it to close the spawn/death race.
if libc.prctl(1, signal.SIGTERM, 0, 0, 0) != 0:
    raise OSError(ctypes.get_errno(), "cannot bind screen process lifetime to its host")
if os.getppid() != int(parent):
    sys.exit(1)
os.execvpe(executable, [executable, *arguments], os.environ)
