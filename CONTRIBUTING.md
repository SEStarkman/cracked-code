# Contributing

Start with an issue describing the behavior you want to change. For a bug, include steps to reproduce, app/macOS version, hardware, model repository/format and a redacted error. Do not attach chats, reference photos, credentials or an entire application-support directory.

## Local setup

For the native editor, follow the [source install](README.md#install) and the [platform prerequisites](docs/releases.md#build-tools). To run the fast source checks:

```sh
npm ci
npm run format
npm run check
npm test
npm run build
```

Use `npm run dev` for the browser development harness and `npm run desktop:install` for a native build.

Keep temporary fixtures, model downloads, reports and screenshots in `.tmp/`. Keep chats, credentials, weights, Python environments and generated distributions out of Git. The npm `private` flag prevents accidental registry publication; it does not restrict the source license.

The one-line installers are `scripts/install.sh` and `scripts/install.ps1`; the website serves them from `main`. A change to either runs the **Install scripts** workflow, which installs the latest release with them on macOS, Linux and Windows. Native acceptance uses separate isolated profiles and explicit public fixtures.

## Changes and tests

- Keep changes focused and preserve upstream licenses/provenance.
- Add or update a test for a concrete uncovered failure. Keep permission, persistence, compatibility and release checks; avoid assertions that merely repeat implementation details.
- Use the existing Node test runner. Fast tests use isolated fixtures and mocks where appropriate; they do not certify real model quality or a fresh native installation.
- Verify affected native behavior on macOS. Use isolated profiles; never run acceptance against a personal profile.
- Run `npm run format`, `npm run check`, `npm test`, `npm run build` and `git diff --check` before a PR.
- Explain behavior, validation and remaining limitations in the PR. Never claim successful inference, identity preservation or release qualification from mocked tests.

`node scripts/qualify-mlx-models.mjs [model ids]` runs live checks against MLX models installed on an Apple silicon Mac; it does not certify general coding quality. Native acceptance takes explicit model/cache inputs. Missing inputs must fail before starting the app; tests must not silently fall back to someone’s model directory.

## Security and licensing

Use [private vulnerability reporting](SECURITY.md) for security issues. Submit only code and assets you have the right to contribute. Contributions to original project code use the MIT license; third-party code retains its own license and attribution.
