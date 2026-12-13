/**
 * Where an agent's process runs: a confinement that keeps the person's tokens out of its reach (docs/agent-clis.md
 * § an agent's process cannot reach the person's tokens).
 *
 * An agent's CLI runs as the person's computer user. The host token (daemon.json), the account key (host.json) and every
 * other file of the user level are the person's, and so is the page's token. The host starts each agent's turn and
 * terminal inside a confinement:
 *
 *   Linux   bubblewrap: its own PID namespace (a process that forks twice and calls setsid is adopted by the
 *           sandbox's init, so it stays in the agent's line, and it sees no process of the person's), the user level
 *           hidden under an empty tmpfs (only the files the run needs bound back: its private folder, its sign-in, the MCP
 *           connection file, its working folder), /run hidden (the session bus, the keyring, the Docker socket), a /dev
 *           of its own (the GPU devices bound in), and the person's terminal multiplexer and ssh-agent folders in /tmp
 *           hidden. A network namespace does not cover a path socket, so CONFINE (below) runs the command: a connect
 *           to a path socket reaches the door, a socket in the run's own folders at its start, or one bound inside the
 *           sandbox, and nothing else, so a socket the person binds later (a tmux server, an editor's) is refused.
 *           Landlock's scope (ABI 6, Linux 6.12): no abstract socket and no signal outside the sandbox (X11 listens on
 *           an abstract socket, and a client there could type into the person's terminal). Without python3 or a seccomp
 *           listener, every other path socket of this user's at the wrap is covered by /dev/null (`socketsToHide`) and
 *           one bound later is not (`pathSockets: 'start'`).
 *           A network of its own: pasta (the passt package) makes a user and network namespace whose traffic goes out
 *           through the host's sockets, with none of the host's loopback forwarded in and every other address of this
 *           computer unreachable, and so is the local network (a printer's Moonraker, a camera, a robot's port) but
 *           what a person opens (`openNetwork` resolves a name, each start). An address this computer gets during a
 *           run is closed in the namespace too (`LATER_POLL_MS`). The internet is there (a CLI's model, its package registries) with no proxy setting;
 *           the person's loopback services (an ssh server, a browser's debugging port, a database) are not. The host is
 *           reached at the door's unix socket (./agent-door.mjs), bound in. Without pasta the network is shared, and
 *           GET /agents says so (`network: 'shared'`, `networkReason`).
 *   macOS   sandbox-exec: a profile that denies every read and write under the user level but the run's own files,
 *           and refuses the host's main port (the page and its token). The agent reaches the host at its door. It has
 *           no rule on launching or signals (`launchReason`).
 *   Windows an AppContainer (./agent-launcher.mjs): only the paths the run names are open, there is no loopback, and
 *           the door is a named pipe the launcher bridges to the host. Not run on a Windows computer yet for what it
 *           holds (`windowsHolds`, verified: none).
 *
 * The confinement is not the CLI's own sandbox (`agents.sandbox`): a thread started with --no-sandbox still runs in it.
 *
 *   agentConfinement({ userDir }) → { kind: 'bwrap' | 'sandbox-exec' | 'appcontainer' | null, reason, abstractSockets, pathSockets, network, networkReason, launchReason, blocked, pipe, socket, holds, wrap, close }
 *     network: 'own' (no loopback service of the person's, no machine of the local network) or 'shared'; networkReason
 *       says why it is shared. blocked: the ranges an own network does not reach (LOCAL_NETWORKS and this computer's).
 *     pathSockets (Linux): 'listed' (CONFINE: the door, the run's own sockets) or 'start' (covered at the wrap only).
 *     launchReason: macOS only: why a confined process can still start a program outside the sandbox. Null elsewhere.
 *     socket: the door's unix socket, where Linux's network is the agent's own (that namespace has no host loopback).
 *     holds: whether `wrap` holds authority files read-only (`hold`, below).
 *   close(): stops watching this computer's addresses (`wrap` starts it, for a network of its own).
 *   wrap(file, args, options, { read, write, interactive, hostPort, home, hold, netns, allow }) → [file, args, options]
 *     netns: false when the launch makes its own network namespace (a VPN thread's): no second one is made.
 *     allow: addresses and ranges of the local network the person opens (`opened` of `openNetwork`).
 *     names: `names` of `openNetwork`, written into the namespace's /etc/hosts: mDNS is not reached from there.
 *     read / write: paths the run needs; those under the user level are bound back (read-only / writable).
 *     interactive: a terminal (keeps its session and controlling terminal).
 *     hostPort: the host's main port, which macOS's profile refuses. home: where a CLI keeps its state (Windows).
 *     hold: { dirs, files }, the authority files the agent's process does not write (./authority-files.mjs). Linux: each
 *       is bound read-only, and each folder above one is bound onto itself (it stays writable, but a mount point is not
 *       renamed or removed), so no rename of a folder above moves a held file away from the path the host reads.
 *       macOS: the same as deny rules. Windows: the same as deny entries for the profile, which the launcher adds
 *       before the program starts and takes back after it (`windowsHolds`).
 *     Every wrap also holds what in the person's home runs later as the person (personStartup, below). Linux makes a
 *     held folder that does not exist yet (an empty one), so it can be bound; a file that does not exist is not bound,
 *     and a link is bound at its real path: the host judges both at the turn's end (./startup-guard.mjs).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { cidrOk, hostNameOk } from '../../domain/world/settings.js';
import { doorFile, doorPipe, doorSocket } from './agent-door.mjs';
import { LAUNCHER_CS } from './agent-launcher.mjs';

// What runs the agent's command inside bubblewrap, in the one interpreter a Linux computer has without a build step:
//   python3 -I -c CONFINE_RUN <scope 1|0> <door socket> <kept dev:ino,...> <file> <args...>
// Landlock's scope (ABI 6, Linux 6.12; `scope` 1): no abstract socket and no signal outside the sandbox. Then a seccomp
// filter whose connect and bind come to this process, which stays the command's parent: a connect to a path socket
// reaches the door, a socket kept at the start (`kept`, in the run's own folders) or one bound inside the sandbox, and
// nothing else, so a socket the person binds after the start is refused (EACCES). It needs the sandbox's own PID
// namespace: a listener outside it has no pid there. One line: a terminal's command is typed into a shell.
const CONFINE = String.raw`
import ctypes,errno,os,platform,signal,socket,stat,struct,sys,threading
c=ctypes.CDLL(None,use_errno=True)
c.syscall.restype=ctypes.c_long
c.ioctl.argtypes=[ctypes.c_int,ctypes.c_ulong,ctypes.c_void_p]
scope,door,kept,argv=sys.argv[1]=='1',sys.argv[2].encode(),sys.argv[3],sys.argv[4:]
AUDIT,SOCKET,PAIR,CONNECT,BIND,SECCOMP,X32={'x86_64':(0xC000003E,41,53,42,49,317,True),'aarch64':(0xC00000B7,198,199,203,200,277,False)}[platform.machine()]
def fail(m):sys.exit('confinement: '+m)
c.prctl(38,1,0,0,0)==0 or fail('no_new_privs failed')
if scope:
    # Landlock's scope: no abstract socket and no signal outside the sandbox.
    c.syscall(444,None,0,1)>=6 or fail('landlock scope needs ABI 6')
    a=ctypes.create_string_buffer(struct.pack('QQQ',0,0,3),24);fd=c.syscall(444,a,24,0)
    (fd>=0 and c.syscall(446,fd,0)==0) or fail('landlock_restrict_self failed')
    os.close(fd)
# The filter. connect and bind go to this process, which makes each itself on a copy of the socket and of the address,
# so no argument the agent changes after the check is used. No unix datagram socket (a send names any path), no io_uring (its
# connect does not pass the filter), and no second listener (the newest one would take connect from this one).
ALLOW,NOTIF=0x7fff0000,0x7fc00000
ERR=lambda e:0x00050000|e
P,L=[],{}
def op(code,k,jt=0,jf=0):P.append([code,jt,jf,k])
op(0x20,4);op(0x15,AUDIT,jt=1);op(0x06,ERR(errno.ENOSYS))
op(0x20,0)
if X32:op(0x35,0x40000000,jf=1);op(0x06,ERR(errno.ENOSYS))
for nr,to in ((CONNECT,'notif'),(BIND,'notif'),(425,'nosys'),(SECCOMP,'seccomp'),(SOCKET,'sock'),(PAIR,'sock')):op(0x15,nr,jt=to)
op(0x06,ALLOW)
L['notif']=len(P);op(0x06,NOTIF)
L['nosys']=len(P);op(0x06,ERR(errno.ENOSYS))
L['seccomp']=len(P);op(0x20,24);op(0x45,8,jf=1);op(0x06,ERR(errno.EPERM));op(0x06,ALLOW)
L['sock']=len(P);op(0x20,16);op(0x15,socket.AF_UNIX,jf=4);op(0x20,24);op(0x54,0xf);op(0x15,socket.SOCK_DGRAM,jf=1);op(0x06,ERR(errno.EACCES));op(0x06,ALLOW)
for i,p in enumerate(P):
    if isinstance(p[1],str):p[1]=L[p[1]]-i-1
prog=ctypes.create_string_buffer(b''.join(struct.pack('HBBI',*p) for p in P))
fprog=ctypes.create_string_buffer(struct.pack('HxxxxxxQ',len(P),ctypes.addressof(prog)))
parent,child=socket.socketpair()
pid=os.fork()
if pid==0:
    parent.close()
    lfd=c.syscall(SECCOMP,1,8,fprog)
    if lfd<0:os.write(2,b'confinement: no seccomp listener here\n');os._exit(126)
    socket.send_fds(child,[b'l'],[lfd]);os.close(lfd)
    child.recv(1);child.close()
    try:os.execvp(argv[0],argv)
    except OSError as e:os.write(2,f'{argv[0]}: {e.strerror}\n'.encode());os._exit(127)
child.close()
listener=socket.recv_fds(parent,1,1)[1][0]
c.prctl(4,0,0,0,0)  # not dumpable: an agent's process cannot trace this one
c.prctl(36,1,0,0,0)  # a subreaper: an orphan stays a child of this process, which may read its memory
parent.send(b'g');parent.close()
for s in (signal.SIGINT,signal.SIGQUIT,signal.SIGTSTP,signal.SIGTTIN,signal.SIGTTOU):signal.signal(s,signal.SIG_IGN)
for s in (signal.SIGTERM,signal.SIGHUP):signal.signal(s,lambda n,f:os.kill(pid,n))
RECV,SEND,VALID=0xC0502100,0xC0182101,0x40082102
KEPT={tuple(int(x) for x in k.split(':')) for k in kept.split(',') if k}
UNIX=struct.pack('H',socket.AF_UNIX)
def call(fn,fd,addr):
    b=ctypes.create_string_buffer(addr,len(addr))
    return 0 if fn(fd,b,len(addr))==0 else ctypes.get_errno()
def opt(fd,name):
    v=ctypes.c_int();n=ctypes.c_uint(4);c.getsockopt(fd,1,name,ctypes.byref(v),ctypes.byref(n));return v.value
OWN,LOCK=set(),threading.Lock()
def ours(t,kind):
    # No one listens at the socket file t yet, or its listener is in this PID namespace (the sandbox's): one outside
    # it (the person's) has no pid here.
    s=socket.socket(socket.AF_UNIX,kind)
    try:
        e=call(c.connect,s.fileno(),UNIX+b'/proc/self/fd/%d\0'%t)
        return e==errno.ECONNREFUSED if e else struct.unpack('3i',s.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[0]>0
    finally:s.close()
def reached(st):
    # The door, a socket kept at the start, or one this sandbox bound: nothing bound later outside it.
    if not stat.S_ISSOCK(st.st_mode) or (st.st_dev,st.st_ino) in KEPT|OWN:return 0
    try:
        d=os.stat(door)
        if (d.st_dev,d.st_ino)==(st.st_dev,st.st_ino):return 0
    except OSError:pass
    return errno.EACCES
def bind(fd,tid,p,kind):
    # In the agent's folder and with its umask. The file at the path after the bind is the agent's socket unless the
    # agent put another there meanwhile: a socket no one listens at yet, or one listened at inside the sandbox, is.
    d,name=os.path.split(p)
    base=b'/proc/%d/root'%tid if p.startswith(b'/') else b'/proc/%d/cwd/'%tid
    with LOCK:
        here=os.open('.',os.O_PATH|os.O_DIRECTORY)
        try:dirfd=os.open(base+d,os.O_PATH|os.O_DIRECTORY)
        except OSError as e:os.close(here);return e.errno
        mask=int([l for l in open(f'/proc/{tid}/status') if l.startswith('Umask:')][0].split()[1],8)
        old=os.umask(mask)
        try:
            os.fchdir(dirfd);e=call(c.bind,fd,UNIX+name+b'\0')
            if e:return e
            t=os.open(name,os.O_PATH|os.O_NOFOLLOW)
        except OSError:return 0
        finally:os.fchdir(here);os.umask(old);os.close(here);os.close(dirfd)
    try:
        st=os.fstat(t)
        if stat.S_ISSOCK(st.st_mode) and ours(t,kind):OWN.add((st.st_dev,st.st_ino))
    finally:os.close(t)
    return 0
def respond(nid,err):
    c.ioctl(listener,SEND,ctypes.create_string_buffer(struct.pack('=QqiI',nid,0,-err,0)))
def handle(nid,tid,nr,args):
    fd=pfd=t=None
    try:
        try:
            tgid=int([l for l in open(f'/proc/{tid}/status') if l.startswith('Tgid:')][0].split()[1])
            pfd=os.pidfd_open(tgid)
            with open(f'/proc/{tid}/mem','rb',0) as m:m.seek(args[1]);addr=m.read(min(args[2],128))
            fd=c.syscall(438,pfd,ctypes.c_int(args[0]&0xffffffff),0)
            # The thread still waits: every read above was of it.
            if c.ioctl(listener,VALID,ctypes.byref(ctypes.c_uint64(nid)))!=0:return
        except (OSError,ValueError,IndexError):return respond(nid,errno.EPERM)
        if fd<0:return respond(nid,ctypes.get_errno())
        if opt(fd,39)!=socket.AF_UNIX or len(addr)<3 or addr[:2]!=UNIX or addr[2]==0:return respond(nid,call(c.connect if nr==CONNECT else c.bind,fd,addr))
        p=addr[2:].split(b'\0')[0]
        if nr==BIND:return respond(nid,bind(fd,tid,p,opt(fd,3)))
        try:t=os.open((b'/proc/%d/root'%tid if p.startswith(b'/') else b'/proc/%d/cwd/'%tid)+p,os.O_PATH)
        except OSError as e:return respond(nid,e.errno)
        respond(nid,reached(os.fstat(t)) or call(c.connect,fd,UNIX+b'/proc/self/fd/%d\0'%t))
    except Exception:respond(nid,errno.EPERM)
    finally:
        for x in (fd,pfd,t):
            if x is not None and x>=0:os.close(x)
def serve():
    while True:
        b=ctypes.create_string_buffer(80)
        if c.ioctl(listener,RECV,b)!=0:
            if ctypes.get_errno() in (errno.EINTR,errno.ENOENT):continue
            return
        nid,tid,_,nr=struct.unpack_from('=QIIi',b.raw,0)
        threading.Thread(target=handle,args=(nid,tid,nr,struct.unpack_from('=6Q',b.raw,32)),daemon=True).start()
threading.Thread(target=serve,daemon=True).start()
while True:
    try:w,status=os.waitpid(-1,0)
    except ChildProcessError:break
    if w==pid:
        code=os.waitstatus_to_exitcode(status)
        if code<0:signal.signal(-code,signal.SIG_DFL);os.kill(os.getpid(),-code)
        sys.exit(code)
`;
const CONFINE_RUN = `import base64;exec(base64.b64decode('${Buffer.from(CONFINE).toString('base64')}'))`;

const within = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const onPath = (name, env) => [...(env.PATH ?? '').split(path.delimiter), '/usr/bin', '/bin', '/usr/local/bin'].filter(Boolean).map(d => path.join(d, name)).find(existsSync) ?? null;

/**
 * What in the home runs later, unconfined, as the person: the shells' startup files, ssh's keys and rc, a systemd user
 * unit, an autostart or desktop entry's command, git's global config (an alias, a pager, a hooks path); on macOS a
 * launch agent. An agent's process does not write them (docs/agent-clis.md § what an agent writes does not run as the
 * person). Its CLI's own state in the home (`.claude`, `.claude.json`, `.codex`, `.gemini`, `.cursor`, `.qwen`) stays writable.
 */
