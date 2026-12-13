"""Restrict the trusted Blender bootstrap BEFORE opening any uploaded file.

Landlock rules are monotonic and apply to future filesystem accesses, including native Blender
libraries. libseccomp resolves syscall numbers for the running architecture; no hand-built BPF.
Missing kernel/library support is a hard refusal. This is also exercised in the image selfcheck.
"""
import ctypes
import errno
import os
import platform
import resource


def landlock(libc, request_directory, decoder_directory):
    """The files Blender may read and write (Landlock): the image's libraries, the decoder, this request."""
    # These Linux generic syscall numbers are shared by the two supported image architectures.
    if platform.machine() not in ('aarch64', 'x86_64'):
        raise RuntimeError('unsupported Blender sandbox architecture')
    create, add, restrict_self = 444, 445, 446
    abi = libc.syscall(create, ctypes.c_void_p(), 0, 1)
    if abi < 3:
        raise RuntimeError('Blender import requires Landlock ABI 3 or newer')
    # ABI 3 adds TRUNCATE; all filesystem rights through ABI3 are handled, even on newer kernels.
    handled = (1 << 15) - 1
    class Ruleset(ctypes.Structure):
        _fields_ = [('handled_access_fs', ctypes.c_uint64)]
    class PathBeneath(ctypes.Structure):
        _pack_ = 1
        _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]
    attr = Ruleset(handled)
    fd = libc.syscall(create, ctypes.byref(attr), ctypes.sizeof(attr), 0)
    if fd < 0:
        raise RuntimeError('Blender sandbox ruleset could not be created')
    try:
        read = (1 << 2) | (1 << 3)  # READ_FILE, READ_DIR; no EXECUTE
        # Only immutable image libraries/data and the current request. No /app, /proc, /home, /etc,
        # other requests, host sockets, or Lambda credential/runtime paths.
        for path, rights in [('/usr', read), ('/lib', read), ('/lib64', read),
                             (decoder_directory, read), (request_directory, handled & ~(1 << 0))]:
            if not os.path.exists(path):
                continue
            pfd = os.open(path, os.O_PATH | os.O_CLOEXEC)
            try:
                rule = PathBeneath(rights, pfd)
                if libc.syscall(add, fd, 1, ctypes.byref(rule), 0) < 0:
                    raise RuntimeError('Blender sandbox path rule failed')
            finally:
                os.close(pfd)
        # ELF interpreter and Blender alone can be executed during launch. This authority is
        # subsequently removed from ALL Blender threads before loading the source file.
        for path in ['/usr/bin/blender', '/lib/ld-linux-aarch64.so.1', '/lib64/ld-linux-x86-64.so.2']:
            if not os.path.exists(path):
                continue
            pfd = os.open(path, os.O_PATH | os.O_CLOEXEC)
            try:
                rule = PathBeneath(1, pfd)
                if libc.syscall(add, fd, 1, ctypes.byref(rule), 0) < 0:
                    raise RuntimeError('Blender sandbox executable rule failed')
            finally:
                os.close(pfd)
        # PR_SET_NO_NEW_PRIVS must be set before either unprivileged sandbox mechanism.
        if libc.prctl(38, 1, 0, 0, 0) != 0 or libc.syscall(restrict_self, fd, 0) != 0:
            raise RuntimeError('Blender filesystem sandbox could not be installed')
    finally:
        os.close(fd)


