# Releases

Normal users download a ready-to-run app; they do not need to compile the repository. The website currently links a qualified Mac preview. Source availability and binary distribution are separate.

## Native builds

```sh
npm ci
npm run distribution:build
```

The candidate is `.tmp/candidate-<package-version>/crackedcode.app`. Distribution builds do not link a developer profile. The build pins the upstream editor/runtime/browser and verifies downloaded asset checksums. No weights, user chats, credentials or local environments belong in a release.

Native acceptance uses immutable copies and isolated storage. Start with `npm run qualify:install -- <candidate.app>`. Public qualification also requires real public coding-model setup, a cold media/tool download, character/media checks, recovery and a quarantined Applications-folder archive launch. Warm caches and mocked tests cannot replace those gates.

Useful commands:

```sh
node scripts/qualify-fresh-mlx.mjs <candidate.app>
node scripts/qualify-media-library.mjs <candidate.app> --cold
node scripts/qualify-media-requirements.mjs <candidate.app> <public-media-cache> <public-gguf-cache> --repair-runtime --generate
```

Character/recovery tests require explicitly supplied isolated fixture runs and consented test images. Never point them at a personal profile. Check each script’s input contract before running it. Native GUI cases run serially.

## Signing and packaging

Direct distribution does not require the App Store or Xcode Cloud. For normal macOS installation, maintainers use Developer ID signing and notarization, with credentials kept outside Git. `scripts/sign-distribution.mjs` accepts an existing keychain identity/profile and writes to a new staging bundle.

Signing changes the bundle digest: qualify the signed/stapled bundle again. `scripts/package-distribution.mjs` requires exact-bundle proof, cold media/MLX setup and character verification. `--release` also checks Developer ID authority, a valid stapled ticket, Gatekeeper acceptance and committed source. The archive/install gate must pass before publication. Do not disable Gatekeeper or strip quarantine to get a passing test.

## Versions and updates

`ci/desktop-release.json` selects the canonical desktop version and must match the package/extension version. Use `npm run release:version -- X.Y.Z` for a new desktop source. Published version/source/artifact identities are immutable. Retries reuse the same bytes; corrective releases use a higher version.

Concourse remains the maintainer release orchestrator. GitHub source checks require no deployment credentials. Website and release publication need separately configured maintainer access; see [CI setup](../ci/README.md). Native building/testing needs a macOS executor; Xcode Cloud is optional.

Release notifications are implemented in `server/release-check.mjs` and registered by the native extension. Packaged production builds check the public qualified `release.json` once per day while online. The Command Palette exposes **crackedcode: Check for Updates**; Settings can disable background checks. It offers the official download and never executes or installs remote code. Offline, isolated and development sessions do not poll automatically. The existing 0.12.0 binary predates this behavior and needs a new qualified build installed once.

Automatic in-place desktop updates are prepared but disabled in `ci/release-config.json`. Activation requires a verified HTTPS metadata service, exact signed bootstrap/successor releases, and a real upgrade test preserving chats, models, dirty buffers and active-job behavior. The existing preview has no update URL and needs one manual bootstrap installation. Do not advertise automatic updates as available until this is verified.