const STARTUP_FILES = ['.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile', '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout',
    '.bash_aliases', '.xprofile', '.xsessionrc', '.xinitrc', '.pam_environment', '.gitconfig'];
const STARTUP_DIRS = {
    linux: ['.ssh', '.local/bin', 'bin', '.config/fish', '.config/git', '.config/systemd', '.local/share/systemd', '.config/environment.d', '.config/autostart', '.local/share/applications'],
    darwin: ['.ssh', '.local/bin', 'bin', '.config/fish', '.config/git', 'Library/LaunchAgents'],
    win32: ['.ssh', '.config/git', 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup', 'Documents/PowerShell', 'Documents/WindowsPowerShell'],
};
/**
 * Each path is the person's: their global git config and every file it includes (`gitConfig`), and an absolute hooks
 * folder named there. An included file that does not exist yet is held as a startup file is (./startup-guard.mjs).
 */
export const personStartup = (home, platform = process.platform) => {
    const git = gitConfig(globalGitConfigs(home), home);
    return {
        dirs: [...(STARTUP_DIRS[platform] ?? STARTUP_DIRS.linux).map(n => path.join(home, n)), ...git.hooks],
        files: [...new Set([...STARTUP_FILES.map(n => path.join(home, n)), ...git.included])],
    };
};

/** git's global config files. */
export const globalGitConfigs = home => [path.join(home, '.gitconfig'), path.join(home, '.config', 'git', 'config')];

// git's own bound on nested includes (MAX_INCLUDE_DEPTH in its config.c).
const INCLUDE_DEPTH = 10;
const GIT_KEYS = /^(include|includeif\..*)\.path$|^core\.hookspath$/;

/**
 * The include paths and `core.hooksPath` values in a git config's text, as [key, value] in file order, keys as git
 * names them (`include.path`, `includeif.<condition>.path`, `core.hookspath`). For a computer with no git: git reads
 * them itself where it can (`configEntries`).
 */
export function configEntriesOf(text) {
    let section = null;
    const out = [];
    for (const raw of String(text).split('\n')) {
        let line = raw.replace(/(^|\s)[;#].*$/, '').trim();
        const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]\s*(.*)$/.exec(line);
        if (head) { section = head[1].toLowerCase() + (head[2] !== undefined ? `.${head[2].replace(/\\(.)/g, '$1')}` : ''); line = head[3]; }
        const kv = section && /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/.exec(line);
        if (!kv) continue;
        const key = `${section}.${kv[1].toLowerCase()}`;
        if (GIT_KEYS.test(key)) out.push([key, kv[2].replace(/^"(.*)"$/, '$1').trim()]);
    }
    return out;
}

/** What `configEntriesOf` reads, asked of git (its own parser: quoting, escapes, continued lines); [] for no file. */
function configEntries(file) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { return []; }
    // Most configs name neither: no git is started for them.
    if (!/include|hookspath/i.test(text)) return [];
    const r = spawnSync('git', ['config', '--file', file, '--null', '--get-regexp', GIT_KEYS.source], { cwd: '/', encoding: 'utf8', timeout: 5000, env: { PATH: [process.env.PATH, '/usr/bin', '/bin'].filter(Boolean).join(path.delimiter), GIT_CONFIG_NOSYSTEM: '1' } });
    if (r.status === 0) return r.stdout.split('\0').filter(Boolean).map(e => { const i = e.indexOf('\n'); return i < 0 ? [e, ''] : [e.slice(0, i), e.slice(i + 1)]; });
    if (r.status === 1) return [];
    return configEntriesOf(text);
}

/**
 * What git reads as the person from the config files `roots`, following `[include]` and every `[includeIf]` (a
 * condition can be true in another repository or later) to git's depth: `files`, the roots and every file included,
 * there or not; `included`, those but the roots; `hooks`, each absolute or `~/` hooks folder named; `relative`, each
 * relative one, which is a folder of each repository git runs in (./authority-files.mjs holds it there). An include
 * path is relative to the folder of the file that names it; a linked file's real folder is followed too.
 */
export function gitConfig(roots, home) {
    const files = [], hooks = [], relative = [], seen = new Set();
    const tilde = v => v.startsWith('~/') ? path.join(home, v.slice(2)) : v;
    const visit = (file, depth) => {
        if (seen.has(file) || depth > INCLUDE_DEPTH) return;
        seen.add(file);
        files.push(file);
        let real = null;
        try { real = realpathSync(file); } catch { }
        for (const [key, value] of configEntries(file)) {
            const v = tilde(value);
            if (!v) continue;
            if (key === 'core.hookspath') { (path.isAbsolute(v) ? hooks : relative).push(path.isAbsolute(v) ? path.resolve(v) : v); continue; }
            for (const dir of new Set([path.dirname(file), real && path.dirname(real)].filter(Boolean))) visit(path.resolve(dir, v), depth + 1);
        }
    };
    for (const r of roots) visit(r, 0);
    return { files, included: files.filter(f => !roots.includes(f)), hooks: [...new Set(hooks)], relative: [...new Set(relative)] };
}

/*
 * The agent's own network (Linux). pasta runs the confinement in a user and network namespace of its own and sends its
 * connections out through the host's sockets. `-T none -U none --no-map-gw`: no port of the host's loopback is in the
 * namespace, and the gateway's address is the real gateway, not the host. `-t none -u none`: nothing the agent listens
 * on is reached from outside. pasta gives the namespace the addresses of the interface with the default route, so
 * those are the namespace's own. ROUTES then adds the namespace's routing rules before the confinement starts: the
 * local network's ranges (LOCAL_NETWORKS) and every other address of this computer (a Docker bridge, a VPN's) are
 * unreachable, so a printer's Moonraker, a camera or a service of the person's on all addresses is no way round; the
 * name servers the namespace uses and the ranges a person opens (`agents.network.allow`) come first. A rule matches
 * the destination, not the next hop, so the internet through a gateway on the local network is still reached, and an
 * address this computer gets after the run starts in one of those ranges is covered. The namespace is root's for that
 * one step; bubblewrap then maps the person's uid back (--unshare-user), and the agent's process has no capability
 * over the namespace's rules.
 *
 * Only a process that stayed outside bubblewrap's user namespace can add a rule later, so ROUTES leaves one: a loop that
 * adds what the host appends to `agent-network/later` (its watcher, below), and ends with the run. The loop keeps the
 * namespace's capability; the agent's process is in a PID namespace inside it, and does not see it.
 */
const PASTA = ['--config-net', '-q', '--no-map-gw', '-t', 'none', '-u', 'none', '-T', 'none', '-U', 'none'];
/** Private, shared (CGNAT), link-local and multicast ranges, IPv4 then IPv6: the person's local network. */
export const LOCAL_NETWORKS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10', '224.0.0.0/4', 'fc00::/7', 'fe80::/10', 'ff00::/8'];
// $1: a file of rules, `<pref> <destination> <action>` a line. $2: the file the host appends later rules to, read again
// whenever its size changes (a rule that is there already fails, and nothing depends on it). The run is the rest; the
// loop's streams are closed, or a turn's pipes would stay open after its process ends.
export const ROUTES = 'r(){ e=0;while read p a t;do case $a in *:*)f=-6;;*)f=-4;;esac;ip $f rule add to $a pref $p $t||e=125;done<$1;return $e;};r $1||exit 125;l=$2;shift 2;'
    + '(exec </dev/null >/dev/null 2>&1;s=0;while kill -0 $$;do n=$(wc -c <$l);[ "$n" = "$s" ]||{ s=$n;r $l;};sleep 1;done)&exec "$@"';
const COMPUTER_PREF = 90;
const ruleTarget = a => a.includes('/') ? a : `${a}/${a.includes(':') ? 128 : 32}`;
/**
 * The rules ROUTES adds: `blocked` (this computer's addresses) unreachable first, so a range a person opens does not
 * reach this computer, but an address named in `open` stays open (a name server here, or the person's own choice); then
 * `open` (the name servers, a person's `agents.network.allow`) reached through the main table, then the local network
 * unreachable. The local table (the namespace's own addresses) is looked up before all of them.
 */
export function networkRules({ open = [], blocked = [] }) {
    const line = (pref, action) => a => `${pref} ${ruleTarget(a)} ${action}\n`;
    const opened = [...new Set(open.filter(cidrOk).map(ruleTarget))];
    const computer = [...new Set(blocked.filter(cidrOk).map(ruleTarget))].filter(a => !opened.includes(a));
    return computer.map(line(COMPUTER_PREF, 'unreachable')).join('') + opened.map(line(100, 'lookup main')).join('') + LOCAL_NETWORKS.map(line(200, 'unreachable')).join('');
}

const nameservers = file => { try { return [...readFileSync(file, 'utf8').matchAll(/^\s*nameserver\s+(\S+)/gm)].map(m => m[1].replace(/%.*$/, '')); } catch { return []; } };
const loopbackAddress = a => /^127\./.test(a) || a === '::1';

/**
 * Names in the namespace: it has no loopback of the host's, so a stub resolver there (systemd-resolved's 127.0.0.53)
 * is not reached. Its upstream servers are then bound over the file /etc/resolv.conf leads to.
 * → { resolv: [source, target] | null, servers } | { reason }
 */
function namesInside() {
    const servers = nameservers('/etc/resolv.conf').filter(a => !loopbackAddress(a));
    if (servers.length) return { resolv: null, servers };
    const upstream = '/run/systemd/resolve/resolv.conf', found = nameservers(upstream).filter(a => !loopbackAddress(a));
    if (!found.length) return { reason: 'this computer\'s name server is on its loopback, and no upstream server is listed (/run/systemd/resolve/resolv.conf)' };
    let target = '/etc/resolv.conf';
    try { target = realpathSync(target); } catch { }
    return { resolv: [upstream, target], servers: found };
}

/** Every address of this computer but loopback and link-local (LOCAL_NETWORKS holds link-local). */
export const computerAddresses = () => [...new Set(Object.values(os.networkInterfaces()).flat()
    .filter(a => a && !a.internal && !/^fe80:/i.test(a.address)).map(a => a.address.replace(/%.*$/, '')))];

/** How long a turn waits for the names in `agents.network.allow`, all of them together, and how many addresses a name opens. */
export const NAME_WAIT_MS = 3000;
export const NAME_ANSWERS = 8;

export const plainAddress = a => a.replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
/** Why a name's answer opens nothing. The person named a machine, and an answer can change: a name does not open this computer. */
function shutAnswer(a, own) {
    if (own.has(a)) return 'an address of this computer';
    if (loopbackAddress(a)) return 'loopback';
    if (a === '0.0.0.0' || a === '::') return 'no machine';
    return /^(22[4-9]|23\d)\./.test(a) || /^ff/i.test(a) ? 'multicast' : null;
}

const localBlocks = new net.BlockList();
for (const range of [...LOCAL_NETWORKS, '127.0.0.0/8', '0.0.0.0/8', '::1/128', '::/128']) {
    const [a, bits] = range.split('/');
    localBlocks.addSubnet(a, Number(bits), a.includes(':') ? 'ipv6' : 'ipv4');
}
/**
 * The one address rule for a request made on an agent's behalf outside its confinement: true for an address on the
 * person's local network (LOCAL_NETWORKS), loopback, the unspecified address or one of this computer's own. An
 * IPv4-mapped IPv6 address counts as its IPv4. Not an address at all counts as local (nothing is let through on doubt).
 */
export function localAddress(address, own = computerAddresses()) {
    const a = plainAddress(String(address ?? ''));
    const family = net.isIP(a);
    if (!family) return true;
    return localBlocks.check(a, family === 6 ? 'ipv6' : 'ipv4') || own.includes(a);
}

const guardMessages = {
    local: 'the URL reaches the local network, this computer or loopback; nothing was fetched',
    tooBig: max => `the answer is more than ${max} bytes`,
    badRedirect: 'the URL redirects to something that is no URL',
    redirectScheme: protocol => `the URL redirects to ${protocol}, not http(s)`,
    redirects: max => `the URL redirects more than ${max} times`,
    failed: why => `the URL could not be fetched: ${why}`
};

/**
 * The one fetch for a request an agent names and this host makes (a speaker's clip, a phone's tether). With `local`
 * (pass `localAddress` for an agent's request; null for a person's) every address the request would connect to, a
 * literal or a name's answer, is refused when `local(address)` is true, checked at connect time so a name that changes
 * its answer after a check reaches nothing either. Up to `redirects` hops are followed here, never by the client, each
 * checked the same way; with 0 a 3xx answer is returned as it is. -> { status, statusText, headers, location?, bytes }.
 * `fail(kind, detail)` builds the error for each refusal (kinds of `guardMessages`); `request` stands for http(s).request.
 */
export async function guardedFetch(first, { local = null, redirects = 0, maxBytes = Infinity, timeoutMs, idleMs, method = 'GET', headers = {}, body, localAddress, signal, request, fail = (kind, detail) => Object.assign(Error(typeof guardMessages[kind] === 'function' ? guardMessages[kind](detail) : guardMessages[kind]), { status: 422 }) } = {}) {
    let u = first;
    for (let hop = 0; hop <= redirects; hop++) {
        const literal = u.hostname.replace(/^\[|\]$/g, '');
        if (local && net.isIP(literal) && local(literal)) throw fail('local');
        const r = await oneRequest(u, { local, maxBytes, timeoutMs, idleMs, method, headers, body, localAddress, signal, request, fail });
        if (redirects && r.status >= 300 && r.status < 400 && r.location) {
            try { u = new URL(r.location, u); } catch { throw fail('badRedirect'); }
            if (u.protocol !== 'http:' && u.protocol !== 'https:') throw fail('redirectScheme', u.protocol);
            continue;
        }
        return r;
    }
    throw fail('redirects', redirects);
}

function oneRequest(u, { local, maxBytes, timeoutMs, idleMs, method, headers, body, localAddress, signal, request, fail }) {
    const lookup = (host, options, done) => dnsLookup(host, { ...options, all: true }, (e, list) => {
        if (e) return done(e);
        if (local && list.some(x => local(x.address))) return done(fail('local'));
        return options.all ? done(null, list) : done(null, list[0].address, list[0].family);
    });
    const signals = [timeoutMs ? AbortSignal.timeout(timeoutMs) : null, signal].filter(Boolean);
    return new Promise((resolve, reject) => {
        const send = request ?? (u.protocol === 'https:' ? https.request : http.request);
        const req = send(u, { method, headers, lookup, ...(localAddress ? { localAddress } : {}), ...(idleMs ? { timeout: idleMs } : {}), ...(signals.length ? { signal: AbortSignal.any(signals) } : {}) }, res => {
            const reply = { status: res.statusCode, statusText: res.statusMessage, headers: res.headers, location: res.headers.location };
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                return resolve({ ...reply, bytes: Buffer.alloc(0) });
            }
            const parts = [];
            let size = 0;
            res.on('data', d => {
                size += d.length;
                if (size > maxBytes) {
                    req.destroy();
                    return reject(fail('tooBig', maxBytes));
                }
                parts.push(d);
            });
            res.on('end', () => resolve({ ...reply, bytes: Buffer.concat(parts) }));
            res.on('error', e => reject(fail('failed', e.message)));
        });
        req.on('timeout', () => req.destroy(Error(`no answer in ${idleMs / 1000} s`)));
        req.on('error', e => reject(e.status ? e : e.cause?.status ? e.cause : fail('failed', e.message)));
        if (body !== undefined) req.write(body);
        req.end();
    });
}

