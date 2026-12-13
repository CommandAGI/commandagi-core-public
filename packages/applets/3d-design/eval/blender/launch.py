"""Trusted single-threaded launcher. The HTTP parent supplies a fresh private request directory.

    launch.py <request directory> <decode|probe> [--instance]

`--instance`: the container holds this one call (the engineering worker's ThreeDSandbox: no network, destroyed after
its answer), so it is the files' boundary and Landlock, which Cloudflare's containers lack, is not asked
(sandbox.restrict). The service passes it only when THREED_SANDBOX=instance (src/blender.ts).
"""
import os
import sys
from sandbox import restrict

request = os.path.realpath(sys.argv[1])
decoder = os.path.dirname(os.path.realpath(__file__))
if not os.path.isdir(request):
    raise RuntimeError('missing Blender request directory')
mode = sys.argv[2] if len(sys.argv) >= 3 else 'decode'
instance = len(sys.argv) == 4 and sys.argv[3] == '--instance'
if mode not in ('decode', 'probe') or len(sys.argv) > 4 or (len(sys.argv) == 4 and not instance):
    raise RuntimeError('unknown Blender launcher operation')
os.chdir(request)
try:
    restrict(request, decoder, instance)
except Exception:
    print('BLENDER_SANDBOX_UNAVAILABLE', flush=True)
    sys.exit(3)
os.execve('/usr/bin/blender', ['/usr/bin/blender', '--factory-startup', '--background',
          '--threads', '1', '--disable-autoexec', '-noaudio', '--python-exit-code', '2',
          '--python', decoder + '/' + mode + '.py', '--', request, *(['--instance'] if instance else [])],
          {'PATH': '/usr/bin:/bin', 'HOME': request, 'TMPDIR': request})
