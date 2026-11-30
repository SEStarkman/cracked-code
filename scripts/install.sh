#!/bin/sh
# Installs the latest crackedcode release from source on macOS or Linux:
#   curl -fsSL https://starklabs-crackedcode.web.app/install.sh | sh
# It clones https://github.com/SEStarkman/cracked-code into ~/cracked-code
# (set CRACKEDCODE_DIR to change that), checks out the latest release tag,
# builds the editor and starts it. Set CRACKEDCODE_NO_START=1 to skip the start.
# Everything runs inside main so a partial download can't run half a script.
set -eu

REPO="https://github.com/SEStarkman/cracked-code.git"
DOCS="https://github.com/SEStarkman/cracked-code/blob/main/docs/releases.md#build-tools"

say() { printf '%s\n' "$*"; }
fail() { printf 'crackedcode install: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

check_tools() {
  missing=""
  for tool in git python3 node npm; do
    has "$tool" || missing="$missing $tool"
  done
  case "$(uname -s)" in
    Darwin)
      xcode-select -p >/dev/null 2>&1 || missing="$missing xcode-command-line-tools" ;;
    Linux)
      has make || missing="$missing make"
      has c++ || has g++ || missing="$missing c++" ;;
    *)
      fail "this script is for macOS and Linux. On Windows, run in PowerShell: irm https://starklabs-crackedcode.web.app/install.ps1 | iex" ;;
  esac
  if [ -n "$missing" ]; then
    fail "missing:$missing. Install them, then run this again. See $DOCS"
  fi
  version="$(node -p 'process.versions.node')"
  major="${version%%.*}"
  rest="${version#*.}"
  minor="${rest%%.*}"
  if [ "$major" -ne 24 ] || [ "$minor" -lt 18 ]; then
    fail "found Node.js $version. crackedcode needs Node.js 24.18 or a later 24.x release."
  fi
}

# Prints the highest vX.Y.Z tag. Every release tag is a published stable release.
latest_release() {
  git ls-remote --tags --refs "$REPO" 'refs/tags/v*' |
    sed -n 's|.*refs/tags/v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$|\1|p' |
    sort -t. -k1,1n -k2,2n -k3,3n |
    tail -n 1
}

get_source() {
  dir="${CRACKEDCODE_DIR:-$HOME/cracked-code}"
  release="$(latest_release)"
  [ -n "$release" ] || fail "could not find a release at $REPO"
  tag="v$release"
  if [ -d "$dir/.git" ]; then
    origin="$(git -C "$dir" remote get-url origin 2>/dev/null || true)"
    case "$origin" in
      *SEStarkman/cracked-code*) ;;
      *) fail "$dir already exists and is not a crackedcode clone. Set CRACKEDCODE_DIR to another folder." ;;
    esac
    say "Updating $dir to crackedcode $release"
    git -C "$dir" fetch --quiet --tags --force origin
  elif [ -e "$dir" ]; then
    fail "$dir already exists. Set CRACKEDCODE_DIR to another folder."
  else
    say "Downloading crackedcode $release into $dir"
    git clone --quiet "$REPO" "$dir"
  fi
  git -C "$dir" -c advice.detachedHead=false checkout --quiet "$tag" ||
    fail "could not check out $tag in $dir. Commit or discard local changes there, then run this again."
}

linux_sandbox() {
  [ "$(uname -s)" = Linux ] || return 0
  [ -r /etc/os-release ] || return 0
  if grep -q '^ID=ubuntu' /etc/os-release && grep -q '^VERSION_ID="24.04"' /etc/os-release; then
    electron="$(sed -n 's/^version=//p' "$dir/scripts/install-linux-sandbox.sh")"
    [ -u "/usr/local/lib/crackedcode/electron-$electron/chrome-sandbox" ] && return 0
    say "Ubuntu 24.04 needs the Electron sandbox helper. sudo will ask for your password."
    # shellcheck disable=SC2024 # stdin comes from the terminal so the piped script is not read
    sudo sh "$dir/scripts/install-linux-sandbox.sh" </dev/tty
  fi
}

main() {
  check_tools
  get_source
  linux_sandbox
  cd "$dir"
  say "Building crackedcode. The first build takes a while."
  npm run desktop:install </dev/null
  if [ "${CRACKEDCODE_NO_START:-}" = 1 ]; then
    say "Installed crackedcode $release. Start it with: cd \"$dir\" && npm run desktop"
    return
  fi
  say "Starting crackedcode"
  npm run desktop </dev/null
  say "Installed crackedcode $release. Start it again later with: cd \"$dir\" && npm run desktop"
}

main "$@"