/**
 * `agents.network.allow` as this computer resolves it now (A and AAAA, through the system's resolver: mDNS and the
 * router's names are the point). → { opened: addresses and ranges, names: [{ name, addresses, shut?, error? }],
 * notOpened: [{ entry, reason }] }
 */
export async function openNetwork(entries, { lookup = dnsLookup, own = computerAddresses(), waitMs = NAME_WAIT_MS } = {}) {
    const mine = new Set(own), named = entries.filter(e => !cidrOk(e) && hostNameOk(e));
    let timer;
    const late = new Promise(done => { timer = setTimeout(() => done({ error: 'did not answer' }), waitMs); });
    const answer = name => Promise.race([late, new Promise(done => lookup(name, { all: true, family: 0, order: 'verbatim' }, (e, list) => done(e ? { error: e.code ?? e.message } : { list: [...new Set(list.map(x => plainAddress(x.address)))] })))]);
    const found = new Map(await Promise.all(named.map(async name => [name, await answer(name)])));
    clearTimeout(timer);
    const opened = [], names = [], notOpened = [];
    for (const entry of entries) {
        if (cidrOk(entry)) { opened.push(entry); continue; }
        if (!found.has(entry)) { notOpened.push({ entry, reason: 'it is not a name, an address or a range' }); continue; }
        const { list = [], error } = found.get(entry);
        const shut = list.map(address => ({ address, reason: shutAnswer(address, mine) })).filter(x => x.reason);
        const addresses = list.filter(a => !shutAnswer(a, mine)).slice(0, NAME_ANSWERS);
        opened.push(...addresses);
        names.push({ name: entry, addresses, ...(shut.length ? { shut } : {}), ...(error ? { error } : {}) });
        if (!addresses.length) notOpened.push({ entry, reason: error ? `it did not resolve: ${error}` : `it resolved only to ${shut.map(x => `${x.address} (${x.reason})`).join(', ') || 'nothing'}` });
    }
    return { opened: [...new Set(opened)], names, notOpened };
}

