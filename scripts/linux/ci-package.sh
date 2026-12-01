#!/usr/bin/env bash
# Root part of a package job of .github/workflows/linux.yml (NP-055): the package of the deb or rpm job, as
# people get it.
#   ci-package.sh install   apt or dnf installs it from dist-linux/ with its dependencies — the image did not
#                           bring the tray library — and the files are where Р-53 puts them; on Debian first
#                           lintian, desktop-file-validate and appstreamcli, on Fedora rpmlint
#   ci-package.sh prepare   on Ubuntu and Debian, before the AppImage and the package: the tray library out
#                           of the CI image (it is there for the WebKitGTK checks), so the AppImage must
#                           bring its own and the .deb's Depends must bring it back (Р-26, п. 3)
#   ci-package.sh remove    a second install over it, then removal: the program, the host, the manifests and
#                           the menu entry go, the library in the home folder stays (Р-45, п. 9)
set -euo pipefail
cd "$(dirname "$0")/../.."
export DEBIAN_FRONTEND=noninteractive
. /etc/os-release
step() { printf '\n== %s\n' "$1"; }

# Each package job has only its own package (pipefail would end the script on the other's missing file).
deb=$(ls "$PWD"/dist-linux/koonapin_*_amd64.deb 2> /dev/null | head -1 || true)
rpm=$(ls "$PWD"/dist-linux/koonapin-*.x86_64.rpm 2> /dev/null | head -1 || true)
case "$ID" in
  ubuntu | debian) package=$deb ;;
  fedora) package=$rpm ;;
  *) echo "FAIL: $PRETTY_NAME is not in the matrix"; exit 1 ;;
esac
[ -n "$package" ] || { echo "FAIL: no package for $PRETTY_NAME in dist-linux/"; ls dist-linux; exit 1; }

manifests=(/etc/opt/chrome /etc/opt/edge /etc/chromium /usr/lib/mozilla)
[ "$ID" = fedora ] && manifests+=(/usr/lib64/mozilla)
# On disk. The Ubuntu image leaves out /usr/share/man and /usr/share/doc when dpkg unpacks
# (/etc/dpkg/dpkg.cfg.d/excludes): the manual pages are looked for in the package itself.
installed=(/usr/bin/koonapin /usr/bin/koonapin-host /usr/bin/koonapin-mcp /usr/share/applications/koonapin.desktop
  /usr/share/metainfo/app.koona.pin.metainfo.xml /usr/share/mime/packages/koonapin.xml /usr/share/icons/hicolor/512x512/apps/koonapin.png)
for folder in "${manifests[@]}"; do installed+=("$folder/native-messaging-hosts/app.koona.pin.json"); done
library="/home/dev/.local/share/Koona/Pin/koonapin.db"

install() {
  case "$ID" in
    # The CI images leave apt's lists out: the package's dependencies come from the archive.
    ubuntu | debian) apt-get update -qq && apt-get install -y -qq "$@" "$package" > /dev/null ;;
    fedora) dnf install -y -q --setopt=install_weak_deps=False "$@" "$package" ;;
  esac
}

# Debian's checks of what a package may contain, as «dev» (lintian warns about root). Warnings fail the job
# too: the ones that stay are explained in src-tauri/linux/lintian-overrides.
lint_deb() {
  step "lintian, desktop-file-validate, appstreamcli"
  su dev -s /bin/bash -c "lintian --fail-on error,warning --display-info --info '$package'"
  echo "ok: lintian"
  tree=$(mktemp -d)
  dpkg-deb -x "$package" "$tree"
  desktop-file-validate "$tree/usr/share/applications/koonapin.desktop"
  appstreamcli validate --no-net --explain "$tree/usr/share/metainfo/app.koona.pin.metainfo.xml"
  rm -rf "$tree"
  echo "ok: desktop-file-validate, appstreamcli validate"
}

# The tray library is loaded at run time (dlopen), so no linker check sees it missing: the app crashes
# without it (Р-26, п. 3). The .deb names it by hand; this proves the name brings it.
TRAY=libayatana-appindicator3-1

