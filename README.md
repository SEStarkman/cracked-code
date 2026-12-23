# crackedcode

An open-source desktop code editor for local models. Open a project, choose a model in the Model Library, and chat about your code or review edits from the agent.

## Install

Install the [build tools for your operating system](docs/releases.md#build-tools), then run one command.

macOS and Linux:

```sh
curl -fsSL https://starklabs-crackedcode.web.app/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://starklabs-crackedcode.web.app/install.ps1 | iex
```

The script ([`install.sh`](scripts/install.sh), [`install.ps1`](scripts/install.ps1)) checks the tools, clones this repository into `~/cracked-code` (set `CRACKEDCODE_DIR` to change it), checks out the latest release, builds the editor and starts it. On Ubuntu 24.04 it also installs the Electron sandbox helper with `sudo`. Run it again to update an existing clone. Afterwards, open crackedcode from Applications (macOS), the Start menu (Windows) or your app menu (Linux).

To do the same by hand, clone the latest release tag, then build and start it:

```sh
git clone --branch v0.17.0 https://github.com/SEStarkman/cracked-code.git
cd cracked-code
npm run desktop:install
npm run desktop
```

The first install compiles crackedcode and Code - OSS and downloads pinned runtime dependencies. Open a project you trust and accept the workspace trust prompt to enable the agent. In **Model Library → Discover → Coding**, pick a model marked **Should run on this computer** and choose **Download**. Models download separately. The desktop build targets macOS, Windows and Linux on x64 and arm64. MLX and native media generation require Apple silicon.

## Updates

The editor checks GitHub Releases daily while online. Choose **Install and restart** to build the new version locally. If you wait, the update stays in the status bar. Chats, models and working copies stay in place.

[User guide](docs/user-guide.md) · [Contributing](CONTRIBUTING.md) · [Releases](https://github.com/SEStarkman/cracked-code/releases) · [MIT license](LICENSE)
