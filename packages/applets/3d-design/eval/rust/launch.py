"""Start cargo for one Rust compile, in a sandbox of its own (docs/code-sandbox.md § Rust in the 3D service).

    launch.py [--instance] <scratch folder> <program> <args...>

The local host's compile (local-host/rust.mjs) starts cargo through this launcher in the 3D design service. Before it
executes the program, it takes away, for the program and every process it starts (cargo, rustc, the linker):

- the user: run as root (the service's container), it gives the scratch folder to `nobody` and becomes `nobody`, so
  the compile can signal no process of the service and read no file only root may read;
- files (Landlock): it may read and execute the system's programs and libraries (/usr, /lib) and the toolchain
  (RUSTUP_HOME, CARGO_HOME); it may read and write the scratch folder; nothing else (no /proc, no /app, no /etc, no
  other request);
- system calls (seccomp): no socket (so no network), no ptrace or reading another process's memory, no mounts or
  namespaces, no BPF, no key rings, no io_uring, no signal sent with kill;
- limits: no core files, a file at most 256 MB, at most 512 processes.

A kernel or library that cannot do this is a refusal (exit 3, RUST_SANDBOX_UNAVAILABLE on stdout): no weaker path.

`--instance`: the machine itself is the boundary of the files. The platform runs a compile in a container of its own
(the engineering worker's `ThreeDSandbox`): it holds this one call and no other request, reaches no network, and is
destroyed after its answer. Cloudflare's containers have no Landlock, so there it is not asked; the user, seccomp and
the limits stay. The 3D service passes it only when THREED_SANDBOX=instance (src/rust.ts), which only that container
is started with.
"""
import ctypes
import errno
import os
import platform
import resource
import shutil
import sys

NOBODY = 65534
UNAVAILABLE = 3

# Landlock's file-system rights (ABI 1 to 3).
EXECUTE, WRITE_FILE, READ_FILE, READ_DIR = 1 << 0, 1 << 1, 1 << 2, 1 << 3
REMOVE_DIR, REMOVE_FILE, MAKE_CHAR, MAKE_DIR, MAKE_REG = 1 << 4, 1 << 5, 1 << 6, 1 << 7, 1 << 8
MAKE_SOCK, MAKE_FIFO, MAKE_BLOCK, MAKE_SYM, REFER, TRUNCATE = 1 << 9, 1 << 10, 1 << 11, 1 << 12, 1 << 13, 1 << 14
HANDLED = (1 << 15) - 1
READ = READ_FILE | READ_DIR
SCRATCH = HANDLED & ~(MAKE_CHAR | MAKE_BLOCK | MAKE_SOCK)

DENIED = ('socket', 'connect', 'bind', 'listen', 'accept', 'accept4',
          'ptrace', 'process_vm_readv', 'process_vm_writev', 'pidfd_getfd',
          'mount', 'umount2', 'pivot_root', 'chroot', 'open_by_handle_at', 'fsopen', 'fsmount', 'move_mount',
          'unshare', 'setns', 'bpf', 'userfaultfd', 'perf_event_open',
          'keyctl', 'add_key', 'request_key',
          'io_uring_setup', 'io_uring_enter', 'io_uring_register',
          'kill', 'tkill', 'rt_sigqueueinfo', 'rt_tgsigqueueinfo', 'pidfd_send_signal',
          'setuid', 'setgid', 'setreuid', 'setregid', 'setresuid', 'setresgid', 'setgroups')


def give_to_nobody(scratch):
    """The scratch folder and what is in it, owned by `nobody` (root wrote some of it: the file, the SDK's copy)."""
    for at, dirs, files in os.walk(scratch):
        for name in [None, *dirs, *files]:
            path = at if name is None else os.path.join(at, name)
            if os.lstat(path).st_uid != NOBODY:
                os.lchown(path, NOBODY, NOBODY)


