# Building and releasing crackedcode

## Build tools

Use native Node.js 26.13.1 or later, or 24.22.3 or later on the 24.x line, with its bundled npm, Git, Python 3 and a C++ toolchain. Allow at least 20 GB of free space for dependencies, the editor build and the installed copy. Model weights need additional space.

- **macOS (Intel or Apple silicon)** — Install Xcode and its command-line tools. Select the installed Xcode with `sudo xcode-select --switch /Applications/Xcode.app/Contents/Developer` if the compiler cannot find the SDK.
- **Windows (x64 or arm64)** — Install Visual Studio Build Tools with Desktop development with C++, the Windows SDK (including Signing Tools) and Spectre-mitigated libraries for your architecture. Enable Windows long paths and Git long-path support if your checkout uses long filenames. Use a short checkout path and native PowerShell.
- **Linux (x64 or arm64)** — Use a glibc desktop distribution. On Ubuntu 24.04 install dependencies with `sudo apt install build-essential pkg-config python3 libx11-dev libxkbfile-dev libkrb5-dev libsecret-1-dev libarchive-tools libgtk-3-0t64 libnss3 libasound2t64 curl unzip`. On Ubuntu 24.04, run `sudo sh scripts/install-linux-sandbox.sh` once from the cloned repository before building. It installs the checksum-verified Electron sandbox helper in a root-owned directory so the editor can run as your user. Run the desktop installer in a graphical session.

The [Code - OSS build guide](https://github.com/microsoft/vscode/wiki/How-to-Contribute#prerequisites) covers platform toolchain setup. The [README](../README.md) has the install and launch commands.

## Local installation

The installer checks out the pinned upstream commit in a temporary directory, compiles the editor, adds the crackedcode extension and installs a checksum-verified model runtime. Before activating a build it starts the editor with a temporary profile and checks the Model Library and the extension backend. Every build gets its own directory. The launcher reads `current.json` from the user's install directory.

| System  | Install directory                                                                     |
| ------- | ------------------------------------------------------------------------------------- |
| macOS   | `~/Library/Application Support/crackedcode-source`                                    |
| Windows | `%LOCALAPPDATA%\crackedcode-source`                                                   |
| Linux   | `$XDG_DATA_HOME/crackedcode-source` (defaults to `~/.local/share/crackedcode-source`) |

The installer adds crackedcode to Applications (macOS), the Start menu (Windows) or the app menu (Linux). `npm run desktop` also launches the active build. The installer keeps the active and previous builds and removes older ones that are not running. A failed build leaves the previous installation usable. If a machine shutdown interrupts a build, check the PID in `install.lock/pid` under the install directory. Once that installer has exited, remove the stale `install.lock` directory and rerun the install command. Chats, models and workspace settings live separately in the editor profile.

## Publish a version

1. Fetch `origin/main` and tags. Choose an unused stable version higher than the one on `main`. Use a patch bump for a fix. On the feature branch, run `npm run release:version -- X.Y.Z` with the actual version. Commit `package.json`, `workbench/package.json`, `package-lock.json` and the README install tag with the change.
2. Open one PR against `main`. The required `source` and `secrets` jobs run in parallel. Source checks formatting, types, versions, tests and the production build. PRs changing only Markdown under `docs/` run formatting and secret scanning. Installer changes also get ShellCheck and a PowerShell syntax check.
3. After approval and passing checks, merge the PR. [Source checks](../.github/workflows/checks.yml) runs again on the exact `main` commit. For a version increase, its `publish` job waits for `source` and `secrets`, then creates the stable `vX.Y.Z` tag and GitHub Release. Users compile that source locally. Ordinary merges and manual workflow runs never publish.
4. Verify the [latest release](https://github.com/SEStarkman/cracked-code/releases/latest) before announcing it. Run the commands below from the repository with the actual version and compare both commit IDs with the tested `main` SHA. The first command must return the expected tag and commit. The updater rejects a branch name in place of a commit.

```sh
gh api repos/SEStarkman/cracked-code/releases/latest --jq '[.tag_name, .target_commitish]'
git fetch origin tag vX.Y.Z
git rev-parse 'vX.Y.Z^{commit}'
```

In an older source install with a disposable profile, run **crackedcode: Check for Updates** from the command palette. Confirm the version and **Install and restart** action. Online installations check daily by default. The updater fetches the tag into a separate checkout, checks its commit and version, builds and tests it locally, then restarts. A failed build leaves the current installation active.

### If a release stalls

Check **Source checks** for the merge commit. Retry a transient failure in the original run. For a code failure, fix it on a branch and use a higher version in the next PR. Never move a release tag. The app continues to offer the last published release until the new one is live.

If an older app reports `missing config value GIT_CONFIG_VALUE_0`, fully quit the editor and reopen it from the system app menu or Finder. Run **crackedcode: Check for Updates** again. The installed version handles the download, so this can be necessary once to receive the updater fix.

### Native checks

Before merging installer or runtime changes, test a disposable install locally or run [Native desktop tests](../.github/workflows/native.yml) from the Actions tab on the branch. It checks macOS, Linux and Windows on x64 and arm64, including local inference where memory permits. Review the results separately. A missing runner cannot hold up source publication.

**Install scripts** runs the one-line installers against the latest release on the affected platforms when their scripts change on `main`, or on all three platforms when started manually.

## Platform support

GGUF coding uses a native CPU runtime on Intel Macs, Windows and Linux. Apple silicon also supports Metal and MLX. Native image/video generation requires Apple silicon and its supported macOS version. Shell execution by the agent requires the macOS sandbox. On other desktop targets use the editor terminal to run commands yourself.

## Model runtime updates

`.github/workflows/runtime-update.yml` runs daily. When a newer llama.cpp build adds model architectures (or on Mondays, for any newer build), it runs `scripts/update-runtimes.mjs`, bumps the patch version and opens or updates the `runtime-update` pull request; merging it publishes the release. The script pins every runtime download to the SHA-256 GitHub publishes and regenerates `server/gguf-architectures.json`. Run `node scripts/update-runtimes.mjs --mlx` after changing the MLX lock in `server/mlx-runtime.json` to regenerate `server/mlx-architectures.json`.

The workflow needs the repository setting that allows GitHub Actions to create pull requests.
