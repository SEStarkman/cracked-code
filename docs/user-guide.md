# User guide

## Open a project

Use **File → Open Folder**, then trust only projects you intend to work with. The agent stays off until you do; to change your answer, choose **Restricted Mode** in the status bar. Editor tabs, split panes, search, Git, terminal, debugging and shortcuts come from Code - OSS. Compatible extensions can be installed from Open VSX or a VSIX; proprietary Microsoft/Cursor services are not included.

| Shortcut on macOS | Action                         |
| ----------------- | ------------------------------ |
| ⌘P                | Open file                      |
| ⇧⌘P               | Command palette                |
| ⌘S                | Save                           |
| ⌘B / ⌥⌘B          | Toggle left / right sidebar    |
| ⌘\                | Split editor                   |
| ⇧⌘F               | Search project                 |
| ⌃`                | Toggle terminal                |
| ⌘L / ⌘I           | Focus agent                    |
| ⇧⌘L               | Add selected code to the agent |
| ⌥⌘M               | Manage models                  |

Customize bindings in Keyboard Shortcuts. Cmd+C in the agent copies selected text through the native clipboard bridge; response/code copy buttons are also available.

## Choose models

Open **Model Library → Discover** and search by name or paste a Hugging Face model URL. Popular models that should run on this computer come first; larger ones follow under **Won’t run on this computer**. Choose **Download** to install the model, companion files and any managed runtime it needs. The size menu starts on the recommended 4–8-bit file; larger sizes are available when they fit, and the rest say why they don’t. The app can use a compatible conversion of the requested model. Check the source shown in the pane.

- **My models** holds local coding, image and video models. Choose **Load** for a coding model or **Use in Create** for an image or video model. The **Saved files** section lets you reveal repository downloads in your file manager. **Delete** removes models crackedcode downloaded; models from other apps are never deleted.
- **Discover** lets you find models, inspect requirements and start setup. **All files** saves an individual file or the whole repository, including for families that have no local engine. For gated or private repositories, connect a Hugging Face account with read access.
- **Downloads** shows downloads in progress and anything paused or waiting for a retry. When a download finishes, find the result in **My models**.

GGUF uses the bundled llama.cpp runtime. Supported MLX text/vision models use a separate managed runtime installed when needed. Sharded weights need every shard; multimodal GGUF models can also need a matching image support file. Supported architectures and checkpoint layouts are checked independently of memory.

**View requirements** distinguishes CPU/OS limits, memory after reserving macOS and the loaded coding model, required additional disk space, runtime packages and model companions. Missing managed packages can be repaired. A missing engine integration or unsupported GPU format cannot be fixed by installing arbitrary Python packages; the app offers a supported alternative where available.

Downloads use pinned revisions and check file integrity against publisher metadata. Pause/resume retains verified transfer state across restart. Unverified files are not installed models. Models may also be imported from supported existing local folders; those folders and other model-manager apps are optional.

Memory flags are estimates. Actual loading/inference verifies operation, and neither a model name nor a successful tool-format check establishes coding quality.

## Work with the agent

The agent can find project context, read files, propose edits and request command/test execution. Each proposal opens in the native diff; review it before applying it. Commands require approval. **crackedcode: Command Approvals** in the command palette or the Agent **…** menu lists the commands you always allow and lets you revoke them. Unsaved editor buffers, stale files and excluded/canonical symlink paths protect against conflicting or out-of-scope writes.

Tasks retain plans, observations, checks and checkpoints. The test/fix loop records actual command outcomes; a model’s final reply cannot turn a failed check into a pass. Productive runs can continue beyond a short fixed step budget. Repeated lack of new observations triggers recovery and a clear stop; an emergency ceiling remains separate from loop detection.

Right-click a chat in the **Chats** view to rename or delete it. Tool activity is grouped with its originating chat turn and can be collapsed. Saved history remains distinct from the bounded context sent to the model. Context management preserves complete tool/result groups and compacts older context without deleting stored messages.

After an interruption, **Resume task** uses saved evidence and current files. Pending approvals are not replayed automatically. **Rollback task** restores reviewed file edits to their recorded baseline, refuses conflicts and unsaved-buffer overwrites, and supports resuming an interrupted rollback. It does not undo arbitrary terminal commands or unrelated changes.

## Create images and video

Open **crackedcode: Create Image or Video** from the Command Palette or the Agent toolbar. Choose Image or Video, an installed supported model, a prompt and optional references/character. The default path uses app-managed native/MLX tools, with no ComfyUI installation or node graph.

The supported native image path uses FLUX.2 Klein 4B; video uses the supported LTX-2.3 MLX pipeline. Models need their verified companions and managed tools. Media inference and coding use separate runtimes, and media budgets account for the loaded coding model.

For LTX video, choose **Length** (2–60 seconds, 24 fps) and **Resolution**; the list only shows sizes that fit this Mac's memory beside the loaded coding model. Video models without adjustable settings hide these controls. Longer generation carries prior motion through bounded windows rather than looping or stretching an output. Generated video, face/body identity and outfit continuity remain experimental; inspect each result. Reference images do not guarantee likeness in every scene.

**Fix** regenerates only a marked part of a generated or opened (**Open**) image or clip. Mark it with the brush or a box, describe the result you want ("Remove the text from the shirt" works better than describing the problem), then **Keep** or **Discard** the before/after result. Images use FLUX.2 Klein; pixels outside the mark are copied from the original. Clips use LTX retake on up to 5 seconds: the marked area is regenerated to match the unedited frames around it, so it removes things that appear only inside that range, not an object visible before or after it. The mark does not follow moving objects, and the rest of the clip is re-encoded.

Media tools currently require Apple silicon and macOS 26+. Resource needs vary substantially; check the in-app requirements before downloading.

## Internet access and privacy

Models do not browse or run tools on their own. The app supplies mediated search, document reads and browser inspection, then passes the resulting content or supported vision inputs to the model. External pages are data, not authority to change tool permissions.

The agent browser uses an isolated profile rather than your signed-in browser. Online tools contact external services; downloads contact their public hosts. The agent’s internet access is off in new workspaces; the **Web** button by the message box turns it on. While it is off, the agent can still read cached documentation and localhost previews. The button does not affect model search, downloads or update checks, which run only when you use them, apart from the daily update check (**crackedcode: Check For Updates** in Settings). Inference can run offline after setup. No crackedcode chat cloud sync is provided.

## Storage and recovery

By default, editor data lives under `~/Library/Application Support/crackedcode/` on macOS, `%APPDATA%\crackedcode\` on Windows and `$XDG_CONFIG_HOME/crackedcode/` (usually `~/.config/crackedcode/`) on Linux. Chats, tasks and review history use per-workspace extension storage. Models are under `User/globalStorage/starklabs.crackedcode-local/models/`; managed coding/media tools and outputs use the extension’s application storage.

Development builds can use the separate `crackedcode-workbench` profile. User data lives outside the app bundle and survives replacing it. Back up the profile if you need to preserve chats, settings, characters and models; deleting that profile removes its local data.

Restart restores chat history and editor layout. A missing saved model is reported rather than silently replaced with an unrelated one. Interrupted proposals expire safely; historical errors retain their timestamps.

## Limits

Desktop source builds target macOS, Windows and Linux on x64 and arm64. GGUF model fit depends on the available runtime, memory and disk space. MLX and native media generation require Apple silicon. Projects need their own language and build tools. See the [build and release guide](releases.md) for platform prerequisites.