function networkFile(userDir, name, text) {
    const file = path.join(userDir, 'agent-network', name), next = `${file}.${process.pid}.${Date.now()}`;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(next, text, { mode: 0o600 });
    renameSync(next, file);
    return file;
}

/** The file ROUTES reads, written afresh (and whole: a rename) for each run. */
const rulesFile = (userDir, open) => networkFile(userDir, 'rules', networkRules({ open, blocked: computerAddresses() }));

/** The namespace's /etc/hosts: this computer's, and each name a person opened. Null when no name resolved. */
function hostsFile(userDir, names) {
    const lines = names.flatMap(n => n.addresses.map(a => `${a} ${n.name.replace(/\.$/, '')}\n`)).join('');
    if (!lines) return null;
    let own = '';
    try { own = readFileSync('/etc/hosts', 'utf8'); } catch { }
    return networkFile(userDir, 'hosts', `${own}\n${lines}`);
}

// A second is the watcher's share of how long a later address stays open; the loop's `sleep 1` is the rest.
const LATER_POLL_MS = 1000;
/**
 * Watches this computer's addresses from the first confined start until `stop`, and appends a rule for each new one.
 * Every run's loop reads the same file, so each run gets each rule once. `open()`: the addresses a run keeps open now.
 */
function watchAddresses(userDir, open) {
    const file = path.join(userDir, 'agent-network', 'later');
    const known = new Set(computerAddresses());
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, '', { mode: 0o600 });
    const look = () => {
        const opened = open();
        for (const a of computerAddresses()) {
            if (known.has(a) || opened.has(ruleTarget(a))) continue;
            // A write that fails is tried again at the next look.
            try { appendFileSync(file, `${COMPUTER_PREF} ${ruleTarget(a)} unreachable\n`); known.add(a); } catch { }
        }
    };
    const timer = setInterval(look, LATER_POLL_MS);
    timer.unref?.();
    return { file, stop: () => clearInterval(timer) };
}

