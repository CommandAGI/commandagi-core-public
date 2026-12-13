/**
 * The Windows launcher of an agent's process (./agent-sandbox.mjs): C#, built once by the csc.exe every Windows computer
 * has in .NET Framework, so the host needs no native dependency and no build step.
 *
 *   launcher.exe <base64 spec> <file> <args…>
 *
 * The spec's lines, each `<letter>\t<value>`: R a path the agent reads, W one it writes, L a folder it may list, P the
 * door's pipe, D the door's connection file, Q the file that lists what is held (holdsFile, ./agent-sandbox.mjs). The
 * launcher:
 *
 *   1. makes the AppContainer profile, one for this computer's agents; its capability is internetClient, so the CLI
 *      reaches its model, and an AppContainer has no loopback, so neither of the host's ports is there;
 *   2. denies the profile each held path and the rename of each folder above one. Every agent shares the profile, so
 *      a deny reaches every run of this computer: each launcher keeps its list as a lease (`<pid>-<start>.lease`, in the
 *      list's folder), and a deny goes when the last live lease that names it goes, under one mutex. A launcher that
 *      was killed left a lease with no process: the next launcher takes its denies back, and until then they hold;
 *   3. puts the profile on each named path (nothing else of the user's is open to an AppContainer), and on each parent
 *      only what lets a program resolve the path;
 *   4. serves the pipe with the profile allowed on it, and bridges each connection to the door's port. A program of
 *      Node's cannot set a pipe's ACL, and a pipe an AppContainer may open needs one, so the launcher holds it;
 *   5. starts the program in the AppContainer, in a job that ends with the launcher, so a process the agent leaves
 *      behind ends with it, ends that job before it gives its holds back, and answers with the program's exit code.
 *
 * What it holds has not run on a Windows computer (verified: none; docs/agent-clis.md).
 */
