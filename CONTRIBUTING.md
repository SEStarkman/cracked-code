# Contributing

Start with an issue describing the behavior you want to change. For a bug, include steps to reproduce, app/macOS version, hardware, model repository/format and a redacted error. Do not attach chats, reference photos, credentials or an entire application-support directory.

## Local setup

Clone this repository and use Node.js 24+ and npm. Building the native app requires an Apple silicon Mac and the Xcode Command Line Tools. No cloud account, API key or `.env` file is required for source checks.

```sh
npm ci
npm run check
npm test
npm run build
```

On macOS, `npm run workbench:build` creates `.tmp/workbench/crackedcode.app`; `npm run workbench` opens it with the development profile. This downloads verified upstream editor/runtime/browser assets. `npm run dev` provides a lighter standalone browser harness. Native-model inference is supported on Apple silicon.

Keep temporary fixtures, model downloads, reports and screenshots in `.tmp/`. Keep chats, credentials, weights, Python environments and generated distributions out of Git. The npm `private` flag prevents accidental registry publication; it does not restrict the source license.

For website changes, run `node ci/preview.mjs` and open its localhost URL. Install the browser for website acceptance with `npx playwright install chromium`, then run `node scripts/qualify-website.mjs`. Native acceptance uses separate isolated profiles and explicit public fixtures.

## Changes and tests

- Keep changes focused and preserve upstream licenses/provenance.
- Add or update a test for a concrete uncovered failure. Keep permission, persistence, compatibility and release checks; avoid assertions that merely repeat implementation details.
- Use the existing Node test runner. Fast tests use isolated fixtures and mocks where appropriate; they do not certify real model quality or a fresh native installation.
- Verify affected native behavior on macOS. Use immutable app copies and isolated profiles; never run acceptance against a personal profile.
- Run `npm run check`, `npm test`, `npm run build` and `git diff --check` before a PR.
- Explain behavior, validation and remaining limitations in the PR. Never claim successful inference, identity preservation or release qualification from mocked tests.

Native acceptance commands take explicit app/model/cache inputs. See [releases](docs/releases.md). Missing fixture arguments must fail before starting an app; tests must not silently fall back to someone’s model directory.

## Security and licensing

Use [private vulnerability reporting](SECURITY.md) for security issues. Submit only code and assets you have the right to contribute. Contributions to original project code use the MIT license; third-party code retains its own license and attribution.
