# Third-party notices

The root MIT license covers original crackedcode source. It does not replace upstream licenses, model licenses or trademark rights.

| Component                           | Source / license location                                                                                                                                                                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VSCodium / Code - OSS               | [VSCodium](https://github.com/VSCodium/vscodium), [Code - OSS](https://github.com/microsoft/vscode); the source build pins Code - OSS in `workbench/source.json`. The build preserves `LICENSE.txt` and `ThirdPartyNotices.txt`. |
| llama.cpp                           | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp), MIT; pinned runtime assets retain their notices.                                                                                                                    |
| stable-diffusion.cpp                | [leejet/stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp), MIT; downloaded assets retain their licenses.                                                                                                     |
| Chromium / Playwright               | [Chromium](https://www.chromium.org/), [Playwright](https://github.com/microsoft/playwright); their upstream notices/licenses remain applicable to downloaded browser assets.                                                    |
| Vendored LTX MLX source             | [dgrauet/ltx-2-mlx](https://github.com/dgrauet/ltx-2-mlx), MIT. Original [license](server/vendor/ltx/LICENSE) and file-by-file [provenance](server/vendor/ltx/PROVENANCE.json) are retained.                                     |
| JavaScript dependencies             | Exact versions and integrity hashes are recorded in `package-lock.json`. Dependency packages retain their own license files.                                                                                                     |
| Downloaded Python runtimes/packages | Pins and checksums are in `server/mlx-runtime.json` and `server/training-runtime.json`. Packages retain their upstream licenses; installed media dependencies can include additional license obligations.                        |

Model weights are downloaded separately. Their publisher’s license and access restrictions apply independently of this repository’s license. A listed model is not an endorsement or a grant of rights to generated content. No proprietary Microsoft Visual Studio Code or Cursor application code is redistributed by this project.

Release builders must retain the upstream notices in the distribution and review the licenses of any newly bundled component. Vendored source must not be pruned without updating and verifying its provenance and runtime imports.
