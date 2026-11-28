# crackedcode

A local AI coding IDE built on VSCodium / Code - OSS, with an integrated model library and image/video generation.

[Download](https://starklabs-crackedcode.web.app/#download) · [User guide](docs/user-guide.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## What works

- Native editor tabs, split views, terminal, Git, debugging and Open VSX extensions.
- Local GGUF and supported MLX text/vision models, with downloads from the Hugging Face Hub.
- Coding agents with reviewed edits, approved commands, project context, checkpoints and rollback.
- Persistent local chats, documentation/web tools, and an isolated browser.
- Local image/video generation, reference images and character workflows.
- Model requirements that distinguish memory/disk limits, missing tools and unsupported engines.

The app is in preview. Model accuracy varies; character consistency and longer-video quality remain experimental. A model appearing in discovery does not mean its architecture or checkpoint format is supported.

## Install

Download the Mac archive from the website, unzip it, move `crackedcode.app` to Applications and open it. Download models through **Model Library → Discover**. Node.js, a user Python installation, LM Studio and ComfyUI are not required to run the packaged app.

| Feature | Requirements |
| --- | --- |
| Editor and coding | Apple silicon, macOS 14+, at least 8 GB RAM; model requirements vary |
| Native image/video tools | Apple silicon, macOS 26+; complete model/tool setup and additional memory/disk space |
| Other operating systems | Native distribution is not currently supported |

The library estimates memory after reserving space for macOS and the loaded coding model. It explains unsupported formats and offers verified installation/repair when available. Projects still need their own language runtimes and build tools.

## Develop

Use Node.js 24 or later and npm. Building the native app requires macOS and its command-line developer tools.

```sh
npm ci
npm run check
npm test
npm run build
npm run workbench:build
npm run workbench
```

No API key or `.env` file is required. The native build downloads checksum-pinned upstream assets. `npm run dev` starts the browser development harness; it is useful for agent UI work and is separate from the packaged Code - OSS editor.

## Documentation

- [User guide](docs/user-guide.md): models, tools, media, chats and recovery.
- [Architecture](docs/architecture.md): source layout and process boundaries.
- [Contributing](CONTRIBUTING.md): development commands and meaningful tests.
- [Release process](docs/releases.md): native qualification, signing, downloads and updates.
- [Concourse deployment](ci/README.md): maintainer-only website/release infrastructure.

Chats, models and generated media live outside the app bundle in local application storage. Nothing is synced to a crackedcode cloud service. Online tools and downloads contact their respective services; offline mode blocks external tools and downloads. See the [storage and tools guide](docs/user-guide.md).

## License

crackedcode’s original source is [MIT licensed](LICENSE). [Third-party notices](THIRD_PARTY_NOTICES.md) cover the upstream editor, runtimes, dependencies and vendored source. Downloaded model weights have their own licenses. Microsoft Visual Studio Code and Cursor proprietary services are not included.
