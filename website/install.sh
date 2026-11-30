#!/bin/sh
# Installs crackedcode from source on macOS or Linux:
#   curl -fsSL https://starklabs-crackedcode.web.app/install.sh | sh
# It clones https://github.com/SEStarkman/cracked-code into ~/cracked-code
# (set CRACKEDCODE_DIR to change that), builds the editor and starts it.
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

get_source() {
  dir="${CRACKEDCODE_DIR:-$HOME/cracked-code}"
  if [ -d "$dir/.git" ]; then
    origin="$(git -C "$dir" remote get-url origin 2>/dev/null || true)"
    case "$origin" in
      *SEStarkman/cracked-code*) ;;
      *) fail "$dir already exists and is not a crackedcode clone. Set CRACKEDCODE_DIR to another folder." ;;
    esac
    say "Updating $dir"
    git -C "$dir" pull --ff-only
  elif [ -e "$dir" ]; then
    fail "$dir already exists. Set CRACKEDCODE_DIR to another folder."
  else
    say "Cloning crackedcode into $dir"
    git clone "$REPO" "$dir"
  fi
}

linux_sandbox() {
  [ "$(uname -s)" = Linux ] || return 0
  [ -r /etc/os-release ] || return 0
  if grep -q '^ID=ubuntu' /etc/os-release && grep -q '^VERSION_ID="24.04"' /etc/os-release; then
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
  say "Starting crackedcode"
  npm run desktop </dev/null
  say "Installed. Start it again later with: cd \"$dir\" && npm run desktop"
}

main "$@"