function probeNetwork(env, bwrap) {
    const shared = why => ({ network: 'shared', networkReason: `${why}: an agent's process shares the person's network, so a loopback service of the person's (an ssh server, a browser's debugging port) and every machine of the local network (a printer, a camera) are a way out` });
    const pasta = onPath('pasta', env);
    if (!pasta) return shared('pasta (the passt package) is not installed');
    if (!onPath('ip', env)) return shared('ip (iproute2) is not installed');
    const names = namesInside();
    if (names.reason) return shared(names.reason);
    // The rules a run gets, so a kernel without rules in a user's namespace shares the network instead of failing a run.
    const t = spawnSync(pasta, [...PASTA, '--', '/bin/sh', '-c', ROUTES, 'sh', '/dev/stdin', '/dev/null', bwrap, '--unshare-user', '--uid', String(process.getuid()), '--gid', String(process.getgid()), '--bind', '/', '/', '--', 'true'], { encoding: 'utf8', timeout: 20_000, input: networkRules({ open: names.servers }) });
    if (t.status !== 0) return shared(`pasta does not run here (${(t.stderr || t.error?.message || `exit ${t.status}`).trim()})`);
    return { network: 'own', networkReason: null, pasta, names };
}

const probed = new Map(); // platform → what this computer offers, found once per process
function probeLinux(env) {
    const bwrap = onPath('bwrap', env);
    if (!bwrap) return { kind: null, reason: 'bubblewrap (bwrap) is not installed: agents run unconfined, and can read the user level (install the bubblewrap package)' };
    const t = spawnSync(bwrap, ['--die-with-parent', '--unshare-pid', '--bind', '/', '/', '--proc', '/proc', '--dev', '/dev', '--', 'true'], { encoding: 'utf8', timeout: 10_000 });
    if (t.status !== 0) return { kind: null, reason: `bubblewrap does not run here (${(t.stderr || t.error?.message || `exit ${t.status}`).trim()}): agents run unconfined (an AppArmor rule for bwrap, or unprivileged user namespaces, is needed)` };
    const python = onPath('python3', env);
    // In bubblewrap's PID namespace, as a run is: CONFINE judges a listener by it.
    const runs = scope => !!python && spawnSync(bwrap, ['--die-with-parent', '--unshare-pid', '--bind', '/', '/', '--proc', '/proc', '--dev', '/dev', '--', python, '-I', '-c', CONFINE_RUN, scope, '/', '', 'true'], { encoding: 'utf8', timeout: 10_000 }).status === 0;
    const scoped = runs('1'), listed = scoped || runs('0');
    const reasons = [
        ...scoped ? [] : [`abstract sockets are not scoped (${python ? 'Landlock ABI 6, Linux 6.12, is not available' : 'python3 is not installed'}): an agent can reach an abstract socket of the person's session`],
        ...listed ? [] : [`path sockets are covered only at the start (${python ? 'this kernel has no seccomp listener, Linux 5.6' : 'python3 is not installed'}): an agent can reach a unix socket the person binds after its turn or terminal starts`],
    ];
    return { kind: 'bwrap', bwrap, python: listed ? python : null, scoped, reason: reasons.join('; ') || null, ...probeNetwork(env, bwrap) };
}

