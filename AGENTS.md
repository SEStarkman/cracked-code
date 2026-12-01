# crackedcode

Work in the existing checkout on feature branches. Do not commit or publish unless requested. Keep temporary outputs in ignored `.tmp/`; never use a personal profile for tests.

## Layout

- `workbench/`: bundled native Code - OSS extension, webview bridge, commands and dark defaults.
- `src/`: React/TypeScript agent, model library and media views, plus the browser development harness.
- `server/`: loopback-only API, state, filesystem boundaries, model supervisor and agent tools.
- `server/vendor/ltx/`: pinned upstream video source. Keep only files the video worker imports, and record every removed or changed file in `PROVENANCE.json`.
- `scripts/source-install.mjs`: desktop source install, integration and clean-profile startup verification. Preserve upstream licenses and required product metadata.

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
- A source build must include the pinned runtime and browser and pass clean-profile startup without private model or runtime dependencies. Users clone and build locally; stable GitHub Releases are published from the tested `main` commit on a version bump.
- Native scenario tests launch an immutable per-run copy of the app, not the build staging output. Run GUI cases serially when shortcuts use macOS accelerators: focus the intended window and wait for extension startup first. For first-message tests, observe the run start before awaiting completion, so async session creation cannot close the app mid-response.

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
- Reference conditioning and saved seeds do not establish identity preservation or trained character weights. Verify actual reference-conditioned outputs, including first-frame-to-video staging, and keep working inference distinct from visual consistency and LoRA fine-tuning.
- Character training must produce learned, finite, nonzero weights and keep the optimizer and dataset for recovery. Never publish an adapter when the native engine applies only some tensors. Verify resumed optimizer progress, all-tensor loading and novel outputs separately from reference conditioning. Image-denoising progress must not overwrite the saved optimizer-step count.
- Optimizer updates and tensor loading do not establish likeness. Validate generated faces against the uploaded subject and inspect actual outputs before publishing a character. Use photo-derived appearance conditioning and saved reference anchors alongside learned weights; keep face diagnostics distinct from body-shape guarantees.
- Character preview retries must explicitly replace their app-owned output path and verify the newly rendered file, so library auto-numbering cannot leave validation reading an old render.
- Longer videos must contain generated motion; never stretch, loop or crossfade, or present independently generated shots as one continuous take. Continuous video carries prior motion through both denoising stages; verify actual adjacent frames, face, body and outfit around carry boundaries on decoded frames.
- Budget video decoding alongside the loaded coding model without switching or unloading it. New worker progress fields must reach active-job polling as well as completed history; concurrency tests must see the media job still running while coding inference happens.
