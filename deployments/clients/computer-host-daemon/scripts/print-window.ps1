# Occlusion-free single-window capture for the CommandAGI host daemon (window-capture.ts).
#
# PrintWindow with PW_RENDERFULLCONTENT (0x2) asks DWM for the window's OWN content — including
# DirectComposition/hardware-rendered surfaces (browsers, Electron) — so overlapping windows never
# bleed into the shot, unlike a full-screen grab + crop.
#
# -WindowId is get-windows' `id`: the HWND cast to a signed 32-bit LONG (Sources/windows/main.cc,
# `obj.Set("id", (LONG)hwnd)`). Win32 handles sign-extend to 64-bit, so IntPtr(int64(id)) recovers
# the real HWND. If that handle has gone stale, -ProcessId/-Title re-find the window by owner pid +
# exact title via EnumWindows.
#
# Exit codes: 0 = JPEG written to -OutFile; 1 = window not found / capture failed (caller falls
# back to the crop path).
param(
  [Parameter(Mandatory = $true)][Int64]$WindowId,
  [Parameter(Mandatory = $true)][string]$OutFile,
  [Int32]$ProcessId = 0,
  [string]$Title = ""
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

public static class CagiWindowPrinter
{
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    private delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int maxCount);

    private const uint PW_RENDERFULLCONTENT = 0x2;

    // Re-find a window by owner pid + exact title when the raw handle is stale.
    public static long FindByPidTitle(int pid, string title)
    {
        long found = 0;
        EnumWindows((hWnd, lParam) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            uint winPid;
            GetWindowThreadProcessId(hWnd, out winPid);
            if (pid != 0 && winPid != (uint)pid) return true;
            var sb = new StringBuilder(512);
            GetWindowTextW(hWnd, sb, sb.Capacity);
            if (title.Length != 0 && sb.ToString() != title) return true;
            found = hWnd.ToInt64();
            return false; // stop enumerating
        }, IntPtr.Zero);
        return found;
    }

    // PrintWindow the HWND into a bitmap and save it as JPEG. Returns false when the window is
    // gone, has no size (minimized to 0x0), or refuses to render.
    public static bool Capture(long hwnd, string path)
    {
        IntPtr h = new IntPtr(hwnd);
        if (!IsWindow(h)) return false;
        RECT r;
        if (!GetWindowRect(h, out r)) return false;
        int w = r.Right - r.Left, ht = r.Bottom - r.Top;
        if (w <= 0 || ht <= 0) return false;
        using (Bitmap bmp = new Bitmap(w, ht))
        {
            using (Graphics g = Graphics.FromImage(bmp))
            {
                IntPtr hdc = g.GetHdc();
                bool ok;
                try { ok = PrintWindow(h, hdc, PW_RENDERFULLCONTENT); }
                finally { g.ReleaseHdc(hdc); }
                if (!ok) return false;
            }
            bmp.Save(path, ImageFormat.Jpeg);
        }
        return true;
    }
}
"@

# Win32 handles are 32-bit values sign-extended to 64-bit; get-windows hands us the signed LONG.
$hwnd = $WindowId
if (-not [CagiWindowPrinter]::Capture($hwnd, $OutFile)) {
  # Stale handle — re-find by pid + title (the get-windows enumeration may be seconds old). Both
  # empty would match an arbitrary window, so require at least one discriminator.
  if ($ProcessId -eq 0 -and $Title -eq "") { exit 1 }
  $hwnd = [CagiWindowPrinter]::FindByPidTitle($ProcessId, $Title)
  if ($hwnd -eq 0 -or -not [CagiWindowPrinter]::Capture($hwnd, $OutFile)) { exit 1 }
}
exit 0
