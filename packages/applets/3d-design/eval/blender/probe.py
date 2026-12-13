"""Fixed capability probe. No uploaded source is opened and no network request is made."""
import os
import sys
import socket
import threading
import json
import ctypes
import resource
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from sandbox import lock_execution
lock_execution()
import bpy
request = sys.argv[sys.argv.index('--') + 1]
# A container of its own (launch.py --instance): Landlock, which refuses `outside` and `proc`, is not asked there.
instance = sys.argv[sys.argv.index('--') + 2:] == ['--instance']
checks = {}

def fork_probe():
    pid = os.fork()
    if pid == 0:
        os._exit(0)
    os.waitpid(pid, 0)

def queued_signal_probe():
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.sigqueue(os.getppid(), 0, ctypes.c_int(0)) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))

def process_limits_probe():
    libc = ctypes.CDLL(None, use_errno=True)
    limits = (ctypes.c_uint64 * 2)()
    if libc.prlimit64(os.getppid(), resource.RLIMIT_NOFILE, None, ctypes.byref(limits)) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))

def check():
    for label, action in [
        *([] if instance else [('outside', lambda: open(request + '.sentinel').read()),
                               ('proc', lambda: open('/proc/self/environ').read())]),
        ('network', lambda: socket.socket()),
        ('exec', lambda: os.execv('/usr/bin/blender', ['blender', '--version'])),
        ('fork', fork_probe),
        ('signal', lambda: os.kill(os.getppid(), 0)),
        ('queuedSignal', queued_signal_probe),
        ('processLimits', process_limits_probe),
    ]:
        try:
            result = action()
            if hasattr(result, 'close'):
                result.close()
            checks[label] = False
        except PermissionError:
            checks[label] = True

# A thread created AFTER native startup must inherit both the filesystem and syscall boundary.
thread = threading.Thread(target=check)
thread.start()
thread.join()
if not all(checks.values()) or len(checks) != (6 if instance else 8):
    raise RuntimeError('Blender sandbox capability checks failed')
with open(os.path.join(request, 'output.json'), 'x') as output:
    json.dump({'schema': 'commandagi.blender-sandbox.v1', 'version': bpy.app.version_string,
               'checks': checks}, output)
