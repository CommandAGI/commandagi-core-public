# The screen overlay on Windows: one topmost, click-through (WS_EX_LAYERED | WS_EX_TRANSPARENT) form per screen, each a
# WebView2 showing page.html. The local host (../overlay.mjs) runs it as `powershell -File windows.ps1 page.html`,
# writes one JSON object a line on stdin ({ seq, svg, x, y, w, h } or { seq, clear }) and reads one answer a line
# ({ seq, ok }). Coordinates are virtual-screen pixels (the process is DPI aware), the units SendInput takes. Needs the
# WebView2 runtime. Not run on this repository's machines: unverified (docs/computer-use.md).
param([string]$PagePath)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class CT {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public const int GWL_EXSTYLE = -20, WS_EX_LAYERED = 0x80000, WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80;
  public static void ClickThrough(IntPtr h) { int s = GetWindowLong(h, GWL_EXSTYLE); SetWindowLong(h, GWL_EXSTYLE, s | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW); }
}
"@
[CT]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName 'Microsoft.Web.WebView2.WinForms' -ErrorAction Stop
$views = @()
foreach ($scr in [System.Windows.Forms.Screen]::AllScreens) {
  $f = New-Object System.Windows.Forms.Form
  $f.FormBorderStyle = 'None'; $f.ShowInTaskbar = $false; $f.TopMost = $true; $f.StartPosition = 'Manual'
  $f.Bounds = $scr.Bounds; $f.BackColor = [System.Drawing.Color]::Black; $f.TransparencyKey = [System.Drawing.Color]::Black
  $w = New-Object Microsoft.Web.WebView2.WinForms.WebView2
  $w.Dock = 'Fill'; $f.Controls.Add($w)
  $f.Add_Shown({ param($s, $e) [CT]::ClickThrough($s.Handle) })
  $w.add_CoreWebView2InitializationCompleted({ param($s, $e)
    try { $s.DefaultBackgroundColor = [System.Drawing.Color]::Transparent } catch {}
    $s.CoreWebView2.Navigate('file:///' + $PagePath.Replace('\', '/')) })
  $null = $w.EnsureCoreWebView2Async($null)
  $f.Show()
  $views += [pscustomobject]@{ View = $w; X = $scr.Bounds.X; Y = $scr.Bounds.Y }
}
[Console]::Out.WriteLine((ConvertTo-Json -Compress @{ ready = $true; monitors = $views.Count }))
$pump = {
  param($views)
  while (($line = [Console]::In.ReadLine()) -ne $null) {
    $t = $line.Trim(); if (-not $t) { continue }
    $p = ConvertFrom-Json $t; $ok = $true
    foreach ($v in $views) {
      $p | Add-Member -NotePropertyName ox -NotePropertyValue $v.X -Force
      $p | Add-Member -NotePropertyName oy -NotePropertyValue $v.Y -Force
      $json = ConvertTo-Json -Compress -Depth 4 $p
      try { $v.View.Invoke([Action]{ $null = $v.View.CoreWebView2.ExecuteScriptAsync("window.__show($json)") }) } catch { $ok = $false }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ seq = $p.seq; ok = $ok }))
  }
  [System.Windows.Forms.Application]::Exit()
}
$ps = [PowerShell]::Create(); $null = $ps.AddScript($pump).AddArgument($views)
$null = $ps.BeginInvoke()
[System.Windows.Forms.Application]::Run()
