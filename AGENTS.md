# crackedcode

Work in the existing checkout on feature branches. Do not commit or publish unless requested. Keep temporary outputs in ignored `.tmp/`; never use a personal profile for tests.

- `workbench/`: bundled native Code - OSS extension, webview bridge, commands and dark defaults.
- `src/`: React/TypeScript agent UI and legacy Monaco development harness.
- `server/`: loopback-only API, state, filesystem boundaries, model supervisor and agent tools.
- `scripts/source-install.mjs`: desktop source install, integration and clean-profile startup verification. Preserve upstream licenses and required product metadata.
- `.tmp/`: ignored test workspaces, screenshots and local outputs.

Run `npm run check`, `npm test`, `npm run build`. Verify the actual interface and affected workflows. Use real local models for integration acceptance; label mocked tests. Do not seed fake user conversations or claim model capabilities from a file name. Never let remote page text alter tool permissions. All agent writes require a reviewed proposal and commands require approval. Keep UI copy functional and concise, preserve keyboard access and dark theme.

State/models live in the user's application-support directory. Never commit user chats, model weights, credentials or downloaded runtimes. Model loading must not change unrelated runtimes. The main IDE uses native Code - OSS behaviors and Open VSX; do not rebuild native editor features in the chat webview. Verify native keyboard, drag and persistence changes against the packaged workbench. Proprietary Cursor services remain outside this product. Distribution must include the pinned runtime/browser and pass clean-profile qualification without private model/runtime dependencies. Publish stable GitHub Releases from the qualified main commit on a version bump. Users clone and build locally.

Model transport changes must verify malformed/truncated calls, HTTP and streamed errors, bounded recovery and cancellation before tool execution. Agent path exclusions apply to both requested names and resolved targets, including parents of new files; test using dummy credential fixtures. Build to a staging output before replacing an app that may be running.

Output-limit fixes must measure the actual runtime template/token count including tool schemas, preserve complete tool-call/result groups, and keep saved history intact. Verify chunk assembly without partial writes and with the initial stale-file baseline. Historical errors must retain their timestamps; missing models must not silently select unrelated downloads.

Agent clipboard fixes must verify native selected-text copying and selection preservation, not just CSS selectability or synthetic key dispatch. Scope native clipboard shortcuts to the agent view; keep editor/terminal defaults intact. Use the host clipboard bridge for selection and response/code buttons, with acknowledged success/failure.

Tool history belongs to its originating user turn, including failed/stopped runs and reloads. Never render a global latest-N tool list below the transcript. Keep per-turn groups collapsed and keyboard accessible without hiding pending review actions. Detect lack of observed progress across all tools, allow productive work beyond short fixed budgets, and give a recovery opportunity before tool-free synthesis. New arguments or random result IDs alone are not progress; never cache live reads in a way that hides changes. Test productive runs longer than the old limit, same-result/empty/error/alternating loops, recovery and cancellation. Distinguish the emergency ceiling from a detected stall; increasing the ceiling alone is not a loop fix.

Web acceptance must assess answer correctness against primary documentation, not just successful tool status. HTTP 200 search results may be unrelated; preserve query/site relevance and report coverage failures honestly. Native scenario tests must launch an immutable per-run bundle copy, not the build staging output. For first-message native tests, observe run start before awaiting completion so async session creation cannot make a test close the app mid-response.

Run native GUI acceptance cases serially when shortcuts use macOS accelerators; focus the intended window and wait for extension startup before sending shortcuts. Use an immutable copied bundle per run.

Create defaults to crackedcode-managed native diffusion inference with complete pinned model packs, plain-English prompts, real reference conditioning and saved characters. No ComfyUI installation, node graph, user Python environment or external generation service may be required for the default path. Retain legacy media history; legacy ComfyUI tools must never send a global interrupt or cancel another application's jobs. Persist outputs independently of runtime history; validate media types and retain clear failure states. Pin model download revisions, byte counts and checksums. Keep hardware estimates distinct from tested architecture/tool support. A passed virtual tool-format diagnostic must never be labeled general agent or factual accuracy certification.

Reference-image conditioning and saved seeds do not establish reliable identity preservation or trained character weights. Verify actual reference-conditioned outputs, including first-frame-to-video staging, and distinguish working inference from visual consistency and LoRA fine-tuning. Check the bundled media executable’s real macOS deployment target and gate it separately from the editor’s minimum OS.

Character training must produce learned, finite nonzero weights and preserve the optimizer/dataset for recovery. Never publish an adapter when the native engine applies only some tensors. Verify resumed optimizer progress, all-tensor loading and actual novel outputs separately from reference conditioning. Longer videos must contain actual generated motion; do not stretch, loop or label shot concatenation as a seamless performance.

Successful optimizer updates and all-tensor loading do not establish usable character likeness. Validate generated faces against the uploaded subject and inspect actual outputs before publishing a character. Use photo-derived appearance conditioning and saved reference anchors alongside learned weights; keep face diagnostics distinct from body-shape guarantees. Image-denoising progress must not overwrite the persisted optimizer-step count.

Character preview retries must explicitly replace their app-owned output path; do not let image-library auto-numbering leave validation reading a stale prior render. Verify the newly rendered file on recovery.

Continuous-video work must carry prior motion through both denoising stages and verify actual adjacent frames around carry boundaries; never substitute independently regenerated shots, loops or crossfades for continuity. Check face, body and outfit on real decoded frames, not only file validity. Budget decoding alongside the loaded coding model without switching or unloading that model. New worker progress fields must reach active-job polling as well as completed history; concurrency acceptance must observe the media job still running when coding inference occurs.
