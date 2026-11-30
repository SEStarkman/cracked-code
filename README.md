# crackedcode

An open-source desktop code editor for local models. Open a project, choose a model in the Model Library, and chat about your code or review edits from the agent.

## Install

Install Git, Python 3, Node.js 24.18 or later in the 24.x series, and the [build tools for your operating system](docs/releases.md#build-tools). Run these commands in a terminal:

```sh
git clone https://github.com/SEStarkman/cracked-code.git
cd cracked-code
```

On Ubuntu 24.04, run `sudo sh scripts/install-linux-sandbox.sh` once from the clone. Then build and start the editor on your platform:

```sh
npm run desktop:install
npm run desktop
```

The first install compiles crackedcode and Code - OSS and downloads pinned runtime dependencies. Open a project you trust and accept the workspace trust prompt to enable the agent. In **Model Library → Discover → Coding**, select a compatible GGUF model and choose **Set up model**. Models download separately. The desktop build targets macOS, Windows and Linux on x64 and arm64. MLX and native media generation require Apple silicon.

## Updates

The editor checks GitHub Releases daily while online. Choose **Install and restart** to build the new version locally. Chats, models and working copies stay in place. If you installed the old Mac ZIP, run the source install above once to switch.

[User guide](docs/user-guide.md) · [Contributing](CONTRIBUTING.md) · [Releases](https://github.com/SEStarkman/cracked-code/releases) · [MIT license](LICENSE)
