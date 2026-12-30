# Architecture

| Directory            | Responsibility                                                                       |
| -------------------- | ------------------------------------------------------------------------------------ |
| `workbench/`         | Built-in Code - OSS extension, native commands, webview bridge and defaults          |
| `src/`               | React agent, model library and media views; standalone development harness           |
| `server/`            | Loopback API, model supervisors, agent tools, persistence and media orchestration    |
| `server/vendor/ltx/` | The upstream video source crackedcode runs, with its license and checksum provenance |
| `scripts/`           | Native source builds and updates, the one-line installers and asset verification     |
| `tests/`             | Fast behavior, safety and release-contract checks                                    |

The shipped editor uses native Code - OSS features. React webviews add the local agent, model library and media controls; they do not replace the editor or terminal.

The extension starts the loopback backend and supplies per-workspace state and global model/runtime locations. The agent mediates tools: models do not receive direct filesystem, command or browser privileges. File changes require review, commands require approval, and workspace path boundaries reject excluded files and escaping symlinks.

GGUF coding uses the bundled llama.cpp runtime. Supported MLX coding/vision architectures use a separate managed runtime. Media tools have their own pinned runtime and model packs. Switching a coding model does not replace the media environment.

Model discovery reads Hub metadata and bounded headers without executing repository Python code. An integration must verify architecture, checkpoint layout, companions and hardware requirements before offering installation. Downloaded files are pinned by revision, byte count and SHA-256.

User data and downloaded models remain outside the source tree/app bundle. Development artifacts belong in ignored `.tmp/`. The public source contains neither model weights nor user data.

## Coding context

Click the context meter below the prompt to change modes for the selected model. Both modes use the full model window when it fits. Auto budgets up to 80% of system RAM and Maximum up to 90%. Both leave at least 3 GiB for the system and account for currently available memory, weights, cache and working space. A mode change reloads the model and saves the preference for this workspace.

The meter shows the last measured prompt, including tool schemas and images, against the usable window. Output space is reserved separately within that window. Long chats compact earlier material into short excerpts for the current request. The saved conversation stays intact. Only complete tool calls and their results enter the prompt together.

The agent tracks prompt processing, text, reasoning and tool generation. After progress starts, three minutes of inactivity trigger a single recovery attempt if the retry is still available. Stop cancels the request and recovery.
