#!/bin/bash
# Boots a virtual desktop and the CommandAGI agent runtime.
set -euo pipefail

# Rental standby mode: a seller's own hardware listed for rent. No virtual desktop is booted — the
# device polls the edge for connect commands and, on rent, launches the normal runtime against the
# real machine/robot the operator has wired up. Keyless pull; nothing inbound to the hardware.
if [ "${COMMANDAGI_MODE:-}" = "standby" ]; then
  exec python3 -m agent.standby
fi

export DISPLAY=:99
SCREEN_W=${SCREEN_W:-1280}
SCREEN_H=${SCREEN_H:-800}

# ─────────────────────────────────────────────────────────────────────────────────────────────────
# BOOT ORDER IS A UX DECISION. Everything below is arranged so the agent runtime — the only thing
# that produces FRAMES — starts as early as it possibly can, and the desktop composes itself in
# front of the viewer afterwards. It used to be last, behind ~5s of fixed `sleep`s plus a browser
# launch, so a person watched an empty "waiting for the runtime" panel through the part of the boot
# that is actually worth watching. Watching your machine come up is not dead time; hiding it was.
# ─────────────────────────────────────────────────────────────────────────────────────────────────

# Clear any stale X lock from a prior container restart, then start the framebuffer.
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 2>/dev/null || true
Xvfb :99 -screen 0 ${SCREEN_W}x${SCREEN_H}x24 -ac +extension RANDR &
# Wait for the server to actually accept connections rather than guessing with a fixed sleep — X is
# usually ready in well under the second we used to spend, and on a slow host a second was a gamble.
for _ in $(seq 1 100); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.05; done
# A painted root the moment there is a display, so the very first frame is a desktop and not a void.
xsetroot -solid "#14161C" 2>/dev/null || true

# Session D-Bus + AT-SPI accessibility bus, so GTK/Qt/Chrome apps export their accessibility tree to
# the bus — that's what `capture_structure` (DOM-eyes) reads on the desktop via pyatspi. Best-effort:
# if dbus/at-spi aren't present the capture just returns empty and the agent falls back to pixels.
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && command -v dbus-launch >/dev/null 2>&1; then
  eval "$(dbus-launch --sh-syntax)"
  export DBUS_SESSION_BUS_ADDRESS DBUS_SESSION_BUS_PID
fi
for atspi in /usr/libexec/at-spi-bus-launcher /usr/lib/at-spi2-core/at-spi-bus-launcher; do
  [ -x "$atspi" ] && "$atspi" --launch-immediately >/tmp/atspi.log 2>&1 & break
done
sleep 0.3

# ── The desktop, in the background ───────────────────────────────────────────────────────────────
# Xfce, brought up as a session so the panel/menu/file-manager/settings all exist. Backgrounded and
# never waited on: a desktop that is slow to appear should delay the DESKTOP, not the stream.
(
  # Backdrop: a solid house near-black on every monitor xfdesktop reports. The property paths are
  # named after the RandR output, which under Xvfb is not a fixed string, so discover them rather
  # than hardcoding one and silently painting nothing. `-n` creates the property on first boot.
  start_backdrop() {
    for _ in $(seq 1 40); do
      props=$(xfconf-query -c xfce4-desktop -l 2>/dev/null | grep -E "/last-image$" || true)
      [ -n "$props" ] && break
      sleep 0.25
    done
    for p in ${props:-}; do
      xfconf-query -c xfce4-desktop -p "$p" -n -t string -s /usr/share/backgrounds/commandagi.png 2>/dev/null || true
      xfconf-query -c xfce4-desktop -p "${p%/last-image}/image-style" -n -t int -s 5 2>/dev/null || true
    done
  }
  xfsettingsd >/tmp/xfsettingsd.log 2>&1 &
  xfce4-session >/tmp/xfce.log 2>&1 &
  start_backdrop
) &

# Compositor: required for the agent's transparent SCREEN OVERLAY (agent/overlay.py) to blend over the
# desktop. The xrender backend works on headless Xvfb and — verified — its composited output is what
# scrot captures, so the overlay shows up in streamed frames and the agent's own screenshots.
# Backgrounded with a short settle so it composites over the session rather than racing it.
(sleep 1; picom --backend xrender --config /dev/null >/tmp/picom.log 2>&1) &

# A pulseaudio sink so the environment has audio in/out (listen/speak).
(pulseaudio --start --exit-idle-time=-1 >/tmp/pulse.log 2>&1) &

# The browser is INSTALLED, not auto-started. A computer should boot to its desktop; opening a
# browser is a thing the person (or the agent) does, and having one appear unbidden is what made a
# "clean Ubuntu desktop" arrive as a Google homepage. Templates that genuinely want a browser up
# front set COMMANDAGI_AUTOSTART_BROWSER=1.
#   --remote-debugging-port exposes DevTools on localhost so the runtime's `stream_tab` can attach to
#   a single tab; agent/cdp.py already treats "no debug port yet" as "no tabs", so nothing breaks
#   while Chrome is closed.
if [ "${COMMANDAGI_AUTOSTART_BROWSER:-}" = "1" ]; then
  (sleep 2; google-chrome --no-sandbox --disable-gpu --disable-dev-shm-usage --start-maximized \
    --force-renderer-accessibility \
    --remote-debugging-port=9222 --remote-allow-origins=* \
    --window-size=${SCREEN_W},${SCREEN_H} --no-first-run --no-default-browser-check \
    "https://www.google.com" >/tmp/chrome.log 2>&1) &
fi

# The agent runtime owns the session from here — started NOW, with the desktop still composing behind
# it, so the first streamed frame arrives seconds sooner and shows the machine actually coming up.
exec python3 -m agent.main
