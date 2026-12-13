# CommandAGI agent runtime — a real Ubuntu desktop the agent drives (mouse/keyboard/screen)
# plus the computer-use control loop. Runs on a VM (GCP) or a container host.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
# The DESKTOP. Xfce, not a bare window manager: a computer people are handed should look and behave
# like a computer — a panel, a menu, a file manager, a settings app, a terminal you can find. Fluxbox
# gave a black void with a right-click menu, which reads as "something failed to load", and its
# `fbsetbg` popped an xmessage about wallpaper tools on every single boot.
# `xfce4-terminal` is the human-facing terminal; `xterm` stays because the runtime's own tooling
# shells out to it and it is a dependable fallback if the session manager ever fails to come up.
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb x11-utils x11-xserver-utils scrot xdotool xterm \
      xfce4-session xfwm4 xfdesktop4 xfce4-panel xfce4-settings xfconf \
      xfce4-terminal xfce4-appfinder thunar xdg-utils \
      picom \
      python3 python3-pip python3-venv \
      python3-gi python3-gi-cairo gir1.2-gtk-3.0 gir1.2-webkit2-4.1 libwebkit2gtk-4.1-0 \
      at-spi2-core gir1.2-atspi-2.0 python3-pyatspi dbus-x11 \
      pulseaudio pulseaudio-utils ffmpeg espeak-ng \
      bash tmux git sudo \
      vim nano less htop tree jq build-essential python3-dev \
      rclone davfs2 fuse3 \
      fonts-liberation ca-certificates curl wget gnupg \
    && rm -rf /var/lib/apt/lists/*

# Node 22 from NodeSource (the stock Ubuntu 24.04 nodejs is 18 — too old for gemini-cli et al).
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# Pre-install the coding CLIs the agent-backend wizard supervises (CLI_KERNELS in @commandagi/core):
# gh (apt repo) + claude / codex / gemini (npm). Users log in via the wizard; no keys are baked in.
RUN mkdir -p -m 755 /etc/apt/keyrings \
    && wget -qO /etc/apt/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code @openai/codex @google/gemini-cli \
    && npm cache clean --force

# Mounting the user's CommandAGI Drive over WebDAV (the IDE terminal's "mount" step) needs FUSE +
# rclone/davfs2. `rclone` is the rootless, non-interactive path the mount script prefers; `davfs2` is
# the sudo fallback. Allow non-root users to mount FUSE filesystems (rclone mount) and let davfs2's
# helper run without an interactive group prompt. (On a real GCE VM /dev/fuse is present; container
# hosts must run with --device /dev/fuse --cap-add SYS_ADMIN for the mount to succeed.)
RUN sed -i 's/^#\?user_allow_other/user_allow_other/' /etc/fuse.conf 2>/dev/null || true

# Real Chromium (the Ubuntu `chromium-browser` apt package is a snap stub that won't run in a
# container). Google Chrome's .deb works headless in a container with --no-sandbox.
RUN wget -q https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
    && apt-get update \
    && apt-get install -y --no-install-recommends ./google-chrome-stable_current_amd64.deb \
    && rm -f google-chrome-stable_current_amd64.deb \
    && rm -rf /var/lib/apt/lists/*

# The desktop wallpaper, generated at build time from the house near-black so the image carries no
# binary asset. ffmpeg is already here for the media pipeline; this costs one 1-frame encode.
RUN mkdir -p /usr/share/backgrounds \
    && ffmpeg -hide_banner -loglevel error -f lavfi -i color=c=0x14161C:s=1920x1200 \
         -frames:v 1 /usr/share/backgrounds/commandagi.png

WORKDIR /app
COPY requirements.txt .
RUN pip3 install --no-cache-dir --break-system-packages -r requirements.txt

COPY agent ./agent
COPY --from=source_trigger /commandagi_source_trigger /app/commandagi_source_trigger
COPY entrypoint.sh .
RUN chmod +x entrypoint.sh

# Accessibility: turn on the AT-SPI bridges so GTK/Qt/Chrome apps export their a11y tree to the bus
# (DOM-eyes / capture_structure on the desktop reads it via pyatspi). The at-spi2 registry is launched
# per-session in entrypoint.sh once the X server + dbus are up.
ENV SCREEN_W=1280 SCREEN_H=800 DISPLAY=:99 \
    GTK_MODULES=gail:atk-bridge \
    QT_ACCESSIBILITY=1 \
    QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 \
    NO_AT_BRIDGE=0
ENTRYPOINT ["./entrypoint.sh"]