/** Every folder above `p` up to, not including, `stop` (shallowest first). */
const above = (p, stop) => { const out = []; for (let d = path.dirname(p); d !== stop && d !== path.dirname(d) && within(d, stop); d = path.dirname(d)) out.unshift(d); return out; };

/** Whether this user may rename an entry of folder `d` (a folder it cannot write keeps its entries where they are). */
const writableFolder = d => { try { accessSync(d, constants.W_OK); return true; } catch { return false; } };

/**
 * The mounts that hold `hold` read-only. Outside the user level: each folder above a held path whose own folder this
 * user can write, bound onto itself first (a bind's source is the computer's own tree, so it must come before anything
 * is hidden), the held paths last. Under the user level only what is bound back is there: the folders above a held
 * path, down from the bound folder, and the held path, after the binds back. A path inside a held folder is held by it.
 */
function holdMounts(userDir, hold, bound) {
    const visible = p => !within(p, userDir) || bound.some(b => within(p, b) && p !== b);
    const all = [...new Set([...hold.dirs, ...hold.files])].filter(visible);
    const held = all.filter(p => !hold.dirs.some(d => d !== p && within(p, d) && visible(d)));
    const early = new Set(), late = new Set();
    for (const p of held) {
        if (!within(p, userDir)) { for (const d of above(p, '/')) if (!within(d, userDir) && writableFolder(path.dirname(d))) early.add(d); continue; }
        const root = bound.filter(b => within(p, b) && p !== b).sort((x, y) => y.length - x.length)[0];
        for (const d of above(p, root)) late.add(d);
    }
    // Shallowest first: a bind's source is the computer's tree, so a folder bound after one inside it would cover it.
    const byDepth = (x, y) => x.length - y.length;
    const binds = ds => [...ds].sort(byDepth).flatMap(d => ['--bind-try', d, d]);
    return { early: binds(early), late: [...binds(late), ...held.sort(byDepth).flatMap(p => ['--ro-bind-try', p, p])] };
}

/**
 * The bound path sockets in /proc/net/unix's text that a run must not reach: each once, not an abstract one, not one in
 * a folder of `keep` (the run's own, the door's), not one already `hidden` with its folder, and only what `owned` says
 * is this user's (a socket of another user's is not touched). A path with a space is read whole; one with a newline is
 * not read.
 */
export function socketsToHide(text, { keep = [], hidden = [], owned = () => true } = {}) {
    const out = new Set();
    for (const line of String(text).split('\n')) {
        const p = /^[0-9a-f]+:(?:\s+\S+){6} (\/.*)$/i.exec(line)?.[1];
        if (!p || out.has(p) || keep.some(d => within(p, d)) || hidden.some(d => within(p, d)) || !owned(p)) continue;
        out.add(p);
    }
    return [...out];
}

/**
 * This user's listening path sockets now (an editor's server, an ssh control master, Docker's, gpg-agent's): `hide`,
 * those outside the run's own folders, and `kept`, the `dev:ino` of those in them. A folder of the run that is the home
 * or holds it keeps nothing: the home is not a folder a run needs whole. Read at each wrap. Where CONFINE runs, `kept`
 * and the door are all a run reaches; elsewhere `hide` is covered and a socket bound after the wrap is not.
 */
function personSockets({ userDir, read, write, home, hidden }) {
    let text;
    try { text = readFileSync('/proc/net/unix', 'utf8'); } catch { return { hide: [], kept: '' }; }
    const uid = process.getuid?.();
    const keep = [...read, ...write].filter(p => p !== userDir && !within(home, p));
    const socket = p => { try { const s = lstatSync(p); return s.isSocket() && s.uid === uid ? s : null; } catch { return null; } };
    const kept = socketsToHide(text, { owned: p => keep.some(d => within(p, d)) && !!socket(p) }).map(socket).filter(Boolean).map(s => `${s.dev}:${s.ino}`);
    return { hide: socketsToHide(text, { keep, hidden, owned: p => !!socket(p) }), kept: [...new Set(kept)].join(',') };
}

function bwrapArgv(found, { userDir, read, write, interactive, env, hold, netns, hosts, home }) {
    const holding = holdMounts(userDir, hold, [...read, ...write].filter(p => within(p, userDir) && p !== userDir));
    // In pasta's namespace the process is root: a user namespace of its own gives the person's uid back.
    const user = netns ? ['--unshare-user', '--uid', String(process.getuid()), '--gid', String(process.getgid())] : [];
    const a = [...user, '--die-with-parent', '--unshare-pid', '--unshare-ipc', '--bind', '/', '/', ...holding.early, '--dev', '/dev', '--proc', '/proc'];
    // The GPU devices: an agent's scripts run models and simulators.
    for (const d of readdirSync('/dev').filter(n => /^(nvidia|dri$|kfd$)/.test(n))) a.push('--dev-bind-try', `/dev/${d}`, `/dev/${d}`);
    a.push('--tmpfs', '/run', '--ro-bind-try', '/run/systemd/resolve', '/run/systemd/resolve');
    if (netns && found.names.resolv) a.push('--ro-bind', ...found.names.resolv);
    if (hosts) a.push('--ro-bind', hosts, '/etc/hosts');
    if (env.XDG_RUNTIME_DIR?.startsWith('/run/')) a.push('--perms', '0700', '--dir', env.XDG_RUNTIME_DIR);
    // The person's terminal multiplexer and ssh-agent folders, hidden whole: a client there types into the person's
    // shell, or signs as them. A socket elsewhere is covered one by one, below.
    const uid = process.getuid?.();
    const tmpHidden = (() => { try { return readdirSync('/tmp'); } catch { return []; } })()
        .filter(n => n === `tmux-${uid}` || /^ssh-[A-Za-z0-9]+$/.test(n) || n === '.X11-unix' || n === '.ICE-unix').map(n => `/tmp/${n}`);
    for (const d of tmpHidden) a.push('--tmpfs', d);
    a.push('--tmpfs', userDir);
    for (const p of read) if (within(p, userDir) && p !== userDir) a.push('--ro-bind-try', p, p);
    for (const p of write) if (within(p, userDir) && p !== userDir) a.push('--bind-try', p, p);
    a.push(...holding.late);
    const sockets = personSockets({ userDir, read, write, home, hidden: ['/run', userDir, ...tmpHidden] });
    // Without CONFINE's filter, last, so no bind back or hold lays a socket open again: a connect to /dev/null is refused.
    if (!found.python) for (const p of sockets.hide) a.push('--ro-bind', '/dev/null', p);
    // A turn has no terminal: a session of its own takes it off any the host has (TIOCSTI).
    if (!interactive) a.push('--new-session');
    return { argv: a, kept: sockets.kept };
}

