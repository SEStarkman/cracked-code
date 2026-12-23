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

1. Run `npm run release:version -- X.Y.Z` on a branch, using a higher stable version.
2. Open a pull request. Merging needs the `source` and `secrets` checks. When a pull request changes build inputs (the source-build scripts, pinned assets, Node version or dependencies), it also builds on Linux x64 and Apple-silicon macOS; check those results before merging. Every target builds in step 3. A version bump alone skips that build, because step 3 runs it. CI caches the compiled editor and recompiles it when its pin, patches, icons or Node version change; the rest of the build and its tests always run.
3. On a version bump, GitHub Actions builds that exact main commit on the native desktop targets. After qualification, it creates a stable `vX.Y.Z` release pointing to the tested commit. Ordinary commits do not create releases. Users install from Git source.

The desktop checks the public GitHub release feed once a day while online. **Install and restart** fetches the tag into a separate checkout, verifies its commit and version, rebuilds and tests it, then restarts. The reminder repeats daily until you update, and the status bar shows **Update available** or, once a build is ready, **Restart to update**. **crackedcode: Check for Updates** in the command palette runs a manual check.

GGUF coding uses a native CPU runtime on Intel Macs, Windows and Linux. Apple silicon also supports Metal and MLX. Native image/video generation requires Apple silicon and its supported macOS version. Shell execution by the agent requires the macOS sandbox. On other desktop targets use the editor terminal to run commands yourself.

## Model runtime updates

`.github/workflows/runtime-update.yml` runs daily. When a newer llama.cpp build adds model architectures (or on Mondays, for any newer build), it runs `scripts/update-runtimes.mjs`, bumps the patch version and opens or updates the `runtime-update` pull request; merging it publishes the release. The script pins every runtime download to the SHA-256 GitHub publishes and regenerates `server/gguf-architectures.json`. Run `node scripts/update-runtimes.mjs --mlx` after changing the MLX lock in `server/mlx-runtime.json` to regenerate `server/mlx-architectures.json`.

The workflow needs the repository setting that allows GitHub Actions to create pull requests.