case "${1:-}" in
  prepare)
    case "$ID" in
      ubuntu | debian)
        step "The tray library out of the image: the package must bring it"
        apt-get remove -y -qq "$TRAY" > /dev/null
        ! dpkg -s "$TRAY" > /dev/null 2>&1 || { echo "FAIL: $TRAY is still installed"; exit 1; }
        echo "ok: $TRAY removed"
        ;;
    esac
    ;;
  install)
    [ "$ID" = debian ] && lint_deb
    step "Install $(basename "$package") on $PRETTY_NAME"
    install
    for file in "${installed[@]}"; do [ -e "$file" ] || { echo "FAIL: $file is missing"; exit 1; }; done
    if [ "$ID" = ubuntu ] || [ "$ID" = debian ]; then
      dpkg -s "$TRAY" > /dev/null 2>&1 || { echo "FAIL: installing the package did not bring $TRAY"; exit 1; }
      echo "ok: the package brought $TRAY"
    fi
    case "$ID" in
      ubuntu | debian) contents=$(dpkg-deb --contents "$package") ;;
      fedora) contents=$(rpm -qlp "$package") ;;
    esac
    for page in koonapin.1.gz koonapin-host.1.gz koonapin-mcp.1.gz; do
      grep -q "/usr/share/man/man1/$page" <<< "$contents" || { echo "FAIL: the package has no $page"; exit 1; }
    done
    echo "ok: program, host, menu entry, AppStream, icons and ${#manifests[@]} manifest folders installed, manual pages in the package"
    # The package is the release build: the store extensions only, never the development id (NP-100).
    for file in "${installed[@]}"; do
      [[ $file == *.json ]] || continue
      grep -q '"path": "/usr/bin/koonapin-host"' "$file" || { cat "$file"; echo "FAIL: $file does not name the host"; exit 1; }
      ! grep -q iibgiagcbediajombmkohanobgicbepn "$file" || { echo "FAIL: $file lets the development extension in"; exit 1; }
    done
    echo "ok: the manifests name /usr/bin/koonapin-host and only the store extensions"
    missing=$(ldd /usr/bin/koonapin | grep 'not found' || true)
    [ -z "$missing" ] || { echo "FAIL: the package's dependencies leave libraries out:"; echo "$missing"; exit 1; }
    echo "ok: the package's dependencies bring every library of the program"
    # The updater finds the release of the binary's package type; unmarked, it said «up to date» on every
    # .rpm up to 0.11.0.
    case "$ID" in fedora) kind=RPM ;; *) kind=DEB ;; esac
    marks=$({ grep -ao '__TAURI_BUNDLE_TYPE_VAR_[A-Z]\{3\}' /usr/bin/koonapin || true; } | tr '\n' ' ')
    [ "$marks" = "__TAURI_BUNDLE_TYPE_VAR_$kind " ] || { echo "FAIL: /usr/bin/koonapin has bundle type ${marks:-none}, not $kind"; exit 1; }
    echo "ok: /usr/bin/koonapin is marked $kind for the updater"
    case "$ID" in
      ubuntu | debian) dpkg -s koonapin | grep -E '^(Version|Depends|Recommends):' ;;
      fedora)
        rpm -q --requires koonapin | grep -v '^rpmlib' | tr '\n' ' '
        echo
        # Fedora's own rpmlint (in the image) and configuration (Debian's rpmlint checks as openSUSE does);
        # what stays is explained in src-tauri/linux/rpmlint.toml.
        rpmlint -c src-tauri/linux/rpmlint.toml "$package"
        ;;
    esac
    ;;
  remove)
    step "Install again over it"
    case "$ID" in
      ubuntu | debian) install --reinstall ;;
      fedora) dnf reinstall -y -q "$package" ;;
    esac
    echo "ok: the second install went through"
    step "Remove"
    # The library of a person who used the app: the package does not own it.
    su dev -s /bin/bash -c "mkdir -p \"$(dirname "$library")\" && echo library > \"$library\""
    case "$ID" in
      ubuntu | debian) apt-get purge -y -qq koonapin > /dev/null ;;
      fedora) dnf remove -y -q koonapin ;;
    esac
    for file in "${installed[@]}"; do [ ! -e "$file" ] || { echo "FAIL: $file stays after the removal"; exit 1; }; done
    echo "ok: program, host, menu entry and manifests are gone"
    [ -f "$library" ] || { echo "FAIL: the removal took the library in the home folder"; exit 1; }
    echo "ok: the library in the home folder stays"
    ;;
  *)
    echo "usage: ci-package.sh install|remove" >&2
    exit 2
    ;;
esac