/**
 * `hold` as paths a bind or an access rule can name. A held folder the person has not made (no autostart entry yet, a
 * repository with no hooks folder) is made empty, so the agent's process cannot make the first one. A missing file
 * stays open: bubblewrap would make it in the real home, and an empty startup file changes which one the shell reads
 * (./startup-guard.mjs judges it at the turn's end). A link is held at its real path: bubblewrap looks for a link's
 * target inside the new root, where an absolute one is not found. The link itself is judged too.
 */
function heldOnDisk(hold) {
    for (const d of hold.dirs) if (!existsSync(d)) { try { mkdirSync(d, { recursive: true, mode: 0o700 }); } catch { } }
    const realOf = x => { try { return realpathSync(x); } catch { return null; } };
    return { dirs: [...new Set(hold.dirs.map(realOf).filter(Boolean))], files: [...new Set(hold.files.map(realOf).filter(Boolean))] };
}

// The kernel's own limit on links followed in one path (MAXSYMLINKS on macOS and Linux).
const MAX_LINKS = 40;
const sbString = s => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
export function sandboxProfile({ userDir, read = [], write = [], hostPort = null, hold = { dirs: [], files: [] } }) {
    const inside = ps => ps.filter(p => within(p, userDir) && p !== userDir);
    // A held path: no write in it, and no rename or removal of a folder above it (the last rule that matches wins).
    const folders = [...new Set([...hold.dirs, ...hold.files].flatMap(p => above(p, '/')))];
    return [
        '(version 1)',
        '(allow default)',
        `(deny file-read* file-write* (subpath ${sbString(userDir)}))`,
        `(allow file-read-metadata (literal ${sbString(userDir)}))`,
        ...inside(read).map(p => `(allow file-read* (subpath ${sbString(p)}))`),
        ...inside(write).map(p => `(allow file-read* file-write* (subpath ${sbString(p)}))`),
        // "localhost" is the one host name this filter takes, and it holds both loopback addresses.
        ...(hostPort ? [`(deny network-outbound (remote ip "localhost:${hostPort}"))`] : []),
        ...hold.dirs.map(p => `(deny file-write* (subpath ${sbString(p)}))`),
        ...hold.files.map(p => `(deny file-write* (literal ${sbString(p)}))`),
        ...folders.map(p => `(deny file-write* (literal ${sbString(p)}))`),
    ].join('\n');
}

/**
 * Where a path is, as a sandbox that matches real paths sees it, whether or not it exists yet. The deepest folder that
 * exists is resolved and the rest kept (/tmp/x/new is /private/tmp/x/new on macOS). A dangling link goes to its target,
 * where a write through it makes the file. A loop has no real path, so it stays as given.
 */
export function realUnborn(p) {
    let hops = 0;
    const walk = x => {
        try { return realpathSync(x); } catch { }
        const up = path.dirname(x);
        if (up === x) return x;
        let target = null;
        try { target = readlinkSync(x); } catch { }
        if (target === null) return path.join(walk(up), path.basename(x));
        if (++hops > MAX_LINKS) throw new Error('link loop');
        return walk(path.resolve(walk(up), target));
    };
    try { return walk(p); } catch { return p; }
}

/**
 * `sandboxProfile` with each path at its real place. A held path is also denied as given: a link as itself (no unlink,
 * no rename over it). A held folder as well, by its literal path (no create).
 */
export function macProfile({ userDir, read = [], write = [], hostPort = null, hold }) {
    return sandboxProfile({ userDir: realUnborn(userDir), read: read.map(realUnborn), write: write.map(realUnborn), hostPort, hold: { dirs: hold.dirs.map(realUnborn), files: [...new Set([...hold.files, ...hold.dirs, ...hold.files.map(realUnborn)])] } });
}

// Where each CLI keeps its state in the home: the rest of the home is closed to an AppContainer.
const WINDOWS_CLI_STATE = ['.claude', '.claude.json', '.codex', '.gemini', '.cursor', '.qwen'];

/**
 * What the launcher opens to the AppContainer. An access rule on a folder reaches all it holds, so a folder that holds
 * the user level (the home, as a working folder) is opened child by child around it, and only `list`ed itself. Inside
 * the user level only the paths named are opened, never the user level.
 */
export function windowsGrants({ userDir, read = [], write = [] }) {
    const list = new Set();
    const open = (p, into) => {
        if (p === userDir) return;
        if (within(p, userDir) || !within(userDir, p)) return void into.add(p);
        list.add(p);
        for (const n of readdirSync(p)) open(path.join(p, n), into);
    };
    const r = new Set(), w = new Set();
    for (const p of read) open(p, r);
    for (const p of write) open(p, w);
    return { read: [...r], write: [...w], list: [...list] };
}

const winKey = p => path.win32.normalize(p).replace(/\\+$/, '').toLowerCase();
const winInside = (p, d) => winKey(p).startsWith(`${winKey(d)}\\`);
/** Every folder above `p` but its drive's root (shallowest last): a root is not renamed. */
function winAbove(p) {
    const out = [];
    for (let d = path.win32.dirname(p); d !== path.win32.dirname(d); d = path.win32.dirname(d)) out.push(d);
    return out;
}

/**
 * What holds `hold` (./authority-files.mjs) read-only for the profile: pure, so it is tested with no Windows computer.
 * An NTFS list reads explicit deny, explicit allow, then what is inherited, nearest folder first. So the working
 * folder's inherited allow loses to an entry on each held path, and:
 *
 *   deny    [{ path, inherit }]: no write, removal or change of its access list. A folder's entry is inherited, so what
 *           the host makes in it later (a new run) is held too; the host's own token does not hold the profile's SID.
 *   guard   each folder above a held path: no rename or removal of that folder itself, so the path the host reads keeps
 *           naming the file it held. Modify gives no FILE_DELETE_CHILD, so the agent can remove only what has DELETE.
 *   write   without a path inside a held one: an explicit allow there would beat the inherited deny. Linux's and macOS's
 *           holds also win. Such a path goes to `read`.
 *
 * Every held path is denied, not only those under this run's `write`: a rule an earlier run left stays open
 * (docs/next: a Windows folder stays open to the profile after its run).
 */
