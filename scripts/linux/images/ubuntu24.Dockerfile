# The «ubuntu24» CI image (scripts/linux/images.mjs): the AppImage on the oldest system it is meant to start
# on, Ubuntu 24.04 (ci-appimage.sh). No WebKitGTK and no tray library: the AppImage brings them. What a
# desktop has and the AppImage takes from the system (GTK 3 brings fontconfig, HarfBuzz, FriBidi, X11 and
# Wayland; EGL, GLES and Mesa for a window without a GPU), an X server without a screen, xwd and a session bus, Bun.
FROM ubuntu:24.04

COPY .bun-version /ci/
COPY scripts/linux/bun.sh /ci/scripts/linux/
RUN apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      libgtk-3-0t64 libegl1 libgles2 libgl1 libgl1-mesa-dri libgbm1 libasound2t64 \
      xvfb xauth x11-utils x11-apps dbus curl unzip ca-certificates git > /dev/null \
 && bash /ci/scripts/linux/bun.sh \
 && useradd -m -u 1001 -U dev \
 && rm -rf /var/lib/apt/lists/* /ci