def landlock(scratch, toolchain):
    libc = ctypes.CDLL(None, use_errno=True)
    libc.syscall.restype = ctypes.c_long
    if platform.machine() not in ('aarch64', 'x86_64'):
        raise RuntimeError('unsupported architecture')
    create, add, restrict_self = 444, 445, 446
    if libc.syscall(create, ctypes.c_void_p(), 0, 1) < 3:
        raise RuntimeError('Landlock ABI 3 or newer is required')

    class Ruleset(ctypes.Structure):
        _fields_ = [('handled_access_fs', ctypes.c_uint64)]

    class PathBeneath(ctypes.Structure):
        _pack_ = 1
        _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]

    ruleset = Ruleset(HANDLED)
    fd = libc.syscall(create, ctypes.byref(ruleset), ctypes.sizeof(ruleset), 0)
    if fd < 0:
        raise RuntimeError('the Landlock ruleset could not be made')
    try:
        file_rights = EXECUTE | READ_FILE | WRITE_FILE | TRUNCATE
        rules = [(p, READ | EXECUTE) for p in ('/usr', '/lib', '/lib64', '/bin', *toolchain)]
        rules += [('/etc/ld.so.cache', READ_FILE), ('/dev/null', READ_FILE | WRITE_FILE), (scratch, SCRATCH)]
        for path, rights in rules:
            if not path or not os.path.exists(path):
                continue
            pfd = os.open(path, os.O_PATH | os.O_CLOEXEC)
            try:
                rule = PathBeneath(rights if os.path.isdir(path) else rights & file_rights, pfd)
                if libc.syscall(add, fd, 1, ctypes.byref(rule), 0) < 0:
                    raise RuntimeError(f'the Landlock rule for {path} failed')
            finally:
                os.close(pfd)
        if libc.prctl(38, 1, 0, 0, 0) != 0 or libc.syscall(restrict_self, fd, 0) != 0:  # PR_SET_NO_NEW_PRIVS
            raise RuntimeError('Landlock could not be installed')
    finally:
        os.close(fd)


def seccomp():
    lib = ctypes.CDLL('libseccomp.so.2')
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_release.argtypes = [ctypes.c_void_p]

    class ArgCmp(ctypes.Structure):
        _fields_ = [('arg', ctypes.c_uint), ('op', ctypes.c_uint), ('datum_a', ctypes.c_uint64), ('datum_b', ctypes.c_uint64)]

    lib.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(ArgCmp)]
    context = lib.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    if not context:
        raise RuntimeError('the seccomp filter could not be made')
    try:
        refuse = 0x50000 | errno.EPERM  # SCMP_ACT_ERRNO(EPERM)
        for name in DENIED:
            number = lib.seccomp_syscall_resolve_name(name.encode('ascii'))
            if number >= 0 and lib.seccomp_rule_add(context, refuse, number, 0) != 0:
                raise RuntimeError(f'the seccomp rule for {name} failed')
        # prlimit64 on another process (pid != 0) could change another job's limits.
        prlimit = lib.seccomp_syscall_resolve_name(b'prlimit64')
        cond = ArgCmp(0, 1, 0, 0)  # SCMP_CMP_NE
        if prlimit >= 0 and lib.seccomp_rule_add_array(context, refuse, prlimit, 1, ctypes.byref(cond)) != 0:
            raise RuntimeError('the seccomp rule for prlimit64 failed')
        if lib.seccomp_load(context) != 0:
            raise RuntimeError('the seccomp filter could not be installed')
    finally:
        lib.seccomp_release(context)


def main():
    instance = len(sys.argv) > 1 and sys.argv[1] == '--instance'
    rest = sys.argv[2:] if instance else sys.argv[1:]
    if len(rest) < 2:
        raise SystemExit('usage: launch.py [--instance] <scratch folder> <program> <args...>')
    scratch = os.path.realpath(rest[0])
    argv = rest[1:]
    if not os.path.isdir(scratch):
        raise SystemExit('the scratch folder does not exist')
    env = dict(os.environ)
    program = shutil.which(argv[0], path=env.get('PATH'))
    if not program:
        raise SystemExit(f'{argv[0]} is not on the PATH')
    toolchain = [os.path.realpath(p) for p in (env.get('RUSTUP_HOME'), env.get('CARGO_HOME')) if p]
    tmp = os.path.join(scratch, 'tmp')
    os.makedirs(tmp, exist_ok=True)
    env['TMPDIR'] = tmp
    try:
        if os.geteuid() == 0:
            give_to_nobody(scratch)
            os.setgroups([])
            os.setgid(NOBODY)
            os.setuid(NOBODY)
            env['HOME'] = tmp
            # Counted over the user's processes and threads: only `nobody`'s are the compile's alone.
            resource.setrlimit(resource.RLIMIT_NPROC, (512, 512))
        if instance:
            # Landlock is the files' boundary on a shared machine; in a container of its own the container is.
            if ctypes.CDLL(None, use_errno=True).prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
                raise RuntimeError('no_new_privs could not be set')
        else:
            landlock(scratch, toolchain)
        seccomp()
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (256 * 1024 ** 2, 256 * 1024 ** 2))
    except Exception as e:
        print(f'RUST_SANDBOX_UNAVAILABLE {e}', flush=True)
        sys.exit(UNAVAILABLE)
    os.execve(program, argv, env)


main()