def restrict(request_directory, decoder_directory, instance=False):
    libc = ctypes.CDLL(None, use_errno=True)
    libc.syscall.restype = ctypes.c_long
    if instance:
        # A container of its own is the files' boundary (launch.py); the syscalls and the limits below stay.
        if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
            raise RuntimeError('Blender sandbox could not set no_new_privs')
    else:
        landlock(libc, request_directory, decoder_directory)

    seccomp = ctypes.CDLL('libseccomp.so.2')
    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    seccomp.seccomp_syscall_resolve_name.restype = ctypes.c_int
    seccomp.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    context = seccomp.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    if not context:
        raise RuntimeError('Blender syscall sandbox could not be created')
    try:
        # No network (including DNS and Unix sockets), process execution, additional processes (pthread creation is restricted below),
        # namespaces, kernel keyrings, process inspection, or alternate asynchronous I/O entrypoints.
        denied = ('socket', 'socketpair', 'connect', 'bind', 'listen', 'accept', 'accept4',
                  'sendto', 'sendmsg', 'sendmmsg', 'recvfrom', 'recvmsg', 'recvmmsg',
                  'execveat', 'fork', 'vfork', 'unshare', 'setns',
                  'ptrace', 'process_vm_readv', 'process_vm_writev', 'pidfd_getfd',
                  'mount', 'umount2', 'pivot_root', 'chroot', 'open_by_handle_at',
                  'io_uring_setup', 'io_uring_enter', 'io_uring_register',
                  'sched_setaffinity', 'sched_setparam', 'sched_setscheduler', 'sched_setattr',
                  'setpriority', 'ioprio_set', 'process_madvise', 'process_mrelease',
                  'pidfd_open', 'setsid', 'setpgid',
                  'kill', 'tkill', 'rt_sigqueueinfo', 'rt_tgsigqueueinfo', 'pidfd_send_signal', 'bpf', 'userfaultfd', 'keyctl', 'add_key', 'request_key', 'perf_event_open')
        for name in denied:
            number = seccomp.seccomp_syscall_resolve_name(name.encode('ascii'))
            if number >= 0 and seccomp.seccomp_rule_add(context, 0x50000 | errno.EPERM, number, 0) != 0:
                raise RuntimeError('Blender syscall sandbox rule failed')
        # Blender requires pthreads during startup. clone3 cannot be safely filtered by flags
        # (its argument is a pointer); ENOSYS makes libc use the older filterable clone syscall.
        clone3 = seccomp.seccomp_syscall_resolve_name(b'clone3')
        if clone3 >= 0 and seccomp.seccomp_rule_add(context, 0x50000 | errno.ENOSYS, clone3, 0) != 0:
            raise RuntimeError('Blender clone3 sandbox rule failed')
        class ArgCmp(ctypes.Structure):
            _fields_ = [('arg', ctypes.c_uint), ('op', ctypes.c_uint),
                        ('datum_a', ctypes.c_uint64), ('datum_b', ctypes.c_uint64)]
        seccomp.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32,
                                                  ctypes.c_int, ctypes.c_uint,
                                                  ctypes.POINTER(ArgCmp)]
        # setrlimit/getrlimit use prlimit64(pid=0). A nonzero target can change another
        # same-user job's resource limits and is not needed by this decoder.
        prlimit = seccomp.seccomp_syscall_resolve_name(b'prlimit64')
        cond = ArgCmp(0, 1, 0, 0)  # SCMP_CMP_NE: only the implicit current process
        if prlimit >= 0 and seccomp.seccomp_rule_add_array(context, 0x50000 | errno.EPERM,
                                                          prlimit, 1, ctypes.byref(cond)) != 0:
            raise RuntimeError('Blender resource-limit sandbox rule failed')
        clone = seccomp.seccomp_syscall_resolve_name(b'clone')
        # CLONE_THREAD absent => process creation, never needed by the decoder.
        cond = ArgCmp(0, 7, 0x10000, 0)  # SCMP_CMP_MASKED_EQ
        if clone >= 0 and seccomp.seccomp_rule_add_array(context, 0x50000 | errno.EPERM,
                                                       clone, 1, ctypes.byref(cond)) != 0:
            raise RuntimeError('Blender process sandbox rule failed')
        # pthread cancellation may signal this process's own threads, never another same-user job.
        tgkill = seccomp.seccomp_syscall_resolve_name(b'tgkill')
        cond = ArgCmp(0, 1, os.getpid(), 0)  # SCMP_CMP_NE
        if tgkill >= 0 and seccomp.seccomp_rule_add_array(context, 0x50000 | errno.EPERM,
                                                        tgkill, 1, ctypes.byref(cond)) != 0:
            raise RuntimeError('Blender signal sandbox rule failed')
        if seccomp.seccomp_load(context) != 0:
            raise RuntimeError('Blender syscall sandbox could not be installed')
    finally:
        seccomp.seccomp_release(context)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (30, 30))
    resource.setrlimit(resource.RLIMIT_FSIZE, (4 * 1024 * 1024, 4 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_AS, (4 * 1024**3, 4 * 1024**3))


def lock_execution():
    """A second, thread-synchronized filter seals startup's exec permission before untrusted I/O."""
    seccomp = ctypes.CDLL('libseccomp.so.2')
    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    seccomp.seccomp_syscall_resolve_name.restype = ctypes.c_int
    seccomp.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    seccomp.seccomp_attr_set.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_uint]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    context = seccomp.seccomp_init(0x7fff0000)
    if not context:
        raise RuntimeError('Blender execution seal could not be created')
    try:
        if seccomp.seccomp_attr_set(context, 4, 1) != 0:  # SCMP_FLTATR_CTL_TSYNC
            raise RuntimeError('Blender thread synchronization unavailable')
        for name in ('execve', 'execveat'):
            number = seccomp.seccomp_syscall_resolve_name(name.encode('ascii'))
            if number >= 0 and seccomp.seccomp_rule_add(context, 0x50000 | errno.EPERM, number, 0) != 0:
                raise RuntimeError('Blender execution seal rule failed')
        if seccomp.seccomp_load(context) != 0:
            raise RuntimeError('Blender execution seal failed')
    finally:
        seccomp.seccomp_release(context)