export const LAUNCHER_CS = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class Launcher {
    const string PROFILE = "commandagi.agent";
    const string INTERNET_CLIENT = "S-1-15-3-1";
    static readonly SecurityIdentifier ALL_PACKAGES = new SecurityIdentifier("S-1-15-2-1");
    // All a write can be: the data, a child, removal, and the entries themselves. Reading stays.
    const FileSystemRights HELD = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
    const int ALREADY_EXISTS = unchecked((int)0x800700B7);
    const uint SE_GROUP_ENABLED = 4, CREATE_SUSPENDED = 4, CREATE_UNICODE_ENVIRONMENT = 0x400, EXTENDED_STARTUPINFO_PRESENT = 0x80000;
    const uint DACL_SECURITY_INFORMATION = 4;
    const uint STARTF_USESTDHANDLES = 0x100, HANDLE_FLAG_INHERIT = 1, INFINITE = 0xFFFFFFFF, KILL_ON_JOB_CLOSE = 0x2000;
    const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x20009, JOB_EXTENDED_LIMITS = 9;
    const int STD_INPUT = -10, STD_OUTPUT = -11, STD_ERROR = -12;

    [StructLayout(LayoutKind.Sequential)] struct SidAndAttributes { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential)] struct SecurityCapabilities { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo {
        public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute; public uint dwFlags; public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo StartupInfo; public IntPtr lpAttributeList; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInformation { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)] struct JobBasicLimits { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)] struct JobExtendedLimits { public JobBasicLimits Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string description, IntPtr capabilities, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int GetAppContainerFolderPath(string sid, out IntPtr path);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool SetFileSecurity(string path, uint information, byte[] descriptor);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInformation information);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobExtendedLimits information, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);

    static void Check(bool ok, string what) { if (!ok) throw new Exception(what + " failed: " + new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()).Message); }

    static IntPtr ProfileSid() {
        IntPtr sid;
        int hr = CreateAppContainerProfile(PROFILE, PROFILE, "CommandAGI's agents", IntPtr.Zero, 0, out sid);
        if (hr == ALREADY_EXISTS) hr = DeriveAppContainerSidFromAppContainerName(PROFILE, out sid);
        if (hr != 0) throw new Exception("the AppContainer profile: HRESULT 0x" + hr.ToString("X8"));
        return sid;
    }

    static bool Holds(AuthorizationRuleCollection rules, SecurityIdentifier sid, FileSystemRights rights) {
        foreach (FileSystemAccessRule r in rules)
            if ((r.IdentityReference.Equals(sid) || r.IdentityReference.Equals(ALL_PACKAGES)) && r.AccessControlType == AccessControlType.Allow && (r.FileSystemRights & rights) == rights) return true;
        return false;
    }
    static void Grant(string p, SecurityIdentifier sid, FileSystemRights rights, bool inherit) {
        if (Directory.Exists(p)) {
            DirectorySecurity s = Directory.GetAccessControl(p, AccessControlSections.Access);
            if (Holds(s.GetAccessRules(true, true, typeof(SecurityIdentifier)), sid, rights)) return;
            s.AddAccessRule(new FileSystemAccessRule(sid, rights, inherit ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit : InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
            // SetAccessControl walks every file under the folder, even for a rule nothing inherits: on C:\ that is the
            // whole disk. SetFileSecurity writes this one folder.
            if (inherit) Directory.SetAccessControl(p, s);
            else SetFileSecurity(p, DACL_SECURITY_INFORMATION, s.GetSecurityDescriptorBinaryForm());
        } else if (File.Exists(p)) {
            FileSecurity s = File.GetAccessControl(p, AccessControlSections.Access);
            if (Holds(s.GetAccessRules(true, true, typeof(SecurityIdentifier)), sid, rights)) return;
            s.AddAccessRule(new FileSystemAccessRule(sid, rights, AccessControlType.Allow));
            File.SetAccessControl(p, s);
        }
    }
    // A program resolves a path one parent at a time (Node's realpath does): each parent shows its attributes, not its names.
    static void Parents(string p, SecurityIdentifier sid) {
        for (DirectoryInfo d = Directory.GetParent(p); d != null; d = d.Parent) {
            try { Grant(d.FullName, sid, FileSystemRights.ReadAttributes | FileSystemRights.Traverse | FileSystemRights.Synchronize, false); }
            catch (UnauthorizedAccessException) { } // a folder this user cannot change: a system folder
        }
    }

    static FileSystemAccessRule HoldRule(char kind, SecurityIdentifier sid) {
        if (kind == 'G') return new FileSystemAccessRule(sid, FileSystemRights.Delete, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Deny);
        if (kind == 'H') return new FileSystemAccessRule(sid, HELD, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Deny);
        return new FileSystemAccessRule(sid, HELD, AccessControlType.Deny);
    }
    static bool HasRule(FileSystemSecurity s, FileSystemAccessRule rule) {
        foreach (FileSystemAccessRule r in s.GetAccessRules(true, false, typeof(SecurityIdentifier)))
            if (r.IdentityReference.Equals(rule.IdentityReference) && r.AccessControlType == rule.AccessControlType && r.InheritanceFlags == rule.InheritanceFlags && (r.FileSystemRights & rule.FileSystemRights) == rule.FileSystemRights) return true;
        return false;
    }
    static bool HasAllow(FileSystemSecurity s, SecurityIdentifier sid) {
        foreach (FileSystemAccessRule r in s.GetAccessRules(true, false, typeof(SecurityIdentifier)))
            if (r.IdentityReference.Equals(sid) && r.AccessControlType == AccessControlType.Allow) return true;
        return false;
    }
    // An earlier run's working folder inside a held folder keeps an explicit allow, and that comes before an inherited deny.
    static void ClearAllows(string dir, SecurityIdentifier sid) {
        FileSystemAccessRule allow = new FileSystemAccessRule(sid, FileSystemRights.Read, AccessControlType.Allow);
        foreach (string p in Directory.GetFileSystemEntries(dir)) {
            try {
                FileAttributes a = File.GetAttributes(p);
                if ((a & FileAttributes.ReparsePoint) != 0) continue;
                bool folder = (a & FileAttributes.Directory) != 0;
                FileSystemSecurity s = folder ? (FileSystemSecurity)Directory.GetAccessControl(p, AccessControlSections.Access) : File.GetAccessControl(p, AccessControlSections.Access);
                if (HasAllow(s, sid)) {
                    s.RemoveAccessRuleAll(allow);
                    if (folder) Directory.SetAccessControl(p, (DirectorySecurity)s); else File.SetAccessControl(p, (FileSecurity)s);
                }
                if (folder) ClearAllows(p, sid);
            }
            catch (UnauthorizedAccessException) { } // not the person's to change, so not the profile's by this launcher
            catch (IOException) { } // gone since the listing
        }
    }
    static void SetHold(char kind, string p, SecurityIdentifier sid, bool on) {
        FileSystemAccessRule rule = HoldRule(kind, sid);
        if (kind == 'F') {
            if (!File.Exists(p)) return;
            FileSecurity f = File.GetAccessControl(p, AccessControlSections.Access);
            if (on) f.AddAccessRule(rule); else f.RemoveAccessRuleSpecific(rule);
            File.SetAccessControl(p, f);
            return;
        }
        if (!Directory.Exists(p)) return;
        DirectorySecurity s = Directory.GetAccessControl(p, AccessControlSections.Access);
        if (on && HasRule(s, rule)) return;
        if (on) s.AddAccessRule(rule); else s.RemoveAccessRuleSpecific(rule);
        // As in Grant: SetAccessControl walks what the folder holds, which a held folder's entry must reach and a guard's need not.
        if (kind == 'G') SetFileSecurity(p, DACL_SECURITY_INFORMATION, s.GetSecurityDescriptorBinaryForm());
        else Directory.SetAccessControl(p, s);
        if (on && kind == 'H') ClearAllows(p, sid);
    }
    static void Hold(string line, SecurityIdentifier sid) {
        try { SetHold(line[0], line.Substring(2), sid, true); }
        catch (UnauthorizedAccessException) { if (line[0] != 'G') throw; } // a system folder above: no agent's rule is there
    }

    static bool Alive(string lease) {
        string[] name = Path.GetFileNameWithoutExtension(lease).Split('-');
        try { using (Process p = Process.GetProcessById(int.Parse(name[0]))) return p.StartTime.Ticks.ToString() == name[1]; }
        catch (ArgumentException) { return false; }
        catch (InvalidOperationException) { return false; }
    }
    // Under the mutex. Takes back each deny that only leases with no process name; 'leaving' is a lease that is ending.
    static void Settle(string folder, string leaving, SecurityIdentifier sid) {
        HashSet<string> live = new HashSet<string>(), gone = new HashSet<string>();
        List<string> ended = new List<string>();
        foreach (string lease in Directory.GetFiles(folder, "*.lease")) {
            bool ending = lease == leaving || !Alive(lease);
            (ending ? gone : live).UnionWith(File.ReadAllLines(lease));
            if (ending) ended.Add(lease);
        }
        gone.ExceptWith(live);
        foreach (string line in gone) {
            if (line.Length < 3) continue;
            try { SetHold(line[0], line.Substring(2), sid, false); }
            catch (UnauthorizedAccessException) { }
            catch (IOException) { }
        }
        foreach (string lease in ended) File.Delete(lease);
        foreach (string plan in Directory.GetFiles(folder, "*.plan"))
            if (File.GetLastWriteTimeUtc(plan) < DateTime.UtcNow.AddDays(-1)) File.Delete(plan); // a wrap no launcher started
    }
    static void Locked(Action work) {
        using (Mutex mutex = new Mutex(false, "Local\\commandagi.agent.holds")) {
            try { mutex.WaitOne(); }
            catch (AbandonedMutexException) { } // a launcher was killed holding it: this one has it now
            try { work(); }
            finally { mutex.ReleaseMutex(); }
        }
    }
    static string TakeHolds(string plan, SecurityIdentifier sid) {
        string folder = Path.GetDirectoryName(plan);
        Process me = Process.GetCurrentProcess();
        string lease = Path.Combine(folder, me.Id + "-" + me.StartTime.Ticks + ".lease");
        Locked(() => {
            File.Move(plan, lease); // the lease first: a launcher killed in this step leaves nothing no one takes back
            Settle(folder, null, sid);
            foreach (string line in File.ReadAllLines(lease)) if (line.Length > 2) Hold(line, sid);
        });
        return lease;
    }
    static void GiveHoldsBack(string lease, SecurityIdentifier sid) {
        try { Locked(() => Settle(Path.GetDirectoryName(lease), lease, sid)); }
        catch (Exception e) { Console.Error.WriteLine("the agent launcher: holds are kept until the next launcher: " + e.Message); }
    }

    static void Bridge(NamedPipeServerStream pipe, string doorFile) {
        try {
            int port = int.Parse(Regex.Match(File.ReadAllText(doorFile), @"127\.0\.0\.1:(\d+)").Groups[1].Value);
            using (TcpClient tcp = new TcpClient("127.0.0.1", port)) {
                Stream net = tcp.GetStream();
                Thread up = new Thread(() => { try { pipe.CopyTo(net); tcp.Client.Shutdown(SocketShutdown.Send); } catch (Exception) { } });
                up.IsBackground = true;
                up.Start();
                net.CopyTo(pipe);
                pipe.Flush();
                pipe.WaitForPipeDrain();
            }
        }
        catch (Exception) { }
        finally { pipe.Dispose(); }
    }
    static NamedPipeServerStream Instance(string name, PipeSecurity security) {
        return new NamedPipeServerStream(name, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, security);
    }
    static void Serve(string pipe, string doorFile, SecurityIdentifier package) {
        string name = pipe.Substring(pipe.LastIndexOf('\\') + 1);
        PipeSecurity security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(package, PipeAccessRights.ReadWrite | PipeAccessRights.Synchronize, AccessControlType.Allow));
        NamedPipeServerStream first = Instance(name, security); // before the program starts: its first call finds the pipe
        Thread accept = new Thread(() => {
            NamedPipeServerStream next = first;
            while (true) {
                NamedPipeServerStream held = next;
                held.WaitForConnection();
                Thread t = new Thread(() => Bridge(held, doorFile));
                t.IsBackground = true;
                t.Start();
                next = Instance(name, security);
            }
        });
        accept.IsBackground = true;
        accept.Start();
    }

    static string Quote(string a) {
        if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
        StringBuilder s = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in a) {
            if (c == '\\') { slashes++; continue; }
            s.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            slashes = 0;
            s.Append(c);
        }
        s.Append('\\', slashes * 2).Append('"');
        return s.ToString();
    }

    static IntPtr Std(int which) {
        IntPtr h = GetStdHandle(which);
        if (h != IntPtr.Zero && h != new IntPtr(-1)) SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        return h;
    }

    static string held;
    static SecurityIdentifier heldFor;

    static int Run(string[] argv) {
        IntPtr sidPointer = ProfileSid();
        SecurityIdentifier sid = heldFor = new SecurityIdentifier(sidPointer);
        string pipe = null, doorFile = null;
        foreach (string line in Encoding.UTF8.GetString(Convert.FromBase64String(argv[0])).Split('\n')) {
            if (line.Length < 3) continue;
            string value = line.Substring(2);
            switch (line[0]) {
                case 'Q': held = TakeHolds(value, sid); break;
                case 'R': Grant(value, sid, FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize, true); Parents(value, sid); break;
                case 'W': Grant(value, sid, FileSystemRights.Modify | FileSystemRights.Synchronize, true); Parents(value, sid); break;
                case 'L': Grant(value, sid, FileSystemRights.ReadData | FileSystemRights.ReadAttributes | FileSystemRights.Traverse | FileSystemRights.Synchronize, false); Parents(value, sid); break;
                case 'P': pipe = value; break;
                case 'D': doorFile = value; break;
            }
        }
        if (pipe != null) Serve(pipe, doorFile, sid);

        // TEMP of the person's is closed to the agent; the profile has a folder of its own.
        IntPtr folder;
        if (GetAppContainerFolderPath(sid.Value, out folder) == 0) {
            string temp = Path.Combine(Marshal.PtrToStringUni(folder), "Temp");
            Directory.CreateDirectory(temp);
            Environment.SetEnvironmentVariable("TEMP", temp);
            Environment.SetEnvironmentVariable("TMP", temp);
        }

        IntPtr internet;
        Check(ConvertStringSidToSid(INTERNET_CLIENT, out internet), "ConvertStringSidToSid");
        IntPtr capability = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SidAndAttributes)));
        Marshal.StructureToPtr(new SidAndAttributes { Sid = internet, Attributes = SE_GROUP_ENABLED }, capability, false);
        IntPtr capabilities = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecurityCapabilities)));
        Marshal.StructureToPtr(new SecurityCapabilities { AppContainerSid = sidPointer, Capabilities = capability, CapabilityCount = 1 }, capabilities, false);

        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        IntPtr attributes = Marshal.AllocHGlobal(size);
        Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref size), "InitializeProcThreadAttributeList");
        Check(UpdateProcThreadAttribute(attributes, 0, new IntPtr(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES), capabilities, new IntPtr(Marshal.SizeOf(typeof(SecurityCapabilities))), IntPtr.Zero, IntPtr.Zero), "UpdateProcThreadAttribute");

        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        Check(job != IntPtr.Zero, "CreateJobObject");
        JobExtendedLimits limits = new JobExtendedLimits();
        limits.Basic.LimitFlags = KILL_ON_JOB_CLOSE;
        Check(SetInformationJobObject(job, JOB_EXTENDED_LIMITS, ref limits, Marshal.SizeOf(typeof(JobExtendedLimits))), "SetInformationJobObject");

        StartupInfoEx startup = new StartupInfoEx();
        startup.StartupInfo.cb = Marshal.SizeOf(typeof(StartupInfoEx));
        startup.lpAttributeList = attributes;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = Std(STD_INPUT);
        startup.StartupInfo.hStdOutput = Std(STD_OUTPUT);
        startup.StartupInfo.hStdError = Std(STD_ERROR);

        StringBuilder line2 = new StringBuilder();
        for (int i = 1; i < argv.Length; i++) line2.Append(i > 1 ? " " : "").Append(Quote(argv[i]));
        ProcessInformation process;
        Check(CreateProcess(null, line2, IntPtr.Zero, IntPtr.Zero, true, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED, IntPtr.Zero, null, ref startup, out process), "CreateProcess");
        Check(AssignProcessToJobObject(job, process.hProcess), "AssignProcessToJobObject");
        ResumeThread(process.hThread);
        WaitForSingleObject(process.hProcess, INFINITE);
        uint code;
        GetExitCodeProcess(process.hProcess, out code);
        TerminateJobObject(job, code); // before Main gives the holds back: what the agent left running ends first
        return (int)code;
    }

    static int Main(string[] argv) {
        try { return Run(argv); }
        catch (Exception e) { Console.Error.WriteLine("the agent launcher: " + e.Message); return 125; }
        finally { if (held != null) GiveHoldsBack(held, heldFor); }
    }
}
`;
