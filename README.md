# crackedcode

An open-source desktop code editor for local models. Open a project, choose a model in the Model Library, and chat about your code or review edits from the agent.

## Install

Install Git, Python 3, Node.js 26.13.1 or later (or 24.22.3 or later on the 24.x line), and the [build tools for your operating system](docs/releases.md#build-tools). Then run one command.

macOS and Linux:

```sh
curl -fsSL https://starklabs-crackedcode.web.app/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://starklabs-crackedcode.web.app/install.ps1 | iex
```

The script ([`install.sh`](scripts/install.sh), [`install.ps1`](scripts/install.ps1)) checks the tools, clones this repository into `~/cracked-code` (set `CRACKEDCODE_DIR` to change it), checks out the latest release, builds the editor and starts it. On Ubuntu 24.04 it also installs the Electron sandbox helper with `sudo`. Run it again to update an existing clone. Start the editor later with `npm run desktop` from the clone.

To do the same by hand, clone the latest release tag, then build and start it:

```sh
git clone --branch v0.16.7 https://github.com/SEStarkman/cracked-code.git
cd cracked-code
npm run desktop:install
npm run desktop
```

On Ubuntu 24.04, run `sudo sh scripts/install-linux-sandbox.sh` once from the clone before `npm run desktop:install`.

The first install compiles crackedcode and Code - OSS and downloads pinned runtime dependencies. Open a project you trust and accept the workspace trust prompt to enable the agent. In **Model Library → Discover → Coding**, select a compatible GGUF model and choose **Set up model**. Models download separately. The desktop build targets macOS, Windows and Linux on x64 and arm64. MLX and native media generation require Apple silicon.

## Updates

The editor checks GitHub Releases daily while online. Choose **Install and restart** to build the new version locally. Chats, models and working copies stay in place. If you installed the old Mac ZIP, run the source install above once to switch.

[User guide](docs/user-guide.md) · [Contributing](CONTRIBUTING.md) · [Releases](https://github.com/SEStarkman/cracked-code/releases) · [MIT license](LICENSE)
