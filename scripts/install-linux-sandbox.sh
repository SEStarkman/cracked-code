#!/bin/sh
# Install only the sandbox helper from the Electron release pinned by Code - OSS.
set -eu
test "$(id -u)" = 0 || { echo 'Run this one-time setup with sudo.' >&2; exit 1; }
test "$(uname -s)" = Linux || { echo 'This helper is for Linux.' >&2; exit 1; }
version=43.7.7
case "$(uname -m)" in
  x86_64) arch=x64; digest=4d0a48398c444258dbcf2f5f83b49ca5bc53583130f354e0c299dad5b22b5271 ;;
  aarch64) arch=arm64; digest=16071038a9677d0f00b11d3d0f0b7b4ea3250987727aa73aa563b87789f2d5ab ;;
  *) echo 'Unsupported CPU architecture.' >&2; exit 1 ;;
esac
# All bytes destined for the privileged helper are fetched and verified inside
# a private root-owned directory. The application itself always runs as its user.
tmp=$(mktemp -d /tmp/crackedcode-sandbox.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
curl --fail --location --proto '=https' --proto-redir '=https' --silent --show-error \
  "https://github.com/electron/electron/releases/download/v$version/electron-v$version-linux-$arch.zip" -o electron.zip
printf '%s  electron.zip\n' "$digest" | sha256sum --check
unzip -p electron.zip chrome-sandbox > chrome-sandbox
dest="/usr/local/lib/crackedcode/electron-$version"
install -d -o root -g root -m 0755 "$dest"
install -o root -g root -m 4755 chrome-sandbox "$dest/chrome-sandbox"
echo "Installed the Electron sandbox helper at $dest/chrome-sandbox."
