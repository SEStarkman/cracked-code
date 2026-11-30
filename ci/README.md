# Maintainer tools

GitHub Actions checks pull requests and pushes to `main`. The desktop app checks GitHub Releases for new versions. See the [desktop release instructions](../docs/releases.md) for source builds and publication.

## Website

Run `node ci/preview.mjs` from the repository root for a local preview. To build the static site with revisioned assets, run `node ci/build-website.mjs`.

For an authorized website deployment, stage the output from a clean checkout of the intended commit on Linux with GNU tar. The commands below use the project's existing Google Cloud and Firebase credentials.

```sh
export SOURCE_COMMIT="$(git rev-parse HEAD)"
node ci/verify-foundation.mjs
node ci/build-website.mjs .tmp/site-build
node ci/stage-website.mjs .tmp/site-build
node ci/fetch-website.mjs .tmp/site-deploy
npm ci --prefix ci --ignore-scripts
ci/node_modules/.bin/firebase deploy --only hosting --project starklabs-crackedcode --config .tmp/site-deploy/firebase.json
```
