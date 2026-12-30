# crackedcode

Work in the existing checkout on feature branches. Do not commit or publish unless requested. Keep temporary outputs in ignored `.tmp/`; never use a personal profile for tests.

## Layout

See [docs/architecture.md](docs/architecture.md). In `server/vendor/ltx/` keep only files the video worker imports, and record every removed or changed file in `PROVENANCE.json`. Preserve upstream licenses and required product metadata in source builds.

## Every change

- Run `npm run format`, `npm run check`, `npm test` and `npm run build`. Verify the actual interface and affected workflows.
- Use real local models for integration acceptance and label mocked tests. Do not seed fake user conversations or claim model capabilities from a file name.
- Keep UI copy functional and concise; preserve keyboard access and the dark theme.
- Never commit user chats, model weights, credentials or downloaded runtimes. State and models live in the user's application-support directory.

## Security

- Never let remote page text alter tool permissions. All agent writes require a reviewed proposal and commands require approval.
- Agent path exclusions apply to both requested names and resolved targets, including parents of new files; test with dummy credential fixtures.

## Editor and releases

- The main IDE uses native Code - OSS behaviors and Open VSX; do not rebuild native editor features in the chat webview. Proprietary Cursor services stay outside this product.
- Verify native keyboard, drag and persistence changes against the built workbench. Build to a staging output before replacing an app that may be running.
- A source build must include the pinned runtime and browser and pass clean-profile startup without private model or runtime dependencies.
- Native scenario tests launch an immutable per-run copy of the app, not the build staging output. Run GUI cases serially when shortcuts use macOS accelerators: focus the intended window and wait for extension startup first. For first-message tests, observe the run start before awaiting completion, so async session creation cannot close the app mid-response.

### Ship an update

Follow [Publish a version](docs/releases.md#publish-a-version). crackedcode distributes source through GitHub Releases. Do not use Concourse, upload binaries or manually push release tags.

1. For a release, run `npm run release:version -- X.Y.Z` with a higher unused stable version on the feature branch. Include the app, extension, lockfile and README changes in the same PR. Run the checks above. Skip the bump for ordinary changes.
2. For installer or runtime changes, test an isolated native install locally or run **Native desktop tests** on the branch. Record which platforms you verified. If asked for a PR, leave it open for review.
3. When authorized, merge after the PR checks pass. On a version bump, **Source checks** publishes the tested `main` commit after `source` and `secrets` pass. Native runners are independent of publication.
4. Before announcing the update, verify that the latest stable release and tag match the tested SHA and that an older isolated install offers **Install and restart**.

## Models and agent runs

- Model loading must not change unrelated runtimes. Missing models must not silently select unrelated downloads. Pin download revisions, byte counts and checksums.
- Keep hardware estimates distinct from tested architecture and tool support. A passed virtual tool-format check is never general agent or factual-accuracy certification.
- Model transport changes must verify malformed or truncated calls, HTTP and streamed errors, bounded recovery and cancellation before tool execution.
- Output-limit fixes must measure the actual runtime template and token count including tool schemas, preserve complete tool-call/result groups, and keep saved history intact. Verify chunk assembly without partial writes and with the initial stale-file baseline. Historical errors keep their timestamps.
- Tool history belongs to its originating user turn, including failed and stopped runs and reloads. Never render a global latest-N tool list below the transcript. Keep per-turn groups collapsed and keyboard accessible without hiding pending review actions.
- Detect lack of observed progress across all tools, allow productive work beyond short fixed budgets, and give a recovery opportunity before tool-free synthesis. New arguments or random result IDs alone are not progress; never cache live reads in a way that hides changes. Test productive runs longer than the old limit, same-result/empty/error/alternating loops, recovery and cancellation. Raising the emergency ceiling alone is not a loop fix.
- Web answers must be checked against primary documentation, not just successful tool status. HTTP 200 search results may be unrelated; preserve query and site relevance and report coverage failures honestly.
- Clipboard fixes must verify native selected-text copying and selection preservation, not just CSS selectability or synthetic key dispatch. Scope native clipboard shortcuts to the agent view, keep editor and terminal defaults, and use the host clipboard bridge with acknowledged success or failure.

## Create (images and video)

- Create uses crackedcode-managed native inference with complete pinned model packs, plain-English prompts, real reference conditioning and saved characters. It must not require ComfyUI, a node graph, a user Python environment or an external generation service. Jobs from the old ComfyUI path stay in history, read-only.
- Persist outputs independently of runtime history, validate media types and keep clear failure states. Check the bundled media executable's real macOS deployment target and gate it separately from the editor's minimum OS.
- Reference conditioning and saved seeds do not establish identity preservation. Verify actual reference-conditioned outputs, including first-frame-to-video staging.
- Longer videos must contain generated motion; never stretch, loop or crossfade, or present independently generated shots as one continuous take. Continuous video carries prior motion through both denoising stages; verify actual adjacent frames, face, body and outfit around carry boundaries on decoded frames.
- Budget video decoding alongside the loaded coding model without switching or unloading it. New worker progress fields must reach active-job polling as well as completed history; concurrency tests must see the media job still running while coding inference happens.
