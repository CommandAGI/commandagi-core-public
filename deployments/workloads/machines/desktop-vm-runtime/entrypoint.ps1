# CommandAGI Windows runtime entrypoint — the native analogue of entrypoint.sh.
#
# Launched in the INTERACTIVE logged-in desktop session (NOT Session 0) by the scheduled task the
# provisioner's PowerShell user-data installs (deployments/platform/control/vm-provisioner: windowsUserData). An interactive
# session is mandatory: mss screen capture and pyautogui SendInput are no-ops under the headless
# Session 0 a Windows service runs in. Autologon (configured in user-data) gives us that session.
#
# Reads its config from C:\cagi\cagi.env (KEY=VALUE per line — written by user-data), binds the
# Windows control backend (COMMANDAGI_OS=windows → agent.computer_win), and runs the agent module.
# Restarts the loop on crash so a transient model/transport error never strands the desktop, mirroring
# the Docker --restart=always policy on the Linux side.
$ErrorActionPreference = "Continue"

$Root = "C:\cagi"
$EnvFile = Join-Path $Root "cagi.env"

# Load cagi.env into the process environment (skip blanks / # comments; split on the FIRST '=' so
# values containing '=' — JWT-ish tokens — survive intact).
if (Test-Path $EnvFile) {
  foreach ($line in Get-Content $EnvFile) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith("#")) { continue }
    $i = $t.IndexOf("=")
    if ($i -lt 1) { continue }
    $k = $t.Substring(0, $i).Trim()
    $v = $t.Substring($i + 1)
    [Environment]::SetEnvironmentVariable($k, $v, "Process")
  }
}

# This IS the Windows runtime — force the Windows control backend regardless of how it was invoked.
[Environment]::SetEnvironmentVariable("COMMANDAGI_OS", "windows", "Process")

Set-Location $Root

# Resolve the Python launcher: prefer `py -3` (the official installer ships it), fall back to python.
$Py = "python"
if (Get-Command py -ErrorAction SilentlyContinue) { $Py = "py" }

while ($true) {
  try {
    if ($Py -eq "py") { & py -3 -m agent.main } else { & python -m agent.main }
  } catch {
    Write-Output "[entrypoint] agent.main crashed: $_"
  }
  Write-Output "[entrypoint] agent.main exited — restarting in 3s"
  Start-Sleep -Seconds 3
}