export function windowsHolds({ hold, read = [], write = [] }) {
    const dirs = hold.dirs.map(p => path.win32.normalize(p)), seen = new Set();
    const deny = [...dirs.map(p => ({ path: p, inherit: true })), ...hold.files.map(p => ({ path: path.win32.normalize(p), inherit: false }))]
        .filter(h => !seen.has(winKey(h.path)) && seen.add(winKey(h.path)) && !dirs.some(d => winInside(h.path, d)))
        .sort((a, b) => winKey(a.path) < winKey(b.path) ? -1 : 1);
    const denied = new Set(deny.map(h => winKey(h.path)));
    const guard = [...new Map(deny.flatMap(h => winAbove(h.path)).map(p => [winKey(p), p])).entries()].filter(([k]) => !denied.has(k)).map(([, p]) => p);
    const heldWrite = p => deny.some(h => winKey(p) === winKey(h.path) || (h.inherit && winInside(p, h.path)));
    return { read: [...read, ...write.filter(heldWrite)], write: write.filter(p => !heldWrite(p)), deny, guard };
}

/**
 * The launcher's list of holds, one line each: H a folder, F a file, G a folder above one. A file, because a command
 * line has a limit and this list has none. The user level, which no profile opens.
 */
function holdsFile(userDir, { deny, guard }) {
    const file = path.join(userDir, 'agent-holds', `${randomUUID()}.plan`);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, [...deny.map(h => `${h.inherit ? 'H' : 'F'}\t${h.path}`), ...guard.map(p => `G\t${p}`)].join('\n'), { mode: 0o600 });
    return file;
}

function probeWindows(env, userDir) {
    const csc = path.join(env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    if (!existsSync(csc)) return { kind: null, reason: `${csc} is missing, so the AppContainer launcher cannot be built: agents run unconfined (.NET Framework 4 is a Windows feature)` };
    const dir = path.join(userDir, 'cache', 'agent-launcher'), id = createHash('sha256').update(LAUNCHER_CS).digest('hex').slice(0, 16);
    const launcher = path.join(dir, `${id}.exe`);
    if (!existsSync(launcher)) {
        const source = path.join(dir, `${id}.cs`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(source, LAUNCHER_CS);
        const t = spawnSync(csc, ['/nologo', '/optimize+', '/target:exe', '/r:System.Core.dll', `/out:${launcher}`, source], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
        if (t.status !== 0) return { kind: null, reason: `the AppContainer launcher does not build (${(t.stdout || t.stderr || t.error?.message || `exit ${t.status}`).trim()}): agents run unconfined` };
    }
    return { kind: 'appcontainer', launcher, reason: null };
}

/**
 * `platform`, `env`: injectable for a test. The probe runs once per platform per process (on Windows once per user
 * level, which holds the launcher it builds).
 */
export function agentConfinement({ userDir, platform = process.platform, env = process.env } = {}) {
    const dir = path.resolve(userDir);
    const key = platform === 'win32' ? `win32:${dir}` : platform;
    if (!probed.has(key)) {
        probed.set(key, platform === 'linux' ? probeLinux(env)
            : platform === 'darwin' ? (existsSync('/usr/bin/sandbox-exec') ? { kind: 'sandbox-exec', reason: null } : { kind: null, reason: '/usr/bin/sandbox-exec is missing: agents run unconfined' })
                : platform === 'win32' ? probeWindows(env, dir)
                    : { kind: null, reason: `agents run unconfined on ${platform}` });
    }
    const p = probed.get(key);
    let watcher = null, keptOpen = new Set();
    const wrap = (file, args, options = {}, { read = [], write = [], interactive = false, hostPort = null, home = null, hold = null, netns = true, allow = [], names = [] } = {}) => {
        const r = read.filter(Boolean).map(x => path.resolve(x)), w = write.filter(Boolean).map(x => path.resolve(x));
        const startupHome = path.resolve(home ?? (options.env ?? env).HOME ?? os.homedir());
        const startup = personStartup(startupHome, platform);
        const h = { dirs: [...hold?.dirs ?? [], ...startup.dirs], files: [...hold?.files ?? [], ...startup.files] };
        if (p.kind === 'bwrap') {
            const held = heldOnDisk(h);
            const own = netns && p.network === 'own';
            const hosts = own ? hostsFile(dir, names) : null;
            const b = bwrapArgv(p, { userDir: dir, read: r, write: w, interactive, env: options.env ?? env, hold: held, netns: own, hosts, home: startupHome });
            const tail = p.python ? [p.python, '-I', '-c', CONFINE_RUN, p.scoped ? '1' : '0', doorSocket(dir), b.kept, file, ...args] : [file, ...args];
            const argv = [...b.argv, '--', ...tail];
            if (!own) return [p.bwrap, argv, options];
            // The watcher starts before the rules are written, so an address is in one or the other.
            const open = [...p.names.servers, ...allow];
            keptOpen = new Set(open.map(ruleTarget));
            watcher ??= watchAddresses(dir, () => keptOpen);
            return [p.pasta, [...PASTA, '--', '/bin/sh', '-c', ROUTES, 'sh', rulesFile(dir, open), watcher.file, p.bwrap, ...argv], options];
        }
        if (p.kind === 'sandbox-exec') {
            return ['/usr/bin/sandbox-exec', ['-p', macProfile({ userDir: dir, read: r, write: w, hostPort, hold: h }), file, ...args], options];
        }
        if (p.kind === 'appcontainer') {
            const state = home ? WINDOWS_CLI_STATE.map(n => path.join(home, n)).filter(existsSync) : [];
            const g = windowsGrants({ userDir: dir, read: [...r, path.dirname(path.resolve(file))], write: [...w, ...state] });
            const plan = windowsHolds({ hold: heldOnDisk(h), read: g.read, write: g.write });
            const lines = [`Q\t${holdsFile(dir, plan)}`, ...plan.read.map(x => `R\t${x}`), ...plan.write.map(x => `W\t${x}`), ...g.list.map(x => `L\t${x}`), `P\t${doorPipe(dir)}`, `D\t${doorFile(dir)}`];
            return [p.launcher, [Buffer.from(lines.join('\n')).toString('base64'), file, ...args], options];
        }
        return [file, args, options];
    };
    // Windows's AppContainer has no loopback; macOS's profile refuses the host's main port only.
    const network = p.kind === 'appcontainer' || p.network === 'own' ? 'own' : 'shared';
    const networkReason = network === 'own' ? null : p.networkReason ?? (p.kind === 'sandbox-exec' ? 'macOS\'s profile refuses only the host\'s main port: a loopback service of the person\'s is a way out' : p.reason);
    // What the profile does not close (docs/next/macos-confinement-launch-and-signals.md): no Mac has shown what a CLI can lose.
    const launchReason = p.kind === 'sandbox-exec' ? 'macOS\'s profile has no rule on launching or signals: an agent\'s process can ask launchd or Launch Services to start a program outside the sandbox, as you, and can signal your processes' : null;
    // A network namespace has abstract sockets of its own.
    const abstractSockets = p.kind === 'bwrap' ? (p.scoped || network === 'own' ? 'scoped' : 'open') : null;
    // 'listed': the door, the sockets in the run's own folders at its start and those it binds; 'start': every other
    // socket of the person's at the start is covered, and one bound later is not.
    const pathSockets = p.kind === 'bwrap' ? (p.python ? 'listed' : 'start') : null;
    // What the agent's own network does not reach (GET /agents): the local network and this computer's other addresses.
    const blocked = p.network === 'own' ? [...LOCAL_NETWORKS, 'this computer\'s addresses'] : null;
    return { kind: p.kind, reason: p.reason, abstractSockets, pathSockets, network, networkReason, launchReason, blocked, pipe: p.kind === 'appcontainer' ? doorPipe(dir) : null, socket: p.network === 'own' ? doorSocket(dir) : null, holds: !!p.kind, wrap, close: () => { watcher?.stop(); watcher = null; } };
}
