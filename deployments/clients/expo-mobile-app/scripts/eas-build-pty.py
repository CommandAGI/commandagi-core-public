#!/usr/bin/env python3
"""Drive the first interactive `eas build` over a PTY.

The first iOS build must create a distribution certificate, and eas-cli refuses
to do that in --non-interactive mode. We run it interactively (so the guard is
lifted) but auto-answer the prompts. The App Store Connect API key (EXPO_ASC_*
env vars) authenticates the Apple-side cert/profile creation, so NO Apple ID /
password / 2FA prompt should appear -- if one does we abort with NEEDS_APPLE_LOGIN.

Handles two prompt shapes:
  * yes/no confirmations            -> send "y"
  * arrow-key select menus          -> move to the desired option, Enter
Unknown arrow menus abort with UNKNOWN_MENU so a human can inspect.
"""
import os, pty, sys, select, re, time

LOG = "/tmp/eas-build.log"
CMD = ["npx", "eas-cli", "build", "--platform", "ios", "--profile", "production"]

ANSI = re.compile(r"\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[=>]|[\x00-\x08\x0b\x0c\x0e-\x1f]")
DOWN, UP, ENTER = b"\x1b[B", b"\x1b[A", b"\r"

APPLE_LOGIN = re.compile(
    r"(apple id\s*:|^username\s*:|^password\s*:|log ?in to your apple|"
    r"sign in to your apple|enter the.*verification code|two-factor|6-digit code|2fa)", re.I | re.M)
YES = re.compile(r"(generate a new|create a new|reuse this|proceed\?|\(Y/n\)|\(y/N\))", re.I)
MENU = re.compile(r"Use arrow-keys", re.I)
# Free-text prompts ("? Label: ›") that we can answer from known values.
TEXT_PROMPTS = [
    (re.compile(r"Apple Team ID", re.I),   b"4ZD486VX76\r"),
    (re.compile(r"Apple Team Name", re.I), b"Commandagi Inc\r"),
]
# the "›" prompt cursor inquirer prints for a text input
TEXT_CURSOR = re.compile(r"\?\s.*›\s*$")
DONE = re.compile(r"(Build details:|https://expo\.dev/accounts.*builds/|Waiting for build|Build queued|Compressing|Uploading to EAS)", re.I)

logf = open(LOG, "w", buffering=1)
def emit(s):
    logf.write(s); sys.stdout.write(s); sys.stdout.flush()

def clean(s):
    return ANSI.sub("", s)

pid, fd = pty.fork()
if pid == 0:
    os.execvp(CMD[0], CMD); os._exit(127)

buf = ""
last = time.time()
answered = {}
SAW_DONE = False

def answer(key, payload, note):
    """Send payload once per stable prompt (debounced by key)."""
    if time.time() - answered.get(key, 0) > 12:
        answered[key] = time.time()
        emit(f"\n>>> [driver] {note}\n")
        os.write(fd, payload)
        return True
    return False

try:
    while True:
        r, _, _ = select.select([fd], [], [], 5.0)
        if fd in r:
            try:
                data = os.read(fd, 4096)
            except OSError:
                break
            if not data:
                break
            buf += data.decode("utf-8", "replace")
            emit(data.decode("utf-8", "replace"))
            last = time.time()
            window = clean(buf[-2500:])
            if APPLE_LOGIN.search(window):
                emit("\n>>> NEEDS_APPLE_LOGIN: eas wants Apple ID/2FA; API key did not cover it. Aborting.\n")
                os.write(fd, b"\x03"); time.sleep(1); break
            if DONE.search(window):
                SAW_DONE = True
                continue
            # Decide based on the CURRENT active question only — the last line
            # still showing the inquirer "?" marker (answered ones become "✔").
            qlines = [l for l in window.splitlines() if l.lstrip().startswith("?")]
            active = qlines[-1] if qlines else ""
            if not active:
                continue
            # Is this question an arrow-key menu? (its block contains "Use arrow-keys")
            after = window.split(active, 1)[-1]
            is_menu = "Use arrow-keys" in active or "Use arrow-keys" in after[:200]
            akey = "q:" + active.strip()[:90]

            if re.search(r"Apple Team ID", active, re.I):
                answer(akey, b"4ZD486VX76\r", "text: Apple Team ID -> 4ZD486VX76")
            elif re.search(r"Apple Team Name", active, re.I):
                answer(akey, b"Commandagi Inc\r", "text: Apple Team Name -> Commandagi Inc")
            elif re.search(r"Select your Apple Team Type", active, re.I):
                # Enterprise(0), Company/Organization(1), Individual(2); default idx 0
                answer(akey, DOWN + ENTER, "menu: Apple Team Type -> Company/Organization")
            elif re.search(r"Push Notifications", active, re.I):
                # Yes(0), No(1), No don't ask again(2); default idx 0 -> pick "Yes"
                # so EAS provisions an APNs key + regenerates the profile WITH push
                # (the app's expo-notifications entitlement needs aps-environment).
                answer(akey, ENTER, "menu: Push Notifications -> Yes (set up APNs + push profile)")
            elif is_menu:
                snippet = " | ".join(l.strip() for l in after.splitlines() if l.strip())[:300]
                emit(f"\n>>> UNKNOWN_MENU: {active.strip()} :: {snippet}\n>>> Aborting so a human can choose.\n")
                os.write(fd, b"\x03"); time.sleep(1); break
            elif YES.search(active):
                answer(akey, b"y\r", f"confirm yes: {active.strip()[:70]}")
            elif "›" in active:
                # an unrecognized free-text prompt — surface it, don't guess
                emit(f"\n>>> UNKNOWN_TEXT_PROMPT: {active.strip()}\n>>> Aborting so a human can answer.\n")
                os.write(fd, b"\x03"); time.sleep(1); break
        else:
            if SAW_DONE and time.time() - last > 120:
                emit("\n>>> Credentials done + build queued server-side; detaching PTY driver.\n"); break
            if not SAW_DONE and time.time() - last > 300:
                emit("\n>>> No output for 5min before build started; giving up.\n"); break
finally:
    try:
        os.waitpid(pid, os.WNOHANG)
    except Exception:
        pass
    emit(f"\n>>> PTY driver exiting (SAW_DONE={SAW_DONE}).\n")
    logf.close()
