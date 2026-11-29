# Releases

Publish signed Apple silicon builds to [GitHub Releases](https://github.com/SEStarkman/cracked-code/releases). The README links to the Mac ZIP on the latest stable release.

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

Choose a higher version, merge its source into `main`, and build and qualify that exact commit. Publish a stable release tagged `vX.Y.Z`. Each release uses the asset name `crackedcode-macos-arm64.zip`, which keeps the README download link valid across versions.

After running the packaging and archive checks above, set `ZIP` and `MANIFEST` to the *release* ZIP and its generated public manifest. The following commands bind the release to the qualified commit and verify the uploaded archive before making it visible.

```sh
set -eu
REPO=SEStarkman/cracked-code
TAG="v$(jq -er .version "$MANIFEST")"
COMMIT=$(jq -er .sourceCommit "$MANIFEST")
SHA=$(jq -er .zipSha256 "$MANIFEST")
jq -e '.distributionAllowed and .notarized and .archiveInstall.passed and .freshInstallPassed' "$MANIFEST" >/dev/null
git fetch origin main
git merge-base --is-ancestor "$COMMIT" origin/main
test "v$(git show "$COMMIT:package.json" | jq -r .version)" = "$TAG"
test "$(shasum -a 256 "$ZIP" | cut -d ' ' -f1)" = "$SHA"
OUT=$(mktemp -d .tmp/github-release-XXXXXX)
NAME=crackedcode-macos-arm64.zip
cp "$ZIP" "$OUT/$NAME"
cp "$MANIFEST" "$OUT/manifest.json"
printf '%s  %s\n' "$SHA" "$NAME" > "$OUT/SHA256SUMS"
git tag "$TAG" "$COMMIT"
git push origin "refs/tags/$TAG"
gh release create "$TAG" --repo "$REPO" --verify-tag --draft --title "crackedcode ${TAG#v}" --generate-notes "$OUT/$NAME" "$OUT/SHA256SUMS" "$OUT/manifest.json"
test "$(gh release view "$TAG" --repo "$REPO" --json assets --jq '.assets[] | select(.name == "crackedcode-macos-arm64.zip") | .digest')" = "sha256:$SHA"
gh release edit "$TAG" --repo "$REPO" --draft=false --latest
```

If upload is interrupted, resume the existing draft with the same qualified files. Before announcing it, download the ZIP through the README link and verify its SHA-256 against the release manifest.

## What users see

The packaged app checks GitHub’s latest stable release on startup and periodically while open, at most once per day while online. Users can also run **crackedcode: Check for Updates** from the Command Palette. A new version with a complete Mac asset offers **View on GitHub** and **Download**. Installation is a user action. Offline mode skips the request, and Settings can disable background checks. The original 0.12.0 preview needs one manual upgrade to receive future notifications.
